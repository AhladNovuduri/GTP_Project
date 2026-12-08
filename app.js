const find = id => document.getElementById(id);
const text = (tag, value, className) => {
  const node = document.createElement(tag);
  node.textContent = value;
  if (className) node.className = className;
  return node;
};
const names = {
  investigating: 'Investigating', qa_review: 'QA review', capa_open: 'CAPA open',
  monitoring: 'Effectiveness monitoring', capa_revision: 'CAPA revision', closed: 'Closed',
  recurrence: 'Recurrence detected', observing: 'Observation window open',
  awaiting_terminal: 'Waiting for a reading at or after the observation window ends',
  coverage_gap: 'Insufficient sensor coverage', passed: 'Effectiveness criteria met'
};
let token = '';
let role = '';
let selected = null;
let dashboardRequest = 0;
let pages = [];
let before;

function message(value, error = false) {
  find('message').textContent = value;
  find('message').classList.toggle('error', error);
}
async function api(path, data) {
  const result = await fetch('/api/' + path, {
    method: data === undefined ? 'GET' : 'POST',
    headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'},
    body: data === undefined ? undefined : JSON.stringify(data)
  });
  const payload = await result.json();
  if (!result.ok) throw new Error(payload.error);
  return payload;
}
function localTime(value) {
  return value ? new Date(value).toLocaleString() : 'Pending';
}
function task(element, handler) {
  element.disabled = true;
  Promise.resolve().then(handler).catch(error => message(error.message, true)).finally(() => {
    element.disabled = false;
  });
}
function list(parent, items, empty) {
  parent.replaceChildren(...(items.length ? items.map(item => text('li', item)) : [text('li', empty)]));
}
function expandable(parent, title, entries) {
  const details = document.createElement('details');
  details.append(text('summary', title));
  const ul = document.createElement('ul');
  list(ul, entries, 'No entries.');
  details.append(ul);
  parent.append(details);
}

async function dashboard() {
  const revision = ++dashboardRequest;
  const caseId = selected;
  const [page, inbox] = await Promise.all([
    api('dashboard' + (before ? '?before=' + before : '')), api('inbox')
  ]);
  if (revision !== dashboardRequest) return;
  const { counts: totals, cases } = page;
  const counts = [
    ['Open deviations', totals.open], ['Awaiting QA review', totals.awaitingQA],
    ['Overdue CAPAs', totals.overdue], ['Monitoring', totals.monitoring]
  ];
  find('stats').replaceChildren(...counts.map(([label, count]) => {
    const node = text('p', label);
    node.prepend(text('strong', count));
    return node;
  }));
  find('cases').replaceChildren(...(cases.length ? cases.map(item => {
    const button = text('button', '#' + item.id + ' · ' + item.sensor + ' · ' + names[item.status], 'caseButton');
    button.setAttribute('aria-current', String(item.id === selected));
    button.onclick = () => task(button, async () => {
      if (selected !== item.id) {
        find('casePanel').replaceChildren(text('h2', 'Deviation #' + item.id), text('p', 'Loading case…'));
      }
      selected = item.id;
      await dashboard();
    });
    return button;
  }) : [text('p', 'No deviations have been recorded.')]));
  const pageControls = find('pages');
  pageControls.replaceChildren();
  for (const [label, show, navigate] of [
    ['Newer cases', pages.length > 0, () => { before = pages.pop(); }],
    ['Older cases', page.hasMore, () => { pages.push(before); before = cases.at(-1).id; }]
  ]) {
    if (!show) continue;
    const button = text('button', label);
    button.onclick = () => task(button, async () => {
      navigate();
      await dashboard();
    });
    pageControls.append(button);
  }
  list(find('inbox'), inbox.map(item => '#' + item.deviation + ' · ' + item.message + ' · ' + localTime(item.time)), 'No notifications.');
  if (caseId !== null) {
    const row = await api('cases/' + caseId);
    if (revision === dashboardRequest) renderCase(row);
  }
}

function actionForm(panel, row, action, label, fields, values = {}) {
  const form = document.createElement('form');
  form.className = 'action';
  const controls = {};
  for (const [name, caption, type] of fields) {
    const wrapper = text('label', caption);
    const control = document.createElement(type === 'textarea' ? 'textarea' : 'input');
    if (type !== 'textarea') control.type = type;
    if (name === 'windowMinutes') {
      control.min = 2;
      control.max = 1440;
    } else if (type === 'textarea') control.maxLength = 4000;
    control.value = values[name] ?? '';
    control.required = true;
    controls[name] = control;
    wrapper.append(control);
    form.append(wrapper);
  }
  const button = text('button', label);
  form.append(button);
  form.onsubmit = event => {
    event.preventDefault();
    task(button, async () => {
      const payload = Object.fromEntries(Object.entries(controls).map(([name, control]) => [
        name, name === 'windowMinutes' ? control.valueAsNumber :
          name === 'due' ? new Date(control.value).toISOString() : control.value
      ]));
      await api('cases/' + row.id + '/' + action, payload);
      await dashboard();
      message('Action saved.');
    });
  };
  panel.append(form);
  return controls;
}
function renderCase(row) {
  const panel = find('casePanel');
  panel.replaceChildren(text('h2', 'Deviation #' + row.id),
    text('p', names[row.status] + ' · ' + row.sensor + ' · ' + row.direction + ' excursion'),
    text('p', 'Opened ' + localTime(row.opened) + ' · Excursion ended ' + localTime(row.excursion_end)));
  if (row.investigation) panel.append(text('h3', 'Investigation'), text('p', row.investigation, 'caseText'));
  if (row.plan) panel.append(text('h3', 'CAPA'), text('p', row.plan, 'caseText'),
    text('p', 'Owner: ' + row.capa_owner + ' · Due: ' + localTime(row.due) + ' · Observation: ' + row.window_minutes + ' min'));
  if (row.completion) panel.append(text('p', 'Completion evidence: ' + row.completion, 'caseText'));
  if (row.effectiveness) panel.append(text('p', names[row.effectiveness.outcome]));
  if (row.recurrence) panel.append(text('p', 'Recurrence reading: ' + row.recurrence));
  if (row.verified) panel.append(text('p', 'QA closure: ' + localTime(row.verified)));

  expandable(panel, readingLabel('Excursion readings', row.readingSummary),
    row.readings.map(r => localTime(r.time) + ' · ' + r.temperature + ' °C · ' + r.id));
  expandable(panel, 'Audit history', row.audit.map(event =>
    localTime(event.time) + ' · ' + event.actor + ' · ' + event.action + ' · ' + JSON.stringify(event.detail)));
  const plan = [['plan', 'CAPA plan', 'textarea'], ['due', 'Due date and time', 'datetime-local'],
    ['windowMinutes', 'Observation window (minutes)', 'number']];
  if (role === 'investigator' && row.status === 'investigating') {
    const fields = actionForm(panel, row, 'submit', 'Submit for QA review',
      [['investigation','Investigation summary','textarea']], row);
    const draft = text('button', 'Prepare draft');
    panel.append(draft);
    draft.onclick = () => task(draft, async () => {
      const result = await api('cases/' + row.id + '/draft', {});
      if (!draft.isConnected) return;
      const output = document.createElement('div');
      output.append(text('h3', 'Draft workspace'));
      if (result.draft) {
        const use = text('button', 'Use draft as investigation');
        use.onclick = () => {
          if (fields.investigation.value.trim() && !confirm('Replace the current investigation text?')) return;
          fields.investigation.value = result.draft;
          fields.investigation.focus();
        };
        output.append(text('pre', result.draft), text('p', 'Review the draft against the evidence before submitting.'), use);
      } else output.append(text('p', 'AI drafting is unconfigured. Use the source readings and prior cases below.'));
      expandable(output, readingLabel('Draft evidence', result.readingSummary),
        result.evidence.map(r => r.id + ' · ' + r.temperature + ' °C · ' + localTime(r.time)));
      expandable(output, 'Similar closed cases', result.examples.map(r => '#' + r.id + ' · ' + r.investigation + ' · ' + r.plan));
      draft.parentElement.querySelector('#draftOutput')?.remove();
      output.id = 'draftOutput';
      panel.append(output);
    });
  }
  if (role === 'qa' && row.status === 'qa_review') {
    actionForm(panel, row, 'approve', 'Approve and assign CAPA',
      [['investigation', 'Reviewed investigation', 'textarea'], ...plan],
      {investigation: row.investigation, windowMinutes: 2});
    actionForm(panel, row, 'return', 'Return investigation', [['reason','Reason for return','textarea']]);
  }
  if (role === 'qa' && row.status === 'capa_revision') {
    actionForm(panel, row, 'revise', 'Assign revised CAPA', plan, {plan: row.plan, windowMinutes: row.window_minutes});
  }
  if (role === 'operator' && row.status === 'capa_open') {
    actionForm(panel, row, 'complete', 'Submit completion evidence', [['evidence','Completion evidence','textarea']]);
  }
  if (role === 'qa' && row.effectiveness?.outcome === 'passed') {
    actionForm(panel, row, 'close', 'Verify and close', []);
  }
  if (role === 'qa' && row.effectiveness?.outcome === 'coverage_gap') {
    actionForm(panel, row, 'restart', 'Restart observation', [['reason','Reason for restart','textarea']]);
  }
}

function readingLabel(label, summary) {
  if (!summary?.omitted) return label;
  return label + ' · first and last 250 of ' + summary.count + ' · range ' + summary.min + ' to ' + summary.max + ' °C';
}

find('login').onsubmit = event => {
  event.preventDefault();
  task(event.submitter, async () => {
    token = new FormData(find('login')).get('token').trim();
    try {
      role = (await api('session')).role;
      if (role !== 'sensor') await dashboard();
    } catch (error) {
      token = '';
      role = '';
      throw error;
    }
    find('who').textContent = 'Signed in as ' + role;
    find('login').reset();
    find('login').hidden = true;
    find('signout').hidden = false;
    find('sensor').hidden = role !== 'sensor';
    find('dashboard').hidden = role === 'sensor';
    message('');
  });
};
find('signout').onclick = () => location.reload();
find('refresh').onclick = event => task(event.currentTarget, async () => {
  await dashboard();
  message('Dashboard refreshed.');
});
find('reading').onsubmit = event => {
  event.preventDefault();
  task(event.submitter, async () => {
    const payload = await api('readings', {id: crypto.randomUUID(), sensor: 'cold-room-1',
      temperature: find('reading').elements.temperature.valueAsNumber});
    message(payload.caseId ? 'Reading stored in deviation #' + payload.caseId + '.' : 'Reading stored.');
  });
};

