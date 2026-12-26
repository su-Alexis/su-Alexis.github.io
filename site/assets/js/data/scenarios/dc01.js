// Scenario: dc01's shared state (Spray and pray, #1047, December 26, 2026). What reached
// Corp's domain controller from the other lab machines: the red act's password spray
// (one Kerberos guess per account), the one account it found, and that account's single
// read-only directory query; then, after the blue act's fixes, the same spray failing.
// The blue act reads it back in dc01's Security log (features/winevents.js: Get-WinEvent
// and Event Viewer).
//
// Read only by features/scenario.js, which turns each kind into fixed evidence IDs
// (e-dc01-<kind>-<account>-<seat>), and by features/winevents.js, which shows the log's
// authored earlier events (log.base) and then the evidence, in the order it happened.
// Lines are Get-WinEvent's table rows: date and time, event Id, level, message. {time},
// {ip} and {user} are filled in. Authored and fictional throughout (doctrine section 3):
// the event Ids and fields are the ones Windows writes for these events, but every
// account, address and machine is the lab's own.
//
// Fixtures named in `state` are Spray and pray's (data/missions/spray-1.js content.fixtures).

const SECURITY = 'eventlog/security';
// The date part of each row (US order, as an en-US domain controller shows it).
const DAY = '10/11/2026';

export const DC01 = Object.freeze({
  vm: 'dc01',
  // Corp's domain accounts: eight staff, the backup service account, and the built-in
  // Administrator. The client's in-scope list for the test is all but Administrator.
  accounts: Object.freeze(['analyst', 'mchen', 'ldavis', 'jokafor', 'rsilva', 'pnovak', 'tahmed', 'kberg', 'svc-backup', 'Administrator']),
  // Winbows Defender Firewall on dc01 (the blue act's optional block, New-NetFirewallRule):
  // one block rule per lab machine, honoured by the lab network like web01's ufw.
  firewall: true,
  // The Security log's own earlier events, oldest first: analyst signing in from ws01
  // yesterday evening and this morning (Corp's normal traffic, for contrast).
  log: Object.freeze({
    file: SECURITY,
    base: Object.freeze([
      '10/10/2026 17:02:44  4768 Information  A Kerberos authentication ticket (TGT) was requested. Account Name: analyst  Client Address: 198.51.100.20  Result Code: 0x0',
      '10/10/2026 17:02:44  4624 Information  An account was successfully logged on. Logon Type: 3  Account Name: analyst  Source Network Address: 198.51.100.20',
      '10/10/2026 17:31:09  4634 Information  An account was logged off. Account Name: analyst  Logon Type: 3',
      '10/11/2026 08:02:31  4768 Information  A Kerberos authentication ticket (TGT) was requested. Account Name: analyst  Client Address: 198.51.100.20  Result Code: 0x0',
      '10/11/2026 08:02:31  4624 Information  An account was successfully logged on. Logon Type: 3  Account Name: analyst  Source Network Address: 198.51.100.20',
    ]),
  }),
  kinds: Object.freeze([
    // The spray: one wrong guess at an account (Kerberos pre-authentication, failure code
    // 0x18, a bad password), while svc-backup's password is still the weak one.
    Object.freeze({
      id: 'kerb-fail', service: 'kerberos', action: 'preauth', accounts: 'existing', state: Object.freeze({ svcPassword: 'weak' }),
      file: SECURITY,
      line: `${DAY} {time}  4771 Information  Kerberos pre-authentication failed. Account Name: {user}  Service Name: krbtgt/CORP.EXAMPLE  Client Address: {ip}  Failure Code: 0x18`,
    }),
    // The hit: a ticket granted for the account whose password the guess matched.
    Object.freeze({
      id: 'kerb-ok', service: 'kerberos', action: 'tgt', accounts: 'existing', state: Object.freeze({ svcPassword: 'weak' }),
      file: SECURITY,
      line: `${DAY} {time}  4768 Information  A Kerberos authentication ticket (TGT) was requested. Account Name: {user}  Client Address: {ip}  Result Code: 0x0`,
    }),
    // The one use: a network logon (an LDAP bind) for the read-only directory query.
    Object.freeze({
      id: 'logon-net', service: 'ldap', action: 'bind', accounts: 'existing', state: Object.freeze({ svcPassword: 'weak' }),
      file: SECURITY,
      line: `${DAY} {time}  4624 Information  An account was successfully logged on. Logon Type: 3  Account Name: {user}  Source Network Address: {ip}`,
    }),
    // The finale's replay: the same spray once svc-backup's password is reset. Every guess
    // fails, svc-backup's included; separate evidence, so the replay shows as new lines.
    Object.freeze({
      id: 'kerb-fail-after', service: 'kerberos', action: 'preauth', accounts: 'existing', state: Object.freeze({ svcPassword: 'reset' }),
      file: SECURITY,
      line: `${DAY} {time}  4771 Information  Kerberos pre-authentication failed. Account Name: {user}  Service Name: krbtgt/CORP.EXAMPLE  Client Address: {ip}  Failure Code: 0x18`,
    }),
  ]),
});
