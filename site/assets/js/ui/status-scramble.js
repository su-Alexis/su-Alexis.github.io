// "Decrypting" status tags: green [ ACTIVE ] tags on every page (owner request).
// Amber [ ONGOING ] and archive-gold [ ARCHIVED ] tags keep their own styles.
// Loop per tag: hold the readable word, a scanner head sweeps right-to-left scrambling it,
// the glyphs churn for a moment, then the head sweeps left-to-right decrypting it again.
//
// Pure enhancement (doctrine section 12): without JavaScript, or with reduced motion, the
// authored tag text stays as is. The real text moves into a .visually-hidden span so
// assistive technology always reads the word, never the noise; the animated copy is
// aria-hidden. Everything renders with textContent via el(), and the beam is a class on a
// character span, so no style attributes or CSSOM properties are needed (doctrine section 9).
// One shared interval drives every tag; it stops while the tab is hidden and on pagehide.
//
// The home page's name (owner pick, December 27, 2026) runs the same loop on its own clock,
// in gold: it opens on the churn, so it decrypts as the page arrives (during the boot, once
// its module has opened), then holds the name for 42 seconds between passes. Its head is
// faster, and spaces stay spaces in its noise so the two words keep their shape.

import { el } from '../utils/dom.js';

const TICK_MS = 60;
const HOLD_TICKS = 60; // readable word on screen (~3.6s)
const STEP_TICKS = 2; // ticks per character while the head sweeps
const CHURN_TICKS = 14; // fully scrambled before decrypting (~0.85s)
const STAGGER_TICKS = 20; // offset between consecutive tags, inside the hold window
const MAX_TAGS = 24; // bounded work: pages only carry a handful of tags
const MAX_NAME = 40; // the name is plain authored text; anything longer is left alone
const TAG_TIMING = Object.freeze({ hold: HOLD_TICKS, step: STEP_TICKS, churn: CHURN_TICKS, keepSpaces: false });
export const NAME_TIMING = Object.freeze({ hold: 700, step: 1, churn: 8, keepSpaces: true }); // 700 ticks: 42 s
const GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#$%&*+<>/\\=?!';
// "[ WORD ]": the capture starts and ends on a letter so surrounding spaces stay outside.
const TAG_TEXT = /^\[\s*([A-Z](?:[A-Z ]{0,22}[A-Z])?)\s*\]$/;

const randomGlyph = (random) => GLYPHS[Math.floor(random() * GLYPHS.length) % GLYPHS.length];
const noise = (length, random) => Array.from({ length }, () => randomGlyph(random)).join('');

export function cycleTicks(length, timing = TAG_TIMING) {
  return timing.hold + 2 * length * timing.step + timing.churn;
}

// Frame for a word at position `tick` in its cycle: the decrypted prefix, the scanner head
// character (empty when no sweep is running) and the scrambled remainder. Lengths always
// add up to the word length, so the monospace text never changes width.
export function frameAt(word, tick, random = Math.random, timing = TAG_TIMING) {
  const n = word.length;
  const cycle = cycleTicks(n, timing);
  const sweep = n * timing.step;
  const scrambled = (from, to) => (timing.keepSpaces
    ? Array.from(word.slice(from, to), (c) => (c === ' ' ? ' ' : randomGlyph(random))).join('')
    : noise(to - from, random));
  let t = ((tick % cycle) + cycle) % cycle;
  if (t < timing.hold) return { done: word, head: '', rest: '' };
  t -= timing.hold;
  if (t < sweep) {
    // Scramble pass: head travels right to left, noise grows behind it.
    const at = n - 1 - Math.floor(t / timing.step);
    return { done: word.slice(0, at), head: scrambled(at, at + 1), rest: scrambled(at + 1, n) };
  }
  t -= sweep;
  if (t < timing.churn) return { done: '', head: '', rest: scrambled(0, n) };
  t -= timing.churn;
  // Decrypt pass: head travels left to right, leaving the real word behind it.
  const at = Math.floor(t / timing.step);
  return { done: word.slice(0, at), head: scrambled(at, at + 1), rest: scrambled(at + 1, n) };
}

export function parseTag(text) {
  const match = TAG_TEXT.exec(text.trim());
  return match ? match[1] : null;
}

function prepare(tag, index) {
  const label = tag.textContent.trim();
  const word = parseTag(label);
  if (!word) return null;
  const parts = { done: el('span'), head: el('span', { className: 'status-scramble-head' }), rest: el('span', { className: 'status-scramble-rest' }) };
  const visual = el('span', { className: 'status-scramble', attrs: { 'aria-hidden': 'true' } }, [
    el('span', { text: '[ ' }), parts.done, parts.head, parts.rest, el('span', { text: ' ]' }),
  ]);
  tag.replaceChildren(el('span', { className: 'visually-hidden', text: label }), visual);
  return { word, parts, timing: TAG_TIMING, offset: index * STAGGER_TICKS, base: 0, last: {} };
}

// The name: same split into a hidden real copy and an aria-hidden animated one. It waits on
// the churn (base follows the clock) until its module is open, then starts its first decrypt.
function prepareName(node) {
  const word = node.textContent.trim();
  if (!word || word.length > MAX_NAME || node.children.length) return null;
  const parts = { done: el('span'), head: el('span', { className: 'name-scramble-head' }), rest: el('span', { className: 'name-scramble-rest' }) };
  const visual = el('span', { attrs: { 'aria-hidden': 'true' } }, [parts.done, parts.head, parts.rest]);
  node.replaceChildren(el('span', { className: 'visually-hidden', text: word }), visual);
  return { word, parts, timing: NAME_TIMING, offset: NAME_TIMING.hold + word.length * NAME_TIMING.step, base: 0, waiting: true, last: {} };
}

function paint(item, tick) {
  const frame = frameAt(item.word, tick - item.base + item.offset, Math.random, item.timing);
  for (const key of ['done', 'head', 'rest']) {
    if (item.last[key] !== frame[key]) item.parts[key].textContent = frame[key];
  }
  item.last = frame;
}

// The running scrambler, for btop/ps/kill (ui/terminal-ui.js): how many tags it drives,
// whether it drives the name, and a kill that stops it and leaves every word readable.
let mounted = null;

export function scrambleProcess() {
  return mounted ? { tags: mounted.count, name: mounted.name } : null;
}

export function killStatusScramble() {
  if (mounted) mounted.kill();
}

// The page is being swapped out by core/router.js: stop quietly (its tags are leaving),
// so the next page's tags get a scrambler of their own.
export function unmountStatusScramble() {
  if (mounted) mounted.stop();
}

export function mountStatusScramble(root = document) {
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const tags = [...root.querySelectorAll('.status-tag:not(.status-ongoing):not(.status-archived)')].slice(0, MAX_TAGS);
  const items = tags.map(prepare).filter(Boolean);
  const count = items.length;
  const nameNode = root.querySelector('#module-identity .identity-name-text');
  const name = nameNode ? prepareName(nameNode) : null;
  if (name) items.push(name);
  if (!items.length) return;

  // The name's first decrypt waits for its module: during the boot that is the end of the
  // module's opening animation, otherwise (a skipped boot, an arrival) right away.
  const nameModule = name ? nameNode.closest('.module') : null;
  let opened = false;
  const onOpen = (event) => { if (event.target === nameModule && event.animationName === 'window-open') opened = true; };
  const ready = () => opened || !document.documentElement.classList.contains('boot-run');
  if (nameModule) nameModule.addEventListener('animationend', onOpen);

  let tick = 0;
  let timer = 0;
  const step = () => {
    tick += 1;
    for (const item of items) {
      if (item.waiting) {
        if (ready()) item.waiting = false;
        else item.base = tick;
      }
      paint(item, tick);
    }
  };
  const start = () => { if (!timer && !document.hidden) timer = window.setInterval(step, TICK_MS); };
  const stop = () => { window.clearInterval(timer); timer = 0; };

  let killed = false;
  const onVisibility = () => (document.hidden ? stop() : start());
  const onShow = () => { if (!killed) start(); };
  items.forEach((item) => paint(item, tick));
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', stop);
  window.addEventListener('pageshow', onShow); // back/forward cache restores the page
  start();
  const release = () => { if (nameModule) nameModule.removeEventListener('animationend', onOpen); };
  mounted = {
    count,
    name: Boolean(name),
    stop() {
      killed = true;
      stop();
      release();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', stop);
      window.removeEventListener('pageshow', onShow);
      mounted = null;
    },
    kill() {
      killed = true;
      stop();
      release();
      document.removeEventListener('visibilitychange', onVisibility);
      // Settle on the readable word, as if the decrypt had just finished.
      for (const item of items) {
        item.parts.done.textContent = item.word;
        item.parts.head.textContent = '';
        item.parts.rest.textContent = '';
      }
      mounted = null;
    },
  };
}
