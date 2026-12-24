// Terminal command engine. Doctrine section 7: a strict dispatcher, not a shell.
//
// Input is parsed by utils/validate.js, matched against a fixed Map of handlers, and
// arguments are checked against each command's schema before a handler runs. Handlers
// return authored output lines and, at most, one fixed UI action. Nothing here touches
// the DOM, the network, storage, or browser navigation; the UI applies actions.
// Error messages never repeat what the visitor typed.

import { parseCommand, knownId, pickKnown, hasControlChars, isPlainObject, ownField } from '../utils/validate.js';
import { COMMANDS, MODULES, PROJECTS, PAGES, PAGE_IDS, BACKGROUNDS, BACKGROUND_IDS, THEMES, THEME_IDS, EGGS, EGG_IDS, VMS, VM_IDS, VM_ENCRYPTION } from '../data/commands.js';
import { FILES, MANUAL, CHANGELOG, CERT_ROWS } from '../data/shell-text.js';
import { LIMITS, TERMINAL_USER, TERMINAL_HOST, SHELL_IDS } from '../core/constants.js';

const META = new Map(COMMANDS.map((command) => [command.name, command]));
// "31337" starts with a digit, so the command-name grammar cannot express it directly.
const ALIASES = Object.freeze({ '?': 'help', 31337: 'leet' });
// Easter egg: the classic bash fork bomb. Matched exactly (whitespace ignored, so the
// usual spacing variants work) and only ever mapped to the fixed "forkbomb" command;
// nothing in it is parsed or run. Canonical form is what the shell echoes and keeps.
const FORK_BOMB = ':(){:|:&};:';
const FORK_BOMB_ECHO = ':(){ :|:& };:';

// "open" targets: home modules (anchors on the home page), the home and projects pages,
// and each project page. "projects" opens the Projects hub, as in the Stages plan.
const TARGETS = new Map();
// A module that shares its name with a page ("projects", "writeups") opens the page.
for (const module of MODULES) {
  if (!Object.hasOwn(PAGES, module.id)) TARGETS.set(module.id, Object.freeze({ page: 'home', anchor: module.elementId, label: `module // ${module.id}` }));
}
for (const id of ['home', 'projects', 'writeups', 'lab']) TARGETS.set(id, Object.freeze({ page: id, anchor: null, label: PAGES[id].cwd }));
for (const project of PROJECTS) TARGETS.set(project.id, Object.freeze({ page: project.page, anchor: null, label: PAGES[project.page].cwd }));

const VISIBLE = COMMANDS.filter((command) => !command.hidden);
// Every file name on any page; "cat" then checks the file is in the current directory.
const FILE_NAMES = [...new Set(Object.values(FILES).flatMap((files) => Object.keys(files)))];
const ARG_SETS = new Map([
  ['targets', [...TARGETS.keys()]], ['greeting', ['world']], ['backgrounds', BACKGROUND_IDS],
  ['themes', THEME_IDS], ['hunt', ['reset']], ['git', ['log']], ['files', FILE_NAMES],
  ['manpages', VISIBLE.map((command) => command.name)],
]);
// ps views (options start with a dash, so they are matched here, not as identifiers).
const PS_MODES = new Set(['aux', 'ax', '-aux', '-e', '-A', '-ef']);
// help's usage column fits the longest visible usage.
// The help column: as wide as the usual usages, capped so one long usage (vm) cannot push
// every description off the side of a narrow console (owner bug report, October 10, 2026).
// brief: a shorter usage for this list when the full one is long (vm --help shows it all).
const helpUsage = (command) => command.brief || command.usage;
const HELP_WIDTH = Math.min(22, Math.max(...VISIBLE.map((command) => helpUsage(command).length))) + 2;
// "sudo rm -rf" is matched against fixed flags and targets only (doctrine section 7).
const RM_FLAGS = new Set(['-rf', '-fr', '-Rf', '-fR', '-rF', '-RF']);
const RM_TARGETS = new Set(['/', '/*', '*', '~', '~/', '.', '--no-preserve-root']);
// "sudo su" and friends: become root without running anything else.
const ROOT_SHELLS = new Set(['su', '-i', '-s', 'bash', 'sh']);
// su's login flags; they make no difference in a simulation without environments.
const SU_LOGIN = new Set(['-', '-l', '--login']);
const SUDO_USAGE = Object.freeze([
  'usage: sudo -h | -K | -k | -V',
  'usage: sudo [-i | -s] [<command>]',
]);
const SU_USAGE = 'usage: su [-|-l] [root] [-c <command>]';

// ---------- Simulated directory tree for cd, pwd and ls ----------
// Directories are exactly the pages' working directories ("~", "~/projects", ...).
// Paths typed by the visitor are only ever matched against this fixed map.
const DIRS = new Map(PAGE_IDS.map((id) => [PAGES[id].cwd, id]));
const PATH_ARG = /^[A-Za-z0-9~._/-]{1,128}$/;
const HOME_PATH = '/home/visitor';

function segments(path) {
  return path === '~' ? [] : path.slice(2).split('/');
}

// Resolves a cd argument against the current directory, like a real shell: "~", "/",
// absolute "~/a/b", relative "a/b", ".", "..", and trailing slashes. Returns a known
// directory or null. Every step must exist, as in a real shell: cd shows and stores the
// path as typed, so "anything/.." must not pass just because it ends somewhere known.
export function resolvePath(cwd, arg) {
  if (arg === undefined || arg === '' || arg === '~' || arg === '/') return '~';
  if (typeof arg !== 'string' || !PATH_ARG.test(arg)) return null;
  let parts;
  let rest = arg;
  if (arg.startsWith('~/')) { parts = []; rest = arg.slice(2); }
  else if (arg.startsWith(`${HOME_PATH}/`)) { parts = []; rest = arg.slice(HOME_PATH.length + 1); }
  else if (arg === HOME_PATH) return '~';
  else if (arg.startsWith('~') || arg.startsWith('/')) return null;
  else parts = segments(cwd);
  for (const part of rest.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else {
      parts.push(part);
      if (!DIRS.has(`~/${parts.join('/')}`)) return null;
    }
  }
  const path = parts.length ? `~/${parts.join('/')}` : '~';
  return DIRS.has(path) ? path : null;
}

function childDirs(cwd) {
  const depth = segments(cwd).length;
  return [...DIRS.keys()].filter((path) => path !== '~' && segments(path).length === depth + 1
    && (cwd === '~' || path.startsWith(`${cwd}/`)));
}

const absolute = (cwd) => (cwd === '~' ? HOME_PATH : `${HOME_PATH}/${cwd.slice(2)}`);

const line = (kind, text) => Object.freeze({ kind, text: String(text).slice(0, LIMITS.terminalLineLength) });
const out = (text) => line('out', text);
const ok = (text) => line('ok', text);
const err = (text) => line('err', text);

const PARSE_ERRORS = Object.freeze({
  'too-long': 'input too long',
  'control-chars': 'input contains unsupported characters',
  'non-ascii-command': "command not found. Type 'help' for available commands.",
  'invalid-command': "command not found. Type 'help' for available commands.",
  'too-many-args': 'too many arguments',
  'arg-too-long': 'argument too long',
  invalid: 'invalid input',
});

function pad(text, width) {
  return text.length >= width ? `${text} ` : text + ' '.repeat(width - text.length);
}

// "4 min", "1:07" (hours:minutes) or "2 days, 3:15", like uptime(1).
// neofetch's uptime, as neofetch writes it but down to the second, so it visibly ticks
// (owner request, October 15, 2026): "42 secs", "3 mins, 12 secs", "1 hour, 3 mins, 12
// secs", "2 days, 1 hour, 3 mins, 12 secs". ui/terminal-ui.js keeps every one on screen
// live from the machine's boot time, which only a refresh or reboot resets.
export function neofetchUptime(seconds) {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const unit = (n, name) => `${n} ${name}${n === 1 ? '' : 's'}`;
  const parts = [];
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  if (days) parts.push(unit(days, 'day'));
  if (days || hours) parts.push(unit(hours, 'hour'));
  if (days || hours || mins) parts.push(unit(mins, 'min'));
  parts.push(unit(s % 60, 'sec'));
  return parts.join(', ');
}

function formatUptime(seconds) {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const clock = `${hours % 24}:${String(minutes % 60).padStart(2, '0')}`;
  const days = Math.floor(hours / 24);
  return days ? `${days} day${days === 1 ? '' : 's'}, ${clock}` : clock;
}

// Context values come from the UI and storage, so each is validated here (doctrine section 4).
function cleanHistory(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(-LIMITS.terminalLines)
    .filter((text) => typeof text === 'string' && text.length > 0 && text.length <= LIMITS.terminalLineLength && !hasControlChars(text));
}

function cleanFound(value) {
  if (!Array.isArray(value) || value.length > EGG_IDS.length) return [];
  return [...new Set(value.filter((id) => knownId(id, EGG_IDS).ok))];
}

const ONE_YEAR_S = 365 * 24 * 3600;
function cleanSeconds(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= ONE_YEAR_S ? Math.floor(value) : 0;
}

// sudo and su: the command that would run as root, checked by this same engine. Returns
// its validated echo, or 'unknown'. Nesting (sudo sudo, su su) is not followed.
function asRoot(args, context) {
  if (args.length === 0) return null;
  if (args[0] === 'sudo' || args[0] === 'su') return 'unknown';
  const inner = execute(args.join(' '), { ...context, root: true });
  return inner.valid ? inner.echo : 'unknown';
}

// The action for sudo/su. inner: null (open a root shell), 'unknown', or the validated
// echo of one command to run as root. The UI asks for the password unless the shell is
// root already, or sudo still remembers it (ui/terminal-ui.js). The stored echo
// is built from the validated echo or fixed words only; free arguments never reach it.
function elevate(via, inner, shellEcho) {
  const echo = shellEcho || (inner === 'unknown' ? `${via} (arguments not kept)` : `${via} ${inner}`);
  return { lines: [], action: Object.freeze({ type: 'sudo', via, inner }), echo };
}

// ---------- Processes (ps, kill, btop) ----------
// The process table comes from the UI (ui/terminal-ui.js lists what is really running:
// shells, the background, the screensaver...). It is still checked here, field by field.
const PROCESS_NAME = /^[a-z0-9][a-z0-9:/._-]{0,23}$/;
const PROCESS_TTY = new Set([...SHELL_IDS, '?']); // every shell the console can open
const MAX_PROCESSES = 64;

function cleanProcesses(value) {
  if (!Array.isArray(value) || value.length > MAX_PROCESSES) return [];
  const seen = new Set();
  const list = [];
  for (const entry of value) {
    if (!isPlainObject(entry)) continue;
    // Own fields only: nothing inherited through a prototype is trusted.
    const [pid, user, name, cmd, tty, cpu, mem] = ['pid', 'user', 'name', 'cmd', 'tty', 'cpu', 'mem'].map((key) => ownField(entry, key));
    if (!Number.isInteger(pid) || pid < 1 || pid > 9999999 || seen.has(pid)) continue;
    if ((user !== 'root' && user !== 'visitor') || typeof name !== 'string' || !PROCESS_NAME.test(name)) continue;
    if (typeof cmd !== 'string' || cmd.length > 64 || hasControlChars(cmd) || typeof tty !== 'string' || !PROCESS_TTY.has(tty)) continue;
    const percent = (n) => (typeof n === 'number' && Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0);
    seen.add(pid);
    list.push({ pid, user, name, cmd, tty, cpu: percent(cpu), mem: percent(mem) });
  }
  return list;
}

// Signals kill understands: the two that matter here, by number or name.
const SIGNALS = new Map([['9', 'KILL'], ['KILL', 'KILL'], ['SIGKILL', 'KILL'], ['15', 'TERM'], ['TERM', 'TERM'], ['SIGTERM', 'TERM']]);
const SIGNAL_NUMBER = Object.freeze({ KILL: 9, TERM: 15 });
const KILL_USAGE = 'kill: usage: kill [-s sigspec | -n signum | -sigspec] pid ... or kill -l [sigspec]';
const PID_ARG = /^[0-9]{1,7}$/;

const psTime = (proc) => (proc.cpu > 3 ? '00:00:01' : '00:00:00');

// ---------- --help for every command ----------
// Linux convention: <command> --help (many also take -h; man <command> has the full page).
// The site also accepts ? and /? as a friendly extra. -h is help only where it is on Linux.
const HELP_FLAGS = new Set(['--help', '?', '/?', '-?']);
const SHORT_HELP = new Set(['sudo', 'su', 'btop', 'top', 'htop', 'man', 'neofetch', 'git', 'background', 'theme', 'hunt', 'help']);
// Help for commands without a man page (the hidden ones).
const HIDDEN_HELP = Object.freeze({
  sudo: 'Runs one command as root after asking for your password. sudo su, sudo -i and sudo -s open a root shell; sudo -k forgets the password.',
  su: "Becomes root after asking for root's password, or runs one command as root with -c.",
  rm: 'Removes files. You would need more privileges than a visitor has.',
  hello: "Says hello. Try 'hello world'.",
  eggs: 'Lists the easter eggs, spoilers and all.',
  top: 'Opens btop, the process monitor.',
  htop: 'Opens btop, the process monitor.',
});

function helpFor(name, meta, flag) {
  const text = Object.hasOwn(MANUAL, name) ? MANUAL[name].join(' ') : HIDDEN_HELP[name];
  return {
    lines: [ok(`Usage: ${meta.usage}`), out(`  ${meta.description}.`), ...(text ? [out(`  ${text}`)] : []),
      ...(Object.hasOwn(MANUAL, name) ? [out(`  See also: man ${name}`)] : [])],
    action: null,
    recognized: true,
    valid: true,
    echo: `${name} ${flag}`,
    egg: null,
  };
}

// What a rejected argument says, per argument set. Never repeats the argument.
const ARG_ERRORS = Object.freeze({
  targets: "unknown target. Try 'ls', or 'open home'.",
  files: "no such file here. Try 'ls'.",
  manpages: "no manual entry for that. Try 'man man'.",
});

const HANDLERS = new Map([
  ['help', () => ({
    lines: [
      out('available commands:'),
      // A usage longer than the column puts its description on the next line, indented.
      ...VISIBLE.flatMap((command) => (helpUsage(command).length < HELP_WIDTH
        ? [out(`  ${pad(helpUsage(command), HELP_WIDTH)}${command.description}`)]
          : [out(`  ${helpUsage(command)}`), out(`  ${pad('', HELP_WIDTH)}${command.description}`)])),
    ],
  })],
  ['ls', (args, context) => {
    const cwd = PAGES[context.page].cwd;
    const dirs = childDirs(cwd).map((path) => `${segments(path).pop()}/`);
    const dirLines = dirs.length ? [out(`  ${dirs.join('  ')}`)] : [];
    const files = Object.hasOwn(FILES, context.page) ? Object.keys(FILES[context.page]) : [];
    const fileLine = files.length ? [out(`files:  ${files.join('  ')}   (try 'cat ${files[0]}')`)] : [];
    if (context.page === 'home') {
      return { lines: [...dirLines, ...fileLine, out('modules:'), ...MODULES.map((module) => out(`  ${pad(module.id, 16)}${module.title}`))] };
    }
    if (context.page === 'lab') {
      const unlocked = new Set(context.unlocked);
      return { lines: [out('virtual machines:'), ...VMS.map((m) => out(`  ${pad(m.id, 14)}${m.os}${VM_ENCRYPTION && m.unlock && !unlocked.has(m.id) ? ' (encrypted)' : ''}`)), out("type 'vm start <vm>', or 'cd ..' to go back")] };
    }
    if (context.page === 'writeups') {
      return { lines: [...fileLine, out('writeups:'), out('  (none published yet)'), out("type 'cd ..' or 'open home'")] };
    }
    // Every project detail page has the same three modules, and a README.md.
    if (PROJECTS.some((project) => project.page === context.page)) {
      return { lines: [out('  overview  notes  screenshots'), ...fileLine, out("type 'cd ..' for all projects")] };
    }
    return {
      lines: [
        ...dirLines,
        ...fileLine,
        out('projects:'),
        ...PROJECTS.map((project) => out(`  ${pad(project.id, 16)}${project.title}`)),
        out("type 'cd <name>' to open one, or 'cd ..' to go back"),
      ],
    };
  }],
  ['pwd', (args, context) => ({ lines: [out(absolute(PAGES[context.page].cwd))] })],
  ['cd', ([arg], context) => {
    const cwd = PAGES[context.page].cwd;
    let target;
    if (arg === '-') {
      if (!context.oldpwd || !DIRS.has(context.oldpwd)) return { lines: [err('cd: OLDPWD not set')], invalid: true };
      target = context.oldpwd;
    } else {
      target = resolvePath(cwd, arg);
      if (!target) return { lines: [err("cd: no such directory. Try 'ls'.")], invalid: true };
    }
    if (target === cwd) return { lines: arg === '-' ? [out(absolute(target))] : [] };
    return {
      lines: arg === '-' ? [out(absolute(target))] : [],
      action: Object.freeze({ type: 'goto', page: DIRS.get(target), anchor: null }),
    };
  }],
  ['open', ([id]) => {
    const target = TARGETS.get(id);
    return { lines: [ok(`opening ${target.label}`)], action: Object.freeze({ type: 'goto', page: target.page, anchor: target.anchor }) };
  }],
  // No argument lists the backgrounds and marks the current one (context.background, from
  // the UI); a name asks the UI to switch (ui/backgrounds.js).
  ['background', ([id], context) => (id === undefined
    ? {
      lines: [
        out('backgrounds:'),
        ...BACKGROUNDS.map((background) => out(`  ${background.id === context.background ? '*' : ' '} ${pad(background.id, 12)}${background.description}`)),
        out("type 'background <name>' to switch"),
      ],
    }
    : { lines: [ok(`background: switching to ${id}`)], action: Object.freeze({ type: 'background', id }) })],
  ['theme', ([id], context) => (id === undefined
    ? {
      lines: [
        out('themes:'),
        ...THEMES.map((theme) => out(`  ${theme.id === context.theme ? '*' : ' '} ${pad(theme.id, 12)}${theme.description}`)),
        out("type 'theme <name>' to switch"),
      ],
    }
    : { lines: [ok(`theme: switching to ${id}`)], action: Object.freeze({ type: 'theme', id }) })],
  ['whoami', (args, context) => ({ lines: [out(context.root ? 'root' : TERMINAL_USER)] })],
  ['clear', () => ({ lines: [], action: Object.freeze({ type: 'clear' }) })],

  // ---------- Read-only commands over authored text (data/shell-text.js) ----------
  ['cat', ([name], context) => {
    const files = Object.hasOwn(FILES, context.page) ? FILES[context.page] : {};
    if (!Object.hasOwn(files, name)) return { lines: [err("cat: no such file here. Try 'ls'.")], invalid: true };
    // Blank lines hold a space so they keep their height when rendered.
    return { lines: files[name].map(([kind, text]) => line(kind, text || ' ')) };
  }],
  ['neofetch', (args, context) => {
    const earned = CERT_ROWS.filter((cert) => cert.status === 'CERTIFIED').length;
    const info = [
      `${context.root ? 'root' : TERMINAL_USER}@${TERMINAL_HOST}`,
      '-'.repeat((context.root ? 4 : TERMINAL_USER.length) + TERMINAL_HOST.length + 1),
      'OS: wafflesOS x86_64 (simulated)',
      'Host: remote hypervisor',
      'Kernel: 6.1.0-waffle',
      `Uptime: ${neofetchUptime(context.uptime)}`,
      `Packages: ${PROJECTS.length} projects`,
      `Shell: wsh (${context.shell})`,
      `Theme: ${context.theme}`,
      `Background: ${context.background}`,
      `Certs: ${earned} earned, ${CERT_ROWS.length - earned} on the way`,
      'Security: CSP strict, trackers 0',
    ];
    // The logo is the wafflesOS image, like a riced terminal's neofetch (owner request):
    // a "logo" line the console renders as that image, with the info beside it.
    // Then the colour blocks under the info, as neofetch prints them (owner request,
    // October 15, 2026): a "swatch" line the console renders as a row of colours.
    return { lines: [line('logo', ''), ...info.map((text) => line('fetch', text)), line('swatch', '')] };
  }],
  ['uptime', (args, context) => {
    const clock = new Date(context.now);
    const time = [clock.getHours(), clock.getMinutes(), clock.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
    return { lines: [out(` ${time} up ${formatUptime(context.uptime)},  1 user,  load average: 0.08, 0.03, 0.01`)] };
  }],
  // context.history: this shell's stored command lines (validated before they reach here).
  ['history', (args, context) => {
    const all = [...context.history, 'history'];
    const start = Math.max(0, all.length - LIMITS.terminalHistory);
    return { lines: all.slice(start).map((command, i) => out(`${String(start + i + 1).padStart(5)}  ${command}`)) };
  }],
  ['man', ([name]) => {
    if (name === undefined) return { lines: [err('What manual page do you want?'), out("For example, try 'man man'.")] };
    const meta = META.get(name);
    const title = `${name.toUpperCase()}(1)`;
    return {
      lines: [
        ok(`${title.padEnd(22)}${'wafflesOS Manual'.padEnd(22)}${title}`),
        ok('NAME'),
        out(`    ${meta.usage.split(' ')[0].replace(/,$/, '')} - ${meta.description}`),
        ok('SYNOPSIS'),
        out(`    ${meta.usage}`),
        ok('DESCRIPTION'),
        // One paragraph, so it wraps to the window instead of at fixed columns.
        out(`    ${MANUAL[name].join(' ')}`),
      ],
    };
  }],
  ['git', () => ({
    lines: CHANGELOG.map(([hash, message], i) => line('git', `${hash} ${i === 0 ? '(HEAD -> main) ' : ''}${message}`)),
  })],
  ['hunt', ([arg], context) => {
    if (arg === 'reset') return { lines: [ok('hunt: progress reset. happy hunting.')], action: Object.freeze({ type: 'hunt-reset' }) };
    const found = new Set(context.found);
    const lines = [ok(`egg hunt: ${found.size}/${EGGS.length} found`)];
    for (const egg of EGGS) {
      lines.push(found.has(egg.id)
        ? line('ok', `  [x] ${pad(egg.label, 16)}${egg.description}`)
        : out(`  [ ] ${pad('???', 16)}hint: ${egg.hint}`));
    }
    if (found.size === EGGS.length) lines.push(ok('every egg found. you are a legend.'));
    else if (found.size > 0) lines.push(out("type 'hunt reset' to hide them again"));
    return { lines };
  }],

  // ---------- Easter eggs (egg: the id ui/hunt.js marks as found) ----------
  // "hello world" opens a new shell and plays an ASCII animation there.
  ['hello', (args) => (args.length === 0
    ? { lines: [out(`hello, ${TERMINAL_USER}. (psst: try 'hello world')`)] }
    : { lines: [ok('hello_world: opening a fresh shell...')], action: Object.freeze({ type: 'hello' }), egg: 'hello' })],
  // The UI toggles the matrix rain and prints whether it is on or off.
  ['leet', () => ({ lines: [], action: Object.freeze({ type: 'matrix' }), egg: 'matrix' })],
  // The fork bomb crashes the simulated machine (ui/fork-bomb.js), then reboots.
  ['forkbomb', () => ({ lines: [], action: Object.freeze({ type: 'forkbomb' }), egg: 'forkbomb' })],
  // Lists every egg but itself, spoilers and all (owner request).
  ['eggs', () => ({
    lines: [
      ok('easter eggs hidden on this machine:'),
      ...EGGS.filter((egg) => egg.id !== 'eggs').map((egg) => out(`  ${pad(egg.label, 16)}${egg.description}`)),
      out("(you didn't hear it from me)"),
    ],
    egg: 'eggs',
  })],
  // sudo asks for a password (the UI prompts and checks it, features/puzzles.js); the
  // right one makes the visitor root, a cosmetic label (doctrine: whoami is presentation
  // only). The command after sudo is run through this same engine as root once the
  // password is accepted: action.inner is that command's validated echo, null for a root
  // shell (sudo su / -i / bash), or 'unknown'. Free arguments never reach the echo.
  // sudo, as on Linux: bare sudo prints its usage; sudo <command> asks for the visitor's
  // password and runs that one command as root, leaving the shell as it was; sudo su,
  // sudo -i and sudo -s open a root shell. sudo -k forgets the remembered password.
  ['sudo', (args, context) => {
    if (args.length === 0) return { lines: SUDO_USAGE.map(out), echo: 'sudo' };
    if (args.length === 1 && (args[0] === '-k' || args[0] === '-K')) {
      return { lines: [], action: Object.freeze({ type: 'sudo-forget' }), echo: `sudo ${args[0]}` };
    }
    if (ROOT_SHELLS.has(args[0]) && args.length <= 2 && (args.length === 1 || args[1] === '-')) {
      return elevate('sudo', null, ['sudo', ...args].join(' '));
    }
    return elevate('sudo', asRoot(args, context), null);
  }],
  // su, as on Linux: asks for root's password (Password:) and opens a root shell; with
  // -c it runs just that command as root. su [-|-l|--login] [root] [-c <command>]. The
  // only user on this machine besides the visitor is root.
  ['su', (args, context) => {
    let i = 0;
    while (i < args.length && SU_LOGIN.has(args[i])) i += 1;
    const words = args.slice(0, i);
    if (i < args.length && args[i] !== '-c') {
      if (args[i] !== 'root') return { lines: [err('su: user does not exist')], echo: 'su (arguments not kept)' };
      words.push('root');
      i += 1;
    }
    if (i === args.length) return elevate('su', null, ['su', ...words].join(' '));
    if (args[i] !== '-c') return { lines: [out(SU_USAGE)], echo: 'su (arguments not kept)' };
    if (i + 1 === args.length) return { lines: [err("su: option requires an argument -- 'c'"), out(SU_USAGE)], echo: 'su -c' };
    const inner = asRoot(args.slice(i + 1), context);
    return elevate('su', inner, inner === 'unknown' ? null : ['su', ...words, '-c', inner].join(' '));
  }],
  // Free arguments, compared with fixed values only. Only root gets the breakdown.
  ['rm', (args, context) => {
    const [flags, ...targets] = args;
    if (context.root && RM_FLAGS.has(flags) && targets.every((target) => RM_TARGETS.has(target))) {
      return { lines: [], action: Object.freeze({ type: 'rmrf' }), egg: 'rmrf', echo: ['rm -rf', ...targets].join(' ') };
    }
    return {
      lines: context.root
        ? [err('rm: cannot remove: No such file or directory')]
        : [err('rm: cannot remove: Permission denied'), out('(you would need more privileges for that)')],
      echo: args.length ? 'rm (arguments not kept)' : 'rm',
    };
  }],
  // ps: the real process table (context.processes). Bare ps shows only the processes on
  // this shell's terminal (its bash, btop if it runs here, ps itself), as on Linux; aux,
  // -e and -ef show everything, the same list btop shows.
  ['ps', ([mode], context) => {
    if (mode !== undefined && !PS_MODES.has(mode)) {
      return { lines: [err('ps: error: unsupported option. Try ps, ps aux, ps -e or ps -ef.')], echo: 'ps (arguments not kept)' };
    }
    const procs = context.processes;
    const self = { pid: context.nextPid, user: context.root ? 'root' : TERMINAL_USER, name: 'ps', cmd: mode ? `ps ${mode}` : 'ps', tty: context.shell, cpu: 0, mem: 0.1 };
    if (mode === undefined) {
      const mine = [...procs.filter((proc) => proc.tty === context.shell), self];
      return { lines: [out('    PID TTY          TIME CMD'), ...mine.map((proc) => out(`${String(proc.pid).padStart(7)} ${pad(proc.tty, 8)} ${psTime(proc)} ${proc.name}`))] };
    }
    const all = [...procs, self];
    if (mode === '-e' || mode === '-A') {
      return { lines: [out('    PID TTY          TIME CMD'), ...all.map((proc) => out(`${String(proc.pid).padStart(7)} ${pad(proc.tty, 8)} ${psTime(proc)} ${proc.name}`))] };
    }
    if (mode === '-ef') {
      return { lines: [out('UID          PID    PPID  C TTY          TIME CMD'), ...all.map((proc) => out(`${pad(proc.user, 8)} ${String(proc.pid).padStart(7)} ${String(proc.pid === 1 ? 0 : 1).padStart(7)} ${String(Math.round(proc.cpu)).padStart(2)} ${pad(proc.tty, 8)} ${psTime(proc)} ${proc.cmd}`))] };
    }
    return {
      lines: [
        out('USER         PID %CPU %MEM TTY      STAT COMMAND'),
        ...all.map((proc) => out(`${pad(proc.user, 8)} ${String(proc.pid).padStart(7)} ${proc.cpu.toFixed(1).padStart(4)} ${proc.mem.toFixed(1).padStart(4)} ${pad(proc.tty, 8)} ${proc.cpu > 3 ? 'R' : 'S'}    ${proc.cmd}`)),
      ],
    };
  }],
  // kill, as bash's builtin: SIGTERM by default, -9 for SIGKILL, -l lists signals. Only
  // root may signal root's processes. Free arguments: only PIDs and fixed signal names are
  // accepted, and errors never repeat what was typed. The UI applies the signal.
  ['kill', (args, context) => {
    if (args.length === 0) return { lines: [out(KILL_USAGE)], echo: 'kill' };
    if (args[0] === '-l' || args[0] === '-L') {
      return { lines: [out(' 1) SIGHUP       2) SIGINT       3) SIGQUIT      9) SIGKILL'), out('15) SIGTERM     18) SIGCONT     19) SIGSTOP')], echo: 'kill -l' };
    }
    let signal = 'TERM';
    let rest = args;
    if (args[0] === '-s' || args[0] === '-n') {
      signal = SIGNALS.get((args[1] || '').toUpperCase());
      rest = args.slice(2);
    } else if (args[0].startsWith('-')) {
      signal = SIGNALS.get(args[0].slice(1).toUpperCase());
      rest = args.slice(1);
    }
    if (!signal) return { lines: [err('bash: kill: invalid signal specification')], echo: 'kill (arguments not kept)' };
    if (rest.length === 0) return { lines: [out(KILL_USAGE)], echo: `kill -${SIGNAL_NUMBER[signal]}` };
    if (!rest.every((arg) => PID_ARG.test(arg))) {
      return { lines: [err('bash: kill: arguments must be process or job IDs')], echo: 'kill (arguments not kept)' };
    }
    const lines = [];
    const pids = [];
    for (const pid of rest.map(Number)) {
      const proc = context.processes.find((p) => p.pid === pid);
      if (!proc) lines.push(err('bash: kill: No such process'));
      else if (proc.user === 'root' && !context.root) lines.push(err(`bash: kill: (${pid}) - Operation not permitted`));
      else pids.push(pid);
    }
    // A number that is no process of ours is free text (a phone number, a PIN): not kept.
    const known = rest.every((arg) => context.processes.some((p) => p.pid === Number(arg)));
    const echo = known ? ['kill', ...(signal === 'TERM' ? [] : [`-${SIGNAL_NUMBER[signal]}`]), ...rest.map(Number)].join(' ') : 'kill (arguments not kept)';
    return { lines, action: pids.length ? Object.freeze({ type: 'kill', signal, pids: Object.freeze(pids) }) : null, echo };
  }],
  // vm: the Layer 2 hypervisor (doctrine 1.8). Lists the VMs (data/commands.js VMS),
  // powers them on and off, and unlocks encrypted ones; the UI loads Layer 2 to do it.
  // context.vm is the VM in front on the lab page and context.vms every running one; the
  // rest run behind it or sit minimized (away from the lab they are suspended). An encrypted VM (context.unlocked = the ones opened)
  // needs its key: vm unlock asks the UI for the passphrase (the cheat code), or as root
  // reads root's key file instead (owner request: the admin and testing way in); vm lock
  // undoes it. Free arguments are only compared with fixed words and VM names, never
  // echoed.
  ['vm', ([sub, name], context) => {
    const unlocked = new Set(context.unlocked);
    // VM_ENCRYPTION off (testing): nothing is encrypted, so nothing needs a key.
    const locked = (m) => VM_ENCRYPTION && Boolean(m.unlock) && !unlocked.has(m.id);
    const running = context.vms;
    const find = (raw) => VMS.find((m) => m.id === raw);
    const unknown = (word) => ({ lines: [err("vm: no such virtual machine. Try 'vm list'.")], echo: `vm ${word} (arguments not kept)` });
    // Bare "vm" anywhere but the lab goes to the lab (owner request).
    if (sub === undefined && context.page !== 'lab') {
      return { lines: [ok('vm: opening the lab...')], action: Object.freeze({ type: 'goto', page: 'lab', anchor: null }), echo: 'vm' };
    }
    if (sub === undefined || (sub === 'list' && name === undefined)) {
      const state = (m) => (m.id === context.vm ? 'running' : running.includes(m.id) ? (context.page === 'lab' ? 'running' : 'suspended') : locked(m) ? 'encrypted' : 'powered off');
      return {
        lines: [
          out(`hypervisord: ${VMS.length} virtual machines, ${running.length} running`),
          out('  NAME         IMAGE      ROLE         ADDRESS         STATE'),
          ...VMS.map((m) => out(`  ${pad(m.id, 13)}${pad(m.image, 11)}${pad(m.role, 13)}${pad(m.ip, 16)}${state(m)}`)),
        ],
        echo: sub ? 'vm list' : 'vm',
      };
    }
    if (sub === 'start' && name !== undefined) {
      const known = find(name);
      if (!known) return unknown('start');
      if (locked(known)) return { lines: [err(`vm: ${known.id}: disk image is encrypted. It needs its key (${known.unlock}).`)], echo: `vm start ${known.id}` };
      if (context.vm === known.id) return { lines: [out(`vm: ${known.id} is already running.`)], echo: `vm start ${known.id}` };
      const line = running.includes(known.id) ? `vm: resuming ${known.id}...` : `vm: powering on ${known.id} (${known.os})...`;
      return { lines: [ok(line)], action: Object.freeze({ type: 'vm-start', guest: known.id }), echo: `vm start ${known.id}` };
    }
    if (sub === 'stop') {
      // Bare: the VM in front. Named: any running VM, even from another page.
      let target = context.vm;
      if (name === undefined && !target) {
        return { lines: [out(running.length ? "vm: no virtual machine is in front. Name one: 'vm stop <vm>'." : 'vm: no virtual machine is running.')], echo: 'vm stop' };
      }
      if (name !== undefined) {
        const known = find(name);
        if (!known) return unknown('stop');
        if (!running.includes(known.id)) return { lines: [out(`vm: ${known.id} is not running.`)], echo: `vm stop ${known.id}` };
        target = known.id;
      }
      return { lines: [ok(`vm: powering off ${target}.`)], action: Object.freeze({ type: 'vm-stop', guest: target }), echo: name === undefined ? 'vm stop' : `vm stop ${target}` };
    }
    // vm reset-missions (owner request, October 11, 2026): clears mission progress so the
    // labs can be replayed. VM keys stay; vm lock takes those back.
    if (sub === 'reset-missions' && name === undefined) {
      return { lines: [ok('vm: mission progress cleared. Every ticket is open again.')], action: Object.freeze({ type: 'missions-reset' }), echo: 'vm reset-missions' };
    }
    if ((sub === 'unlock' || sub === 'lock') && name !== undefined) {
      const all = name === '--all';
      const known = all ? null : find(name);
      if (!all && !known) return unknown(sub);
      const echo = `vm ${sub} ${all ? '--all' : known.id}`;
      const pool = all ? VMS : [known];
      if (sub === 'unlock') {
        const targets = pool.filter(locked).map((m) => m.id);
        if (!targets.length) return { lines: [out(all ? 'vm: every disk image is already unlocked.' : `vm: ${known.id} is not encrypted.`)], echo };
        // keyFile: root needs no passphrase. Otherwise the UI asks for it.
        const action = Object.freeze({ type: 'vm-unlock', guests: Object.freeze(targets), keyFile: context.root });
        return { lines: context.root ? [out("vm: using root's key file /root/.vm-images.key")] : [], action, echo };
      }
      const targets = pool.filter((m) => m.unlock && !locked(m)).map((m) => m.id);
      if (!targets.length) return { lines: [out(all ? 'vm: every disk image is already encrypted.' : `vm: ${known.id} ${known.unlock ? 'is already encrypted' : 'is never encrypted'}.`)], echo };
      const busy = targets.find((id) => running.includes(id));
      if (busy) return { lines: [err(`vm: ${busy} is running. Power it off first with 'vm stop ${busy}'.`)], echo };
      return {
        lines: targets.map((id) => ok(`vm-images/${id}.img: encrypted`)),
        action: Object.freeze({ type: 'vm-lock', guests: Object.freeze(targets) }),
        echo,
      };
    }
    return { lines: [out('usage: vm [list|start <vm>|stop [vm]|unlock <vm|--all>|lock <vm|--all>]')], echo: 'vm (arguments not kept)' };
  }],
  // Hides everything but tty1, or brings it all back (ui/terminal-ui.js, togglePageHidden).
  ['hide', () => ({ lines: [], action: Object.freeze({ type: 'hide' }) })],
  // Starts the idle screensaver at once (ui/screensaver.js).
  ['screensaver', () => ({ lines: [], action: Object.freeze({ type: 'screensaver' }) })],
  // btop, and top/htop which open it too: a live process monitor (ui/btop.js).
  ['btop', () => ({ lines: [], action: Object.freeze({ type: 'btop' }) })],
  ['top', () => ({ lines: [], action: Object.freeze({ type: 'btop' }) })],
  ['htop', () => ({ lines: [], action: Object.freeze({ type: 'btop' }) })],
  ['spawn', () => ({ lines: [ok('spawning a new shell...')], action: Object.freeze({ type: 'spawn' }) })],
  // As root, exit leaves the root shell first, as it would after "sudo su".
  ['exit', (args, context) => {
    if (context.root) return { lines: [out('logout')], action: Object.freeze({ type: 'unroot' }) };
    return context.shell === 'tty1'
      ? { lines: [err("exit: tty1 is the login shell. Use 'reboot' to restart the machine.")] }
      : { lines: [ok('logout')], action: Object.freeze({ type: 'exit' }) };
  }],
  ['reboot', () => ({ lines: [ok('rebooting...')], action: Object.freeze({ type: 'reboot' }) })],
]);

// Returns { lines, action, recognized, valid, echo }.
// echo is the normalized command line to show and keep; it is only set when the whole
// input was valid, so unrecognized or rejected input is never stored.
// context.page names the page the console is on and context.shell the shell window;
// unknown values fall back to home and tty1.
export function execute(raw, context = {}) {
  const page = pickKnown(context && context.page, PAGE_IDS, 'home');
  const shell = pickKnown(context && context.shell, SHELL_IDS, 'tty1');
  // Symbol aliases that the ASCII command-name grammar cannot express.
  const forkBomb = typeof raw === 'string' && raw.length <= 64 && raw.replace(/\s+/g, '') === FORK_BOMB;
  const alias = forkBomb ? FORK_BOMB_ECHO
    : typeof raw === 'string' && Object.hasOwn(ALIASES, raw.trim()) ? raw.trim() : null;
  const parsed = parseCommand(forkBomb ? 'forkbomb' : alias ? ALIASES[alias] : raw);
  if (!parsed.ok) {
    if (parsed.reason === 'empty') return { lines: [], action: null, recognized: false, valid: false, echo: null };
    return { lines: [err(PARSE_ERRORS[parsed.reason] || PARSE_ERRORS.invalid)], action: null, recognized: false, valid: false, echo: null };
  }

  const { name, args } = parsed.value;
  const meta = META.get(name);
  const handler = HANDLERS.get(name);
  // "forkbomb" is internal: only the fork bomb syntax itself reaches it.
  if (!meta || !handler || (name === 'forkbomb' && !forkBomb)) {
    return { lines: [err(PARSE_ERRORS['invalid-command'])], action: null, recognized: false, valid: false, echo: null };
  }

  // <command> --help (or -h where Linux has it, or the site's ? and /?).
  if (args.length === 1 && name !== 'forkbomb' && name !== 'leet' && (HELP_FLAGS.has(args[0]) || (args[0] === '-h' && SHORT_HELP.has(name)))) {
    return helpFor(name, meta, args[0]);
  }

  if (args.length < meta.args.min || args.length > meta.args.max) {
    return { lines: [err(`usage: ${meta.usage}`)], action: null, recognized: true, valid: false, echo: null };
  }
  if (meta.args.oneOf) {
    const allowed = ARG_SETS.get(meta.args.oneOf);
    const check = meta.args.caseless ? (arg) => arg.toLowerCase() : (arg) => arg;
    if (!args.every((arg) => knownId(check(arg), allowed).ok)) {
      const message = Object.hasOwn(ARG_ERRORS, meta.args.oneOf) ? ARG_ERRORS[meta.args.oneOf] : `unknown target. Try '${meta.usage}'.`;
      return { lines: [err(`${name}: ${message}`)], action: null, recognized: true, valid: false, echo: null };
    }
  }

  const ctx = context || {};
  const handlerContext = {
    page,
    shell,
    oldpwd: typeof ctx.oldpwd === 'string' && DIRS.has(ctx.oldpwd) ? ctx.oldpwd : null,
    background: pickKnown(ctx.background, BACKGROUND_IDS, 'default'),
    theme: pickKnown(ctx.theme, THEME_IDS, 'cyan'),
    found: cleanFound(ctx.found),
    history: cleanHistory(ctx.history),
    uptime: cleanSeconds(ctx.uptime),
    now: typeof ctx.now === 'number' && Number.isFinite(ctx.now) ? ctx.now : Date.now(),
    // Cosmetic only: changes the prompt, whoami and what rm does to the page, and lets
    // vm unlock use root's key file (Layer 2 progress only).
    root: ctx.root === true,
    processes: cleanProcesses(ctx.processes),
    // The guest running in the VM window, if any (layers/layer2.js via the UI).
    vm: pickKnown(ctx.vm, VM_IDS, null),
    // Every running guest, in front or suspended (ui/vm-session.js); includes vm.
    vms: (() => {
      const ids = VM_IDS;
      const list = Array.isArray(ctx.vms) ? ids.filter((id) => ctx.vms.some((value) => value === id)) : [];
      const vm = pickKnown(ctx.vm, ids, null);
      return vm && !list.includes(vm) ? ids.filter((id) => id === vm || list.includes(id)) : list;
    })(),
    // Guests whose disk images this browser has unlocked (ui/lab-progress.js).
    unlocked: Array.isArray(ctx.unlocked) ? VM_IDS.filter((id) => ctx.unlocked.some((value) => value === id)) : [],
    // The PID ps itself would get.
    nextPid: Number.isInteger(ctx.nextPid) && ctx.nextPid > 0 && ctx.nextPid < 9999999 ? ctx.nextPid : 4000,
  };
  const result = handler(args, handlerContext);
  if (result.invalid) return { lines: result.lines, action: null, recognized: true, valid: false, echo: null };
  return {
    lines: result.lines,
    action: result.action || null,
    recognized: true,
    valid: true,
    // Commands with free arguments set their own echo, which never contains them.
    echo: result.echo || alias || [name, ...args].join(' '),
    // An easter egg id for ui/hunt.js to mark as found, or null.
    egg: result.egg || null,
  };
}

// Tab completion over command names, "open" targets and "cd" directories. Returns the
// completed input, or null when there is no single match.
export function complete(raw, context = {}) {
  if (typeof raw !== 'string' || raw.length > LIMITS.commandRaw) return null;
  const cdMatch = raw.match(/^cd ([A-Za-z0-9~._/-]*)$/);
  if (cdMatch) {
    const page = pickKnown(context && context.page, PAGE_IDS, 'home');
    const typed = cdMatch[1];
    const slash = typed.lastIndexOf('/');
    const base = slash === -1 ? '' : typed.slice(0, slash + 1);
    const partial = typed.slice(slash + 1);
    const parent = base === '' ? PAGES[page].cwd : resolvePath(PAGES[page].cwd, base);
    if (!parent) return null;
    const names = childDirs(parent).map((path) => segments(path).pop()).filter((name) => name.startsWith(partial));
    return names.length === 1 ? `cd ${base}${names[0]}/` : null;
  }
  // cat completes only the files in the current directory.
  const catMatch = raw.match(/^cat ([A-Za-z0-9._-]*)$/);
  if (catMatch) {
    const page = pickKnown(context && context.page, PAGE_IDS, 'home');
    const names = Object.hasOwn(FILES, page) ? Object.keys(FILES[page]).filter((name) => name.startsWith(catMatch[1])) : [];
    return names.length === 1 ? `cat ${names[0]}` : null;
  }
  if (!/^[a-z_ -]*$/.test(raw)) return null;
  const parts = raw.split(' ');
  if (parts.length === 1) {
    const matches = VISIBLE.map((command) => command.name).filter((name) => name.startsWith(parts[0]));
    return matches.length === 1 ? `${matches[0]} ` : null;
  }
  const meta = META.get(parts[0]);
  if (parts.length === 2 && meta && !meta.hidden && meta.args.oneOf) {
    const matches = ARG_SETS.get(meta.args.oneOf).filter((value) => value.startsWith(parts[1]));
    return matches.length === 1 ? `${parts[0]} ${matches[0]}` : null;
  }
  return null;
}
