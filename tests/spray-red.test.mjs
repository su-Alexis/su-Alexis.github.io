// Spray and pray, Act 1 and the whole ticket (#1047, stage 5, December 26, 2026): drizzle,
// the red team's spray tool (features/drizzle.js), on parrot01, then Act 2 on dc01 with
// drizzle's own replay, through the real guest and mission engines.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { MISSIONS, observe, askView, checkAsk, missionView } = await import('../site/assets/js/features/mission-engine.js');
const { stateOf, withState } = await import('../site/assets/js/features/scenario.js');
const { securityLog } = await import('../site/assets/js/features/winevents.js');
const { bootGuest, runGuest, nodeAt, children } = await import('../site/assets/js/features/guest-engine.js');
const { VMS } = await import('../site/assets/js/data/commands.js');

const SPRAY = MISSIONS.find((mission) => mission.id === 'spray-1');
const flag = (id) => `m-spray-1-${id}`;
const texts = (result) => result.lines.map((line) => line.text).join('\n');

function lab() {
  const on = new Set(['parrot01', 'dc01']);
  const state = { flags: ['m-phish-1-done'], scenario: [], unlocks: [], acts: [] };
  const guests = new Map();
  const guest = (id) => {
    if (!guests.has(id)) {
      const g = bootGuest(VMS.find((vm) => vm.id === id));
      g.running = (other) => on.has(other);
      g.scenario = () => state.scenario;
      guests.set(id, g);
    }
    return guests.get(id);
  };
  const files = (vm, path) => {
    const dir = nodeAt(guest(vm), path.split('/'));
    return dir && dir.dir ? children(guest(vm), dir).filter((node) => !node.dir).map((node) => ({ content: node.content })) : [];
  };
  const feed = (event) => {
    for (const id of event.evidence || []) if (!state.scenario.includes(id)) state.scenario = [...state.scenario, id];
    for (const change of [event.effect, ...(event.effects || [])].filter(Boolean)) state.scenario = withState(state.scenario, change.vm, change.fixture, change.value);
    const out = observe(state.flags, { ...event, state: stateOf(event.target || event.seat, state.scenario) }, { scenario: state.scenario, files, hasFile: () => false });
    state.flags = [...state.flags, ...out.flags];
    state.unlocks.push(...out.unlocks);
    state.acts.push(...out.acts.map(({ act }) => act.id));
    return out;
  };
  const step = (id) => SPRAY.objectives.find((objective) => objective.id === id);
  return {
    state, on, feed,
    run(vm, line) {
      const result = runGuest(guest(vm), line);
      for (const event of result.results || []) feed(event);
      return result;
    },
    has: (id) => state.flags.includes(flag(id)),
    view: (id) => askView(SPRAY, step(id), state.scenario),
    answer(id, seat) {
      const right = Object.fromEntries(askView(SPRAY, step(id), state.scenario).map((question) => [question.id, question.answer]));
      assert.ok(checkAsk(SPRAY, step(id), right, state.scenario).ok, `${id} answers`);
      return feed({ seat, type: 'answer', value: id });
    },
  };
}

function playAct1(world) {
  world.run('parrot01', 'cat ~/rules-of-engagement-1047.txt');
  world.run('parrot01', 'nmap -p 88,389 dc01.corp.example');
  world.run('parrot01', 'drizzle users');
  world.run('parrot01', 'drizzle spray dc01.corp.example');
  world.run('parrot01', 'drizzle ldap svc-backup "Domain Admins"');
  world.run('parrot01', 'drizzle report');
  world.answer('findings', 'parrot01');
}

test('drizzle lives on parrot01 only, and never repeats a word it does not take', () => {
  const world = lab();
  assert.match(texts(world.run('parrot01', 'drizzle help')), /authorized tests/);
  assert.match(texts(world.run('ubuntu-red', 'drizzle users')), /drizzle: command not found/);
  assert.doesNotMatch(texts(world.run('parrot01', 'drizzle crack hunter22')), /hunter22|crack/);
});

test('Act 1 end to end: scope, find the DC, one round, one read-only query, findings', () => {
  const world = lab();
  playAct1(world);
  for (const id of ['scope', 'find-dc', 'spray', 'use', 'findings']) assert.ok(world.has(id), id);
  assert.deepEqual(world.state.acts, ['red']);
  // dc01's log now holds eight failures, svc-backup's ticket and its network sign-in.
  assert.equal(securityLog('dc01', world.state.scenario, { ids: [4771] }).length, 8);
  assert.equal(securityLog('dc01', world.state.scenario, { ids: [4768] })[0].fields[0].value, 'svc-backup');
  assert.equal(securityLog('dc01', world.state.scenario, { ids: [4624] })[0].fields.find((field) => field.name === 'Account Name').value, 'svc-backup');
  assert.equal(missionView(world.state.flags, SPRAY).acts[1].open, true);
});

test('drizzle keeps to the rules: dc01 on, one round, the query only with a found account', () => {
  const world = lab();
  assert.match(texts(world.run('parrot01', 'drizzle ldap svc-backup "Domain Admins"')), /no valid account/);
  world.on.delete('dc01');
  world.run('parrot01', 'drizzle spray dc01.corp.example');
  assert.deepEqual(world.state.scenario, [], 'nothing reaches a powered-off DC');
  world.on.add('dc01');
  world.run('parrot01', 'drizzle spray dc01.corp.example');
  assert.match(texts(world.run('parrot01', 'drizzle spray dc01.corp.example')), /no second round/);
  assert.equal(world.state.scenario.filter((id) => id.startsWith('e-dc01-kerb')).length, 9, 'one round of nine guesses');
  // The found password is never shown.
  for (const line of texts(world.run('parrot01', 'drizzle report')).split('\n').filter((text) => /password(?!-spray)/i.test(text))) assert.match(line, /not shown/);
});

test('the whole ticket: Act 1, then Act 2 on dc01 with drizzle\'s own replay, and cam01 unlocks', async () => {
  const world = lab();
  playAct1(world);
  world.run('dc01', 'Get-WinEvent -LogName Security -FilterXPath "*[System[EventID=4771]]"');
  world.answer('failures', 'dc01');
  world.run('dc01', 'Get-WinEvent -LogName Security -FilterXPath "*[System[EventID=4768]]"');
  world.answer('success', 'dc01');
  world.run('dc01', 'Get-ADUser svc-backup -Properties *');
  world.answer('account', 'dc01');
  world.run('dc01', 'mkdir evidence');
  world.run('dc01', 'wevtutil epl Security C:\\Users\\Administrator\\evidence\\security.evtx');
  // A replay before the reset is refused as a second round, and earns nothing.
  world.run('parrot01', 'drizzle spray dc01.corp.example');
  assert.equal(world.has('replay-seen'), false);
  world.run('dc01', 'Set-ADAccountPassword -Identity svc-backup -Reset');
  world.run('dc01', 'Set-ADUser -Identity svc-backup -PasswordNeverExpires $false');
  // The Default Domain Policy edited in the Group Policy editor (its events, as layers/
  // layer2.js reports them), then applied.
  const { gpoEdit } = await import('../site/assets/js/features/ad-tools.js');
  world.feed({ seat: 'dc01', type: 'app', value: 'gpme', effects: [...gpoEdit('MinimumPasswordLength=14'), ...gpoEdit('LockoutBadCount=10')] });
  world.run('dc01', 'gpupdate /force');
  for (const id of ['preserve', 'contain', 'policy']) assert.ok(world.has(id), id);
  const replay = world.run('parrot01', 'drizzle spray dc01.corp.example');
  assert.match(texts(replay), /0 valid accounts/);
  assert.ok(world.has('replay-seen'));
  // The found password no longer binds either.
  assert.match(texts(world.run('parrot01', 'drizzle ldap svc-backup "Domain Admins"')), /invalid credentials/);
  world.answer('replay', 'dc01');
  assert.ok(world.has('done'));
  assert.deepEqual(world.state.unlocks, ['cam01']);
  assert.deepEqual(world.state.acts, ['red', 'blue']);
});
