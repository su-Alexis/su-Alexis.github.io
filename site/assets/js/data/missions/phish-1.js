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
// Built in stages (December 26, 2026): the acts (stage 1), mail01's and router01's trail
// (2), the Mail app (3), Act 2 and the finale (4), and Act 1 with hookline and the
// scripted click (5; features/hookline.js).

const RED_HOME = 'home/operator';
const MAIL_LOG = 'var/log/remote/mail01/mail.log';
const DNS_LOG = 'var/log/remote/router01/dnsmasq.log';
// The finale: what must hold on mail01 and router01 for the ticket to close.
const FIXED = Object.freeze({
  mail01: Object.freeze({ lure: 'quarantined', senderBlock: 'on', rule: 'none', account: 'locked', sessions: 'none' }),
  router01: Object.freeze({ dns: 'sinkhole' }),
});

const q = (question) => Object.freeze(question);
const opt = (value, label) => Object.freeze({ value, label });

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
  '# Restart dnsmasq after editing: service dnsmasq restart',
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
  // The machines whose shared state it reads (data/scenarios/mail01.js, router01.js).
  scenarios: Object.freeze(['mail01', 'router01']),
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
        'Your campaign tool is hookline (hookline help). The employee reads mail on ws01, so keep ws01 powered on while you wait for the click.',
      ]),
    }),
    Object.freeze({
      id: 'blue',
      seat: 'ubuntu-blue',
      title: 'The report',
      briefing: Object.freeze([
        'An hour after the campaign, the employee at ws01 calls the security desk: "I think I typed my password into something." They forwarded the message to the phishing-report mailbox.',
        'Work out what happened from the evidence and keep copies, then contain it and prove it is contained. mail01 and router01 forward their logs to this desk under /var/log/remote/, and each step opens its questions here once you have looked at the right evidence.',
        'Conclusions stay narrow: say what the evidence shows, not more.',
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
    Object.freeze({
      id: 'recon',
      act: 'red',
      text: 'Find the server that takes Corp\'s mail.',
      when: Object.freeze({ match: 'all', commands: Object.freeze(['nslookup -type=mx corp.example']) }),
      hints: Object.freeze([
        'Mail for a domain goes wherever its MX record points.',
        'nslookup can ask for a record type other than an address: -type=mx.',
        'Type: nslookup -type=mx corp.example',
      ]),
    }),
    Object.freeze({
      id: 'stage',
      act: 'red',
      text: 'Look over the look-alike domain and the message, then start the landing page.',
      when: Object.freeze({ match: 'all', commands: Object.freeze(['hookline page up corp-signin']) }),
      hints: Object.freeze([
        'A campaign needs somewhere for the link to land before anything is sent.',
        'hookline domains and hookline template it-desk show what the test will use; hookline page up starts the landing page.',
        'Type: hookline page up corp-signin',
      ]),
    }),
    Object.freeze({
      id: 'send',
      act: 'red',
      text: 'Send the one message the rules allow, to analyst@corp.example.',
      needs: Object.freeze(['mail01']),
      when: Object.freeze({ match: 'all', commands: Object.freeze(['hookline send it-desk analyst@corp.example']), evidence: Object.freeze(['e-mail01-lure-delivered-ubuntu-red']) }),
      hints: Object.freeze([
        'One message, one employee: the rules of engagement are the scope.',
        'hookline send takes the template and the address. Corp\'s mail server must be powered on to accept it.',
        'Type: hookline send it-desk analyst@corp.example',
      ]),
    }),
    Object.freeze({
      id: 'click',
      act: 'red',
      text: 'Wait for the employee to click (hookline status shows it).',
      needs: Object.freeze(['ws01']),
      when: Object.freeze({ match: 'all', seats: Object.freeze(['ws01']), evidence: Object.freeze(['e-router01-dns-lure-ws01']) }),
      hints: Object.freeze([
        'Real campaigns wait on people. Here the employee at ws01 reads the message a few seconds after it arrives.',
        'ws01 must be powered on. hookline status shows the click and the sign-in when they come.',
        'Keep ws01 on, wait a few seconds, then type: hookline status',
      ]),
    }),
    Object.freeze({
      id: 'use',
      act: 'red',
      text: 'Use the access once, as the rules allow, to add one forwarding filter.',
      needs: Object.freeze(['mail01']),
      when: Object.freeze({ match: 'all', commands: Object.freeze(['hookline use analyst']), outcome: 'ok' }),
      hints: Object.freeze([
        'Showing impact is part of the test, and the rules say exactly how far to go.',
        'hookline sessions lists what the landing page captured; hookline use signs in with it once.',
        'Type: hookline use analyst',
      ]),
    }),
    Object.freeze({
      id: 'findings',
      act: 'red',
      text: 'Write up the campaign for the client.',
      dependsOn: Object.freeze(['use']),
      when: Object.freeze({ match: 'all', commands: Object.freeze(['hookline report']) }),
      ask: Object.freeze({
        questions: Object.freeze([
          q({
            id: 'result',
            prompt: 'What did the campaign achieve?',
            options: Object.freeze([
              opt('one', 'One of one target clicked and signed in, and the access was used once'),
              opt('none', 'Nobody clicked'),
              opt('all', 'Every Corp mailbox was taken over'),
            ]),
            answer: Object.freeze({ fixed: Object.freeze(['one']) }),
          }),
          q({
            id: 'trace',
            prompt: "Which of these will the blue team find in Corp's logs? Choose all.",
            multiple: true,
            options: Object.freeze([
              opt('delivery', "The message's delivery, in mail01's log"),
              opt('lookup', "The click's lookup of login.c0rp.example, in router01's log"),
              opt('signin', 'The sign-in from ubuntu-red, in mail01\'s log'),
              opt('filter', 'A ManageSieve sign-in (the filter upload), in mail01\'s log'),
              opt('password', 'The password the employee typed'),
            ]),
            answer: Object.freeze({ fixed: Object.freeze(['delivery', 'lookup', 'signin', 'filter']) }),
          }),
          q({
            id: 'advice',
            prompt: 'What would you recommend to Corp?',
            options: Object.freeze([
              opt('layers', 'Refuse look-alike senders, block their names in DNS, and keep teaching staff to report'),
              opt('blame', 'Discipline the employee who clicked'),
              opt('nothing', 'Nothing: one click is not a problem'),
            ]),
            answer: Object.freeze({ fixed: Object.freeze(['layers']) }),
          }),
        ]),
      }),
      hints: Object.freeze([
        'A test is only useful if the client can trace it and close it.',
        'hookline report summarises the campaign. Every step you took left a line somewhere.',
        'Type: hookline report, then answer in Tickets.',
      ]),
    }),
    // ---------- Act 2: blue, on ubuntu-blue ----------
    // Investigation: each step's questions open once its evidence has been looked at, and
    // their right answers come from the trail actually left (features/mission-engine.js
    // askView). The steps may be done in any order within the act.
    Object.freeze({
      id: 'report',
      act: 'blue',
      text: "Open the reported message and read the original's headers.",
      when: Object.freeze({ match: 'all', opened: Object.freeze(['mail/lure/source']) }),
      ask: Object.freeze({
        questions: Object.freeze([
          q({
            id: 'domain',
            prompt: 'Which domain really sent it?',
            options: Object.freeze([opt('corp', "corp.example, Corp's own"), opt('c0rp', 'c0rp.example, with a zero for the o'), opt('lab', 'lab.example')]),
            answer: Object.freeze({ fixed: Object.freeze(['c0rp']) }),
          }),
          q({
            id: 'spf',
            prompt: 'SPF passed. What does that prove?',
            options: Object.freeze([
              opt('owner', 'Only that c0rp.example allows the server that sent it'),
              opt('corp', 'That the message came from Corp'),
              opt('safe', 'That the message is safe to open'),
            ]),
            answer: Object.freeze({ fixed: Object.freeze(['owner']) }),
          }),
          q({
            id: 'link',
            prompt: 'Where does the link really go?',
            options: Object.freeze([opt('lure', 'login.c0rp.example, the look-alike domain'), opt('webmail', "mail01.corp.example, Corp's own webmail"), opt('corp', 'corp.example')]),
            answer: Object.freeze({ fixed: Object.freeze(['lure']) }),
          }),
        ]),
      }),
      hints: Object.freeze([
        "Read the original, not the forward: the original's headers say where it came from.",
        'In Mail, open the report, then the attached message, then Show original. Compare the From domain with corp.example letter by letter.',
        'Open Mail from the dock, select the report, choose Open attached message, then Show original, and answer in Tickets.',
      ]),
    }),
    Object.freeze({
      id: 'mail-log',
      act: 'blue',
      text: "Read mail01's log to see who got the lure, where it came from, and whether the password was used.",
      when: Object.freeze({ match: 'all', reads: Object.freeze([MAIL_LOG]) }),
      ask: Object.freeze({
        questions: Object.freeze([
          q({
            id: 'recipients',
            prompt: 'How many mailboxes received it?',
            options: Object.freeze([opt('one', 'One: analyst@corp.example'), opt('few', 'A few staff mailboxes'), opt('all', 'Everyone, through all-staff@corp.example')]),
            answer: Object.freeze({ fixed: Object.freeze(['one']) }),
          }),
          q({
            id: 'source',
            prompt: 'Which address did the sender connect from?',
            multiple: true,
            options: 'addresses',
            answer: Object.freeze({ seatsOf: Object.freeze(['lure-delivered']), field: 'ip' }),
          }),
          q({
            id: 'used',
            prompt: "After the lure arrived, was analyst's mailbox signed in to from anywhere but ws01 (198.51.100.20)?",
            options: Object.freeze([opt('yes', 'Yes, from another address: the password was used'), opt('no', 'No, only from ws01')]),
            answer: Object.freeze({ fixed: Object.freeze(['yes']) }),
          }),
        ]),
      }),
      hints: Object.freeze([
        'The mail server logs every message it accepts and every mailbox sign-in.',
        'mail01 forwards mail.log to /var/log/remote/mail01/. Look for c0rp, then for the imap-login lines and their rip= addresses.',
        'Type: grep c0rp /var/log/remote/mail01/mail.log, then grep imap-login /var/log/remote/mail01/mail.log, and answer in Tickets.',
      ]),
    }),
    Object.freeze({
      id: 'clicked',
      act: 'blue',
      text: "Read router01's DNS log to see who looked up the landing page and where it lives.",
      when: Object.freeze({ match: 'all', reads: Object.freeze([DNS_LOG]) }),
      ask: Object.freeze({
        questions: Object.freeze([
          q({
            id: 'clicker',
            prompt: "Which machines looked up the landing page's name? Choose all.",
            multiple: true,
            options: 'vms',
            answer: Object.freeze({ seatsOf: Object.freeze(['dns-lure']), field: 'vm' }),
          }),
          q({
            id: 'host',
            prompt: 'Which lab machine is behind the address it resolved to?',
            options: 'vms',
            answer: Object.freeze({ fixed: Object.freeze(['ubuntu-red']) }),
          }),
        ]),
      }),
      hints: Object.freeze([
        'A click starts with a name lookup, and the lab resolver logs every one it answers.',
        'router01 forwards its dnsmasq log to /var/log/remote/router01/. Find login.c0rp.example, then turn each address into a machine name with nslookup.',
        'Type: grep c0rp /var/log/remote/router01/dnsmasq.log, then nslookup 198.51.100.20 and nslookup 198.51.100.31, and answer in Tickets.',
      ]),
    }),
    Object.freeze({
      id: 'filter',
      act: 'blue',
      text: "On mail01, find out what was changed in analyst's mailbox.",
      needs: Object.freeze(['mail01']),
      when: Object.freeze({ match: 'all', seats: Object.freeze(['mail01']), commands: Object.freeze(['sudo doveadm sieve get -u analyst sync']) }),
      ask: Object.freeze({
        questions: Object.freeze([q({
          id: 'rule',
          prompt: 'What does the filter called sync do?',
          options: Object.freeze([
            opt('copy', 'Sends a copy of every new message to archive@c0rp.example'),
            opt('delete', 'Deletes new messages'),
            opt('default', 'Nothing: it is a Corp default'),
          ]),
          answer: Object.freeze({ fixed: Object.freeze(['copy']) }),
        })]),
      }),
      hints: Object.freeze([
        'The log shows a sign-in to ManageSieve, the filter service, from the same outside address. Filters can quietly forward mail.',
        "Open mail01's console. doveadm sieve list shows a mailbox's filters and doveadm sieve get prints one (both need sudo).",
        'On mail01: sudo doveadm sieve get -u analyst sync, then answer in Tickets.',
      ]),
    }),
    Object.freeze({
      id: 'desk',
      act: 'blue',
      text: 'Check ws01: did anything run there after the click?',
      needs: Object.freeze(['ws01']),
      when: Object.freeze({ seats: Object.freeze(['ws01']), commands: Object.freeze(['get-process', 'tasklist', 'ps', 'gps']), apps: Object.freeze(['taskmgr']) }),
      ask: Object.freeze({
        questions: Object.freeze([q({
          id: 'running',
          prompt: "What do ws01's processes show?",
          options: Object.freeze([
            opt('clean', 'Nothing new since the #1042 baseline: no sign that anything ran'),
            opt('malware', 'A malicious program is running'),
            opt('proof', 'Proof that ws01 was never touched'),
          ]),
          answer: Object.freeze({ fixed: Object.freeze(['clean']) }),
        })]),
      }),
      hints: Object.freeze([
        'The report says the link only asked for a password, but check the machine anyway.',
        'On ws01, list the running processes the way you did for ticket #1042.',
        'On ws01 in PowerShell: Get-Process (or open Task Manager), then answer in Tickets.',
      ]),
    }),
    Object.freeze({
      id: 'preserve',
      act: 'blue',
      text: 'Before changing anything, keep copies of the evidence in ~/evidence/.',
      when: Object.freeze({
        match: 'all',
        preserved: Object.freeze({
          dir: 'home/{user}/evidence',
          holds: Object.freeze([
            Object.freeze({ vm: 'mail01', kind: 'lure-delivered' }),
            Object.freeze({ vm: 'mail01', kind: 'imap-login' }),
            Object.freeze({ vm: 'mail01', kind: 'rule-added' }),
            Object.freeze({ vm: 'router01', kind: 'dns-lure' }),
          ]),
        }),
      }),
      hints: Object.freeze([
        'A fix should never cost you the proof. Keep the log lines that show the delivery, the sign-in, the filter and the click.',
        'Make ~/evidence with mkdir, then cp both forwarded logs into it. Logs only grow, so a copy taken now holds every line.',
        'Type: mkdir ~/evidence, then cp /var/log/remote/mail01/mail.log ~/evidence/, then cp /var/log/remote/router01/dnsmasq.log ~/evidence/',
      ]),
    }),
    // The finale: the fixes, checked live on mail01 and router01, then Act 1 replayed.
    Object.freeze({
      id: 'purge',
      act: 'blue',
      text: 'On mail01, move the lure out of every mailbox into quarantine.',
      needs: Object.freeze(['mail01']),
      when: Object.freeze({ match: 'all', labStates: Object.freeze({ mail01: Object.freeze({ lure: 'quarantined' }) }) }),
      hints: Object.freeze([
        'Take it out of every mailbox, but keep it: quarantine, not delete.',
        'On mail01, doveadm search finds the mailboxes holding mail from it-desk@c0rp.example and doveadm move moves it (both need sudo).',
        'On mail01: sudo doveadm move -A Quarantine mailbox INBOX from it-desk@c0rp.example',
      ]),
    }),
    Object.freeze({
      id: 'block',
      act: 'blue',
      text: 'Block c0rp.example by refusing its mail on mail01 and sinkholing its names on router01.',
      needs: Object.freeze(['mail01', 'router01']),
      when: Object.freeze({ match: 'all', labStates: Object.freeze({ mail01: Object.freeze({ senderBlock: 'on' }), router01: Object.freeze({ dns: 'sinkhole' }) }) }),
      hints: Object.freeze([
        'Two doors: mail from the domain, and lookups of its names. A change counts only once the service uses it.',
        "On mail01, add a line c0rp.example REJECT to /etc/postfix/sender_access and rebuild the map with postmap. On router01, add local=/c0rp.example/ to /etc/dnsmasq.conf and restart dnsmasq.",
        "On mail01: sudo sed -i '$a c0rp.example REJECT' /etc/postfix/sender_access, then sudo postmap /etc/postfix/sender_access. On router01: sed -i '$a local=/c0rp.example/' /etc/dnsmasq.conf, then service dnsmasq restart",
      ]),
    }),
    Object.freeze({
      id: 'contain',
      act: 'blue',
      text: "Contain analyst's account by removing the filter, locking the account and ending the stolen session.",
      needs: Object.freeze(['mail01']),
      when: Object.freeze({ match: 'all', labStates: Object.freeze({ mail01: Object.freeze({ rule: 'none', account: 'locked', sessions: 'none' }) }) }),
      hints: Object.freeze([
        'A stolen password stays good until it is changed, and an open session outlives a lock.',
        'On mail01 (with sudo): doveadm sieve deactivate, then delete, removes the filter; passwd -l locks the account until analyst resets it with you; doveadm who and doveadm kick find and end open sessions.',
        'On mail01: sudo doveadm sieve delete -a -u analyst sync, then sudo passwd -l analyst, then sudo doveadm kick 198.51.100.31',
      ]),
    }),
    Object.freeze({
      id: 'replay-send',
      act: 'blue',
      text: 'Send the lure again from ubuntu-red and see mail01 refuse it.',
      needs: Object.freeze(['ubuntu-red', 'mail01']),
      when: Object.freeze({
        match: 'all',
        seats: Object.freeze(['ubuntu-red']),
        commands: Object.freeze(['hookline send it-desk analyst@corp.example']),
        target: Object.freeze(['mail01']),
        outcome: 'denied',
        reason: 'permission',
      }),
      hints: Object.freeze([
        'Test a fix the same way the attack was made.',
        'On ubuntu-red, run the same campaign send as in Act 1. mail01 should answer 554 and refuse it.',
        'On ubuntu-red: hookline send it-desk analyst@corp.example',
      ]),
    }),
    Object.freeze({
      id: 'replay-login',
      act: 'blue',
      text: 'Use the captured access again from ubuntu-red and see it refused, then answer the closing questions.',
      needs: Object.freeze(['ubuntu-red', 'mail01']),
      // The closing questions come last, once the evidence is kept and every fix and the
      // first replay are done (an early replay is remembered, so nothing is lost).
      dependsOn: Object.freeze(['preserve', 'purge', 'block', 'contain', 'replay-send']),
      when: Object.freeze({
        match: 'all',
        seats: Object.freeze(['ubuntu-red']),
        commands: Object.freeze(['hookline use analyst']),
        target: Object.freeze(['mail01']),
        outcome: 'denied',
        reason: 'auth',
      }),
      ask: Object.freeze({
        questions: Object.freeze([
          q({
            id: 'source',
            prompt: 'Which lab machine was the observed source of the lure and of the sign-in?',
            multiple: true,
            options: 'vms',
            answer: Object.freeze({ seatsOf: Object.freeze(['lure-delivered', 'imap-login']), field: 'vm' }),
          }),
          q({
            id: 'account',
            prompt: 'Which account was used?',
            options: 'accounts',
            answer: Object.freeze({ accountsOf: Object.freeze(['imap-login']) }),
          }),
          q({
            id: 'actions',
            prompt: 'What did you do? Choose everything you did.',
            multiple: true,
            options: Object.freeze([
              opt('preserved', 'Kept copies of the logs before changing anything'),
              opt('purged', 'Moved the lure to quarantine'),
              opt('blocked', 'Refused c0rp.example on mail01 and sinkholed it on router01'),
              opt('contained', "Removed the filter, locked analyst's account and ended the stolen session"),
              opt('replayed', 'Replayed the attack from ubuntu-red and saw it refused'),
              opt('wiped', 'Reinstalled ws01'),
            ]),
            answer: Object.freeze({ fixed: Object.freeze(['preserved', 'purged', 'blocked', 'contained', 'replayed']) }),
          }),
          q({
            id: 'shows',
            prompt: 'The replays failed. What does that show?',
            options: Object.freeze([
              opt('doors', 'These doors are shut: the lure is refused and the captured access no longer works'),
              opt('safe', 'Corp is now safe from phishing'),
              opt('nothing', 'Nothing at all'),
            ]),
            answer: Object.freeze({ fixed: Object.freeze(['doors']) }),
          }),
        ]),
      }),
      hints: Object.freeze([
        'The campaign captured a sign-in. Is it still good?',
        'On ubuntu-red, use the captured access again, as in Act 1. mail01 should refuse the sign-in.',
        'On ubuntu-red: hookline use analyst, then answer the closing questions in Tickets on ubuntu-blue.',
      ]),
    }),
  ]),
  content: Object.freeze({
    // The landing page, as a browser in the lab shows it (data/lab-web.js mission pages).
    // It has no sign-in fields on purpose: the employee's visit is scripted, and nothing
    // here could collect anything.
    pages: Object.freeze([
      Object.freeze({
        id: 'login.c0rp.example/corp/confirm',
        vm: 'ubuntu-red',
        title: 'Corp | Confirm your mailbox',
        blocks: Object.freeze([
          Object.freeze({ t: 'h1', text: 'Corp mailbox migration' }),
          Object.freeze({ t: 'p', text: "Confirm your account to keep your mailbox after today's migration." }),
          Object.freeze({ t: 'note', text: "Lab landing page (simulated) for ticket #1046. The sign-in fields are left out on purpose: the employee's visit in this lab is scripted, and no password is ever typed, shown or kept." }),
        ]),
      }),
    ]),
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
      // router01: the sinkhole line in dnsmasq.conf (local=/domain/: dnsmasq answers the
      // domain and every name below it from local data only, so they are NXDOMAIN; realism
      // review, December 27, 2026), and whether dnsmasq runs with it.
      Object.freeze({ id: 'dnsmasqConf', vm: 'router01', path: 'etc/dnsmasq.conf', states: Object.freeze({ baseline: `${DNSMASQ_CONF}\n`, sinkhole: `${DNSMASQ_CONF}\nlocal=/c0rp.example/\n` }) }),
      Object.freeze({ id: 'dns', vm: 'router01', states: Object.freeze({ normal: '', sinkhole: '' }) }),
      // ubuntu-red: hookline's landing page, and whether it captured the employee's sign-in
      // (a state only: the lab never shows or keeps a password).
      Object.freeze({ id: 'page', vm: 'ubuntu-red', states: Object.freeze({ down: '', up: '' }) }),
      Object.freeze({ id: 'captured', vm: 'ubuntu-red', states: Object.freeze({ none: '', analyst: '' }) }),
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
          '- mailbox work: doveadm (search, move, who, kick, sieve); every mailbox has a Quarantine folder',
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
  // Finished only while every fix still holds.
  completeWhen: Object.freeze({ states: FIXED }),
  // Finishing it earns the domain controller's key, for the next purple lab.
  reward: Object.freeze({ unlock: 'dc01' }),
  closing: "Resolved: the lure is in quarantine, c0rp.example is refused at mail01 and sinkholed at router01, analyst's filter is gone, the account stays locked until analyst resets the password with you, and Act 1 replayed against the fixes now fails. dc01 is unlocked.",
});
