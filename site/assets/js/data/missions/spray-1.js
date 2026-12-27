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
// Built in stages (December 26, 2026): dc01's trail (stage 1; data/scenarios/dc01.js,
// features/winevents.js), Event Viewer (2), the blue PowerShell tools (3;
// features/ad-tools.js), Act 2 and the finale (4), and Act 1 with the spray tool (5).

const RED_HOME = 'home/operator';
// The client's in-scope accounts, as the rules of engagement list them.
const IN_SCOPE = Object.freeze(['analyst', 'mchen', 'ldavis', 'jokafor', 'rsilva', 'pnovak', 'tahmed', 'kberg', 'svc-backup']);
// The domain password policy's exact values, as fixture states 'v<n>' (the first state is a
// fresh domain's: 7 characters, no lockout). The GPO's and the domain object's are kept
// apart: editing the Default Domain Policy changes the GPO; gpupdate /force writes it onto
// the domain object (features/ad-tools.js).
const values = (first, max) => Object.freeze(Object.fromEntries([first, ...Array.from({ length: max + 1 }, (_, n) => n).filter((n) => n !== first)].map((n) => [`v${n}`, ''])));
const LOCKOUT_OK = Object.freeze(Array.from({ length: 10 }, (_, n) => `v${n + 1}`));
const POLICY = Object.freeze({ gpoMinLen: Object.freeze(['v14']), gpoLockThreshold: LOCKOUT_OK, minLen: Object.freeze(['v14']), lockThreshold: LOCKOUT_OK });
// The finale: what must hold on dc01 for the ticket to close.
const FIXED = Object.freeze({ dc01: Object.freeze({ svcPassword: 'reset', svcExpiry: 'expires', ...POLICY }) });
const q = (question) => Object.freeze(question);
const opt = (value, label) => Object.freeze({ value, label });
// dc01's domain accounts as answer choices (the lab-wide 'accounts' list is the VMs' users).
const DOMAIN_ACCOUNTS = Object.freeze([...IN_SCOPE, 'Administrator'].map((name) => opt(name, name)));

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
        'Your spray tool is drizzle (drizzle help). dc01 must be powered on.',
      ]),
    }),
    Object.freeze({
      id: 'blue',
      seat: 'dc01',
      title: 'The alert',
      briefing: Object.freeze([
        "Corp's monitoring flagged a burst of failed Kerberos sign-ins on dc01. You are on the domain controller itself, signed in as Administrator.",
        "Read the Security log (Event Viewer from the Start menu, or Get-WinEvent in PowerShell), keep a copy, then contain the account and raise the bar. Conclusions stay narrow: say what the events show, not more.",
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
    Object.freeze({
      id: 'find-dc',
      act: 'red',
      text: "Find Corp's domain controller and its Kerberos and LDAP ports.",
      needs: Object.freeze(['dc01']),
      when: Object.freeze({ match: 'all', programs: Object.freeze(['nmap']), target: Object.freeze(['dc01']) }),
      hints: Object.freeze([
        'A domain controller answers Kerberos on 88 and LDAP on 389.',
        'dc01.corp.example is in the rules. Scan just those ports.',
        'Type: nmap -p 88,389 dc01.corp.example',
      ]),
    }),
    Object.freeze({
      id: 'spray',
      act: 'red',
      text: 'Spray the approved password once at every in-scope account.',
      needs: Object.freeze(['dc01']),
      when: Object.freeze({ match: 'all', commands: Object.freeze(['drizzle spray dc01.corp.example']), evidence: Object.freeze(['e-dc01-kerb-ok-svc-backup-parrot01']) }),
      hints: Object.freeze([
        'One guess per account, one round: a spray stays under every lockout threshold.',
        'drizzle users shows the in-scope list; drizzle spray runs the round against dc01.',
        'Type: drizzle spray dc01.corp.example',
      ]),
    }),
    Object.freeze({
      id: 'use',
      act: 'red',
      text: 'Use the account once, as the rules allow: one read-only directory query.',
      needs: Object.freeze(['dc01']),
      when: Object.freeze({ match: 'all', evidence: Object.freeze(['e-dc01-logon-net-svc-backup-parrot01']) }),
      hints: Object.freeze([
        'Showing reach is part of the test, and the rules say how far: read, never change.',
        "drizzle ldap runs the one query: who is in Domain Admins?",
        'Type: drizzle ldap svc-backup "Domain Admins"',
      ]),
    }),
    Object.freeze({
      id: 'findings',
      act: 'red',
      text: 'Write up the spray for the client.',
      dependsOn: Object.freeze(['use']),
      when: Object.freeze({ match: 'all', commands: Object.freeze(['drizzle report']) }),
      ask: Object.freeze({
        questions: Object.freeze([
          q({
            id: 'result',
            prompt: 'What did the spray find?',
            options: Object.freeze([
              opt('one', 'One of nine accounts answered: svc-backup, a service account'),
              opt('none', 'No account answered'),
              opt('all', 'Every account answered'),
            ]),
            answer: Object.freeze({ fixed: Object.freeze(['one']) }),
          }),
          q({
            id: 'trace',
            prompt: "What will dc01's Security log show the blue team? Choose all.",
            multiple: true,
            options: Object.freeze([
              opt('failures', 'Eight 4771 failures, one per account, from parrot01'),
              opt('ticket', 'A 4768 ticket for svc-backup'),
              opt('logon', "A 4624 network sign-in as svc-backup"),
              opt('password', 'The password that worked'),
            ]),
            answer: Object.freeze({ fixed: Object.freeze(['failures', 'ticket', 'logon']) }),
          }),
          q({
            id: 'advice',
            prompt: 'What would you recommend to Corp?',
            options: Object.freeze([
              opt('service', 'Reset forgotten service accounts, require long passwords, and alert on many failures from one address'),
              opt('lockout', 'A lockout threshold alone will stop sprays'),
              opt('nothing', 'Nothing: one weak password is not a problem'),
            ]),
            answer: Object.freeze({ fixed: Object.freeze(['service']) }),
          }),
        ]),
      }),
      hints: Object.freeze([
        'A test is only useful if the client can trace it and close it.',
        'drizzle report summarises the round. Every guess left an event on dc01.',
        'Type: drizzle report, then answer in Tickets.',
      ]),
    }),
    // ---------- Act 2: blue, on dc01 ----------
    // Investigation: each step's questions open once its evidence has been looked at
    // (Event Viewer or PowerShell), with answers worked out from the trail. Any order.
    Object.freeze({
      id: 'failures',
      act: 'blue',
      text: "Find the failed sign-ins in dc01's Security log.",
      // Either view of the log filtered for 4771: Get-WinEvent or Get-EventLog (their read)
      // or Event Viewer's filter.
      when: Object.freeze({ reads: Object.freeze(['eventlog/security/4771']), opened: Object.freeze(['eventlog/security/4771']) }),
      ask: Object.freeze({
        questions: Object.freeze([
          q({
            id: 'how-many',
            prompt: 'How many different accounts failed?',
            options: Object.freeze([opt('one', 'One account, many times'), opt('eight', 'Eight accounts, once each'), opt('all', 'Every account in the domain, many times')]),
            answer: Object.freeze({ fixed: Object.freeze(['eight']) }),
          }),
          q({
            id: 'source',
            prompt: 'Which address did the failures come from?',
            multiple: true,
            options: 'addresses',
            answer: Object.freeze({ seatsOf: Object.freeze(['kerb-fail']), field: 'ip' }),
          }),
          q({
            id: 'kind',
            prompt: 'What does that pattern look like?',
            options: Object.freeze([opt('spray', 'A password spray: one guess at each of many accounts'), opt('brute', 'Brute force: many guesses at one account'), opt('typo', 'Staff mistyping their own passwords')]),
            answer: Object.freeze({ fixed: Object.freeze(['spray']) }),
          }),
        ]),
      }),
      hints: Object.freeze([
        'Failed Kerberos sign-ins are event 4771 in the Security log.',
        'Event Viewer (Start menu): Winbows Logs > Security, then Filter Current Log with 4771. Or Get-WinEvent in PowerShell with an XPath filter.',
        'In PowerShell: Get-WinEvent -LogName Security -FilterXPath "*[System[EventID=4771]]", then answer in Tickets.',
      ]),
    }),
    Object.freeze({
      id: 'success',
      act: 'blue',
      text: 'Find what came next from the same address: an account that got in.',
      when: Object.freeze({ reads: Object.freeze(['eventlog/security/4768', 'eventlog/security/4624']), opened: Object.freeze(['eventlog/security/4768', 'eventlog/security/4624']) }),
      ask: Object.freeze({
        questions: Object.freeze([
          q({
            id: 'account',
            prompt: 'Which account was given a ticket from that address?',
            options: DOMAIN_ACCOUNTS,
            answer: Object.freeze({ accountsOf: Object.freeze(['kerb-ok']) }),
          }),
          q({
            id: 'used',
            prompt: 'Was that account then used to sign in over the network?',
            options: Object.freeze([opt('yes', 'Yes: a type 3 logon from the same address'), opt('no', 'No: it only got a ticket')]),
            answer: Object.freeze({ fixed: Object.freeze(['yes']) }),
          }),
        ]),
      }),
      hints: Object.freeze([
        'A Kerberos ticket granted is event 4768; a network sign-in is 4624 with logon type 3.',
        'Filter the Security log for 4768, then 4624, and look for the spray\'s address.',
        'In PowerShell: Get-WinEvent -LogName Security -FilterXPath "*[System[EventID=4768]]", then answer in Tickets.',
      ]),
    }),
    Object.freeze({
      id: 'account',
      act: 'blue',
      text: 'Look the account up in Active Directory.',
      when: Object.freeze({ match: 'all', reads: Object.freeze(['ad/user/svc-backup']) }),
      ask: Object.freeze({
        questions: Object.freeze([
          q({
            id: 'what',
            prompt: 'What kind of account is svc-backup?',
            options: Object.freeze([opt('service', 'A service account for a scheduled job'), opt('person', "A member of staff's own account"), opt('admin', 'A Domain Admin')]),
            answer: Object.freeze({ fixed: Object.freeze(['service']) }),
          }),
          q({
            id: 'why',
            prompt: 'What made its password guessable?',
            options: Object.freeze([
              opt('stale', 'It was set in 2019, never expires, and nobody watches the account'),
              opt('mfa', 'Multi-factor sign-in was turned on'),
              opt('nothing', 'Nothing: the guess was luck'),
            ]),
            answer: Object.freeze({ fixed: Object.freeze(['stale']) }),
          }),
        ]),
      }),
      hints: Object.freeze([
        'Accounts that nobody signs in to by hand are the ones nobody notices.',
        'Get-ADUser shows an account; -Properties adds PasswordLastSet, PasswordNeverExpires and Description.',
        'In PowerShell: Get-ADUser svc-backup -Properties *, then answer in Tickets.',
      ]),
    }),
    Object.freeze({
      id: 'preserve',
      act: 'blue',
      text: 'Before changing anything, export the Security log into an evidence folder.',
      when: Object.freeze({
        match: 'all',
        preserved: Object.freeze({
          dir: 'Users/{user}/evidence',
          holds: Object.freeze([
            Object.freeze({ vm: 'dc01', kind: 'kerb-fail' }),
            Object.freeze({ vm: 'dc01', kind: 'kerb-ok' }),
            Object.freeze({ vm: 'dc01', kind: 'logon-net' }),
          ]),
        }),
      }),
      hints: Object.freeze([
        'Keep the events that show the spray, the hit and the sign-in before you change anything.',
        'Make a folder in your user folder, then export the Security log into it with wevtutil. The log keeps its events, so an export taken later still holds them.',
        'In PowerShell: mkdir evidence, then wevtutil epl Security C:\\Users\\Administrator\\evidence\\security.evtx',
      ]),
    }),
    // The finale: the fixes, checked live on dc01, then the spray replayed.
    Object.freeze({
      id: 'contain',
      act: 'blue',
      text: "Contain svc-backup: reset its password and make it expire.",
      when: Object.freeze({ match: 'all', labStates: Object.freeze({ dc01: Object.freeze({ svcPassword: 'reset', svcExpiry: 'expires' }) }) }),
      hints: Object.freeze([
        'A guessed password stays good until it is changed, and a password that never expires never gets changed.',
        'Set-ADAccountPassword -Reset sets a new one (the lab picks a long random password); Set-ADUser turns off PasswordNeverExpires. On a real network, also give the backup job its new password, or better, move it to a group Managed Service Account.',
        'In PowerShell: Set-ADAccountPassword -Identity svc-backup -Reset, then Set-ADUser -Identity svc-backup -PasswordNeverExpires $false',
      ]),
    }),
    Object.freeze({
      id: 'policy',
      act: 'blue',
      text: 'Raise the bar in the Default Domain Policy, with longer passwords and a lockout threshold, and apply it.',
      // Edited in the GPO and applied to the domain (gpupdate): a change made only on the
      // domain object would be put back at the next refresh.
      when: Object.freeze({ match: 'all', labStates: Object.freeze({ dc01: POLICY }) }),
      hints: Object.freeze([
        'A long minimum length makes seasonal guesses useless; a lockout threshold stops repeated guessing at one account.',
        "The domain's account policy lives in the Default Domain Policy. Set-ADDefaultDomainPasswordPolicy and net accounts only change the domain object, which the next Group Policy refresh puts back. Edit the GPO, then apply it.",
        'Start menu > Group Policy Management: edit the Default Domain Policy, set Minimum password length to 14 and Account lockout threshold to 10 (or fewer). Then in PowerShell: gpupdate /force',
      ]),
    }),
    Object.freeze({
      id: 'replay',
      act: 'blue',
      text: 'Replay the spray from parrot01 and see it find nothing, then answer the closing questions.',
      // The closing questions come last; an early replay is remembered.
      dependsOn: Object.freeze(['preserve', 'contain', 'policy']),
      when: Object.freeze({ match: 'all', seats: Object.freeze(['parrot01']), evidence: Object.freeze(['e-dc01-kerb-fail-after-svc-backup-parrot01']) }),
      ask: Object.freeze({
        questions: Object.freeze([
          q({
            id: 'source',
            prompt: 'Which lab machine was the observed source of the spray?',
            multiple: true,
            options: 'vms',
            answer: Object.freeze({ seatsOf: Object.freeze(['kerb-fail']), field: 'vm' }),
          }),
          q({
            id: 'lockout',
            prompt: 'Would the new lockout threshold alone have stopped this spray?',
            options: Object.freeze([
              opt('no', 'No: one guess per account never reaches a threshold of 10; the reset and the longer passwords stop it'),
              opt('yes', 'Yes: the spray would lock every account it tried'),
            ]),
            answer: Object.freeze({ fixed: Object.freeze(['no']) }),
          }),
          q({
            id: 'actions',
            prompt: 'What did you do? Choose everything you did.',
            multiple: true,
            options: Object.freeze([
              opt('preserved', 'Exported the Security log before changing anything'),
              opt('reset', "Reset svc-backup's password and made it expire"),
              opt('policy', 'Raised the Default Domain Policy to 14-character passwords and a lockout threshold, and applied it'),
              opt('replayed', 'Replayed the spray from parrot01 and saw it fail'),
              opt('disabled', 'Disabled every account in the domain'),
              opt('blocked', 'Blocked parrot01 at dc01\'s firewall'),
            ]),
            answer: Object.freeze({
              fixed: Object.freeze(['preserved', 'reset', 'policy', 'replayed']),
              addIfDenied: Object.freeze({ value: 'blocked', seatOf: Object.freeze(['kerb-fail']) }),
            }),
          }),
          q({
            id: 'shows',
            prompt: 'The replay found nothing. What does that show?',
            options: Object.freeze([
              opt('these', 'This spray no longer works against these accounts'),
              opt('safe', 'No Corp password can ever be guessed'),
              opt('nothing', 'Nothing at all'),
            ]),
            answer: Object.freeze({ fixed: Object.freeze(['these']) }),
          }),
        ]),
      }),
      hints: Object.freeze([
        'Test a fix the same way the attack was made.',
        'On parrot01, run the same spray as in Act 1. If it times out, a firewall rule on dc01 is dropping it: remove it first so the test is real.',
        'On parrot01: drizzle spray dc01.corp.example (and on dc01, if needed: netsh advfirewall firewall delete rule name=all remoteip=198.51.100.10), then answer in Tickets on dc01.',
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
      // The domain password policy: the GPO's values (gpo*) and the domain object's.
      Object.freeze({ id: 'gpoMinLen', vm: 'dc01', states: values(7, 14) }),
      Object.freeze({ id: 'gpoLockThreshold', vm: 'dc01', states: values(0, 50) }),
      Object.freeze({ id: 'minLen', vm: 'dc01', states: values(7, 14) }),
      Object.freeze({ id: 'lockThreshold', vm: 'dc01', states: values(0, 50) }),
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
  // Finished only while every fix still holds.
  completeWhen: Object.freeze({ states: FIXED }),
  reward: Object.freeze({ unlock: 'cam01' }),
  closing: "Resolved: the spray is understood, svc-backup's password is reset and now expires, the domain demands longer passwords and locks out repeated guesses, and the same spray replayed now finds nothing. cam01 is unlocked.",
});
