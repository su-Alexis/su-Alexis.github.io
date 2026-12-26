// Mission: "Spray and pray", ticket #1047 (owner request, December 26, 2026: Lab 2; outline
// in the Claude Doc "Lab 2 outline: Spray and pray (#1047)"). The lab's second purple
// mission, on Gone phishing's two-act tickets: Act 1 is the red team's authorized
// password-spray test of Corp's domain, played from parrot01; Act 2 is the blue team's
// investigation and fix on the domain controller itself, dc01. Like every lab, it ends on
// the blue side.
//
// Read by features/mission-engine.js (acts, remember and needs at its top); shown in
// Tickets on both seats. Authored and fictional: corp.example, its made-up staff, lab
// addresses (doctrine section 3). The spray finds svc-backup, a forgotten service account
// with a guessable password; the lab never shows, keeps or asks for any password.
//
// Built in stages (December 26, 2026). Stage 1: dc01's trail (data/scenarios/dc01.js,
// features/winevents.js), the acts, Act 1's scope step and Act 2's first step.

const RED_HOME = 'home/operator';
// The client's in-scope accounts, as the rules of engagement list them.
const IN_SCOPE = Object.freeze(['analyst', 'mchen', 'ldavis', 'jokafor', 'rsilva', 'pnovak', 'tahmed', 'kberg', 'svc-backup']);

export const SPRAY_1 = Object.freeze({
  id: 'spray-1',
  ticket: '1047',
  // The seat the mission ends on: Act 2's domain controller.
  seat: 'dc01',
  title: 'Spray and pray',
  from: 'Lab Ops',
  // dc01's key comes from Gone phishing.
  requires: Object.freeze(['m-phish-1-done']),
  scenarios: Object.freeze(['dc01']),
  remember: true,
  briefing: Object.freeze([
    "A purple mission on Corp's domain: Act 1 is the red team's authorized password-spray test, Act 2 is the blue team's investigation and fix on the domain controller. The ticket always ends on the blue side.",
  ]),
  acts: Object.freeze([
    Object.freeze({
      id: 'red',
      seat: 'parrot01',
      title: 'The spray',
      briefing: Object.freeze([
        "After the phishing test, Corp wants to know whether any of its passwords can simply be guessed. You are the red team again, working from parrot01.",
        'Read the rules of engagement and the in-scope account list in your home folder first. One guess per account, then stop: a spray stays slow and quiet so it locks nobody out.',
      ]),
    }),
    Object.freeze({
      id: 'blue',
      seat: 'dc01',
      title: 'The alert',
      briefing: Object.freeze([
        "Corp's monitoring flagged a burst of failed Kerberos sign-ins on dc01. You are on the domain controller itself, signed in as Administrator.",
        "Read the Security log (Event Viewer, or Get-WinEvent in PowerShell), keep a copy, then contain the account and raise the bar. Conclusions stay narrow: say what the events show, not more.",
      ]),
    }),
  ]),
  objectives: Object.freeze([
    // ---------- Act 1: red, on parrot01 ----------
    Object.freeze({
      id: 'scope',
      act: 'red',
      text: 'Read the rules of engagement and the in-scope account list.',
      when: Object.freeze({ match: 'all', reads: Object.freeze([`${RED_HOME}/rules-of-engagement-1047.txt`]) }),
      hints: Object.freeze([
        'A spray is only a test while it stays inside its scope.',
        'The rules and the account list are text files in your home folder. ls shows them.',
        'Type: cat ~/rules-of-engagement-1047.txt',
      ]),
    }),
    // ---------- Act 2: blue, on dc01 ----------
    Object.freeze({
      id: 'failures',
      act: 'blue',
      text: "Find the failed sign-ins in dc01's Security log.",
      // Either view of the log filtered for 4771: Get-WinEvent (its read) or Event Viewer.
      when: Object.freeze({ reads: Object.freeze(['eventlog/security/4771']), opened: Object.freeze(['eventlog/security/4771']) }),
      hints: Object.freeze([
        'Failed Kerberos sign-ins are event 4771 in the Security log.',
        'Event Viewer: Windows Logs > Security, then Filter Current Log by Event ID. Or Get-WinEvent in PowerShell.',
        'Open Event Viewer and filter the Security log for 4771.',
      ]),
    }),
  ]),
  content: Object.freeze({
    // dc01's state: what the blue act changes (the first state is a fresh lab's).
    fixtures: Object.freeze([
      // svc-backup's password: the guessable one, or reset to a long random one.
      Object.freeze({ id: 'svcPassword', vm: 'dc01', states: Object.freeze({ weak: '', reset: '' }) }),
      // Whether svc-backup's password ever expires.
      Object.freeze({ id: 'svcExpiry', vm: 'dc01', states: Object.freeze({ never: '', expires: '' }) }),
      // The domain password policy: minimum length, and the lockout threshold.
      Object.freeze({ id: 'pwLength', vm: 'dc01', states: Object.freeze({ short: '', long: '' }) }),
      Object.freeze({ id: 'lockout', vm: 'dc01', states: Object.freeze({ off: '', on: '' }) }),
    ]),
    files: Object.freeze([
      Object.freeze({
        vm: 'parrot01',
        path: `${RED_HOME}/rules-of-engagement-1047.txt`,
        content: [
          'RULES OF ENGAGEMENT: ticket #1047, password-spray test',
          '',
          'Client:     Corp (corp.example). Sponsor: Corp IT Security.',
          'Tester:     Lab Ops red team, from parrot01 (198.51.100.10).',
          'Target:     dc01.corp.example (198.51.100.40), Kerberos only.',
          '',
          'In scope:',
          '  - The accounts in ~/corp-accounts.txt, nothing else.',
          '  - One password guess per account, from the approved list. No second round.',
          '  - If an account answers, one read-only directory query with it to show reach.',
          '',
          'Out of scope:',
          '  - Administrator and any account not on the list.',
          '  - Anything that changes the directory, a mailbox or a machine.',
          '  - Showing, keeping or reusing a found password (the lab never shows one).',
          '',
          'Stop at once if any account locks. Write every step into your findings.',
        ].join('\n'),
      }),
      Object.freeze({
        vm: 'parrot01',
        path: `${RED_HOME}/corp-accounts.txt`,
        content: ['# corp.example accounts in scope for #1047 (from the client)', ...IN_SCOPE].join('\n'),
      }),
    ]),
  }),
  reward: Object.freeze({ unlock: 'cam01' }),
  closing: "Resolved: the spray is understood, svc-backup's password is reset and now expires, the domain demands longer passwords and locks out repeated guesses, and the same spray replayed now finds nothing. cam01 is unlocked.",
});
