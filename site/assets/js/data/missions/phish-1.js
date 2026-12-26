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
    files: Object.freeze([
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
