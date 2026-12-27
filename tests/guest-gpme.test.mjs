// Layer 2 Group Policy Management (Spray and pray, #1047): the real app (ui/guest-gpme.js,
// dc01's Default Domain Policy and its editor) with a minimal, non-rendering DOM, after
// tests/guest-eventviewer.test.mjs. Covers which VMs get it, the console view and Edit...,
// the editor's lists read from features/ad-tools.js gpoSettings, the Properties panel's
// edits (the 'gpo' events, the Suggested Value Changes note), refused entries (one fixed
// message, nothing sent, never echoed), read-only policies, the keyboard, and redraws from
// the real shared trail (ui/lab-progress.js setFixture). Layout, colours and real keyboard
// focus are checked in the browser, not here. No network, no timers; storage is an
// in-memory stub, fresh for every test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupPolicyApp, parseSetting, settingProblem, SETTING_LIMITS, READ_ONLY_NOTE, REFRESH_HINT } from '../site/assets/js/ui/guest-gpme.js';
import { gpoEdit, gpoSettings, MIN_LENGTH_MAX, LOCKOUT_MAX } from '../site/assets/js/features/ad-tools.js';
import { VMS } from '../site/assets/js/data/commands.js';
import { setFixture, progressChanged, resetMissions } from '../site/assets/js/ui/lab-progress.js';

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

const FLAGS_FIXED = ['s-dc01-gpoMinLen-v14', 's-dc01-gpoLockThreshold-v10'];
const LENGTH_PROBLEM = 'Enter a whole number from 0 to 14.';
const LOCKOUT_PROBLEM = 'Enter a whole number from 0 to 50.';
const SUGGESTION = (n) => `Because the value of Account lockout threshold is now ${n} invalid logon attempts, the settings for the following items will be changed to suggested values.`;

// The app on a VM, with a stand-in for the hypervisor: a 'gpo' event goes through the real
// gpoEdit into the shared trail (as layers/layer2.js does), which redraws the app.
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
  const openApp = groupPolicyApp({
    vm, load,
    windows: {
      isOpen: (id) => open && id === 'gpmc',
      open: (id, name, node) => { opens++; open = true; if (node) { body = node; title = name; } return {}; },
      retitle: (app, name, node) => { paints++; title = name; body = node; },
    },
    life: { onDestroy: (fn) => { destroy = fn; t.after(fn); } },
    onEvent: (type, value) => {
      events.push([type, value]);
      if (type === 'gpo') for (const change of gpoEdit(value) || []) setFixture(change.vm, change.fixture, change.value);
    },
  });
  const all = (cls, root = body) => root.findAll((node) => node.classes().includes(cls));
  const one = (cls, root = body) => all(cls, root)[0] || null;
  const texts = (cls, root = body) => all(cls, root).map((node) => node.textContent);
  const cells = (row) => row.children.map((cell) => cell.textContent);
  const buttonIn = (root, text) => (root ? root.findAll((node) => node.tag === 'button' && node.textContent === text)[0] || null : null);
  const app = {
    openApp, events, all, one, texts,
    get body() { return body; }, get title() { return title; }, get opens() { return opens; }, get paints() { return paints; },
    close: () => { open = false; },
    destroy: () => destroy(),
    gpoEvents: () => events.filter(([type]) => type === 'gpo'),
    button: (text) => buttonIn(body, text),
    rows: () => all('gp-row').map(cells),
    row: (label) => all('gp-row').find((node) => node.children[0].textContent === label) || null,
    tableRows: (root) => all('gp-table-row', root).map((row) => row.children.map((cell) => cell.textContent)),
    // The Properties panel and the Suggested Value Changes note, and a button inside each.
    panel: () => all('gp-dialog').find((node) => !node.classes().includes('is-suggest')) || null,
    note: () => one('is-suggest'),
    panelButton: (text) => buttonIn(app.panel(), text),
    noteButton: (text) => buttonIn(app.note(), text),
    field: () => one('gp-input'),
    problem: () => one('gp-problem')?.textContent ?? null,
    area: (label) => all('is-area').find((node) => node.textContent === label) || null,
    // Every string the drawing shows (text, attribute values, the title), but not the field's
    // own value: where typed text must never turn up.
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
    // The editor on an area, then a policy's Properties.
    editor(areaLabel = 'Password Policy') {
      if (!app.one('gp-caption')) app.button('Edit...').click();
      app.area(areaLabel).click();
    },
    properties(areaLabel, policy) {
      app.editor(areaLabel);
      app.row(policy).click();
      return app.panel();
    },
  };
  return app;
}

test('only dc01, the domain controller, gets the app', (t) => {
  let subscribed = 0;
  globalThis.document = { activeElement: null, createElement: (tag) => new Element(tag), createTextNode: (text) => ({ text }) };
  const windows = { isOpen: () => false, open: () => ({}), retitle: () => {} };
  for (const vm of VMS) {
    const life = { onDestroy: (fn) => { subscribed++; t.after(fn); } };
    const open = groupPolicyApp({ vm, windows, life, onEvent: () => {} });
    if (vm.id === 'dc01') assert.equal(typeof open, 'function', vm.id);
    else assert.equal(open, null, vm.id);
  }
  assert.ok(VMS.length > 1);
  assert.equal(groupPolicyApp({ vm: null, windows, life: { onDestroy: () => {} } }), null);
  assert.equal(subscribed, 1, 'only the dc01 app listens for progress');
});

test('the console shows the Default Domain Policy link and its scope; Edit... opens the editor once per window', (t) => {
  const app = setup(t);
  app.openApp();
  assert.equal(app.title, 'Group Policy Management');
  assert.deepEqual(app.events, [['app', 'gpmc']]);
  assert.deepEqual(app.texts('gp-node-label'), ['Group Policy Management', 'Forest: corp.example', 'Domains', 'corp.example', 'Default Domain Policy', 'Group Policy Objects']);
  const current = app.all('gp-node-label').filter((node) => node.getAttribute('aria-current') === 'true');
  assert.deepEqual(current.map((node) => node.textContent), ['Default Domain Policy']);
  assert.equal(app.one('gp-pane-title').textContent, 'Default Domain Policy');
  const [links, filtering] = app.all('gp-table');
  assert.equal(links.getAttribute('role'), 'table');
  assert.deepEqual(app.tableRows(links), [['Location', 'Enforced', 'Link Enabled', 'Path'], ['corp.example', 'No', 'Yes', 'corp.example']]);
  assert.deepEqual(app.tableRows(filtering), [['Name'], ['Authenticated Users']]);
  assert.deepEqual(app.texts('gp-section'), ['Links', 'Security Filtering', 'WMI Filtering']);
  const edit = app.button('Edit...');
  assert.equal(document.activeElement, edit, 'Edit... has the keyboard');
  assert.equal(app.one('gp-row'), null, 'no editor yet');
  // Edit...: the editor, on Password Policy, reported once.
  edit.click();
  assert.equal(app.title, 'Group Policy Management', 'one window, one title');
  assert.equal(app.one('gp-caption-title').textContent, 'Group Policy Management Editor');
  assert.deepEqual(app.events, [['app', 'gpmc'], ['opened', 'gpo/default-domain-policy']]);
  assert.deepEqual(app.texts('gp-node-label'), [
    'Default Domain Policy [DC01.CORP.EXAMPLE] Policy', 'Computer Configuration', 'Policies', 'Winbows Settings', 'Security Settings', 'Account Policies',
    'Password Policy', 'Account Lockout Policy', 'Kerberos Policy',
  ]);
  const areas = app.all('is-area');
  assert.ok(areas.every((node) => node.tag === 'button'));
  assert.deepEqual(areas.map((node) => node.getAttribute('aria-current')), ['true', null, null]);
  assert.equal(document.activeElement, app.area('Password Policy'));
  assert.equal(app.rows().length, 8);
  // Back and Edit... again: no second report in this window; raising the window neither.
  app.button('Back').click();
  assert.equal(app.one('gp-caption'), null);
  assert.equal(document.activeElement, app.button('Edit...'), 'Back returns the keyboard to Edit...');
  app.button('Edit...').click();
  app.openApp();
  assert.equal(app.opens, 2, 'raising, not a second window');
  assert.ok(app.one('gp-caption'), 'raising keeps the editor showing');
  assert.deepEqual(app.events, [['app', 'gpmc'], ['opened', 'gpo/default-domain-policy'], ['app', 'gpmc']]);
  // A fresh window starts on the console and reports the editor again.
  app.close();
  app.openApp();
  assert.equal(app.one('gp-caption'), null);
  app.button('Edit...').click();
  assert.deepEqual(app.events.slice(3), [['app', 'gpmc'], ['opened', 'gpo/default-domain-policy']]);
  // Parody names only, in both views.
  assert.ok(!app.shown().some((text) => /Microsoft|Windows/.test(text)));
  app.button('Back').click();
  assert.ok(!app.shown().some((text) => /Microsoft|Windows/.test(text)));
});

test("the editor's lists show the GPO's settings from gpoSettings: a fresh domain", (t) => {
  const app = setup(t, { load: () => gpoSettings([]) });
  app.openApp();
  app.editor('Password Policy');
  assert.deepEqual(app.one('gp-columns').children.map((cell) => cell.textContent), ['Policy', 'Policy Setting']);
  assert.deepEqual(app.rows(), [
    ['Enforce password history', '24 passwords remembered'],
    ['Maximum password age', '42 days'],
    ['Minimum password age', '1 days'],
    ['Minimum password length', '7 characters'],
    ['Minimum password length audit', 'Not Defined'],
    ['Password must meet complexity requirements', 'Enabled'],
    ['Relax minimum password length limits', 'Not Defined'],
    ['Store passwords using reversible encryption', 'Disabled'],
  ]);
  assert.equal(app.row('Minimum password length').getAttribute('aria-label'), 'Minimum password length: 7 characters');
  assert.equal(app.row('Minimum password length').getAttribute('aria-pressed'), 'false');
  assert.equal(app.one('gp-hint').textContent, REFRESH_HINT);
  assert.equal(REFRESH_HINT, 'Changes reach the domain at the next Group Policy refresh. gpupdate /force applies them now.');
  app.area('Account Lockout Policy').click();
  assert.deepEqual(app.all('is-area').map((node) => node.getAttribute('aria-current')), [null, 'true', null]);
  assert.equal(document.activeElement, app.area('Account Lockout Policy'));
  assert.deepEqual(app.rows(), [
    ['Account lockout duration', 'Not Defined'],
    ['Account lockout threshold', '0 invalid logon attempts'],
    ['Reset account lockout counter after', 'Not Defined'],
  ]);
  app.area('Kerberos Policy').click();
  assert.deepEqual(app.rows(), [
    ['Enforce user logon restrictions', 'Enabled'],
    ['Maximum lifetime for service ticket', '600 minutes'],
    ['Maximum lifetime for user ticket', '10 hours'],
    ['Maximum lifetime for user ticket renewal', '7 days'],
    ['Maximum tolerance for computer clock synchronization', '5 minutes'],
  ]);
});

test("the editor's lists show the GPO's settings from gpoSettings: a fixed policy", (t) => {
  const app = setup(t, { load: () => gpoSettings(FLAGS_FIXED) });
  app.openApp();
  app.editor('Password Policy');
  assert.deepEqual(app.row('Minimum password length').children.map((cell) => cell.textContent), ['Minimum password length', '14 characters']);
  app.area('Account Lockout Policy').click();
  assert.deepEqual(app.rows(), [
    ['Account lockout duration', '30 minutes'],
    ['Account lockout threshold', '10 invalid logon attempts'],
    ['Reset account lockout counter after', '30 minutes'],
  ]);
});

test('the live GPO on the shared trail redraws the list in place, keeping the keyboard', (t) => {
  const app = setup(t);
  app.openApp();
  app.editor('Password Policy');
  const row = app.row('Minimum password length');
  row.focus();
  assert.equal(row.children[1].textContent, '7 characters');
  const paints = app.paints;
  setFixture('dc01', 'gpoMinLen', 'v12');
  assert.equal(app.paints, paints + 1, 'redrawn once by the progress change');
  assert.equal(app.row('Minimum password length').children[1].textContent, '12 characters');
  assert.equal(document.activeElement, app.row('Minimum password length'), 'the same row keeps the keyboard');
  // The domain object's fixture is not the GPO: it changes nothing here.
  setFixture('dc01', 'minLen', 'v9');
  assert.equal(app.row('Minimum password length').children[1].textContent, '12 characters');
  resetMissions();
  assert.equal(app.row('Minimum password length').children[1].textContent, '7 characters');
  assert.deepEqual(app.gpoEvents(), [], 'a redraw sends nothing');
});

test('a valid edit of Minimum password length sends exactly one gpo event', (t) => {
  const app = setup(t);
  app.openApp();
  const panel = app.properties('Password Policy', 'Minimum password length');
  assert.equal(app.one('gp-dialog-title').textContent, 'Minimum password length Properties');
  assert.equal(panel.getAttribute('role'), 'dialog');
  assert.equal(panel.getAttribute('aria-label'), 'Minimum password length Properties');
  assert.equal(app.one('gp-check').getAttribute('aria-checked'), 'true', 'Define this policy setting is checked');
  assert.equal(app.one('gp-prompt-text').textContent, 'Password must be at least:');
  assert.equal(app.one('gp-unit').textContent, 'characters');
  const field = app.field();
  assert.equal(field.value, '7', "the field starts with the GPO's value");
  assert.equal(field.getAttribute('maxlength'), String(SETTING_LIMITS.digits));
  assert.equal(field.getAttribute('aria-label'), 'Minimum password length, in characters, from 0 to 14');
  assert.equal(document.activeElement, field);
  assert.equal(app.problem(), '');
  assert.deepEqual([app.panelButton('OK'), app.panelButton('Cancel'), app.panelButton('Apply')].map((node) => node?.disabled), [false, false, false]);
  assert.equal(app.one('gp-main').inert, true, 'the editor behind the panel is inert');
  assert.equal(app.row('Minimum password length').getAttribute('aria-pressed'), 'true');
  field.value = '14';
  app.panelButton('OK').click();
  assert.deepEqual(app.gpoEvents(), [['gpo', 'MinimumPasswordLength=14']]);
  assert.deepEqual(app.events, [['app', 'gpmc'], ['opened', 'gpo/default-domain-policy'], ['gpo', 'MinimumPasswordLength=14']]);
  assert.equal(app.panel(), null, 'OK closes the panel');
  assert.equal(app.one('gp-main').inert, false);
  assert.equal(app.row('Minimum password length').children[1].textContent, '14 characters', 'the redraw reads the changed GPO');
  assert.equal(document.activeElement, app.row('Minimum password length'), 'the row gets the keyboard back');
  assert.equal(gpoSettings(FLAGS_FIXED).MinimumPasswordLength, 14);
  // Enter in the field is OK; Apply keeps the panel open with the validated number.
  app.row('Minimum password length').click();
  assert.equal(app.field().value, '14');
  app.field().value = '012';
  app.field().focus();
  assert.ok(app.field().press('Enter').defaultPrevented);
  assert.equal(app.panel(), null);
  app.row('Minimum password length').click();
  app.field().value = ' 13 ';
  app.panelButton('Apply').click();
  assert.ok(app.panel(), 'Apply keeps the panel');
  assert.equal(app.field().value, '13', 'the field shows the validated number');
  assert.equal(document.activeElement, app.panelButton('Apply'));
  assert.equal(app.row('Minimum password length').children[1].textContent, '13 characters');
  // OK with the value unchanged, Cancel after typing and Escape send nothing.
  app.panelButton('OK').click();
  app.row('Minimum password length').click();
  app.field().value = '9';
  app.panelButton('Cancel').click();
  assert.equal(app.panel(), null);
  app.row('Minimum password length').click();
  app.field().value = '10';
  const escape = app.field().press('Escape', [app.panel()]);
  assert.ok(escape.defaultPrevented);
  assert.equal(app.panel(), null);
  assert.equal(document.activeElement, app.row('Minimum password length'));
  assert.deepEqual(app.gpoEvents(), [['gpo', 'MinimumPasswordLength=14'], ['gpo', 'MinimumPasswordLength=12'], ['gpo', 'MinimumPasswordLength=13']]);
  assert.equal(app.row('Minimum password length').children[1].textContent, '13 characters');
});

test('raising the lockout threshold from 0 shows the Suggested Value Changes note', (t) => {
  const app = setup(t);
  app.openApp();
  app.properties('Account Lockout Policy', 'Account lockout threshold');
  assert.equal(app.one('gp-dialog-title').textContent, 'Account lockout threshold Properties');
  assert.equal(app.one('gp-prompt-text').textContent, 'Account will lock out after:');
  assert.equal(app.one('gp-unit').textContent, 'invalid logon attempts');
  assert.equal(app.field().value, '0');
  app.field().value = '5';
  app.panelButton('OK').click();
  assert.deepEqual(app.gpoEvents(), [['gpo', 'LockoutBadCount=5']]);
  assert.equal(app.panel(), null);
  const note = app.note();
  assert.ok(note, 'the note shows');
  assert.equal(note.getAttribute('aria-label'), 'Suggested Value Changes');
  assert.equal(app.one('gp-dialog-title', note).textContent, 'Suggested Value Changes');
  assert.equal(app.one('gp-suggest-text').textContent, SUGGESTION(5));
  assert.deepEqual(app.tableRows(note), [['Policy', 'Suggested Setting'], ['Account lockout duration', '30 minutes'], ['Reset account lockout counter after', '30 minutes']]);
  assert.equal(document.activeElement, app.noteButton('OK'));
  assert.equal(app.one('gp-main').inert, true);
  assert.deepEqual(app.rows(), [
    ['Account lockout duration', '30 minutes'],
    ['Account lockout threshold', '5 invalid logon attempts'],
    ['Reset account lockout counter after', '30 minutes'],
  ]);
  app.noteButton('OK').click();
  assert.equal(app.note(), null);
  assert.equal(document.activeElement, app.row('Account lockout threshold'));
  // From one positive value to another: no note.
  app.row('Account lockout threshold').click();
  app.field().value = '8';
  app.panelButton('OK').click();
  assert.equal(app.note(), null);
  // Back to 0 (no note; the other two are Not Defined again), then Apply from 0: the note
  // shows over the open panel, which stays inert under it; Escape dismisses it.
  app.row('Account lockout threshold').click();
  app.field().value = '0';
  app.panelButton('OK').click();
  assert.equal(app.note(), null);
  assert.deepEqual(app.rows()[0], ['Account lockout duration', 'Not Defined']);
  app.row('Account lockout threshold').click();
  app.field().value = '3';
  app.panelButton('Apply').click();
  assert.equal(app.one('gp-suggest-text').textContent, SUGGESTION(3));
  assert.ok(app.panel(), 'Apply keeps the panel under the note');
  assert.equal(app.panel().inert, true);
  assert.ok(app.noteButton('OK').press('Escape', [app.note()]).defaultPrevented);
  assert.equal(app.note(), null);
  assert.equal(app.panel().inert, false);
  assert.equal(document.activeElement, app.panelButton('Apply'), 'the keyboard goes back to Apply');
  assert.deepEqual(app.gpoEvents(), [['gpo', 'LockoutBadCount=5'], ['gpo', 'LockoutBadCount=8'], ['gpo', 'LockoutBadCount=0'], ['gpo', 'LockoutBadCount=3']]);
});

test('a refused entry shows the fixed message, sends nothing and is never echoed', (t) => {
  const app = setup(t);
  app.openApp();
  const cases = [
    ['Password Policy', 'Minimum password length', LENGTH_PROBLEM, ['abc', '15', '99', '100', '<img src=x onerror=alert(1)>', '<b>', '-1', '-0', '+7', '1.5', '7.0', '.5', '1e1', '0x7', '', '   ', '1 4', '1,4', '14\n', '\t14', '14\u0000', '\u00a014', '\uff11\uff14', 'x'.repeat(40), 'NaN', 'Infinity']],
    ['Account Lockout Policy', 'Account lockout threshold', LOCKOUT_PROBLEM, ['999', '51', '-5', '2.5', '<b>5</b>', 'five', 'zzz', '1e2', '0b11']],
  ];
  for (const [area, policy, message, bad] of cases) {
    app.properties(area, policy);
    // The drawing after one refusal, as the baseline: every refused entry must draw exactly
    // the same strings (digits such as "15" can occur in authored text, so a substring
    // search alone cannot tell an echo from the app's own words).
    app.field().value = 'qqq';
    app.panelButton('OK').click();
    const baseline = app.shown();
    assert.ok(!baseline.some((value) => value.includes('qqq')));
    let n = 0;
    for (const text of bad) {
      app.field().value = text;
      // OK, Apply and Enter all check the same way.
      const how = n++ % 3;
      if (how === 0) app.panelButton('OK').click();
      else if (how === 1) app.panelButton('Apply').click();
      else app.field().press('Enter', [app.panel()]);
      assert.equal(app.problem(), message, JSON.stringify(text));
      assert.ok(app.panel(), 'the panel stays open');
      assert.equal(app.field().getAttribute('aria-invalid'), 'true');
      assert.equal(document.activeElement, app.field(), 'the keyboard goes back to the field');
      assert.equal(app.field().value, text, 'the text stays in the field');
      const shown = app.shown();
      assert.deepEqual(shown, baseline, `not echoed: ${JSON.stringify(text)}`);
      assert.ok(!shown.some((value) => /onerror|<img|<b>|abc|five|zzz|0x7|xxxx|NaN|Infinity/.test(value)));
    }
    assert.equal(app.note(), null);
    // A good entry clears the message.
    app.panelButton('Cancel').click();
    app.row(policy).click();
    assert.equal(app.problem(), '', 'a new opening starts without the message');
    assert.equal(app.field().getAttribute('aria-invalid'), 'false');
    app.panelButton('Cancel').click();
  }
  assert.deepEqual(app.gpoEvents(), [], 'nothing sent');
  assert.equal(settingProblem(MIN_LENGTH_MAX), LENGTH_PROBLEM);
  assert.equal(settingProblem(LOCKOUT_MAX), LOCKOUT_PROBLEM);
  // The list still shows the fresh domain's values.
  app.area('Password Policy').click();
  assert.equal(app.row('Minimum password length').children[1].textContent, '7 characters');
});

test('read-only policies open without a field and cannot be changed', (t) => {
  const app = setup(t);
  app.openApp();
  const panel = app.properties('Password Policy', 'Enforce password history');
  assert.equal(app.one('gp-dialog-title').textContent, 'Enforce password history Properties');
  assert.equal(app.field(), null, 'no field');
  assert.equal(app.one('gp-value').textContent, '24 passwords remembered');
  assert.equal(app.one('gp-note').textContent, READ_ONLY_NOTE);
  assert.equal(READ_ONLY_NOTE, '(simulated) This lab edits Minimum password length and Account lockout threshold.');
  assert.equal(app.one('gp-check').getAttribute('aria-checked'), 'true');
  assert.equal(app.panelButton('Apply').disabled, true);
  assert.equal(document.activeElement, app.panelButton('OK'));
  app.panelButton('Apply').click();
  assert.ok(app.panel(), 'a disabled Apply does nothing');
  assert.ok(panel.press('Escape').defaultPrevented);
  assert.equal(app.panel(), null);
  assert.equal(document.activeElement, app.row('Enforce password history'));
  // A Not Defined policy shows its box unchecked.
  app.row('Relax minimum password length limits').click();
  assert.equal(app.one('gp-check').getAttribute('aria-checked'), 'false');
  assert.equal(app.one('gp-value').textContent, 'Not Defined');
  app.panelButton('OK').click();
  // Every read-only policy in every area: no field, the note, nothing sent.
  for (const area of ['Password Policy', 'Account Lockout Policy', 'Kerberos Policy']) {
    app.area(area).click();
    for (const [label] of app.rows()) {
      if (label === 'Minimum password length' || label === 'Account lockout threshold') continue;
      app.row(label).click();
      assert.equal(app.field(), null, label);
      assert.equal(app.one('gp-note').textContent, READ_ONLY_NOTE, label);
      app.panelButton('OK').click();
      assert.equal(app.panel(), null, label);
    }
  }
  assert.deepEqual(app.gpoEvents(), []);
});

test('the arrow keys, Home and End move between rows and between policy areas', (t) => {
  const app = setup(t);
  app.openApp();
  app.editor('Password Policy');
  const list = app.one('gp-list');
  const rows = app.all('gp-row');
  rows[0].focus();
  assert.ok(rows[0].press('ArrowDown', [list]).defaultPrevented);
  assert.equal(document.activeElement, rows[1]);
  rows[1].press('End', [list]);
  assert.equal(document.activeElement, rows[7]);
  rows[7].press('ArrowDown', [list]);
  assert.equal(document.activeElement, rows[7], 'stops at the last row');
  rows[7].press('Home', [list]);
  assert.equal(document.activeElement, rows[0]);
  assert.equal(rows[0].press('a', [list]).defaultPrevented, false, 'other keys pass through');
  assert.equal(app.panel(), null, 'moving opens nothing');
  const tree = app.one('gp-tree');
  const areas = app.all('is-area');
  areas[0].focus();
  areas[0].press('ArrowDown', [tree]);
  assert.equal(document.activeElement, areas[1]);
  areas[1].press('End', [tree]);
  assert.equal(document.activeElement, areas[2]);
  areas[2].press('ArrowUp', [tree]);
  assert.equal(document.activeElement, areas[1]);
  assert.deepEqual(app.rows().length, 8, 'moving picks nothing');
});

test('a progress redraw keeps what is being typed; a closed window is not redrawn; destroy lets go', (t) => {
  const app = setup(t);
  app.openApp();
  app.properties('Password Policy', 'Minimum password length');
  const field = app.field();
  field.value = '1';
  field.focus();
  const paints = app.paints;
  setFixture('dc01', 'gpoLockThreshold', 'v4');
  assert.equal(app.paints, paints + 1);
  assert.equal(app.field(), field, 'the same field in the new drawing');
  assert.equal(field.value, '1');
  assert.equal(document.activeElement, field);
  assert.deepEqual(app.gpoEvents(), []);
  app.close();
  progressChanged();
  assert.equal(app.paints, paints + 1, 'closed window is not redrawn');
  app.openApp();
  assert.equal(app.panel(), null, 'a fresh window has no panel');
  assert.equal(app.one('gp-caption'), null, 'and starts on the console');
  const after = app.paints;
  app.destroy();
  progressChanged();
  assert.equal(app.paints, after, 'destroy releases the progress listener');
});

test('parseSetting: raw limit first, ASCII spaces trimmed, 1 to 3 digits, 0 to max', () => {
  const ok = (raw, max) => { const result = parseSetting(raw, max); assert.equal(result.ok, true, JSON.stringify(raw)); return result.value; };
  const no = (raw, max = 14) => assert.deepEqual(parseSetting(raw, max), { ok: false }, JSON.stringify(raw));
  assert.equal(ok('0', 14), 0);
  assert.equal(ok('14', 14), 14);
  assert.equal(ok(' 7 ', 14), 7);
  assert.equal(ok('014', 14), 14);
  assert.equal(ok('50', 50), 50);
  assert.equal(ok('   10   ', 50), 10, 'eight characters is the raw limit');
  no('    10   ', 50);
  no('15');
  no('51', 50);
  no('0014');
  no('');
  no('  ');
  no('-1');
  no('+1');
  no('1.0');
  no('1e1');
  no('\uff17');
  no('\u00a07');
  no('7\t');
  no('7\u0085');
  no(null);
  no(7);
  no(['7']);
  no('7', '14');
  no('7', -1);
  // Nothing about the input comes back with a refusal.
  assert.deepEqual(Object.keys(parseSetting('<b>', 14)), ['ok']);
});
