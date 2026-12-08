import { DatabaseSync } from 'node:sqlite';

export class WorkflowError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export function createWorkflow(path, clock = () => new Date()) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS sensors(id TEXT PRIMARY KEY, low REAL NOT NULL, high REAL NOT NULL, cadence INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS deviations(
      id INTEGER PRIMARY KEY, sensor TEXT NOT NULL REFERENCES sensors(id), direction TEXT NOT NULL,
      opened TEXT NOT NULL, excursion_end TEXT, status TEXT NOT NULL,
      owner TEXT NOT NULL, investigation TEXT, plan TEXT, capa_owner TEXT, due TEXT,
      window_minutes INTEGER, completion TEXT, completed TEXT, verified TEXT,
      recurrence TEXT, reminder_sent INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_excursion ON deviations(sensor) WHERE excursion_end IS NULL;
    CREATE TABLE IF NOT EXISTS readings(
      id TEXT PRIMARY KEY, sensor TEXT NOT NULL REFERENCES sensors(id), time TEXT NOT NULL,
      temperature REAL NOT NULL, UNIQUE(sensor,time)
    );
    CREATE TABLE IF NOT EXISTS audit(
      id INTEGER PRIMARY KEY, deviation INTEGER NOT NULL REFERENCES deviations(id),
      time TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS inbox(
      id INTEGER PRIMARY KEY, deviation INTEGER NOT NULL REFERENCES deviations(id),
      time TEXT NOT NULL, recipient TEXT NOT NULL, message TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS slack_delivery(
      notification INTEGER PRIMARY KEY REFERENCES inbox(id), delivered TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS case_evidence(
      deviation INTEGER PRIMARY KEY REFERENCES deviations(id),
      investigation TEXT, capa TEXT
    );
    CREATE INDEX IF NOT EXISTS audit_deviation ON audit(deviation,id);
    CREATE INDEX IF NOT EXISTS inbox_recipient ON inbox(recipient,id);
    CREATE INDEX IF NOT EXISTS deviations_due ON deviations(due)
      WHERE status='capa_open' AND reminder_sent=0;
    CREATE INDEX IF NOT EXISTS deviations_monitoring ON deviations(id) WHERE status='monitoring';
    INSERT OR IGNORE INTO sensors VALUES ('cold-room-1',2,8,60);
    INSERT OR IGNORE INTO sensors VALUES ('cold-room-2',2,8,60);
  `);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const now = () => clock().toISOString();
  let dashboardCounts;
  function atomic(operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const changes = get('SELECT total_changes() AS n').n;
      const result = operation();
      db.exec('COMMIT');
      if (get('SELECT total_changes() AS n').n !== changes) dashboardCounts = undefined;
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function audit(id, actor, action, detail = {}) {
    run('INSERT INTO audit(deviation,time,actor,action,detail) VALUES (?,?,?,?,?)',
      id, now(), actor, action, JSON.stringify(detail));
  }
  function notify(id, recipient, message) {
    run('INSERT INTO inbox(deviation,time,recipient,message) VALUES (?,?,?,?)', id, now(), recipient, message);
  }
  function lookup(id) {
    const row = get('SELECT * FROM deviations WHERE id=?', id);
    if (!row) throw new WorkflowError('Deviation does not exist.', 404);
    return row;
  }
  function required(value, label, limit = 4000) {
    if (typeof value !== 'string' || !value.trim() || value.length > limit) {
      throw new WorkflowError(label + ' is required and must be at most ' + limit + ' characters.');
    }
    return value.trim();
  }
  function timestamp(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)) {
      throw new WorkflowError('Use a UTC ISO timestamp with milliseconds.');
    }
    const date = new Date(value);
    if (!Number.isFinite(+date) || date.toISOString() !== value) throw new WorkflowError('Invalid timestamp.');
    return value;
  }
  function direction(sensor, temperature) {
    return temperature < sensor.low ? 'low' : temperature > sensor.high ? 'high' : null;
  }
  function evidenceRecord(id) {
    const record = get('SELECT investigation,capa FROM case_evidence WHERE deviation=?', id);
    return {
      investigation: record?.investigation ? JSON.parse(record.investigation) : null,
      capa: record?.capa ? JSON.parse(record.capa) : null
    };
  }
  function saveEvidence(id, section, record) {
    const previous = evidenceRecord(id);
    const values = { ...previous, [section]: record };
    run(`INSERT INTO case_evidence VALUES (?,?,?) ON CONFLICT(deviation) DO UPDATE
      SET investigation=excluded.investigation,capa=excluded.capa`,
      id, JSON.stringify(values.investigation), JSON.stringify(values.capa));
  }
  function scopeFor(row) {
    return evidenceRecord(row.id).capa?.scope ?? {
      ...get('SELECT low,high,cadence FROM sensors WHERE id=?', row.sensor),
      asset: row.sensor, failureMode: row.direction, windowMinutes: row.window_minutes
    };
  }
  function investigationFields(input) {
    if (input.findings === undefined) return null;
    const findings = input.findings;
    if (!findings || !['unknown', 'suspected', 'confirmed'].includes(findings.causeStatus)) {
      throw new WorkflowError('Choose an investigation cause status.');
    }
    return {
      impact: required(findings.impact, 'Impact', 2000),
      containment: required(findings.containment, 'Containment', 2000),
      causeStatus: findings.causeStatus,
      cause: required(findings.cause, 'Cause or open question', 2000)
    };
  }
  function ingest(input) {
    const id = required(input.id, 'Reading ID', 100);
    const sensor = get('SELECT * FROM sensors WHERE id=?', required(input.sensor, 'Sensor', 100));
    if (!sensor) throw new WorkflowError('Unknown sensor.', 404);
    const hasTime = Object.hasOwn(input, 'time');
    const suppliedTime = hasTime ? timestamp(input.time) : null;
    const temperature = input.temperature;
    if (!Number.isFinite(temperature) || temperature < -273.15 || temperature > 100) {
      throw new WorkflowError('Temperature must be numeric and within the configured sensor input range.');
    }
    return atomic(() => {
      const existing = get('SELECT * FROM readings WHERE id=?', id);
      if (existing) {
        if (existing.sensor !== sensor.id || (hasTime && existing.time !== suppliedTime) ||
            existing.temperature !== temperature) {
          throw new WorkflowError('Reading ID already exists with different data.', 409);
        }
        return { duplicate: true };
      }
      const received = now();
      const time = suppliedTime ?? received;
      if (time > received) throw new WorkflowError('Future readings are rejected.');
      const last = get('SELECT time FROM readings WHERE sensor=? ORDER BY time DESC LIMIT 1', sensor.id);
      if (last && last.time >= time) throw new WorkflowError('Reading timestamp must advance for this sensor.', 409);
      run('INSERT INTO readings VALUES (?,?,?,?)', id, sensor.id, time, temperature);
      const breach = direction(sensor, temperature);
      const episode = get('SELECT id,direction FROM deviations WHERE sensor=? AND excursion_end IS NULL', sensor.id);
      if (episode && episode.direction !== breach) {
        run('UPDATE deviations SET excursion_end=? WHERE id=?', time, episode.id);
        audit(episode.id, 'sensor', 'excursion_ended', { reading: id, time });
      }
      if (!breach || episode?.direction === breach) return { duplicate: false, caseId: breach ? episode.id : null };
      const opened = run(`INSERT INTO deviations(sensor,direction,opened,status,owner)
        VALUES (?,?,?,'investigating','investigator')`, sensor.id, breach, time).lastInsertRowid;
      audit(opened, 'sensor', 'deviation_opened', { reading: id, temperature, low: sensor.low, high: sensor.high });
      notify(opened, 'investigator', 'New temperature deviation assigned.');
      return { duplicate: false, caseId: opened };
    });
  }
  function check(row) {
    const scope = scopeFor(row);
    const event = get("SELECT detail FROM audit WHERE deviation=? AND action IN ('complete','restart') ORDER BY id DESC LIMIT 1", row.id);
    const start = (event && JSON.parse(event.detail).restarted) || row.completed;
    const end = new Date(Date.parse(start) + scope.windowMinutes * 60000).toISOString();
    const readings = all('SELECT * FROM readings WHERE sensor=? AND time>=? AND time<? ORDER BY time',
      scope.asset, start, end);
    const terminal = get('SELECT * FROM readings WHERE sensor=? AND time>=? ORDER BY time LIMIT 1',
      scope.asset, end);
    const baseline = get('SELECT * FROM readings WHERE sensor=? AND time<=? ORDER BY time DESC LIMIT 1',
      scope.asset, start);
    const cadence = scope.cadence * 1000;
    const windowReadings = [
      ...(baseline?.time < start && Date.parse(start) - Date.parse(baseline.time) <= cadence ? [baseline] : []),
      ...readings, ...(terminal?.time === end ? [terminal] : [])
    ];
    const recurrence = windowReadings.find(reading => direction(scope, reading.temperature) === scope.failureMode);
    if (recurrence) {
      const related = get(`SELECT id FROM deviations WHERE sensor=? AND direction=? AND opened<=?
        AND (excursion_end IS NULL OR excursion_end>?) ORDER BY opened DESC LIMIT 1`,
        scope.asset, scope.failureMode, recurrence.time, recurrence.time);
      return { outcome: 'recurrence', reading: recurrence.id, relatedCase: related?.id ?? null, start, end };
    }
    const unrelated = windowReadings.find(reading => direction(scope, reading.temperature));
    if (now() < end) return { outcome: 'observing', end, separateReading: unrelated?.id ?? null };
    if (unrelated) return { outcome: 'unrelated_excursion', end, separateReading: unrelated.id };
    let prior = Date.parse(start);
    for (const reading of readings) {
      const current = Date.parse(reading.time);
      if (current - prior > cadence) return { outcome: 'coverage_gap', end };
      prior = current;
    }
    if (Date.parse(end) - prior > cadence) {
      return { outcome: 'coverage_gap', end };
    }
    if (!terminal && Date.parse(now()) <= prior + cadence) return { outcome: 'awaiting_terminal', end };
    if (!terminal || Date.parse(terminal.time) - prior > cadence || direction(scope, terminal.temperature)) {
      return { outcome: 'coverage_gap', end };
    }
    return { outcome: 'passed', start, end, terminalReading: terminal.id, readingsChecked: windowReadings.length +
      (terminal.time === end ? 0 : 1), scope };
  }
  function transition(id, actor, action, input = {}) {
    return atomic(() => {
      const row = lookup(id);
      const allowed = {
        submit: ['investigator', ['investigating']],
        return: ['qa', ['qa_review']],
        approve: ['qa', ['qa_review']],
        complete: ['operator', ['capa_open']],
        revise: ['qa', ['capa_revision']],
        restart: ['qa', ['monitoring']],
        close: ['qa', ['monitoring']]
      };
      const rule = Object.hasOwn(allowed, action) ? allowed[action] : null;
      if (!rule) throw new WorkflowError('Unknown action.', 404);
      if (actor !== rule[0]) throw new WorkflowError('This role cannot perform the action.', 403);
      if (!rule[1].includes(row.status)) throw new WorkflowError('Action is unavailable in the current state.', 409);
      let detail;
      if (action === 'submit') {
        detail = { investigation: required(input.investigation, 'Investigation') };
        const findings = investigationFields(input);
        if (findings) {
          detail.findings = findings;
          saveEvidence(id, 'investigation', findings);
        }
        run("UPDATE deviations SET investigation=?,status='qa_review' WHERE id=?", detail.investigation, id);
        notify(id, 'qa', 'Investigation awaits QA review.');
      } else if (action === 'return') {
        detail = { reason: required(input.reason, 'Return reason') };
        run("UPDATE deviations SET status='investigating' WHERE id=?", id);
        notify(id, row.owner, 'QA returned the investigation. See the audit trail for the reason.');
      } else if (action === 'approve' || action === 'revise') {
        const due = timestamp(input.due);
        const minutes = input.windowMinutes;
        if (due <= now()) throw new WorkflowError('CAPA due date must be in the future.');
        if (!Number.isInteger(minutes) || minutes < 2 || minutes > 1440) {
          throw new WorkflowError('Observation window must be 2–1440 whole minutes.');
        }
        detail = { plan: required(input.plan, 'CAPA plan'), due, windowMinutes: minutes, owner: 'operator' };
        const sensor = get('SELECT low,high,cadence FROM sensors WHERE id=?', row.sensor);
        detail.capa = {
          scope: { ...sensor, asset: row.sensor, failureMode: row.direction, windowMinutes: minutes },
          correctiveAction: input.correctiveAction === undefined ? detail.plan :
            required(input.correctiveAction, 'Corrective action', 2000),
          preventiveAction: input.preventiveAction === undefined ? null :
            required(input.preventiveAction, 'Preventive action', 2000)
        };
        saveEvidence(id, 'capa', detail.capa);
        if (action === 'approve' && input.investigation !== undefined) {
          detail.investigation = required(input.investigation, 'Reviewed investigation');
          run('UPDATE deviations SET investigation=? WHERE id=?', detail.investigation, id);
        }
        if (action === 'approve' && input.findings !== undefined) {
          detail.findings = investigationFields(input);
          saveEvidence(id, 'investigation', detail.findings);
        }
        run(`UPDATE deviations SET status='capa_open',plan=?,due=?,window_minutes=?,capa_owner='operator',
          completion=NULL,completed=NULL,recurrence=NULL,reminder_sent=0 WHERE id=?`,
          detail.plan, due, minutes, id);
        notify(id, 'operator', 'CAPA action assigned.');
      } else if (action === 'complete') {
        if (!row.excursion_end) throw new WorkflowError('The sensor must show the excursion has ended.', 409);
        detail = { evidence: required(input.evidence, 'Completion evidence') };
        run("UPDATE deviations SET status='monitoring',completion=?,completed=? WHERE id=?", detail.evidence, now(), id);
        notify(id, 'qa', 'CAPA submitted for effectiveness monitoring.');
      } else if (action === 'restart') {
        const previous = check(row);
        if (!['coverage_gap', 'unrelated_excursion'].includes(previous.outcome)) {
          throw new WorkflowError('Restart requires a coverage gap or separately triaged excursion.', 409);
        }
        const sensor = get('SELECT * FROM sensors WHERE id=?', row.sensor);
        const last = get('SELECT * FROM readings WHERE sensor=? ORDER BY time DESC LIMIT 1', row.sensor);
        const restarted = now();
        if (!last || direction(sensor, last.temperature) ||
            Date.parse(restarted) - Date.parse(last.time) > sensor.cadence * 1000) {
          throw new WorkflowError('Send a fresh in-range reading before restarting monitoring.', 409);
        }
        detail = { reason: required(input.reason, 'Restart reason'),
          previousStart: new Date(Date.parse(previous.end) - row.window_minutes * 60000).toISOString(),
          previousEnd: previous.end, previousOutcome: previous.outcome,
          separateReading: previous.separateReading ?? null, restarted, baselineReading: last.id };
      } else {
        detail = check(row);
        if (detail.outcome !== 'passed') throw new WorkflowError('Effectiveness criteria are not met: ' + detail.outcome, 409);
        run("UPDATE deviations SET status='closed',verified=? WHERE id=?", now(), id);
      }
      audit(id, actor, action, detail);
      return lookup(id);
    });
  }
  function tick() {
    return atomic(() => {
      let changed = 0;
      for (const row of all("SELECT * FROM deviations WHERE status='monitoring' OR (status='capa_open' AND reminder_sent=0 AND due<=?)", now())) {
        if (row.status === 'capa_open') {
          run('UPDATE deviations SET reminder_sent=1 WHERE id=?', row.id);
          audit(row.id, 'scheduler', 'overdue_reminder');
          notify(row.id, row.capa_owner, 'CAPA is overdue.');
          changed++;
          continue;
        }
        const result = check(row);
        if (result.outcome !== 'recurrence') continue;
        run("UPDATE deviations SET status='capa_revision',recurrence=? WHERE id=?", result.reading, row.id);
        audit(row.id, 'scheduler', 'recurrence_detected', result);
        notify(row.id, 'qa', 'Recurrence detected. CAPA requires revision.');
        changed++;
      }
      return changed;
    });
  }
  function excursionEvidence(row) {
    const bounds = [row.sensor, row.opened, row.excursion_end ?? now()];
    const where = 'FROM readings WHERE sensor=? AND time>=? AND time<=?';
    const stats = get('SELECT COUNT(*) AS count, MIN(temperature) AS min, MAX(temperature) AS max ' + where, ...bounds);
    const readings = all('SELECT * ' + where + ' ORDER BY time LIMIT ?', ...bounds, stats.count > 500 ? 250 : 500);
    if (stats.count > 500) {
      readings.push(...all('SELECT * ' + where + ' ORDER BY time DESC LIMIT 250', ...bounds).reverse());
    }
    return { readings, readingSummary: { ...stats, omitted: stats.count - readings.length } };
  }
  function detail(id) {
    const row = lookup(id);
    return {
      ...row,
      evidence: evidenceRecord(id),
      effectiveness: row.status === 'monitoring' ? check(row) : null,
      ...excursionEvidence(row),
      audit: all('SELECT * FROM audit WHERE deviation=? ORDER BY id', id).map(event => ({
        ...event, detail: JSON.parse(event.detail)
      }))
    };
  }
  function draftContext(id) {
    const row = lookup(id);
    const { readings, readingSummary } = excursionEvidence(row);
    return {
      evidence: readings,
      readingSummary,
      examples: all(`SELECT id,investigation,plan FROM deviations WHERE id<>? AND sensor=?
        AND direction=? AND status='closed' ORDER BY id DESC LIMIT 3`, id, row.sensor, row.direction)
    };
  }
  function counts() {
    const time = now();
    const version = get('PRAGMA data_version').data_version;
    if (dashboardCounts?.version === version && dashboardCounts.asOf <= time &&
        (!dashboardCounts.nextDue || time < dashboardCounts.nextDue)) return dashboardCounts.value;
    const totals = get(`SELECT COUNT(*) AS total,
      COUNT(CASE WHEN status<>'closed' THEN 1 END) AS open,
      COUNT(CASE WHEN status='qa_review' THEN 1 END) AS awaitingQA,
      COUNT(CASE WHEN status='capa_open' AND due<=? THEN 1 END) AS overdue,
      COUNT(CASE WHEN status='monitoring' THEN 1 END) AS monitoring,
      MIN(CASE WHEN status='capa_open' AND due>? THEN due END) AS nextDue FROM deviations`, time, time);
    const { nextDue, ...value } = totals;
    dashboardCounts = { version, asOf: time, nextDue, value };
    return value;
  }
  return {
    ingest, transition, tick, detail, draftContext,
    exportCase: id => ({ schemaVersion: 1, generatedAt: now(), case: detail(id) }),
    draftRevision: id => lookup(id).status === 'investigating'
      ? get('SELECT COALESCE(MAX(id),0) AS revision FROM audit WHERE deviation=?', id).revision : null,
    list: (before, limit = 100) => all(`SELECT id,sensor,direction,opened,status,owner,capa_owner,due,
      CASE WHEN status='capa_open' AND due<=? THEN 1 ELSE 0 END AS overdue
      FROM deviations WHERE id<=? ORDER BY id DESC LIMIT ?`,
      now(), before === undefined ? Number.MAX_SAFE_INTEGER : before - 1, limit),
    counts,
    inbox: (role, before) => all('SELECT * FROM inbox WHERE recipient=? AND id<=? ORDER BY id DESC LIMIT 100',
      role, before === undefined ? Number.MAX_SAFE_INTEGER : before - 1),
    pendingSlack: () => all(`SELECT i.id,i.deviation,i.recipient,i.message FROM inbox i
      LEFT JOIN slack_delivery s ON i.id=s.notification WHERE s.notification IS NULL ORDER BY i.id LIMIT 10`),
    deliveredSlack: id => run('INSERT OR IGNORE INTO slack_delivery VALUES (?,?)', id, now()),
    close: () => db.close()
  };
}

