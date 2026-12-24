// Layer 2: the guests' text editors (ui/guest-editor.js) with a minimal, non-rendering DOM:
// saving from the keyboard, saves that are refused, and what a save reports.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEditor } from '../site/assets/js/ui/guest-editor.js';
import { bootGuest, nodeAt } from '../site/assets/js/features/guest-engine.js';
import { VMS } from '../site/assets/js/data/commands.js';

class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = new Map(); this.listeners = new Map(); this.value = ''; this.classList = { toggle() {} }; }
  setAttribute(key, value) { this.attrs.set(key, String(value)); }
  hasAttribute(key) { return this.attrs.has(key); }
  appendChild(node) { this.children.push(node); return node; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  addEventListener(type, fn) { this.listeners.set(type, [...(this.listeners.get(type) || []), fn]); }
  fire(type, event = {}) { for (const fn of this.listeners.get(type) || []) fn(event); }
  setSelectionRange() {}
  select() {}
  focus() { document.activeElement = this; }
  all(predicate) { return this.children.flatMap((node) => (node instanceof Element ? [...(predicate(node) ? [node] : []), ...node.all(predicate)] : [])); }
  querySelector(selector) { return this.all((node) => node.tag === selector)[0] || null; }
}

function setup() {
  globalThis.document = { activeElement: null, createElement: (tag) => new Element(tag), createTextNode: (text) => ({ text }) };
  const guest = bootGuest(VMS.find((vm) => vm.id === 'ws01'));
  const saves = [];
  let title = '';
  const editor = createEditor({ guest, onTitle: (text) => { title = text; }, onSaved: (path) => saves.push(path) });
  const page = editor.node.all((node) => node.tag === 'textarea')[0];
  // A key press as the browser handles it: unless a handler prevents it, Enter then adds a
  // line to whichever text box has the keyboard by that time.
  const press = (node, key, extra = {}) => {
    let prevented = false;
    node.fire('keydown', { key, preventDefault: () => { prevented = true; }, ...extra });
    if (key === 'Enter' && !prevented && document.activeElement === page) {
      page.value += '\n';
      page.fire('input');
    }
  };
  return {
    guest, saves, page, press,
    get title() { return title; },
    type: (text) => { page.focus(); page.value = text; page.fire('input'); },
    save: () => press(page, 's', { ctrlKey: true }),
    name: () => editor.node.all((node) => node.attrs.get('aria-label') === 'File name')[0],
    text: () => editor.node.all((node) => (node.className || '').includes('ed-ask-text')).map((node) => node.textContent).join(),
  };
}

test('Enter in Save As saves the document as it is, with no line added', () => {
  const app = setup();
  app.type('notes');
  app.save();
  app.name().value = 'findings.txt';
  app.press(app.name(), 'Enter');
  assert.equal(app.page.value, 'notes');
  assert.equal(app.title, 'findings.txt - Notepad', 'saved, so no * for unsaved changes');
  assert.equal(nodeAt(app.guest, [...app.guest.home, 'Documents', 'findings.txt']).content, 'notes');
});

test('every save is reported, also one that changes nothing', () => {
  const app = setup();
  app.type('notes');
  app.save();
  app.name().value = 'findings.txt';
  app.press(app.name(), 'Enter');
  app.save();
  assert.deepEqual(app.saves, Array(2).fill('Users/analyst/Documents/findings.txt'));
});

test('Ctrl+S says when the disk is full, and the document stays unsaved', () => {
  const app = setup();
  app.type('notes');
  app.save();
  app.name().value = 'findings.txt';
  app.press(app.name(), 'Enter');
  app.guest.fits = () => false; // the session has no room left (ui/vm-session.js)
  app.type('notes and more');
  app.save();
  assert.match(app.text(), /not enough space on the disk/);
  assert.equal(app.title, '*findings.txt - Notepad');
  assert.equal(app.page.value, 'notes and more', 'what was written is still there');
  assert.equal(app.saves.length, 1);
});
