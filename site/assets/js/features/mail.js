// Layer 2 mail (Gone phishing, #1046, December 26, 2026): which messages each mailbox
// holds right now. Pure: no DOM, no storage, so Node tests cover it. The Mail app
// (ui/guest-mail.js) shows what mailboxFor() returns; the messages themselves are authored
// data (data/mail.js), and the shared scenario trail (features/scenario.js) decides which
// have arrived or been purged, and fills in their log times and sender addresses.
//
// Nothing is sent or received: a message "arrives" once mail01 has logged its delivery
// (an evidence kind), and leaves once a fixture says it was moved (a purge). Everything
// returned is authored text with only known values filled in; nothing a visitor typed is
// ever part of a message.

import { MAILBOXES, MESSAGES } from '../data/mail.js';
import { VMS } from '../data/commands.js';
import { EVIDENCE, evidenceTime, stateOf } from './scenario.js';

const list = (value) => (Array.isArray(value) ? value : []);
const two = (n) => String(n).padStart(2, '0');

// 'HH:MM:SS' plus one hour, wrapping at midnight.
const hourLater = (time) => {
  const [h, m, s] = time.split(':').map(Number);
  return `${two((h + 1) % 24)}:${two(m)}:${two(s)}`;
};

// The first logged evidence a message waits for, or null: { time, ip }.
function arrival(after, flags) {
  const ids = new Set(list(flags));
  const entry = EVIDENCE.find((item) => item.vm === after.vm && item.kind.id === after.kind
    && (!after.seat || item.seat.id === after.seat) && ids.has(item.id) && evidenceTime(item.id, flags));
  return entry ? { time: evidenceTime(entry.id, flags), ip: entry.seat.ip } : null;
}

const fill = (text, fields) => text.replace(/\{(ip|time|time\+1h)\}/g, (match, name) => fields[name] || match);

// One message as the Mail app shows it, or null when it is not there right now.
// ignoreUntil: an attached copy stays, whatever happened to the original in its mailbox.
function resolve(message, flags, { ignoreUntil = false } = {}) {
  if (!message) return null;
  const show = message.show || null;
  let fields = {};
  if (show && show.after) {
    const at = arrival(show.after, flags);
    if (!at) return null;
    fields = { ip: at.ip, time: at.time, 'time+1h': hourLater(at.time) };
  }
  if (show && show.until && !ignoreUntil && stateOf(show.until.vm, flags)[show.until.fixture] === show.until.state) return null;
  const attached = message.attached ? resolve(MESSAGES.find((entry) => entry.id === message.attached), flags, { ignoreUntil: true }) : null;
  return Object.freeze({
    id: message.id,
    folder: message.folder,
    from: message.from,
    to: message.to,
    date: fill(message.date, fields),
    subject: message.subject,
    body: Object.freeze(message.body.map((line) => fill(line, fields))),
    headers: Object.freeze(message.headers.map((line) => fill(line, fields))),
    attached,
  });
}

// Whether a VM has a mailbox (its desktop then offers the Mail app).
export const hasMailbox = (vmId) => MAILBOXES.some((box) => box.vm === vmId);

// A VM's mailbox right now: { address, name, folders: [{ name, messages }] }, newest
// message first in each folder, or null when it has none. flags: the scenario list.
export function mailboxFor(vmId, flags) {
  const box = MAILBOXES.find((entry) => entry.vm === vmId);
  if (!box || !VMS.some((vm) => vm.id === vmId)) return null;
  const messages = MESSAGES.filter((message) => message.vm === vmId).map((message) => resolve(message, flags)).filter(Boolean);
  // Dates are "D Mon YYYY HH:MM:SS +0000" in one month, so day then time orders them.
  const when = (message) => {
    const [day, , , time] = message.date.split(' ');
    return `${two(Number(day))} ${time}`;
  };
  return Object.freeze({
    address: box.address,
    name: box.name,
    folders: Object.freeze(box.folders.map((name) => Object.freeze({
      name,
      messages: Object.freeze(messages.filter((message) => message.folder === name).sort((a, b) => (when(a) < when(b) ? 1 : -1))),
    }))),
  });
}

// "Show original": a message as its raw source reads, headers, a blank line, then the
// body; an attached original follows as the forwarded part, with its own headers.
export function messageSource(message) {
  if (!message) return [];
  if (!message.attached) return [...message.headers, '', ...message.body];
  // A forward with its original attached: a two-part message (its boundary is the one its
  // Content-Type header names).
  return [
    ...message.headers, '',
    '--lab-1046', 'Content-Type: text/plain; charset=utf-8', '', ...message.body, '',
    '--lab-1046', 'Content-Type: message/rfc822', 'Content-Disposition: attachment', '', ...messageSource(message.attached),
    '--lab-1046--',
  ];
}
