// Layer 2 session record (ui/vm-session.js) and VM window clamping (ui/windows-ui.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';

const data = new Map();
globalThis.window = {
  sessionStorage: {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  },
};

const { cleanVms, readVms, writeVms, dropVm } = await import('../site/assets/js/ui/vm-session.js');
const { clampVm, resizeVm, VM_EDGES } = await import('../site/assets/js/ui/windows-ui.js');
const { SESSION_KEYS, VM_WINDOW, VM_LOG } = await import('../site/assets/js/core/constants.js');
const { VMS } = await import('../site/assets/js/data/commands.js');
// More entries than the lab has VMs: such a record is refused whole.
const tooMany = (fill) => Array.from({ length: VMS.length + 1 }, fill);

test('the VM session keeps known guests once, a valid front, and bounded numbers', () => {
  const clean = cleanVms({
    v: 2,
    front: 'parrot01',
    vms: [
      { id: 'ws01', floating: true, x: -50, y: 1e9, w: 10, h: 300.6 },
      { id: 'ws01', floating: false },
      { id: '__proto__' },
      { id: 'parrot01', floating: 'yes', x: NaN },
      ...tooMany(() => ({})).slice(4),
    ],
  });
  assert.deepEqual(clean.vms.map((vm) => vm.id), []);
  const ok = cleanVms({ v: 2, front: 'parrot01', vms: [{ id: 'ws01', floating: true, x: -50, y: 1e9, w: 10, h: 300.6 }, { id: 'ws01' }, { id: 'parrot01', floating: 'yes', x: NaN }] });
  assert.deepEqual(ok.vms.map((vm) => vm.id), ['ws01', 'parrot01']);
  assert.deepEqual(ok.vms[0], { id: 'ws01', minimized: false, floating: true, x: 0, y: VM_WINDOW.maxCoordinate, w: VM_WINDOW.minWidth, h: 301, cwd: '', log: [] });
  // Console lines: known kinds only, no control characters, cut to length, last ones kept.
  const logged = cleanVms({ v: 2, vms: [{ id: 'ws01', cwd: 'users/analyst', log: [
    { kind: 'cmd', text: 'PS C:\> dir' }, { kind: 'script', text: 'x' }, { kind: 'out', text: 'ab' }, { kind: 'out', text: 'y'.repeat(500) }, 'nope',
  ] }] }).vms[0];
  assert.equal(logged.cwd, 'users/analyst');
  assert.deepEqual(logged.log.map((line) => line.kind), ['cmd', 'out']);
  assert.equal(logged.log[1].text.length, VM_LOG.length);
  const many = Array.from({ length: 100 }, (_, i) => ({ kind: 'out', text: String(i) }));
  assert.equal(cleanVms({ v: 2, vms: [{ id: 'ws01', log: many }] }).vms[0].log.length, VM_LOG.lines);
  assert.equal(cleanVms({ v: 2, vms: [{ id: 'ws01', cwd: 'x'.repeat(300) }] }).vms[0].cwd, '');
  assert.equal(ok.vms[1].floating, false);
  assert.equal(cleanVms({ v: 2, vms: [{ id: 'ubuntu-red', minimized: true }] }).vms[0].minimized, true);
  assert.equal(cleanVms({ v: 2, vms: [{ id: 'ubuntu-red', minimized: 'yes' }] }).vms[0].minimized, false);
  assert.equal(ok.vms[1].x, 0);
  assert.equal(ok.front, 'parrot01');
  assert.equal(cleanVms({ v: 2, front: 'ubuntu-red', vms: [{ id: 'ws01' }] }).front, null, 'front must be running');
  for (const raw of [null, 'x', { v: 1, vms: [] }, { v: 2, vms: 'ws01' }, { v: 2, vms: tooMany(() => ({})) }]) {
    assert.deepEqual(cleanVms(raw).vms, [], JSON.stringify(raw));
  }
});

test('the record is written, dropped per guest and removed when empty', () => {
  data.clear();
  writeVms({ v: 2, front: 'ws01', vms: [{ id: 'ws01' }, { id: 'parrot01' }] });
  assert.deepEqual(readVms().vms.map((vm) => vm.id), ['ws01', 'parrot01']);
  dropVm('ws01');
  assert.equal(readVms().front, null);
  assert.deepEqual(readVms().vms.map((vm) => vm.id), ['parrot01']);
  dropVm('parrot01');
  assert.equal(data.has(SESSION_KEYS.vms), false);
  data.set(SESSION_KEYS.vms, '{"v":2,"vms":[{"id":"ubuntu-red","w":1e400}]}');
  assert.equal(readVms().vms[0].w, VM_WINDOW.defaultWidth, 'non-finite numbers fall back');
});

test('floating VM windows stay inside the desk', () => {
  const desk = [1600, 860];
  assert.deepEqual(clampVm({ x: -40, y: -10, w: 800, h: 450 }, ...desk), { x: 0, y: 0, w: 800, h: 450 });
  assert.deepEqual(clampVm({ x: 1500, y: 800, w: 800, h: 450 }, ...desk), { x: 800, y: 410, w: 800, h: 450 });
  assert.deepEqual(clampVm({ x: 0, y: 0, w: 5000, h: 5000 }, ...desk), { x: 0, y: 0, w: 1600, h: 860 });
  assert.deepEqual(clampVm({ x: 0, y: 0, w: 10, h: 10 }, ...desk), { x: 0, y: 0, w: VM_WINDOW.minWidth, h: VM_WINDOW.minHeight });
});

test('VM windows resize from every edge and corner, keeping the opposite edges and the minimum', () => {
  const desk = [1600, 860];
  const from = { floating: true, x: 400, y: 200, w: 800, h: 450 };
  assert.deepEqual(VM_EDGES, ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']);
  assert.deepEqual(resizeVm(from, 'e', 100, 50, ...desk), { ...from, w: 900 });
  assert.deepEqual(resizeVm(from, 's', 100, 50, ...desk), { ...from, h: 500 });
  assert.deepEqual(resizeVm(from, 'w', -100, 0, ...desk), { ...from, x: 300, w: 900 });
  assert.deepEqual(resizeVm(from, 'n', 0, -100, ...desk), { ...from, y: 100, h: 550 });
  assert.deepEqual(resizeVm(from, 'nw', 50, 40, ...desk), { ...from, x: 450, y: 240, w: 750, h: 410 });
  assert.deepEqual(resizeVm(from, 'se', 10, 10, ...desk), { ...from, w: 810, h: 460 });
  // Never smaller than the minimum: the dragged edge stops, the opposite one stays.
  const tiny = resizeVm(from, 'w', 2000, 0, ...desk);
  assert.deepEqual([tiny.x + tiny.w, tiny.w], [1200, VM_WINDOW.minWidth]);
  const short = resizeVm(from, 'n', 0, 2000, ...desk);
  assert.deepEqual([short.y + short.h, short.h], [650, VM_WINDOW.minHeight]);
  // Never past the desk.
  assert.deepEqual(resizeVm(from, 'nw', -2000, -2000, ...desk), { ...from, x: 0, y: 0, w: 1200, h: 650 });
  assert.deepEqual(resizeVm(from, 'se', 2000, 2000, ...desk), { ...from, w: 1200, h: 660 });
});

test('VM files past the shared storage limit are refused as a full disk, never dropped later', async () => {
  const { readVmFiles, writeVmFiles, vmFilesFit } = await import('../site/assets/js/ui/vm-session.js');
  const { bootGuest, runGuest, saveFile, makeDir, exportFiles, nodeAt } = await import('../site/assets/js/features/guest-engine.js');
  const { VMS } = await import('../site/assets/js/data/commands.js');
  const { LIMITS, VM_FILES } = await import('../site/assets/js/core/constants.js');
  data.clear();
  // As layers/layer2.js sets a VM up.
  const boot = (id) => {
    const guest = bootGuest(VMS.find((vm) => vm.id === id));
    guest.fits = (files) => vmFilesFit(id, files);
    return guest;
  };
  const keep = (guest) => writeVmFiles(guest.vm.id, exportFiles(guest));
  const page = 'x'.repeat(VM_FILES.content);

  const red = boot('ubuntu-red');
  let count = 0;
  while (saveFile(red, red.home, `note${count}.txt`, page).ok) {
    count += 1;
    keep(red);
    assert.equal(readVmFiles('ubuntu-red').files.length, count, 'every accepted file is in the session');
  }
  assert.ok(count >= 4 && count < VM_FILES.files, `stopped by the shared limit, not the file count (${count})`);
  assert.equal(nodeAt(red, [...red.home, `note${count}.txt`]), null, 'the refused file is not left on the VM');
  assert.ok(data.get(SESSION_KEYS.vmFiles).length <= LIMITS.storageCodeUnits);

  // Another VM shares what is left, in bytes: letters outside ASCII take more.
  const blue = boot('ubuntu-blue');
  assert.equal(saveFile(blue, blue.home, 'plan.txt', 'short').ok, true);
  keep(blue);
  assert.equal(saveFile(blue, blue.home, 'plan.txt', '\u20ac'.repeat(VM_FILES.content)).error, 'full');
  assert.equal(nodeAt(blue, [...blue.home, 'plan.txt']).content, 'short', 'a refused save keeps the file as it was');
  assert.equal(readVmFiles('ubuntu-blue').files.length, 1);

  // The shell says so, and a folder needs room too.
  const left = LIMITS.storageBytes - data.get(SESSION_KEYS.vmFiles).length;
  assert.equal(saveFile(blue, blue.home, 'fill.txt', 'y'.repeat(left - 40)).ok, true);
  keep(blue);
  assert.match(runGuest(blue, `cp /etc/hostname ${'n'.repeat(60)}`).lines[0].text, /No space left on device/);
  assert.equal(makeDir(blue, blue.home, 'd'.repeat(60)).error, 'full');
  // Making a file smaller always works.
  assert.equal(saveFile(red, red.home, 'note0.txt', 'short').ok, true);
  data.clear();
});
