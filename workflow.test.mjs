import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkflow } from './workflow.mjs';

function fixture() {
  const start = Date.parse('2026-01-01T00:00:00.000Z');
  let seconds = 0;
  const iso = value => new Date(start + value * 1000).toISOString();
  const db = createWorkflow(':memory:', () => new Date(iso(seconds)));
  const read = (at, temperature, id = 'r'+at) => {
    seconds = Math.max(at, seconds);
    return db.ingest({ id, sensor: 'cold-room-1', time: iso(at), temperature });
  };
  const plan = { plan: 'Replace door seal', due: iso(90), windowMinutes: 2 };
  const act = (id, role, action, data) => db.transition(id, role, action, data);
  function completed() {
    const id = read(0, 9).caseId;
    read(1, 5);
    act(id, 'investigator', 'submit', { investigation: 'The seal was damaged.' });
    act(id, 'qa', 'approve', plan);
    act(id, 'operator', 'complete', { evidence: 'Replacement documented.' });
    return id;
  }
  return { db, read, act, plan, completed, advance: value => { seconds = value; } };
}

test('groups breaches, safely retries, rejects conflicts, and opens a new excursion after recovery', () => {
  const { db, read } = fixture();
  assert.equal(read(0, 8).caseId, null);
  assert.equal(read(1, 9).caseId, 1);
  assert.equal(read(1, 9).duplicate, true);
  assert.throws(() => read(1, 9.1), { status: 409 });
  assert.equal(read(2, 10).caseId, 1);
  assert.equal(read(3, 6).caseId, null);
  assert.equal(read(4, 1).caseId, 2);
  assert.equal(db.inbox('investigator').length, 2);
  assert.equal(db.detail(1).readings.length, 3);
});

test('enforces roles, preserves versions, and prevents duplicate CAPA approval', () => {
  const { db, read, act, plan } = fixture();
  const id = read(0, 9).caseId;
  assert.throws(() => act(id, 'qa', 'submit', {}), { status: 403 });
  act(id, 'investigator', 'submit', { investigation: 'First version' });
  act(id, 'qa', 'return', { reason: 'Add evidence.' });
  act(id, 'investigator', 'submit', { investigation: 'Second version' });
  act(id, 'qa', 'approve', plan);
  assert.throws(() => act(id, 'qa', 'approve', plan), { status: 409 });
  assert.equal(db.inbox('operator').length, 1);
  assert.deepEqual(db.detail(id).audit.filter(r => r.action === 'submit').map(r => r.detail.investigation),
    ['First version', 'Second version']);
});

test('does not allow closure through a coverage gap', () => {
  const { db, completed, advance, act } = fixture();
  const id = completed();
  advance(121);
  assert.equal(db.detail(id).effectiveness.outcome, 'coverage_gap');
  assert.throws(() => act(id, 'qa', 'close'), { status: 409 });
});

test('closes a monitored case and excludes it from its own draft context', () => {
  const { db, completed, read, act } = fixture();
  const id = completed();
  read(61, 5);
  read(121, 5);
  assert.equal(act(id, 'qa', 'close').status, 'closed');
  assert.equal(db.draftContext(id).examples.length, 0);
});

test('waits for a terminal reading and never accepts a late or out-of-range terminal sample', () => {
  const { db, completed, read, advance, act } = fixture();
  const id = completed();
  read(51, 5);
  read(111, 5);
  advance(121);
  assert.equal(db.detail(id).effectiveness.outcome, 'awaiting_terminal');
  assert.throws(() => act(id, 'qa', 'close'), { status: 409 });
  read(122, 9);
  assert.equal(db.detail(id).effectiveness.outcome, 'coverage_gap');
  advance(172);
  assert.throws(() => act(id, 'qa', 'close'), { status: 409 });
});

test('QA can restart after a coverage gap without changing the original completion record', () => {
  const { db, completed, read, advance, act } = fixture();
  const id = completed();
  const original = db.detail(id).completed;
  advance(121);
  assert.throws(() => act(id, 'qa', 'restart', { reason: 'Gap in readings.' }), { status: 409 });
  read(122, 5);
  act(id, 'qa', 'restart', { reason: 'Monitoring restored.' });
  assert.equal(db.detail(id).completed, original);
  assert.equal(db.detail(id).audit.at(-1).detail.previousStart, original);
  read(182, 5);
  read(242, 5);
  const closed = act(id, 'qa', 'close');
  assert.equal(closed.status, 'closed');
  assert.equal(db.detail(id).audit.at(-1).detail.terminalReading, 'r242');
});

test('flags recurrence and emits one overdue reminder per plan', () => {
  const { db, completed, read, act, advance, plan } = fixture();
  const id = completed();
  assert.equal(read(60, 9).caseId, 2);
  assert.equal(db.tick(), 1);
  assert.equal(db.detail(id).status, 'capa_revision');
  act(id, 'qa', 'revise', plan);
  advance(95);
  assert.equal(db.tick(), 1);
  assert.equal(db.tick(), 0);
  assert.equal(db.detail(id).audit.filter(r => r.action === 'overdue_reminder').length, 1);
});

test('keeps an active breach at CAPA completion from counting as effective', () => {
  const { db, read, act, plan } = fixture();
  const id = read(0, 9).caseId;
  read(1, 5);
  read(2, 9);
  act(id, 'investigator', 'submit', { investigation: 'Seal inspection.' });
  act(id, 'qa', 'approve', plan);
  act(id, 'operator', 'complete', { evidence: 'Seal replaced.' });
  assert.equal(db.detail(id).effectiveness.outcome, 'recurrence');
  assert.throws(() => act(id, 'qa', 'close'), { status: 409 });
});

test('persists notification delivery separately from the inbox', () => {
  const { db, read } = fixture();
  read(0, 9);
  const [notice] = db.pendingSlack();
  assert.equal(notice.recipient, 'investigator');
  db.deliveredSlack(notice.id);
  db.deliveredSlack(notice.id);
  assert.equal(db.pendingSlack().length, 0);
  assert.equal(db.inbox('investigator').length, 1);
});

test('reports omitted readings while keeping the start, recovery, and full excursion range', () => {
  const { db, read } = fixture();
  const id = read(0, 9).caseId;
  for (let second = 1; second <= 500; second++) read(second, second === 250 ? 13.5 : 9);
  read(501, 5);
  const row = db.detail(id);
  assert.equal(row.readings.length, 500);
  assert.equal(row.readings[0].id, 'r0');
  assert.equal(row.readings.at(-1).id, 'r501');
  assert.deepEqual(row.readingSummary, { count: 502, min: 5, max: 13.5, omitted: 2 });
  assert.deepEqual(db.draftContext(id).readingSummary, row.readingSummary);
});

test('dashboard totals reflect case changes and deadlines without waiting for the scheduler', () => {
  const { db, read, act, plan, advance } = fixture();
  assert.equal(db.counts().open, 0);
  const id = read(0, 9).caseId;
  assert.equal(db.counts().open, 1);
  act(id, 'investigator', 'submit', {investigation: 'Synthetic finding.'});
  assert.equal(db.counts().awaitingQA, 1);
  act(id, 'qa', 'approve', plan);
  advance(89);
  assert.equal(db.counts().overdue, 0);
  advance(90);
  assert.equal(db.counts().overdue, 1);
});

test('an opposite-direction excursion is independent and requires triage before closure', () => {
  const { db, read, completed, advance, act } = fixture();
  const id = completed();
  const separate = read(30, 1).caseId;
  assert.notEqual(separate, id);
  assert.equal(db.tick(), 0);
  assert.equal(db.detail(id).effectiveness.separateReading, 'r30');
  read(60, 5);
  read(120, 5);
  advance(121);
  assert.equal(db.detail(id).effectiveness.outcome, 'unrelated_excursion');
  assert.throws(() => act(id, 'qa', 'close'), { status: 409 });
  act(id, 'qa', 'restart', { reason: 'Separate low-temperature case triaged.' });
  assert.equal(db.detail(id).audit.at(-1).detail.separateReading, 'r30');
});

test('groups seeded boundary readings by the direction of consecutive excursions', () => {
  const { db, read } = fixture();
  const temperatures = [1.9, 2, 5, 8, 8.1];
  let random = Number(process.env.DD_TEST_SEED ?? '1') >>> 0;
  let previous = 'normal';
  let expected = 0;
  for (let second = 0; second < 90; second++) {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    const value = temperatures[(random >>> 8) % temperatures.length];
    const direction = value < 2 ? 'low' : value > 8 ? 'high' : 'normal';
    if (direction !== 'normal' && direction !== previous) expected++;
    assert.equal(read(second, value).caseId, direction === 'normal' ? null : expected);
    assert.equal(read(second, value).duplicate, true);
    previous = direction;
  }
  assert.equal(db.counts().total, expected);
});

