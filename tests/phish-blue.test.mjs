// Gone phishing, Act 2 and the finale (#1046, stage 4, December 26, 2026): the blue act
// played through the real guest engine and mission engine on a stand-in red trail (what
// Act 1 leaves on mail01 and router01), the way layers/layer2.js feeds them. Act 1's own
// commands (hookline) arrive in stage 5; until then its replays are fed as the results
// they will produce.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { MISSIONS, observe, askView, checkAsk, missionView } = await import('../site/assets/js/features/mission-engine.js');
const { stateOf, withState } = await import('../site/assets/js/features/scenario.js');
const { bootGuest, runGuest, nodeAt, children } = await import('../site/assets/js/features/guest-engine.js');
const { VMS } = await import('../site/assets/js/data/commands.js');

const PHISH = MISSIONS.find((mission) => mission.id === 'phish-1');
const flag = (id) => `m-phish-1-${id}`;
// Act 1 as it will end: every red step done, and the trail it leaves.
const RED_DONE = PHISH.objectives.filter((objective) => objective.act === 'red').map((objective) => flag(objective.id));
const TRAIL = ['e-router01-dns-mx-ubuntu-red', 'e-mail01-lure-delivered-ubuntu-red', 'e-router01-dns-lure-ws01',
  'e-mail01-imap-login-analyst-ubuntu-red', 'e-mail01-rule-added-analyst-ubuntu-red'];

function lab({ trail = TRAIL } = {}) {
  let scenario = withState(withState([...trail], 'mail01', 'rule', 'active'), 'mail01', 'sessions', 'attacker');
  const state = { flags: ['m-blue-1-done', ...RED_DONE], unlocks: [], finished: [] };
  const guests = new Map();
  const guest = (id) => {
    if (!guests.has(id)) {
      const g = bootGuest(VMS.find((vm) => vm.id === id));
      g.running = () => true;
      g.scenario = () => scenario;
      guests.set(id, g);
    }
    return guests.get(id);
  };
  const files = (vm, path) => {
    const dir = nodeAt(guest(vm), path.split('/'));
    return dir && dir.dir ? children(guest(vm), dir).filter((node) => !node.dir).map((node) => ({ content: node.content })) : [];
  };
  const feed = (event) => {
    for (const id of event.evidence || []) if (!scenario.includes(id)) scenario = [...scenario, id];
    for (const change of [event.effect, ...(event.effects || [])].filter(Boolean)) scenario = withState(scenario, change.vm, change.fixture, change.value);
    const target = event.target || event.seat;
    const out = observe(state.flags, { ...event, state: stateOf(target, scenario) }, { scenario, files, hasFile: () => false });
    state.flags = [...state.flags, ...out.flags];
    state.unlocks.push(...out.unlocks);
    state.finished.push(...out.finished.map((mission) => mission.id));
    return out;
  };
  const step = (id) => PHISH.objectives.find((objective) => objective.id === id);
  return {
    state,
    get scenario() { return scenario; },
    run: (vm, line) => (runGuest(guest(vm), line).results || []).map(feed),
    // The command's own results (fed too), for checking what the tool reported.
    results: (vm, line) => (runGuest(guest(vm), line).results || []).map((result) => (feed(result), result)),
    feed,
    has: (id) => state.flags.includes(flag(id)),
    view: (id) => askView(PHISH, step(id), scenario),
    // Answers each question with its right answer, as Tickets sends them once checked.
    answer(id) {
      const right = Object.fromEntries(askView(PHISH, step(id), scenario).map((question) => [question.id, question.answer]));
      assert.ok(checkAsk(PHISH, step(id), right, scenario).ok, `${id} answers`);
      return feed({ seat: 'ubuntu-blue', type: 'answer', value: id });
    },
  };
}

// The replays from ubuntu-red, as stage 5's hookline will report them.
const resend = (refused) => ({
  seat: 'ubuntu-red', type: 'command', value: 'hookline send it-desk analyst@corp.example', target: 'mail01',
  outcome: refused ? 'denied' : 'ok', reason: refused ? 'permission' : '',
  evidence: [refused ? 'e-mail01-lure-rejected-ubuntu-red' : 'e-mail01-lure-delivered-ubuntu-red'],
});
const reuse = (refused) => ({
  seat: 'ubuntu-red', type: 'command', value: 'hookline use analyst', target: 'mail01',
  outcome: refused ? 'denied' : 'ok', reason: refused ? 'auth' : '',
  evidence: [refused ? 'e-mail01-imap-login-refused-analyst-ubuntu-red' : 'e-mail01-imap-login-analyst-ubuntu-red'],
});

function investigate(world) {
  world.feed({ seat: 'ubuntu-blue', type: 'opened', value: 'mail/lure/source' });
  world.answer('report');
  world.run('ubuntu-blue', 'grep c0rp /var/log/remote/mail01/mail.log');
  world.answer('mail-log');
  world.run('ubuntu-blue', 'grep c0rp /var/log/remote/router01/dnsmasq.log');
  world.answer('clicked');
  world.run('mail01', 'sudo doveadm sieve get -u analyst sync');
  world.answer('filter');
  world.run('ws01', 'Get-Process');
  world.answer('desk');
}
function preserve(world) {
  world.run('ubuntu-blue', 'mkdir ~/evidence');
  world.run('ubuntu-blue', 'cp /var/log/remote/mail01/mail.log ~/evidence/');
  world.run('ubuntu-blue', 'cp /var/log/remote/router01/dnsmasq.log ~/evidence/');
}
function fix(world) {
  world.run('mail01', 'sudo doveadm move -A Quarantine mailbox INBOX from it-desk@c0rp.example');
  world.run('mail01', "sudo sed -i '$a c0rp.example REJECT' /etc/postfix/sender_access");
  world.run('mail01', 'sudo postmap /etc/postfix/sender_access');
  world.run('router01', "sed -i '$a address=/c0rp.example/' /etc/dnsmasq.conf");
  world.run('router01', 'service dnsmasq restart');
  world.run('mail01', 'sudo doveadm sieve delete -a -u analyst sync');
  world.run('mail01', 'sudo passwd -l analyst');
  world.run('mail01', 'sudo doveadm kick 198.51.100.31');
}

test('Act 2 end to end: investigate, preserve, fix, replay, close, and dc01 unlocks', () => {
  const world = lab();
  assert.equal(missionView(world.state.flags, PHISH).acts[1].open, true, 'Act 2 opens after Act 1');
  investigate(world);
  for (const id of ['report', 'mail-log', 'clicked', 'filter', 'desk']) assert.ok(world.has(id), id);
  // The answers follow the trail: the sender's address and the clicker came from the logs.
  preserve(world);
  assert.ok(world.has('preserve'), 'preserve');
  fix(world);
  for (const id of ['purge', 'block', 'contain']) assert.ok(world.has(id), id);
  world.feed(resend(true));
  assert.ok(world.has('replay-send'), 'replay-send');
  world.feed(reuse(true));
  assert.ok(world.has('replay-login-seen'), 'closing questions open');
  assert.deepEqual(world.view('replay-login')[0].answer, ['ubuntu-red']);
  assert.deepEqual(world.view('replay-login')[1].answer, ['analyst']);
  world.answer('replay-login');
  assert.ok(world.has('done'), 'done');
  assert.deepEqual(world.state.unlocks, ['dc01']);
});

test("the investigation's answers come from the trail actually left", () => {
  const world = lab({ trail: [...TRAIL, 'e-router01-dns-lure-ubuntu-red'] });
  world.feed({ seat: 'ubuntu-blue', type: 'opened', value: 'mail/lure/source' });
  world.run('ubuntu-blue', 'cat /var/log/remote/mail01/mail.log');
  assert.deepEqual(world.view('mail-log').find((question) => question.id === 'source').answer, ['198.51.100.31']);
  world.run('ubuntu-blue', 'cat /var/log/remote/router01/dnsmasq.log');
  // The red team checked its own landing page too: both lookups are in the log.
  assert.deepEqual([...world.view('clicked')[0].answer].sort(), ['ubuntu-red', 'ws01']);
  // The desk is never a suspect, and the scenario machines are not offered.
  const options = world.view('clicked')[0].options.map((option) => option.value);
  assert.ok(!options.includes('mail01') && !options.includes('router01'));
  // A wrong answer is named by id and nothing ticks.
  const wrong = checkAsk(PHISH, PHISH.objectives.find((objective) => objective.id === 'report'), { domain: ['corp'], spf: ['owner'], link: ['lure'] }, world.scenario);
  assert.deepEqual(wrong.wrong, ['domain']);
});

test('fixing first never blocks preserving: the logs keep their lines', () => {
  const world = lab();
  fix(world);
  preserve(world);
  assert.ok(world.has('preserve'));
});

test('a fix that is not live yet does not count, and the replay shows why', () => {
  const world = lab();
  // The blocklist edited but the map not rebuilt, and dnsmasq not restarted.
  world.run('mail01', "sudo sed -i '$a c0rp.example REJECT' /etc/postfix/sender_access");
  world.run('router01', "sed -i '$a address=/c0rp.example/' /etc/dnsmasq.conf");
  assert.equal(world.has('block'), false);
  assert.equal(stateOf('mail01', world.scenario).senderBlock, 'off');
  // The resend still gets through, so the replay step does not tick.
  world.feed(resend(false));
  assert.equal(world.has('replay-send'), false);
  world.run('mail01', 'sudo postmap /etc/postfix/sender_access');
  world.run('router01', 'service dnsmasq restart');
  assert.ok(world.has('block'));
});

test('without sudo the tools refuse, and nothing changes', () => {
  const world = lab();
  const [moved] = world.results('mail01', 'doveadm move -A Quarantine mailbox INBOX from it-desk@c0rp.example');
  assert.equal(moved.outcome, 'denied');
  assert.equal(moved.reason, 'not-root');
  world.run('mail01', 'passwd -l analyst');
  world.run('mail01', 'postmap /etc/postfix/sender_access');
  const now = stateOf('mail01', world.scenario);
  assert.deepEqual([now.lure, now.account, now.senderBlock], ['inbox', 'active', 'off']);
});

test('the ticket closes only while every fix holds, and the closing questions come last', () => {
  const world = lab();
  investigate(world);
  fix(world);
  // An early replay of the login (before the evidence is kept) is remembered...
  world.feed(resend(true));
  world.feed(reuse(true));
  assert.equal(world.has('replay-login-seen'), false);
  assert.ok(world.state.flags.includes(flag('replay-login-early')));
  // ...and its questions open once the evidence is kept.
  preserve(world);
  assert.ok(world.has('replay-login-seen'));
  // Undo a fix before answering: the answers count, but the ticket stays open.
  world.run('mail01', 'sudo passwd -u analyst');
  world.answer('replay-login');
  assert.equal(world.has('done'), false);
  world.run('mail01', 'sudo passwd -l analyst');
  assert.ok(world.has('done'), 'closes once the fix holds again');
});
