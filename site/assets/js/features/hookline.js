// Layer 2: hookline, the red team's campaign tool (Gone phishing, #1046, Act 1, December
// 26, 2026). A simulated phishing-awareness campaign console in the style of the
// open-source tools authorized testers use, offered only on ubuntu-red (the red team's
// desk; features/guest-engine.js). Its name is the lab's own: no real tool is named.
//
// Doctrine section 7: every form is fixed words with authored output. Nothing is sent,
// resolved or collected: "sending" records that mail01 logged a delivery (evidence), the
// employee's click is scripted (clickEvent, scheduled by layers/layer2.js), and a captured
// sign-in is a state, never a password: the lab never shows, keeps or asks for one. The
// rules of engagement (data/missions/phish-1.js) allow one message to one employee and one
// use of the access, and the tool holds to them.
//
// State it reads and changes (features/scenario.js): ubuntu-red's page and captured
// fixtures (phish-1 content.fixtures), mail01's fixtures (the blue act's fixes decide
// whether a send or a sign-in is refused), and the evidence on mail01 and router01.
// Handlers return { lines, echo, failed?, reason?, target, contacts?, effects? } for the
// guest engine's result contract; contacts become evidence on the target's logs.

import { VMS } from '../data/commands.js';
import { MESSAGES } from '../data/mail.js';
import { stateOf, EVIDENCE, evidenceTime } from './scenario.js';

const out = (text) => ({ kind: 'out', text });
const err = (text) => ({ kind: 'err', text });
const flagsOf = (g) => (typeof g.scenario === 'function' ? g.scenario() : []);
const isUp = (g, id) => typeof g.running !== 'function' || g.running(id);
const same = (args, form) => args.length === form.length && form.every((word, i) => word === args[i]);
const effect = (vm, fixture, value) => ({ vm, fixture, value });
const MAIL01 = VMS.find((vm) => vm.id === 'mail01');
const WS01 = VMS.find((vm) => vm.id === 'ws01');
const LURE = MESSAGES.find((message) => message.id === 'lure');
const TARGET = 'analyst@corp.example';

// The first logged evidence of a kind on a machine (any seat, or the seat given), or null.
function logged(flags, vm, kind, seat = null) {
  const have = new Set(flags);
  return EVIDENCE.find((entry) => entry.vm === vm && entry.kind.id === kind && (!seat || entry.seat.id === seat) && have.has(entry.id)) || null;
}
const clock = (flags, entry) => (entry ? evidenceTime(entry.id, flags) : null);

const USAGE = [
  'hookline 2.4 (simulated): a phishing-awareness campaign tool for authorized tests.',
  'Usage:',
  '  hookline domains                       look-alike domains this campaign may use',
  '  hookline templates                     message templates',
  '  hookline template it-desk              preview a template',
  '  hookline page up corp-signin           start the landing page on this machine',
  '  hookline send it-desk <address>        send one message',
  '  hookline status                        what the campaign has seen',
  '  hookline sessions                      sign-ins the landing page captured',
  '  hookline use <user>                    use a captured sign-in once (rules of engagement)',
  '  hookline report                        a summary for your findings',
  'Nothing leaves the lab, and no password is ever shown or kept.',
];

export function hookline(g, args) {
  const base = { target: g.vm.id };
  if (!args.length || (args.length === 1 && ['help', '--help', '-h', '?'].includes(args[0]))) {
    return { ...base, lines: USAGE.map(out), echo: args.length ? `hookline ${args[0]}` : 'hookline' };
  }
  const flags = flagsOf(g);
  const mine = stateOf('ubuntu-red', flags);
  const mail = stateOf('mail01', flags);
  const echo = `hookline ${args.join(' ')}`;
  const sent = logged(flags, 'mail01', 'lure-delivered');
  const click = logged(flags, 'router01', 'dns-lure', 'ws01');

  if (same(args, ['domains'])) {
    return { ...base, echo, lines: [
      'DOMAIN         STATUS      POINTS TO        SPF',
      'c0rp.example   registered  198.51.100.31    v=spf1 ip4:198.51.100.31 -all',
      '  mail.c0rp.example    198.51.100.31   this machine: sends the campaign\'s mail',
      '  login.c0rp.example   198.51.100.31   this machine: the landing page',
      'A look-alike of corp.example: a zero for the o.',
    ].map(out) };
  }
  if (same(args, ['templates'])) {
    return { ...base, echo, lines: ['NAME      FROM                                           SUBJECT', `it-desk   ${LURE.from.padEnd(46)} ${LURE.subject}`].map(out) };
  }
  if (same(args, ['template', 'it-desk'])) {
    return { ...base, echo, lines: [`From:    ${LURE.from}`, `Subject: ${LURE.subject}`, ' ', ...LURE.body.map((line) => line || ' '), ' ', 'The link goes to the landing page: https://login.c0rp.example/corp/confirm'].map(out) };
  }
  if (same(args, ['page', 'up', 'corp-signin'])) {
    if (mine.page === 'up') return { ...base, echo, lines: [out('landing page corp-signin is already up: https://login.c0rp.example/corp/confirm')] };
    return { ...base, echo, lines: [
      out('landing page corp-signin is up: https://login.c0rp.example/corp/confirm (served from this machine)'),
      out('it records visits and sign-ins; passwords are never shown or kept in this lab'),
    ], effects: [effect('ubuntu-red', 'page', 'up')] };
  }
  if (same(args, ['send', 'it-desk', TARGET])) {
    const mailBase = { ...base, echo, target: 'mail01' };
    if (mine.page !== 'up') return { ...mailBase, lines: [err('hookline: the landing page is down; start it first: hookline page up corp-signin')], failed: true, reason: 'invalid' };
    if (!isUp(g, 'mail01')) return { ...mailBase, lines: [err(`hookline: ${MAIL01.host}[${MAIL01.ip}]:25: Connection timed out`)], failed: true, reason: 'unreachable' };
    const connect = out(`connecting to ${MAIL01.host}[${MAIL01.ip}]:25 (MX for corp.example)`);
    // The blue act's block, once live: refused at the door (the finale's replay).
    if (mail.senderBlock === 'on') {
      return { ...mailBase, lines: [connect, err('554 5.7.1 <it-desk@c0rp.example>: Sender address rejected: Access denied'), out('sent 0/1: refused by the receiving server')],
        failed: true, reason: 'permission', contacts: [{ service: 'smtp', action: 'lure' }] };
    }
    // One message to one employee (rules of engagement).
    if (sent) return { ...mailBase, lines: [err(`hookline: already sent to ${TARGET} in this campaign (rules of engagement: one message)`)], failed: true, reason: 'invalid' };
    return { ...mailBase, lines: [connect, out('250 2.0.0 Ok: queued as 4F2A91C0'), out(`sent 1/1: ${TARGET}`), out('the campaign now waits for the target: hookline status')],
      contacts: [{ service: 'smtp', action: 'lure' }] };
  }
  if (same(args, ['status'])) {
    if (!sent) return { ...base, echo, lines: [out('campaign it-desk: nothing sent yet (hookline send it-desk analyst@corp.example)')] };
    const waiting = !click ? (isUp(g, 'ws01') ? 'waiting: the employee reads mail on ws01' : 'waiting: ws01 is powered off, so the employee cannot see the message yet') : null;
    return { ...base, echo, lines: [
      `campaign it-desk -> ${TARGET}`,
      `  sent       1   (11 Oct ${clock(flags, sent)})`,
      `  opened     ${click ? 1 : 0}`,
      `  clicked    ${click ? `1   from ${WS01.ip} at ${clock(flags, click)}` : 0}`,
      `  submitted  ${mine.captured === 'analyst' ? '1   (the password is not shown in this lab)' : 0}`,
      ...(waiting ? [waiting] : []),
    ].map(out) };
  }
  if (same(args, ['sessions'])) {
    if (mine.captured !== 'analyst') return { ...base, echo, lines: [out('no sign-ins captured yet')] };
    return { ...base, echo, lines: ['USER      CAPTURED   FROM            PASSWORD', `analyst   ${clock(flags, click) || '--:--:--'}   ${WS01.ip.padEnd(15)} (not shown in this lab)`].map(out) };
  }
  if (args[0] === 'use' && args.length === 2) {
    if (args[1] !== 'analyst' || mine.captured !== 'analyst') return { ...base, lines: [err('hookline: no captured sign-in for that user')], echo: null, failed: true, reason: 'invalid' };
    const useBase = { ...base, echo, target: 'mail01' };
    if (!isUp(g, 'mail01')) return { ...useBase, lines: [err(`hookline: ${MAIL01.host}[${MAIL01.ip}]:993: Connection timed out`)], failed: true, reason: 'unreachable' };
    const login = out(`IMAP ${MAIL01.host}:993 as analyst ...`);
    // The blue act's lock: the captured sign-in no longer works (the finale's replay).
    if (mail.account === 'locked') {
      return { ...useBase, lines: [login, err('NO [AUTHENTICATIONFAILED] Authentication failed.'), out('the captured sign-in no longer works')],
        failed: true, reason: 'auth', contacts: [{ service: 'imap', user: 'analyst' }] };
    }
    return { ...useBase, lines: [
      login, out('OK Logged in'),
      out(`ManageSieve ${MAIL01.host}:4190 ... OK`),
      out('stored and activated filter "sync": redirect :copy to archive@c0rp.example'),
      out('done: one use of the access, as the rules of engagement allow. Nothing was read, sent or deleted.'),
    ], contacts: [{ service: 'imap', user: 'analyst' }, { service: 'sieve', action: 'rule-add', user: 'analyst' }],
    effects: [effect('mail01', 'rule', 'active'), effect('mail01', 'sessions', 'attacker')] };
  }
  if (same(args, ['report'])) {
    const used = Boolean(logged(flags, 'mail01', 'rule-added'));
    return { ...base, echo, lines: [
      'CAMPAIGN REPORT: #1046 phishing-awareness test (simulated)',
      `  targets       1 (${TARGET})`,
      `  delivered     ${sent ? 1 : 0}`,
      `  clicked       ${click ? `1 (from ws01, ${WS01.ip})` : 0}`,
      `  signed in     ${mine.captured === 'analyst' ? '1 (password not shown or kept)' : 0}`,
      `  impact shown  ${used ? 'one forwarding filter added to the mailbox (redirect :copy)' : 'none yet'}`,
      '  out of scope  nothing run on ws01; no other mailbox touched',
      'Answer the findings in Tickets.',
    ].map(out) };
  }
  return { ...base, lines: USAGE.map(err), echo: null, failed: true, reason: 'invalid' };
}

// The employee's click (PH-R5), scripted: once mail01 has logged the lure's delivery and
// ws01 is powered on (the employee reads mail there), ws01 looks up the landing page and
// signs in on it. Returns the result layers/layer2.js reports for ws01, or null when it
// is not due (not delivered, already clicked, or ws01 off). With router01's sinkhole live,
// the lookup fails and nothing is captured: the block protects the employee.
export function clickEvent(flags, running = () => true) {
  const list = Array.isArray(flags) ? flags : [];
  if (!logged(list, 'mail01', 'lure-delivered') || !running('ws01')) return null;
  if (logged(list, 'router01', 'dns-lure', 'ws01') || logged(list, 'router01', 'dns-lure-sinkholed', 'ws01')) return null;
  const hole = stateOf('router01', list).dns === 'sinkhole';
  const evidence = EVIDENCE.filter((entry) => entry.vm === 'router01' && entry.seat.id === 'ws01' && entry.kind.id === (hole ? 'dns-lure-sinkholed' : 'dns-lure')).map((entry) => entry.id);
  return {
    seat: 'ws01',
    type: 'command',
    value: null,
    target: 'router01',
    account: 'analyst',
    outcome: 'ok',
    evidence,
    effects: hole ? [] : [effect('ubuntu-red', 'captured', 'analyst')],
  };
}

// How long after the lure arrives (and ws01 is on) the employee clicks, in ms.
export const CLICK_DELAY_MS = 12000;
