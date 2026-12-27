// Layer 2: the Winbows event logs (Spray and pray, #1047, December 26, 2026). Pure: no DOM,
// no storage, so Node tests cover it. One reader for every view of a scenario machine's
// Security log, so they always agree: Get-WinEvent and wevtutil in dc01's PowerShell
// (features/guest-engine.js) and the Event Viewer app (ui/guest-desktop.js).
//
// A log is a scenario's `log` (data/scenarios/dc01.js): its authored earlier events, then
// the evidence the shared trail has recorded on that machine (features/scenario.js), in
// the order it happened. Each line is a Get-WinEvent table row; this reads it back into
// { time, id, level, message, fields } so a view can filter by event Id and show an
// event's details. Nothing typed by a visitor is ever part of an event.

import { SCENARIOS } from '../data/scenarios/index.js';
import { evidenceLines } from './scenario.js';

const ROW = /^(\d\d\/\d\d\/\d{4}) (\d\d):(\d\d:\d\d)\s+(\d{4}) (\w+)\s+(.+)$/;
const list = (value) => (Array.isArray(value) ? value : []);
// The Security log's events are audits (realism review, December 27, 2026): Event Viewer's
// first column there is Keywords, Audit Success or Audit Failure, and Get-EventLog's
// EntryType is SuccessAudit or FailureAudit. These Ids are the failures.
const AUDIT_FAILURES = Object.freeze([4625, 4771, 4776]);
// "10/11/2026" and "09:41:02" -> "10/11/2026 9:41:02 AM", as an en-US server shows times.
function clock(date, hour, rest) {
  const h = Number(hour);
  return `${date} ${((h + 11) % 12) + 1}:${rest} ${h < 12 ? 'AM' : 'PM'}`;
}

// The machines that keep a Winbows event log (a scenario with a log).
export const hasEventLog = (vmId) => SCENARIOS.some((scenario) => scenario.vm === vmId && scenario.log);

// One row read back: the message's "Name: value" pairs become fields (Account Name,
// Client Address, Failure Code and so on), for Event Viewer's details pane. time is shown
// in the 12-hour form; the row itself stays as logged (evidence copies compare rows).
function parse(row) {
  const match = ROW.exec(row);
  if (!match) return null;
  const [, date, hour, rest, id, level, text] = match;
  const time = clock(date, hour, rest);
  const keywords = AUDIT_FAILURES.includes(Number(id)) ? 'Audit Failure' : 'Audit Success';
  const parts = text.split(/ {2,}/);
  const fields = parts.slice(1).map((part) => {
    const at = part.indexOf(': ');
    return at > 0 ? Object.freeze({ name: part.slice(0, at), value: part.slice(at + 2) }) : null;
  }).filter(Boolean);
  // The message's first sentence, and the first field when it shares that part.
  const head = parts[0];
  const split = head.indexOf('. ');
  const message = split > 0 ? head.slice(0, split + 1) : head;
  const lead = split > 0 ? head.slice(split + 2) : '';
  const leadAt = lead.indexOf(': ');
  if (leadAt > 0) fields.unshift(Object.freeze({ name: lead.slice(0, leadAt), value: lead.slice(leadAt + 2) }));
  return Object.freeze({ time, id: Number(id), level, keywords, message, fields: Object.freeze(fields), row });
}

// A machine's Security log, newest first, as Get-WinEvent and Event Viewer list it:
// [{ time, id, level, keywords, message, fields, row }]. ids: only these event Ids (all
// when empty).
export function securityLog(vmId, flags, { ids = [] } = {}) {
  const scenario = SCENARIOS.find((entry) => entry.vm === vmId && entry.log);
  if (!scenario) return [];
  const rows = [...scenario.log.base, ...evidenceLines(vmId, scenario.log.file, list(flags))]
    .flatMap((line) => line.split('\n'));
  const wanted = list(ids).filter((id) => Number.isInteger(id));
  return rows.map(parse).filter((event) => event && (!wanted.length || wanted.includes(event.id))).reverse();
}

// Get-WinEvent's table for those events (the header, then one row each), or its own
// message when none match. ProviderName is the parody vendor's, as everywhere in the lab.
export function eventTable(events) {
  if (!events.length) return ['Get-WinEvent : No events were found that match the specified selection criteria.'];
  return [
    ' ',
    '   ProviderName: Macrosoft-Winbows-Security-Auditing',
    ' ',
    'TimeCreated                     Id LevelDisplayName Message',
    '-----------                     -- ---------------- -------',
    // Real PowerShell shows only the message's first line here (| Format-List shows the
    // rest); the lab adds the key fields on the row, since its shell takes no pipes.
    ...events.map((event) => `${event.time.padEnd(27)} ${String(event.id).padStart(6)} ${event.level.padEnd(16)} ${event.message}${event.fields.length ? ` ${event.fields.map((field) => `${field.name}: ${field.value}`).join('  ')}` : ''}`),
    ' ',
  ];
}
