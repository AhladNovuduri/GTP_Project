import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { get } from 'node:http';
import { createApp } from './server.mjs';
import { createWorkflow } from './workflow.mjs';

test('serves assets and moves a persisted case from sensor through QA closure', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'deviationdesk-test-'));
  const path = join(directory, 'cases.sqlite');
  t.after(() => {
    for (const suffix of ['', '-shm', '-wal']) rmSync(path + suffix, { force: true });
    rmdirSync(directory);
  });
  const stamp = second => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
  let second = 0;
  const tokens = Object.fromEntries(['sensor', 'investigator', 'qa', 'operator']
    .map(role => [role, 'integration-test-' + role]));
  let pauseDraft = false;
  let startDraft;
  let releaseDraft;
  const draftStarted = new Promise(resolve => { startDraft = resolve; });
  const draftReleased = new Promise(resolve => { releaseDraft = resolve; });
  const server = createApp({
    path, tokens, clock: () => new Date(stamp(second)), scheduler: false,
    draftProvider: async ({ evidence }) => {
      if (pauseDraft) { startDraft(); await draftReleased; }
      return 'Draft references ' + evidence[0].id;
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const address = 'http://127.0.0.1:' + server.address().port;
    async function call(route, role, data, status = 200) {
      const response = await fetch(address + route, {
        method: data === undefined ? 'GET' : 'POST',
        headers: {
          Authorization: 'Bearer ' + (tokens[role] ?? 'invalid'),
          'Content-Type': 'application/json'
        },
        body: data === undefined ? undefined : JSON.stringify(data)
      });
      const raw = await response.text();
      assert.equal(response.status, status, raw);
      return route.startsWith('/api/') ? JSON.parse(raw) : raw;
    }
    assert.match(await call('/'), /DeviationDesk/);
    assert.match(await call('/app.js'), /Prepare draft/);
    const invalidHost = await new Promise((resolve, reject) => {
      get(address, {headers: {Host: 'unrelated.invalid'}}, response => {
        response.resume();
        resolve(response.statusCode);
      }).on('error', reject);
    });
    assert.equal(invalidHost, 403);
    const origin = await fetch(address + '/api/readings', {method: 'POST',
      headers: {Origin: 'https://unrelated.invalid', Authorization: 'Bearer ' + tokens.sensor}, body: '{}'});
    assert.equal(origin.status, 403);
    const assets = await fetch(address);
    assert.equal(assets.headers.get('cache-control'), 'no-store');
    assert.match(assets.headers.get('content-security-policy'), /script-src 'self'/);
    await call('/api/cases', 'anonymous', undefined, 401);
    await call('/api/cases', 'sensor', undefined, 403);
    await call('/api/readings', 'sensor', [], 400);
    await call('/api/cases/9007199254740993', 'qa', undefined, 400);
    await call('/api/cases?before=NaN', 'qa', undefined, 400);
    await call('/api/readings', 'sensor', { excessive: 'x'.repeat(65537) }, 413);
    async function read(at, temperature) {
      second = at;
      return call('/api/readings', 'sensor',
        {id: 'synthetic-' + at, sensor: 'cold-room-1', time: stamp(at), temperature}, 201);
    }
    assert.equal((await read(0, 9)).caseId, 1);
    await read(1, 5);
    second = 2;
    const sample = {id: 'server-stamped', sensor: 'cold-room-1', temperature: 5};
    await call('/api/readings', 'sensor', sample, 201);
    assert.equal((await call('/api/readings', 'sensor', sample)).duplicate, true);
    assert.equal((await call('/api/inbox', 'investigator')).length, 1);
    assert.match((await call('/api/cases/1/draft', 'investigator', {})).draft, /synthetic-0/);
    pauseDraft = true;
    const stale = call('/api/cases/1/draft', 'investigator', {}, 409);
    await draftStarted;
    try {
      await call('/api/cases/1/draft', 'investigator', {}, 429);
      await call('/api/cases/1/submit', 'investigator', { investigation: 'Initial finding.' });
    } finally {
      releaseDraft();
    }
    assert.match((await stale).error, /changed/);
    await call('/api/cases/1/return', 'qa', { reason: 'Add evidence.' });
    await call('/api/cases/1/submit', 'investigator', { investigation: 'Seal inspection attached.',
      findings: {impact:'Mock inventory isolated.',containment:'Moved it to another cold room.',
        causeStatus:'suspected',cause:'Possible seal damage.'} });
    await call('/api/cases/1/approve', 'qa', {
      plan: '文'.repeat(4000), due: stamp(90), windowMinutes: 2,
      investigation: '界'.repeat(4000), correctiveAction:'Replace seal.', preventiveAction:'Inspect it monthly.'
    });
    await call('/api/cases/1/complete', 'operator', { evidence: 'Replacement recorded.' });
    await call('/api/cases/1/close', 'qa', {}, 409);
    await read(62, 5);
    await read(122, 5);
    assert.equal((await call('/api/cases/1/close', 'qa', {})).status, 'closed');
    const bundle = await call('/api/cases/1/export', 'qa');
    assert.equal(bundle.schemaVersion, 1);
    assert.equal(bundle.case.evidence.investigation.causeStatus, 'suspected');
    assert.equal(bundle.case.evidence.capa.preventiveAction, 'Inspect it monthly.');
    assert.equal(bundle.case.audit.at(-1).detail.terminalReading, 'synthetic-122');
    await call('/api/cases/1/export', 'sensor', undefined, 403);
    assert.equal((await call('/api/dashboard', 'qa')).counts.total, 1);
    assert.deepEqual(await call('/api/cases?before=1', 'qa'), []);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
  const reopened = createWorkflow(path);
  try {
    assert.equal(reopened.detail(1).status, 'closed');
    assert.equal(reopened.detail(1).investigation, '界'.repeat(4000));
    assert.equal(reopened.detail(1).audit.at(-1).actor, 'qa');
  } finally {
    reopened.close();
  }
});

