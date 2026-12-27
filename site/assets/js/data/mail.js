// Layer 2 mail (Gone phishing, #1046, December 26, 2026): the mailboxes the Mail app shows
// and the messages in them. Read only by features/mail.js, which decides which messages
// show right now and fills in their times and addresses from the shared scenario trail.
//
// Authored and fictional: Corp is corp.example, the look-alike sender c0rp.example is a
// reserved name too, and every address comes from the lab plan (doctrine section 3).
// Nothing here is sent or received: a "delivered" message is one whose log line exists.
//
// A mailbox: { vm, address, name, folders: [names, first is the inbox] }.
// A message: { id, vm, folder, from, to, date, subject, body: [lines], headers: [lines],
//   show?, attached? }
//   headers  the message's raw header lines, as "Show original" prints them over the body
//   show     { after: { vm, kind, seat? }, until?: { vm, fixture, state } }: the message is
//            there once that evidence kind has been logged on that machine (from that seat,
//            if given), and gone once that fixture is in that state (a purge)
//   attached the id of a message carried inside this one (a forwarded original)
// Fields {ip} and {time} come from the `after` evidence (the seat's address, its log
// time); {time+1h} is an hour after it. Messages without `show` are always there.

const LURE_SUBJECT = 'Action required: confirm your mailbox before 12:00';

export const MAILBOXES = Object.freeze([
  Object.freeze({ vm: 'ws01', address: 'analyst@corp.example', name: 'analyst', folders: Object.freeze(['Inbox', 'Sent', 'Junk']) }),
  Object.freeze({ vm: 'ubuntu-blue', address: 'report-phish@corp.example', name: 'Phishing reports', folders: Object.freeze(['Inbox', 'Handled']) }),
]);

export const MESSAGES = Object.freeze([
  // ---------- ws01: the employee's own mail ----------
  Object.freeze({
    id: 'welcome',
    vm: 'ws01',
    folder: 'Inbox',
    from: 'Lab Ops <labops@corp.example>',
    to: 'analyst@corp.example',
    date: '10 Oct 2026 16:40:12 +0000',
    subject: 'ws01 baseline accepted (#1042)',
    body: Object.freeze([
      'Hi,',
      '',
      'Thanks for the baseline of ws01. The health checks and the process review are on file,',
      'so ws01 is cleared to join the lab network.',
      '',
      'Reminder: IT will never ask for your password by email or on a web page. If something',
      'asks, forward it to report-phish@corp.example.',
      '',
      'Lab Ops',
    ]),
    headers: Object.freeze([
      'Return-Path: <labops@corp.example>',
      'Delivered-To: analyst@corp.example',
      'Received: by mail01.corp.example (Postfix, from userid 1002)',
      '        id 2C81A0F3; 10 Oct 2026 16:40:12 +0000',
      'Authentication-Results: mail01.corp.example;',
      '        spf=pass smtp.mailfrom=labops@corp.example;',
      '        dkim=pass header.d=corp.example;',
      '        dmarc=pass header.from=corp.example',
      'From: Lab Ops <labops@corp.example>',
      'To: <analyst@corp.example>',
      'Subject: ws01 baseline accepted (#1042)',
      'Date: 10 Oct 2026 16:40:12 +0000',
      'Message-ID: <20261010164012.2C81A0F3@corp.example>',
      'Content-Type: text/plain; charset=utf-8',
    ]),
  }),
  Object.freeze({
    id: 'all-hands',
    vm: 'ws01',
    folder: 'Inbox',
    from: 'Corp Communications <comms@corp.example>',
    to: 'all-staff@corp.example',
    date: '10 Oct 2026 09:05:41 +0000',
    subject: 'Monday all-hands moves to 10:30',
    body: Object.freeze([
      'Hello everyone,',
      '',
      "Monday's all-hands starts at 10:30 instead of 10:00, same room and same call link.",
      '',
      'Corp Communications',
    ]),
    headers: Object.freeze([
      'Return-Path: <comms@corp.example>',
      'Delivered-To: analyst@corp.example',
      'Received: by mail01.corp.example (Postfix, from userid 1001)',
      '        id 1B07C2D4; 10 Oct 2026 09:05:41 +0000',
      'Authentication-Results: mail01.corp.example;',
      '        spf=pass smtp.mailfrom=comms@corp.example;',
      '        dkim=pass header.d=corp.example;',
      '        dmarc=pass header.from=corp.example',
      'From: Corp Communications <comms@corp.example>',
      'To: <all-staff@corp.example>',
      'Subject: Monday all-hands moves to 10:30',
      'Date: 10 Oct 2026 09:05:41 +0000',
      'Message-ID: <20261010090541.1B07C2D4@corp.example>',
      'Content-Type: text/plain; charset=utf-8',
    ]),
  }),
  // The lure (Act 1, PH-R4): in the inbox once mail01 has logged its delivery, and gone
  // once the blue team moves it to quarantine (Act 2's purge).
  Object.freeze({
    id: 'lure',
    vm: 'ws01',
    folder: 'Inbox',
    from: 'Corp IT Service Desk <it-desk@c0rp.example>',
    to: 'analyst@corp.example',
    date: '11 Oct 2026 {time} +0000',
    subject: LURE_SUBJECT,
    body: Object.freeze([
      'Hello,',
      '',
      "As part of this week's mailbox migration, every Corp account must be confirmed before",
      '12:00 today. Mailboxes that are not confirmed will be suspended, and messages received',
      'after the migration may be lost.',
      '',
      'Confirm your mailbox here:',
      'https://login.c0rp.example/corp/confirm',
      '',
      'It takes less than a minute. Thank you for your cooperation.',
      '',
      'Corp IT Service Desk',
    ]),
    headers: Object.freeze([
      'Return-Path: <it-desk@c0rp.example>',
      'Delivered-To: analyst@corp.example',
      'Received: from mail.c0rp.example (unknown [{ip}])',
      '        by mail01.corp.example (Postfix) with ESMTPS id 4F2A91C0',
      '        for <analyst@corp.example>; 11 Oct 2026 {time} +0000',
      // policyd-spf prepends this as it checks (the same line mail.log shows).
      'Received-SPF: Pass (mailfrom) identity=mailfrom; client-ip={ip}; helo=mail.c0rp.example;',
      '        envelope-from=<it-desk@c0rp.example>; receiver=<analyst@corp.example>',
      'Authentication-Results: mail01.corp.example;',
      "        spf=pass (c0rp.example: {ip} is authorized to use 'it-desk@c0rp.example') smtp.mailfrom=it-desk@c0rp.example;",
      '        dkim=none (message not signed);',
      '        dmarc=none (no policy published for c0rp.example) header.from=c0rp.example',
      'From: Corp IT Service Desk <it-desk@c0rp.example>',
      'Reply-To: <it-desk@c0rp.example>',
      'To: <analyst@corp.example>',
      `Subject: ${LURE_SUBJECT}`,
      'Date: 11 Oct 2026 {time} +0000',
      'Message-ID: <20261011.4F2A91C0@c0rp.example>',
      'X-Mailer: hookline 2.4 (simulated)',
      'Content-Type: text/plain; charset=utf-8',
    ]),
    show: Object.freeze({
      after: Object.freeze({ vm: 'mail01', kind: 'lure-delivered' }),
      until: Object.freeze({ vm: 'mail01', fixture: 'lure', state: 'quarantined' }),
    }),
  }),

  // ---------- ubuntu-blue: the phishing-report mailbox ----------
  Object.freeze({
    id: 'report-parcel',
    vm: 'ubuntu-blue',
    folder: 'Handled',
    from: 'Corp Finance <finance@corp.example>',
    to: 'report-phish@corp.example',
    date: '6 Oct 2026 11:22:09 +0000',
    subject: 'FW: Your parcel could not be delivered',
    body: Object.freeze([
      'Not expecting a parcel, and the link goes somewhere odd. Forwarding as asked.',
      '',
      'Handled 6 Oct: sender domain blocked, message purged from 3 mailboxes, no clicks seen.',
    ]),
    headers: Object.freeze([
      'From: Corp Finance <finance@corp.example>',
      'To: <report-phish@corp.example>',
      'Subject: FW: Your parcel could not be delivered',
      'Date: 6 Oct 2026 11:22:09 +0000',
      'Message-ID: <20261006112209.5D19E0A8@corp.example>',
      'Content-Type: text/plain; charset=utf-8',
    ]),
  }),
  Object.freeze({
    id: 'report-allhands',
    vm: 'ubuntu-blue',
    folder: 'Handled',
    from: 'analyst <analyst@corp.example>',
    to: 'report-phish@corp.example',
    date: '10 Oct 2026 09:31:18 +0000',
    subject: 'FW: Monday all-hands moves to 10:30',
    body: Object.freeze([
      'Is this one real? Better safe than sorry.',
      '',
      'Handled 10 Oct: genuine. Sent from comms@corp.example through mail01, SPF, DKIM and DMARC',
      'all pass for corp.example. Thanked the reporter: reporting it was the right call.',
    ]),
    headers: Object.freeze([
      'From: analyst <analyst@corp.example>',
      'To: <report-phish@corp.example>',
      'Subject: FW: Monday all-hands moves to 10:30',
      'Date: 10 Oct 2026 09:31:18 +0000',
      'Message-ID: <20261010093118.6E2AF1B9@corp.example>',
      'Content-Type: text/plain; charset=utf-8',
    ]),
  }),
  // The employee's report (Act 2): an hour after the click, with the lure attached as it
  // arrived (its headers intact), so the desk can read the original.
  Object.freeze({
    id: 'report-1046',
    vm: 'ubuntu-blue',
    folder: 'Inbox',
    from: 'analyst <analyst@corp.example>',
    to: 'report-phish@corp.example',
    date: '11 Oct 2026 {time+1h} +0000',
    subject: `FW: ${LURE_SUBJECT}`,
    body: Object.freeze([
      'Hi security team,',
      '',
      'I got the message below this morning and clicked the link. It asked me to sign in, so I',
      'did, and then it just went to the normal Corp page. I think I typed my password into',
      "something. Sorry! The original is attached. I haven't done anything else on ws01.",
      '',
      'analyst (ws01)',
    ]),
    headers: Object.freeze([
      'Return-Path: <analyst@corp.example>',
      'Delivered-To: report-phish@corp.example',
      'Received: from ws01.lab.example (ws01.lab.example [198.51.100.20])',
      '        by mail01.corp.example (Postfix) with ESMTPSA id 7A3B55E1',
      '        for <report-phish@corp.example>; 11 Oct 2026 {time+1h} +0000',
      'From: analyst <analyst@corp.example>',
      'To: <report-phish@corp.example>',
      `Subject: FW: ${LURE_SUBJECT}`,
      'Date: 11 Oct 2026 {time+1h} +0000',
      'Message-ID: <20261011.7A3B55E1@corp.example>',
      'Content-Type: multipart/mixed; boundary="lab-1046"',
    ]),
    attached: 'lure',
    show: Object.freeze({ after: Object.freeze({ vm: 'router01', kind: 'dns-lure', seat: 'ws01' }) }),
  }),
]);
