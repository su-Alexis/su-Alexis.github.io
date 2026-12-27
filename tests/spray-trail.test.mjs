// Spray and pray (#1047, stage 1, December 26, 2026): dc01's shared state, its Security log
// as every view reads it (features/winevents.js), and the ticket's two acts.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { EVIDENCE_IDS, evidenceFrom, stateOf, withState } = await import('../site/assets/js/features/scenario.js');
const { securityLog, eventTable, hasEventLog } = await import('../site/assets/js/features/winevents.js');
const { MISSIONS, observe, missionView, missionsFor, missionSeats } = await import('../site/assets/js/features/mission-engine.js');
const { bootGuest, runGuest } = await import('../site/assets/js/features/guest-engine.js');
const { VMS } = await import('../site/assets/js/data/commands.js');

const SPRAY = MISSIONS.find((mission) => mission.id === 'spray-1');
const IN_SCOPE = ['analyst', 'mchen', 'ldavis', 'jokafor', 'rsilva', 'pnovak', 'tahmed', 'kberg', 'svc-backup'];
const guess = (user, state = []) => evidenceFrom({ seat: 'parrot01', target: 'dc01', contact: { service: 'kerberos', action: 'preauth', user } }, stateOf('dc01', state));

test('a Kerberos guess at each account leaves its own failure, and the replay its own', () => {
  for (const user of IN_SCOPE) assert.deepEqual(guess(user), [`e-dc01-kerb-fail-${user}-parrot01`], user);
  // Not an account dc01 has: nothing.
  assert.deepEqual(guess('nobody'), []);
  // Once svc-backup's password is reset, the same guesses are new evidence.
  const reset = withState([], 'dc01', 'svcPassword', 'reset');
  assert.deepEqual(guess('mchen', reset), ['e-dc01-kerb-fail-after-mchen-parrot01']);
  for (const id of ['e-dc01-kerb-ok-svc-backup-parrot01', 'e-dc01-logon-net-svc-backup-parrot01']) assert.ok(EVIDENCE_IDS.includes(id), id);
});

test("dc01's Security log: its own events, then the trail, newest first, filtered by Id", () => {
  assert.ok(hasEventLog('dc01'));
  assert.equal(hasEventLog('web01'), false);
  const quiet = securityLog('dc01', []);
  assert.equal(quiet.length, 5);
  assert.equal(quiet[0].time, '10/11/2026 8:02:31 AM', 'newest first, as an en-US server shows it');
  assert.equal(quiet[0].keywords, 'Audit Success');
  const trail = [...IN_SCOPE.filter((user) => user !== 'svc-backup').map((user) => `e-dc01-kerb-fail-${user}-parrot01`),
    'e-dc01-kerb-ok-svc-backup-parrot01', 'e-dc01-logon-net-svc-backup-parrot01'];
  const failures = securityLog('dc01', trail, { ids: [4771] });
  assert.equal(failures.length, 8);
  const event = failures.find((entry) => entry.fields.some((field) => field.name === 'Account Name' && field.value === 'mchen'));
  assert.equal(event.id, 4771);
  assert.equal(event.keywords, 'Audit Failure');
  assert.deepEqual(event.fields.map((field) => field.name), ['Account Name', 'Service Name', 'Client Address', 'Failure Code']);
  assert.equal(event.fields.find((field) => field.name === 'Client Address').value, VMS.find((vm) => vm.id === 'parrot01').ip);
  const hit = securityLog('dc01', trail, { ids: [4768] });
  assert.deepEqual(hit.map((entry) => entry.fields[0].value), ['svc-backup', 'analyst', 'analyst']);
  // Get-WinEvent's table and its own "none" message.
  assert.match(eventTable(failures).join('\n'), /TimeCreated\s+Id LevelDisplayName Message/);
  assert.match(eventTable(failures).join('\n'), /4771 Information\s+Kerberos pre-authentication failed\./);
  assert.match(eventTable(securityLog('dc01', [], { ids: [4740] }))[0], /No events were found/);
});

test('Spray and pray is two acts: red on parrot01, blue on dc01, open after Gone phishing', () => {
  assert.deepEqual(missionSeats(SPRAY), ['parrot01', 'dc01']);
  assert.deepEqual(SPRAY.acts.map((act) => act.id), ['red', 'blue']);
  assert.ok(missionsFor('dc01').includes(SPRAY));
  assert.equal(missionView([], SPRAY).open, false);
  assert.equal(missionView(['m-phish-1-done'], SPRAY).open, true);
  const ids = SPRAY.objectives.map((objective) => objective.id);
  assert.equal(new Set(ids).size, ids.length);
  // The scope step ticks from parrot01's real shell.
  const parrot = bootGuest(VMS.find((vm) => vm.id === 'parrot01'));
  let flags = ['m-phish-1-done'];
  for (const result of runGuest(parrot, 'cat ~/rules-of-engagement-1047.txt').results) flags = [...flags, ...observe(flags, result).flags];
  assert.ok(flags.includes('m-spray-1-scope'));
  assert.match(runGuest(parrot, 'cat ~/corp-accounts.txt').lines.map((line) => line.text).join('\n'), /svc-backup/);
});
