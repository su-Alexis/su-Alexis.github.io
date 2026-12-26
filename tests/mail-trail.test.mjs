// Gone phishing's trail (#1046, stage 2, December 26, 2026): Corp's mail server mail01,
// the lab resolver's query log on router01, both forwarded to the security desk, the
// mail exchanger lookups, and the mailboxes that follow the trail (features/mail.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { VMS } = await import('../site/assets/js/data/commands.js');
const { SERVICES } = await import('../site/assets/js/data/lab-network.js');
const { bootGuest, runGuest, nodeAt } = await import('../site/assets/js/features/guest-engine.js');
const { EVIDENCE_IDS, evidenceFrom, evidenceLines, evidenceTime, withState, stateOf, forwardedFile } = await import('../site/assets/js/features/scenario.js');
const { mailboxFor, messageSource, hasMailbox } = await import('../site/assets/js/features/mail.js');

function boot(id, scenario = []) {
  const guest = bootGuest(VMS.find((vm) => vm.id === id));
  guest.running = () => true;
  guest.scenario = () => scenario;
  return guest;
}
const texts = (result) => result.lines.map((line) => line.text).join('\n');
const ids = (mailbox, folder) => mailbox.folders.find((entry) => entry.name === folder).messages.map((message) => message.id);
const RED_IP = VMS.find((vm) => vm.id === 'ubuntu-red').ip;

test('mail01 is Corp\'s mail server on corp.example, with mail ports and its own files', () => {
  const mail = VMS.find((vm) => vm.id === 'mail01');
  assert.equal(mail.host, 'mail01.corp.example');
  assert.equal(mail.image, 'ubuntuserver');
  assert.ok(mail.ip.startsWith('198.51.100.'));
  assert.deepEqual(SERVICES.mail01.map((service) => service.port), [22, 25, 80, 443, 587, 993, 4190]);
  // Its own notes and Postfix's blocklist, which the Ubuntu Server image alone lacks.
  const guest = boot('mail01');
  assert.match(texts(runGuest(guest, 'cat ~/notes.txt')), /Corp mail/);
  assert.match(texts(runGuest(guest, 'cat /etc/postfix/sender_access')), /parcel-notice\.test REJECT/);
  assert.equal(nodeAt(boot('web01'), ['etc', 'postfix']), null, "web01 shares the image, not mail01's folders");
});

test('nslookup -type=mx finds Corp\'s mail server and router01 logs the query', () => {
  const red = boot('ubuntu-red');
  const [result] = runGuest(red, 'nslookup -type=mx corp.example').results;
  assert.equal(result.outcome, 'ok');
  assert.equal(result.target, 'router01');
  assert.equal(result.lookup, 'mail01');
  assert.deepEqual(result.evidence, ['e-router01-dns-mx-ubuntu-red']);
  assert.match(texts(runGuest(red, 'nslookup -type=mx corp.example')), /mail exchanger = 10 mail01\.corp\.example\./);
  // Unknown domains are never repeated; other record types are not offered.
  assert.doesNotMatch(texts(runGuest(red, 'nslookup -type=mx secret.example')), /secret/);
  assert.equal(runGuest(red, 'nslookup -type=txt corp.example').results[0].outcome, 'failed');
});

test('the look-alike name resolves to ubuntu-red until router01 runs the sinkhole, then NXDOMAIN', () => {
  const before = runGuest(boot('ubuntu-blue'), 'nslookup login.c0rp.example');
  assert.match(texts(before), new RegExp(`Address: ${RED_IP.replace(/\./g, '\\.')}`));
  assert.equal(before.results[0].lookup, 'ubuntu-red');
  // ws01's click is the lookup that matters: logged as dns-lure from ws01.
  assert.deepEqual(evidenceFrom({ seat: 'ws01', target: 'router01', contact: { service: 'dns', method: 'A', path: 'login.c0rp.example' } }, stateOf('router01', [])), ['e-router01-dns-lure-ws01']);
  const sinkhole = withState([], 'router01', 'dns', 'sinkhole');
  const after = runGuest(boot('ubuntu-blue', sinkhole), 'nslookup login.c0rp.example');
  assert.match(texts(after), /server can't find login\.c0rp\.example: NXDOMAIN/);
  assert.equal(after.results[0].outcome, 'failed');
  assert.equal(after.results[0].reason, 'not-found');
  assert.equal(after.results[0].lookup, undefined, 'the sinkhole names no lab machine');
  assert.deepEqual(after.results[0].evidence, ['e-router01-dns-lure-sinkholed-ubuntu-blue'], 'router01 still logs the query');
});

test("router01's and mail01's logs reach the security desk and match their own copies", () => {
  const trail = ['e-router01-dns-mx-ubuntu-red', 'e-mail01-lure-delivered-ubuntu-red', 'e-router01-dns-lure-ws01', 'e-mail01-imap-login-analyst-ubuntu-red'];
  for (const id of trail) assert.ok(EVIDENCE_IDS.includes(id), id);
  const blue = boot('ubuntu-blue', trail);
  assert.ok(forwardedFile('ubuntu-blue', 'var/log/remote/router01/dnsmasq.log'));
  assert.ok(forwardedFile('ubuntu-blue', 'var/log/remote/mail01/mail.log'));
  const dns = texts(runGuest(blue, 'cat /var/log/remote/router01/dnsmasq.log'));
  assert.equal(dns, texts(runGuest(boot('router01', trail), 'cat /tmp/dnsmasq.log')));
  // The authored earlier queries first, then the trail in the order it happened.
  assert.match(dns, /^Oct 11 08:02:43 dnsmasq\[812\]: query\[A\] mail01\.corp\.example from 198\.51\.100\.20/);
  assert.ok(dns.indexOf('query[MX] corp.example from 198.51.100.31') < dns.indexOf('query[A] login.c0rp.example from 198.51.100.20'));
  const mail = texts(runGuest(blue, 'cat /var/log/remote/mail01/mail.log'));
  assert.equal(mail, texts(runGuest(boot('mail01', trail), 'cat /var/log/mail.log')));
  assert.match(mail, /connect from unknown\[198\.51\.100\.31\]/);
  assert.match(mail, /to=<analyst@corp\.example>.*status=sent/);
  assert.match(mail, /imap-login: Login: user=<analyst>, method=PLAIN, rip=198\.51\.100\.31/);
  // grep reports the forwarded file it read, for Act 2's steps.
  assert.equal(runGuest(blue, 'grep c0rp /var/log/remote/mail01/mail.log').results[0].read, 'var/log/remote/mail01/mail.log');
});

test("the lure's send is delivered, or refused once the sender block is live", () => {
  const send = (state) => evidenceFrom({ seat: 'ubuntu-red', target: 'mail01', contact: { service: 'smtp', action: 'lure' } }, stateOf('mail01', state));
  assert.deepEqual(send([]), ['e-mail01-lure-delivered-ubuntu-red']);
  const blocked = withState([], 'mail01', 'senderBlock', 'on');
  assert.deepEqual(send(blocked), ['e-mail01-lure-rejected-ubuntu-red']);
  const lines = evidenceLines('mail01', 'var/log/mail.log', ['e-mail01-lure-rejected-ubuntu-red']);
  assert.match(lines.join('\n'), /554 5\.7\.1 <it-desk@c0rp\.example>: Sender address rejected: Access denied/);
  // A locked account refuses the stolen login instead of accepting it.
  const login = (state) => evidenceFrom({ seat: 'ubuntu-red', target: 'mail01', contact: { service: 'imap', user: 'analyst' } }, stateOf('mail01', state));
  assert.deepEqual(login([]), ['e-mail01-imap-login-analyst-ubuntu-red']);
  assert.deepEqual(login(withState([], 'mail01', 'account', 'locked')), ['e-mail01-imap-login-refused-analyst-ubuntu-red']);
});

test('mailboxes follow the trail: the lure arrives, the report follows the click, the purge removes the lure', () => {
  assert.ok(hasMailbox('ws01') && hasMailbox('ubuntu-blue'));
  assert.equal(hasMailbox('ubuntu-red'), false);
  assert.equal(mailboxFor('ubuntu-red', []), null);
  assert.deepEqual(ids(mailboxFor('ws01', []), 'Inbox'), ['welcome', 'all-hands']);
  assert.deepEqual(ids(mailboxFor('ubuntu-blue', []), 'Inbox'), []);
  // Delivered: in the inbox, newest first, dated by its log line, from the sender's address.
  const delivered = ['e-router01-dns-mx-ubuntu-red', 'e-mail01-lure-delivered-ubuntu-red'];
  const inbox = mailboxFor('ws01', delivered).folders[0].messages;
  assert.deepEqual(inbox.map((message) => message.id), ['lure', 'welcome', 'all-hands']);
  const lure = inbox[0];
  assert.equal(lure.date, `11 Oct 2026 ${evidenceTime('e-mail01-lure-delivered-ubuntu-red', delivered)} +0000`);
  assert.ok(lure.headers.some((line) => line.includes(`unknown [${RED_IP}]`)));
  assert.ok(lure.headers.some((line) => line.includes('spf=pass')));
  assert.ok(!messageSource(lure).some((line) => /\{(ip|time)/.test(line)), 'every field filled');
  // The click (ws01's lookup): the employee's report arrives on the desk, an hour later.
  const clicked = [...delivered, 'e-router01-dns-lure-ws01'];
  const report = mailboxFor('ubuntu-blue', clicked).folders[0].messages[0];
  assert.equal(report.id, 'report-1046');
  assert.equal(report.attached.id, 'lure');
  const clickTime = evidenceTime('e-router01-dns-lure-ws01', clicked);
  assert.equal(report.date.split(' ')[3].slice(0, 2), String((Number(clickTime.slice(0, 2)) + 1) % 24).padStart(2, '0'));
  assert.ok(messageSource(report).includes('Content-Type: message/rfc822'));
  // A lookup from another seat is not the employee's click.
  assert.deepEqual(ids(mailboxFor('ubuntu-blue', [...delivered, 'e-router01-dns-lure-ubuntu-red']), 'Inbox'), []);
  // Quarantined: gone from ws01, still attached to the report on the desk.
  const purged = withState(clicked, 'mail01', 'lure', 'quarantined');
  assert.deepEqual(ids(mailboxFor('ws01', purged), 'Inbox'), ['welcome', 'all-hands']);
  assert.equal(mailboxFor('ubuntu-blue', purged).folders[0].messages[0].attached.id, 'lure');
});
