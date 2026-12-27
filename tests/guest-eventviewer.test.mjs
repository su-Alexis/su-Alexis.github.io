// Layer 2 Event Viewer (Spray and pray, #1047): the real app (ui/guest-eventviewer.js, dc01's
// Security log) with a minimal, non-rendering DOM, after tests/guest-mail.test.mjs. Covers
// which VMs get it, what it lists, the Event IDs filter (valid, refused, never echoed), the
// mission events it sends (and does not resend on a redraw), the details pane, and new
// evidence arriving through the real shared trail (ui/lab-progress.js addEvidence). Layout,
// colours and real keyboard focus are checked in the browser, not here. No network, no
// timers; storage is an in-memory stub, fresh for every test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventViewerApp, parseEventIds, taskCategory, EVENT_SOURCE, FILTER_PROBLEM, FILTER_LIMITS } from '../site/assets/js/ui/guest-eventviewer.js';
import { hasEventLog, securityLog } from '../site/assets/js/features/winevents.js';
import { VMS } from '../site/assets/js/data/commands.js';
import { addEvidence, progressChanged, resetMissions } from '../site/assets/js/ui/lab-progress.js';

class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = new Map(); this.listeners = new Map(); this.scrollTop = 0; this.disabled = false; this.value = ''; }
  setAttribute(key, value) { this.attrs.set(key, String(value)); }
  getAttribute(key) { return this.attrs.get(key) ?? null; }
  hasAttribute(key) { return this.attrs.has(key); }
  appendChild(node) { this.children.push(node); return node; }
  append(...nodes) { this.children.push(...nodes); }
  addEventListener(type, fn) { this.listeners.set(type, fn); }
  focus() { if (!this.disabled) document.activeElement = this; }
  click() { if (!this.disabled) { this.focus(); this.listeners.get('click')?.(); } }
  // A key pressed while this element has the keyboard; it bubbles to the ancestors' listeners.
  press(key, path = []) {
    const event = { key, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    for (const node of [this, ...path]) node.listeners.get('keydown')?.(event);
    return event;
  }
  classes() { return (this.className || '').split(' '); }
  findAll(predicate) { return this.children.flatMap((node) => (node instanceof Element ? [...(predicate(node) ? [node] : []), ...node.findAll(predicate)] : [])); }
  querySelector(selector) { return this.findAll((node) => node.classes().includes(selector.slice(1)))[0] || null; }
}

function setup(t, { seat = 'dc01', load } = {}) {
  const stored = new Map();
  globalThis.window = { localStorage: { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: (key) => stored.delete(key) } };
  globalThis.document = { activeElement: null, createElement: (tag) => new Element(tag), createTextNode: (text) => ({ text }) };
  const vm = VMS.find((entry) => entry.id === seat);
  let body = null;
  let title = '';
  let open = false;
  let opens = 0;
  let paints = 0;
  const events = [];
  let destroy = () => {};
  const openViewer = eventViewerApp({
    vm, load,
    windows: {
      isOpen: (id) => open && id === 'eventvwr',
      open: (id, name, node) => { opens++; open = true; if (node) { body = node; title = name; } return {}; },
      retitle: (app, name, node) => { paints++; title = name; body = node; },
    },
    life: { onDestroy: (fn) => { destroy = fn; t.after(fn); } },
    onEvent: (type, value) => events.push([type, value]),
  });
  const all = (cls) => body.findAll((node) => node.classes().includes(cls));
  const one = (cls) => all(cls)[0] || null;
  const cells = (row) => row.children.map((cell) => cell.textContent);
  return {
    openViewer, events, all, one,
    get body() { return body; }, get title() { return title; }, get opens() { return opens; }, get paints() { return paints; },
    close: () => { open = false; },
    destroy: () => destroy(),
    rows: () => all('ev-row').map(cells),
    row: (time) => all('ev-row').find((node) => node.children[1].textContent === time),
    button: (text) => body.findAll((node) => node.tag === 'button' && node.textContent === text)[0] || null,
    field: () => one('ev-filter-input'),
    count: () => one('ev-total').textContent,
    filtered: () => one('ev-filtered')?.textContent ?? null,
    problem: () => one('ev-problem')?.textContent ?? null,
    empty: () => all('ev-empty').map((node) => node.textContent),
    pairs: (cls) => Object.fromEntries(all(cls).map((node) => [node.children[0].textContent, node.children[1].textContent])),
    // Every string the drawing shows (text, attribute values, the placeholder, the title),
    // but not the field's own value: where typed text must never turn up.
    shown: () => {
      const out = [title];
      const walk = (node) => {
        if (!(node instanceof Element)) { if (node && typeof node.text === 'string') out.push(node.text); return; }
        if (typeof node.textContent === 'string') out.push(node.textContent);
        if (typeof node.placeholder === 'string') out.push(node.placeholder);
        out.push(...node.attrs.values());
        node.children.forEach(walk);
      };
      walk(body);
      return out;
    },
    // Opens the Filter Current Log field, types into it and presses Apply.
    filter(text) {
      if (!this.field()) this.button('Filter Current Log...').click();
      this.field().value = text;
      this.button('Apply').click();
    },
  };
}

// dc01's Security log as the list should show it: one row of cells per event, newest first.
const expectedRows = (flags) => securityLog('dc01', flags).map((event) => [event.keywords, event.time, EVENT_SOURCE, String(event.id), taskCategory(event.id)]);
const SPRAY = ['e-dc01-kerb-fail-mchen-parrot01', 'e-dc01-kerb-fail-svc-backup-parrot01'];

test('only dc01, the machine with an event log, gets the app', (t) => {
  assert.deepEqual(VMS.filter((vm) => hasEventLog(vm.id)).map((vm) => vm.id), ['dc01']);
  let subscribed = 0;
  globalThis.document = { activeElement: null, createElement: (tag) => new Element(tag), createTextNode: (text) => ({ text }) };
  const windows = { isOpen: () => false, open: () => ({}), retitle: () => {} };
  for (const vm of VMS) {
    const life = { onDestroy: (fn) => { subscribed++; t.after(fn); } };
    const open = eventViewerApp({ vm, windows, life, onEvent: () => {} });
    if (vm.id === 'dc01') assert.equal(typeof open, 'function', vm.id);
    else assert.equal(open, null, vm.id);
  }
  assert.equal(eventViewerApp({ vm: null, windows, life: { onDestroy: () => {} } }), null);
  assert.equal(subscribed, 1, 'only the dc01 app listens for progress');
});

test("the list shows dc01's authored events newest first, with the Security log's columns", (t) => {
  const app = setup(t);
  app.openViewer();
  assert.equal(app.title, 'Event Viewer');
  assert.deepEqual(app.events, [['app', 'eventvwr']]);
  assert.deepEqual(app.one('ev-columns').children.map((cell) => cell.textContent), ['Keywords', 'Date and Time', 'Source', 'Event ID', 'Task Category']);
  assert.deepEqual(app.rows(), expectedRows([]));
  assert.deepEqual(app.rows(), [
    ['Audit Success', '10/11/2026 8:02:31 AM', 'Macrosoft Winbows security auditing.', '4624', 'Logon'],
    ['Audit Success', '10/11/2026 8:02:31 AM', 'Macrosoft Winbows security auditing.', '4768', 'Kerberos Authentication Service'],
    ['Audit Success', '10/10/2026 5:31:09 PM', 'Macrosoft Winbows security auditing.', '4634', 'Logoff'],
    ['Audit Success', '10/10/2026 5:02:44 PM', 'Macrosoft Winbows security auditing.', '4624', 'Logon'],
    ['Audit Success', '10/10/2026 5:02:44 PM', 'Macrosoft Winbows security auditing.', '4768', 'Kerberos Authentication Service'],
  ]);
  assert.equal(app.one('ev-log-name').textContent, 'Security');
  assert.equal(app.count(), 'Number of events: 5');
  assert.equal(app.filtered(), null, 'no filter line until a filter applies');
  // The console tree: one log, the one showing.
  assert.deepEqual(app.all('ev-node-label').map((node) => node.textContent), ['Event Viewer (Local)', 'Winbows Logs', 'Security']);
  assert.equal(app.all('ev-node-label').find((node) => node.getAttribute('aria-current') === 'true').textContent, 'Security');
  // The newest event has the keyboard but is not opened; the details pane waits.
  const first = app.all('ev-row')[0];
  assert.equal(document.activeElement, first);
  assert.equal(first.getAttribute('aria-pressed'), 'false');
  assert.equal(first.getAttribute('aria-label'), 'Audit Success. 10/11/2026 8:02:31 AM. Event 4624, Logon.');
  assert.deepEqual(app.empty(), ['Select an event to see its details.']);
  assert.equal(app.field(), null, 'the filter field shows only from Filter Current Log...');
  assert.equal(app.button('Clear Filter'), null);
  // Parody names only.
  assert.ok(!app.shown().some((text) => /Microsoft|Windows/.test(text)));
});

test('the Task Category column follows the fixed map', () => {
  assert.equal(taskCategory(4624), 'Logon');
  assert.equal(taskCategory(4634), 'Logoff');
  assert.equal(taskCategory(4768), 'Kerberos Authentication Service');
  assert.equal(taskCategory(4771), 'Kerberos Authentication Service');
  for (const id of [4740, 4724, 4738]) assert.equal(taskCategory(id), 'User Account Management');
  for (const id of [1102, 4625, 0]) assert.equal(taskCategory(id), 'Other');
});

test('a valid filter narrows the list and reports each Event ID once per window', (t) => {
  const app = setup(t);
  addEvidence(SPRAY);
  app.openViewer();
  assert.equal(app.count(), 'Number of events: 7');
  const toggle = app.button('Filter Current Log...');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  toggle.click();
  assert.equal(app.button('Filter Current Log...').getAttribute('aria-expanded'), 'true');
  const field = app.field();
  assert.equal(document.activeElement, field, 'opening the filter puts the keyboard in the field');
  assert.equal(field.placeholder, '<All Event IDs>');
  assert.equal(field.getAttribute('maxlength'), String(FILTER_LIMITS.raw));
  assert.equal(app.problem(), '');
  app.filter(' 4771 ');
  assert.deepEqual(app.rows(), expectedRows(SPRAY).filter((row) => row[3] === '4771'));
  assert.equal(app.rows().length, 2);
  assert.equal(app.filtered(), 'Filtered: Log: Security; Event IDs: 4771. Number of events: 2');
  assert.equal(app.count(), 'Number of events: 7', 'the log still holds every event');
  assert.equal(document.activeElement, app.button('Apply'), 'Apply keeps the keyboard');
  assert.deepEqual(app.events, [['app', 'eventvwr'], ['opened', 'eventlog/security/4771']]);
  // Applying it again, a progress redraw and raising the window send no second event, and
  // the field keeps its text (the same element in every drawing).
  app.button('Apply').click();
  progressChanged();
  app.openViewer();
  assert.equal(app.opens, 2, 'raising, not a second window');
  assert.equal(app.field(), field);
  assert.equal(field.value, ' 4771 ');
  assert.deepEqual(app.events, [['app', 'eventvwr'], ['opened', 'eventlog/security/4771'], ['app', 'eventvwr']]);
  // A list of Ids: only the new one is reported. Enter in the field applies too.
  app.filter('4771, 4624,4771');
  assert.equal(app.filtered(), 'Filtered: Log: Security; Event IDs: 4771, 4624. Number of events: 4');
  assert.deepEqual(app.rows().map((row) => row[3]), ['4771', '4771', '4624', '4624']);
  field.value = '4768';
  field.focus();
  const enter = field.press('Enter');
  assert.ok(enter.defaultPrevented);
  assert.deepEqual(app.rows().map((row) => row[3]), ['4768', '4768']);
  assert.equal(document.activeElement, field, 'Enter keeps the keyboard in the field');
  // A filter that matches nothing says so (and still counts as looking).
  app.filter('4740');
  assert.deepEqual(app.rows(), []);
  assert.ok(app.empty().includes('No events match the current filter.'));
  assert.deepEqual(app.events.slice(3), [['opened', 'eventlog/security/4624'], ['opened', 'eventlog/security/4768'], ['opened', 'eventlog/security/4740']]);
  // Clear Filter in Actions: every event again and an empty field.
  app.button('Clear Filter').click();
  assert.deepEqual(app.rows(), expectedRows(SPRAY));
  assert.equal(app.filtered(), null);
  assert.equal(field.value, '');
  assert.equal(app.button('Clear Filter'), null);
  assert.equal(document.activeElement, app.button('Filter Current Log...'));
  // The filter's own Clear does the same; an empty field is "<All Event IDs>".
  app.filter('4771');
  app.button('Clear').click();
  assert.equal(app.rows().length, 7);
  app.filter('');
  assert.equal(app.rows().length, 7);
  assert.equal(app.filtered(), null);
  // A fresh window starts unfiltered with an empty field, and reports again.
  const sent = app.events.length;
  app.close();
  app.openViewer();
  assert.equal(app.rows().length, 7);
  assert.equal(app.field(), null);
  app.filter('4771');
  assert.notEqual(app.field(), field, 'a new window has a new field');
  assert.deepEqual(app.events.slice(sent), [['app', 'eventvwr'], ['opened', 'eventlog/security/4771']]);
});

test('a refused entry shows the fixed message, sends nothing and is never echoed', (t) => {
  const app = setup(t);
  addEvidence(SPRAY);
  app.openViewer();
  const before = app.rows();
  const bad = [
    'abc', '4771;4624', '<img src=x onerror=alert(1)>', '1,2,3,4,5,6,7,8,9,10,11', '123456', '4771,,4624', '4771,', ',4771',
    '4771\n4624', '4771\t', 'x'.repeat(65), '4771 4624', '\u00a04771', '\uff14\uff17\uff17\uff11', '-4771', '4771-4772', '0x12CB', '4771.0',
  ];
  // The drawing after one refusal, as the baseline: every refused entry must draw exactly
  // the same strings (short digit runs such as "4771," also occur in authored row labels,
  // so a substring search alone cannot tell an echo from the log's own text).
  app.filter('zzz');
  const baseline = app.shown();
  assert.ok(!baseline.some((value) => value.includes('zzz')));
  for (const text of bad) {
    app.filter(text);
    assert.equal(app.problem(), FILTER_PROBLEM, JSON.stringify(text));
    assert.equal(app.field().getAttribute('aria-invalid'), 'true');
    assert.equal(document.activeElement, app.field(), 'the keyboard goes back to the field');
    assert.deepEqual(app.rows(), before, 'the list is unchanged');
    assert.equal(app.filtered(), null);
    assert.equal(app.field().value, text, 'the text stays in the field');
    const shown = app.shown();
    assert.deepEqual(shown, baseline, `not echoed: ${JSON.stringify(text)}`);
    assert.ok(!shown.some((value) => /onerror|<img|abc|0x12CB|xxxx/.test(value)));
  }
  assert.deepEqual(app.events, [['app', 'eventvwr']], 'nothing reported');
  // A refusal keeps the filter that was showing; a good entry clears the message.
  app.filter('4771');
  assert.equal(app.problem(), '');
  assert.equal(app.field().getAttribute('aria-invalid'), 'false');
  app.filter('4771,abc');
  assert.equal(app.problem(), FILTER_PROBLEM);
  assert.equal(app.filtered(), 'Filtered: Log: Security; Event IDs: 4771. Number of events: 2');
  assert.deepEqual(app.events, [['app', 'eventvwr'], ['opened', 'eventlog/security/4771']]);
  // Closing the filter drops the message.
  app.button('Filter Current Log...').click();
  assert.equal(app.problem(), null);
  assert.equal(document.activeElement, app.button('Filter Current Log...'));
});

test('parseEventIds: raw limit first, digits, commas and spaces only, up to 10 IDs of 1 to 5 digits', () => {
  const ok = (raw) => { const result = parseEventIds(raw); assert.equal(result.ok, true, JSON.stringify(raw)); return [...result.ids]; };
  const no = (raw) => assert.deepEqual(parseEventIds(raw), { ok: false }, JSON.stringify(raw));
  assert.deepEqual(ok(''), []);
  assert.deepEqual(ok('   '), []);
  assert.deepEqual(ok('4771'), [4771]);
  assert.deepEqual(ok(' 4771 , 4624 '), [4771, 4624]);
  assert.deepEqual(ok('4771,4771,04771'), [4771]);
  assert.deepEqual(ok('0,99999'), [0, 99999]);
  assert.deepEqual(ok('1,2,3,4,5,6,7,8,9,10'), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(ok(`${' '.repeat(60)}4771`), [4771], '64 characters is the limit');
  no(`${' '.repeat(61)}4771`);
  no('1,2,3,4,5,6,7,8,9,10,11');
  no('100000');
  no('4771\u0000');
  no('\u00854771');
  no(null);
  no(4771);
  no(['4771']);
  // Nothing about the input comes back with a refusal.
  assert.deepEqual(Object.keys(parseEventIds('<b>')), ['ok']);
});

test('selecting an event shows its fields and reports it once per row per window', (t) => {
  const app = setup(t);
  addEvidence(SPRAY);
  app.openViewer();
  const mchen = securityLog('dc01', SPRAY).find((event) => event.id === 4771 && event.fields.some((field) => field.value === 'mchen'));
  app.row(mchen.time).click();
  assert.equal(app.one('ev-details-title').textContent, 'Event 4771, Macrosoft Winbows security auditing');
  assert.equal(app.one('ev-message').textContent, 'Kerberos pre-authentication failed.');
  assert.deepEqual(app.pairs('ev-field'), {
    'Account Name:': 'mchen', 'Service Name:': 'krbtgt/CORP.EXAMPLE', 'Client Address:': '198.51.100.10', 'Failure Code:': '0x18',
  });
  assert.deepEqual(app.pairs('ev-prop'), {
    'Log Name:': 'Security', 'Source:': 'Macrosoft Winbows security auditing', 'Logged:': mchen.time, 'Event ID:': '4771',
    'Task Category:': 'Kerberos Authentication Service', 'Level:': 'Information', 'Keywords:': 'Audit Failure', 'Computer:': 'dc01.corp.example',
  });
  const row = app.row(mchen.time);
  assert.equal(row.getAttribute('aria-pressed'), 'true');
  assert.ok(row.classes().includes('is-picked'));
  assert.equal(document.activeElement, row, 'the row keeps the keyboard');
  assert.deepEqual(app.events, [['app', 'eventvwr'], ['opened', 'eventlog/security/4771/event']]);
  // A second click, a progress redraw and raising send nothing new; it stays open.
  app.row(mchen.time).click();
  progressChanged();
  assert.equal(document.activeElement, app.row(mchen.time), 'a progress redraw keeps the keyboard');
  app.openViewer();
  assert.equal(app.one('ev-details-title').textContent, 'Event 4771, Macrosoft Winbows security auditing');
  assert.deepEqual(app.events, [['app', 'eventvwr'], ['opened', 'eventlog/security/4771/event'], ['app', 'eventvwr']]);
  // Another row is another event; coming back to the first sends nothing in this window.
  const svc = securityLog('dc01', SPRAY)[0];
  app.row(svc.time).click();
  assert.equal(app.row(mchen.time).getAttribute('aria-pressed'), 'false');
  app.row(mchen.time).click();
  assert.deepEqual(app.events.slice(3), [[`opened`, `eventlog/security/${svc.id}/event`]]);
  // A filter that hides the selected event lets it go.
  app.filter('4624');
  assert.deepEqual(app.empty(), ['Select an event to see its details.']);
  // A fresh window reports again.
  app.close();
  app.openViewer();
  app.row(mchen.time).click();
  assert.deepEqual(app.events.at(-1), ['opened', 'eventlog/security/4771/event']);
});

test('the arrow keys, Home and End move between rows without opening one', (t) => {
  const app = setup(t);
  app.openViewer();
  const list = app.one('ev-list');
  const rows = app.all('ev-row');
  assert.equal(document.activeElement, rows[0]);
  assert.ok(rows[0].press('ArrowDown', [list]).defaultPrevented);
  assert.equal(document.activeElement, rows[1]);
  rows[1].press('End', [list]);
  assert.equal(document.activeElement, rows[4]);
  rows[4].press('ArrowDown', [list]);
  assert.equal(document.activeElement, rows[4], 'stops at the last row');
  rows[4].press('Home', [list]);
  assert.equal(document.activeElement, rows[0]);
  rows[0].press('ArrowUp', [list]);
  assert.equal(document.activeElement, rows[0], 'stops at the first row');
  assert.equal(rows[0].press('a', [list]).defaultPrevented, false, 'other keys pass through');
  assert.deepEqual(app.events, [['app', 'eventvwr']], 'moving opens nothing');
});

test('new evidence on the shared trail appears after a progress redraw', (t) => {
  const app = setup(t);
  app.openViewer();
  assert.equal(app.rows().length, 5);
  const first = app.rows()[0];
  app.row(first[1]).click();
  app.filter('4771, 4624');
  assert.deepEqual(app.rows().map((row) => row[3]), ['4624', '4624']);
  // Typing in the field while the spray lands: the text and the keyboard stay.
  app.field().value = '47';
  app.field().focus();
  const paints = app.paints;
  const sent = app.events.length;
  addEvidence(['e-dc01-kerb-fail-mchen-parrot01']);
  assert.equal(app.paints, paints + 1, 'redrawn once by the progress change');
  assert.equal(app.count(), 'Number of events: 6');
  assert.deepEqual(app.rows()[0], ['Audit Failure', securityLog('dc01', ['e-dc01-kerb-fail-mchen-parrot01'])[0].time, EVENT_SOURCE, '4771', 'Kerberos Authentication Service']);
  assert.equal(app.filtered(), 'Filtered: Log: Security; Event IDs: 4771, 4624. Number of events: 3');
  assert.equal(app.field().value, '47');
  assert.equal(document.activeElement, app.field());
  assert.equal(app.row(first[1]).getAttribute('aria-pressed'), 'true', 'the selected event stays selected');
  assert.equal(app.events.length, sent, 'a redraw reports nothing');
  // A mission reset takes the evidence away again.
  resetMissions();
  assert.equal(app.count(), 'Number of events: 5');
  assert.deepEqual(app.rows().map((row) => row[3]), ['4624', '4624']);
});

test('a load function stands in for the log, and a closed window is not redrawn until reopened', (t) => {
  const log = securityLog('dc01', SPRAY);
  let calls = 0;
  const app = setup(t, { load: (ids = []) => { calls++; return ids.length ? log.filter((event) => ids.includes(event.id)) : log; } });
  app.openViewer();
  assert.ok(calls > 0);
  assert.deepEqual(app.rows(), expectedRows(SPRAY));
  app.close();
  const paints = app.paints;
  progressChanged();
  assert.equal(app.paints, paints, 'closed window is not redrawn');
  app.openViewer();
  assert.equal(app.opens, 2);
  app.destroy();
  progressChanged();
  assert.equal(app.paints, paints, 'destroy releases the progress listener');
});
