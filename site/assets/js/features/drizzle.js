// Layer 2: drizzle, the red team's password-spray tool (Spray and pray, #1047, Act 1,
// December 26, 2026). A simulated Kerberos spray console in the style of the open-source
// tools authorized testers use, offered only on parrot01 (features/guest-engine.js). Its
// name is the lab's own: a gentle spray. No real tool is named.
//
// Doctrine section 7: every form is fixed words with authored output. Nothing is sent and
// nothing is guessed: "spraying" records the Kerberos events dc01 would log (evidence, via
// contacts), and the one approved guess is a state, never a value. The lab never shows,
// keeps or asks for a password; drizzle says which account answered, and that is all. The
// rules of engagement (data/missions/spray-1.js) allow one guess per in-scope account, one
// round, and one read-only directory query with an account that answers; drizzle holds to
// them. A second round runs only once svc-backup's password has been reset (the blue act's
// replay, a re-test the client asked for).
//
// Handlers return { lines, echo, failed?, reason?, target, contacts? } for the guest
// engine's result contract; contacts become evidence in dc01's Security log.

import { VMS } from '../data/commands.js';
import { stateOf, EVIDENCE, blocked } from './scenario.js';

const out = (text) => ({ kind: 'out', text });
const err = (text) => ({ kind: 'err', text });
const flagsOf = (g) => (typeof g.scenario === 'function' ? g.scenario() : []);
const isUp = (g, id) => typeof g.running !== 'function' || g.running(id);
const lower = (text) => String(text).toLowerCase();
const DC01 = VMS.find((vm) => vm.id === 'dc01');
// The client's in-scope list (~/corp-accounts.txt on parrot01).
const IN_SCOPE = Object.freeze(['analyst', 'mchen', 'ldavis', 'jokafor', 'rsilva', 'pnovak', 'tahmed', 'kberg', 'svc-backup']);
// What the read-only query finds (authored).
const DOMAIN_ADMINS = Object.freeze(['Administrator', 'jokafor']);

const logged = (flags, kind, user = null) => {
  const have = new Set(flags);
  return EVIDENCE.some((entry) => entry.vm === 'dc01' && entry.kind.id === kind && (!user || entry.account === user) && have.has(entry.id));
};

const USAGE = [
  'drizzle 1.3 (simulated): a slow password-spray tool for authorized tests.',
  'Usage:',
  '  drizzle users                          the in-scope accounts (from the client\'s list)',
  '  drizzle spray dc01.corp.example        one guess per account over Kerberos, then stop',
  '  drizzle ldap svc-backup "Domain Admins"  the one read-only query, with an account that answered',
  '  drizzle report                         a summary for your findings',
  'Nothing leaves the lab, and no password is ever shown or kept.',
];

export function drizzle(g, args) {
  const base = { target: g.vm.id };
  if (!args.length || (args.length === 1 && ['help', '--help', '-h', '?'].includes(args[0]))) {
    return { ...base, lines: USAGE.map(out), echo: args.length ? `drizzle ${args[0]}` : 'drizzle' };
  }
  const flags = flagsOf(g);
  const dc = stateOf('dc01', flags);
  const words = args.map(lower);
  const sprayed = logged(flags, 'kerb-fail') || logged(flags, 'kerb-ok');
  const found = logged(flags, 'kerb-ok', 'svc-backup');

  if (words.length === 1 && words[0] === 'users') {
    return { ...base, echo: 'drizzle users', lines: [`${IN_SCOPE.length} accounts in scope (corp.example):`, ...IN_SCOPE.map((name) => `  ${name}`)].map(out) };
  }
  if (words.length === 2 && words[0] === 'spray' && ['dc01.corp.example', 'dc01', DC01.ip].includes(words[1])) {
    const dcBase = { ...base, echo: 'drizzle spray dc01.corp.example', target: 'dc01' };
    if (!isUp(g, 'dc01')) return { ...dcBase, lines: [err(`drizzle: ${DC01.host}:88: no route to host (is it powered on?)`)], failed: true, reason: 'unreachable' };
    if (blocked('dc01', g.vm.id, flags)) return { ...dcBase, lines: [err(`drizzle: ${DC01.host}:88: connection timed out`)], failed: true, reason: 'filtered' };
    // One round only, unless the blue team has reset the account and asked for a re-test.
    if (sprayed && dc.svcPassword === 'weak') return { ...dcBase, lines: [err('drizzle: this campaign already made its one round (rules of engagement: no second round)')], failed: true, reason: 'invalid' };
    const hit = dc.svcPassword === 'weak';
    const rows = IN_SCOPE.map((name) => (hit && name === 'svc-backup'
      ? `[+] corp.example\\${name.padEnd(11)} VALID (the password is not shown in this lab)`
      : `[-] corp.example\\${name.padEnd(11)} KDC_ERR_PREAUTH_FAILED`));
    return { ...dcBase, lines: [
      `spraying 1 password from the approved list against ${IN_SCOPE.length} accounts at ${DC01.host}:88`,
      'pace: one guess per account, slow enough to lock nobody out',
      ...rows,
      hit ? 'done: 1 valid account, 0 locked out' : 'done: 0 valid accounts, 0 locked out',
    ].map(out), contacts: IN_SCOPE.map((user) => ({ service: 'kerberos', action: hit && user === 'svc-backup' ? 'tgt' : 'preauth', user })) };
  }
  if (words[0] === 'ldap') {
    if (words.length !== 3 || words[1] !== 'svc-backup' || words[2] !== 'domain admins') {
      return { ...base, lines: [err('usage: drizzle ldap svc-backup "Domain Admins" (rules of engagement: one read-only query)')], echo: null, failed: true, reason: 'invalid' };
    }
    const ldapBase = { ...base, echo: 'drizzle ldap svc-backup "Domain Admins"', target: 'dc01' };
    if (!found) return { ...ldapBase, lines: [err('drizzle: no valid account found yet (spray first)')], failed: true, reason: 'invalid' };
    if (!isUp(g, 'dc01')) return { ...ldapBase, lines: [err(`drizzle: ${DC01.host}:389: no route to host`)], failed: true, reason: 'unreachable' };
    if (blocked('dc01', g.vm.id, flags)) return { ...ldapBase, lines: [err(`drizzle: ${DC01.host}:389: connection timed out`)], failed: true, reason: 'filtered' };
    if (dc.svcPassword !== 'weak') return { ...ldapBase, lines: [err('LDAP bind as corp.example\\svc-backup: invalid credentials'), out('the found password no longer works')], failed: true, reason: 'auth' };
    return { ...ldapBase, lines: [
      `LDAP bind as corp.example\\svc-backup at ${DC01.host}:389: OK`,
      'query (read-only): members of CN=Domain Admins,CN=Users,DC=corp,DC=example',
      ...DOMAIN_ADMINS.map((name) => `  ${name}`),
      'done: one read-only query, as the rules of engagement allow. Nothing was changed.',
    ].map(out), contacts: [{ service: 'ldap', action: 'bind', user: 'svc-backup' }] };
  }
  if (words.length === 1 && words[0] === 'report') {
    const used = logged(flags, 'logon-net', 'svc-backup');
    return { ...base, echo: 'drizzle report', lines: [
      'SPRAY REPORT: #1047 password-spray test (simulated)',
      `  accounts tried   ${sprayed ? IN_SCOPE.length : 0} (one guess each, 0 locked out)`,
      `  valid            ${found ? '1: svc-backup, a service account (password not shown or kept)' : 0}`,
      `  reach shown      ${used ? `read-only: Domain Admins has ${DOMAIN_ADMINS.length} members` : 'none yet'}`,
      '  out of scope     Administrator; nothing changed in the directory',
      'Answer the findings in Tickets.',
    ].map(out) };
  }
  return { ...base, lines: USAGE.map(err), echo: null, failed: true, reason: 'invalid' };
}
