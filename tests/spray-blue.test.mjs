// Spray and pray, Act 2 and the finale (#1047, stage 4, December 26, 2026): the blue act on
// dc01, played through the real guest and mission engines on a stand-in red trail (what
// Act 1 leaves in dc01's Security log). Act 1's spray tool arrives in stage 5; until then
// its replay is fed as the result it will produce.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { MISSIONS, observe, askView, checkAsk, missionView } = await import('../site/assets/js/features/mission-engine.js');
const { stateOf, withState, blocked } = await import('../site/assets/js/features/scenario.js');
const { bootGuest, runGuest, nodeAt, children } = await import('../site/assets/js/features/guest-engine.js');
const { VMS } = await import('../site/assets/js/data/commands.js');

const SPRAY = MISSIONS.find((mission) => mission.id === 'spray-1');
const flag = (id) => `m-spray-1-${id}`;
const IN_SCOPE = ['analyst', 'mchen', 'ldavis', 'jokafor', 'rsilva', 'pnovak', 'tahmed', 'kberg', 'svc-backup'];
const RED_DONE = SPRAY.objectives.filter((objective) => objective.act === 'red').map((objective) => flag(objective.id));
const TRAIL = [...IN_SCOPE.filter((user) => user !== 'svc-backup').map((user) => `e-dc01-kerb-fail-${user}-parrot01`),
  'e-dc01-kerb-ok-svc-backup-parrot01', 'e-dc01-logon-net-svc-backup-parrot01'];

function lab() {
  const state = { flags: ['m-phish-1-done', ...RED_DONE], scenario: [...TRAIL], unlocks: [] };
  const guest = bootGuest(VMS.find((vm) => vm.id === 'dc01'));
  guest.running = () => true;
  guest.scenario = () => state.scenario;
  const files = (vm, path) => {
    const dir = vm === 'dc01' ? nodeAt(guest, path.split('/')) : null;
    return dir && dir.dir ? children(guest, dir).filter((node) => !node.dir).map((node) => ({ content: node.content })) : [];
  };
  const feed = (event) => {
    for (const id of event.evidence || []) if (!state.scenario.includes(id)) state.scenario = [...state.scenario, id];
    for (const change of [event.effect, ...(event.effects || [])].filter(Boolean)) state.scenario = withState(state.scenario, change.vm, change.fixture, change.value);
    const out = observe(state.flags, { ...event, state: stateOf(event.target || event.seat, state.scenario) }, { scenario: state.scenario, files, hasFile: () => false });
    state.flags = [...state.flags, ...out.flags];
    state.unlocks.push(...out.unlocks);
    return out;
  };
  const step = (id) => SPRAY.objectives.find((objective) => objective.id === id);
  return {
    state,
    run: (line) => (runGuest(guest, line).results || []).map(feed),
    feed,
    has: (id) => state.flags.includes(flag(id)),
    view: (id) => askView(SPRAY, step(id), state.scenario),
    answer(id) {
      const right = Object.fromEntries(askView(SPRAY, step(id), state.scenario).map((question) => [question.id, question.answer]));
      assert.ok(checkAsk(SPRAY, step(id), right, state.scenario).ok, `${id} answers`);
      return feed({ seat: 'dc01', type: 'answer', value: id });
    },
  };
}
// The replay from parrot01, as stage 5's spray tool will report it.
const replay = (svcReset = true) => ({
  seat: 'parrot01', type: 'command', value: 'drizzle spray dc01.corp.example', target: 'dc01', outcome: 'ok',
  evidence: svcReset ? IN_SCOPE.map((user) => `e-dc01-kerb-fail-after-${user}-parrot01`) : [],
});

function investigate(world) {
  world.run('Get-WinEvent -LogName Security -FilterXPath "*[System[EventID=4771]]"');
  world.answer('failures');
  world.run('Get-EventLog -LogName Security -InstanceId 4768');
  world.answer('success');
  world.run('Get-ADUser svc-backup -Properties *');
  world.answer('account');
}
function preserve(world) {
  world.run('mkdir evidence');
  world.run('wevtutil epl Security C:\\Users\\Administrator\\evidence\\security.evtx');
}
// The Group Policy editor's edits, as layers/layer2.js reports them (features/ad-tools.js gpoEdit).
const gpo = async (world, setting) => {
  const { gpoEdit } = await import('../site/assets/js/features/ad-tools.js');
  world.feed({ seat: 'dc01', type: 'app', value: 'gpme', effects: gpoEdit(setting) });
};
async function fix(world) {
  world.run('Set-ADAccountPassword -Identity svc-backup -Reset');
  world.run('Set-ADUser -Identity svc-backup -PasswordNeverExpires $false');
  await gpo(world, 'MinimumPasswordLength=14');
  await gpo(world, 'LockoutBadCount=10');
  world.run('gpupdate /force');
}

test('Act 2 end to end on dc01: investigate, export, fix, replay, close, and cam01 unlocks', async () => {
  const world = lab();
  assert.equal(missionView(world.state.flags, SPRAY).acts[1].open, true);
  investigate(world);
  for (const id of ['failures', 'success', 'account']) assert.ok(world.has(id), id);
  preserve(world);
  assert.ok(world.has('preserve'), 'preserve');
  await fix(world);
  assert.ok(world.has('contain') && world.has('policy'));
  world.feed(replay());
  assert.ok(world.has('replay-seen'));
  assert.deepEqual(world.view('replay')[0].answer, ['parrot01']);
  assert.deepEqual(world.view('replay')[2].answer, ['preserved', 'reset', 'policy', 'replayed']);
  world.answer('replay');
  assert.ok(world.has('done'));
  assert.deepEqual(world.state.unlocks, ['cam01']);
});

test('the answers come from the trail: the source address and the account that got in', () => {
  const world = lab();
  world.run('Get-WinEvent -LogName Security -FilterXPath "*[System[EventID=4771]]"');
  assert.deepEqual(world.view('failures')[1].answer, ['198.51.100.10']);
  world.run('Get-WinEvent -LogName Security -FilterXPath "*[System[EventID=4624]]"');
  assert.deepEqual(world.view('success')[0].answer, ['svc-backup']);
  // Corp's own traffic (analyst from ws01) is in the log but not in the answers.
  assert.ok(!world.view('failures')[1].answer.includes('198.51.100.20'));
});

test('fixing first never blocks the export, and a replay before the reset does not count', async () => {
  const world = lab();
  world.feed(replay(false));
  assert.equal(world.has('replay-seen'), false);
  await fix(world);
  preserve(world);
  assert.ok(world.has('preserve'));
});

test('a block on parrot01 is optional, joins the answers, and can be lifted for the replay', async () => {
  const world = lab();
  world.run('New-NetFirewallRule -DisplayName blockspray -RemoteAddress 198.51.100.10 -Action Block');
  assert.ok(blocked('dc01', 'parrot01', world.state.scenario));
  world.run('netsh advfirewall firewall delete rule name=all remoteip=198.51.100.10');
  assert.equal(blocked('dc01', 'parrot01', world.state.scenario), false);
  world.run('netsh advfirewall firewall add rule name=spray dir=in action=block remoteip=198.51.100.10');
  investigate(world);
  preserve(world);
  await fix(world);
  world.feed(replay());
  assert.ok(world.view('replay')[2].answer.includes('blocked'), 'the block is one of the things done');
});

test('the ticket closes only while the fixes hold, and a policy set only on the domain object does not count', async () => {
  const world = lab();
  investigate(world);
  preserve(world);
  await fix(world);
  // Undo the lockout on the domain object after its step ticked: the step stays ticked,
  // the ticket stays open, and the next gpupdate puts the GPO's value back.
  world.run('Set-ADDefaultDomainPasswordPolicy -Identity corp.example -LockoutThreshold 0');
  assert.ok(world.has('policy'));
  world.feed(replay());
  world.answer('replay');
  assert.equal(world.has('done'), false);
  world.run('gpupdate /force');
  assert.ok(world.has('done'));
});

test('setting the policy only on the domain object does not tick the step', () => {
  const world = lab();
  world.run('Set-ADDefaultDomainPasswordPolicy -Identity corp.example -MinPasswordLength 14 -LockoutThreshold 10');
  world.run('net accounts /minpwlen:14 /lockoutthreshold:10 /domain');
  assert.equal(world.has('policy'), false, 'the GPO still says 7 and 0');
});
