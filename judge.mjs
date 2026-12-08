import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { argv } from 'node:process';
import { createApp } from './server.mjs';

const verifyOnly = argv[2] === '--check';
if (argv.length > 3 || (argv[2] && !verifyOnly)) throw new Error('Usage: node judge.mjs [--check]');
const tokens = Object.fromEntries(['sensor','investigator','qa','operator'].map(role => [role,randomUUID()]));
let seconds = 0;
const epoch = Date.parse('2026-01-10T09:00:00.000Z');
let realStart;
const stamp = value => new Date(epoch + value * 1000).toISOString();
const clock = () => new Date(epoch + seconds * 1000 + (realStart ? Date.now() - realStart : 0));
const app = createApp({ path: ':memory:', tokens, clock, tickMs: 25 });
app.listen(0, '127.0.0.1');
await once(app, 'listening');
const address = 'http://127.0.0.1:' + app.address().port;
async function api(path, role, body, status = 200) {
  const response = await fetch(address + '/api/' + path, {
    method: body === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(5000),
    headers: { Authorization: 'Bearer ' + tokens[role], 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  return data;
}
const sample = (at, sensor, temperature) => {
  seconds = at;
  return api('readings', 'sensor', { id: sensor+'-'+at, sensor, time: stamp(at), temperature }, 201);
};
const act = (id, role, action, body = {}) => api('cases/'+id+'/'+action, role, body);
const findings = {
  impact: 'Synthetic records only. Mock inventory isolated pending QA review.',
  containment: 'Moved training stock to the alternate cold room.',
  causeStatus: 'suspected', cause: 'Mock inspection suggests air leakage at the door seal.'
};
const plan = { plan: 'Restore the seal and verify the cold room in service.',
  correctiveAction: 'Replace and fit-test the simulated door seal.',
  preventiveAction: 'Add a seal check to the training maintenance schedule.',
  due: stamp(3600), windowMinutes: 2 };
async function approve(id, returnFirst = false) {
  await act(id,'investigator','submit',{investigation:'Temperature excursion traced to a suspected seal defect.',findings});
  if (returnFirst) {
    await act(id,'qa','return',{reason:'Attach the mock containment record.'});
    await act(id,'investigator','submit',{investigation:'Containment record added. Seal defect remains suspected.',findings});
  }
  await act(id,'qa','approve',plan);
  await act(id,'operator','complete',{evidence:'Synthetic work order verifies replacement and fit test.'});
}
try {
  const good = (await sample(1,'cold-room-1',9.2)).caseId;
  assert.equal((await sample(2,'cold-room-1',9.4)).caseId,good);
  await sample(3,'cold-room-1',5.2);
  await approve(good, true);
  await sample(43,'cold-room-1',5);
  await sample(83,'cold-room-1',5.1);
  await sample(123,'cold-room-1',5.3);
  await act(good,'qa','close');

  const repeat = (await sample(130,'cold-room-1',10)).caseId;
  await sample(131,'cold-room-1',5);
  await approve(repeat);
  const separate = (await sample(141,'cold-room-2',1.3)).caseId;
  assert.equal((await api('cases/'+repeat,'qa')).status,'monitoring');
  const linked = (await sample(151,'cold-room-1',9.9)).caseId;
  const deadline = Date.now()+2500;
  let state;
  do {
    state = await api('cases/'+repeat,'qa');
    if (state.status === 'capa_revision') break;
    await new Promise(resolve => setTimeout(resolve,20));
  } while (Date.now()<deadline);
  assert.equal(state.status,'capa_revision');
  assert.equal(state.audit.find(event=>event.action==='recurrence_detected').detail.relatedCase,linked);
  const exported = await api('cases/'+good+'/export','qa');
  assert.equal(exported.case.audit.at(-1).detail.terminalReading,'cold-room-1-123');
  console.log('Judge scenario passed.');
  console.log('Closed after QA return and monitored fix: #'+good);
  console.log('CAPA revision after matching recurrence: #'+repeat+' linked to #'+linked);
  console.log('Separate cold-room excursion stayed independent: #'+separate);
  if (!verifyOnly) {
    realStart = Date.now();
    console.log('Open '+address+' to inspect the disposable database. Stop with Ctrl+C.');
    for (const [role, token] of Object.entries(tokens)) console.log(role.padEnd(13)+' '+token);
  }
} catch (error) {
  app.close();
  throw error;
} finally {
  if (verifyOnly && app.listening) await new Promise(resolve=>app.close(resolve));
}

