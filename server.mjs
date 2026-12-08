import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash, timingSafeEqual } from 'node:crypto';
import { createWorkflow, WorkflowError } from './workflow.mjs';

export function createApp({ path, tokens, clock, draftProvider, slackNotify, scheduler = true, tickMs = 5000 }) {
  const roles = ['investigator', 'qa', 'operator', 'sensor'];
  const digest = value => createHash('sha256').update(value).digest();
  if (roles.some(role => typeof tokens[role] !== 'string' || tokens[role].length < 16) ||
      new Set(roles.map(role => tokens[role])).size !== roles.length) {
    throw new Error('Configure four distinct access tokens of at least 16 characters.');
  }
  const secrets = roles.map(role => [role, digest(tokens[role])]);
  const workflow = createWorkflow(path, clock);
  const assets = new Map([
    ['/', ['text/html; charset=utf-8', 'index.html']],
    ['/app.js', ['text/javascript; charset=utf-8', 'app.js']],
    ['/app.css', ['text/css; charset=utf-8', 'app.css']]
  ].map(([route, [type, name]]) => [route, [type, readFileSync(new URL(name, import.meta.url))]]));
  async function body(request) {
    const limit = 65536;
    if (Number(request.headers['content-length']) > limit) {
      request.resume();
      throw new WorkflowError('Request is too large.', 413);
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > limit) {
        request.resume();
        throw new WorkflowError('Request is too large.', 413);
      }
      chunks.push(chunk);
    }
    try {
      const value = JSON.parse(Buffer.concat(chunks));
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
      return value;
    } catch {
      throw new WorkflowError('Expected a JSON object.');
    }
  }
  function json(response, data, status = 200) {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(data));
  }
  let drafting = false;
  const server = createServer({ headersTimeout: 10000, requestTimeout: 15000 }, async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    const method = request.method;
    try {
      const host = request.headers.host ?? '';
      if (!/^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/i.test(host)) {
        throw new WorkflowError('Use a localhost address.', 403);
      }
      if (method === 'POST' && request.headers.origin && request.headers.origin !== 'http://' + host) {
        throw new WorkflowError('Request origin does not match this application.', 403);
      }
      if (!request.url?.startsWith('/') || request.url.startsWith('//')) throw new WorkflowError('Invalid request path.');
      const { pathname: route, searchParams } = new URL(request.url, 'http://localhost');
      if (method === 'GET' && assets.has(route)) {
        const [type, file] = assets.get(route);
        response.writeHead(200, { 'Content-Type': type });
        return response.end(file);
      }
      const header = /^Bearer ([^ ]+)$/.exec(request.headers.authorization ?? '');
      const role = header && secrets.find(([, hash]) => timingSafeEqual(hash, digest(header[1])))?.[0];
      if (!role) throw new WorkflowError('Enter a valid access token.', 401);
      if (method === 'GET' && route === '/api/session') return json(response, { role });
      if (role === 'sensor') {
        if (method !== 'POST' || route !== '/api/readings') throw new WorkflowError('Sensor access is limited to ingestion.', 403);
        const result = workflow.ingest(await body(request));
        return json(response, result, result.duplicate ? 200 : 201);
      }
      if (method === 'GET' && ['/api/cases', '/api/inbox', '/api/dashboard'].includes(route)) {
        const value = searchParams.get('before');
        const before = value === null ? undefined : Number(value);
        if (value !== null && (!/^\d+$/.test(value) || !Number.isSafeInteger(before) || before < 1)) {
          throw new WorkflowError('Invalid pagination cursor.');
        }
        if (route === '/api/inbox') return json(response, workflow.inbox(role, before));
        if (route === '/api/cases') return json(response, workflow.list(before));
        const cases = workflow.list(before, 101);
        const hasMore = cases.length > 100;
        return json(response, {counts: workflow.counts(), cases: cases.slice(0, 100), hasMore});
      }
      const match = /^\/api\/cases\/(\d+)(?:\/([a-z]+))?$/.exec(route);
      if (!match) throw new WorkflowError('Route does not exist.', 404);
      const id = Number(match[1]);
      if (!Number.isSafeInteger(id) || id < 1) throw new WorkflowError('Invalid deviation ID.');
      const action = match[2];
      if (method === 'GET' && !action) return json(response, workflow.detail(id));
      if (method === 'GET' && action === 'export') {
        const evidence = workflow.exportCase(id);
        response.setHeader('Content-Disposition', 'attachment; filename="deviation-' + id + '-evidence.json"');
        return json(response, evidence);
      }
      if (method !== 'POST' || !action) throw new WorkflowError('Method is not available.', 405);
      if (action === 'draft') {
        if (role !== 'investigator') throw new WorkflowError('Investigator access is required.', 403);
        const revision = workflow.draftRevision(id);
        if (revision === null) throw new WorkflowError('Case is not open for drafting.', 409);
        if (draftProvider && drafting) throw new WorkflowError('A draft is already in progress.', 429);
        const context = workflow.draftContext(id);
        if (!draftProvider) return json(response, { ...context, draft: null });
        drafting = true;
        try {
          const draft = await draftProvider(context);
          if (workflow.draftRevision(id) !== revision) {
            throw new WorkflowError('The investigation changed while the draft was being prepared.', 409);
          }
          return json(response, { ...context, draft });
        } catch (error) {
          if (error instanceof WorkflowError) throw error;
          console.error('Draft provider request failed:', error.name);
          throw new WorkflowError('Draft provider is unavailable. Continue using the case evidence.', 502);
        } finally {
          drafting = false;
        }
      }
      return json(response, workflow.transition(id, role, action, await body(request)));
    } catch (error) {
      if (error instanceof WorkflowError) return json(response, { error: error.message }, error.status);
      console.error(error);
      return json(response, { error: 'Unexpected server error.' }, 500);
    }
  });
  if (scheduler) {
    let busy = false;
    let stopped = false;
    const interval = setInterval(async () => {
      try { workflow.tick(); } catch (error) { console.error('Workflow scheduler failed:', error.name); }
      if (busy) return;
      busy = true;
      try {
        if (slackNotify) {
          for (const notice of workflow.pendingSlack()) {
            await slackNotify(notice);
            if (stopped) break;
            workflow.deliveredSlack(notice.id);
          }
        }
      } catch (error) {
        console.error('Workflow scheduler or notification delivery failed:', error.name);
      } finally {
        busy = false;
      }
    }, tickMs);
    interval.unref();
    server.once('close', () => {
      stopped = true;
      clearInterval(interval);
    });
  }
  server.once('close', () => workflow.close());
  return server;
}

