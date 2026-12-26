// Scenario: mail01's shared state (Gone phishing, #1046, December 26, 2026). What reached
// Corp's mail server from the other lab machines: the red act's lure arriving (or being
// refused once the sender is blocked), and the stolen mailbox being used. The blue act
// reads it back in mail01's mail log, forwarded to the security desk (ubuntu-blue).
//
// Read only by features/scenario.js, which turns each kind into fixed evidence IDs
// (e-mail01-<kind>[-<account>]-<seat>) and draws its lines after the log's own authored
// lines (data/missions/phish-1.js content.files: mail01's earlier traffic). The fixtures
// named in `state` are phish-1's (content.fixtures). Fields as in data/scenarios/web01.js:
// service, action, accounts ('existing': mail01 has the account), state, file, line;
// {time} {ip} {user} are filled in. Authored and fictional throughout (doctrine section 3):
// the lines follow the formats these mail daemons really write, so the blue act reads a
// believable log, but every host, address and message is the lab's own.

const MAIL_LOG = 'var/log/mail.log';

export const MAIL01 = Object.freeze({
  vm: 'mail01',
  // The mailboxes mail01 has (Dovecot authenticates them as system users).
  accounts: Object.freeze(['analyst', 'admin', 'root']),
  // Postfix and Dovecot log to mail.log, which mail01 forwards to the security desk the
  // way web01 forwards its logs (rsyslog): /var/log/remote/mail01/mail.log on ubuntu-blue.
  forward: Object.freeze({
    to: 'ubuntu-blue',
    dir: 'var/log/remote/mail01',
    files: Object.freeze([MAIL_LOG]),
  }),
  kinds: Object.freeze([
    // PH-R4: the lure is accepted and delivered to the employee's inbox. No PTR record
    // matches the sender, so Postfix names it unknown[address]; SPF passes because the
    // look-alike domain authorizes its own server (a pass proves only who owns the domain).
    Object.freeze({
      id: 'lure-delivered', service: 'smtp', action: 'lure', state: Object.freeze({ senderBlock: 'off' }),
      file: MAIL_LOG,
      line: [
        'Oct 11 {time} mail01 postfix/smtpd[3310]: connect from unknown[{ip}]',
        'Oct 11 {time} mail01 policyd-spf[3312]: prepend Received-SPF: Pass (mailfrom) identity=mailfrom; client-ip={ip}; helo=mail.c0rp.example; envelope-from=<it-desk@c0rp.example>; receiver=<analyst@corp.example>',
        'Oct 11 {time} mail01 postfix/smtpd[3310]: 4F2A91C0: client=unknown[{ip}]',
        'Oct 11 {time} mail01 postfix/cleanup[3313]: 4F2A91C0: message-id=<20261011.4F2A91C0@c0rp.example>',
        'Oct 11 {time} mail01 postfix/qmgr[1102]: 4F2A91C0: from=<it-desk@c0rp.example>, size=4821, nrcpt=1 (queue active)',
        'Oct 11 {time} mail01 postfix/lmtp[3315]: 4F2A91C0: to=<analyst@corp.example>, relay=mail01.corp.example[private/dovecot-lmtp], delay=0.31, dsn=2.0.0, status=sent (250 2.0.0 <analyst@corp.example> Saved)',
        'Oct 11 {time} mail01 postfix/smtpd[3310]: disconnect from unknown[{ip}] ehlo=2 starttls=1 mail=1 rcpt=1 data=1 quit=1 commands=7',
      ].join('\n'),
    }),
    // The finale's replay: the same send, refused at the door once c0rp.example is in
    // sender_access and the map is rebuilt (postmap).
    Object.freeze({
      id: 'lure-rejected', service: 'smtp', action: 'lure', state: Object.freeze({ senderBlock: 'on' }),
      file: MAIL_LOG,
      line: [
        'Oct 11 {time} mail01 postfix/smtpd[3410]: connect from unknown[{ip}]',
        'Oct 11 {time} mail01 postfix/smtpd[3410]: NOQUEUE: reject: RCPT from unknown[{ip}]: 554 5.7.1 <it-desk@c0rp.example>: Sender address rejected: Access denied; from=<it-desk@c0rp.example> to=<analyst@corp.example> proto=ESMTP helo=<mail.c0rp.example>',
        'Oct 11 {time} mail01 postfix/smtpd[3410]: disconnect from unknown[{ip}] ehlo=2 starttls=1 mail=1 rcpt=0/1 quit=1 commands=5/6',
      ].join('\n'),
    }),
    // PH-R6: the stolen password used from outside the employee's desk.
    Object.freeze({
      id: 'imap-login', service: 'imap', accounts: 'existing', state: Object.freeze({ account: 'active' }),
      file: MAIL_LOG,
      line: 'Oct 11 {time} mail01 dovecot: imap-login: Login: user=<{user}>, method=PLAIN, rip={ip}, lip=198.51.100.45, mpid=4410, TLS, session=<k3Jx9aQ2>',
    }),
    // The finale's replay: the same login, refused once the account is locked.
    Object.freeze({
      id: 'imap-login-refused', service: 'imap', accounts: 'existing', state: Object.freeze({ account: 'locked' }),
      file: MAIL_LOG,
      line: 'Oct 11 {time} mail01 dovecot: imap-login: Disconnected: Connection closed (auth failed, 1 attempts in 2 secs): user=<{user}>, method=PLAIN, rip={ip}, lip=198.51.100.45, TLS',
    }),
    // PH-R6: a mail filter stored and switched on over ManageSieve. The log says that a
    // script was stored, not what it does: `doveadm sieve get` shows that.
    Object.freeze({
      id: 'rule-added', service: 'sieve', action: 'rule-add', accounts: 'existing', state: Object.freeze({ account: 'active' }),
      file: MAIL_LOG,
      line: [
        'Oct 11 {time} mail01 dovecot: managesieve-login: Login: user=<{user}>, method=PLAIN, rip={ip}, lip=198.51.100.45, mpid=4412, TLS, session=<Hq3n0bQ2>',
        'Oct 11 {time} mail01 dovecot: managesieve({user})<4412><Hq3n0bQ2>: sieve: stored script "sync"',
        'Oct 11 {time} mail01 dovecot: managesieve({user})<4412><Hq3n0bQ2>: sieve: activated script "sync"',
        'Oct 11 {time} mail01 dovecot: managesieve({user})<4412><Hq3n0bQ2>: Disconnected: Logged out',
      ].join('\n'),
    }),
  ]),
});
