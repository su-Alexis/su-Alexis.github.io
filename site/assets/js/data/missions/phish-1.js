// Mission: "Gone phishing", ticket #1046 (owner decisions, December 26, 2026; outline in
// the Claude Doc "Mission outline: Gone phishing (#1046)"). The lab's first purple mission:
// one ticket, two acts. Act 1 is the red team's authorized phishing-awareness test, played
// from ubuntu-red; Act 2 is the blue team's investigation and fix, played from the
// security desk, ubuntu-blue. Every lab ends on the blue side (Alexis: "to maintain
// ethical standards"), and the finale replays Act 1 against the fixes to prove they hold.
//
// Read by features/mission-engine.js (acts, remember and needs are described at its top);
// shown in Tickets on both seats (ui/guest-desktop.js). Authored and fictional: Corp is
// corp.example, the look-alike domain c0rp.example is reserved too (doctrine section 3),
// the employee is ws01's user, and nothing is ever sent, resolved or collected for real.
// The lab never shows or keeps a password: the campaign only records that one was given.
//
// Built in stages (December 26, 2026). Stage 1: the acts, Act 1's scope step and Act 2's
// first step. Later stages add mail01's trail, the Mail app, the rest of each act and the
// finale.

const RED_HOME = 'home/operator';

// mail01's sender blocklist (Postfix check_sender_access) before and after the blue act
// adds the look-alike domain; the parcel domain is an earlier, handled phish (the report
// mailbox's "Handled" folder, data/mail.js).
const SENDER_ACCESS = [
  '# /etc/postfix/sender_access: senders mail01 refuses at the door.',
  '# One domain or address per line, then REJECT. Rebuild the map after editing:',
  '#   postmap /etc/postfix/sender_access',
  'parcel-notice.test REJECT',
].join('\n');
// router01's extra dnsmasq options before and after the sinkhole (OpenWrt keeps the rest of
// its DNS setup in /etc/config/dhcp).
const DNSMASQ_CONF = [
  '# /etc/dnsmasq.conf: extra options for the lab resolver.',
  '# Restart dnsmasq after editing: /etc/init.d/dnsmasq restart',
  'log-queries',
  'log-facility=/tmp/dnsmasq.log',
].join('\n');

export const PHISH_1 = Object.freeze({
  id: 'phish-1',
  ticket: '1046',
  // The seat the mission ends on: Act 2's security desk (its closing shows there).
  seat: 'ubuntu-blue',
  title: 'Gone phishing',
  from: 'Lab Ops',
  // ubuntu-red's key comes from Blue 1, so this opens once Blue 1 is done.
  requires: Object.freeze(['m-blue-1-done']),
  // An action done before its step's turn ticks the step when its turn comes.
  remember: true,
  briefing: Object.freeze([
    'A purple mission: you play both sides of one exercise. Act 1 is the red team\'s authorized phishing test of Corp; Act 2 is the blue team\'s investigation and fix. The ticket always ends on the blue side.',
  ]),
  acts: Object.freeze([
    Object.freeze({
      id: 'red',
      seat: 'ubuntu-red',
      title: 'The campaign',
      briefing: Object.freeze([
        'Corp (corp.example) has hired the Lab Ops red team for a phishing-awareness test, and you are the red team, working from ubuntu-red.',
        'Read the rules of engagement in your home folder before anything else, and stay inside them: this is an authorized test, and everything you do will be reviewed.',
      ]),
    }),
    Object.freeze({
      id: 'blue',
      seat: 'ubuntu-blue',
      title: 'The report',
      briefing: Object.freeze([
        'An hour after the campaign, the employee at ws01 calls the security desk: "I think I typed my password into something." They forwarded the message to the phishing-report mailbox.',
        'Work out what happened from the evidence and keep copies, then contain it and prove it is contained.',
      ]),
    }),
  ]),
  objectives: Object.freeze([
    // ---------- Act 1: red, on ubuntu-red ----------
    Object.freeze({
      id: 'scope',
      act: 'red',
      text: 'Read the rules of engagement before you start.',
      when: Object.freeze({ match: 'all', reads: Object.freeze([`${RED_HOME}/rules-of-engagement.txt`]) }),
      hints: Object.freeze([
        'Every authorized test starts with its scope: what you may do, to whom, and when to stop.',
        'The rules are a text file in your home folder. ls shows it.',
        'Type: cat ~/rules-of-engagement.txt',
      ]),
    }),
    // ---------- Act 2: blue, on ubuntu-blue ----------
    Object.freeze({
      id: 'report',
      act: 'blue',
      text: 'Open the message the employee reported.',
      when: Object.freeze({ match: 'all', apps: Object.freeze(['mail']) }),
      hints: Object.freeze([
        'Start from what the employee saw: the message itself.',
        'They forwarded it to the phishing-report mailbox, which the Mail app on this desk shows.',
        'Open Mail from the dock and select the reported message.',
      ]),
    }),
  ]),
  content: Object.freeze({
    dirs: Object.freeze([
      Object.freeze({ vm: 'mail01', path: 'etc/postfix' }),
    ]),
    // The state mail01 and router01 keep in the shared scenario (features/scenario.js): what
    // the red act changes and the blue act puts right. The first state is a fresh lab's.
    fixtures: Object.freeze([
      // The lure in the employee's mailbox, or moved to quarantine (doveadm move).
      Object.freeze({ id: 'lure', vm: 'mail01', states: Object.freeze({ inbox: '', quarantined: '' }) }),
      // The blocklist file, and whether Postfix's map was rebuilt from it (postmap).
      Object.freeze({ id: 'senderAccess', vm: 'mail01', path: 'etc/postfix/sender_access', states: Object.freeze({ open: `${SENDER_ACCESS}\n`, blocked: `${SENDER_ACCESS}\nc0rp.example REJECT\n` }) }),
      Object.freeze({ id: 'senderBlock', vm: 'mail01', states: Object.freeze({ off: '', on: '' }) }),
      // The forwarding filter the red act adds to the employee's mailbox.
      Object.freeze({ id: 'rule', vm: 'mail01', states: Object.freeze({ none: '', active: '', inactive: '' }) }),
      // The employee's account (passwd -l locks it) and the stolen session (doveadm kick).
      Object.freeze({ id: 'account', vm: 'mail01', states: Object.freeze({ active: '', locked: '' }) }),
      Object.freeze({ id: 'sessions', vm: 'mail01', states: Object.freeze({ none: '', attacker: '' }) }),
      // router01: the sinkhole line in dnsmasq.conf (address=/domain/ with no address makes
      // dnsmasq answer NXDOMAIN for the domain and every name below it), and whether
      // dnsmasq runs with it.
      Object.freeze({ id: 'dnsmasqConf', vm: 'router01', path: 'etc/dnsmasq.conf', states: Object.freeze({ baseline: `${DNSMASQ_CONF}\n`, sinkhole: `${DNSMASQ_CONF}\naddress=/c0rp.example/\n` }) }),
      Object.freeze({ id: 'dns', vm: 'router01', states: Object.freeze({ normal: '', sinkhole: '' }) }),
    ]),
    files: Object.freeze([
      // ---------- mail01: Corp's mail server ----------
      Object.freeze({
        vm: 'mail01',
        path: 'home/admin/notes.txt',
        content: [
          'notes for mail01 (198.51.100.45)',
          '- Corp mail: Postfix takes mail in on 25 and 587, Dovecot keeps the mailboxes (IMAP 993, filters on 4190)',
          '- webmail on 443; mail.log is forwarded to the security desk (ubuntu-blue)',
          '- refuse a sender: add it to /etc/postfix/sender_access, then postmap that file',
          '- mailbox work: doveadm (search, move, who, kick, sieve)',
        ].join('\n'),
      }),
      Object.freeze({
        vm: 'mail01',
        path: 'etc/postfix/main.cf',
        content: [
          '# /etc/postfix/main.cf (excerpt)',
          'myhostname = mail01.corp.example',
          'mydomain = corp.example',
          'smtpd_tls_security_level = may',
          'smtpd_sender_restrictions = check_sender_access hash:/etc/postfix/sender_access',
          'mailbox_transport = lmtp:unix:private/dovecot-lmtp',
        ].join('\n'),
      }),
      Object.freeze({
        vm: 'mail01',
        path: 'var/www/html/index.html',
        content: '<!doctype html>\n<title>Corp webmail</title>\n<h1>Corp webmail (simulated)</h1>',
      }),
      // mail01's own earlier traffic; the trail's lines follow these (data/scenarios/mail01.js).
      Object.freeze({
        vm: 'mail01',
        path: 'var/log/mail.log',
        content: [
          'Oct 10 09:05:41 mail01 postfix/pickup[1088]: 1B07C2D4: uid=1001 from=<comms@corp.example>',
          'Oct 10 09:05:41 mail01 postfix/cleanup[1093]: 1B07C2D4: message-id=<20261010090541.1B07C2D4@corp.example>',
          'Oct 10 09:05:41 mail01 postfix/qmgr[1102]: 1B07C2D4: from=<comms@corp.example>, size=1622, nrcpt=1 (queue active)',
          'Oct 10 09:05:42 mail01 postfix/lmtp[1095]: 1B07C2D4: to=<analyst@corp.example>, orig_to=<all-staff@corp.example>, relay=mail01.corp.example[private/dovecot-lmtp], delay=0.2, dsn=2.0.0, status=sent (250 2.0.0 <analyst@corp.example> Saved)',
          'Oct 10 09:31:17 mail01 dovecot: imap-login: Login: user=<analyst>, method=PLAIN, rip=198.51.100.20, lip=198.51.100.45, mpid=2210, TLS, session=<a81Qv0P1>',
          'Oct 10 09:31:18 mail01 postfix/submission/smtpd[2214]: 6E2AF1B9: client=ws01.lab.example[198.51.100.20], sasl_method=PLAIN, sasl_username=analyst',
          'Oct 10 09:31:18 mail01 postfix/qmgr[1102]: 6E2AF1B9: from=<analyst@corp.example>, size=2410, nrcpt=1 (queue active)',
          'Oct 10 09:31:19 mail01 postfix/lmtp[2217]: 6E2AF1B9: to=<report-phish@corp.example>, relay=mail01.corp.example[private/dovecot-lmtp], delay=0.3, dsn=2.0.0, status=sent (250 2.0.0 <report-phish@corp.example> Saved)',
          'Oct 10 16:40:12 mail01 postfix/pickup[1088]: 2C81A0F3: uid=1002 from=<labops@corp.example>',
          'Oct 10 16:40:12 mail01 postfix/qmgr[1102]: 2C81A0F3: from=<labops@corp.example>, size=1480, nrcpt=1 (queue active)',
          'Oct 10 16:40:13 mail01 postfix/lmtp[1101]: 2C81A0F3: to=<analyst@corp.example>, relay=mail01.corp.example[private/dovecot-lmtp], delay=0.2, dsn=2.0.0, status=sent (250 2.0.0 <analyst@corp.example> Saved)',
          'Oct 11 08:02:44 mail01 dovecot: imap-login: Login: user=<analyst>, method=PLAIN, rip=198.51.100.20, lip=198.51.100.45, mpid=3011, TLS, session=<p02Lm8Xa>',
        ].join('\n'),
      }),
      // ---------- router01: the lab resolver's earlier queries ----------
      Object.freeze({
        vm: 'router01',
        path: 'tmp/dnsmasq.log',
        content: [
          'Oct 11 08:02:43 dnsmasq[812]: query[A] mail01.corp.example from 198.51.100.20',
          'Oct 11 08:02:43 dnsmasq[812]: config mail01.corp.example is 198.51.100.45',
          'Oct 11 08:15:12 dnsmasq[812]: query[A] web01.lab.example from 198.51.100.20',
          'Oct 11 08:15:12 dnsmasq[812]: config web01.lab.example is 198.51.100.50',
        ].join('\n'),
      }),
      // ---------- ubuntu-red: the red team's desk ----------
      Object.freeze({
        vm: 'ubuntu-red',
        path: `${RED_HOME}/rules-of-engagement.txt`,
        content: [
          'RULES OF ENGAGEMENT: ticket #1046, phishing-awareness test',
          '',
          'Client:     Corp (corp.example). Sponsor: Corp IT Security.',
          'Tester:     Lab Ops red team, from ubuntu-red (198.51.100.31).',
          'Window:     today, lab hours only.',
          '',
          'In scope:',
          '  - One simulated phishing message to one employee: analyst@corp.example (desk: ws01).',
          '  - A look-alike domain, c0rp.example, and a landing page hosted on ubuntu-red.',
          '  - One use of any access gained, to show impact: sign in to that mailbox once and',
          '    add one forwarding rule. Nothing else in the mailbox is read, sent or deleted.',
          '',
          'Out of scope:',
          '  - Malware, attachments, or anything that runs on ws01.',
          '  - Any other employee or machine. Denial of service of any kind.',
          '  - Keeping, showing or reusing a captured password beyond that one sign-in.',
          '    (The campaign tool records only that a password was given, never the password.)',
          '',
          'Stop at once and report if anything outside scope answers.',
          '',
          'Afterwards the blue team reviews and fixes everything you did. Write every step',
          'into your findings: the test is only useful if it can be traced and closed.',
        ].join('\n'),
      }),
    ]),
  }),
  // Finishing it earns the domain controller's key, for the next purple lab.
  reward: Object.freeze({ unlock: 'dc01' }),
  closing: 'Resolved: the lure is purged, its domain is blocked, the account is contained, and Act 1 replayed against the fixes now fails. dc01 is unlocked.',
});
