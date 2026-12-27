// Layer 2 Event Viewer (Spray and pray, #1047, December 26, 2026): the Winbows Server
// Event Viewer on the machines that keep an event log (features/winevents.js hasEventLog),
// which today means Corp's domain controller dc01. ui/guest-desktop.js adds it to that
// Winbows desktop only (a Start menu entry next to Server Manager); the window itself comes
// from that file's appWindows. It follows the Mail app's patterns (ui/guest-mail.js).
//
// What it shows is features/winevents.js securityLog(): dc01's authored earlier events
// (data/scenarios/dc01.js log.base) and then the evidence the shared scenario trail has
// recorded on dc01 (ui/lab-progress.js scenarioFlags), newest first. It is the same reader
// as Get-WinEvent in dc01's PowerShell, so both views always agree. It redraws whenever lab
// progress changes, so the red act's spray shows up here as it happens.
//
// The layout is the real MMC snap-in's, in the light classic look Server Manager uses on
// dc01 (the ev-* rules at the end of layer2.css), with the lab's parody vendor names
// ("Macrosoft Winbows security auditing."): the console tree (Event Viewer (Local) >
// Winbows Logs > Security, the only log), the event list (Keywords, Date and Time, Source,
// Event ID, Task Category) over the selected event's details, and the Actions pane, whose
// "Filter Current Log..." opens a field for Event IDs with Apply and Clear.
//
// Mission events (layers/layer2.js passes them to features/mission-engine.js; Spray and
// pray's first blue step waits for 'eventlog/security/4771'):
//   app     'eventvwr'                        each time the app is opened or brought forward
//   opened  'eventlog/security/<id>'          each Event ID in a filter that was applied
//   opened  'eventlog/security/<id>/event'    an event opened in the details pane
// The opened events are sent at most once per ID, and once per event row, for each fresh
// window (raising an open window keeps what was sent), and never by a redraw. Opening the
// app selects nothing, so no event counts as looked at until the visitor picks it.
//
// The Event IDs field is the only thing a visitor types here (doctrine section 5). Its text
// is read only when Apply is pressed, checked by parseEventIds below, and then only the
// validated numbers are used: in the filter, the "Filtered:" line and the mission events.
// The typed text is never stored, logged or rendered anywhere but in the field itself, and
// a bad entry gets one fixed message. Nothing here touches the network or storage
// (doctrine sections 5 and 8); the filter and the selection live in memory for the
// window's life, and every other string is authored text rendered through utils/dom.js.

import { el } from '../utils/dom.js';
import { hasControlChars } from '../utils/validate.js';
import { LIMITS } from '../core/constants.js';
import { hasEventLog, securityLog } from '../features/winevents.js';
import { scenarioFlags, onProgress } from './lab-progress.js';

const APP_ID = 'eventvwr';
const TITLE = 'Event Viewer';
const LOG_NAME = 'Security';

// The provider (a parody of the real one): the Source column shows it with its full stop,
// as the real list does; the details heading and the General tab without.
const PROVIDER = 'Macrosoft Winbows security auditing';
export const EVENT_SOURCE = `${PROVIDER}.`;

// The first placement, in percent of the desktop (appWindows clamps it).
const PLACEMENT = Object.freeze({ x: 5, y: 4, w: 86, h: 84 });

// The event list's columns, as [cell class, heading], in the real Security log's order.
const COLUMNS = Object.freeze([
  // The Security log's first column is Keywords (Audit Success / Audit Failure), as on a
  // real server (realism review, December 27, 2026).
  ['ev-level', 'Keywords'], ['ev-time', 'Date and Time'], ['ev-source', 'Source'], ['ev-id', 'Event ID'], ['ev-task', 'Task Category'],
]);

// The Task Category column: the categories Winbows files these Security events under.
// Anything not listed is "Other" (a later lab adds its event Ids here).
const TASK_CATEGORIES = new Map([
  [4624, 'Logon'],
  [4634, 'Logoff'],
  [4768, 'Kerberos Authentication Service'],
  [4771, 'Kerberos Authentication Service'],
  [4740, 'User Account Management'],
  [4724, 'User Account Management'],
  [4738, 'User Account Management'],
]);
export const taskCategory = (id) => TASK_CATEGORIES.get(id) || 'Other';

// The Event IDs field's own limits (doctrine section 5, "Input hardening"): checked on the
// raw text before anything else, and well under the site's search limit
// (core/constants.js LIMITS.searchLength). The field's maxlength is the same number.
// The filter's limits live with the site's other input limits (core/constants.js).
export const FILTER_LIMITS = Object.freeze({ raw: LIMITS.eventFilterRaw, ids: LIMITS.eventFilterIds, digits: LIMITS.eventFilterDigits });
// The one message for any entry that is not a short list of event IDs. Fixed text: what
// was typed is never repeated back.
export const FILTER_PROBLEM = 'Enter event IDs as numbers separated by commas.';

const REJECT = Object.freeze({ ok: false });
const ID_PART = /^[0-9]{1,5}$/;
const ALLOWED = /^[0-9, ]+$/;
// ASCII spaces only, as the terminal trims (doctrine section 5, "Input normalization
// contract"): other whitespace is not trimmed away, so ALLOWED then rejects it.
const trimSpaces = (text) => text.replace(/^ +| +$/g, '');

// Checks the Event IDs field: raw length first, then control characters, then ASCII-space
// trimming, digits, commas and spaces only, at most FILTER_LIMITS.ids IDs of 1 to 5 digits
// each. Returns { ok: true, ids } (numbers, duplicates dropped, in the order typed; empty
// means all events, as the real field's "<All Event IDs>") or { ok: false } with no reason
// and no copy of the input, so nothing typed can travel further than this function.
export function parseEventIds(raw) {
  if (typeof raw !== 'string' || raw.length > FILTER_LIMITS.raw || hasControlChars(raw)) return REJECT;
  const text = trimSpaces(raw);
  if (text === '') return Object.freeze({ ok: true, ids: Object.freeze([]) });
  if (!ALLOWED.test(text)) return REJECT;
  const parts = text.split(',');
  if (parts.length > FILTER_LIMITS.ids) return REJECT;
  const ids = [];
  for (const part of parts) {
    const digits = trimSpaces(part);
    if (!ID_PART.test(digits)) return REJECT;
    const id = Number(digits);
    if (!ids.includes(id)) ids.push(id);
  }
  return Object.freeze({ ok: true, ids: Object.freeze(ids) });
}

const list = (value) => (Array.isArray(value) ? value : []);

// Returns the function that opens (or raises) the app, or null for a VM without an event
// log, which then never shows the app.
//   load(ids)  the Security log to show right now, newest first, only those event Ids when
//              ids is not empty; the desktop leaves it out (the live log on the shared
//              trail), and tests may pass their own
export function eventViewerApp({ vm, windows, life, onEvent = () => {}, load = (ids = []) => securityLog(vm.id, scenarioFlags(), { ids }) }) {
  if (!vm || !hasEventLog(vm.id)) return null;
  let filter = []; // the validated event Ids being shown (empty: all of them)
  let selected = null; // the event in the details pane, by its row (its own log line)
  let filterOpen = false; // whether "Filter Current Log..." is showing its field
  let problem = false; // whether the last Apply was refused (shows FILTER_PROBLEM)
  // The Event IDs field: one per window, carried from drawing to drawing so a progress
  // redraw never wipes what is being typed. Its text stays inside the field.
  let field = null;
  const sentIds = new Set(); // filter Ids already reported for this window
  const sentEvents = new Set(); // event rows already reported for this window
  let resetList = false;
  let resetDetails = false;
  let controls = new Map(); // stable keys -> this drawing's controls, so a redraw keeps focus
  let body = null;
  let app = null;
  const control = (key, node) => { controls.set(key, node); return node; };
  const eventKey = (event) => `event-${event.row}`;

  // The log right now: every event (for the count), the ones the filter shows, and the
  // selected one. A selection the filter hides, or a mission reset removed, is let go.
  function current() {
    const all = list(load());
    const shown = filter.length ? list(load(filter)) : all;
    const event = shown.find((entry) => entry.row === selected) || null;
    if (!event) selected = null;
    return { total: all.length, shown, event };
  }

  // The Event IDs field. Enter applies, as OK does in the real dialog.
  function makeField() {
    const input = el('input', {
      className: 'ev-filter-input',
      attrs: {
        type: 'text', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false',
        maxlength: String(FILTER_LIMITS.raw), 'aria-label': 'Event IDs, separated by commas',
      },
    });
    // Fixed text on a known-safe property (utils/dom.js has no placeholder attribute).
    input.placeholder = '<All Event IDs>';
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      applyFilter('filter-input');
    });
    return input;
  }

  // Apply: the field's text goes straight to parseEventIds and is not kept. A refusal keeps
  // the filter that was showing and says so with the fixed message; the keyboard goes back
  // to the field. A valid list is drawn first, then each new Id is reported once.
  function applyFilter(focusKey) {
    const result = parseEventIds(field ? field.value : '');
    if (!result.ok) {
      problem = true;
      field?.setAttribute('aria-invalid', 'true');
      redraw('filter-input');
      return;
    }
    problem = false;
    field?.setAttribute('aria-invalid', 'false');
    filter = [...result.ids];
    resetList = true;
    redraw(focusKey);
    for (const id of filter) {
      if (sentIds.has(id)) continue;
      sentIds.add(id);
      onEvent('opened', `eventlog/security/${id}`);
    }
  }

  // Clear (in the filter, or Clear Filter in Actions): every event again, an empty field.
  function clearFilter(focusKey) {
    if (field) {
      field.value = '';
      field.setAttribute('aria-invalid', 'false');
    }
    problem = false;
    resetList = filter.length > 0;
    filter = [];
    redraw(focusKey);
  }

  // An event comes into the details pane: drawn first, then reported once per window.
  function openEvent(event) {
    selected = event.row;
    resetDetails = true;
    redraw(eventKey(event));
    if (sentEvents.has(event.row)) return;
    sentEvents.add(event.row);
    onEvent('opened', `eventlog/security/${event.id}/event`);
  }

  // The console tree: one log, always the one showing. Not interactive (nothing else to pick).
  function treePane() {
    const node = (label, extra, kids = []) => el('li', { className: 'ev-node' }, [
      el('span', { className: `ev-node-label${extra}`, text: label, attrs: extra.includes('is-current') ? { 'aria-current': 'true' } : {} }),
      ...(kids.length ? [el('ul', { className: 'ev-tree-list' }, kids)] : []),
    ]);
    return el('div', { className: 'ev-tree', attrs: { role: 'group', 'aria-label': 'Console tree' } }, [
      el('ul', { className: 'ev-tree-list' }, [
        node('Event Viewer (Local)', ' is-open', [
          node('Winbows Logs', ' is-open', [node(LOG_NAME, ' is-log is-current')]),
        ]),
      ]),
    ]);
  }

  // "Filter Current Log": the Event IDs field, Apply and Clear, a hint, and the fixed message.
  function filterPanel() {
    const apply = control('filter-apply', el('button', { className: 'ev-button', text: 'Apply' }));
    apply.addEventListener('click', () => applyFilter('filter-apply'));
    const clear = control('filter-clear', el('button', { className: 'ev-button', text: 'Clear' }));
    clear.addEventListener('click', () => clearFilter('filter-clear'));
    control('filter-input', field);
    return el('div', { className: 'ev-filter', attrs: { role: 'group', 'aria-label': 'Filter Current Log' } }, [
      el('p', { className: 'ev-filter-title', text: 'Filter Current Log' }),
      el('div', { className: 'ev-filter-row' }, [
        el('span', { className: 'ev-filter-label', text: 'Event IDs:', attrs: { 'aria-hidden': 'true' } }),
        field,
        apply,
        clear,
      ]),
      el('p', { className: 'ev-filter-help', text: 'Enter ID numbers separated by commas. For example 4624, 4771' }),
      el('p', { className: 'ev-problem', text: problem ? FILTER_PROBLEM : '', attrs: { role: 'alert' } }),
    ]);
  }

  // The event list: a header row, then one row button per event (newest first). The arrow
  // keys, Home and End move between rows; Enter or Space opens one.
  function listPane(shown, event) {
    const rows = shown.map((entry) => {
      const picked = event !== null && entry.row === event.row;
      const category = taskCategory(entry.id);
      const row = control(eventKey(entry), el('button', {
        className: `ev-row${picked ? ' is-picked' : ''}`,
        attrs: { 'aria-pressed': String(picked), 'aria-label': `${entry.keywords}. ${entry.time}. Event ${entry.id}, ${category}.` },
      }, [
        el('span', { className: 'ev-cell ev-level', text: entry.keywords }),
        el('span', { className: 'ev-cell ev-time', text: entry.time }),
        el('span', { className: 'ev-cell ev-source', text: EVENT_SOURCE }),
        el('span', { className: 'ev-cell ev-id', text: String(entry.id) }),
        el('span', { className: 'ev-cell ev-task', text: category }),
      ]));
      row.addEventListener('click', () => {
        if (picked) return; // already in the details pane: nothing new to open
        openEvent(entry);
      });
      return row;
    });
    const pane = el('div', { className: 'ev-list', attrs: { role: 'group', 'aria-label': `${LOG_NAME} events` } }, [
      // The column headings carry the cells' classes, so a narrow window hides both together.
      el('div', { className: 'ev-columns', attrs: { 'aria-hidden': 'true' } }, COLUMNS.map(([cls, text]) => el('span', { className: `ev-cell ${cls}`, text }))),
      ...(rows.length ? rows : [el('p', { className: 'ev-empty', text: filter.length ? 'No events match the current filter.' : 'There are no items to show in this view.' })]),
    ]);
    pane.addEventListener('keydown', (press) => {
      const at = rows.indexOf(document.activeElement);
      if (at === -1) return;
      const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 }[press.key];
      if (next === undefined) return;
      press.preventDefault();
      rows[Math.max(0, Math.min(rows.length - 1, next))].focus();
    });
    return pane;
  }

  // The details pane (the General tab): the heading, the message, its fields as
  // "Name: value" rows, then the event's properties.
  function detailsPane(event) {
    const pane = control('details', el('section', { className: 'ev-details', attrs: { 'aria-label': 'Event details', tabindex: '0' } }));
    if (!event) {
      pane.append(el('p', { className: 'ev-empty', text: 'Select an event to see its details.' }));
      return pane;
    }
    const pair = (className, name, value) => el('p', { className }, [
      el('span', { className: 'ev-field-name', text: `${name}:` }),
      el('span', { className: 'ev-field-value', text: value }),
    ]);
    pane.append(
      el('p', { className: 'ev-details-title', text: `Event ${event.id}, ${PROVIDER}` }),
      el('div', { className: 'ev-tabs', attrs: { 'aria-hidden': 'true' } }, [el('span', { className: 'ev-tab is-current', text: 'General' })]),
      el('div', { className: 'ev-general' }, [
        el('p', { className: 'ev-message', text: event.message }),
        el('div', { className: 'ev-fields' }, list(event.fields).map((entry) => pair('ev-field', entry.name, entry.value))),
        el('div', { className: 'ev-props' }, [
          pair('ev-prop', 'Log Name', LOG_NAME),
          pair('ev-prop', 'Source', PROVIDER),
          pair('ev-prop', 'Logged', event.time),
          pair('ev-prop', 'Event ID', String(event.id)),
          pair('ev-prop', 'Task Category', taskCategory(event.id)),
          pair('ev-prop', 'Level', event.level),
          pair('ev-prop', 'Keywords', event.keywords),
          pair('ev-prop', 'Computer', vm.host || vm.id),
        ]),
      ]),
    );
    return pane;
  }

  // The Actions pane: "Filter Current Log..." and, while a filter applies, "Clear Filter".
  // The other entries are the real pane's labels, shown for its shape and not clickable.
  function actionsPane(event) {
    const toggle = control('filter-toggle', el('button', {
      className: 'ev-action', text: 'Filter Current Log...', attrs: { 'aria-expanded': String(filterOpen) },
    }));
    toggle.addEventListener('click', () => {
      filterOpen = !filterOpen;
      if (!filterOpen) problem = false;
      redraw(filterOpen ? 'filter-input' : 'filter-toggle');
    });
    const items = [toggle];
    if (filter.length) {
      const clear = control('clear-filter', el('button', { className: 'ev-action', text: 'Clear Filter' }));
      clear.addEventListener('click', () => clearFilter('filter-toggle'));
      items.push(clear);
    }
    const label = (text) => el('p', { className: 'ev-action is-static', text });
    return el('div', { className: 'ev-actions', attrs: { role: 'group', 'aria-label': 'Actions' } }, [
      el('p', { className: 'ev-actions-title', text: 'Actions' }),
      el('p', { className: 'ev-actions-section', text: LOG_NAME }),
      label('Open Saved Log...'),
      label('Create Custom View...'),
      ...items,
      label('Properties'),
      label('Find...'),
      label('Refresh'),
      label('Help'),
      ...(event ? [
        el('p', { className: 'ev-actions-section', text: `Event ${event.id}, ${PROVIDER}` }),
        label('Event Properties'),
        label('Copy'),
      ] : []),
    ]);
  }

  function viewerBody() {
    controls = new Map();
    const { total, shown, event } = current();
    const center = el('div', { className: 'ev-center' }, [
      el('div', { className: 'ev-head' }, [
        el('p', { className: 'ev-count' }, [
          el('span', { className: 'ev-log-name', text: LOG_NAME }),
          el('span', { className: 'ev-total', text: `Number of events: ${total}` }),
        ]),
        // Only validated numbers ever reach this line.
        ...(filter.length ? [el('p', { className: 'ev-filtered', text: `Filtered: Log: ${LOG_NAME}; Event IDs: ${filter.join(', ')}. Number of events: ${shown.length}` })] : []),
      ]),
      ...(filterOpen ? [filterPanel()] : []),
      listPane(shown, event),
      detailsPane(event),
    ]);
    return el('div', { className: 'ev' }, [
      // The snap-in's menu bar, for its look only.
      el('div', { className: 'ev-menubar', attrs: { 'aria-hidden': 'true' } }, ['File', 'Action', 'View', 'Help'].map((text) => el('span', { text }))),
      el('div', { className: 'ev-main' }, [treePane(), center, actionsPane(event)]),
    ]);
  }

  // Redraws in place: keeps the window where it is (never raised over the terminal), the
  // panes' scroll, and the keyboard on the same control (by key), like Mail and Tickets.
  // The Event IDs field is the same element in every drawing, so its text and caret stay.
  // focusKey: the control to focus after a click (the clicked one, or where it leads).
  function redraw(focusKey) {
    if (!app || !windows.isOpen(APP_ID)) return;
    const focused = typeof focusKey === 'string' ? focusKey : [...controls].find(([, node]) => node === document.activeElement)?.[0];
    const caret = focused === 'filter-input' && field && document.activeElement === field ? [field.selectionStart, field.selectionEnd] : null;
    const listScroll = resetList ? 0 : body?.querySelector('.ev-list')?.scrollTop || 0;
    const detailScroll = resetDetails ? 0 : body?.querySelector('.ev-details')?.scrollTop || 0;
    const outerScroll = body?.scrollTop || 0;
    resetList = false;
    resetDetails = false;
    body = viewerBody();
    windows.retitle(app, TITLE, body);
    const pane = body.querySelector('.ev-list');
    const details = body.querySelector('.ev-details');
    if (pane) pane.scrollTop = listScroll;
    if (details) details.scrollTop = detailScroll;
    body.scrollTop = outerScroll;
    if (!focused) return;
    const next = controls.get(focused);
    (next && !next.disabled ? next : details)?.focus({ preventScroll: typeof focusKey !== 'string' });
    if (caret && next === field && Number.isInteger(caret[0]) && typeof field.setSelectionRange === 'function') field.setSelectionRange(caret[0], caret[1]);
  }

  function openViewer() {
    if (windows.isOpen(APP_ID)) {
      // Already open: bring it forward and catch up with anything logged meanwhile.
      app = windows.open(APP_ID);
      redraw();
    } else {
      // A fresh window: the whole log, nothing selected or filtered, a new empty field, and
      // nothing reported yet.
      filter = [];
      selected = null;
      filterOpen = false;
      problem = false;
      field = makeField();
      sentIds.clear();
      sentEvents.clear();
      resetList = false;
      resetDetails = false;
      body = viewerBody();
      app = windows.open(APP_ID, TITLE, body, PLACEMENT);
      (body.querySelector('.ev-row') || controls.get('filter-toggle'))?.focus();
    }
    onEvent('app', APP_ID);
  }

  // New evidence, a mission reset: the shared lab state changed. Released when the desktop goes.
  life.onDestroy(onProgress(redraw));
  return openViewer;
}
