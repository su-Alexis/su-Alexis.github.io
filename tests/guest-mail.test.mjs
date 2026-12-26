// Layer 2 mail (Gone phishing, #1046): the real Mail app (ui/guest-mail.js, Lookout on ws01
// and Mail on ubuntu-blue) with a minimal, non-rendering DOM, after tests/tickets-ui.test.mjs.
// Covers what it lists, the mission events it sends (and does not resend on a redraw), Show
// original, an attached message and Back, a purge, and that VMs without a mailbox get no app.
// Layout, colours and real keyboard focus are checked in the browser, not here. No network,
// no timers; storage is an in-memory stub, fresh for every test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mailApp, senderName, shortDate, MAIL_FLAVORS } from '../site/assets/js/ui/guest-mail.js';
import { hasMailbox, mailboxFor, messageSource } from '../site/assets/js/features/mail.js';
import { MESSAGES } from '../site/assets/js/data/mail.js';
import { VMS } from '../site/assets/js/data/commands.js';
import { progressChanged } from '../site/assets/js/ui/lab-progress.js';

class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = new Map(); this.listeners = new Map(); this.scrollTop = 0; this.disabled = false; }
  setAttribute(key, value) { this.attrs.set(key, String(value)); }
  getAttribute(key) { return this.attrs.get(key) ?? null; }
  hasAttribute(key) { return this.attrs.has(key); }
  appendChild(node) { this.children.push(node); return node; }
  append(...nodes) { this.children.push(...nodes); }
  addEventListener(type, fn) { this.listeners.set(type, fn); }
  focus() { if (!this.disabled) document.activeElement = this; }
  click() { if (!this.disabled) { this.focus(); this.listeners.get('click')?.(); } }
  classes() { return (this.className || '').split(' '); }
  findAll(predicate) { return this.children.flatMap((node) => (node instanceof Element ? [...(predicate(node) ? [node] : []), ...node.findAll(predicate)] : [])); }
  querySelector(selector) { return this.findAll((node) => node.classes().includes(selector.slice(1)))[0] || null; }
}

function setup(t, { seat = 'ws01', flavor = 'winbows', load } = {}) {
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
  const openMail = mailApp({
    vm, flavor, load,
    windows: {
      isOpen: (id) => open && id === 'mail',
      open: (id, name, node) => { opens++; open = true; if (node) { body = node; title = name; } return {}; },
      retitle: (app, name, node) => { paints++; title = name; body = node; },
    },
    life: { onDestroy: (fn) => { destroy = fn; t.after(fn); } },
    onEvent: (type, value) => events.push([type, value]),
  });
  const all = (cls) => body.findAll((node) => node.classes().includes(cls));
  const one = (cls) => all(cls)[0] || null;
  return {
    openMail, events, all, one,
    get body() { return body; }, get title() { return title; }, get opens() { return opens; }, get paints() { return paints; },
    close: () => { open = false; },
    destroy: () => destroy(),
    folders: () => all('ml-folder').map((node) => [node.children[0].textContent, node.children[1].textContent]),
    folder: (name) => all('ml-folder').find((node) => node.children[0].textContent === name),
    subjects: () => all('ml-row').map((node) => node.children[2].textContent),
    row: (subject) => all('ml-row').find((node) => node.children[2].textContent === subject),
    button: (text) => body.findAll((node) => node.tag === 'button' && node.textContent === text)[0] || null,
    fields: () => Object.fromEntries(all('ml-field').map((node) => [node.children[0].textContent, node.children[1].textContent])),
    text: () => one('ml-text')?.textContent ?? null,
    empty: () => all('ml-empty').map((node) => node.textContent),
  };
}

const byId = (id) => MESSAGES.find((message) => message.id === id);
// An authored message as features/mail.js resolves it, with its log fields filled in by hand:
// the lab cannot deliver the lure through real state in a unit test, so this stands in.
const FIELDS = { '{ip}': '203.0.113.66', '{time}': '09:14:03', '{time+1h}': '10:14:03' };
const fill = (text) => text.replace(/\{ip\}|\{time\+1h\}|\{time\}/g, (match) => FIELDS[match]);
const resolved = (message, attached = null) => Object.freeze({
  id: message.id, folder: message.folder, from: message.from, to: message.to, date: fill(message.date), subject: message.subject,
  body: message.body.map(fill), headers: message.headers.map(fill), attached,
});
// ubuntu-blue's report inbox once the employee has reported the lure (the forward, with the
// lure attached as it arrived).
const lure = resolved(byId('lure'));
const report = resolved(byId('report-1046'), lure);
const reportBox = () => ({
  address: 'report-phish@corp.example', name: 'Phishing reports',
  folders: [{ name: 'Inbox', messages: [report] }, { name: 'Handled', messages: [] }],
});

test('Lookout on ws01 lists its folders with counts and the authored messages, newest first', (t) => {
  const app = setup(t);
  app.openMail();
  assert.equal(app.title, 'Lookout');
  assert.equal(app.body.className, MAIL_FLAVORS.winbows.className);
  assert.deepEqual(app.events, [['app', 'mail']]);
  assert.deepEqual(app.folders(), [['Inbox', '2'], ['Sent', '0'], ['Junk', '0']]);
  assert.equal(app.folder('Inbox').getAttribute('aria-pressed'), 'true');
  assert.equal(app.folder('Inbox').getAttribute('aria-label'), 'Inbox, 2 messages');
  const inbox = mailboxFor('ws01', []).folders[0].messages;
  assert.deepEqual(app.subjects(), inbox.map((message) => message.subject));
  assert.deepEqual(inbox.map((message) => message.id), ['welcome', 'all-hands']);
  const first = app.row(byId('welcome').subject);
  assert.equal(first.children[0].textContent, 'Lab Ops');
  assert.equal(first.children[1].textContent, '10 Oct 16:40');
  assert.match(first.getAttribute('aria-label'), /^Unread\. From Lab Ops\./);
  assert.equal(document.activeElement, first, 'the newest message has the keyboard, but is not opened');
  assert.equal(first.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(app.empty(), ['Select a message to read it.']);
  // An empty folder says so.
  app.folder('Sent').click();
  assert.deepEqual(app.subjects(), []);
  assert.ok(app.empty().includes('No messages in Sent.'));
  assert.equal(document.activeElement, app.folder('Sent'), 'the folder keeps the keyboard across the redraw');
  assert.deepEqual(app.events, [['app', 'mail']], 'changing folders sends nothing');
});

test('Mail on ubuntu-blue shows the report inbox and the handled reports', (t) => {
  const app = setup(t, { seat: 'ubuntu-blue', flavor: 'ubuntu' });
  app.openMail();
  assert.equal(app.title, 'Mail');
  assert.equal(app.body.className, MAIL_FLAVORS.ubuntu.className);
  assert.equal(app.one('ml-account').textContent, 'Phishing reports · report-phish@corp.example');
  assert.deepEqual(app.folders(), [['Inbox', '0'], ['Handled', '2']]);
  assert.ok(app.empty().includes('No messages in Inbox.'));
  assert.equal(document.activeElement, app.folder('Inbox'), 'with no messages, the folder has the keyboard');
  app.folder('Handled').click();
  assert.deepEqual(app.subjects(), [byId('report-allhands').subject, byId('report-parcel').subject]);
});

test('opening a message shows its headers and body and sends opened once, not on redraws', (t) => {
  const app = setup(t);
  app.openMail();
  const welcome = byId('welcome');
  app.row(welcome.subject).click();
  assert.deepEqual(app.events, [['app', 'mail'], ['opened', 'mail/welcome']]);
  assert.deepEqual(app.fields(), { From: welcome.from, To: welcome.to, Date: welcome.date, Subject: welcome.subject });
  assert.equal(app.text(), welcome.body.join('\n'));
  const row = app.row(welcome.subject);
  assert.equal(row.getAttribute('aria-pressed'), 'true');
  assert.equal(document.activeElement, row, 'the row keeps the keyboard');
  assert.ok(!row.classes().includes('is-unread'), 'an opened message is no longer bold');
  // Lab progress redraws, a second click on the open message, and raising the window send
  // no second opened event.
  const paints = app.paints;
  progressChanged();
  assert.equal(app.paints, paints + 1);
  assert.equal(document.activeElement, app.row(welcome.subject), 'a progress redraw keeps the keyboard');
  app.row(welcome.subject).click();
  app.openMail();
  assert.equal(app.opens, 2, 'raising, not a second window');
  assert.deepEqual(app.events, [['app', 'mail'], ['opened', 'mail/welcome'], ['app', 'mail']]);
  assert.equal(app.text(), welcome.body.join('\n'), 'still reading it after the redraws');
  // Another message is another opening; coming back to the first opens it again.
  app.row(byId('all-hands').subject).click();
  app.row(welcome.subject).click();
  assert.deepEqual(app.events.slice(-2), [['opened', 'mail/all-hands'], ['opened', 'mail/welcome']]);
});

test('Show original swaps the body for the raw source and reports it once per opening', (t) => {
  const app = setup(t);
  app.openMail();
  const welcome = byId('welcome');
  app.row(welcome.subject).click();
  const toggle = () => app.button('Show original');
  assert.equal(toggle().getAttribute('aria-pressed'), 'false');
  toggle().click();
  assert.equal(toggle().getAttribute('aria-pressed'), 'true');
  assert.equal(document.activeElement, toggle(), 'the toggle keeps the keyboard');
  const source = app.text().split('\n');
  assert.deepEqual(source, messageSource(mailboxFor('ws01', []).folders[0].messages.find((message) => message.id === 'welcome')));
  assert.deepEqual(source.slice(0, welcome.headers.length), welcome.headers);
  assert.ok(source.includes('Return-Path: <labops@corp.example>'));
  assert.ok(app.one('ml-text').classes().includes('is-source'));
  // Off and on again in the same opening: one source event only.
  toggle().click();
  assert.equal(app.text(), welcome.body.join('\n'));
  toggle().click();
  assert.deepEqual(app.events, [['app', 'mail'], ['opened', 'mail/welcome'], ['opened', 'mail/welcome/source']]);
  // Opening another message starts with its body.
  app.row(byId('all-hands').subject).click();
  assert.equal(toggle().getAttribute('aria-pressed'), 'false');
  assert.equal(app.text(), byId('all-hands').body.join('\n'));
});

test('a forward lists its attached original, which opens with its own Show original, and Back returns', (t) => {
  const app = setup(t, { seat: 'ubuntu-blue', flavor: 'ubuntu', load: reportBox });
  app.openMail();
  app.row(report.subject).click();
  assert.equal(app.one('ml-attached-name').textContent, `Attached message: ${lure.subject}`);
  assert.equal(app.button('Back'), null, 'no Back on the forward itself');
  // The forward's own original: a two-part message carrying the lure's headers.
  app.button('Show original').click();
  const forward = app.text().split('\n');
  assert.deepEqual(forward, messageSource(report));
  assert.ok(forward.includes('Content-Type: message/rfc822'));
  assert.ok(forward.includes('Return-Path: <it-desk@c0rp.example>'));
  // Open the attached lure: its own headers, body and toggle (original hidden to begin with).
  app.button('Open attached message').click();
  assert.equal(app.fields().From, lure.from);
  assert.equal(app.fields().Subject, lure.subject);
  assert.equal(app.text(), lure.body.join('\n'));
  assert.equal(app.button('Show original').getAttribute('aria-pressed'), 'false');
  assert.equal(app.one('ml-context').textContent, `Attached to: ${report.subject}`);
  assert.equal(document.activeElement, app.button('Back'), 'Back has the keyboard');
  assert.equal(app.button('Back').getAttribute('aria-label'), `Back to ${report.subject}`);
  app.button('Show original').click();
  const original = app.text().split('\n');
  assert.deepEqual(original, messageSource(lure));
  assert.ok(original.includes('Received: from mail.c0rp.example (unknown [203.0.113.66])'));
  assert.ok(original.some((line) => line.includes('dkim=none')));
  // Back to the forward, as it was left (its original still showing).
  app.button('Back').click();
  assert.equal(app.fields().Subject, report.subject);
  assert.deepEqual(app.text().split('\n'), messageSource(report));
  assert.equal(document.activeElement, app.button('Open attached message'));
  assert.deepEqual(app.events, [
    ['app', 'mail'],
    ['opened', 'mail/report-1046'],
    ['opened', 'mail/report-1046/source'],
    ['opened', 'mail/lure'],
    ['opened', 'mail/lure/source'],
  ]);
  // A redraw while reading the attached message keeps it open and sends nothing.
  app.button('Open attached message').click();
  const sent = app.events.length;
  progressChanged();
  assert.equal(app.fields().From, lure.from);
  assert.equal(app.events.length, sent);
  assert.deepEqual(app.events.at(-1), ['opened', 'mail/lure'], 'reopening the attachment is a new opening');
});

test('a message purged while it is open leaves the reading pane, which says so', (t) => {
  let box = reportBox();
  const app = setup(t, { seat: 'ubuntu-blue', flavor: 'ubuntu', load: () => box });
  app.openMail();
  app.row(report.subject).click();
  const sent = app.events.length;
  box = { ...box, folders: [{ name: 'Inbox', messages: [] }, { name: 'Handled', messages: [] }] };
  progressChanged();
  assert.deepEqual(app.subjects(), []);
  assert.ok(app.empty().includes('This message was moved or deleted.'));
  assert.equal(app.one('ml-head'), null);
  assert.equal(document.activeElement, app.one('ml-read'), 'the keyboard falls back to the reading pane');
  assert.equal(app.events.length, sent);
});

test('a closed window is not redrawn, a reopened one starts at the inbox, and destroy releases the listener', (t) => {
  const app = setup(t);
  app.openMail();
  app.folder('Junk').click();
  app.close();
  const paints = app.paints;
  progressChanged();
  assert.equal(app.paints, paints, 'closed window is not redrawn');
  app.openMail();
  assert.equal(app.opens, 2);
  assert.equal(app.folder('Inbox').getAttribute('aria-pressed'), 'true');
  assert.equal(app.row(byId('welcome').subject).getAttribute('aria-pressed'), 'false');
  app.destroy();
  progressChanged();
  assert.equal(app.paints, paints, 'destroy releases the progress listener');
});

test('VMs without a mailbox get no app; ws01 and ubuntu-blue do', (t) => {
  assert.deepEqual(VMS.filter((vm) => hasMailbox(vm.id)).map((vm) => vm.id).sort(), ['ubuntu-blue', 'ws01']);
  let subscribed = 0;
  globalThis.document = { activeElement: null, createElement: (tag) => new Element(tag), createTextNode: (text) => ({ text }) };
  const windows = { isOpen: () => false, open: () => ({}), retitle: () => {} };
  for (const vm of VMS) {
    const life = { onDestroy: (fn) => { subscribed++; t.after(fn); } };
    const open = mailApp({ vm, windows, life, onEvent: () => {}, flavor: vm.id === 'ubuntu-blue' ? 'ubuntu' : 'winbows' });
    assert.equal(typeof open, hasMailbox(vm.id) ? 'function' : 'object', vm.id);
    if (!hasMailbox(vm.id)) assert.equal(open, null, vm.id);
  }
  assert.equal(subscribed, 2, 'only the two mail apps listen for progress');
});

test('the list shows the sender name and a short date', () => {
  assert.equal(senderName('Corp IT Service Desk <it-desk@c0rp.example>'), 'Corp IT Service Desk');
  assert.equal(senderName('analyst@corp.example'), 'analyst@corp.example');
  assert.equal(shortDate('11 Oct 2026 09:14:03 +0000'), '11 Oct 09:14');
  assert.equal(shortDate('soon'), 'soon');
});
