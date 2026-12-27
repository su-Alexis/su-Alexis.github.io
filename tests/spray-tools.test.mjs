// Spray and pray (#1047, stage 3, December 26, 2026): the blue team's Winbows tools on dc01
// (features/ad-tools.js and wevtutil in features/guest-engine.js), through the real shell.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { bootGuest, runGuest } = await import('../site/assets/js/features/guest-engine.js');
const { stateOf, withState, blocked } = await import('../site/assets/js/features/scenario.js');
const { VMS } = await import('../site/assets/js/data/commands.js');

const TRAIL = ['e-dc01-kerb-fail-mchen-parrot01', 'e-dc01-kerb-fail-ldavis-parrot01', 'e-dc01-kerb-ok-svc-backup-parrot01', 'e-dc01-logon-net-svc-backup-parrot01'];
function dc(trail = TRAIL) {
  const world = { scenario: [...trail] };
  const guest = bootGuest(VMS.find((vm) => vm.id === 'dc01'));
  guest.running = () => true;
  guest.scenario = () => world.scenario;
  world.run = (line) => {
    const result = runGuest(guest, line);
    for (const res of result.results || []) {
      for (const change of [res.effect, ...(res.effects || [])].filter(Boolean)) world.scenario = withState(world.scenario, change.vm, change.fixture, change.value);
    }
    return { text: result.lines.map((line) => line.text).join('\n'), result: (result.results || [])[0], echo: result.echo };
  };
  return world;
}

test('Get-WinEvent and Get-EventLog read the Security log, filtered by Id, and say what they read', () => {
  const world = dc();
  const one = world.run('Get-WinEvent -LogName Security -FilterXPath "*[System[EventID=4771]]"');
  assert.equal((one.text.match(/ 4771 /g) || []).length, 2);
  assert.doesNotMatch(one.text, / 4768 /);
  assert.equal(one.result.read, 'eventlog/security/4771');
  assert.equal(world.run('get-winevent -logname security').result.read, 'eventlog/security');
  const old = world.run('Get-EventLog -LogName Security -InstanceId 4768');
  assert.match(old.text, /svc-backup/);
  assert.equal(old.result.read, 'eventlog/security/4768');
  // A bad query or log is refused without repeating it.
  assert.doesNotMatch(world.run('Get-WinEvent -LogName Secret').text, /Secret/);
  assert.equal(world.run('Get-WinEvent -LogName Security -FilterXPath "<script>"').result.outcome, 'failed');
});

test("Get-ADUser shows svc-backup's old, never-expiring password, and the fixes change it", () => {
  const world = dc();
  const before = world.run('Get-ADUser svc-backup -Properties PasswordLastSet,PasswordNeverExpires');
  assert.match(before.text, /PasswordLastSet\s+: 3\/14\/2019/);
  assert.match(before.text, /PasswordNeverExpires : True/);
  assert.equal(before.result.read, 'ad/user/svc-backup');
  assert.match(world.run('Set-ADAccountPassword -Identity svc-backup -Reset').text, /not shown/);
  world.run('Set-ADUser svc-backup -PasswordNeverExpires $false');
  const after = world.run('Get-ADUser svc-backup -Properties *');
  assert.match(after.text, /PasswordLastSet\s+: 10\/11\/2026 \(just now\)/);
  assert.match(after.text, /PasswordNeverExpires : False/);
  assert.deepEqual([stateOf('dc01', world.scenario).svcPassword, stateOf('dc01', world.scenario).svcExpiry], ['reset', 'expires']);
  // Other accounts are not part of the ticket; unknown ones are never repeated.
  assert.equal(world.run('Set-ADAccountPassword -Identity mchen -Reset').result.outcome, 'failed');
  assert.doesNotMatch(world.run('Get-ADUser mallory').text, /mallory/);
  assert.match(world.run('Get-ADUser -Filter *').text, /kberg/);
});

test('the policy lasts only in the GPO: the cmdlet and net accounts write the domain object, gpupdate puts the GPO back', async () => {
  const { gpoEdit, gpoSettings } = await import('../site/assets/js/features/ad-tools.js');
  const world = dc();
  const live = () => [stateOf('dc01', world.scenario).minLen, stateOf('dc01', world.scenario).lockThreshold];
  assert.match(world.run('net accounts').text, /Minimum password length:\s+7[\s\S]*Lockout threshold:\s+Never/);
  // Both direct ways write the domain object...
  world.run('Set-ADDefaultDomainPasswordPolicy -Identity corp.example -MinPasswordLength 14 -LockoutThreshold 10');
  assert.match(world.run('Get-ADDefaultDomainPasswordPolicy').text, /LockoutThreshold\s+: 10[\s\S]*MinPasswordLength\s+: 14/);
  assert.deepEqual(live(), ['v14', 'v10']);
  world.run('net accounts /minpwlen:12 /domain');
  assert.deepEqual(live(), ['v12', 'v10']);
  // ...and the next Group Policy refresh puts the Default Domain Policy's values back.
  assert.match(world.run('gpupdate /force').text, /Computer Policy update has completed successfully/);
  assert.deepEqual(live(), ['v7', 'v0']);
  // The lasting way: edit the GPO (the editor's events), then apply it.
  for (const change of [...gpoEdit('MinimumPasswordLength=14'), ...gpoEdit('LockoutBadCount=10')]) world.scenario = withState(world.scenario, change.vm, change.fixture, change.value);
  assert.deepEqual(gpoSettings(world.scenario).MinimumPasswordLength, 14);
  assert.equal(gpoSettings(world.scenario).LockoutDuration, 30);
  assert.deepEqual(live(), ['v7', 'v0'], 'nothing reaches the domain before gpupdate');
  world.run('gpupdate /force');
  assert.deepEqual(live(), ['v14', 'v10']);
  assert.match(world.run('net accounts /domain').text, /Minimum password length:\s+14[\s\S]*Lockout threshold:\s+10/);
  // Out of range, or anything but the two settings, is refused.
  assert.equal(gpoEdit('MinimumPasswordLength=15'), null);
  assert.equal(gpoEdit('LockoutBadCount=999'), null);
  assert.equal(gpoEdit('PasswordComplexity=0'), null);
  assert.equal(world.run('Set-ADDefaultDomainPasswordPolicy -Identity corp.example -MinPasswordLength 20').result.outcome, 'failed');
  assert.equal(world.run('net user hacker /add').result.outcome, 'failed');
});

test('wevtutil exports the log as it is, so a copy holds every line', () => {
  const world = dc();
  world.run('mkdir evidence');
  const saved = world.run('wevtutil epl Security C:\\Users\\Administrator\\evidence\\security.evtx');
  assert.equal(saved.result.outcome, 'ok');
  const copy = world.run('type evidence\\security.evtx').text;
  assert.match(copy, /4771 Information  Kerberos pre-authentication failed\. Account Name: mchen/);
  assert.match(copy, /4624 Information  An account was successfully logged on\. Logon Type: 3  Account Name: svc-backup/);
});

test('New-NetFirewallRule blocks a lab address at dc01, and never keeps the name typed', () => {
  const world = dc();
  const made = world.run('New-NetFirewallRule -DisplayName "Block spray" -RemoteAddress 198.51.100.10 -Action Block');
  assert.equal(made.result.outcome, 'ok');
  assert.doesNotMatch(made.echo, /Block spray/);
  assert.ok(blocked('dc01', 'parrot01', world.scenario));
  assert.equal(world.run('New-NetFirewallRule -DisplayName x -RemoteAddress 203.0.113.9 -Action Block').result.outcome, 'failed');
});

test('the domain tools live on dc01 only', () => {
  const ws = bootGuest(VMS.find((vm) => vm.id === 'ws01'));
  ws.running = () => true;
  ws.scenario = () => TRAIL;
  for (const line of ['Get-ADUser svc-backup', 'net accounts', 'wevtutil epl Security x.evtx']) assert.match(runGuest(ws, line).lines[0].text, /not recognized/, line);
  assert.match(runGuest(ws, 'Get-WinEvent -LogName Security').lines[0].text, /No events were found/);
  assert.doesNotMatch(runGuest(ws, 'help').lines.map((line) => line.text).join('\n'), /Get-ADUser/);
});
