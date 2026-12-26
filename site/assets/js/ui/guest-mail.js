// Layer 2 mail (Gone phishing, #1046, December 26, 2026): the Mail app on the guest desktops
// that have a mailbox (features/mail.js hasMailbox). It is "Lookout" on the Winbows
// workstation ws01, in the lab's parody style (Winbows, Firecat, Exploredge), and plain
// "Mail" on the Ubuntu desk ubuntu-blue, where the phishing reports land. ui/guest-desktop.js
// adds it to those two desktops only (a Winbows desktop icon and Start menu entry, an
// Ubuntu dock and app grid entry); the window itself comes from that file's appWindows.
//
// What it shows is features/mail.js mailboxFor(): the authored messages (data/mail.js) that
// have arrived on the shared scenario trail (ui/lab-progress.js scenarioFlags). It redraws
// whenever lab progress changes, so the lure turns up in ws01's inbox once mail01 has logged
// its delivery, and leaves again when the blue team purges it. Three panes: the folders with
// their counts, the chosen folder's messages (newest first), and a reading pane with From,
// To, Date and Subject over the plain-text body. "Show original" swaps the body for the raw
// source (messageSource). A forward that carries its original (message.attached) lists it
// under the body; opening it shows it in the reading pane with its own "Show original", and
// Back returns to the forward.
//
// Mission events (layers/layer2.js passes them to features/mission-engine.js):
//   app     'mail'                       each time the app is opened or brought forward
//   opened  'mail/<message id>'          a message opened in the reading pane
//   opened  'mail/<message id>/source'   its original shown
// A message's events are sent once per opening of that message (a click on its row, or on
// "Open attached message"), never by a redraw. Opening the app selects nothing, so no
// message counts as read until the visitor opens it.
//
// Nothing here is real mail: no network, no storage (doctrine sections 5 and 8). Every
// string is authored text rendered through utils/dom.js as text only, nothing a visitor
// types is ever shown, and the selection lives in memory for the desktop's life.

import { el } from '../utils/dom.js';
import { hasMailbox, mailboxFor, messageSource } from '../features/mail.js';
import { scenarioFlags, onProgress } from './lab-progress.js';

const APP_ID = 'mail';

// Each desktop's name for the app and its look (the ml-* rules at the end of layer2.css).
export const MAIL_FLAVORS = Object.freeze({
  winbows: Object.freeze({ title: 'Lookout', className: 'ml is-winbows' }),
  ubuntu: Object.freeze({ title: 'Mail', className: 'ml is-ubuntu' }),
});

// The first placement, in percent of the desktop (appWindows clamps it).
const PLACEMENT = Object.freeze({ x: 8, y: 5, w: 80, h: 82 });

// "Corp IT Service Desk <it-desk@c0rp.example>" -> "Corp IT Service Desk". The message list
// shows the name; the reading pane shows the whole From line, look-alike domain and all.
export function senderName(from) {
  const text = String(from);
  const match = /^(.+?)\s*<[^<>]*>$/.exec(text);
  return match ? match[1] : text;
}

// "11 Oct 2026 09:14:03 +0000" -> "11 Oct 09:14" for the message list; anything else as is.
export function shortDate(date) {
  const text = String(date);
  const [day, month, , time] = text.split(' ');
  return day && month && /^\d\d:\d\d/.test(time || '') ? `${day} ${month} ${time.slice(0, 5)}` : text;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Returns the function that opens (or raises) the app, or null for a VM without a mailbox,
// which then never shows the app.
//   flavor  'winbows' (Lookout) or 'ubuntu' (Mail)
//   load    the mailbox to show right now; the desktops leave it out (the live mailbox), and
//           tests pass their own (an attached message cannot arrive through lab state yet)
export function mailApp({ vm, windows, life, onEvent = () => {}, flavor = 'winbows', load = () => mailboxFor(vm.id, scenarioFlags()) }) {
  if (!vm || !hasMailbox(vm.id)) return null;
  const look = MAIL_FLAVORS[flavor] || MAIL_FLAVORS.winbows;
  let folder = null; // the folder showing, by name (the first, the inbox, to begin with)
  // The message in the reading pane: its id as picked from the list, then the id of each
  // attached message opened from it. Back drops the last one.
  let trail = [];
  // One entry per message on the trail for this opening of it: whether its original is
  // showing, and whether that was already reported. Keyed by the trail up to it.
  const views = new Map();
  const read = new Set(); // messages opened while the desktop lasts: no longer bold
  let notice = ''; // why the reading pane emptied itself (its message was purged)
  let resetList = false;
  let resetRead = false;
  let controls = new Map(); // stable keys -> this drawing's controls, so a redraw keeps focus
  let body = null;
  let app = null;
  const control = (key, node) => { controls.set(key, node); return node; };
  const keyOf = (depth) => trail.slice(0, depth + 1).join('>');

  // The mailbox right now, the folder showing, and the trail as messages. A message that has
  // gone (the lure, once purged) empties the reading pane and says so.
  function current() {
    const box = load();
    const folders = box && Array.isArray(box.folders) ? box.folders : [];
    if (!folders.some((entry) => entry.name === folder)) folder = folders.length ? folders[0].name : null;
    const shown = folders.find((entry) => entry.name === folder);
    const messages = shown ? shown.messages : [];
    const chain = [];
    let next = trail.length ? messages.find((message) => message.id === trail[0]) : null;
    while (next && chain.length < trail.length) {
      chain.push(next);
      next = next.attached && next.attached.id === trail[chain.length] ? next.attached : null;
    }
    if (trail.length && !chain.length) {
      notice = 'This message was moved or deleted.';
      views.clear();
    }
    if (chain.length < trail.length) trail = trail.slice(0, chain.length);
    return { box, folders, messages, chain };
  }

  // A message comes into the reading pane (depth 0 from the list, 1 and on as an attached
  // message): a fresh view with its original hidden, drawn first, then reported once.
  function openView(message, depth, focusKey) {
    if (depth === 0) views.clear();
    trail = [...trail.slice(0, depth), message.id];
    views.set(keyOf(depth), { source: false, sent: false });
    read.add(message.id);
    notice = '';
    resetRead = true;
    redraw(focusKey);
    onEvent('opened', `mail/${message.id}`);
  }

  function folderPane(folders) {
    return el('div', { className: 'ml-folders', attrs: { role: 'group', 'aria-label': 'Folders' } }, folders.map((entry) => {
      const picked = entry.name === folder;
      const count = entry.messages.length;
      const button = control(`folder-${entry.name}`, el('button', {
        className: `ml-folder${picked ? ' is-picked' : ''}`,
        attrs: { 'aria-pressed': String(picked), 'aria-label': `${entry.name}, ${plural(count, 'message')}` },
      }, [
        el('span', { className: 'ml-folder-name', text: entry.name }),
        el('span', { className: 'ml-count', text: String(count), attrs: { 'aria-hidden': 'true' } }),
      ]));
      button.addEventListener('click', () => {
        if (picked) return;
        folder = entry.name;
        trail = [];
        views.clear();
        notice = '';
        resetList = true;
        resetRead = true;
        redraw(`folder-${entry.name}`);
      });
      return button;
    }));
  }

  function listPane(messages, chain) {
    const rows = messages.map((message) => {
      const open = chain.length > 0 && chain[0].id === message.id;
      const unread = !read.has(message.id);
      const name = senderName(message.from);
      const when = shortDate(message.date);
      const row = control(`message-${message.id}`, el('button', {
        className: `ml-row${open ? ' is-picked' : ''}${unread ? ' is-unread' : ''}`,
        attrs: { 'aria-pressed': String(open), 'aria-label': `${unread ? 'Unread. ' : ''}From ${name}. ${message.subject}. ${when}` },
      }, [
        el('span', { className: 'ml-from', text: name }),
        el('span', { className: 'ml-date', text: when }),
        el('span', { className: 'ml-subject-line', text: message.subject }),
      ]));
      row.addEventListener('click', () => {
        // Already reading it (not one of its attachments): nothing to open again.
        if (open && chain.length === 1) return;
        openView(message, 0, `message-${message.id}`);
      });
      return row;
    });
    const label = folder ? `${folder} messages` : 'Messages';
    return el('div', { className: 'ml-list', attrs: { role: 'group', 'aria-label': label } }, rows.length
      ? rows
      : [el('p', { className: 'ml-empty', text: folder ? `No messages in ${folder}.` : 'This mailbox has no folders.' })]);
  }

  function readingPane(messages, chain) {
    const pane = control('reading', el('section', { className: 'ml-read', attrs: { 'aria-label': 'Reading pane', tabindex: '0' } }));
    const shown = chain.at(-1);
    if (!shown) {
      pane.append(el('p', { className: 'ml-empty', text: notice || (messages.length ? 'Select a message to read it.' : 'Nothing to read here.') }));
      return pane;
    }
    const depth = chain.length - 1;
    const key = keyOf(depth);
    if (!views.has(key)) views.set(key, { source: false, sent: false });
    const view = views.get(key);
    const tools = [];
    if (depth > 0) {
      const forward = chain[depth - 1];
      const back = control('back', el('button', { className: 'ml-button ml-back', text: 'Back', attrs: { 'aria-label': `Back to ${forward.subject}` } }));
      back.addEventListener('click', () => {
        trail = trail.slice(0, depth);
        resetRead = true;
        redraw('attached');
      });
      tools.push(back);
    }
    const toggle = control('source', el('button', {
      className: 'ml-button ml-source', text: 'Show original', attrs: { 'aria-pressed': String(view.source) },
    }));
    toggle.addEventListener('click', () => {
      view.source = !view.source;
      redraw('source');
      if (view.source && !view.sent) {
        view.sent = true;
        onEvent('opened', `mail/${shown.id}/source`);
      }
    });
    tools.push(toggle);
    const field = (label, value, extra = '') => el('p', { className: `ml-field${extra}` }, [
      el('span', { className: 'ml-label', text: label }),
      el('span', { className: 'ml-value', text: value }),
    ]);
    pane.append(
      el('div', { className: 'ml-tools' }, tools),
      ...(depth > 0 ? [el('p', { className: 'ml-context', text: `Attached to: ${chain[depth - 1].subject}` })] : []),
      el('div', { className: 'ml-head' }, [
        field('From', shown.from),
        field('To', shown.to),
        field('Date', shown.date),
        field('Subject', shown.subject, ' is-subject'),
      ]),
      // One text block: the body's lines, or the raw source's. Plain text, never markup.
      el('pre', { className: `ml-text${view.source ? ' is-source' : ''}`, text: (view.source ? messageSource(shown) : shown.body).join('\n') }),
    );
    if (shown.attached) {
      const openAttached = control('attached', el('button', { className: 'ml-button ml-open-attached', text: 'Open attached message' }));
      openAttached.addEventListener('click', () => openView(shown.attached, depth + 1, 'back'));
      pane.append(el('div', { className: 'ml-attached', attrs: { role: 'group', 'aria-label': 'Attachment' } }, [
        el('span', { className: 'ml-attached-icon', attrs: { 'aria-hidden': 'true' } }),
        el('p', { className: 'ml-attached-name', text: `Attached message: ${shown.attached.subject}` }),
        openAttached,
      ]));
    }
    return pane;
  }

  function mailBody() {
    controls = new Map();
    const { box, folders, messages, chain } = current();
    const account = box ? `${box.name} · ${box.address}` : 'No account';
    return el('div', { className: look.className }, [
      el('div', { className: 'ml-bar' }, [
        el('span', { className: 'ml-brand', text: look.title }),
        el('p', { className: 'ml-account', text: account }),
      ]),
      el('div', { className: 'ml-main' }, [folderPane(folders), listPane(messages, chain), readingPane(messages, chain)]),
    ]);
  }

  // Redraws in place: keeps the window where it is (never raised over the terminal), the
  // panes' scroll, and the keyboard on the same control (by key), like Tickets. focusKey:
  // the control to focus after a click (the clicked one, or where its action leads).
  function redraw(focusKey) {
    if (!app || !windows.isOpen(APP_ID)) return;
    const focused = typeof focusKey === 'string' ? focusKey : [...controls].find(([, node]) => node === document.activeElement)?.[0];
    const listScroll = resetList ? 0 : body?.querySelector('.ml-list')?.scrollTop || 0;
    const readScroll = resetRead ? 0 : body?.querySelector('.ml-read')?.scrollTop || 0;
    const outerScroll = body?.scrollTop || 0;
    resetList = false;
    resetRead = false;
    body = mailBody();
    windows.retitle(app, look.title, body);
    const list = body.querySelector('.ml-list');
    const pane = body.querySelector('.ml-read');
    if (list) list.scrollTop = listScroll;
    if (pane) pane.scrollTop = readScroll;
    body.scrollTop = outerScroll;
    if (focused) {
      const next = controls.get(focused);
      (next && !next.disabled ? next : pane)?.focus({ preventScroll: typeof focusKey !== 'string' });
    }
  }

  function openMail() {
    if (windows.isOpen(APP_ID)) {
      // Already open: bring it forward and catch up with anything that arrived meanwhile.
      app = windows.open(APP_ID);
      redraw();
    } else {
      // A fresh window starts at the inbox with nothing open; what was read stays read.
      folder = null;
      trail = [];
      views.clear();
      notice = '';
      resetList = false;
      resetRead = false;
      body = mailBody();
      app = windows.open(APP_ID, look.title, body, PLACEMENT);
      (body.querySelector('.ml-row') || controls.get(`folder-${folder}`))?.focus();
    }
    onEvent('app', APP_ID);
  }

  // New mail, a purge: the shared lab state changed. Released when the desktop goes.
  life.onDestroy(onProgress(redraw));
  return openMail;
}
