// Layer 2: the blue team's Winbows tools on the domain controller (Spray and pray, #1047,
// December 26, 2026). Simulated versions of the real PowerShell cmdlets an administrator
// reaches for on dc01: Get-WinEvent and Get-EventLog for the Security log, the Active
// Directory cmdlets for the account, net accounts for the password policy, and
// New-NetFirewallRule for the optional block. features/guest-engine.js offers them in dc01's PowerShell (wevtutil,
// which writes a file, lives there too).
//
// Doctrine section 7: every parameter is compared with fixed names and values, never
// evaluated. Values a visitor types freely (a rule's display name) are never repeated or
// kept: the echo shows a fixed placeholder. Nothing touches a real directory: the cmdlets
// read and change dc01's fixtures (data/missions/spray-1.js content.fixtures) through the
// effects layers/layer2.js applies, and read the Security log through features/winevents.js.
//
// A handler returns { lines, echo, failed?, reason?, target, read?, effects? }; read names
// what was looked at (eventlog/security[/<id>], ad/user/<name>) for the missions.

import { stateOf, firewallRules } from './scenario.js';
import { securityLog, eventTable } from './winevents.js';
import { DC01 } from '../data/scenarios/dc01.js';

const out = (text) => ({ kind: 'out', text });
const err = (text) => ({ kind: 'err', text });
const flagsOf = (g) => (typeof g.scenario === 'function' ? g.scenario() : []);
const effect = (fixture, value) => ({ vm: 'dc01', fixture, value });
const lower = (text) => String(text).toLowerCase();
const ACCOUNTS = DC01.accounts;
const accountNamed = (raw) => ACCOUNTS.find((name) => lower(name) === lower(raw)) || null;

// PowerShell parameters: -Name value pairs and switches, names compared case-insensitively
// with the cmdlet's own list. A positional first value is allowed where the cmdlet takes
// one (-Identity). Returns { params, positional } or null for anything unknown.
function readParams(args, { values = [], switches = [], positional = false }) {
  const params = new Map();
  const loose = [];
  for (let i = 0; i < args.length; i += 1) {
    const word = args[i];
    if (word.startsWith('-')) {
      const name = lower(word.slice(1));
      if (switches.includes(name)) params.set(name, true);
      else if (values.includes(name) && i + 1 < args.length) params.set(name, args[++i]);
      else return null;
    } else loose.push(word);
  }
  if (loose.length > (positional ? 1 : 0)) return null;
  return { params, positional: loose[0] || null };
}
const notFound = (cmdlet) => ({ lines: [err(`${cmdlet} : A parameter cannot be found that matches the parameter name given.`)], echo: null, failed: true, reason: 'invalid' });

// ---------- The Security log ----------
const MAX_ROWS = 40;
const XPATH = /^\*\[System\[EventID=(\d{1,5})\]\]$/i;

// Get-WinEvent -LogName Security [-MaxEvents N] [-FilterXPath "*[System[EventID=N]]"]
export function getWinEvent(g, args) {
  const base = { target: g.vm.id };
  const read = readParams(args, { values: ['logname', 'maxevents', 'filterxpath'] });
  if (!read || lower(read.params.get('logname') || '') !== 'security') return { ...base, ...notFound('Get-WinEvent') };
  const max = read.params.has('maxevents') ? Number(read.params.get('maxevents')) : MAX_ROWS;
  if (!Number.isInteger(max) || max < 1 || max > 500) return { ...base, lines: [err('Get-WinEvent : Cannot validate argument on parameter \'MaxEvents\'.')], echo: null, failed: true, reason: 'invalid' };
  const xpath = read.params.has('filterxpath') ? XPATH.exec(read.params.get('filterxpath')) : null;
  if (read.params.has('filterxpath') && !xpath) return { ...base, lines: [err('Get-WinEvent : The specified query is invalid.')], echo: null, failed: true, reason: 'invalid' };
  const id = xpath ? Number(xpath[1]) : null;
  const events = securityLog(g.vm.id, flagsOf(g), { ids: id ? [id] : [] }).slice(0, Math.min(max, MAX_ROWS));
  const echo = ['Get-WinEvent -LogName Security', read.params.has('maxevents') ? `-MaxEvents ${max}` : '', id ? `-FilterXPath "*[System[EventID=${id}]]"` : ''].filter(Boolean).join(' ');
  return { ...base, echo, lines: eventTable(events).map(out), read: id ? `eventlog/security/${id}` : 'eventlog/security' };
}

// Get-EventLog -LogName Security [-InstanceId N] [-Newest N] (the older cmdlet, still in
// Winbows PowerShell 5.1, with its own table).
export function getEventLog(g, args) {
  const base = { target: g.vm.id };
  const read = readParams(args, { values: ['logname', 'instanceid', 'newest'] });
  if (!read || lower(read.params.get('logname') || '') !== 'security') return { ...base, ...notFound('Get-EventLog') };
  const id = read.params.has('instanceid') ? Number(read.params.get('instanceid')) : null;
  const newest = read.params.has('newest') ? Number(read.params.get('newest')) : MAX_ROWS;
  if ((id !== null && (!Number.isInteger(id) || id < 1 || id > 99999)) || !Number.isInteger(newest) || newest < 1 || newest > 500) {
    return { ...base, lines: [err('Get-EventLog : Cannot validate argument.')], echo: null, failed: true, reason: 'invalid' };
  }
  const events = securityLog(g.vm.id, flagsOf(g), { ids: id ? [id] : [] }).slice(0, Math.min(newest, MAX_ROWS));
  const echo = ['Get-EventLog -LogName Security', id ? `-InstanceId ${id}` : '', read.params.has('newest') ? `-Newest ${newest}` : ''].filter(Boolean).join(' ');
  if (!events.length) return { ...base, echo, lines: [err('Get-EventLog : No matches found')], read: id ? `eventlog/security/${id}` : 'eventlog/security' };
  const total = securityLog(g.vm.id, flagsOf(g)).length;
  return { ...base, echo, read: id ? `eventlog/security/${id}` : 'eventlog/security', lines: [
    ' ', '   Index Time          EntryType   Source                 InstanceID Message',
    '   ----- ----          ---------   ------                 ---------- -------',
    // Time as Get-EventLog shows it ("Oct 11 09:41"), and EntryType by audit result.
    ...events.map((event, n) => `${String(total - n).padStart(8)} ${shortTime(event.row)}  ${event.keywords === 'Audit Failure' ? 'FailureA...' : 'SuccessA...'} Macrosoft-Winbows...  ${String(event.id).padStart(10)} ${event.message}${event.fields.length ? ` ${event.fields.map((field) => `${field.name}: ${field.value}`).join('  ')}` : ''}`),
    ' ',
  ].map(out) };
}

// "10/11/2026 09:41:02 ..." (a logged row) -> "Oct 11 09:41".
const MONTHS = Object.freeze(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
const shortTime = (row) => `${MONTHS[Number(row.slice(0, 2)) - 1]} ${row.slice(3, 5)} ${row.slice(11, 16)}`;

// ---------- Active Directory ----------
// What dc01 knows about each account (authored), with svc-backup's live state.
const USERS = Object.freeze({
  analyst: { name: 'Analyst', set: '9/30/2026 9:12:44 AM', logon: '10/11/2026 8:02:31 AM' },
  mchen: { name: 'Mei Chen', set: '8/18/2026 4:40:02 PM', logon: '10/10/2026 5:12:09 PM' },
  ldavis: { name: 'Leah Davis', set: '9/02/2026 10:05:51 AM', logon: '10/10/2026 4:58:30 PM' },
  jokafor: { name: 'James Okafor', set: '7/21/2026 1:22:17 PM', logon: '10/10/2026 3:41:12 PM' },
  rsilva: { name: 'Rita Silva', set: '9/14/2026 8:47:03 AM', logon: '10/10/2026 5:30:44 PM' },
  pnovak: { name: 'Petr Novak', set: '6/30/2026 11:18:26 AM', logon: '10/9/2026 2:15:57 PM' },
  tahmed: { name: 'Tariq Ahmed', set: '9/22/2026 9:31:40 AM', logon: '10/10/2026 9:03:22 AM' },
  kberg: { name: 'Karin Berg', set: '8/05/2026 3:09:11 PM', logon: '10/10/2026 11:44:08 AM' },
  'svc-backup': { name: 'svc-backup', set: '3/14/2019 2:06:33 PM', logon: '10/11/2026 9:43:30 AM', service: true },
  Administrator: { name: 'Administrator', set: '10/01/2026 7:55:10 AM', logon: '10/10/2026 6:02:51 PM' },
});
const PROPERTIES = Object.freeze(['passwordlastset', 'passwordneverexpires', 'lastlogondate', 'description', '*']);

// Get-ADUser <name> [-Properties a,b,...] | Get-ADUser -Filter *
export function getADUser(g, args) {
  const base = { target: g.vm.id };
  if (args.length === 2 && lower(args[0]) === '-filter' && args[1] === '*') {
    return { ...base, echo: 'Get-ADUser -Filter *', lines: ['', 'SamAccountName  Name           Enabled', '--------------  ----           -------', ...ACCOUNTS.map((name) => `${name.padEnd(15)} ${USERS[name].name.padEnd(14)} True`), ''].map(out) };
  }
  const read = readParams(args, { values: ['identity', 'properties'], positional: true });
  const raw = read && (read.params.get('identity') || read.positional);
  const user = raw ? accountNamed(raw) : null;
  if (!read || !raw) return { ...base, ...notFound('Get-ADUser') };
  if (!user) return { ...base, lines: [err('Get-ADUser : Cannot find an object with that identity under: \'DC=corp,DC=example\'.')], echo: null, failed: true, reason: 'not-found' };
  const asked = read.params.has('properties') ? lower(read.params.get('properties')).split(',').map((name) => name.trim()).filter(Boolean) : [];
  if (asked.some((name) => !PROPERTIES.includes(name))) return { ...base, lines: [err('Get-ADUser : One or more properties are invalid.')], echo: null, failed: true, reason: 'invalid' };
  const state = stateOf('dc01', flagsOf(g));
  const info = USERS[user];
  const isSvc = user === 'svc-backup';
  const all = asked.includes('*');
  const want = (name) => all || asked.includes(name);
  // The default properties, in the order the AD module lists them (realism review,
  // December 27, 2026), with the asked-for ones in their places.
  const [given, ...rest] = info.name.split(' ');
  const surname = rest.join(' ');
  const lines = [
    '',
    ...(want('description') && isSvc ? ['Description          : Nightly backup job (set up 2019)'] : []),
    `DistinguishedName    : CN=${info.name},${isSvc ? 'OU=Service Accounts' : 'CN=Users'},DC=corp,DC=example`,
    'Enabled              : True',
    ...(isSvc || user === 'Administrator' ? [] : [`GivenName            : ${given}`]),
    ...(want('lastlogondate') ? [`LastLogonDate        : ${info.logon}`] : []),
    `Name                 : ${info.name}`,
    'ObjectClass          : user',
    `ObjectGUID           : ${guidFor(user)}`,
    ...(want('passwordlastset') ? [`PasswordLastSet      : ${isSvc && state.svcPassword === 'reset' ? '10/11/2026 (just now)' : info.set}`] : []),
    ...(want('passwordneverexpires') ? [`PasswordNeverExpires : ${isSvc ? (state.svcExpiry === 'never' ? 'True' : 'False') : 'False'}`] : []),
    `SamAccountName       : ${user}`,
    `SID                  : S-1-5-21-3841209571-2219780451-1185437608-${ridFor(user)}`,
    ...(surname ? [`Surname              : ${surname}`] : []),
    `UserPrincipalName    : ${user}@corp.example`,
    '',
  ];
  const props = read.params.has('properties') ? ` -Properties ${all ? '*' : asked.map((name) => PROPERTY_NAMES[name]).join(',')}` : '';
  return { ...base, echo: `Get-ADUser ${user}${props}`, lines: lines.map(out), read: `ad/user/${user}` };
}
// Fixed, made-up identifiers per account (lab values, never real ones).
const ridFor = (user) => (user === 'Administrator' ? 500 : 1100 + ACCOUNTS.indexOf(user));
const guidFor = (user) => `4f1c${String(ACCOUNTS.indexOf(user)).padStart(4, '0')}-7a2e-4b1d-9c3f-0a5e6d7b8c9d`;
const PROPERTY_NAMES = Object.freeze({ passwordlastset: 'PasswordLastSet', passwordneverexpires: 'PasswordNeverExpires', lastlogondate: 'LastLogonDate', description: 'Description' });

// Set-ADAccountPassword [-Identity] <name> -Reset: the lab sets a long random password and
// never asks for, shows or keeps one (doctrine section 8). Only svc-backup is part of the
// ticket; another account is refused rather than changed.
export function setADAccountPassword(g, args) {
  const base = { target: g.vm.id };
  const read = readParams(args, { values: ['identity'], switches: ['reset'], positional: true });
  const raw = read && (read.params.get('identity') || read.positional);
  if (!read || !raw || !read.params.has('reset')) return { ...base, lines: [err('Set-ADAccountPassword : (simulated) use -Identity <account> -Reset; the lab sets a random password and never asks for one.')], echo: null, failed: true, reason: 'invalid' };
  const user = accountNamed(raw);
  if (!user) return { ...base, lines: [err('Set-ADAccountPassword : Cannot find an object with that identity.')], echo: null, failed: true, reason: 'not-found' };
  const echo = `Set-ADAccountPassword -Identity ${user} -Reset`;
  if (user !== 'svc-backup') return { ...base, echo, lines: [err('Set-ADAccountPassword : (simulated) only svc-backup\'s password is part of this ticket.')], failed: true, reason: 'invalid' };
  return { ...base, echo, lines: [out('(simulated) A new random 32-character password is set for svc-backup and stored in Corp\'s password vault. It is not shown.')], effects: [effect('svcPassword', 'reset')] };
}

// Set-ADUser [-Identity] <name> -PasswordNeverExpires $true|$false
export function setADUser(g, args) {
  const base = { target: g.vm.id };
  const read = readParams(args, { values: ['identity', 'passwordneverexpires'], positional: true });
  const raw = read && (read.params.get('identity') || read.positional);
  const flag = read ? lower(read.params.get('passwordneverexpires') || '') : '';
  if (!read || !raw || !['$true', '$false'].includes(flag)) return { ...base, ...notFound('Set-ADUser') };
  const user = accountNamed(raw);
  if (!user) return { ...base, lines: [err('Set-ADUser : Cannot find an object with that identity.')], echo: null, failed: true, reason: 'not-found' };
  const echo = `Set-ADUser -Identity ${user} -PasswordNeverExpires ${flag}`;
  if (user !== 'svc-backup') return { ...base, echo, lines: [] };
  return { ...base, echo, lines: [], effects: [effect('svcExpiry', flag === '$false' ? 'expires' : 'never')] };
}

// The domain's password policy (realism review, December 27, 2026, corrected the same day).
// On a domain the account policy lives in the Default Domain Policy GPO; the PDC emulator
// writes it onto the domain object (minPwdLength, lockoutThreshold). Set-
// ADDefaultDomainPasswordPolicy and net accounts /domain both write that object directly,
// so a GPO that defines the settings (the Default Domain Policy does) puts its values back
// at the next refresh: the lasting fix is to edit the GPO (ui/guest-gpme.js, the Group
// Policy Management Editor) and apply it with gpupdate /force. The lab keeps both, with
// exact values: the domain object's minLen and lockThreshold fixtures, and the GPO's
// gpoMinLen and gpoLockThreshold (data/missions/spray-1.js content.fixtures).
export const MIN_LENGTH_MAX = 14; // the editor's limit without RelaxMinimumPasswordLengthLimits
export const LOCKOUT_MAX = 50; // the lab's limit (the real editor takes up to 999)
// Fixture states are 'v<number>' (an integer-like key would lose its first-state order).
const num = (state) => Number(String(state).slice(1));
const livePolicy = (g) => {
  const state = stateOf('dc01', flagsOf(g));
  return { length: num(state.minLen), threshold: num(state.lockThreshold) };
};
// The Default Domain Policy's account settings as the editor shows them (a pure read of the
// scenario list, for ui/guest-gpme.js): numbers, or null for "Not Defined".
export function gpoSettings(flags) {
  const state = stateOf('dc01', Array.isArray(flags) ? flags : []);
  const threshold = num(state.gpoLockThreshold);
  return Object.freeze({
    PasswordHistorySize: 24,
    MaximumPasswordAge: 42,
    MinimumPasswordAge: 1,
    MinimumPasswordLength: num(state.gpoMinLen),
    PasswordComplexity: true,
    ClearTextPassword: false,
    LockoutDuration: threshold > 0 ? 30 : null,
    LockoutBadCount: threshold,
    ResetLockoutCount: threshold > 0 ? 30 : null,
  });
}
// An edit made in the editor: "MinimumPasswordLength=N" (0..14) or "LockoutBadCount=N"
// (0..50). Returns the effects that change the GPO (nothing reaches the domain object until
// gpupdate), or null for anything else. layers/layer2.js passes the editor's 'gpo' events here.
export function gpoEdit(text) {
  const match = typeof text === 'string' ? /^(MinimumPasswordLength|LockoutBadCount)=(\d{1,3})$/.exec(text) : null;
  if (!match) return null;
  const value = Number(match[2]);
  if (match[1] === 'MinimumPasswordLength') return value <= MIN_LENGTH_MAX ? [effect('gpoMinLen', `v${value}`)] : null;
  return value <= LOCKOUT_MAX ? [effect('gpoLockThreshold', `v${value}`)] : null;
}

// net accounts [/domain] shows the policy; /minpwlen:N and /lockoutthreshold:N write the
// domain object, which the next Group Policy refresh puts back to the GPO's values.
export function netAccounts(g, args) {
  const base = { target: g.vm.id };
  const words = args.map(lower);
  if (words[0] !== 'accounts') return { ...base, lines: [err('The syntax of this command is: NET ACCOUNTS [/MINPWLEN:length] [/LOCKOUTTHRESHOLD:n] [/DOMAIN]  (simulated: only accounts)')], echo: null, failed: true, reason: 'invalid' };
  let length = null;
  let threshold = null;
  for (const word of words.slice(1)) {
    const len = /^\/minpwlen:(\d{1,3})$/.exec(word);
    const lock = /^\/lockoutthreshold:(\d{1,3})$/.exec(word);
    if (len) length = Number(len[1]);
    else if (lock) threshold = Number(lock[1]);
    else if (word !== '/domain') return { ...base, lines: [err('The syntax of this command is: NET ACCOUNTS [/MINPWLEN:length] [/LOCKOUTTHRESHOLD:n] [/DOMAIN]')], echo: null, failed: true, reason: 'invalid' };
  }
  const domain = words.includes('/domain') ? ' /domain' : '';
  if (length === null && threshold === null) {
    const live = livePolicy(g);
    return { ...base, echo: `net accounts${domain}`, read: 'ad/policy', lines: [
      'Force user logoff how long after time expires?:       Never',
      'Minimum password age (days):                          1',
      'Maximum password age (days):                          42',
      `Minimum password length:                              ${live.length}`,
      'Length of password history maintained:                24',
      `Lockout threshold:                                    ${live.threshold || 'Never'}`,
      `Lockout duration (minutes):                           30`,
      'Lockout observation window (minutes):                 30',
      'Computer role:                                        PRIMARY',
      'The command completed successfully.',
    ].map(out) };
  }
  if ((length !== null && length > MIN_LENGTH_MAX) || (threshold !== null && threshold > LOCKOUT_MAX)) {
    return { ...base, lines: [err(`System error 87 has occurred. The parameter is incorrect. (simulated: length 0-${MIN_LENGTH_MAX}, threshold 0-${LOCKOUT_MAX})`)], echo: null, failed: true, reason: 'invalid' };
  }
  const echo = ['net accounts', length !== null ? `/minpwlen:${length}` : '', threshold !== null ? `/lockoutthreshold:${threshold}` : ''].filter(Boolean).join(' ') + domain;
  return { ...base, echo, lines: [out('The command completed successfully.')], effects: liveEffects(length, threshold) };
}
const liveEffects = (length, threshold) => [
  ...(length !== null ? [effect('minLen', `v${length}`)] : []),
  ...(threshold !== null ? [effect('lockThreshold', `v${threshold}`)] : []),
];

// Get-ADDefaultDomainPasswordPolicy [-Identity corp.example]: the domain object's policy,
// as the AD module lists it.
export function getADDefaultDomainPasswordPolicy(g, args) {
  const base = { target: g.vm.id };
  if (args.length && !(args.length === 2 && lower(args[0]) === '-identity' && lower(args[1]) === 'corp.example')) return { ...base, ...notFound('Get-ADDefaultDomainPasswordPolicy') };
  const live = livePolicy(g);
  return { ...base, echo: 'Get-ADDefaultDomainPasswordPolicy', read: 'ad/policy', lines: [
    '',
    'ComplexityEnabled           : True',
    'DistinguishedName           : DC=corp,DC=example',
    'LockoutDuration             : 00:30:00',
    'LockoutObservationWindow    : 00:30:00',
    `LockoutThreshold            : ${live.threshold}`,
    'MaxPasswordAge              : 42.00:00:00',
    'MinPasswordAge              : 1.00:00:00',
    `MinPasswordLength           : ${live.length}`,
    'objectClass                 : {domainDNS}',
    'PasswordHistoryCount        : 24',
    'ReversibleEncryptionEnabled : False',
    '',
  ].map(out) };
}

// Set-ADDefaultDomainPasswordPolicy -Identity corp.example [-MinPasswordLength N]
// [-LockoutThreshold N]: writes the domain object (silent on success, as the cmdlet is).
// Like net accounts, the next Group Policy refresh puts the GPO's values back.
export function setADDefaultDomainPasswordPolicy(g, args) {
  const base = { target: g.vm.id };
  const read = readParams(args, { values: ['identity', 'minpasswordlength', 'lockoutthreshold'] });
  if (!read || lower(read.params.get('identity') || '') !== 'corp.example' || (!read.params.has('minpasswordlength') && !read.params.has('lockoutthreshold'))) {
    return { ...base, ...notFound('Set-ADDefaultDomainPasswordPolicy') };
  }
  const length = read.params.has('minpasswordlength') ? Number(read.params.get('minpasswordlength')) : null;
  const threshold = read.params.has('lockoutthreshold') ? Number(read.params.get('lockoutthreshold')) : null;
  if ((length !== null && (!Number.isInteger(length) || length < 0 || length > MIN_LENGTH_MAX)) || (threshold !== null && (!Number.isInteger(threshold) || threshold < 0 || threshold > LOCKOUT_MAX))) {
    return { ...base, lines: [err('Set-ADDefaultDomainPasswordPolicy : The value provided is out of range.')], echo: null, failed: true, reason: 'invalid' };
  }
  const echo = ['Set-ADDefaultDomainPasswordPolicy -Identity corp.example', length !== null ? `-MinPasswordLength ${length}` : '', threshold !== null ? `-LockoutThreshold ${threshold}` : ''].filter(Boolean).join(' ');
  return { ...base, echo, lines: [], effects: liveEffects(length, threshold) };
}

// gpupdate /force: applies Group Policy now. On the domain controller (the PDC emulator
// here) the Default Domain Policy's account settings land on the domain object, replacing
// whatever net accounts or Set-ADDefaultDomainPasswordPolicy wrote there.
export function gpupdate(g, args) {
  const base = { target: g.vm.id };
  if (args.length > 1 || (args.length === 1 && lower(args[0]) !== '/force')) return { ...base, lines: [err('Usage (simulated): gpupdate [/force]')], echo: null, failed: true, reason: 'invalid' };
  const gpo = gpoSettings(flagsOf(g));
  return { ...base, echo: args.length ? 'gpupdate /force' : 'gpupdate', lines: [
    'Updating policy...', ' ', 'Computer Policy update has completed successfully.', 'User Policy update has completed successfully.', ' ',
  ].map(out), effects: liveEffects(gpo.MinimumPasswordLength, gpo.LockoutBadCount) };
}

// ---------- Winbows Defender Firewall ----------
// New-NetFirewallRule -DisplayName <text> [-Direction Inbound] -RemoteAddress <lab address>
// -Action Block: dc01 drops that machine's traffic (its deny-<vm> fixture), as web01's ufw
// does. -Direction defaults to Inbound, as in PowerShell (and a two-word name then still
// fits the shell's eight words). The display name is free text: compared with nothing,
// never shown or kept.
export function newNetFirewallRule(g, args) {
  const base = { target: g.vm.id };
  const read = readParams(args, { values: ['displayname', 'direction', 'remoteaddress', 'action'] });
  if (!read || !read.params.has('displayname') || lower(read.params.get('direction') || 'inbound') !== 'inbound' || lower(read.params.get('action') || '') !== 'block') {
    return { ...base, lines: [err('New-NetFirewallRule : (simulated) use -DisplayName <name> -RemoteAddress <lab address> -Action Block')], echo: null, failed: true, reason: 'invalid' };
  }
  const address = read.params.get('remoteaddress') || '';
  const rule = firewallRules('dc01').find((entry) => entry.seat && entry.seat.ip === address);
  if (!rule) return { ...base, lines: [err('New-NetFirewallRule : (simulated) only a lab machine\'s address can be blocked here.')], echo: null, failed: true, reason: 'invalid' };
  const echo = `New-NetFirewallRule -DisplayName (name not kept) -RemoteAddress ${address} -Action Block`;
  // The rule object as PowerShell prints it (the address filter is a separate object, as in
  // Winbows: Get-NetFirewallAddressFilter shows it).
  return { ...base, echo, lines: [
    '', 'Name                          : {5d1c7e2a-0b4f-4c1e-9a6d-3e8f2b7c1d40}', 'DisplayName                   : (as given)',
    'Description                   :', 'DisplayGroup                  :', 'Group                         :', 'Enabled                       : True',
    'Profile                       : Any', 'Platform                      : {}', 'Direction                     : Inbound', 'Action                        : Block',
    'EdgeTraversalPolicy           : Block', 'LooseSourceMapping            : False', 'LocalOnlyMapping              : False', 'Owner                         :',
    'PrimaryStatus                 : OK', "Status                        : The rule was parsed successfully from the store. (65536)",
    'EnforcementStatus             : NotApplicable', 'PolicyStoreSource             : PersistentStore', 'PolicyStoreSourceType         : Local', '',
  ].map(out), effects: [{ vm: 'dc01', fixture: rule.fixture.id, value: 'on' }] };
}

// netsh advfirewall firewall add rule name=<text> dir=in action=block remoteip=<address>,
// and delete rule name=all remoteip=<address>: the classic way to add and remove the same
// block (the removal is how a visitor who blocked parrot01 too early lets the replay
// through again). The rule's name is free text: compared with nothing, never kept.
export function netsh(g, args) {
  const base = { target: g.vm.id };
  const words = args.map(lower);
  const usage = { ...base, lines: [err('Usage (simulated): netsh advfirewall firewall add rule name=<name> dir=in action=block remoteip=<address>'), err('                   netsh advfirewall firewall delete rule name=all remoteip=<address>')], echo: null, failed: true, reason: 'invalid' };
  if (words[0] !== 'advfirewall' || words[1] !== 'firewall' || words[3] !== 'rule' || !['add', 'delete'].includes(words[2])) return usage;
  const opts = new Map(words.slice(4).map((word) => { const at = word.indexOf('='); return at > 0 ? [word.slice(0, at), word.slice(at + 1)] : [word, '']; }));
  const address = opts.get('remoteip') || '';
  const rule = firewallRules('dc01').find((entry) => entry.seat && entry.seat.ip === address);
  if (!rule || !opts.has('name')) return usage;
  if (words[2] === 'add') {
    if (opts.get('dir') !== 'in' || opts.get('action') !== 'block' || opts.size !== 4) return usage;
    return { ...base, echo: `netsh advfirewall firewall add rule name=(not kept) dir=in action=block remoteip=${address}`, lines: [out('Ok.')], effects: [{ vm: 'dc01', fixture: rule.fixture.id, value: 'on' }] };
  }
  if (opts.get('name') !== 'all' || opts.size !== 2) return usage;
  const on = stateOf('dc01', flagsOf(g))[rule.fixture.id] === 'on';
  if (!on) return { ...base, echo: `netsh advfirewall firewall delete rule name=all remoteip=${address}`, lines: [out('No rules match the specified criteria.')] };
  return { ...base, echo: `netsh advfirewall firewall delete rule name=all remoteip=${address}`, lines: [out(''), out('Deleted 1 rule(s).'), out('Ok.')], effects: [{ vm: 'dc01', fixture: rule.fixture.id, value: 'off' }] };
}

// Which cmdlets these are (lowercase, as the PowerShell table keys them).
export const AD_TOOLS = Object.freeze({
  'get-winevent': getWinEvent,
  'get-eventlog': getEventLog,
  'get-aduser': getADUser,
  'set-adaccountpassword': setADAccountPassword,
  'set-aduser': setADUser,
  net: netAccounts,
  'get-addefaultdomainpasswordpolicy': getADDefaultDomainPasswordPolicy,
  'set-addefaultdomainpasswordpolicy': setADDefaultDomainPasswordPolicy,
  gpupdate,
  'new-netfirewallrule': newNetFirewallRule,
  netsh,
});
