// Interactive console windows. Doctrine sections 5, 7, 8 and 9.
//
// - Input goes through features/command-engine.js only; output renders as text.
// - tty1 is the login shell, docked at the top of every page; it can pop out, be dragged
//   by its title bar, resized from any edge or corner, docked and minimized. "spawn" opens
//   up to 13 more floating shells (tty2 to tty14); "exit" or their close button closes them.
//   On desktops and tablets the home page's startup opens them first: tty2 under tty1
//   running neofetch, tty3 in the top-right corner running btop (startupShells).
//   Positions and sizes are finite numbers clamped to the viewport and applied to fixed
//   individual style properties only (doctrine section 9).
// - Persistence standard: every shell keeps what it shows as the visitor moves through
//   the site, including each page's load log. Only "clear" (one shell), "reboot", or a
//   browser refresh empties it. State lives in sessionStorage, versioned and bounded.
//   Only validated command lines and authored output are kept; unrecognized input is
//   stored as a fixed placeholder, and raw command history stays in memory.

import { el, byId } from '../utils/dom.js';
import { execute, complete, neofetchUptime } from '../features/command-engine.js';
import { sessionStore, readJson, writeJson, removeKey } from '../core/storage.js';
import { restoreTerminalState, appendLines, clampWindow, defaultShell, nextShellId, fitToBudget } from '../core/state.js';
import { LIMITS, TERMINAL_STORAGE_KEY, TERMINAL_USER, TERMINAL_HOST, TERMINAL_WINDOW, SESSION_KEYS, SHELL_IDS } from '../core/constants.js';
import { PAGES, PAGE_IDS, VMS } from '../data/commands.js';
import { pickKnown, isPlainObject, ownField } from '../utils/validate.js';
import { playHello } from './hello-animation.js';
import { resumeMatrix, matrixActive } from './matrix-rain.js';
import { resumeBackground, setBackground, currentBackground, toggleMatrixBackground } from './backgrounds.js';
import { runForkBomb, crashAndReboot } from './fork-bomb.js';
import { runBtop } from './btop.js';
import { scrambleProcess, killStatusScramble } from './status-scramble.js';
import { runRmRf } from './rm-rf.js';
import { foundEggs, recordEgg, resetHunt } from './hunt.js';
import { unlockedGuests, unlockGuests, lockGuests, resetMissions } from './lab-progress.js';
import { readVms, dropVm } from './vm-session.js';
import { resumeTheme, setTheme, currentTheme } from './theme.js';
import { startScreensaver, screensaverRunning, killScreensaver, activateScreensaver } from './screensaver.js';
import { matchesPuzzle } from '../features/puzzles.js';
import { loadLayer } from '../core/layer-loader.js';
import { softNavigate } from '../core/router.js';
import { PUZZLES } from '../data/puzzles.js';

const NOT_KEPT = '(input not kept)';

const LOG_COMMAND = /^[a-z0-9 ./~_-]{1,64}$/;
// Typing speed for lines a shell types out (ms). Commands type a character at a time
// after their prompt appears; output lines print a few characters at a time.
const TYPE = Object.freeze({ cmd: 24, out: 8, outStep: 4, afterCmd: 140, afterOut: 50 });
const wait = (ms) => new Promise((resolve) => { window.setTimeout(resolve, ms); });
const BAR_FULL = '#'.repeat(20);
// sudo, as on Linux: three password tries, a pause after a wrong one (PAM's fail delay),
// and the password remembered for a while after it is accepted.
const SUDO_TRIES = 3;
const FAIL_DELAY_MS = 1200;
const SUDO_REMEMBER_MS = 15 * 60 * 1000;

function isReload() {
  try {
    const nav = window.performance.getEntriesByType('navigation')[0];
    return Boolean(nav) && nav.type === 'reload';
  } catch {
    return false;
  }
}

// Turns the page's decorative load log into transcript lines so it stays in the shell's
// history on later pages. The log is our own markup, but its text is still validated and
// is only ever rendered as text.
// from is the directory the visitor came from: the arrival "cd" line shows its prompt.
function captureLog(log, cached, cwd, fromShell, from = '~') {
  const lines = [];
  // A page already loaded this session resumes instead of loading again.
  // When the visitor typed cd/open themselves, their own line already shows the move.
  if (cached) {
    const resumed = { kind: 'ok', text: `[ ok ] resumed ${cwd} (cached)` };
    return fromShell ? [resumed] : [{ kind: 'cmd', text: `cd ${cwd}`, cwd: from }, resumed];
  }
  for (const p of log.querySelectorAll('.console-line')) {
    const typed = p.querySelector('.typed');
    const command = typed ? typed.textContent.trim() : '';
    if (typed && !LOG_COMMAND.test(command)) continue;
    if (p.classList.contains('line-prompt')) {
      if (!fromShell) lines.push({ kind: 'cmd', text: command, cwd: from });
    }
    else if (typed) lines.push({ kind: 'out', text: `$ ${command} [${BAR_FULL}] 100%` });
    else {
      const text = p.textContent.replace(/\s+/g, ' ').trim();
      if (text) lines.push({ kind: text.startsWith('[ ok ]') ? 'ok' : 'out', text });
    }
  }
  return lines;
}

// Phone-sized screens only: tablets get the desktop's floating console too, touch or not
// (owner request, October 14, 2026: modern tablets and phones handle it).
function isMobile() {
  return window.innerWidth < 768;
}

// The free space beside the module column (owner request, October 15, 2026: the shells
// use the space on either side of the modules and shrink with it, never covering them).
// left/right: room for a window in each margin, a SIDE_GAP clear of the screen edge and of
// the modules; top: just under the top bar; height: from there to the bottom, less a gap.
const SIDE_GAP = 8;
const SIDE_MAX_W = 720;
function sideRoom() {
  const topbar = document.querySelector('.topbar');
  const content = document.querySelector('.site-main');
  // offsetHeight, not the bounding box: the top bar may be mid slide-in during the boot.
  // + 8: level with the first module (.site-main's top padding in layout.css).
  const top = (topbar ? topbar.offsetHeight : 48) + 8;
  const width = document.documentElement.clientWidth || window.innerWidth;
  let left = 0;
  let right = 0;
  // The module panels themselves where the page has them (.modules), otherwise the
  // content box inside .site-main's padding.
  const modules = document.querySelector('.site-main .modules');
  if (modules) {
    const rect = modules.getBoundingClientRect();
    left = rect.left;
    right = width - rect.right;
  } else if (content) {
    const rect = content.getBoundingClientRect();
    const style = getComputedStyle(content);
    left = rect.left + parseFloat(style.paddingLeft || '0');
    right = width - (rect.right - parseFloat(style.paddingRight || '0'));
  }
  // During the boot the page is still short, so there is no scrollbar yet; once the
  // modules open one appears, the window narrows and the centred modules move left by half
  // of it (owner report: tty3 ended up under the scrollbar and the shells touched the
  // modules). Leave room for it now.
  let bar = window.innerWidth - (document.documentElement.clientWidth || window.innerWidth);
  if (bar <= 0) {
    const probe = el('div', { className: 'scrollbar-probe', attrs: { 'aria-hidden': 'true' } });
    document.body.appendChild(probe);
    const probeBar = probe.offsetWidth - probe.clientWidth;
    probe.remove();
    left -= Math.ceil(probeBar / 2);
    right -= Math.ceil(probeBar / 2);
    bar = probeBar;
  } else {
    bar = 0; // already there: the measurements above include it
  }
  return {
    top,
    width: width - bar,
    left: Math.floor(left - SIDE_GAP * 2),
    right: Math.floor(right - SIDE_GAP * 2),
    height: Math.floor(window.innerHeight - top - SIDE_GAP),
  };
}
const fitsSide = (room) => room >= TERMINAL_WINDOW.minWidth;
const STARTUP_SHELL_H = 430; // tty1's usual floating height

// A touch tablet (owner request, October 15, 2026: Android tablets and iPads are used like
// computers): with no room beside the modules it gets the phone's docked tty1.
function touchTablet() {
  return Boolean(window.matchMedia) && window.matchMedia('(hover: none) and (pointer: coarse)').matches;
}

// Where the three shells go when the screen has room beside the modules: tty1 and tty2
// down the left margin at the console's usual height (less on a short screen), tty3 in
// the right margin at 80% of half the screen's height (owner requests, October 15, 2026).
// null when either margin is too narrow for a shell.
function sideLayout(room = sideRoom()) {
  if (isMobile() || !fitsSide(room.left) || !fitsSide(room.right)) return null;
  const half = Math.max(TERMINAL_WINDOW.minHeight, Math.floor((room.height - SIDE_GAP) / 2));
  const h = Math.min(STARTUP_SHELL_H, half);
  const leftW = Math.min(room.left, SIDE_MAX_W);
  const rightW = Math.min(room.right, SIDE_MAX_W);
  return {
    tty1: { x: SIDE_GAP, y: room.top, w: leftW, h },
    tty2: { x: SIDE_GAP, y: room.top + h + SIDE_GAP, w: leftW, h },
    tty3: { x: room.width - SIDE_GAP - rightW, y: room.top, w: rightW, h: Math.max(TERMINAL_WINDOW.minHeight, Math.round(half * 0.8)) },
  };
}

// With no room beside the modules, tty2 and tty3 wait as title bars in the bottom-left
// corner, like a taskbar; restoring one opens it where it was.
function taskSlot(id) {
  const i = Math.max(0, SHELL_IDS.indexOf(id) - 1);
  return { x: SIDE_GAP + i * (TERMINAL_WINDOW.minWidth + SIDE_GAP), y: window.innerHeight - TERMINAL_WINDOW.barHeight - SIDE_GAP, w: TERMINAL_WINDOW.minWidth };
}

// Desktop default: a floating window in the top-left, just under the top bar, sized to
// the margin beside the modules when it fits there.
function defaultPlacement() {
  const docked = { floating: false, minimized: false, x: 16, y: 80, w: TERMINAL_WINDOW.defaultWidth, h: TERMINAL_WINDOW.defaultHeight };
  if (isMobile() || (touchTablet() && !sideLayout())) return docked;
  const room = sideRoom();
  const w = fitsSide(room.left) ? Math.min(room.left, SIDE_MAX_W) : 560;
  return clampWindow({ floating: true, minimized: false, x: SIDE_GAP, y: room.top, w, h: 430 }, window.innerWidth, window.innerHeight);
}

export function mountTerminal(primaryRoot) {
  const store = sessionStore();
  // A refresh or reboot starts the machine from scratch. Moving between pages keeps
  // every shell as it was.
  if (isReload()) {
    removeKey(store, TERMINAL_STORAGE_KEY);
    removeKey(store, SESSION_KEYS.hintShown);
    removeKey(store, SESSION_KEYS.matrix);
    removeKey(store, SESSION_KEYS.background);
    removeKey(store, SESSION_KEYS.theme);
    removeKey(store, SESSION_KEYS.bootedAt);
    removeKey(store, SESSION_KEYS.root);
    removeKey(store, SESSION_KEYS.sudoAt);
    removeKey(store, SESSION_KEYS.noScreensaver);
    removeKey(store, SESSION_KEYS.bgSeed);
    removeKey(store, SESSION_KEYS.bgPulses);
    removeKey(store, SESSION_KEYS.btop);
    removeKey(store, SESSION_KEYS.vmPending);
    removeKey(store, SESSION_KEYS.vms);
    removeKey(store, SESSION_KEYS.vmFiles);
  }
  // The machine's boot time, for uptime and neofetch: set once per machine start.
  const bootedAt = (() => {
    const now = Date.now();
    const stored = readJson(store, SESSION_KEYS.bootedAt);
    if (typeof stored === 'number' && Number.isFinite(stored) && stored <= now && stored > now - 365 * 864e5) return stored;
    writeJson(store, SESSION_KEYS.bootedAt, now);
    return now;
  })();
  // Every neofetch uptime on screen ticks once a second from the boot time.
  window.setInterval(() => {
    const nodes = document.querySelectorAll('.term-uptime');
    if (!nodes.length) return;
    const text = neofetchUptime((Date.now() - bootedAt) / 1000);
    for (const node of nodes) node.textContent = text;
  }, 1000);
  // The color theme picked with "theme", applied before first paint.
  resumeTheme();
  // Root (the right sudo password, cosmetic only), shared by every shell this session.
  let isRoot = readJson(store, SESSION_KEYS.root) === true;
  // Bring the 31337 rain back if it was on when the visitor left the last page.
  resumeMatrix({ reducedMotion: document.documentElement.classList.contains('reduced-motion') });
  // And the background picked with "background" (paused under the rain, if that is on).
  resumeBackground({ reducedMotion: document.documentElement.classList.contains('reduced-motion') });
  const stored = readJson(store, TERMINAL_STORAGE_KEY);
  const state = restoreTerminalState(stored);
  // A fresh machine places tty1 by device: detached in the top-left on desktops,
  // docked at the top on phones and small screens. Later moves are kept as usual.
  // On a touch tablet tty1 then follows the automatic layout (arrange) from any first page,
  // not only from Home's startup.sh: turned to portrait it docks instead of staying over the
  // modules, and turned back it floats again, until the visitor moves it. A desktop's tty1
  // keeps its place, as before.
  if (stored === undefined) state.shells[0].window = { ...defaultPlacement(), auto: touchTablet() };
  // Shells carried over from an earlier page skip the window-open animation
  // (terminal.css). This runs before first paint because app.js is render-blocking.
  if (stored !== undefined) document.documentElement.classList.add('shells-resumed');

  // The page comes from a data attribute in our own markup, but DOM values are still
  // treated as untrusted: only a known page id is accepted (doctrine section 4).
  // Both change when core/router.js swaps another page in (arrive(), below).
  let page = pickKnown(primaryRoot.dataset.page, PAGE_IDS, 'home');
  let cwd = PAGES[page].cwd;
  const reducedMotion = document.documentElement.classList.contains('reduced-motion');
  const html = document.documentElement;
  // Arriving on a new directory, by link or by cd, makes the last one OLDPWD.
  if (state.pwd && state.pwd !== cwd) state.oldpwd = state.pwd;
  state.pwd = cwd;
  // Set when the console itself navigated (cd, open): the visitor's own command line
  // already shows the move, so the page log's synthetic "cd" line is dropped.
  let fromShell = readJson(store, SESSION_KEYS.shellNav) === true;
  removeKey(store, SESSION_KEYS.shellNav);
  const shells = new Map();
  let saveTimer = 0;
  let rebooting = false;
  let isReady = false;
  // Work waiting for the page to finish loading (its log in the shells, prompts up).
  const readyHooks = [];
  const whenReady = (fn) => (isReady ? fn() : readyHooks.push(fn));

  // ---------- Persistence ----------

  function writeNow() {
    window.clearTimeout(saveTimer);
    if (rebooting) return;
    writeJson(store, TERMINAL_STORAGE_KEY, fitToBudget(state));
  }

  function save() {
    window.clearTimeout(saveTimer);
    if (rebooting) return;
    saveTimer = window.setTimeout(writeNow, 150);
  }

  // ---------- Manager actions ----------

  function bringToFront(id) {
    for (const [shellId, shell] of shells) shell.root.classList.toggle('is-front', shellId === id);
  }

  // Opens the next free shell and returns it, or null when all shells are open.
  function spawn(from, { quiet = false } = {}) {
    const id = nextShellId(state);
    if (!id) {
      if (!quiet) from.print([{ kind: 'err', text: `spawn: all ${shells.size} shells are open. Use 'exit' to close one.` }]);
      return null;
    }
    const shellState = defaultShell(id);
    shellState.transcript = appendLines([], [{ kind: 'ok', text: `[ ok ] new shell on ${id}` }]);
    state.shells.push(shellState);
    const shell = createShell(shellState, buildWindow(id));
    shell.ready();
    shell.focus();
    save();
    return shell;
  }

  // The lab page: tty1 parks itself as before, and tty2 and tty3 tuck in beside its bar,
  // in order, a moment apart (owner request, October 15, 2026). Bars after tty1's are a
  // compact width; a narrow window clamps them onto the screen.
  const BAR_SLOT = { w: TERMINAL_WINDOW.minWidth, gap: 8, stagger: 160, after: 450 };
  function parkAll() {
    const primary = shells.get('tty1');
    if (!primary) return;
    primary.park();
    const one = primary.frame();
    if (!one.floating) return;
    let x = one.x + (one.home ? one.home.w : one.w) + BAR_SLOT.gap;
    let y = one.y;
    let delay = BAR_SLOT.after;
    // Up to 13 bars: a row that would run off the screen carries on under tty1's bar.
    const right = (document.documentElement.clientWidth || window.innerWidth) - SIDE_GAP;
    for (const id of SHELL_IDS) {
      const shell = shells.get(id);
      if (id === 'tty1' || !shell) continue;
      if (x + BAR_SLOT.w > right) {
        x = one.x;
        y += TERMINAL_WINDOW.barHeight + BAR_SLOT.gap;
      }
      const slot = { x, y, w: BAR_SLOT.w };
      // Only while still on the lab: the visitor may have gone back in the meantime.
      window.setTimeout(() => { if (page === 'lab') shell.parkBeside(slot); }, delay);
      x += BAR_SLOT.w + BAR_SLOT.gap;
      delay += BAR_SLOT.stagger;
    }
  }

  // ./startup.sh on a desktop or tablet (owner requests, October 15, 2026): once per
  // machine start, as the home page's load log begins, its first two jobs open tty2 under
  // tty1 running neofetch, and tty3 in the top-right corner running btop. Their windows
  // open with tty1's own animation as their log lines print (.is-startup, layer1.css).
  // They live in the space beside the modules (sideRoom): tty1 and tty2 share the left
  // margin's height, tty3 takes the right margin at the same height, each as wide as its
  // margin allows. Where either margin is too narrow for a shell, startup opens no extra
  // shells rather than cover the modules. Only when tty1 floats on its own (a phone keeps
  // its single docked shell) and no other shell is open yet; otherwise the two log lines
  // go. tty1 keeps the keyboard (ready() focuses it).
  function startupShells() {
    const primary = shells.get('tty1');
    const tty1 = state.shells.find((shell) => shell.id === 'tty1');
    const lines = primaryRoot.querySelectorAll('.console-log .line-startup');
    const win = tty1 ? tty1.window : null;
    const go = page === 'home' && readJson(store, SESSION_KEYS.hintShown) !== true && !isMobile()
      && primary && win && !win.minimized && shells.size === 1 && lines.length > 0;
    if (!go) {
      for (const line of lines) line.remove();
      return;
    }
    // The boot makes room for them: modules start once tty3 has opened (layer1.css).
    html.classList.add('startup-shells');
    // All three follow the automatic layout from here on (arrange), until the visitor
    // moves one. With no room beside the modules, tty2 and tty3 open as bars instead.
    const layout = sideLayout();
    win.auto = true;
    if (layout) primary.place(layout.tty1.x, layout.tty1.y, layout.tty1.w, layout.tty1.h);
    const second = spawn(primary, { quiet: true });
    if (second) {
      second.root.classList.add('is-startup');
      second.setAuto();
      if (layout) second.place(layout.tty2.x, layout.tty2.y, layout.tty2.w, layout.tty2.h);
      else second.tuckTo(taskSlot('tty2'), { instant: true });
      second.runCommand('neofetch');
    }
    openBtop(primary, null, layout ? layout.tty3 : { ...taskSlot('tty3'), h: STARTUP_SHELL_H });
    const third = shells.get('tty3');
    if (third) {
      third.root.classList.add('is-startup');
      third.setAuto();
      if (!layout) third.tuckTo(taskSlot('tty3'), { instant: true });
    }
    bringToFront('tty1');
    save();
  }

  // The automatic layout (owner request, October 15, 2026: rotate a tablet, or resize the
  // window, and the shells glide into their right places). Only shells still where the
  // layout put them (window.auto) move. With room beside the modules: sideLayout. Without:
  // tty2 and tty3 tuck into bars in the bottom-left corner, and on a touch tablet tty1
  // docks at the top as on a phone (a desktop keeps its floating tty1, a deliberate part of
  // the design). Not on phones, and not in the lab, which arranges its own bars (parkAll).
  function arrange() {
    if (page === 'lab' || isMobile()) return;
    const layout = sideLayout();
    for (const id of SHELL_IDS) {
      const shell = shells.get(id);
      const shellState = state.shells.find((s) => s.id === id);
      if (!shell || !shellState || !shellState.window.auto || shellState.window.parked) continue;
      if (layout && layout[id]) shell.arrangeTo(layout[id]);
      else if (layout) continue;
      else if (id === 'tty1') { if (touchTablet()) shell.dock(); }
      else shell.tuckTo(taskSlot(id));
    }
  }
  let arrangeTimer = 0;
  const onViewport = () => {
    window.clearTimeout(arrangeTimer);
    arrangeTimer = window.setTimeout(arrange, 250);
  };
  window.addEventListener('resize', onViewport);
  window.addEventListener('orientationchange', onViewport);

  // The fork bomb's shells (owner request, October 15, 2026: the screen fills up): each new
  // one lands somewhere else on the screen, scattered by the golden ratio so they spread
  // out rather than stack, and shows the fork that made it. null when every shell is open.
  let forkCount = 0;
  function forkShell(from) {
    const fresh = spawn(from, { quiet: true });
    if (!fresh) return null;
    forkCount += 1;
    const width = document.documentElement.clientWidth || window.innerWidth;
    const w = Math.min(460, Math.max(TERMINAL_WINDOW.minWidth, Math.round(width * 0.3)));
    const h = Math.min(300, Math.max(TERMINAL_WINDOW.minHeight, Math.round(window.innerHeight * 0.32)));
    const spread = (n, k) => ((n * k) % 1);
    fresh.place(Math.round(spread(forkCount, 0.618034) * Math.max(0, width - w)), Math.round(40 + spread(forkCount, 0.381966 + 0.1) * Math.max(0, window.innerHeight - h - 40)), w, h);
    fresh.print([{ kind: 'err', text: ':(){ :|:& };:' }, { kind: 'err', text: `bash: fork() -> ${fresh.id}` }]);
    return fresh;
  }

  // Easter egg: "hello world" plays right in the shell it was typed in (owner request,
  // October 15, 2026; it used to open a fresh shell for it).
  function helloWorld(from) {
    playHello(from, { reducedMotion });
  }

  // Root on or off for every shell: the prompts, the top bar's user chip, and the session
  // flag that carries it to the next page. Cosmetic only; it grants nothing.
  function setRoot(value) {
    isRoot = value === true;
    if (isRoot) writeJson(store, SESSION_KEYS.root, true);
    else removeKey(store, SESSION_KEYS.root);
    for (const shell of shells.values()) shell.refreshPrompt();
    showUser();
  }

  // sudo remembers an accepted password for a while, across shells and pages.
  function sudoRemembered() {
    const at = readJson(store, SESSION_KEYS.sudoAt);
    const now = Date.now();
    return typeof at === 'number' && Number.isFinite(at) && at <= now && now - at < SUDO_REMEMBER_MS;
  }

  function rememberSudo() {
    writeJson(store, SESSION_KEYS.sudoAt, Date.now());
  }

  // ---------- Processes: ps, kill and btop (owner request) ----------
  // The process table lists what is really running on this page, so killing a process
  // does what it says. Linux rules apply: init and kernel threads ignore signals; only
  // root may signal root's processes; interactive bash ignores SIGTERM but not SIGKILL;
  // a killed system daemon (cspd) is respawned with a new PID. Killing the hypervisor
  // shuts the machine down cleanly (SIGTERM) or crashes it (SIGKILL); either way it reboots.
  // CPU and memory figures are estimates; ui/btop.js measures the frame rate itself.
  let cspPid = 333;
  let nextPid = 4000 + Math.floor(Math.random() * 400);
  let btop = null; // { pid, shellId, quit }
  let forkSince = 0;
  let leaving = false;
  let mountedAt = performance.now();
  const LOAD_LINE = /^load --module [a-z0-9-]{1,32}$/;
  const BTOP_SAMPLES = 240;
  const BG_PROCESS = Object.freeze({ default: 'circuit', hex_float: 'hexfloat', bubbles: 'bubbles', synthwave: 'synthwave', starfield: 'starfield' });
  const est = (base, spread) => Math.round(Math.max(0, base + (Math.random() - 0.5) * spread) * 10) / 10;
  // The lab's own work, so btop reads true across the swap (owner request, October 15,
  // 2026). hypervisor: a short job the hypervisor is doing now (resuming the VMs as the
  // lab comes in, suspending them as it goes), easing off over its few seconds. guestSeen:
  // when each running VM was first seen, so a VM that has just booted works hardest.
  let hypervisorJob = null; // { cmd, cpu, mem, at, ms }
  const guestSeen = new Map();
  const HYPERVISOR_JOB_MS = 3200;
  const GUEST_BOOT_MS = 6000;
  function hypervisorWork(cmd, cpu, mem) {
    hypervisorJob = { cmd, cpu, mem, at: performance.now(), ms: HYPERVISOR_JOB_MS };
  }

  function processTable() {
    const list = [
      { pid: 1, user: 'root', name: 'init', cmd: '/sbin/init', tty: '?', cpu: 0, mem: 0.4, kind: 'init' },
      { pid: 2, user: 'root', name: 'kthreadd', cmd: '[kthreadd]', tty: '?', cpu: 0, mem: 0, kind: 'kernel' },
      { pid: 14, user: 'root', name: 'kworker/0:1', cmd: '[kworker/0:1-events]', tty: '?', cpu: est(0.2, 0.3), mem: 0, kind: 'kernel' },
      { pid: 300, user: 'root', name: 'hypervisord', cmd: '/usr/sbin/hypervisord --vm wafflesOS', tty: '?', cpu: est(0.8, 0.6), mem: 3.1, kind: 'hypervisor' },
      { pid: cspPid, user: 'root', name: 'cspd', cmd: '/usr/sbin/cspd --policy strict', tty: '?', cpu: 0, mem: 0.3, kind: 'csp' },
    ];
    for (const shellState of state.shells) {
      list.push({
        pid: 1201 + SHELL_IDS.indexOf(shellState.id), user: isRoot ? 'root' : TERMINAL_USER, name: 'bash', cmd: '-bash',
        tty: shellState.id, cpu: est(0.1, 0.1), mem: 0.6, kind: 'shell', target: shellState.id,
      });
    }
    const background = currentBackground();
    if (matrixActive()) list.push({ pid: 2102, user: TERMINAL_USER, name: 'cmatrix', cmd: 'cmatrix -b', tty: '?', cpu: est(7, 2), mem: 1.1, kind: 'matrix' });
    // Only while a scene is drawing (not under the 31337 rain).
    else if (Object.hasOwn(BG_PROCESS, background) && document.documentElement.classList.contains('bg-on')) {
      list.push({ pid: 2101, user: TERMINAL_USER, name: BG_PROCESS[background], cmd: `bgd --scene ${background}`, tty: '?', cpu: est(5, 2), mem: 1.6, kind: 'background' });
    }
    if (screensaverRunning()) {
      const awake = !document.querySelector('.screensaver');
      list.push({ pid: 2201, user: TERMINAL_USER, name: 'xscreensaver', cmd: 'xscreensaver -no-splash', tty: '?', cpu: awake ? 0 : est(6, 2), mem: 0.9, kind: 'screensaver' });
    }
    // The lab's virtual machines: one QEMU process each while they run, busy as they boot
    // and settling to a light load. They are suspended off the lab page.
    const guests = page === 'lab' && layer2 ? layer2.runningGuests().filter((g) => typeof g === 'string').slice(0, 8) : [];
    for (const id of [...guestSeen.keys()]) if (!guests.includes(id)) guestSeen.delete(id);
    guests.forEach((id, i) => {
      if (!guestSeen.has(id)) guestSeen.set(id, performance.now());
      const booting = Math.max(0, 1 - (performance.now() - guestSeen.get(id)) / GUEST_BOOT_MS);
      list.push({
        pid: 6101 + i, user: 'root', name: 'qemu-kvm', cmd: `qemu-system-x86_64 -name ${id} -m 2048 -enable-kvm`, tty: '?',
        cpu: est(3 + booting * 32, 2 + booting * 6), mem: 9.4, kind: 'guest',
      });
    });
    if (hypervisorJob) {
      const left = 1 - (performance.now() - hypervisorJob.at) / hypervisorJob.ms;
      if (left <= 0) hypervisorJob = null;
      else list.push({ pid: 310, user: 'root', name: 'vmm', cmd: hypervisorJob.cmd, tty: '?', cpu: est(hypervisorJob.cpu * left, 4), mem: hypervisorJob.mem, kind: 'vmm' });
    }
    const scramble = scrambleProcess();
    if (scramble) list.push({ pid: 2301, user: TERMINAL_USER, name: 'statusd', cmd: `statusd --tags ${scramble.tags}${scramble.name ? ' --name' : ''}`, tty: '?', cpu: est(0.4 * (scramble.tags + (scramble.name ? 1 : 0)), 0.3), mem: 0.2, kind: 'scramble' });
    if (btop) list.push({ pid: btop.pid, user: TERMINAL_USER, name: 'btop', cmd: 'btop', tty: btop.shellId, cpu: est(1.2, 0.6), mem: 0.8, kind: 'btop' });
    // A fork bomb in progress: bash forks multiplying until they take the whole CPU.
    if (html.classList.contains('fork-bomb')) {
      if (!forkSince) forkSince = performance.now();
      const forks = Math.min(40, 2 + Math.floor((performance.now() - forkSince) / 70));
      for (let i = 0; i < forks; i += 1) {
        list.push({ pid: 5000 + i * 3, user: TERMINAL_USER, name: 'bash', cmd: ':(){ :|:& };:', tty: '?', cpu: Math.round((99 / forks) * 10) / 10, mem: 0.6, kind: 'fork' });
      }
    } else {
      forkSince = 0;
    }
    // A page loading: one loader per module the console is loading, busy until the boot
    // sequence ends. The module names come from our own load log, checked first.
    if (html.classList.contains('boot-run')) {
      const loads = [...document.querySelectorAll('#terminal .console-log .typed')]
        .map((node) => node.textContent.trim()).filter((text) => LOAD_LINE.test(text)).slice(0, 12);
      loads.forEach((cmd, i) => {
        list.push({ pid: 3000 + i, user: TERMINAL_USER, name: 'load', cmd, tty: 'tty1', cpu: est(70 / loads.length, 6), mem: 1.2, kind: 'load' });
      });
    } else if (html.classList.contains('page-cached') && performance.now() - mountedAt < 2500) {
      // A cached page only resumes: a brief, light blip instead of a load.
      list.push({ pid: 3000, user: TERMINAL_USER, name: 'resume', cmd: `resume ${cwd} (cached)`, tty: 'tty1', cpu: est(3, 2), mem: 0.4, kind: 'load' });
    }
    return list;
  }

  // Pages already loaded this session (layers/layer1.js keeps the list): the page cache.
  function cacheInfo() {
    const visited = readJson(store, SESSION_KEYS.visited);
    const pages = Array.isArray(visited) ? Math.min(32, visited.filter((p) => typeof p === 'string' && p.length <= 256).length) : 0;
    return { pages, mib: pages * 23 + (pages ? 9 : 0) };
  }

  // What the engine and btop see: the table without the internal fields.
  const publicTable = () => processTable().map(({ pid, user, name, cmd, tty, cpu, mem }) => ({ pid, user, name, cmd, tty, cpu, mem }));

  // Sends a signal. Returns an error message, or null when the signal was delivered
  // (which includes being ignored, as init, kernel threads and bash do with some).
  function signalProcess(pid, signal) {
    const proc = processTable().find((p) => p.pid === pid);
    if (!proc) return 'No such process';
    if (proc.user === 'root' && !isRoot) return 'Operation not permitted';
    const home = () => reboot({ home: true });
    switch (proc.kind) {
      case 'hypervisor':
        if (signal === 'KILL') {
          crashAndReboot({ stopCode: 'HYPERVISOR_KILLED', advice: 'let the hypervisor shut down on its own instead of SIGKILLing it', reboot: home, reducedMotion });
        } else {
          // A clean shutdown: the usual messages, then the machine restarts (no crash).
          const primary = shells.get('tty1');
          if (primary) {
            primary.print([
              { kind: 'out', text: 'hypervisord: caught SIGTERM, shutting down wafflesOS...' },
              { kind: 'ok', text: '[  OK  ] Stopped target Graphical Interface.' },
              { kind: 'ok', text: '[  OK  ] Stopped wafflesOS shells.' },
              { kind: 'ok', text: '[  OK  ] Reached target System Reboot.' },
            ]);
          }
          window.setTimeout(home, reducedMotion ? 300 : 1400);
        }
        break;
      case 'csp':
        // A system daemon: init starts it again straight away, under a new PID.
        cspPid += 1 + Math.floor(Math.random() * 40);
        break;
      case 'shell':
        if (signal !== 'KILL') break; // interactive bash ignores SIGTERM
        if (proc.target === 'tty1') {
          // The login shell died: getty logs the visitor in again on a fresh tty1.
          if (isRoot) setRoot(false);
          // What ran in it goes with it: btop has the keyboard, and would keep it.
          if (btop && btop.shellId === 'tty1') btop.quit();
          const primary = shells.get('tty1');
          if (primary) primary.relogin();
        } else {
          close(proc.target);
        }
        break;
      case 'background':
        // Killing the background process leaves the plain grid (nothing drawing).
        setBackground('grid', { reducedMotion });
        break;
      case 'matrix':
        toggleMatrixBackground({ reducedMotion });
        break;
      case 'screensaver':
        killScreensaver();
        break;
      case 'scramble':
        killStatusScramble();
        break;
      case 'btop':
        if (btop) btop.quit();
        break;
      default:
        break; // init and kernel threads ignore signals from user space
    }
    return null;
  }

  // btop opens in a big new shell window (like hello world), or here when all are open.
  // restore: { shell, pid, samples } to carry a running btop over from the last page.
  // at: { x, y, w, h } places its window (startupShells); otherwise it opens big.
  function openBtop(from, restore = null, at = null) {
    if (btop) {
      from.print([{ kind: 'err', text: 'btop: already running. Press q in its window to quit it.' }]);
      return;
    }
    let host = from;
    if (!restore) {
      const fresh = spawn(from, { quiet: true });
      if (fresh) {
        if (at) fresh.place(at.x, at.y, at.w, at.h);
        else fresh.resize(Math.min(1000, window.innerWidth - 40), Math.min(680, window.innerHeight - 110));
        host = fresh;
      }
    }
    const pid = restore ? restore.pid : nextPid;
    if (!restore) nextPid += 1;
    btop = { pid, shellId: host.id, quit: () => {} };
    const remember = (samples) => {
      if (btop) writeJson(store, SESSION_KEYS.btop, { v: 1, shell: host.id, pid, samples: samples.slice(-BTOP_SAMPLES).map((n) => Math.round(n * 1000) / 1000) });
    };
    remember(restore ? restore.samples : []);
    const handle = runBtop({
      shell: host,
      processes: publicTable,
      kill: (target, signal) => signalProcess(target, signal),
      uptime: () => (Date.now() - bootedAt) / 1000,
      cache: cacheInfo,
      samples: restore ? restore.samples : [],
      onSample: remember,
      onExit: () => {
        btop = null;
        // Leaving the page also stops btop; only a real quit forgets it.
        if (!leaving) removeKey(store, SESSION_KEYS.btop);
      },
    });
    if (btop) btop.quit = handle.quit;
  }

  // A running btop from the last page, read back as untrusted and rebuilt field by field.
  function savedBtop() {
    const saved = readJson(store, SESSION_KEYS.btop);
    if (!isPlainObject(saved) || ownField(saved, 'v') !== 1) return null;
    const shell = ownField(saved, 'shell');
    const pid = ownField(saved, 'pid');
    const samples = ownField(saved, 'samples');
    if (!SHELL_IDS.includes(shell) || !shells.has(shell) || !Number.isInteger(pid) || pid < 1 || pid > 9999999) return null;
    if (!Array.isArray(samples) || samples.length > BTOP_SAMPLES) return null;
    return { shell, pid, samples: samples.filter((n) => typeof n === 'number' && Number.isFinite(n)).map((n) => Math.min(1, Math.max(0, n))) };
  }

  // ---------- Layer 2: virtual machines (Layer 2 design doc, segment 1) ----------
  // vm start loads the workstation layer through the fixed loader (doctrine section 6),
  // then boots the guest into a VM window. A failed load leaves the page as it was.
  // The VMs live on the lab page: "vm start" elsewhere remembers the guest and goes there.
  // Away from the lab every running VM is suspended (ui/vm-session.js keeps them) and
  // layer2 is null: only a mounted lab has it.
  let layer2 = null;

  function startVm(guest, from) {
    if (page !== 'lab') {
      writeJson(store, SESSION_KEYS.vmPending, guest);
      goto({ page: 'lab', anchor: null });
      return;
    }
    if (!layer2) {
      from.print([{ kind: 'err', text: 'vm: the hypervisor is still loading. Try again in a moment.' }]);
      return;
    }
    if (!layer2.startGuest(guest)) {
      from.print([{ kind: 'err', text: 'vm: that guest could not start.' }]);
    }
  }

  // On the lab page: load Layer 2 and build the hypervisor in the page's stage, then boot
  // a guest that "vm start" asked for on another page (read back as untrusted).
  function mountLab() {
    const stage = byId('lab-stage');
    if (page !== 'lab' || !stage) return;
    loadLayer('workstation')
      .then((module) => {
        // The visitor left while it loaded: its stage is gone, and starting a guest from
        // another page would navigate back to the lab (startVm).
        if (page !== 'lab' || !stage.isConnected) return;
        layer2 = module;
        const primary = shells.get('tty1');
        // The library, dock and window buttons run fixed 'vm ...' lines in tty1, so the shell
        // shows the same lines as typing them (the engine validates them like typed input).
        module.mountLab(stage, { runCommand: (line) => { if (primary) primary.runCommand(line); }, unlocked: unlockedGuests });
        const pending = readJson(store, SESSION_KEYS.vmPending);
        removeKey(store, SESSION_KEYS.vmPending);
        const wanted = typeof pending === 'string' ? execute(`vm start ${pending}`, { page, vm: module.frontGuest(), vms: module.runningGuests(), unlocked: unlockedGuests() }) : null;
        if (wanted && wanted.action && wanted.action.type === 'vm-start' && primary) startVm(wanted.action.guest, primary);
        else if (primary && module.runningGuests().length === 0) {
          // Nothing running: the hypervisor boots the starter guest, Winbows (the design
          // doc's launch default), as the last step of the lab's loading sequence (owner
          // request). tty1 logs it once the page log is in, just before it parks.
          whenReady(() => primary.afterTyping(() => {
            if (page !== 'lab' || module.runningGuests().length > 0) return;
            for (const vm of VMS.filter((entry) => entry.autostart)) {
              primary.print([{ kind: 'ok', text: `[ ok ] autostart: ${vm.id} (${vm.image})` }]);
              startVm(vm.id, primary);
            }
          }));
        }
      })
      .catch(() => {
        // The page keeps its static explanation; the shells still work.
      });
  }

  // The top bar's ">_$ User Visitor" prompt: root gets root's # and name.
  function showUser() {
    const user = document.querySelector('.topbar .status-user');
    const prompt = document.querySelector('.topbar .status-prompt');
    const name = isRoot ? 'root' : TERMINAL_USER;
    if (user) user.textContent = `User ${name.charAt(0).toUpperCase()}${name.slice(1)}`;
    if (prompt) prompt.textContent = isRoot ? '>_#' : '>_$';
  }

  // "hide" (owner request, October 16, 2026): everything on the page but tty1 goes, so
  // the visitor can take in the background, and the same command brings it all back.
  // Purely visual and reversible: <html> gets the page-hidden class and terminal.css
  // hides the top bar, the footer, the main content around tty1 and the spawned shells
  // (still in the DOM, out of view and out of the tab order). The class stays on <html>
  // through in-place navigation (core/router.js only swaps the page's own classes), so a
  // new page arrives hidden too; a refresh or reboot clears it. tty1 is opened if it was
  // minimized and gets the focus, so the way back is always in reach, even when hide was
  // typed in another shell.
  const PAGE_HIDDEN = 'page-hidden';
  function togglePageHidden() {
    const html = document.documentElement;
    const hide = !html.classList.contains(PAGE_HIDDEN);
    html.classList.toggle(PAGE_HIDDEN, hide);
    const primary = shells.get('tty1');
    if (hide && primary) {
      primary.open();
      primary.focus();
    }
    return hide
      ? { kind: 'ok', text: "everything but tty1 is hidden. type 'hide' again to bring it back." }
      : { kind: 'ok', text: 'everything is back.' };
  }

  function close(id) {
    const shell = shells.get(id);
    if (!shell || id === 'tty1') return;
    shell.destroy();
    shells.delete(id);
    state.shells = state.shells.filter((s) => s.id !== id);
    save();
    const primary = shells.get('tty1');
    if (primary) primary.focus();
  }

  function goto(action) {
    if (action.page === page) {
      const target = action.anchor ? byId(action.anchor) : null;
      if (!target) {
        window.scrollTo({ top: 0, behavior: reducedMotion ? 'auto' : 'smooth' });
        return;
      }
      target.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
      target.classList.remove('module-flash');
      // Restart the highlight animation on repeated opens.
      void target.offsetWidth;
      target.classList.add('module-flash');
      return;
    }
    // Fixed internal URL built from reviewed page paths; nothing typed reaches it.
    if (!Object.hasOwn(PAGES, action.page)) return;
    const url = '../'.repeat(PAGES[page].depth) + PAGES[action.page].path + (action.anchor ? `#${action.anchor}` : '');
    writeJson(store, SESSION_KEYS.shellNav, true);
    writeNow();
    // Between Layer 1 pages the router swaps the page in place (no reload); the lab, or a
    // browser without the router, loads the page as usual.
    window.setTimeout(() => {
      if (!softNavigate(action.page, action.anchor)) window.location.assign(url || './');
    }, 250);
  }

  // home: start again on the home page (the fork bomb crash), so the full BIOS boot plays;
  // otherwise reload the current page, as the "reboot" command always has.
  function reboot({ home = false } = {}) {
    // Stop pending and future saves so nothing is written back after the reset.
    rebooting = true;
    window.clearTimeout(saveTimer);
    removeKey(store, TERMINAL_STORAGE_KEY);
    removeKey(store, SESSION_KEYS.bootPlayed);
    removeKey(store, SESSION_KEYS.visited);
    removeKey(store, SESSION_KEYS.hintShown);
    removeKey(store, SESSION_KEYS.matrix);
    removeKey(store, SESSION_KEYS.background);
    removeKey(store, SESSION_KEYS.theme);
    removeKey(store, SESSION_KEYS.bootedAt);
    removeKey(store, SESSION_KEYS.root);
    removeKey(store, SESSION_KEYS.sudoAt);
    removeKey(store, SESSION_KEYS.noScreensaver);
    removeKey(store, SESSION_KEYS.bgSeed);
    removeKey(store, SESSION_KEYS.bgPulses);
    removeKey(store, SESSION_KEYS.btop);
    removeKey(store, SESSION_KEYS.vmPending);
    removeKey(store, SESSION_KEYS.vms);
    removeKey(store, SESSION_KEYS.vmFiles);
    for (const shell of shells.values()) shell.disable();
    window.setTimeout(() => {
      try {
        window.history.scrollRestoration = 'manual';
      } catch {
        // Older browsers: the page may reopen scrolled; the boot still covers it.
      }
      window.scrollTo(0, 0);
      // Fixed internal URL built from the reviewed page depth; nothing typed reaches it.
      if (home) window.location.assign('../'.repeat(PAGES[page].depth) || './');
      else window.location.reload();
    }, 400);
  }

  // Links that leave the page save first, so nothing typed just before is lost.
  let heldAtLeave = null; // what had the keyboard, for onPageShow
  const onPageHide = () => {
    leaving = true;
    heldAtLeave = document.activeElement;
    writeNow();
  };
  window.addEventListener('pagehide', onPageHide);

  // Back or Forward can restore this page exactly as it was left (the browser's
  // back/forward cache) without loading it again. pagehide has taken the background, the
  // rain and btop down by then, so they start again here as on a page load. A page left by
  // reboot() is powered off, with its shells disabled: that one loads afresh. (An ordinary
  // load, not reload(): a refresh would also reset the machine that has started since.)
  const onPageShow = (event) => {
    if (!event.persisted) return;
    if (rebooting) {
      window.location.replace(`${window.location.origin}${window.location.pathname}`);
      return;
    }
    leaving = false;
    resumeMatrix({ reducedMotion });
    resumeBackground({ reducedMotion });
    const saved = btop ? null : savedBtop();
    if (saved) openBtop(shells.get(saved.shell), saved);
    // btop focuses its own shell as it stops and starts: the keyboard goes back to whatever had it.
    if (heldAtLeave && heldAtLeave !== document.body && heldAtLeave.isConnected) heldAtLeave.focus({ preventScroll: true });
    else if (document.activeElement) document.activeElement.blur();
  };
  window.addEventListener('pageshow', onPageShow);

  // ---------- Window chrome for spawned shells ----------

  function buildWindow(id) {
    const root = el('section', { className: `console console-spawned shell-${id}`, attrs: { 'aria-label': `Console ${id}` } }, [
      el('div', { className: 'console-bar' }, [
        el('span', { className: 'console-lights' }, [el('span'), el('span'), el('span')]),
        el('span', { text: `console · ${TERMINAL_USER}@${TERMINAL_HOST}` }),
        el('span', { text: id }),
      ]),
      el('div', { className: 'console-body' }),
    ]);
    document.body.appendChild(root);
    return root;
  }

  // ---------- One shell window ----------

  function createShell(shellState, root) {
    const id = shellState.id;
    const primary = id === 'tty1';
    const body = root.querySelector('.console-body');
    const bar = root.querySelector('.console-bar');
    const history = [];
    let historyIndex = 0;
    const cleanups = [];
    const listen = (target, type, handler, options) => {
      target.addEventListener(type, handler, options);
      cleanups.push(() => target.removeEventListener(type, handler, options));
    };

    const prompt = (where = cwd, asRoot = false) => [
      el('span', { className: asRoot ? 'console-user is-root' : 'console-user', text: `${asRoot ? 'root' : TERMINAL_USER}@${TERMINAL_HOST}` }),
      `:${where}${asRoot ? '#' : '$'} `,
    ];
    // Set while sudo waits for its password (see the sudo section below).
    let pendingSudo;
    const output = el('div', { className: 'term-output', attrs: { role: 'log', 'aria-live': 'polite', 'aria-label': `Console output ${id}` } });
    const before = el('span', { className: 'term-text' });
    const cursor = el('span', { className: 'term-cursor', attrs: { 'aria-hidden': 'true' } });
    const after = el('span', { className: 'term-text' });
    const input = el('input', {
      className: 'term-input',
      attrs: {
        type: 'text', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false',
        enterkeyhint: 'enter', maxlength: String(LIMITS.commandRaw), 'aria-label': `Console command on ${id}. Type help for commands.`,
      },
    });
    // The live prompt sits in its own span so it can change (root, or sudo's password prompt).
    const promptBox = el('span', { className: 'term-prompt' }, prompt(cwd, isRoot));
    const inputLine = el('div', { className: 'term-input-line' }, [promptBox, el('span', { className: 'term-mirror', attrs: { 'aria-hidden': 'true' } }, [before, cursor, after]), input]);
    function refreshPrompt() {
      promptBox.replaceChildren(...(pendingSudo ? [`${passwordPrompt(pendingSudo.via)} `] : prompt(cwd, isRoot)));
    }

    const minimizeButton = el('button', { className: 'console-button', text: '_', attrs: { 'aria-label': `Minimize ${id}`, title: 'Minimize' } });
    const secondButton = primary
      ? el('button', { className: 'console-button', text: '[ ]', attrs: { 'aria-label': 'Pop out console', title: 'Pop out / dock' } })
      : el('button', { className: 'console-button', text: 'x', attrs: { 'aria-label': `Close ${id}`, title: 'Close shell' } });
    bar.appendChild(el('span', { className: 'console-controls' }, [minimizeButton, secondButton]));

    // History sits above this page's load log until the page finishes loading; then the
    // log joins the history and the prompt follows it.
    // A page swapped in by the router brings its own log (adoptLog).
    let log = primary ? body.querySelector('.console-log') : null;
    body.insertBefore(output, log);
    body.appendChild(inputLine);
    // Make the live load log match what the history will keep, so nothing changes when it
    // joins the history: its prompt shows the directory the visitor came from, and the
    // "cd" line is dropped when the visitor typed the cd themselves.
    function fitLogPrompt() {
      const logPrompt = log ? log.querySelector('.line-prompt') : null;
      if (logPrompt && fromShell) logPrompt.remove();
      else if (logPrompt) {
        const user = logPrompt.querySelector('.console-user');
        const text = user ? user.nextSibling : null;
        if (text && text.nodeType === Node.TEXT_NODE) text.textContent = `:${state.oldpwd || '~'}$ `;
      }
    }
    fitLogPrompt();
    // Keep the newest log line in view while the page's load sequence prints.
    for (const type of ['animationstart', 'animationend']) {
      listen(body, type, () => { if (log && log.isConnected) scrollToEnd(); });
    }
    root.classList.add('is-interactive');

    // ---------- Rendering ----------

    function renderLine(entry) {
      if (entry.kind === 'cmd') return el('p', { className: 'term-line term-cmd' }, [...prompt(entry.cwd || cwd, entry.root === true), el('span', { text: entry.text })]);
      // neofetch's logo: the wafflesOS image (terminal.css floats it beside the info). The
      // path is fixed and built from this page's reviewed depth, never from stored text.
      if (entry.kind === 'logo') {
        return el('p', { className: 'term-line term-logo', attrs: { 'aria-hidden': 'true' } }, [
          el('img', { attrs: { src: `${'../'.repeat(PAGES[page].depth)}assets/media/icons/logo-512.png`, alt: '' } }),
        ]);
      }
      // neofetch info: a short label before its colon gets the accent; lines without one
      // (user@host and its underline) take the brand color.
      if (entry.kind === 'fetch') {
        const colon = entry.text.indexOf(':');
        // The uptime line ticks live (owner request, October 15, 2026): its value is kept
        // current from the machine's boot time by the clock below, not the stored text.
        if (entry.text.startsWith('Uptime:')) {
          return el('p', { className: 'term-line term-fetch' }, [
            el('span', { className: 'term-key', text: 'Uptime:' }), ' ',
            el('span', { className: 'term-uptime', text: neofetchUptime((Date.now() - bootedAt) / 1000) }),
          ]);
        }
        return el('p', { className: 'term-line term-fetch' }, colon > 0 && colon < 16
          ? [el('span', { className: 'term-key', text: entry.text.slice(0, colon + 1) }), entry.text.slice(colon + 1)]
          : [el('span', { className: 'term-lead', text: entry.text })]);
      }
      // neofetch's colour blocks: fixed, empty spans (terminal.css colours them).
      if (entry.kind === 'swatch') {
        return el('p', { className: 'term-line term-fetch term-swatch', attrs: { 'aria-hidden': 'true' } },
          Array.from({ length: 16 }, () => el('span')));
      }
      // git log: the commit hash in the brand color.
      if (entry.kind === 'git') {
        return el('p', { className: 'term-line term-git' }, [el('span', { className: 'term-lead', text: entry.text.slice(0, 7) }), entry.text.slice(7)]);
      }
      return el('p', { className: `term-line term-${entry.kind}`, text: entry.text });
    }

    function trimOutput() {
      while (output.childElementCount > LIMITS.terminalLines) output.firstElementChild.remove();
    }

    function scrollToEnd() {
      body.scrollTop = body.scrollHeight;
    }

    function updateMirror() {
      // sudo's password is never shown, not even as dots, like the real thing.
      const value = pendingSudo ? '' : input.value;
      const caret = typeof input.selectionStart === 'number' ? input.selectionStart : value.length;
      before.textContent = value.slice(0, caret);
      after.textContent = value.slice(caret);
    }

    function show(lines) {
      const fragment = document.createDocumentFragment();
      for (const entry of lines) fragment.appendChild(renderLine(entry));
      output.appendChild(fragment);
      trimOutput();
      scrollToEnd();
    }

    function print(lines) {
      show(lines);
      shellState.transcript = appendLines(shellState.transcript, lines);
      save();
    }

    // Types lines out like a fast terminal: a command's prompt appears at once and its
    // text is typed; output lines follow quicker. Shared by every shell; today it types
    // the lines a page adds on arrival (tty1's "cd <dir>" and "resumed"). The transcript
    // takes the full lines first, so leaving mid-typing loses nothing, and the prompt
    // waits (.is-busy) until typing ends. Reduced motion prints at once.
    let typing = null;
    function typeOut(lines) {
      shellState.transcript = appendLines(shellState.transcript, lines);
      save();
      if (reducedMotion) {
        show(lines);
        return Promise.resolve();
      }
      return busyWhile(() => typeLines(lines));
    }

    // Renders lines with the typing effect (no transcript change; callers keep the lines).
    async function typeLines(lines) {
      for (const entry of lines) {
        const command = entry.kind === 'cmd';
        const node = renderLine({ ...entry, text: '' });
        const target = command ? node.lastChild : node;
        output.appendChild(node);
        trimOutput();
        const step = command ? 1 : TYPE.outStep;
        for (let i = step; i < entry.text.length + step; i += step) {
          if (!alive) return;
          target.textContent = entry.text.slice(0, i);
          scrollToEnd();
          await wait(command ? TYPE.cmd : TYPE.out);
        }
        await wait(command ? TYPE.afterCmd : TYPE.afterOut);
      }
    }

    // Runs an animation with the prompt hidden (.is-busy), after any one already running.
    function busyWhile(task) {
      const previous = typing || Promise.resolve();
      const run = previous.then(() => {
        root.classList.add('is-busy');
        return task();
      });
      typing = run.finally(() => {
        if (typing === current) typing = null;
        root.classList.remove('is-busy');
        window.requestAnimationFrame(scrollToEnd);
      });
      const current = typing;
      return typing;
    }

    // ---------- Window management ----------

    function applyWindow() {
      const win = shellState.window;
      root.classList.toggle('is-floating', win.floating);
      root.classList.toggle('is-minimized', win.minimized);
      if (primary) secondButton.setAttribute('aria-label', win.floating ? 'Dock console' : 'Pop out console');
      minimizeButton.setAttribute('aria-label', win.minimized ? `Restore ${id}` : `Minimize ${id}`);
      minimizeButton.setAttribute('aria-expanded', win.minimized ? 'false' : 'true');
      if (win.floating) {
        shellState.window = clampWindow(win, window.innerWidth, window.innerHeight);
        root.style.left = `${shellState.window.x}px`;
        root.style.top = `${shellState.window.y}px`;
        root.style.width = `${shellState.window.w}px`;
        root.style.height = `${shellState.window.h}px`;
      } else {
        for (const property of ['left', 'top', 'width', 'height']) root.style.removeProperty(property);
      }
    }

    function setFloating(floating) {
      if (!primary) return;
      const win = shellState.window;
      if (floating && !win.floating) {
        // Pop out where it sits, at no more than the default window size.
        const rect = root.getBoundingClientRect();
        win.x = rect.left;
        win.y = rect.top;
        win.w = Math.min(rect.width, TERMINAL_WINDOW.defaultWidth);
        win.h = Math.min(win.minimized ? win.h : rect.height, TERMINAL_WINDOW.defaultHeight);
      }
      win.floating = floating;
      applyWindow();
      save();
    }

    // Spawned shells on the lab page (owner request, October 15, 2026): each one shrinks
    // into its title bar while gliding to a spot beside tty1's minimized bar (tty1, tty2,
    // tty3 in a row), and on the way back to Layer 1 glides home and opens up again. The
    // glide animates the window's own left, top, width and height (the Web Animations
    // API, no extra styles), then the stored window takes over. home keeps where it was.
    const GLIDE_MS = 600;
    function glide(from, to, done) {
      if (reducedMotion || typeof root.animate !== 'function') {
        done();
        return;
      }
      const frame = (r) => ({ left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
      root.classList.add('is-gliding');
      let finished = false;
      const end = () => {
        if (finished || !alive) return;
        finished = true;
        root.classList.remove('is-gliding');
        done();
      };
      const animation = root.animate([frame(from), frame(to)], { duration: GLIDE_MS, easing: 'cubic-bezier(0.5, 0, 0.2, 1)' });
      animation.onfinish = end;
      animation.oncancel = end;
      // Safety net if the animation never reports its end (a hidden tab, say).
      window.setTimeout(end, GLIDE_MS + 600);
    }

    function barHeight() {
      return bar.offsetHeight || TERMINAL_WINDOW.barHeight;
    }

    // Tucks this (floating, open) shell into a bar at slot { x, y, w }.
    function parkBeside(slot) {
      const win = shellState.window;
      if (!win.floating || win.minimized) return;
      const from = { x: win.x, y: win.y, w: win.w, h: win.h };
      const to = clampWindow({ ...win, x: slot.x, y: slot.y, w: slot.w, h: barHeight() }, window.innerWidth, window.innerHeight);
      glide(from, { x: to.x, y: to.y, w: to.w, h: barHeight() }, () => {
        if (page !== 'lab') return; // left mid-glide: the window stays open where it was
        Object.assign(shellState.window, { home: from, x: to.x, y: to.y, w: to.w, minimized: true, parked: true });
        applyWindow();
        save();
      });
    }

    // Where the window shows now: a minimized one is just its title bar.
    function displayed() {
      const win = shellState.window;
      return { x: win.x, y: win.y, w: win.w, h: win.minimized ? barHeight() : win.h };
    }

    // The automatic layout's moves (arrange): open (or move) to a frame, gliding there.
    function arrangeTo(frame) {
      // A docked tty1 pops out first (applyWindow replaces the window object, so it is
      // read again after).
      if (primary && !shellState.window.floating) setFloating(true);
      const win = shellState.window;
      const from = displayed();
      delete win.home;
      Object.assign(win, { minimized: false, parked: false, x: frame.x, y: frame.y, w: frame.w, h: frame.h });
      applyWindow();
      save();
      const now = shellState.window;
      if (from.x === now.x && from.y === now.y && from.w === now.w && from.h === now.h) return;
      glide(from, { x: now.x, y: now.y, w: now.w, h: now.h }, () => applyWindow());
    }

    // ... or tuck into a title bar at slot { x, y, w }, keeping where it was as home.
    function tuckTo(slot, { instant = false } = {}) {
      const win = shellState.window;
      if (!win.floating) return;
      const from = displayed();
      const home = win.minimized ? win.home : { x: win.x, y: win.y, w: win.w, h: win.h };
      const to = clampWindow({ ...win, x: slot.x, y: slot.y, w: slot.w }, window.innerWidth, window.innerHeight);
      const settle = () => {
        Object.assign(shellState.window, { x: to.x, y: to.y, w: to.w, minimized: true, parked: false });
        if (home) shellState.window.home = home;
        applyWindow();
        save();
      };
      if (instant) settle();
      else glide(from, { x: to.x, y: to.y, w: to.w, h: barHeight() }, settle);
    }

    // The way back: from its bar to where it was, opening up as it goes.
    function unparkHome() {
      const win = shellState.window;
      const home = win.home;
      if (!home) return;
      const from = { x: win.x, y: win.y, w: win.w, h: barHeight() };
      delete win.home;
      Object.assign(win, { minimized: false, parked: false, x: home.x, y: home.y, w: home.w, h: home.h });
      applyWindow();
      save();
      const to = { x: shellState.window.x, y: shellState.window.y, w: shellState.window.w, h: shellState.window.h };
      glide(from, to, () => applyWindow());
    }

    listen(secondButton, 'click', () => {
      shellState.window.auto = false;
      if (primary) setFloating(!shellState.window.floating);
      else close(id);
    });
    listen(minimizeButton, 'click', () => {
      shellState.window.auto = false;
      // A shell the lab tucked beside tty1 opens back where it came from.
      if (shellState.window.minimized && shellState.window.home) {
        unparkHome();
        shellState.window.parked = false;
        save();
        input.focus({ preventScroll: true });
        return;
      }
      shellState.window.minimized = !shellState.window.minimized;
      // The visitor's own choice: a later Layer 1 page leaves it as they set it.
      shellState.window.parked = false;
      applyWindow();
      save();
      if (!shellState.window.minimized) input.focus({ preventScroll: true });
    });
    listen(root, 'pointerdown', () => bringToFront(id));

    // Drag by the title bar. A docked tty1 pops out on the first drag.
    let drag = null;
    listen(bar, 'pointerdown', (event) => {
      if (event.button !== 0 || event.target.closest('button')) return;
      if (!shellState.window.floating) {
        shellState.window.auto = false; // popped out by hand: arrange must not dock it again
        setFloating(true);
      }
      const win = shellState.window;
      // Keep the grab point on the (possibly just shrunk) title bar.
      const dx = Math.max(8, Math.min(event.clientX - win.x, win.w - 48));
      const dy = Math.max(4, Math.min(event.clientY - win.y, TERMINAL_WINDOW.barHeight - 4));
      drag = { id: event.pointerId, dx, dy };
      try {
        bar.setPointerCapture(event.pointerId);
      } catch {
        // Pointer already released; the drag simply ends on the next pointerup.
      }
      root.classList.add('is-dragging');
      event.preventDefault();
    });
    listen(bar, 'pointermove', (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      shellState.window.auto = false; // the visitor placed it: the layout leaves it alone
      shellState.window.x = event.clientX - drag.dx;
      shellState.window.y = event.clientY - drag.dy;
      applyWindow();
    });
    const endDrag = (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      drag = null;
      root.classList.remove('is-dragging');
      save();
    };
    listen(bar, 'pointerup', endDrag);
    listen(bar, 'pointercancel', endDrag);

    // Resize from any edge or corner while floating (owner request, October 15, 2026):
    // eight grips along the window's inside edge (terminal.css shows them only while it
    // floats and is open). The opposite edge stays put; sizes stop at the minimum and are
    // clamped to the viewport like every window value (doctrine section 9).
    let sizing = null;
    const EDGES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
    for (const edge of EDGES) {
      const grip = el('span', { className: `console-grip console-grip-${edge}`, attrs: { 'aria-hidden': 'true' } });
      root.appendChild(grip);
      listen(grip, 'pointerdown', (event) => {
        const win = shellState.window;
        if (event.button !== 0 || !win.floating || win.minimized) return;
        sizing = { id: event.pointerId, edge, x0: event.clientX, y0: event.clientY, start: { ...win } };
        win.auto = false;
        try {
          grip.setPointerCapture(event.pointerId);
        } catch {
          // Pointer already released; the resize simply ends on the next pointerup.
        }
        root.classList.add('is-resizing');
        event.preventDefault();
      });
      listen(grip, 'pointermove', (event) => {
        if (!sizing || event.pointerId !== sizing.id) return;
        const { start } = sizing;
        const dx = event.clientX - sizing.x0;
        const dy = event.clientY - sizing.y0;
        const win = shellState.window;
        const minW = TERMINAL_WINDOW.minWidth;
        const minH = TERMINAL_WINDOW.minHeight;
        if (edge.includes('e')) win.w = Math.max(minW, start.w + dx);
        if (edge.includes('s')) win.h = Math.max(minH, start.h + dy);
        if (edge.includes('w')) {
          // No further left than the viewport's edge, so the right edge holds still.
          win.w = Math.max(minW, Math.min(start.w - dx, start.x + start.w));
          win.x = start.x + start.w - win.w;
        }
        if (edge.includes('n')) {
          win.h = Math.max(minH, Math.min(start.h - dy, start.y + start.h));
          win.y = start.y + start.h - win.h;
        }
        applyWindow();
      });
      const endSizing = (event) => {
        if (!sizing || event.pointerId !== sizing.id) return;
        sizing = null;
        root.classList.remove('is-resizing');
        save();
      };
      listen(grip, 'pointerup', endSizing);
      listen(grip, 'pointercancel', endSizing);
    }

    // Record a size change made any other way while floating (a docked tty1's CSS resize
    // handle is the vertical one on its output, so this mostly catches layout changes).
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(() => {
        const win = shellState.window;
        // Not mid-glide either: those sizes are the animation's, not the window's.
        if (!win.floating || win.minimized || drag || sizing || root.classList.contains('is-gliding')) return;
        const w = root.offsetWidth;
        const h = root.offsetHeight;
        if (w !== win.w || h !== win.h) {
          win.w = w;
          win.h = h;
          save();
        }
      });
      observer.observe(root);
      cleanups.push(() => observer.disconnect());
    }

    listen(window, 'resize', () => {
      if (shellState.window.floating) applyWindow();
    });

    // ---------- Commands ----------

    function context() {
      return {
        page,
        shell: id,
        oldpwd: state.oldpwd,
        background: currentBackground(),
        theme: currentTheme(),
        found: foundEggs(),
        // This shell's stored command lines: already validated, never raw input.
        history: shellState.transcript.filter((entry) => entry.kind === 'cmd' && entry.text).map((entry) => entry.text),
        uptime: (Date.now() - bootedAt) / 1000,
        now: Date.now(),
        root: isRoot,
        vm: layer2 ? layer2.frontGuest() : null,
        vms: layer2 ? layer2.runningGuests() : readVms().vms.map((vm) => vm.id),
        unlocked: unlockedGuests(),
        processes: publicTable(),
        nextPid,
      };
    }

    function run(raw) {
      const result = execute(raw, context());
      nextPid += 1; // every command line gets the next PID, as ps shows
      if (raw.trim().length === 0 && result.lines.length === 0) {
        print([cmdLine('')]);
        return;
      }

      if (history[history.length - 1] !== raw) history.push(raw);
      if (history.length > LIMITS.terminalHistory) history.shift();
      historyIndex = history.length;

      if (result.action && result.action.type === 'clear') {
        output.replaceChildren();
        if (log && log.isConnected) log.remove();
        shellState.transcript = [];
        save();
        return;
      }

      // Shown as typed in this page view; kept only in its validated form, so text that
      // is not a command (a password typed by accident, say) never reaches storage.
      show([cmdLine(raw.slice(0, LIMITS.terminalLineLength)), ...result.lines]);
      shellState.transcript = appendLines(shellState.transcript, [cmdLine(result.valid ? result.echo : NOT_KEPT), ...result.lines]);
      save();
      // The terminal's bell for a command that failed, seen on the circuit board's buzzer
      // (ui/bg-circuit.js). It says no more than that. Never from a sudo prompt.
      if (result.lines.some((line) => line.kind === 'err')) document.dispatchEvent(new Event('rwa:bell'));
      apply(result);
    }

    // A command line as the prompt showed it: the directory, and root's prompt if root.
    function cmdLine(text) {
      return isRoot ? { kind: 'cmd', text, cwd, root: true } : { kind: 'cmd', text, cwd };
    }

    // Applies a result's easter egg and action (its lines are already printed).
    function apply(result) {
      // An easter egg found for the first time: say so (ui/hunt.js).
      const found = result.egg ? recordEgg(result.egg) : null;
      if (found) print([found]);

      const action = result.action;
      if (!action) return;
      if (action.type === 'goto') goto(action);
      else if (action.type === 'reboot') reboot();
      else if (action.type === 'spawn') spawn(api);
      else if (action.type === 'hello') helloWorld(api);
      else if (action.type === 'matrix') print([toggleMatrixBackground({ reducedMotion })]);
      else if (action.type === 'background') {
        const lines = setBackground(action.id, { reducedMotion });
        if (lines.length) print(lines);
      }
      else if (action.type === 'theme') setTheme(action.id);
      else if (action.type === 'hide') {
        const line = togglePageHidden();
        // Said where the visitor can read it: tty1, if hide was typed in a shell it hid.
        const primary = shells.get('tty1');
        if (primary && primary !== api && document.documentElement.classList.contains(PAGE_HIDDEN)) primary.print([line]);
        else print([line]);
      }
      else if (action.type === 'hunt-reset') resetHunt();
      else if (action.type === 'rmrf') runRmRf({ shell: api });
      else if (action.type === 'sudo') sudo(action.inner, action.via === 'su' ? 'su' : 'sudo');
      else if (action.type === 'unroot') setRoot(false);
      else if (action.type === 'sudo-forget') removeKey(store, SESSION_KEYS.sudoAt);
      else if (action.type === 'btop') openBtop(api);
      else if (action.type === 'vm-start') startVm(action.guest, api);
      else if (action.type === 'vm-unlock') {
        if (action.keyFile) unlockImages(action.guests);
        else askPassword({ via: 'vm', guests: action.guests, tries: 0 });
      }
      else if (action.type === 'missions-reset') resetMissions();
      else if (action.type === 'vm-lock') {
        lockGuests(action.guests);
        if (layer2) layer2.refreshGuests([]);
      }
      else if (action.type === 'vm-stop') {
        if (layer2) layer2.stopGuest(action.guest);
        else dropVm(action.guest);
      }
      else if (action.type === 'screensaver') {
        // A moment's pause, so the key that ran the command does not wake it at once.
        window.setTimeout(() => {
          const error = activateScreensaver();
          if (error) print([{ kind: 'err', text: error }]);
        }, 250);
      }
      else if (action.type === 'kill') {
        for (const pid of action.pids) {
          const error = signalProcess(pid, action.signal);
          if (error) print([{ kind: 'err', text: `bash: kill: (${pid}) - ${error}` }]);
        }
      }
      else if (action.type === 'forkbomb') {
        runForkBomb({ shell: api, spawn: () => forkShell(api), reboot: () => reboot({ home: true }), reducedMotion });
      }
      else if (action.type === 'exit') window.setTimeout(() => close(id), 300);
    }

    // ---------- sudo and su (owner request; groundwork for Layer 2) ----------
    // They behave as on Linux. sudo <command> asks for the visitor's password and runs
    // that one command as root; the shell stays the visitor's, and for a while sudo
    // remembers the password (SUDO_REMEMBER_MS). sudo su, sudo -i and sudo -s open a root
    // shell. su asks for root's password ("Password:") and opens a root shell, or with -c
    // runs one command. In a root shell nothing asks again; exit leaves it.
    // The password is never shown, stored, kept in history or logged: only
    // features/puzzles.js sees it, to compare its SHA-256 with data/puzzles.js. A wrong one
    // waits a moment, as PAM does; sudo then allows three tries in all, su just fails.
    // Escape or Ctrl+C cancels. Root is cosmetic: the prompt, whoami, and what rm does.
    // The same prompt asks for the lab's image passphrase (via 'vm', for vm unlock), as
    // cryptsetup does: three tries, "No key available with this passphrase."

    function sudo(inner, via) {
      if (isRoot || (via === 'sudo' && sudoRemembered())) {
        elevated(inner, via);
        return;
      }
      askPassword({ inner, via, tries: 0 });
    }

    function askPassword(pending) {
      pendingSudo = pending;
      root.classList.add('is-secret');
      refreshPrompt();
      updateMirror();
    }

    // sudo asks for the visitor's password; su asks for root's, the way each really does.
    function passwordPrompt(via) {
      if (via === 'vm') return 'Enter passphrase for vm-images:';
      return via === 'su' ? 'Password:' : `[sudo] password for ${TERMINAL_USER}:`;
    }

    // The image passphrase or root's key file opened these guests (ids validated by the
    // engine): remember them, say so, and turn the lab's cards over.
    function unlockImages(guests) {
      const opened = unlockGuests(guests);
      print(opened.map((guest) => ({ kind: 'ok', text: `vm-images/${guest}.img: unlocked` })));
      if (layer2) layer2.refreshGuests(opened);
    }

    function endPassword() {
      pendingSudo = undefined;
      root.classList.remove('is-secret');
      refreshPrompt();
    }

    async function submitPassword(raw) {
      const pending = pendingSudo;
      endPassword();
      print([{ kind: 'out', text: passwordPrompt(pending.via) }]);
      api.setBusy(true);
      const accepted = await matchesPuzzle(raw, pending.via === 'vm' ? PUZZLES.vmImages.sha256 : PUZZLES.root.sha256);
      if (!accepted) await wait(FAIL_DELAY_MS);
      api.setBusy(false);
      api.focus();
      if (accepted) {
        if (pending.via === 'vm') unlockImages(pending.guests);
        else elevated(pending.inner, pending.via);
        return;
      }
      if (pending.via === 'vm') {
        const tries = pending.tries + 1;
        print([{ kind: 'err', text: 'No key available with this passphrase.' }]);
        if (tries < SUDO_TRIES) askPassword({ ...pending, tries });
        return;
      }
      if (pending.via === 'su') {
        print([{ kind: 'err', text: 'su: Authentication failure' }]);
        return;
      }
      const tries = pending.tries + 1;
      if (tries < SUDO_TRIES) {
        print([{ kind: 'out', text: 'Sorry, try again.' }]);
        askPassword({ ...pending, tries });
        return;
      }
      print([{ kind: 'err', text: `sudo: ${SUDO_TRIES} incorrect password attempts` }]);
    }

    // The password was accepted (or was not needed): open a root shell, or run the one
    // command as root.
    function elevated(inner, via) {
      if (via === 'sudo' && !isRoot) rememberSudo();
      if (inner === null) {
        if (!isRoot) setRoot(true);
        return;
      }
      if (inner === 'unknown') {
        print([{ kind: 'err', text: `${via === 'su' ? 'bash' : 'sudo'}: command not found` }]);
        return;
      }
      // inner is the engine's own validated echo of the command, never raw input.
      const result = execute(inner, { ...context(), root: true });
      if (result.action && result.action.type === 'clear') {
        run('clear');
        return;
      }
      print(result.lines);
      apply(result);
    }

    listen(input, 'keydown', (event) => {
      // A full-screen program (btop) gets every key while it runs.
      if (grabbed) {
        grabbed.onKey(event);
        return;
      }
      if (pendingSudo) {
        if (event.key === 'Enter') {
          event.preventDefault();
          const raw = input.value;
          input.value = '';
          submitPassword(raw);
        } else if (event.key === 'Escape' || (event.key === 'c' && event.ctrlKey)) {
          event.preventDefault();
          input.value = '';
          const { via } = pendingSudo;
          endPassword();
          print([{ kind: 'out', text: `${passwordPrompt(via)} ^C` }]);
        } else if (event.key === 'Tab' || event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          // No completion or history while typing a password.
          event.preventDefault();
        }
        window.requestAnimationFrame(updateMirror);
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        const raw = input.value;
        input.value = '';
        run(raw);
      } else if (event.key === 'ArrowUp') {
        if (history.length === 0) return;
        event.preventDefault();
        historyIndex = Math.max(0, historyIndex - 1);
        input.value = history[historyIndex];
      } else if (event.key === 'ArrowDown') {
        if (history.length === 0) return;
        event.preventDefault();
        historyIndex = Math.min(history.length, historyIndex + 1);
        input.value = historyIndex === history.length ? '' : history[historyIndex];
      } else if (event.key === 'Tab' && input.value.length > 0) {
        const completed = complete(input.value, { page });
        if (completed) {
          event.preventDefault();
          input.value = completed;
        }
      } else if (event.key === 'l' && event.ctrlKey) {
        event.preventDefault();
        run('clear');
      }
      window.requestAnimationFrame(updateMirror);
    });
    for (const type of ['input', 'keyup', 'click', 'select']) listen(input, type, updateMirror);
    listen(input, 'focus', () => { root.classList.add('is-focused'); bringToFront(id); updateMirror(); });
    listen(input, 'blur', () => root.classList.remove('is-focused'));

    // Clicking the console focuses the prompt unless the visitor is selecting text.
    listen(body, 'mouseup', () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) input.focus({ preventScroll: true });
    });

    // ---------- Restore ----------

    show(shellState.transcript);
    applyWindow();
    updateMirror();

    // Animation helpers: live lines are on screen only until clearLive(); print() is
    // what the shell keeps.
    const liveNodes = [];
    let alive = true;
    function liveNode(node) {
      liveNodes.push(node);
      output.appendChild(node);
      scrollToEnd();
      return node;
    }

    // ---------- Full-screen programs (btop) ----------
    // grab() sends every key to the program instead of the prompt (which hides but keeps
    // focus); screen() is a block of rows the program redraws; metrics() is how many
    // characters fit. The program's text still renders only through el(), as text.
    let grabbed = null;
    let charBox = null;
    function grab(onKey, onPick) {
      grabbed = { onKey, onPick };
      input.value = '';
      root.classList.add('is-grabbed');
      updateMirror();
      return () => {
        grabbed = null;
        root.classList.remove('is-grabbed');
        window.requestAnimationFrame(scrollToEnd);
      };
    }
    function screen() {
      const node = el('div', { className: 'term-screen', attrs: { role: 'img', 'aria-label': 'btop process monitor. Up and Down select a process, t terminates it, k kills it, q quits.' } });
      output.appendChild(node);
      let pickPids = [];
      let pickStart = 0;
      node.addEventListener('click', (event) => {
        const row = event.target.closest('.btop-row');
        const index = row ? [...node.children].indexOf(row) - pickStart : -1;
        if (grabbed && grabbed.onPick && index >= 0 && index < pickPids.length) grabbed.onPick(pickPids[index]);
        input.focus({ preventScroll: true });
      });
      return {
        // rows: [[className, text], ...] per row. pids/start: which rows are processes.
        set(rows, pids = [], start = 0) {
          node.replaceChildren(...rows.map((row) => el('div', { className: 'btop-row' }, row.map(([cls, text]) => el('span', { className: cls, text })))));
          pickPids = pids;
          pickStart = start;
          scrollToEnd();
        },
        remove() {
          node.remove();
        },
      };
    }
    function metrics() {
      if (!charBox) {
        const probe = el('span', { className: 'term-screen term-probe', text: 'MMMMMMMMMM' });
        const braille = el('span', { className: 'term-screen term-probe', text: String.fromCharCode(0x28ff).repeat(10) });
        body.append(probe, braille);
        const a = probe.getBoundingClientRect();
        const b = braille.getBoundingClientRect();
        charBox = { w: a.width / 10 || 8, h: a.height || 18, braille: Math.abs(b.width - a.width) < a.width * 0.02 };
        probe.remove();
        braille.remove();
      }
      const style = window.getComputedStyle(body);
      const width = body.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const height = body.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      return { cols: Math.floor(width / charBox.w) - 1, rows: Math.floor(height / charBox.h) - 1, braille: charBox.braille };
    }

    const api = {
      id,
      // Runs a command line as if typed here (the lab's Start buttons use it).
      runCommand: (line) => run(line),
      grab,
      screen,
      metrics,
      // The login shell was killed: start a fresh session on this tty.
      relogin() {
        // A password prompt dies with the session, and so does the line being typed: once
        // the prompt is a normal one again, a half-typed password would show.
        if (pendingSudo) endPassword();
        input.value = '';
        updateMirror();
        output.replaceChildren();
        if (log && log.isConnected) log.remove();
        shellState.transcript = [];
        print([{ kind: 'ok', text: `[ ok ] ${id}: session restarted (login respawned by getty)` }]);
      },
      root,
      print,
      refreshPrompt,
      alive: () => alive,
      live(kind) {
        const node = liveNode(el('p', { className: `term-line term-${kind}` }));
        return { set: (text) => { node.textContent = String(text); scrollToEnd(); } };
      },
      block(kind) {
        const node = liveNode(el('p', { className: `term-line term-anim term-${kind}` }));
        return { set: (lines) => { node.textContent = lines.join(String.fromCharCode(10)); scrollToEnd(); } };
      },
      clearLive() {
        for (const node of liveNodes.splice(0)) node.remove();
      },
      // Moves and resizes a floating window (clamped to the viewport).
      place(x, y, w, h) {
        if (!shellState.window.floating) return;
        Object.assign(shellState.window, { x, y, w, h });
        applyWindow();
        save();
      },
      // Resizes a floating window (clamped to the viewport).
      resize(w, h) {
        if (!shellState.window.floating) return;
        shellState.window.w = w;
        shellState.window.h = h;
        applyWindow();
        save();
      },
      // Minimizes the window with a short animation (terminal.css, console-park): it
      // shrinks toward its title bar while drifting up-left, then settles minimized.
      // Waits for any typing first. Used on the lab page so the VM gets the screen.
      park() {
        if (shellState.window.minimized) return;
        let done = false;
        const finish = () => {
          if (done || !alive) return;
          done = true;
          root.classList.remove('is-parking');
          if (page !== 'lab') return; // left while it was parking: it stays open
          shellState.window.minimized = true;
          shellState.window.parked = true;
          applyWindow();
          save();
          if (reducedMotion) return;
          root.classList.add('is-parked');
          window.setTimeout(() => root.classList.remove('is-parked'), 400);
        };
        const go = () => {
          if (!alive || page !== 'lab' || shellState.window.minimized) return;
          if (reducedMotion) {
            finish();
            return;
          }
          root.classList.add('is-parking');
          const onEnd = (event) => {
            if (event.target !== root || event.animationName !== 'console-park') return;
            root.removeEventListener('animationend', onEnd);
            finish();
          };
          root.addEventListener('animationend', onEnd);
          // Safety net if the animation never reports its end (a hidden tab, say).
          window.setTimeout(finish, 1200);
        };
        const wait = () => window.setTimeout(go, 450);
        if (typing) typing.then(wait);
        else wait();
      },
      parkBeside,
      arrangeTo,
      tuckTo,
      setAuto: () => { shellState.window.auto = true; },
      // tty1 into the page, as on a phone (arrange, on a touch tablet with no side room).
      dock() {
        if (primary && shellState.window.floating) setFloating(false);
      },
      // Where this window is (or, tucked away, where its bar is), for lining bars up.
      frame: () => ({ ...shellState.window }),
      // Opens a minimized window where it was ("hide" makes sure tty1 is in view).
      open() {
        if (!shellState.window.minimized) return;
        shellState.window.minimized = false;
        shellState.window.parked = false;
        applyWindow();
        save();
      },
      // The reverse of park() (owner request, October 12, 2026): back on a Layer 1 page
      // from the lab, a tty1 the lab minimized opens again with a short expand
      // (terminal.css, console-unpark). A shell the visitor minimized stays minimized.
      unpark() {
        if (!shellState.window.minimized || !shellState.window.parked) return;
        // A spawned shell tucked beside tty1 glides home instead.
        if (shellState.window.home) {
          unparkHome();
          return;
        }
        shellState.window.minimized = false;
        shellState.window.parked = false;
        applyWindow();
        save();
        if (reducedMotion) return;
        root.classList.add('is-unparking');
        const clear = () => root.classList.remove('is-unparking');
        root.addEventListener('animationend', (event) => {
          if (event.target === root && event.animationName === 'console-unpark') clear();
        });
        // Safety net if the animation never reports its end (a hidden tab, say).
        window.setTimeout(clear, 1200);
      },
      // Runs fn once this shell has finished typing whatever it is typing now.
      afterTyping(fn) {
        if (typing) typing.then(fn);
        else fn();
      },
      setBusy(busy) {
        root.classList.toggle('is-busy', busy);
        input.disabled = busy;
        // The prompt line only takes space once it is shown again; scroll after layout
        // so it is fully in view instead of cut off at the bottom.
        if (!busy) window.requestAnimationFrame(scrollToEnd);
      },
      focus() {
        // The prompt is hidden while lines type out; focus it once it is back.
        const go = () => {
          if (!shellState.window.minimized) input.focus({ preventScroll: true });
          scrollToEnd();
        };
        if (typing) typing.then(go);
        else go();
      },
      disable() {
        input.disabled = true;
      },
      // The page has finished loading: its log joins the history, then the prompt shows.
      ready() {
        if (log && log.isConnected) {
          const cached = html.classList.contains('page-cached');
          const lines = captureLog(log, cached, cwd, fromShell, state.oldpwd || '~');
          log.remove();
          // A fresh page's log was already typed on screen by the CSS load sequence, so it
          // joins the history as is. A cached page has no log to show: type its lines.
          const shown = cached ? typeOut(lines) : (print(lines), Promise.resolve());
          // Once per machine start: a tip under the home page's startup log.
          if (page === 'home' && readJson(store, SESSION_KEYS.hintShown) !== true) {
            writeJson(store, SESSION_KEYS.hintShown, true);
            shown.then(() => print([{ kind: 'out', text: "tip: type 'help' or '?' to see commands. Curious? Try 'hello world'." }]));
          }
        }
        root.classList.add('is-ready');
        scrollToEnd();
      },
      // A page swapped in by the router (tty1 only): its load log takes the usual place
      // above the prompt, plays its load sequence (CSS), and joins the history at ready().
      adoptLog(node) {
        if (!primary || !node) return;
        if (log && log.isConnected) log.remove();
        log = node;
        body.insertBefore(node, inputLine);
        fitLogPrompt();
        root.classList.remove('is-ready');
        scrollToEnd();
      },
      destroy() {
        alive = false;
        for (const cleanup of cleanups.splice(0)) cleanup();
        root.remove();
      },
    };
    shells.set(id, api);
    return api;
  }

  // ---------- Start ----------

  // Root carried over from an earlier page shows in the top bar too.
  if (isRoot) showUser();
  // The lab page builds its hypervisor (Layer 2), loaded on demand.
  mountLab();

  for (const shellState of state.shells) {
    const shell = createShell(shellState, shellState.id === 'tty1' ? primaryRoot : buildWindow(shellState.id));
    // Spawned shells have no page load log: their prompt stays up while tty1 loads the
    // page, so they read as the same windows carried over, not new ones.
    if (shellState.id !== 'tty1') shell.ready();
  }

  // btop was running on the last page: it keeps running in the same shell, same PID,
  // with its CPU graph carried over (owner request: every shell works across pages).
  const runningBtop = savedBtop();
  if (runningBtop) openBtop(shells.get(runningBtop.shell), runningBtop);
  else removeKey(store, SESSION_KEYS.btop);

  // startup.sh's first jobs, as the home page's load sequence starts.
  startupShells();

  let swapped = false; // core/router.js has brought another page in (arrive)
  const ready = () => {
    if (isReady) return;
    isReady = true;
    // tty1 takes the keyboard on a page load. After an in-place swap the visitor may already
    // be typing in another shell, tabbing through links or looking at a screenshot, so it
    // only takes the keyboard when nothing else on the page has it. Read before the shells
    // and the lab's autostart below, which move the focus themselves.
    const held = document.activeElement;
    const free = !swapped || !held || held === document.body || held.id === 'content' || primaryRoot.contains(held);
    // The startup boot's extra room and opening are for that one boot only
    // (startupShells): a later page's load sequence must not open these windows again.
    html.classList.remove('startup-shells');
    for (const shell of shells.values()) shell.root.classList.remove('is-startup');
    for (const shell of shells.values()) shell.ready();
    for (const hook of readyHooks.splice(0)) hook();
    const finePointer = Boolean(window.matchMedia) && window.matchMedia('(pointer: fine)').matches;
    if (finePointer && free) shells.get('tty1').focus();
    // The lab gives the VM the screen: once the page has loaded, tty1 parks itself
    // (owner request). It stays one click away on its title bar.
    if (page === 'lab') parkAll();
    else {
      for (const shell of shells.values()) shell.unpark();
      // The screen may have turned while in the lab: once the bars are home, re-lay them.
      window.setTimeout(arrange, 700);
    }
  };
  // The idle screensaver is an easter egg too: waking from it counts for "hunt".
  startScreensaver({
    reducedMotion,
    onWake: (forced) => {
      if (forced) return; // the egg is going idle, not asking for it
      const found = recordEgg('screensaver');
      const primary = shells.get('tty1');
      if (found && primary) primary.print([found]);
    },
  });

  // The page's own load sequence (layers/layer1.js) runs first; the shells finish
  // loading when it ends.
  let loading = null;
  function whenLoaded() {
    if (loading) loading.disconnect();
    loading = null;
    if (!html.classList.contains('boot-run')) {
      ready();
      return;
    }
    loading = new MutationObserver(() => {
      if (!html.classList.contains('boot-run')) {
        loading.disconnect();
        loading = null;
        ready();
      }
    });
    loading.observe(html, { attributes: true, attributeFilter: ['class'] });
  }
  whenLoaded();

  // core/router.js swapped another Layer 1 page in, without a reload (owner request,
  // October 14, 2026): the shells stay exactly as they are and arrive in the new
  // directory, as a page load would have them, and tty1 plays the new page's load log.
  // next is a reviewed page id; log is that page's own load log, from our own markup,
  // and is validated by captureLog() like any other.
  function arrive(next, logNode) {
    if (!Object.hasOwn(PAGES, next)) return;
    page = next;
    swapped = true;
    cwd = PAGES[page].cwd;
    if (state.pwd && state.pwd !== cwd) state.oldpwd = state.pwd;
    state.pwd = cwd;
    fromShell = readJson(store, SESSION_KEYS.shellNav) === true;
    removeKey(store, SESSION_KEYS.shellNav);
    mountedAt = performance.now();
    primaryRoot.dataset.page = page;
    // The shells are the same windows, carried over: the new page's load sequence must
    // not replay their window-open animation (terminal.css, .shells-resumed). Without
    // this, the first swap into a page not yet loaded this session (the lab, say) blinked
    // every shell out and back in before the lab tucked them away.
    html.classList.add('shells-resumed');
    for (const shell of shells.values()) shell.refreshPrompt();
    const primary = shells.get('tty1');
    // startup.sh's spawn lines belong to a machine start only (startupShells).
    if (logNode) for (const line of logNode.querySelectorAll('.line-startup')) line.remove();
    if (primary && logNode) primary.adoptLog(logNode);
    showUser();
    save();
    isReady = false;
    // Whatever the last page still had waiting for its load to end (the lab's autostart)
    // belongs to that page, not this one.
    readyHooks.length = 0;
    // The lab builds its hypervisor again (Layer 2), as on a page load.
    if (page === 'lab') hypervisorWork('hypervisord --resume --vms saved', 38, 4.2);
    mountLab();
    whenLoaded();
  }

  // Leaving the lab for a page swapped in place: the hypervisor saves and comes down.
  function leave() {
    if (page === 'lab') hypervisorWork('hypervisord --suspend --vms running', 30, 3.6);
    if (page === 'lab' && layer2 && typeof layer2.unmountLab === 'function') layer2.unmountLab();
    // Away from the lab the session record knows the VMs (vm list, vm stop), not the layer,
    // whose windows are gone. arrive() mounts it again.
    layer2 = null;
  }

  return {
    arrive,
    leave,
    destroy() {
      window.clearTimeout(saveTimer);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      for (const shell of shells.values()) shell.destroy();
    },
  };
}
