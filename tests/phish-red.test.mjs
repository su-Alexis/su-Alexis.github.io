// Gone phishing, Act 1 and the whole ticket (#1046, stage 5, December 26, 2026): hookline,
// the red team's campaign tool (features/hookline.js), the employee's scripted click, and
// the trail Act 1 leaves for Act 2, played through the real guest and mission engines the
// way layers/layer2.js feeds them. Then Act 2 on top, with hookline's own replays.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { MISSIONS, observe, askView, checkAsk, missionView } = await import('../site/assets/js/features/mission-engine.js');
const { stateOf, withState } = await import('../site/assets/js/features/scenario.js');
const { bootGuest, runGuest, nodeAt, children } = await import('../site/assets/js/features/guest-engine.js');
const { clickEvent } = await import('../site/assets/js/features/hookline.js');
const { mailboxFor } = await import('../site/assets/js/features/mail.js');
const { VMS } = await import('../site/assets/js/data/commands.js');

const PHISH = MISSIONS.find((mission) => mission.id === 'phish-1');
const flag = (id) => `m-phish-1-${id}`;
const texts = (lines) => lines.map((line) => line.text).join('\n');

function lab() {
  const on = new Set(['ws01', 'ubuntu-red', 'ubuntu-blue', 'mail01', 'router01']);
  const state = { flags: ['m-blue-1-done'], scenario: [], unlocks: [], acts: [] };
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
  const step = (id) => PHISH.objectives.find((objective) => objective.id === id);
  return {
    state, on,
    run(vm, line) {
      const result = runGuest(guest(vm), line);
      for (const event of result.results || []) feed(event);
      return result;
    },
    // What layers/layer2.js does when the click is due.
    click() {
      const event = clickEvent(state.scenario, (id) => on.has(id));
      if (event) feed(event);
      return event;
    },
    feed,
    has: (id) => state.flags.includes(flag(id)),
    view: (id) => askView(PHISH, step(id), state.scenario),
    answer(id, seat) {
      const right = Object.fromEntries(askView(PHISH, step(id), state.scenario).map((question) => [question.id, question.answer]));
      assert.ok(checkAsk(PHISH, step(id), right, state.scenario).ok, `${id} answers`);
      return feed({ seat, type: 'answer', value: id });
    },
  };
}

function playAct1(world) {
  world.run('ubuntu-red', 'cat ~/rules-of-engagement.txt');
  world.run('ubuntu-red', 'nslookup -type=mx corp.example');
  world.run('ubuntu-red', 'hookline domains');
  world.run('ubuntu-red', 'hookline template it-desk');
  world.run('ubuntu-red', 'hookline page up corp-signin');
  world.run('ubuntu-red', 'hookline send it-desk analyst@corp.example');
  assert.ok(world.click(), 'the click was due');
  world.run('ubuntu-red', 'hookline use analyst');
  world.run('ubuntu-red', 'hookline report');
  world.answer('findings', 'ubuntu-red');
}

test('hookline lives on ubuntu-red only, and says what it is', () => {
  const world = lab();
  assert.match(texts(world.run('ubuntu-red', 'hookline help').lines), /authorized tests/);
  assert.match(texts(world.run('ubuntu-blue', 'hookline status').lines), /hookline: command not found/);
  assert.match(texts(world.run('parrot01', 'hookline').lines), /not found/);
  // A word it does not take is never repeated.
  assert.doesNotMatch(texts(world.run('ubuntu-red', 'hookline exfiltrate secretsauce').lines), /secretsauce|exfiltrate/);
});

test('Act 1 end to end: scope, recon, stage, send, the click, one use, findings', () => {
  const world = lab();
  playAct1(world);
  for (const id of ['scope', 'recon', 'stage', 'send', 'click', 'use', 'findings']) assert.ok(world.has(id), id);
  assert.deepEqual(world.state.acts, ['red']);
  assert.equal(missionView(world.state.flags, PHISH).acts[1].open, true, 'Act 2 opens');
  // The trail Act 2 reads (tests/phish-blue.test.mjs uses the same stand-in).
  for (const id of ['e-router01-dns-mx-ubuntu-red', 'e-mail01-lure-delivered-ubuntu-red', 'e-router01-dns-lure-ws01',
    'e-mail01-imap-login-analyst-ubuntu-red', 'e-mail01-rule-added-analyst-ubuntu-red']) assert.ok(world.state.scenario.includes(id), id);
  const mail = stateOf('mail01', world.state.scenario);
  assert.deepEqual([mail.rule, mail.sessions], ['active', 'attacker']);
  // The lure is in ws01's inbox, and the report reached the security desk.
  assert.equal(mailboxFor('ws01', world.state.scenario).folders[0].messages[0].id, 'lure');
  assert.equal(mailboxFor('ubuntu-blue', world.state.scenario).folders[0].messages[0].id, 'report-1046');
  // The findings: the password is not one of the things the logs hold.
  assert.deepEqual(world.view('findings')[1].answer, ['delivery', 'lookup', 'signin', 'filter']);
});

test("hookline keeps to the rules of engagement and to the lab's state", () => {
  const world = lab();
  // No landing page yet: nothing is sent.
  assert.match(texts(world.run('ubuntu-red', 'hookline send it-desk analyst@corp.example').lines), /landing page is down/);
  world.run('ubuntu-red', 'hookline page up corp-signin');
  // mail01 off: the send times out and leaves no trail.
  world.on.delete('mail01');
  world.run('ubuntu-red', 'hookline send it-desk analyst@corp.example');
  assert.equal(world.state.scenario.some((id) => id.startsWith('e-mail01-')), false);
  world.on.add('mail01');
  world.run('ubuntu-red', 'hookline send it-desk analyst@corp.example');
  // One message only.
  assert.match(texts(world.run('ubuntu-red', 'hookline send it-desk analyst@corp.example').lines), /one message/);
  assert.equal(world.state.scenario.filter((id) => id.startsWith('e-mail01-lure')).length, 1);
  // Nothing to use until the employee has signed in on the page.
  assert.match(texts(world.run('ubuntu-red', 'hookline use analyst').lines), /no captured sign-in/);
  assert.equal(world.has('use'), false);
});

test("the click waits for ws01, and a live sinkhole protects the employee", () => {
  const world = lab();
  world.on.delete('ws01');
  world.run('ubuntu-red', 'hookline page up corp-signin');
  world.run('ubuntu-red', 'hookline send it-desk analyst@corp.example');
  assert.equal(world.click(), null, 'ws01 is off');
  assert.match(texts(world.run('ubuntu-red', 'hookline status').lines), /ws01 is powered off/);
  assert.equal(world.has('click'), false);
  world.on.add('ws01');
  assert.ok(world.click());
  assert.equal(world.click(), null, 'once only');
  assert.ok(world.has('click'));
  // Another lab: router01 already sinkholes c0rp.example when the employee clicks.
  const guarded = lab();
  guarded.state.scenario = withState(guarded.state.scenario, 'router01', 'dns', 'sinkhole');
  guarded.run('ubuntu-red', 'hookline page up corp-signin');
  guarded.run('ubuntu-red', 'hookline send it-desk analyst@corp.example');
  const event = guarded.click();
  assert.deepEqual(event.evidence, ['e-router01-dns-lure-sinkholed-ws01']);
  assert.equal(stateOf('ubuntu-red', guarded.state.scenario).captured, 'none');
});

test('no password is ever shown: hookline only ever says it is not shown', () => {
  const world = lab();
  playAct1(world);
  for (const line of ['hookline status', 'hookline sessions', 'hookline report', 'hookline use analyst']) {
    const shown = texts(world.run('ubuntu-red', line).lines);
    // The sessions table's PASSWORD heading aside, every mention says it is not shown.
    for (const mention of shown.split('\n').filter((text) => /password/i.test(text) && !text.startsWith('USER '))) assert.match(mention, /not shown|never shown/i, mention);
  }
});

test('the whole ticket: Act 1, then Act 2 with hookline\'s own replays, and dc01 unlocks', () => {
  const world = lab();
  playAct1(world);
  // Act 2, investigation.
  world.feed({ seat: 'ubuntu-blue', type: 'opened', value: 'mail/lure/source' });
  world.answer('report', 'ubuntu-blue');
  world.run('ubuntu-blue', 'grep imap-login /var/log/remote/mail01/mail.log');
  world.answer('mail-log', 'ubuntu-blue');
  world.run('ubuntu-blue', 'grep c0rp /var/log/remote/router01/dnsmasq.log');
  world.answer('clicked', 'ubuntu-blue');
  world.run('mail01', 'sudo doveadm sieve get -u analyst sync');
  world.answer('filter', 'ubuntu-blue');
  world.run('ws01', 'Get-Process');
  world.answer('desk', 'ubuntu-blue');
  world.run('ubuntu-blue', 'mkdir ~/evidence');
  world.run('ubuntu-blue', 'cp /var/log/remote/mail01/mail.log ~/evidence/');
  world.run('ubuntu-blue', 'cp /var/log/remote/router01/dnsmasq.log ~/evidence/');
  // Before the fixes, a resend is only refused as a second message: no replay credit.
  world.run('ubuntu-red', 'hookline send it-desk analyst@corp.example');
  assert.equal(world.has('replay-send'), false);
  // The fixes.
  world.run('mail01', 'sudo doveadm move -A Quarantine mailbox INBOX from it-desk@c0rp.example');
  world.run('mail01', "sudo sed -i '$a c0rp.example REJECT' /etc/postfix/sender_access");
  world.run('mail01', 'sudo postmap /etc/postfix/sender_access');
  world.run('router01', "sed -i '$a address=/c0rp.example/' /etc/dnsmasq.conf");
  world.run('router01', 'service dnsmasq restart');
  world.run('mail01', 'sudo doveadm sieve deactivate -u analyst');
  world.run('mail01', 'sudo doveadm sieve delete -u analyst sync');
  world.run('mail01', 'sudo passwd -l analyst');
  world.run('mail01', 'sudo doveadm kick analyst');
  for (const id of ['purge', 'block', 'contain']) assert.ok(world.has(id), id);
  // The replays, with the real tool.
  const resend = world.run('ubuntu-red', 'hookline send it-desk analyst@corp.example');
  assert.match(texts(resend.lines), /554 5\.7\.1/);
  assert.equal(resend.results[0].outcome, 'denied');
  assert.ok(world.has('replay-send'));
  const reuse = world.run('ubuntu-red', 'hookline use analyst');
  assert.match(texts(reuse.lines), /AUTHENTICATIONFAILED/);
  assert.ok(world.has('replay-login-seen'));
  // The sinkhole answers too.
  assert.match(texts(world.run('ubuntu-blue', 'nslookup login.c0rp.example').lines), /NXDOMAIN/);
  world.answer('replay-login', 'ubuntu-blue');
  assert.ok(world.has('done'));
  assert.deepEqual(world.state.unlocks, ['dc01']);
  assert.deepEqual(world.state.acts, ['red', 'blue']);
  // The lure has left ws01's inbox; the desk keeps its forwarded copy.
  assert.deepEqual(mailboxFor('ws01', world.state.scenario).folders[0].messages.map((message) => message.id), ['welcome', 'all-hands']);
});
