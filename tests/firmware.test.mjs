// Layer 2: a VM's BIOS screen and its keys (ui/windows-ui.js createFirmware; owner request,
// December 26, 2026): F2 opens Setup, F12 tries a network boot, Esc opens the boot menu.
// A small stand-in DOM and a clock moved by hand; layout is checked in a browser instead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFirmware } from '../site/assets/js/ui/windows-ui.js';
import { macOf } from '../site/assets/js/features/netconfig.js';
import { VMS } from '../site/assets/js/data/commands.js';

const vmOf = (id) => VMS.find((vm) => vm.id === id);
const ROUTER = vmOf('router01').ip;

class Node {
  constructor(tag, text = '') {
    Object.assign(this, { tagName: tag.toUpperCase(), own: text, children: [], parent: null, attrs: new Map(), listeners: new Map(), className: '' });
    const names = () => this.className.split(' ').filter(Boolean);
    this.classList = {
      add: (name) => { if (!names().includes(name)) this.className = [...names(), name].join(' '); },
      remove: (name) => { this.className = names().filter((other) => other !== name).join(' '); },
      contains: (name) => names().includes(name),
    };
  }
  get textContent() { return this.own + this.children.map((child) => child.textContent).join(''); }
  set textContent(text) { this.replaceChildren(); this.own = text; }
  get isConnected() { return this === page || Boolean(this.parent && this.parent.isConnected); }
  setAttribute(name, value) { this.attrs.set(name, String(value)); }
  getAttribute(name) { return this.attrs.get(name) ?? null; }
  hasAttribute(name) { return this.attrs.has(name); }
  appendChild(child) { child.parent = this; this.children.push(child); return child; }
  replaceChildren(...next) {
    for (const child of this.children) child.parent = null;
    this.children = [];
    this.own = '';
    for (const child of next) this.appendChild(typeof child === 'string' ? new Node('#text', child) : child);
  }
  remove() {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((child) => child !== this);
    this.parent = null;
  }
  contains(other) { return other === this || this.children.some((child) => child.contains(other)); }
  closest(selector) { return this.classList.contains(selector.slice(1)) ? this : this.parent && this.parent.closest(selector); }
  addEventListener(type, fn) { this.listeners.set(type, fn); }
  focus() { document.activeElement = this; }
  click() { this.listeners.get('click')(); }
  all(name) { return this.children.flatMap((child) => [...(child.classList.contains(name) ? [child] : []), ...child.all(name)]); }
}
let page;

// A VM window with its BIOS on screen. go(ms) moves the clock; press(key) is a key press
// on the page, and says whether the browser was kept from using it as well.
function power(t, id = 'ubuntu-red', options = {}) {
  let now = 0;
  let timers = [];
  let count = 0;
  const keys = new Set();
  page = new Node('main');
  const frame = page.appendChild(new Node('div'));
  frame.className = 'vm-window is-front';
  globalThis.window = {
    setTimeout: (fn, ms) => { count += 1; timers.push({ id: count, at: now + ms, fn }); return count; },
    clearTimeout: (timer) => { timers = timers.filter((entry) => entry.id !== timer); },
  };
  globalThis.document = {
    activeElement: null,
    createElement: (tag) => new Node(tag),
    createTextNode: (text) => new Node('#text', text),
    addEventListener: (type, fn) => { if (type === 'keydown') keys.add(fn); },
    removeEventListener: (type, fn) => keys.delete(fn),
  };
  t.after(() => { delete globalThis.window; delete globalThis.document; });
  let booted = 0;
  const firmware = createFirmware({ vm: vmOf(id), onDone: () => { booted += 1; }, ...options });
  frame.appendChild(firmware.node);
  return {
    frame, firmware, node: firmware.node,
    booted: () => booted,
    listening: () => keys.size,
    waiting: () => timers.length,
    go(ms) {
      const until = now + ms;
      for (;;) {
        const next = timers.filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!next) break;
        timers = timers.filter((timer) => timer !== next);
        now = next.at;
        next.fn();
      }
      now = until;
    },
    press(key, more = {}) {
      const event = { key, target: frame, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...more };
      for (const fn of [...keys]) fn(event);
      return event.defaultPrevented;
    },
    shown: () => firmware.node.all('bios-line').filter((line) => line.classList.contains('is-shown')).map((line) => line.textContent),
  };
}
const BOOTING = 'Booting from Hard Disk...';

test('left alone, a VM boots from its disk in the same time as ever, once', (t) => {
  const pc = power(t);
  pc.go(3400);
  assert.equal(pc.booted(), 0);
  assert.ok(pc.shown().includes(BOOTING));
  assert.ok(pc.shown().includes('Press F2 to enter Setup, F12 for Network Boot, ESC for Boot Menu'));
  pc.go(200);
  assert.equal(pc.booted(), 1);
  pc.go(20000);
  assert.equal(pc.booted(), 1);
});

test('the BIOS shows the network card the guest itself reports', (t) => {
  for (const vm of VMS.filter((entry) => entry.bios !== false)) {
    const pc = power(t, vm.id);
    assert.ok(pc.node.textContent.includes(macOf(vm, '-').toUpperCase()), vm.id);
  }
});

test('F2 opens Setup, which can be read, not changed, and Esc boots on', (t) => {
  const pc = power(t);
  pc.go(300);
  assert.equal(pc.press('F2'), true);
  assert.ok(pc.shown().includes('Entering Setup...'));
  // It waits for the visitor, however long.
  pc.go(60000);
  assert.equal(pc.booted(), 0);
  assert.ok(!pc.shown().includes(BOOTING));
  const [setup] = pc.node.all('setup');
  assert.match(setup.textContent, /ubuntu-red\.img/);
  // Every page, both ways round, and back to the first.
  const tabs = setup.all('setup-tab');
  const chosen = () => tabs.filter((tab) => tab.getAttribute('aria-selected') === 'true').map((tab) => tab.textContent);
  const seen = [];
  for (let i = 0; i < tabs.length; i += 1) {
    seen.push(...chosen());
    assert.equal(document.activeElement.textContent, chosen()[0]);
    assert.equal(pc.press('ArrowRight'), true);
  }
  assert.deepEqual(seen, ['Main', 'Advanced', 'Security', 'Boot', 'Exit']);
  assert.deepEqual(chosen(), ['Main']);
  pc.press('ArrowLeft');
  assert.deepEqual(chosen(), ['Exit']);
  tabs[2].click();
  assert.match(setup.textContent, /Supervisor Password\.+\[Set\]/);
  // Nowhere to type a password, and nothing that takes one.
  assert.equal(setup.textContent.toLowerCase().includes('hint'), false);
  const tags = (node) => [node.tagName, ...node.children.flatMap(tags)];
  assert.ok(!tags(pc.node).includes('INPUT') && !tags(pc.node).includes('TEXTAREA'));
  pc.press('Escape');
  assert.equal(pc.node.all('setup').length, 0);
  assert.ok(pc.shown().includes(BOOTING));
  // The keyboard is back on the window, not on a button that is gone.
  assert.equal(document.activeElement, pc.frame);
  pc.go(5000);
  assert.equal(pc.booted(), 1);
});

test('F12 finds nothing to boot: nobody answers, or router01 does but has no file', (t) => {
  const off = power(t, 'web01');
  assert.equal(off.press('F12'), true);
  off.go(3800);
  assert.ok(off.shown().includes('PXE-E51: No DHCP or proxyDHCP offers were received.'));
  assert.ok(!off.node.textContent.includes(ROUTER));
  off.go(3000);
  assert.equal(off.booted(), 1);

  const on = power(t, 'web01', { dhcpServer: () => ROUTER });
  on.press('F12');
  on.go(3800);
  const lines = on.shown();
  assert.ok(lines.includes(`CLIENT IP: ${vmOf('web01').ip}  DHCP SERVER: ${ROUTER}`));
  assert.ok(lines.includes('PXE-E53: No boot filename received'));
  assert.ok(!lines.some((line) => line.includes('E51')));
  on.go(3000);
  assert.equal(on.booted(), 1);

  // Esc cancels it, and it still boots only once.
  const cut = power(t, 'web01');
  cut.press('F12');
  cut.go(1000);
  assert.equal(cut.press('Escape'), true);
  assert.equal(cut.node.all('pxe').length, 0);
  cut.go(1000);
  assert.equal(cut.booted(), 1);
  cut.go(20000);
  assert.equal(cut.booted(), 1);
});

test('Esc opens the boot menu, and every choice in it ends in a boot', (t) => {
  const open = () => {
    const pc = power(t, 'parrot01');
    pc.go(1500);
    assert.equal(pc.press('Escape'), true);
    pc.go(700);
    return [pc, pc.node.all('boot-item')];
  };
  {
    const [pc, items] = open();
    assert.deepEqual(items.map((item) => item.textContent), ['Hard Disk: parrot01.img', 'CD-ROM: no media', 'Network: virtio-net', 'Enter Setup']);
    assert.equal(document.activeElement, items[0]);
    pc.press('ArrowUp');
    assert.equal(document.activeElement, items[3]);
    pc.press('ArrowDown');
    pc.press('ArrowDown');
    assert.equal(document.activeElement, items[1]);
    pc.press('Escape');
    pc.go(1000);
    assert.equal(pc.booted(), 1);
  }
  const ends = [
    [0, () => {}],
    [1, (pc) => assert.ok(pc.shown().includes('No bootable media in the CD-ROM drive.'))],
    [2, (pc) => assert.equal(pc.node.all('pxe').length, 1)],
    [3, (pc) => { assert.equal(pc.node.all('setup').length, 1); pc.press('Escape'); }],
  ];
  for (const [i, check] of ends) {
    const [pc, items] = open();
    items[i].click();
    assert.equal(pc.node.all('boot-menu').length, 0);
    check(pc);
    pc.go(8000);
    assert.equal(pc.booted(), 1, items[i].textContent);
  }
});

test('the names of the keys can be clicked or tapped', (t) => {
  for (const [i, opens] of [[0, 'setup'], [1, 'pxe'], [2, 'boot-menu']]) {
    const pc = power(t);
    pc.go(1500);
    pc.node.all('bios-key')[i].click();
    pc.go(800);
    assert.equal(pc.node.all(opens).length, 1, opens);
  }
});

test('the keys are only taken from the browser when they are meant for this VM', (t) => {
  // Another window is in front, or the visitor is typing in a console.
  const behind = power(t);
  behind.frame.classList.remove('is-front');
  for (const key of ['F2', 'F12', 'Escape']) assert.equal(behind.press(key), false);
  behind.go(4000);
  assert.equal(behind.booted(), 1);
  const typing = power(t);
  for (const key of ['F2', 'F12', 'Escape']) assert.equal(typing.press(key, { target: new Node('input') }), false);
  // A browser's own shortcut, or a key something else has used (Esc leaving full screen).
  for (const more of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }]) assert.equal(typing.press('F12', more), false);
  typing.press('Escape', { defaultPrevented: true });
  typing.go(4000);
  assert.equal(typing.booted(), 1);
  // Once it has booted, F12 is the browser's again.
  assert.equal(typing.press('F12'), false);
});

test('a second key changes nothing, and the Konami code still opens Waffle Iron Mode', (t) => {
  const pc = power(t);
  pc.press('F2');
  pc.press('F12');
  pc.press('Escape');
  pc.go(1000);
  assert.equal(pc.node.all('setup').length, 1);
  assert.equal(pc.node.all('pxe').length + pc.node.all('boot-menu').length, 0);

  const egg = power(t);
  for (const key of ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'B', 'a']) egg.press(key);
  assert.equal(egg.node.all('iron').length, 1);
  egg.press('F2');
  egg.go(10000);
  assert.equal(egg.node.all('setup').length, 0);
  assert.equal(egg.booted(), 0);
  egg.press('Enter');
  egg.go(500);
  assert.equal(egg.booted(), 1);
});

test('reduced motion: all of it at once, with time to press a key', (t) => {
  const still = power(t, 'ubuntu-red', { reducedMotion: true });
  assert.ok(still.shown().includes(BOOTING));
  still.go(1900);
  assert.equal(still.booted(), 0);
  still.go(200);
  assert.equal(still.booted(), 1);
  const net = power(t, 'ubuntu-red', { reducedMotion: true });
  net.press('F12');
  net.go(1);
  assert.ok(net.shown().includes('PXE-M0F: Exiting PXE ROM.'));
  net.go(4000);
  assert.equal(net.booted(), 1);
});

test('powering off part way leaves no timer and no key listener behind', (t) => {
  for (const key of [null, 'F2', 'F12', 'Escape']) {
    for (const at of [100, 900, 2000]) {
      const pc = power(t);
      if (key) pc.press(key);
      pc.go(at);
      pc.firmware.destroy();
      assert.deepEqual([pc.waiting(), pc.listening()], [0, 0], `${key} at ${at}`);
      pc.go(20000);
      assert.equal(pc.booted(), 0);
    }
  }
});
