// "Gone phishing" (#1046, data/missions/phish-1.js), the first purple mission, and the
// engine pieces it brought (features/mission-engine.js, December 26, 2026): acts played
// from different seats in one ticket, remembered early steps, and steps that need a VM on.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { MISSIONS, MISSION_FLAG_IDS, observe, missionView, missionsFor, objectiveSeat, missionSeats, waitingOn } = await import('../site/assets/js/features/mission-engine.js');
const { VMS } = await import('../site/assets/js/data/commands.js');
const { bootGuest, runGuest } = await import('../site/assets/js/features/guest-engine.js');

const PHISH = MISSIONS.find((mission) => mission.id === 'phish-1');
const OPEN = Object.freeze(['m-blue-1-done']);
const flag = (id) => `m-phish-1-${id}`;
const stepsOf = (act) => PHISH.objectives.filter((objective) => objective.act === act);
const ROE = { seat: 'ubuntu-red', type: 'command', value: 'cat ~/rules-of-engagement.txt', read: 'home/operator/rules-of-engagement.txt' };

test('Gone phishing is a two-act mission on both seats that ends on blue and opens after Blue 1', () => {
  assert.deepEqual(missionSeats(PHISH), ['ubuntu-red', 'ubuntu-blue']);
  assert.ok(missionsFor('ubuntu-red').includes(PHISH));
  assert.deepEqual(missionsFor('ubuntu-blue').map((mission) => mission.id), ['blue-1', 'phish-1']);
  assert.deepEqual(PHISH.acts.map((act) => act.id), ['red', 'blue'], 'red first, and the lab ends on blue');
  assert.equal(PHISH.seat, PHISH.acts.at(-1).seat, 'the mission seat is the one it ends on');
  for (const objective of PHISH.objectives) {
    const act = PHISH.acts.find((entry) => entry.id === objective.act);
    assert.ok(act, `${objective.id} names a known act`);
    assert.equal(objectiveSeat(PHISH, objective), act.seat);
  }
  assert.equal(missionView([], PHISH).open, false);
  assert.equal(missionView(OPEN, PHISH).open, true);
});

test('step ids are unique across both acts (their flags would collide)', () => {
  const ids = PHISH.objectives.map((objective) => objective.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("the scope step ticks from ubuntu-red's real shell, and only from there", () => {
  const red = bootGuest(VMS.find((vm) => vm.id === 'ubuntu-red'));
  let flags = [...OPEN];
  for (const result of runGuest(red, 'cat ~/rules-of-engagement.txt').results) flags = [...flags, ...observe(flags, result).flags];
  assert.ok(flags.includes(flag('scope')));
  // The same read reported from the blue desk counts for nothing.
  assert.deepEqual(observe(OPEN, { ...ROE, seat: 'ubuntu-blue' }).flags.filter((id) => id.startsWith('m-phish-1-scope')), []);
});

test('Act 2 waits for Act 1, but an early action is remembered and ticks when its turn comes', () => {
  // Before Act 1 is done, reading the lure's original on the blue desk only leaves an
  // -early flag.
  const early = observe(OPEN, { seat: 'ubuntu-blue', type: 'opened', value: 'mail/lure/source' });
  assert.deepEqual(early.flags, [flag('report-early')]);
  assert.deepEqual(early.completed, []);
  assert.equal(missionView([...OPEN, ...early.flags], PHISH).acts[1].open, false);
  // Every other red step done, then the scope read closes Act 1: Act 2 opens in the same
  // pass, and the remembered step ticks without being done again.
  const others = stepsOf('red').filter((objective) => objective.id !== 'scope').map((objective) => flag(objective.id));
  const close = observe([...OPEN, ...others, ...early.flags], ROE);
  assert.ok(close.flags.includes(flag('scope')));
  assert.ok(close.flags.includes(flag('report-seen')), "the remembered step's questions opened");
  assert.deepEqual(close.asked.map(({ objective }) => objective.id), ['report']);
  // Act 1 closed and named Act 2 as next.
  assert.deepEqual(close.acts.map(({ act, next }) => [act.id, next && next.id]), [['red', 'blue']]);
  const view = missionView([...OPEN, ...others, ...early.flags, ...close.flags], PHISH);
  assert.deepEqual(view.acts.map((act) => [act.id, act.open]), [['red', true], ['blue', true]]);
  assert.equal(view.acts[0].done, true);
});

test('an action that never met its step is not remembered, and closed missions remember nothing', () => {
  assert.deepEqual(observe(OPEN, { seat: 'ubuntu-blue', type: 'opened', value: 'mail/welcome' }).flags, []);
  assert.deepEqual(observe(OPEN, { seat: 'ubuntu-red', type: 'opened', value: 'mail/lure/source' }).flags, [], 'the blue step from the red seat');
  assert.deepEqual(observe([], { seat: 'ubuntu-blue', type: 'opened', value: 'mail/lure/source' }).flags, [], 'not open before Blue 1');
});

test('Blue 1 keeps its strict order: it remembers nothing (no -early flags, early reads dropped)', () => {
  assert.equal(MISSION_FLAG_IDS.some((id) => id.startsWith('m-blue-1-') && id.endsWith('-early')), false);
  const read = { seat: 'ubuntu-blue', type: 'command', value: 'cat /var/log/remote/web01/apache2/access.log', read: 'var/log/remote/web01/apache2/access.log' };
  assert.deepEqual(observe(['m-red-2-done'], read).flags, []);
});

test('waitingOn names the VMs a step needs that are off, known VMs only', () => {
  const on = (id) => id !== 'ws01';
  assert.deepEqual(waitingOn({ needs: ['ws01', 'web01', 'not-a-vm', 'constructor'] }, on), ['ws01']);
  assert.deepEqual(waitingOn({ needs: ['ws01'] }, () => true), []);
  assert.deepEqual(waitingOn({}, on), []);
  assert.deepEqual(waitingOn(null, on), []);
  assert.deepEqual(waitingOn({ needs: 'ws01' }, on), [], 'needs must be a list');
});
