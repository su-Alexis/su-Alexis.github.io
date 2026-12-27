// Layer 2: the blue team's mail and DNS tools (Gone phishing, #1046, December 26, 2026).
// Simulated versions of the real admin tools on Corp's mail server and the lab's router,
// for Act 2's investigation and finale: doveadm and postmap on mail01 (Dovecot and
// Postfix), passwd on mail01, and service on router01 (OpenWrt's init wrapper, to restart
// dnsmasq). Used by features/guest-engine.js, which offers each only on its machine.
//
// Every form is fixed words, compared and never parsed further (doctrine section 7): a
// typed word that is not one of them is never repeated in output or errors, and the echo
// the console keeps is the canonical form. Nothing touches a real system: each tool reads
// the shared scenario state (features/scenario.js; mail01's and router01's fixtures are
// declared in data/missions/phish-1.js) and changes at most its own fixtures, through the
// effects layers/layer2.js applies. Output follows each real tool's own format, with lab
// values; the mailbox GUIDs and PIDs are fixed, made-up values.
//
// A handler returns { lines, echo, failed?, reason?, target, effects? }: target is the
// machine itself (these run on its console); reason is not-root where the real tool needs
// root, invalid for a form it does not take.

import { stateOf, EVIDENCE } from './scenario.js';

const out = (text) => ({ kind: 'out', text });
const err = (text) => ({ kind: 'err', text });
const isRoot = (g) => g.vm.user === 'root' || g.asRoot === true;
const flagsOf = (g) => (typeof g.scenario === 'function' ? g.scenario() : []);
const same = (args, form) => args.length === form.length && form.every((word, i) => word === args[i]);

// The lure: whether mail01 has logged its delivery (from any seat), and the sender it came from.
const LURE_FROM = 'it-desk@c0rp.example';
const delivered = (g) => {
  const flags = new Set(flagsOf(g));
  return EVIDENCE.some((entry) => entry.vm === 'mail01' && entry.kind.id === 'lure-delivered' && flags.has(entry.id));
};
// The address the stolen mailbox was used from (the first imap-login evidence), or null.
const attackerIp = (g) => {
  const flags = new Set(flagsOf(g));
  const entry = EVIDENCE.find((item) => item.vm === 'mail01' && item.kind.id === 'imap-login' && flags.has(item.id));
  return entry ? entry.seat.ip : null;
};
const effect = (vm, fixture, value) => ({ vm, fixture, value });
// mail01's own accounts (data/scenarios/mail01.js accounts).
const ACCOUNTS = Object.freeze(['analyst', 'admin', 'root']);

// ---------- doveadm (mail01) ----------
// who, kick, search, move, and sieve list/get/deactivate/delete, for analyst's mailbox and
// the lure. Root only, as doveadm needs the auth and mail sockets.
const INBOX_GUID = '6f1d0e2a7b3c4d58a9e0f1b2c3d4e5f6';
const QUARANTINE_GUID = '0a9b8c7d6e5f40312a3b4c5d6e7f8091';
const SCRIPT = ['require ["copy"];', '# sync', 'redirect :copy "archive@c0rp.example";'];
const DOVEADM_USAGE = [
  'usage: doveadm [-Dv] <command> [<args>]',
  '  who',
  '  kick <user>|<address>',
  `  search -A from ${LURE_FROM}`,
  `  move -A <mailbox> [mailbox INBOX] from ${LURE_FROM}`,
  '  sieve list|get|deactivate|delete [-a] -u <user> [<script>]',
];

export function doveadm(g, args) {
  const base = { target: g.vm.id };
  if (!args.length || (args.length === 1 && ['--help', '-h', '?', 'help'].includes(args[0]))) {
    return { ...base, lines: DOVEADM_USAGE.map(out), echo: args.length ? `doveadm ${args[0]}` : 'doveadm' };
  }
  const invalid = { ...base, lines: DOVEADM_USAGE.map(err), echo: null, failed: true, reason: 'invalid' };
  if (!isRoot(g)) {
    return { ...base, lines: [err(`doveadm(${g.vm.user}): Error: net_connect_unix(/run/dovecot/doveadm-server) failed: Permission denied`)], echo: null, failed: true, reason: 'not-root' };
  }
  const state = stateOf('mail01', flagsOf(g));
  const echo = `doveadm ${args.join(' ')}`;
  const attacker = state.sessions === 'attacker' ? attackerIp(g) : null;

  if (same(args, ['who'])) {
    const pids = attacker ? '(3011 4410)' : '(3011)';
    const ips = attacker ? `(198.51.100.20 ${attacker})` : '(198.51.100.20)';
    return { ...base, echo, lines: [out('username # proto (pids)        (ips)'), out(`analyst  ${attacker ? 2 : 1} imap  ${pids.padEnd(13)} ${ips}`)] };
  }
  if (args[0] === 'kick' && args.length === 2) {
    // By user: every session of the mailbox ends, the employee's own included. By address:
    // only sessions from that address (the attacker's, while it is open).
    if (args[1] === 'analyst') {
      return { ...base, echo, lines: [out('kicked connections from the following users:'), out('analyst')], effects: [effect('mail01', 'sessions', 'none')] };
    }
    if (/^198\.51\.100\.\d{1,3}$/.test(args[1])) {
      if (!attacker || args[1] !== attacker) return { ...base, echo, lines: [] };
      return { ...base, echo, lines: [out('kicked connections from the following users:'), out('analyst')], effects: [effect('mail01', 'sessions', 'none')] };
    }
    return { ...base, lines: [err('doveadm kick: no such user or address')], echo: null, failed: true, reason: 'invalid' };
  }
  if (same(args, ['search', '-A', 'from', LURE_FROM]) || same(args, ['search', '-A', 'mailbox', 'INBOX', 'from', LURE_FROM])) {
    if (!delivered(g)) return { ...base, echo, lines: [] };
    const inInbox = state.lure === 'inbox';
    if (args.includes('INBOX') && !inInbox) return { ...base, echo, lines: [] };
    return { ...base, echo, lines: [out(inInbox ? `analyst ${INBOX_GUID} 4` : `analyst ${QUARANTINE_GUID} 1`)] };
  }
  if (same(args, ['move', '-A', 'Quarantine', 'mailbox', 'INBOX', 'from', LURE_FROM]) || same(args, ['move', '-A', 'Quarantine', 'from', LURE_FROM])) {
    // Nothing to move until the lure arrives, or once it is moved: silent, as doveadm is.
    if (!delivered(g) || state.lure === 'quarantined') return { ...base, echo, lines: [] };
    return { ...base, echo, lines: [], effects: [effect('mail01', 'lure', 'quarantined')] };
  }
  if (args[0] === 'sieve') {
    // sieve <list|get|deactivate|delete> [-a] -u <user> [<script>]: -a (delete only) removes
    // an active script, which doveadm otherwise refuses.
    const all = args.includes('-a');
    const [sub, flagU, user, script, ...extra] = args.slice(1).filter((word) => word !== '-a');
    const needsScript = sub === 'get' || sub === 'delete';
    if (!['list', 'get', 'deactivate', 'delete'].includes(sub) || flagU !== '-u' || !user || extra.length
      || (all && sub !== 'delete') || needsScript !== Boolean(script)) return invalid;
    if (!ACCOUNTS.includes(user)) return { ...base, lines: [err("doveadm: Error: User doesn't exist")], echo: null, failed: true, reason: 'invalid' };
    const has = user === 'analyst' && state.rule !== 'none';
    if (sub === 'list') return { ...base, echo, lines: has ? [out(state.rule === 'active' ? 'sync ACTIVE' : 'sync')] : [] };
    if (sub === 'deactivate') return { ...base, echo, lines: [], ...(has && state.rule === 'active' ? { effects: [effect('mail01', 'rule', 'inactive')] } : {}) };
    // A script name other than sync is never repeated.
    if (script !== 'sync' || !has) return { ...base, lines: [err(`doveadm(${user}): Error: Script not found`)], echo: script === 'sync' ? echo : null, failed: true };
    if (sub === 'get') return { ...base, echo, lines: SCRIPT.map(out) };
    if (state.rule === 'active' && !all) {
      return { ...base, echo, lines: [err('doveadm(analyst): Error: Script is active: deactivate it first, or delete with -a')], failed: true };
    }
    return { ...base, echo, lines: [], effects: [effect('mail01', 'rule', 'none')] };
  }
  return invalid;
}

// ---------- postmap (mail01) ----------
// Rebuilds Postfix's lookup table from sender_access: the block is live only once the map
// matches the file (a fix that is not live yet is the lesson the replay teaches).
export function postmap(g, args) {
  const base = { target: g.vm.id };
  const file = args.length === 1 ? args[0].replace(/^hash:/, '') : null;
  if (file !== '/etc/postfix/sender_access') {
    return { ...base, lines: [err('usage: postmap [hash:]/etc/postfix/sender_access')], echo: null, failed: true, reason: 'invalid' };
  }
  const echo = `postmap ${args[0]}`;
  if (!isRoot(g)) return { ...base, lines: [err('postmap: fatal: open database /etc/postfix/sender_access.db: Permission denied')], echo, failed: true, reason: 'not-root' };
  const blocked = stateOf('mail01', flagsOf(g)).senderAccess === 'blocked';
  return { ...base, echo, lines: [], effects: [effect('mail01', 'senderBlock', blocked ? 'on' : 'off')] };
}

// ---------- passwd (mail01) ----------
// -S shows an account's status; -l locks and -u unlocks it (root only). Only mail01's own
// accounts (ACCOUNTS); a name it does not have is never repeated. No password is ever
// asked for.
export function passwd(g, args) {
  const base = { target: g.vm.id };
  const usage = { ...base, lines: [err('Usage: passwd [-S|-l|-u] <user> (simulated: no password is asked for in this lab)')], echo: null, failed: true, reason: 'invalid' };
  if (args.length !== 2 || !['-S', '-l', '-u'].includes(args[0])) return usage;
  const [flag, user] = args;
  if (!ACCOUNTS.includes(user)) return { ...base, lines: [err('passwd: user does not exist')], echo: null, failed: true, reason: 'invalid' };
  const echo = `passwd ${flag} ${user}`;
  if (!isRoot(g)) return { ...base, lines: [err(`passwd: You may not view or modify password information for ${user}.`)], echo, failed: true, reason: 'not-root' };
  const locked = user === 'analyst' && stateOf('mail01', flagsOf(g)).account === 'locked';
  if (flag === '-S') return { ...base, echo, lines: [out(`${user} ${locked ? 'L' : 'P'} 10/01/2026 0 99999 7 -1`)] };
  if (user !== 'analyst') return { ...base, lines: [err('passwd: (simulated) only analyst\'s account is part of this ticket')], echo, failed: true, reason: 'invalid' };
  return { ...base, echo, lines: [out('passwd: password expiry information changed.')], effects: [effect('mail01', 'account', flag === '-l' ? 'locked' : 'active')] };
}

// ---------- service (router01) ----------
// OpenWrt's init wrapper, for dnsmasq only: restart or reload runs it with dnsmasq.conf as
// it is now (the sinkhole is live only after that).
export function service(g, args) {
  const base = { target: g.vm.id };
  if (args.length !== 2 || args[0] !== 'dnsmasq' || !['restart', 'reload', 'start', 'status'].includes(args[1])) {
    return { ...base, lines: [err('Usage: service dnsmasq restart|reload|start|status')], echo: null, failed: true, reason: 'invalid' };
  }
  const echo = `service dnsmasq ${args[1]}`;
  if (args[1] === 'status') return { ...base, echo, lines: [out('running')] };
  const sinkhole = stateOf('router01', flagsOf(g)).dnsmasqConf === 'sinkhole';
  return { ...base, echo, lines: [], effects: [effect('router01', 'dns', sinkhole ? 'sinkhole' : 'normal')] };
}

// Which machine offers each tool (the shell says "not found" elsewhere).
export const MAIL_TOOLS = Object.freeze({
  doveadm: Object.freeze({ vm: 'mail01', run: doveadm, package: 'dovecot-core' }),
  postmap: Object.freeze({ vm: 'mail01', run: postmap, package: 'postfix' }),
  passwd: Object.freeze({ vm: 'mail01', run: passwd, package: null }),
  service: Object.freeze({ vm: 'router01', run: service, package: null }),
});
