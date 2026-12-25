// The default background (owner decision, October 13, 2026; it was "circuit" before): a
// printed circuit board, with pulses of light running along its traces. "background
// default" brings it back; ui/backgrounds.js starts and stops it, ui/canvas-bg.js runs
// the loop.
//
// Laid out like a real routed board (owner requests, October 14, 2026, with a real board
// layout as the reference: traces must connect things, nothing scattered at random, no
// bare pads, no big empty patches). planBoard() works on a grid, in this order:
//   1. Parts: MKb<3 first, then the power corner (owner request, December 24, 2026): the
//      connector the current comes in by, a row of transistor, coil and capacitor for each
//      phase, and the controller that switches them in turn (powerCorner). By MKb<3's
//      PCH go its BIOS chip, its crystal and its coin cell, and along the left or top edge
//      a row of connectors, each with its protection or transformer and the chip that
//      runs it (portRow; owner request, December 24, 2026). Mounting holes take the
//      corners that are left. Then the quad (QFP) and small outline (SOIC) chips and pin
//      headers, spread out, and a reset button by an edge.
//   2. Nets: each part is wired to its nearest neighbours. The facing sides of two parts
//      are joined pin to pin by a bundle of traces, routed by a small A* maze router that
//      only turns 45 degrees at a time and prefers to run alongside traces already laid,
//      so bundles hug each other the way autorouted boards do. Pins are paired in order
//      across the bundle and the shortest are routed first, so they nest without crossing.
//   3. Leftover pins: first the small parts every real board has round its chips (owner
//      request, December 24, 2026, after a review of seven real boards): a crystal beside
//      a chip that keeps time, a row of status lights behind their resistors, rows of
//      decoupling capacitors and pull-up resistors on neighbouring pins (smallRow). Then a
//      bus escaping off the edge of the board (planBus: parallel lines that jog and fan
//      around corners), or a short escape stub to a via or a test point. Every pin's
//      first cell is reserved until then, so routing never walls a pin in.
//   4. Gaps: banks of capacitors by the big chips, smaller chips dropped into free space
//      and wired up the same way, rows of series resistors across some of the buses
//      (seriesRows), then a few more mounting holes, then copper pours with stitching vias
//      over whatever is left.
//   5. Print: part numbers, chip corners, connector names and the board's own name, each
//      only where it is clear of everything else (printBoard; owner request, December 24,
//      2026, after a second review, of 34 boards).
// Traces never cross or touch: every grid point and every diagonal crossing is claimed
// once. A pin that still ends up with no wire loses its pad, so none is left bare.
// tests/bg-circuit.test.mjs checks these rules on random boards.
//
// The board is planned for the whole screen and drawn once onto an offscreen canvas, so
// each frame only copies it and draws the pulses, and resizing the window shows more or
// less of the same board. Data flows between parts over their nets as chains of cause and
// effect (makeTraffic, below); each part also works through its stubs, resistors and
// escaping buses on a slow cycle (makeAmbient), so every wire lights up now and then.
//
// Decorative only, on a transparent canvas; the part labels are fixed strings and numbers
// drawn with fillText.

import { el } from '../utils/dom.js';
import { startCanvas } from './canvas-bg.js';
import { sessionStore, readJson, writeJson } from '../core/storage.js';
import { SESSION_KEYS } from '../core/constants.js';

const CELL = 10; // grid pitch, px: trace spacing and pin pitch
const AREA_PER_PART = 75000; // px^2 of board per main part
const MIN_PARTS = 3;
const MAX_PARTS = 40;
const HERO_SIZE = [20, 22]; // MKb<3's size in cells, never smaller (owner request, October 17, 2026)
const PART_CLEARANCE = 5; // cells between main parts, room for their traces
const NEIGHBOURS = 4; // neighbours each part is wired to, at most
const NET_REACH = 90; // cells: parts further apart are not wired together
const ROUTE_STEPS = 6000; // A* expansions per trace
const LAYOUT_TRIES = 24; // layouts tried for one that is open round MKb<3 (planBoard)
const PHONE_TRIES = 8; // the same on a phone, before the power corner is let in
const ROUTE_BUDGET = 1200000; // A* expansions per board, so a huge screen stays quick
const MAX_PULSES = 240; // data on the nets
const MAX_AMBIENT = 110; // pulses on stubs, resistors and escaping buses at once
const PHASE_STEP = [0.26, 0.34]; // seconds between one phase of the power corner and the next, fixed for a board
const CLOCK_TICK = [0.5, 0.9]; // seconds between a crystal's ticks, fixed for each crystal
const FOLLOW_CYCLE = [8, 10]; // the same, for a small part's far side: it mostly follows its near side
const AMBIENT_CYCLE = [5, 7.5]; // seconds for a part to light each of those once (busier, October 16)
const HEART_PACE = 9; // MKb<3, the heart of the board, works through its lines this many times faster
const HEART_SHARE = 0.7; // share of new chains of data that start on MKb<3's buses
// MKb<3's inputs (owner request, October 15, 2026): its right side feeds data in at a
// high rate, and its bottom (power) side runs like a clock. See heroFlow.
const FEED_GAP = 0.18; // seconds between transfers fed in on its right-side buses
const RAIL_GAP = 0.45; // seconds between its bottom lines' beats, never varied
const RAIL_BEATS = 2; // beats in each of those, always the same
const RAIL_STEP = 0.12; // seconds between its quiet bottom lines' beats, in order along the side
const RAIL_RESERVE = 24; // of the quiet lines' cap, kept for those beats so they never wait
// Its quiet right-side lines (owner requests, October 15 and 16, 2026): a random choice of
// them carry data at any moment, the share drifting within this range. Lines stay lit a
// moment while their beats finish, so the real share runs about 3 points over the target:
// this range averages 42% (measured over a minute on ten boards).
const FEED_SHARE = [0.21, 0.55];
const TURNS_PER_TICK = 4; // most of those a part starts in one frame
const NEGLECT = 8; // seconds a link in view may go without data before it starts a chain
const MAX_HOPS = 10; // a chain of transfers ends after this many
const REPLY_CHANCE = 0.25; // a part answers back on the bus it was reached on
const CARRY_ON = 0.85; // chance a part passes data on once it arrives
const TAIL = 10; // dots in a pulse's tail
const AMBIENT_TAIL = 6; // shorter, on the quiet lines: a quick blip, not a streak
const TAIL_GAP = 4; // px between tail dots
// The board's palette (owner request, October 14, 2026), on the page's own black:
//   deep blue-teal #16383F  subtle background circuitry (the copper pour, chip bodies)
//   muted teal-blue #327783 circuit paths and node outlines
//   icy cyan #67DCE8        active nodes and highlights (pulses on teal paths)
//   deep violet #40345F     subtle purple circuit paths (about a third of the buses)
//   muted purple #8870B5    purple node rings and accents (vias on violet paths)
//   soft lavender #B99AFF   small purple glow effects (pulses on violet paths)
//   warm amber #E8B45B      occasional status lights: signals on power and control lines
// Two more (owner request, October 14, 2026: the pour and its stitching vias wanted a
// colour of their own that complements the rest, and the board read as three colours):
//   charcoal slate #3C424E  the copper pour: a neutral grey that leaves the colour to
//                           the paths and pulses (picked over indigo, plum, wine,
//                           mulberry, mauve, ocean blue, bronze and pine green)
//   amber, faint            its stitching vias, like gold-plated vias on a real board
// and the mounting holes, plated gold copper like the real thing (owner request, October
// 16, 2026; they were purple). `print` is the lettering on the board: white on most real
// ones, muted here (owner pick, December 25, 2026, over the paths' own teal).
const INK = Object.freeze({
  board: '22, 56, 63',
  path: '50, 119, 131',
  violet: '64, 52, 95',
  ring: '136, 112, 181',
  pour: '60, 66, 78',
  gold: '232, 180, 91',
  print: '214, 219, 216',
});
const PRINT_STRENGTH = 0.5; // muted: the parts and the data stay the brightest things
// Pulse colours, stored by index: 0 rides teal paths, 1 violet ones, 2 power and control
// lines (toneColour).
const COLORS = ['103, 220, 232', '185, 154, 255', '232, 180, 91'];
const VIOLET_SHARE = 0.32;
const toneColour = (trace) => COLORS[!trace ? 0 : trace.tone === 'gold' || trace.signal === 'power' || trace.signal === 'control' ? 2 : trace.tone === 'violet' ? 1 : 0];
// Quad chips' names, each used once a board; after that they are numbered like the rest
// (U12). Ten of them came with the board review (owner request, December 24, 2026): chips
// real boards carry that this one never named (SIO is the super I/O, BMC the remote
// management controller, CPLD the power-up sequencer). As on real boards, the work-horses
// take the large packages, the helpers the small ones, and only chips that boards carry
// several of make up the repeated block.
const BIG_NAMES = ['SoC', 'NIC', 'FPGA', 'WAFF-1', 'DSP', 'GPU', 'MCU', 'SIO', 'BMC'];
const SMALL_NAMES = ['TPM', 'ROM', 'HSM', 'PMIC', 'CODEC', 'EMMC', 'CLKGEN', 'CPLD', 'RTC'];
const BLOCK_NAMES = ['PHY', 'HUB', 'ADC', 'RETIMER'];
const CONTROLLER = 'PWM'; // the power corner's, named for how it switches the transistors
const BIG_PACKAGE = 7; // cells a side
// The ones that keep time by a crystal of their own beside them.
const CLOCKED = new Set(['PCH', 'SoC', 'NIC', 'FPGA', 'DSP', 'GPU', 'MCU', 'PHY', 'CLKGEN', 'HUB', 'RTC', 'CODEC']);
const CRYSTALS = [2, 4]; // clock sources on a board, the PCH's first
const LED_GROUPS = [1, 3]; // rows of status lights on a board
const TEST_POINTS = 0.1; // share of short stubs that end on a test pad, not a via
// Copper widths, px (owner request, December 24, 2026). On real boards the copper that
// carries the current is 3 to 10 times as wide as a signal line; ours was all one width.
const SIGNAL = 1.2;
const COPPER = Object.freeze({
  battery: 2, // the coin cell's line
  decoupling: 2.6, // to and from the capacitors
  supply: 4.5, // the power connector's lines, and each phase's way down to the power plane
  phase: 8, // transistor to coil to capacitor, where the most current runs
});
// The print (printBoard), px. Real lettering is about 1 mm tall, which would be 5 here.
const PRINT_SIZE = 7;
const PRINT_GAP = 4.5; // kept clear between it and any grid point in use
// What is printed beside a pin header, by how many pins it has.
const HEADER_NAMES = Object.freeze([
  [5, ['UART', 'I2C', 'FAN1', 'FAN2']],
  [8, ['SPI', 'SWD', 'COM1', 'AUDIO']],
  [Infinity, ['JTAG', 'GPIO', 'FPANEL', 'DEBUG', 'LPT']],
]);
const PROBE_NAMES = ['CLK', 'SDA', 'SCL', 'TX', 'RX', 'IRQ', 'CS', 'MISO', 'MOSI', 'EN']; // test points: signals, as they end live lines
const COIL_VALUES = ['R22', 'R33', 'R47', '1R0']; // printed on the power corner's coils (0.22 uH and so on)
const CAN_VALUES = ['330', '470', '560', '820']; // and on its can capacitors, uF
const FUSE_VALUES = ['10A', '15A', '20A']; // on the fuses behind the power connector
const SHUNT_VALUES = ['R002', 'R003', 'R005']; // and on the strip that measures the current, ohms
// What may stand between the power connector and the phases, in the order real boards have
// it, each with its body's length in cells along the current (powerCorner):
//   fuse   one on each line
//   diode  one on each line, so power plugged in backwards goes nowhere
//   shunt  one metal strip across all the lines, to measure the current by
const INPUT_PARTS = Object.freeze({ fuse: 3, diode: 3, shunt: 2 });
const INPUTS = Object.freeze([['fuse', 'diode'], ['fuse', 'shunt'], ['fuse'], ['shunt']]);
const SERIES_SHARE = 0.6; // of the buses between chips with room for one: a row of series resistors
const BEADS = [2, 5]; // chips on a board with a ferrite bead on their supply
// The board's own name plate, once a board. All invented. 4226 is a date code, week 42 of
// 2026; the serial number is new on every boot. The owner approved the wording (December 25, 2026).
const PLATE = Object.freeze({ name: 'WAFF-MB1', revision: 'REV 4.2', date: '4226', cols: 13, rows: 5 });

// What sits on a grid point.
const FREE = 0;
const PART = 1; // a part's body or pad
const WIRE = 2; // a trace or via
const KEEP = 3; // a pin's first cell, kept for that pin's own trace
const POUR = 4; // copper pour or mounting hole

// 8 directions, clockwise from east.
const DIRS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const dirIndex = ([dx, dy]) => DIRS.findIndex(([x, y]) => x === dx && y === dy);

// The board's randomness. planBoard() swaps in a seeded generator while it plans, so a
// session's seed always gives the same board (page to page); otherwise Math.random.
let random = Math.random;
const rand = (min, max) => min + random() * (max - min);
const randInt = (min, max) => Math.floor(rand(min, max + 1));
const sign = () => (random() < 0.5 ? -1 : 1);

// mulberry32: a small, fast seeded generator (decorative layout only, not security).
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// This session's board seed: read back as untrusted (a whole number in range) or made and
// kept now (SESSION_KEYS.bgSeed).
const SEED_MAX = 0xffffffff;
function sessionSeed() {
  const store = sessionStore();
  const kept = readJson(store, SESSION_KEYS.bgSeed);
  if (Number.isInteger(kept) && kept >= 0 && kept <= SEED_MAX) return kept;
  const fresh = Math.floor(Math.random() * SEED_MAX);
  writeJson(store, SESSION_KEYS.bgSeed, fresh);
  return fresh;
}
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const scale = (a, k) => [a[0] * k, a[1] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const same = (a, b) => a[0] === b[0] && a[1] === b[1];
// An orthogonal direction turned 90 degrees one way (s = 1) or the other (s = -1).
const turn90 = (d, s) => (s > 0 ? [-d[1], d[0]] : [d[1], -d[0]]);

function shuffle(list) {
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

// ---------- The grid ----------

// Grid points from (-margin, -margin) to (cols + margin, rows + margin); the margin lets
// a bus run a little way off the visible board. Anything outside reads as taken.
function makeGrid(cols, rows) {
  const margin = 4;
  const width = cols + 1 + margin * 2;
  const height = rows + 1 + margin * 2;
  const point = new Uint8Array(width * height);
  const crossing = new Uint8Array(width * height); // diagonal through the cell at (x, y)
  const inGrid = (x, y) => x >= -margin && y >= -margin && x <= cols + margin && y <= rows + margin;
  const at = (x, y) => (y + margin) * width + x + margin;
  let changes = 0; // counts every change, so the router can tell when its map is out of date
  return {
    changes: () => changes,
    cols,
    rows,
    width,
    margin,
    point,
    at,
    onBoard: (x, y) => x >= 0 && y >= 0 && x <= cols && y <= rows,
    get: (x, y) => (inGrid(x, y) ? point[at(x, y)] : PART),
    set: (x, y, value) => {
      if (!inGrid(x, y) || point[at(x, y)] === value) return;
      point[at(x, y)] = value;
      changes += 1;
    },
    crossed(x, y, nx, ny) {
      const cx = Math.min(x, nx);
      const cy = Math.min(y, ny);
      return inGrid(cx, cy) ? crossing[at(cx, cy)] === 1 : true;
    },
    cross(x, y, nx, ny) {
      const cx = Math.min(x, nx);
      const cy = Math.min(y, ny);
      if (inGrid(cx, cy)) crossing[at(cx, cy)] = 1;
      changes += 1;
    },
    blockCell(x, y) {
      if (inGrid(x, y)) crossing[at(x, y)] = 1;
      changes += 1;
    },
  };
}

// ---------- Parts ----------

// A chip's body in grid points (corners inclusive) and its pins: each pin sits one cell
// outside the body, with the direction a trace leaves it. Quad packages have pins on all
// four sides, the small outline ones on their two long sides.
function makeChip(x0, y0, w, h, quad) {
  const x1 = x0 + w;
  const y1 = y0 + h;
  const sides = [];
  if (quad || w >= h) {
    const xs = [];
    for (let x = x0 + 1; x < x1; x += 1) xs.push(x);
    sides.push({ out: [0, -1], pins: xs.map((x) => [x, y0 - 1]) });
    sides.push({ out: [0, 1], pins: xs.map((x) => [x, y1 + 1]) });
  }
  if (quad || h > w) {
    const ys = [];
    for (let y = y0 + 1; y < y1; y += 1) ys.push(y);
    sides.push({ out: [-1, 0], pins: ys.map((y) => [x0 - 1, y]) });
    sides.push({ out: [1, 0], pins: ys.map((y) => [x1 + 1, y]) });
  }
  return { kind: quad ? 'qfp' : 'soic', x0, y0, x1, y1, sides, label: '' };
}

// Parts with a solid body that traces must go round (the rest are rows of pads).
const BODIED = new Set(['qfp', 'soic', 'bga']);
const hasBody = (part) => BODIED.has(part.kind) || part.kind === 'port' || ['crystal', 'button', 'bulk'].includes(part.type) || (part.kind === 'power' && part.type !== 'plug');
// The small parts that stand on a supply line, not on a signal.
const ON_SUPPLY = new Set(['cap', 'bulk', 'bead']);

// Chips and connectors talk to each other over nets; the small parts and the power corner
// only hang off them. Data chains (makeTraffic) run on nets alone, everything else is a
// quiet line (makeAmbient). Exported for tests.
const isLogic = (part) => part.kind !== 'passive' && part.kind !== 'power';
export const isNet = (trace) => Boolean(trace.end) && isLogic(trace.chip) && isLogic(trace.end);
// Some of them come with their wiring decided: the ports on the edge, the parts behind
// them and the BIOS chip (`fixed`). The rest are wired to whatever is near, and only those
// count as chips MKb<3's neighbours reach (shutIn).
const joins = (part) => isLogic(part) && !part.fixed;

// The main processor: a large ball-grid package. Its balls sit under the body; the traces
// leave from fan-out points along its edges, as on a routed board.
function makeBga(x0, y0, n) {
  return { ...makeChip(x0, y0, n, n, true), kind: 'bga' };
}

// The parts of the power corner (powerCorner), all of kind 'power'. `type` says which:
//   plug   the power connector: pins only, two rows of them
//   fet    a power transistor, which its phase's controller line switches
//   coil   a power inductor, a big square body with a large pad either side
//   can    a can capacitor, round
//   fuse, diode, shunt   what the current goes through first (INPUT_PARTS)
// and one more, by the PCH: `cell`, the coin cell that keeps its clock (coinCell).
function makePower(type, corners, sides) {
  return { kind: 'power', type, ...boxOf(corners), sides, label: '' };
}

// The box between two opposite corners, given in any order.
function boxOf([[ax, ay], [bx, by]]) {
  return { x0: Math.min(ax, bx), y0: Math.min(ay, by), x1: Math.max(ax, bx), y1: Math.max(ay, by) };
}

// The connectors along the board's edge (portRow), in the order real boards wire them:
// from the plug through a part right behind it, then on to the chip that runs it.
//   lines    data lines, `wide` where there is room (Ethernet's four pairs, HDMI's four;
//            a slower Ethernet port has two pairs)
//   deep     its body, in cells from the edge, to about the scale of MKb<3
//   behind   D: a protection array, which takes the static off whatever is plugged in;
//            T: the transformer that keeps the network cable apart from the board
//   chip     the chip that runs it
const PORTS = Object.freeze({
  USB: { lines: 4, wide: 4, deep: 6, behind: 'D', thick: 2, chip: 'HUB' },
  HDMI: { lines: 4, wide: 8, deep: 5, behind: 'D', thick: 2, chip: 'GPU' },
  LAN: { lines: 4, wide: 8, deep: 7, behind: 'T', thick: 3, chip: 'NIC' },
});

// A row of through-hole header pins, two cells apart. Its traces can leave from either
// side of the row; each pin is still wired once.
function makeHeader(x0, y0, count, vertical) {
  const pins = [];
  for (let i = 0; i < count; i += 1) pins.push(vertical ? [x0, y0 + i * 2] : [x0 + i * 2, y0]);
  const [x1, y1] = pins[pins.length - 1];
  const sides = vertical
    ? [{ out: [-1, 0], pins }, { out: [1, 0], pins }]
    : [{ out: [0, -1], pins }, { out: [0, 1], pins }];
  return { kind: 'header', x0, y0, x1, y1, sides, label: '' };
}

// The small two-pad parts, all of kind 'passive': they hang off a chip's pin and never
// carry the board's data onward, so nothing routes through them. `type` says which:
//   res      a series resistor
//   cap      a ceramic capacitor: a chip's decoupling cap, or one of a bank
//   led      a status light, behind its resistor
//   bead     a ferrite bead, which keeps noise off a chip's supply
//   bulk     a block capacitor, chunky, with a solid body (makeBulk)
//   crystal  a chip's clock source (makeCrystal), with a solid body
//   button   the reset button (resetButton), with a solid body too
// Those that stand side by side with one label for all of them share a list, `row`.
// This one sits between `near` and `far`, two cells apart along `out`.
function makePassive(near, out, type = 'res') {
  const far = add(near, scale(out, 2));
  return {
    kind: 'passive',
    type,
    x0: Math.min(near[0], far[0]),
    y0: Math.min(near[1], far[1]),
    x1: Math.max(near[0], far[0]),
    y1: Math.max(near[1], far[1]),
    sides: [{ out: scale(out, -1), pins: [near] }, { out, pins: [far] }],
    label: '',
  };
}

// A block capacitor: a chunky molded body, three cells by two, on two pads five cells
// apart along `out`. The near one is its plus end.
function makeBulk(near, out) {
  const [from, to] = [add(near, out), add(near, scale(out, 4))];
  const side = [Math.abs(out[1]), Math.abs(out[0])];
  return {
    kind: 'passive', type: 'bulk',
    ...boxOf([[Math.min(from[0], to[0]) - side[0], Math.min(from[1], to[1]) - side[1]], [Math.max(from[0], to[0]) + side[0], Math.max(from[1], to[1]) + side[1]]]),
    sides: [{ out: scale(out, -1), pins: [near] }, { out, pins: [add(near, scale(out, 5))] }], label: '',
  };
}

// A crystal in a four-pad metal can, square on to two neighbouring pins of the chip it
// clocks, `gap` cells out: the near pads take the clock pair, the far pads go to ground.
function makeCrystal([p, q], out, gap) {
  const x = Math.min(p[0], q[0]);
  const y = Math.min(p[1], q[1]);
  const can = out[0]
    ? makeChip(out[0] > 0 ? x + gap + 1 : x - gap - 3, y - 1, 2, 3, false)
    : makeChip(x - 1, out[1] > 0 ? y + gap + 1 : y - gap - 3, 3, 2, false);
  return { ...can, kind: 'passive', type: 'crystal' };
}

const allPins = (part) => [...new Set(part.sides.flatMap((side) => side.pins))];
const centre = (part) => [(part.x0 + part.x1) / 2, (part.y0 + part.y1) / 2];

// Marks a part on the grid: its body (and body cells, so no diagonal cuts a corner), its
// pads, and each pin's first cell kept for that pin.
function claimPart(grid, part) {
  if (hasBody(part)) {
    for (let x = part.x0; x <= part.x1; x += 1) {
      for (let y = part.y0; y <= part.y1; y += 1) {
        grid.set(x, y, PART);
        grid.blockCell(x, y);
      }
    }
  } else {
    // Headers and resistors: the row itself, pads and the gaps between them.
    for (let x = part.x0; x <= part.x1; x += 1) {
      for (let y = part.y0; y <= part.y1; y += 1) grid.set(x, y, PART);
    }
  }
  for (const side of part.sides) {
    for (const pin of side.pins) {
      grid.set(pin[0], pin[1], PART);
      const [kx, ky] = add(pin, side.out);
      if (grid.get(kx, ky) === FREE) grid.set(kx, ky, KEEP);
    }
  }
  // The power corner's parts are drawn wider than their pins: the connector's housing, and
  // the pads that carry the current. So is a port, by the tabs that hold its shell down.
  // Nothing else may run or end under those.
  const claim = (x, y) => { if (grid.get(x, y) === FREE) grid.set(x, y, PART); };
  if (part.kind === 'port') {
    const [dx, dy] = part.sides[0].out;
    for (let k = 0; k <= Math.max(part.x1 - part.x0, part.y1 - part.y0); k += 1) {
      if (dy) for (const x of [part.x0 - 1, part.x1 + 1]) if (part.y0 + k <= part.y1) claim(x, part.y0 + k);
      if (dx) for (const y of [part.y0 - 1, part.y1 + 1]) if (part.x0 + k <= part.x1) claim(part.x0 + k, y);
    }
  }
  if (part.kind !== 'power') return;
  if (part.type === 'plug') {
    for (let x = part.x0 - 1; x <= part.x1 + 1; x += 1) for (let y = part.y0 - 1; y <= part.y1 + 1; y += 1) claim(x, y);
  } else {
    for (const { out, pins: [[px, py]] } of part.sides.slice(0, 2)) {
      claim(px + out[1], py + out[0]);
      claim(px - out[1], py - out[0]);
    }
  }
}

// True when the box (x0, y0)-(x1, y1) and `pad` cells around it are free and on the board.
function spotIsFree(grid, x0, y0, x1, y1, pad) {
  for (let x = x0 - pad; x <= x1 + pad; x += 1) {
    for (let y = y0 - pad; y <= y1 + pad; y += 1) {
      if (!grid.onBoard(x, y) || grid.get(x, y) !== FREE) return false;
    }
  }
  return true;
}

// A random main or gap-filling part, placed at a random spot (not yet checked).
function randomPart(grid, small) {
  const roll = random();
  if (!small && roll < 0.18) {
    const count = randInt(4, 10);
    const vertical = random() < 0.5;
    const span = (count - 1) * 2;
    const x0 = randInt(3, grid.cols - (vertical ? 0 : span) - 3);
    const y0 = randInt(3, grid.rows - (vertical ? span : 0) - 3);
    return makeHeader(x0, y0, count, vertical);
  }
  // Small fillers are mostly tiny packages (SOT-style, 3 x 2), with a few small QFNs.
  if (small && roll < 0.4) {
    const [w, h] = random() < 0.5 ? [3, 2] : [2, 3];
    return makeChip(randInt(3, grid.cols - w - 3), randInt(3, grid.rows - h - 3), w, h, false);
  }
  const quad = roll < (small ? 0.75 : 0.6);
  let w = quad ? randInt(small ? 4 : 7, small ? 7 : 11) : randInt(small ? 4 : 6, small ? 7 : 12);
  let h = quad ? w : randInt(3, 4);
  if (!quad && random() < 0.4) [w, h] = [h, w];
  const x0 = randInt(3, grid.cols - w - 3);
  const y0 = randInt(3, grid.rows - h - 3);
  return makeChip(x0, y0, w, h, quad);
}

// ---------- Routing ----------

// The A* maze router: from one pin's first cell to another's, turning at most 45 degrees
// per step, with a cost for turning and a discount for running beside an existing trace.
// Its search arrays are allocated once per board and reused through a run stamp.
function makeRouter(grid) {
  const size = grid.point.length * 8;
  const cost = new Float32Array(size);
  const seen = new Uint32Array(size);
  const done = new Uint32Array(size);
  const prev = new Int32Array(size);
  const heapKey = [];
  const heapState = [];
  let run = 0;

  function push(key, state) {
    let i = heapKey.length;
    heapKey.push(key);
    heapState.push(state);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (heapKey[parent] <= key) break;
      heapKey[i] = heapKey[parent];
      heapState[i] = heapState[parent];
      i = parent;
    }
    heapKey[i] = key;
    heapState[i] = state;
  }

  function pop() {
    const top = heapState[0];
    const key = heapKey.pop();
    const state = heapState.pop();
    const n = heapKey.length;
    if (n) {
      let i = 0;
      for (;;) {
        let child = i * 2 + 1;
        if (child >= n) break;
        if (child + 1 < n && heapKey[child + 1] < heapKey[child]) child += 1;
        if (heapKey[child] >= key) break;
        heapKey[i] = heapKey[child];
        heapState[i] = heapState[child];
        i = child;
      }
      heapKey[i] = key;
      heapState[i] = state;
    }
    return top;
  }

  const hugs = (x, y) => grid.get(x + 1, y) === WIRE || grid.get(x - 1, y) === WIRE
    || grid.get(x, y + 1) === WIRE || grid.get(x, y - 1) === WIRE;

  // A search with no way through looks everywhere before it gives up, and a walled-in chip
  // tries one neighbour after another: that was most of the time a board took. So once
  // enough has been spent on failed searches (more than the map costs), the free cells are
  // mapped into regions no trace can cross between, and until something else is laid, pins
  // with no region in common are turned down at once.
  const region = new Int32Array(grid.point.length);
  const open = new Int32Array(grid.point.length);
  let mappedAt = -1;
  let failedAt = -1; // the board as it was at the last failed search,
  let wasted = 0; // and the steps failed searches have taken on it
  function mapRegions() {
    region.fill(0);
    let regions = 0;
    for (let y0 = 0; y0 <= grid.rows; y0 += 1) {
      for (let x0 = 0; x0 <= grid.cols; x0 += 1) {
        const start = grid.at(x0, y0);
        if (region[start] || grid.point[start] !== FREE) continue;
        regions += 1;
        region[start] = regions;
        open[0] = start;
        let left = 1;
        while (left) {
          left -= 1;
          const p = open[left];
          const x = (p % grid.width) - grid.margin;
          const y = Math.floor(p / grid.width) - grid.margin;
          for (const [dx, dy] of DIRS) {
            const next = p + dy * grid.width + dx;
            if (grid.point[next] !== FREE || region[next] || !grid.onBoard(x + dx, y + dy)) continue;
            if (dx && dy && grid.crossed(x, y, x + dx, y + dy)) continue;
            region[next] = regions;
            open[left] = next;
            left += 1;
          }
        }
      }
    }
    mappedAt = grid.changes();
  }
  function failed(steps) {
    if (failedAt !== grid.changes()) wasted = 0;
    failedAt = grid.changes();
    wasted += steps;
    if (mappedAt !== failedAt && wasted * 4 > grid.point.length) mapRegions();
    return null;
  }
  // The regions a trace can be in one step from this cell (a pin's first cell is kept for
  // it, so it is in none itself).
  const regionsBy = (x, y) => [[0, 0], ...DIRS].map(([dx, dy]) => (grid.onBoard(x + dx, y + dy) ? region[grid.at(x + dx, y + dy)] : 0)).filter(Boolean);
  const cutOffFrom = (x, y, gx, gy) => {
    if (mappedAt !== grid.changes() || Math.max(Math.abs(x - gx), Math.abs(y - gy)) <= 1) return false;
    const near = regionsBy(gx, gy);
    return !regionsBy(x, y).some((id) => near.includes(id));
  };

  // Returns the grid points from pin `from` to pin `to`, or null. `budget` is a shared
  // counter object, spent as nodes are expanded.
  return function route(from, fromOut, to, toOut, budget) {
    const [sx, sy] = add(from, fromOut);
    const [gx, gy] = add(to, toOut);
    const usable = (v) => v === FREE || v === KEEP;
    if (!usable(grid.get(sx, sy)) || !usable(grid.get(gx, gy)) || (sx === gx && sy === gy)) return null;
    if (cutOffFrom(sx, sy, gx, gy)) return null;
    run += 1;
    heapKey.length = 0;
    heapState.length = 0;
    const startDir = dirIndex(fromOut);
    const lastDir = dirIndex(scale(toOut, -1));
    const reach = 24; // how far a trace may detour outside the box between its ends
    const minX = Math.max(0, Math.min(sx, gx) - reach);
    const maxX = Math.min(grid.cols, Math.max(sx, gx) + reach);
    const minY = Math.max(0, Math.min(sy, gy) - reach);
    const maxY = Math.min(grid.rows, Math.max(sy, gy) + reach);
    const guess = (x, y) => {
      const dx = Math.abs(x - gx);
      const dy = Math.abs(y - gy);
      return (Math.max(dx, dy) + 0.414 * Math.min(dx, dy)) * 1.15;
    };
    const first = grid.at(sx, sy) * 8 + startDir;
    cost[first] = 0;
    seen[first] = run;
    prev[first] = -1;
    push(guess(sx, sy), first);
    let steps = 0;
    while (heapKey.length) {
      const state = pop();
      if (done[state] === run) continue;
      done[state] = run;
      const p = state >> 3;
      const d = state & 7;
      const x = (p % grid.width) - grid.margin;
      const y = Math.floor(p / grid.width) - grid.margin;
      const turnIn = (lastDir - d + 8) % 8;
      if (x === gx && y === gy && (turnIn === 0 || turnIn === 1 || turnIn === 7)) {
        const points = [to];
        for (let s = state; s !== -1; s = prev[s]) {
          const q = s >> 3;
          points.push([(q % grid.width) - grid.margin, Math.floor(q / grid.width) - grid.margin]);
        }
        points.push(from);
        // The search tracks direction as well as place, so a path can loop back over
        // itself in a tight spot: such a path is no use (a trace never touches itself).
        if (new Set(points.map((point) => `${point}`)).size !== points.length) return null;
        const cuts = [];
        for (let i = 1; i < points.length; i += 1) {
          const [ax, ay] = points[i - 1];
          const [bx, by] = points[i];
          if (ax !== bx && ay !== by) cuts.push(`${Math.min(ax, bx)},${Math.min(ay, by)}`);
        }
        if (new Set(cuts).size !== cuts.length) return null;
        return points.reverse();
      }
      steps += 1;
      budget.left -= 1;
      if (steps > ROUTE_STEPS || budget.left <= 0) break;
      for (const t of [0, 1, 7]) {
        const nd = (d + t) & 7;
        const [dx, dy] = DIRS[nd];
        const nx = x + dx;
        const ny = y + dy;
        if (nx < minX || nx > maxX || ny < minY || ny > maxY) continue;
        const v = grid.get(nx, ny);
        if (!(v === FREE || (v === KEEP && nx === gx && ny === gy))) continue;
        if (dx && dy && grid.crossed(x, y, nx, ny)) continue;
        let step = dx && dy ? 1.414 : 1;
        if (t) step += 0.6;
        if (hugs(nx, ny)) step *= 0.72;
        const next = grid.at(nx, ny) * 8 + nd;
        const total = cost[state] + step;
        if (seen[next] === run && cost[next] <= total) continue;
        seen[next] = run;
        cost[next] = total;
        prev[next] = state;
        push(total + guess(nx, ny), next);
      }
    }
    return failed(steps);
  };
}

// Claims a laid trace's points (all but its two pins) and its diagonal crossings.
function claimTrace(grid, points) {
  for (let i = 1; i < points.length; i += 1) {
    const [x, y] = points[i - 1];
    const [nx, ny] = points[i];
    if (nx !== x && ny !== y) grid.cross(x, y, nx, ny);
    if (grid.get(nx, ny) !== PART) grid.set(nx, ny, WIRE);
  }
}

// Lays a trace along planned steps from a pin, stopping one step short of anything in
// the way (its own pin's kept cell is fine), or after its first step off the board.
function layTrace(grid, start, steps) {
  const points = [start];
  let [x, y] = start;
  let offBoard = false;
  for (let i = 0; i < steps.length; i += 1) {
    const [dx, dy] = steps[i];
    const nx = x + dx;
    const ny = y + dy;
    const v = grid.get(nx, ny);
    if (!(v === FREE || (v === KEEP && i === 0))) break;
    if (dx && dy && grid.crossed(x, y, nx, ny)) break;
    if (dx && dy) grid.cross(x, y, nx, ny);
    grid.set(nx, ny, WIRE);
    points.push([nx, ny]);
    x = nx;
    y = ny;
    if (!grid.onBoard(nx, ny)) {
      offBoard = true;
      break;
    }
  }
  return { points, offBoard };
}

// The steps every line of an escaping bus takes, all decided together so the lines stay
// parallel. starts: the pins, in order along the side; out: the direction they leave in.
function planBus(starts, out) {
  const lines = starts.map((pin) => ({ pos: pin, steps: [] }));
  let dir = out;
  let net = 0; // quarter turns away from "out"; kept within one either way
  const move = (line, d, n) => {
    for (let k = 0; k < n; k += 1) {
      line.steps.push(d);
      line.pos = add(line.pos, d);
    }
  };
  const straight = (n) => lines.forEach((line) => move(line, dir, n));
  // A 45 degree jog sideways and back: every line moves the same, so they stay parallel.
  const jog = (s, n) => {
    const diagonal = add(dir, turn90(dir, s));
    lines.forEach((line) => move(line, diagonal, n));
  };
  // A 90 degree turn as a staggered fan: the line furthest toward the turn bends first,
  // each line further out runs one more step before and after its bend, and the fronts
  // end level again.
  const turn = (s) => {
    const next = turn90(dir, s);
    const reach = lines.map((line) => dot(line.pos, next));
    const most = Math.max(...reach);
    const diagonal = add(dir, next);
    lines.forEach((line, i) => {
      const rank = most - reach[i];
      move(line, dir, rank);
      move(line, diagonal, 1);
      move(line, next, rank);
    });
    dir = next;
    net += s;
  };

  straight(randInt(2, 4));
  if (random() < 0.45) turn(sign());
  const runs = randInt(2, 4);
  for (let i = 0; i < runs; i += 1) {
    straight(randInt(4, 22));
    const roll = random();
    if (roll < 0.4) jog(sign(), randInt(1, 3));
    else if (roll < 0.6) turn(net === 0 ? sign() : -net);
  }
  straight(randInt(2, 8));
  // Stagger the vias every other line so they have room.
  lines.forEach((line, i) => move(line, dir, (i % 2) * 2));
  return lines.map((line) => line.steps);
}

// Every grid point along a trace, from its corners.
function cellsOf(points) {
  return points.flatMap(([x, y], i) => {
    if (!i) return [[x, y]];
    const [px, py] = points[i - 1];
    const steps = Math.max(Math.abs(x - px), Math.abs(y - py));
    return Array.from({ length: steps }, (_, k) => [px + ((x - px) / steps) * (k + 1), py + ((y - py) / steps) * (k + 1)]);
  });
}

// Drops the points where a trace runs straight on, leaving only its corners.
function corners(points) {
  return points.filter((point, i) => {
    if (i === 0 || i === points.length - 1) return true;
    const [ax, ay] = points[i - 1];
    const [bx, by] = points[i + 1];
    return (point[0] - ax) !== (bx - point[0]) || (point[1] - ay) !== (by - point[1]);
  });
}

// ---------- The board ----------

// The whole board in grid units for a cols x rows grid: parts (chips, headers,
// resistors), traces (each from a pin of `chip`; `end` is the part it reaches, if any;
// `via` says whether it ends in a via), copper pours and mounting holes. A `seed` (a whole
// number) makes it repeatable: the page uses the session's seed, so every page draws the
// same board (a new boot, a new seed, a new board). `view` is the window's share of the
// board in cells, where the processor goes. Exported for tests/bg-circuit.test.mjs.
export function planBoard(cols, rows, partCount, seed = null, view = null) {
  random = seed === null ? Math.random : seeded(seed);
  try {
    // About half of all layouts leave one of MKb<3's neighbours wired to too little of the
    // board (heartIsOpen), so each is judged once its main nets are in and only the first
    // open one is finished. With eight tries of the whole layout, one desktop board in a
    // few hundred came out shut, and one in fifty in a narrow window. A phone held upright
    // seldom has room for an open ring: there, a few tries are enough, any layout that has
    // MKb<3 will do, and one without it only stands if no try had it.
    // MKb<3's own rules come before the power corner. On a phone the corner takes the room
    // the ring needs to open, so it only goes in once PHONE_TRIES layouts without it have
    // all come out shut (most upright phones; one on its side nearly always opens).
    const phone = Math.min(view ? view.cols : cols, view ? view.rows : rows) < 50;
    let kept = null;
    for (let attempt = 0; attempt < (phone ? PHONE_TRIES + 2 : LAYOUT_TRIES); attempt += 1) {
      const extras = !phone || attempt >= PHONE_TRIES;
      const draft = layOut(cols, rows, partCount, view, { phone, extras });
      const { hero, open } = draft.next().value;
      if (!kept || hero) kept = draft;
      if (hero && (open || (phone && extras))) break;
    }
    return kept.next().value;
  } finally {
    random = Math.random;
  }
}

const OPEN_REACH = 4;
// The parts beside MKb<3 (its memory and bridge) that reach too little of the board
// without going through MKb<3, each with what it does reach: { part, reached }.
function shutIn({ chips, traces }) {
  const hero = chips.find((part) => part.hero);
  if (!hero || !hero.companions) return [];
  return cutOff({ chips, traces }, hero.companions, new Set([hero, ...hero.companions]));
}

// The same for the chips that run the ports: what comes in by a port gets somewhere.
const portsCutOff = ({ chips, traces }) => cutOff({ chips, traces }, chips.filter((part) => part.port), new Set());

// The ones of `group` that reach fewer than OPEN_REACH chips outside `ring` without going
// through MKb<3.
function cutOff({ chips, traces }, group, ring) {
  const hero = chips.find((part) => part.hero);
  const links = new Map();
  // Logic only: small parts and the power corner do not carry the board's data onward.
  for (const trace of traces) {
    const { chip, end } = trace;
    if (!isNet(trace) || chip === hero || end === hero) continue;
    for (const [from, to] of [[chip, end], [end, chip]]) {
      if (!links.has(from)) links.set(from, new Set());
      links.get(from).add(to);
    }
  }
  // Each one reaches at least OPEN_REACH other chips beyond the ring: a real network,
  // not one lone part wired back to it (owner request, October 16, 2026).
  const shut = [];
  for (const part of group.filter((p) => chips.includes(p))) {
    const seen = new Set([part]);
    const queue = [part];
    let beyond = 0;
    while (queue.length && beyond < OPEN_REACH) {
      for (const next of links.get(queue.shift()) || []) {
        if (seen.has(next)) continue;
        seen.add(next);
        queue.push(next);
        if (!ring.has(next) && joins(next)) beyond += 1;
      }
    }
    if (beyond < OPEN_REACH) shut.push({ part, reached: seen });
  }
  return shut;
}

// True when every part beside MKb<3 (its memory and bridge) reaches the rest of the
// board without going through MKb<3: no closed loop round the processor (owner request,
// October 15, 2026). Exported for tests; it uses no DOM.
export function heartIsOpen(board) {
  return shutIn(board).length === 0;
}

// A generator, so planBoard can look at a layout half way: it first yields whether the
// board has MKb<3 and whether its neighbours are open to the rest of the board, then, if
// asked to go on, adds the small parts and the copper and returns the finished board.
// `extras`: whether to give it a power corner and connectors on its edge.
function* layOut(cols, rows, partCount, view, { phone, extras }) {
  const grid = makeGrid(cols, rows);
  // The window's part of the board (view, in grid cells) when that is known: the
  // processor goes where it will be seen, not off in a corner of a larger screen.
  const seenCols = view ? Math.min(cols, Math.max(40, view.cols)) : cols;
  const seenRows = view ? Math.min(rows, Math.max(40, view.rows)) : rows;
  const route = makeRouter(grid);
  const budget = { left: ROUTE_BUDGET };
  const parts = [];
  const traces = [];
  const pours = [];
  const holes = [];
  const wired = new Set(); // pins with a trace
  const bigNames = shuffle([...BIG_NAMES]);
  const smallNames = shuffle([...SMALL_NAMES]);
  const blockNames = shuffle([...BLOCK_NAMES]);
  let chipNumber = 0;
  let headerNumber = 0;
  let crystalNumber = 0;
  const portParts = {}; // how many of each part stands behind the ports (portRow)
  const crystals = randInt(CRYSTALS[0], CRYSTALS[1]);
  let ledGroups = randInt(LED_GROUPS[0], LED_GROUPS[1]);
  let beads = randInt(BEADS[0], BEADS[1]);
  const keyOf = (pin) => `${pin}`;

  // Takes the first of `names` that fits across a package `size` cells wide, clear of its
  // pin-one dot (6 px a letter); null when none is left.
  function takeName(names, size) {
    const at = names.findIndex((name) => name.length * 6 <= size * CELL - 14);
    return at < 0 ? null : names.splice(at, 1)[0];
  }

  // A quad package's name. What the repeated block left over goes to small chips too.
  function quadName(size) {
    return (size >= BIG_PACKAGE ? takeName(bigNames, size) : takeName(smallNames, size) || takeName(blockNames, size))
      || `U${(chipNumber += 1)}`;
  }

  // Keeps a name for a chip with a set job, so that no other chip takes it.
  function claimName(name) {
    for (const names of [bigNames, smallNames, blockNames]) {
      const at = names.indexOf(name);
      if (at >= 0) names.splice(at, 1);
    }
    return name;
  }

  // `name`: a label already chosen (the repeated block's chips all share one).
  function addPart(part, name = null) {
    // The processor is always MKb<3 (owner request, October 15, 2026: a permanent name).
    if (part.kind === 'bga') part.label = 'MKb<3';
    else if (name) part.label = name;
    else if (part.kind === 'qfp') part.label = quadName(part.x1 - part.x0);
    else if (part.kind === 'soic') part.label = part.x1 - part.x0 <= 3 && part.y1 - part.y0 <= 3 ? `Q${(chipNumber += 1)}` : `U${(chipNumber += 1)}`;
    else if (part.kind === 'power') part.label = part.type === 'plug' ? 'PWR' : `${{ fet: 'Q', coil: 'L', can: 'C' }[part.type]}${(chipNumber += 1)}`;
    else if (part.kind === 'header') part.label = `J${(headerNumber += 1)}`;
    // Numbered in the order they went in, for now: numberParts puts that right at the end.
    part.numbered = !name && /^(U|Q|L|C|J)\d+$/.test(part.label);
    parts.push(part);
    claimPart(grid, part);
  }

  function addTrace(points, chip, end, via, bus) {
    const trace = { chip, end, points: corners(points), via };
    trace.bus = bus || [trace];
    if (!bus) traces.push(trace);
    wired.add(keyOf(points[0]));
    if (end) wired.add(keyOf(points[points.length - 1]));
    return trace;
  }

  // Runs of neighbouring pins on a side that have no wire yet.
  function freeRuns(side) {
    const runs = [];
    let current = [];
    for (const pin of side.pins) {
      if (wired.has(keyOf(pin))) {
        if (current.length) runs.push(current);
        current = [];
      } else current.push(pin);
    }
    if (current.length) runs.push(current);
    return runs;
  }

  // MKb<3's left and top sides belong to its memory and its PCH: true when `side` is one
  // of those and `other` is neither. (connectAll used to hand their spare pins to any
  // chip nearby, on about one board in five, sometimes one off the screen.) A narrow
  // phone has no room for the PCH, so there any chip in view will do.
  function heroOnly(part, side, other) {
    if (!part.hero || !part.companions || (side.out[0] !== -1 && side.out[1] !== -1)) return false;
    if (part.companions.includes(other)) return false;
    return part.companions.some((c) => c.label === 'PCH') || other.x1 > seenCols || other.y1 > seenRows;
  }

  // Wires part a to part b: their facing sides, pin to pin, as one bundle. With
  // `anySide`, a's other sides are tried in turn (best first) until a bundle is laid,
  // even one facing away (its traces then wrap around the part); true once one is.
  // With `aligned`, only a's pins straight across from b are used, so the bundle runs
  // straight over and never round a neighbour (MKb<3 to its memory and bridge).
  function connect(a, b, anySide = false, aligned = false) {
    const toward = [centre(b)[0] - centre(a)[0], centre(b)[1] - centre(a)[1]];
    const back = scale(toward, -1);
    // The side facing the other part, or failing that one at right angles to it (its
    // traces then turn the corner); never one facing away.
    const ranked = (part, v, wide) => {
      const unit = scale(v, 1 / (Math.hypot(v[0], v[1]) || 1));
      return part.sides
        .filter((side) => !heroOnly(part, side, part === a ? b : a))
        .filter((side) => (wide || dot(side.out, unit) > -0.2) && freeRuns(side).length)
        .sort((s, t) => dot(t.out, unit) - dot(s.out, unit));
    };
    // anySide may also be a list of a's sides to choose from.
    const sidesB = ranked(b, back, anySide).slice(0, anySide ? 2 : 1);
    const sidesA = Array.isArray(anySide)
      ? anySide.filter((side) => freeRuns(side).length)
      : ranked(a, toward, anySide).slice(0, anySide ? 4 : 1);
    return sidesB.some((sideB) => sidesA.some((sideA) => lay(a, b, sideA, sideB, toward, aligned)));
  }

  function lay(a, b, sideA, sideB, toward, aligned) {
    const across = ([x, y]) => (sideA.out[0] ? y >= b.y0 && y <= b.y1 : x >= b.x0 && x <= b.x1);
    const runsA = aligned ? freeRuns(sideA).map((run) => run.filter(across)).filter((run) => run.length) : freeRuns(sideA);
    if (!runsA.length) return false;
    const runA = runsA.sort((r, s) => s.length - r.length)[0];
    const runB = freeRuns(sideB).sort((r, s) => s.length - r.length)[0];
    const count = Math.min(runA.length, runB.length, randInt(3, 12));
    const pick = (run) => {
      const from = randInt(0, run.length - count);
      return run.slice(from, from + count);
    };
    // Paired in order across the bundle, so the traces nest instead of crossing.
    const crosswise = [-toward[1], toward[0]];
    const order = (pins) => pins.sort((p, q) => dot(p, crosswise) - dot(q, crosswise));
    const pinsA = order(pick(runA));
    const pinsB = order(pick(runB));
    const pairs = pinsA.map((pin, i) => [pin, pinsB[i]]);
    const length = ([p, q]) => Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]);
    pairs.sort((p, q) => length(p) - length(q));
    const bus = [];
    let missed = 0;
    for (const [pa, pb] of pairs) {
      if (budget.left <= 0) break;
      const points = route(pa, sideA.out, pb, sideB.out, budget);
      if (!points) {
        // Two misses before the first line gets through: the way is blocked, and looking
        // for the rest would cost the most time of all (a search that fails runs longest).
        missed += 1;
        if (!bus.length && missed >= 2) break;
        continue;
      }
      claimTrace(grid, points);
      bus.push(addTrace(points, a, b, false, bus));
    }
    traces.push(...bus);
    return bus.length > 0;
  }

  // Wires each of these parts to its nearest neighbours, nearest pairs first.
  function connectAll(group) {
    const pairs = [];
    const done = new Set();
    for (const a of group.filter(joins)) {
      const near = parts
        .filter((b) => b !== a && joins(b))
        .map((b) => ({ b, d: Math.hypot(centre(b)[0] - centre(a)[0], centre(b)[1] - centre(a)[1]) }))
        .filter(({ d }) => d < NET_REACH)
        .sort((p, q) => p.d - q.d)
        .slice(0, NEIGHBOURS);
      for (const { b, d } of near) {
        const key = [parts.indexOf(a), parts.indexOf(b)].sort((p, q) => p - q).join();
        if (done.has(key)) continue;
        done.add(key);
        pairs.push({ a, b, d });
      }
    }
    pairs.sort((p, q) => p.d - q.d);
    for (const { a, b } of pairs) connect(a, b);
  }

  // A short escape stub from a pin to a via, or now and then to a test point: a bare pad
  // on a live line, for a probe.
  function stub(part, pin, out) {
    const laid = layTrace(grid, pin, [out, out]);
    if (laid.points.length < 2) return null;
    const trace = addTrace(laid.points, part, null, !laid.offBoard);
    if (trace.via && isLogic(part) && !part.hero && random() < TEST_POINTS) trace.test = true;
    return trace;
  }

  // Is the first cell in front of this pin still its own (kept for it, or free)?
  const opens = (pin, out) => [FREE, KEEP].includes(grid.get(...add(pin, out)));

  // A two-pad part straight out from a pin, `gap` cells away, and the lead to it. Null if
  // anything is in the way; its far pad is left for the caller.
  function inline(part, pin, out, gap, type) {
    if (!opens(pin, out)) return null;
    for (let k = 2; k <= gap + 3; k += 1) {
      const [x, y] = add(pin, scale(out, k));
      if (!grid.onBoard(x, y) || grid.get(x, y) !== FREE) return null;
    }
    const passive = makePassive(add(pin, scale(out, gap)), out, type);
    parts.push(passive);
    claimPart(grid, passive);
    const lead = [pin];
    for (let k = 1; k <= gap; k += 1) lead.push(add(pin, scale(out, k)));
    claimTrace(grid, lead);
    addTrace(lead, part, passive, false);
    return passive;
  }
  const farPad = (passive) => passive.sides[1].pins[0];

  // A row of small parts side by side on neighbouring pins of a chip's side, all level: a
  // lead to each, and a via beyond it (owner request, December 24, 2026: real boards carry
  // two or three times the small parts ours did, and a third of them stand in rows like
  // this). The row is on one supply, so its lines share a bus each way and light as one.
  // As many as fit, up to `most`; null if there is no room for `least`.
  function smallRow(part, side, type, { gap = 2, most, least = most }) {
    const { out } = side;
    const free = (pin, to) => {
      for (let k = 2; k <= to; k += 1) {
        const [x, y] = add(pin, scale(out, k));
        if (!grid.onBoard(x, y) || grid.get(x, y) !== FREE) return false;
      }
      return opens(pin, out);
    };
    // The longest stretch of free pins with room in front, and the end of it the row takes.
    let best = [];
    for (const run of freeRuns(side)) {
      let current = [];
      for (const pin of [...run, null]) {
        if (pin && free(pin, gap + 3)) current.push(pin);
        else {
          if (current.length > best.length) best = current;
          current = [];
        }
      }
    }
    if (best.length < least) return null;
    const count = Math.min(best.length, most);
    const pins = random() < 0.5 ? best.slice(0, count) : best.slice(-count);
    const beyond = pins.every((pin) => free(pin, gap + 4)) ? 2 : 1;
    const row = [];
    const [near, far] = [[], []];
    for (const pin of pins) {
      const small = makePassive(add(pin, scale(out, gap)), out, type);
      row.push(small);
      if (count > 1) small.row = row;
      parts.push(small);
      claimPart(grid, small);
      const lead = Array.from({ length: gap + 1 }, (_, k) => add(pin, scale(out, k)));
      claimTrace(grid, lead);
      near.push(addTrace(lead, part, small, false, near));
      const tail = layTrace(grid, farPad(small), Array(beyond).fill(out));
      far.push(addTrace(tail.points, small, null, true, far));
    }
    traces.push(...near, ...far);
    return row;
  }

  // A row of status lights: pin to resistor, resistor to light, light to ground. Only
  // where there is room for two or more; true if they went in.
  function statusLights(part, run, out) {
    const clear = (pin) => {
      for (let k = 2; k <= 12; k += 1) {
        const [x, y] = add(pin, scale(out, k));
        if (!grid.onBoard(x, y) || grid.get(x, y) !== FREE) return false;
      }
      return true;
    };
    if (run.filter((pin, i) => i % 2 === 0 && clear(pin)).length < 2) return false;
    let made = 0;
    for (let i = 0; i < run.length && made < 4; i += 2) {
      if (!clear(run[i])) continue;
      const resistor = inline(part, run[i], out, 3, 'res');
      if (!resistor) continue;
      const light = inline(resistor, farPad(resistor), out, 2, 'led');
      stub(light || resistor, farPad(light || resistor), out);
      if (!light) continue;
      resistor.light = light;
      light.driver = part;
      light.hue = randInt(0, COLORS.length - 1);
      light.steady = made === 0; // the first of a row is the power light: always on
      made += 1;
    }
    return made > 0;
  }

  // Decoupling: capacitors as close to a chip's supply pins as they will go, each with a via
  // to ground. A big chip has a row of them on two or three sides, a smaller one on one or
  // two, a tiny package a single one at most. Every quad package gets some: where no pin of
  // it is free, two or three stand close by between vias of their own.
  function decouple(part) {
    const quad = part.kind === 'qfp';
    const size = Math.min(part.x1 - part.x0, part.y1 - part.y0);
    const sides = shuffle([...part.sides]);
    if (!quad && Math.max(part.x1 - part.x0, part.y1 - part.y0) <= 3) {
      if (random() < 0.7) sides.some((side) => smallRow(part, side, 'cap', { most: 1 }));
      return;
    }
    const big = quad && size >= BIG_PACKAGE;
    let want = big ? randInt(2, 4) : quad ? randInt(2, 3) : randInt(1, 2);
    let made = 0;
    for (const side of sides) {
      if (!want) break;
      // Never the whole side: a chip needs pins for its signals too.
      const most = Math.min(big ? randInt(3, 6) : randInt(2, 5), Math.ceil(side.pins.length * 0.7));
      const row = smallRow(part, side, 'cap', { most, least: Math.min(2, most) });
      if (!row) continue;
      want -= 1;
      made += row.length;
    }
    if (quad && beads > 0 && random() < 0.3 && sides.some((side) => smallRow(part, side, 'bead', { most: 1 }))) beads -= 1;
    if (made || !quad) return;
    if (sides.some((side) => smallRow(part, side, 'cap', { most: 1 }))) return;
    [3, 2, 1].some((count) => bank(part, 'cap', count, 3, 120));
  }

  // A chip's crystal, on the first free pair of neighbouring pins with room in front.
  function addCrystal(part, sides = part.sides) {
    const gap = 2;
    for (const side of shuffle([...sides])) {
      const { out } = side;
      for (const run of freeRuns(side)) {
        for (let i = 1; i < run.length; i += 1) {
          const pair = [run[i - 1], run[i]];
          const can = makeCrystal(pair, out, gap);
          // Clear from the clock pair right through to the ground pads' vias.
          const far = scale(out, 3);
          const box = [Math.min(can.x0, can.x0 + far[0]), Math.min(can.y0, can.y0 + far[1]), Math.max(can.x1, can.x1 + far[0]), Math.max(can.y1, can.y1 + far[1])];
          if (!spotIsFree(grid, ...box, 0) || pair.some((pin) => !opens(pin, out) || grid.get(...add(pin, scale(out, gap))) !== FREE)) continue;
          can.label = `Y${(crystalNumber += 1)}`;
          can.numbered = true;
          part.clock = can;
          parts.push(can);
          claimPart(grid, can);
          const bus = [];
          for (const pin of pair) {
            const lead = [pin, add(pin, out), add(pin, scale(out, gap))];
            claimTrace(grid, lead);
            bus.push(addTrace(lead, part, can, false, bus));
          }
          traces.push(...bus);
          const ground = can.sides.find((s) => same(s.out, out));
          for (const pin of ground.pins) stub(can, pin, out);
          return true;
        }
      }
    }
    return false;
  }

  // A bank of capacitors near a chip, between two rows of vias (its supply and ground), as
  // boards carry close to whatever draws the most current: `cap`, or the chunky block ones,
  // `bulk`. `reach`: how far off it may stand, in cells; `looks`: how many spots to try.
  function bank(part, type, count, reach = 9, looks = 24) {
    const bulk = type === 'bulk';
    const [long, pitch, edge] = bulk ? [9, 3, 1] : [6, 2, 0]; // via to via; one to the next; half a body
    for (let tries = 0; tries < looks; tries += 1) {
      const upright = random() < 0.5; // the capacitors stand up and down, the row runs across
      const across = (count - 1) * pitch + edge * 2;
      const [w, h] = upright ? [across, long] : [long, across];
      const x0 = randInt(part.x0 - w - reach, part.x1 + reach);
      const y0 = randInt(part.y0 - h - reach, part.y1 + reach);
      if (!spotIsFree(grid, x0, y0, x0 + w, y0 + h, 1)) continue;
      const out = upright ? [0, 1] : [1, 0];
      const row = [];
      const value = bulk ? CAN_VALUES[randInt(0, CAN_VALUES.length - 1)] : null;
      for (let i = 0; i < count; i += 1) {
        const at = edge + i * pitch;
        const cap = (bulk ? makeBulk : makePassive)(upright ? [x0 + at, y0 + 2] : [x0 + 2, y0 + at], out, 'cap');
        if (bulk) {
          cap.value = value;
          row.push(cap);
          if (count > 1) cap.row = row; // too close together for a label each
        }
        parts.push(cap);
        claimPart(grid, cap);
        for (const side of cap.sides) stub(cap, side.pins[0], side.out);
      }
      return true;
    }
    return false;
  }

  // The power corner (owner request, December 24, 2026; it was a lone row of coils). Laid
  // out the way boards are: a power connector at the edge, fuses and the like
  // behind it where there is room (INPUT_PARTS), then a row for each phase, in the order the
  // current runs, transistor, coil, can capacitor and down into the power
  // plane; and at the far end the controller that switches the transistors in turn, over
  // a line of its own to each, in the lanes between the rows. It goes in a corner of the
  // window MKb<3 is not in, along either edge, with as many phases as fit.
  // Worked out along u (the way the current runs, in from the edge) and v (across the
  // rows), so the same plan serves every corner.
  function powerCorner() {
    const big = Math.min(seenCols, seenRows) >= 60;
    for (let tries = 0; tries < 48; tries += 1) {
      const phases = Math.max(2, (big ? randInt(3, 4) : 3) - Math.floor(tries / 12));
      const size = big && tries < 24 && random() < 0.4 ? 6 : 4; // coil, cells
      // Rows far enough apart for a controller line to turn out from between two transistors
      // and run down the lane.
      const pitch = size === 6 ? 9 : 8;
      const [right, bottom] = [[0, 0], [1, 0], [0, 1]][randInt(0, 2)];
      const level = random() < 0.6; // the current runs across the board, not down it
      const flow = level ? [right ? -1 : 1, 0] : [0, bottom ? -1 : 1];
      const lane = turn90(flow, sign());
      // Where things sit along u, from the connector's ground pins at 0.
      const front = 2;
      const cells = 5; // the controller
      const spread = Math.min(8, Math.ceil(((phases - 1) * (pitch - 2)) / 2) + 3); // room to fan out to the rows
      // Fuses, diodes or a shunt (INPUT_PARTS), where the board is long enough to have them
      // and still leave room for the rest of it.
      const lengthOf = (inputs) => inputs.reduce((n, type) => n + INPUT_PARTS[type] + 4, front);
      const whole = (inputs) => lengthOf(inputs) + spread + size + 21 + phases + cells;
      const inputs = shuffle([...INPUTS]).sort((a, b) => b.length - a.length)
        .find((list) => big && whole(list) <= (level ? seenCols : seenRows) * 0.6) || [];
      const last = lengthOf(inputs); // the last pins before the lines fan out
      const fet = last + spread;
      const coil = fet + 7;
      const can = coil + size + 4;
      const plane = can + 7; // its via into the power plane
      const controller = plane + 3 + phases;
      const rowOf = (i) => i * pitch;
      const values = { coil: COIL_VALUES[randInt(0, COIL_VALUES.length - 1)], can: CAN_VALUES[randInt(0, CAN_VALUES.length - 1)] };
      const middle = Math.round(((phases - 1) * pitch) / 2);
      // The box round it all, then the origin that puts that box in its corner.
      const [v0, v1] = [-size / 2 - 3, (phases - 1) * pitch + size / 2 + 1];
      const [across, down] = [seenCols, seenRows];
      const wide = level ? down : across;
      const inset = randInt(3, Math.max(3, Math.round((wide - (v1 - v0)) * 0.2)));
      const edge = randInt(3, 5);
      const far = level ? bottom : right; // the box is held to the far end of the other edge
      const forward = lane[0] + lane[1] > 0;
      const start = far ? wide - inset - (v1 - v0) : inset;
      const vAt = forward ? start - v0 : start + v1; // where v = 0 falls
      const uAt = level ? (right ? across - edge : edge) : (bottom ? down - edge : edge);
      const origin = level ? [uAt, vAt] : [vAt, uAt];
      const at = (u, v) => add(origin, add(scale(flow, u), scale(lane, v)));
      const free = (u0, a, u1, b, pad) => {
        const [p, q] = [at(u0, a), at(u1, b)];
        return spotIsFree(grid, Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1]), pad);
      };
      // The controller comes along if there is room for it (not on a phone).
      const c0 = middle - Math.floor(cells / 2);
      if (!free(-2, v0, plane, v1, 1)) continue;
      const controlled = free(plane, v0, controller + cells + 1, v1, 1);
      if (!controlled && big && tries < 36) continue;

      const back = scale(flow, -1);
      const pinRow = (i) => middle - (phases - 1) + i * 2;
      const plug = makePower('plug', [at(0, pinRow(0)), at(front, pinRow(phases - 1))], [
        { out: back, pins: Array.from({ length: phases }, (_, i) => at(0, pinRow(i))) },
        { out: flow, pins: Array.from({ length: phases }, (_, i) => at(front, pinRow(i))) },
      ]);
      addPart(plug);
      // Each input part with its pins on the lines' own rows, so they run straight through.
      const guards = [];
      for (let u = front, k = 0; k < inputs.length; k += 1) {
        const type = inputs[k];
        const [from, to] = [u + 3, u + 3 + INPUT_PARTS[type]];
        u = to + 1;
        const make = (rowsIn, wide) => makePower(type, [at(from, pinRow(rowsIn[0]) - wide), at(to, pinRow(rowsIn[rowsIn.length - 1]) + wide)], [
          { out: back, pins: rowsIn.map((i) => at(from - 1, pinRow(i))) },
          { out: flow, pins: rowsIn.map((i) => at(to + 1, pinRow(i))) },
        ]);
        const lines = Array.from({ length: phases }, (_, i) => i);
        const made = type === 'shunt' ? [make(lines, 1)] : lines.map((i) => make([i], 0));
        const values = { fuse: FUSE_VALUES, shunt: SHUNT_VALUES }[type];
        const value = values ? values[randInt(0, values.length - 1)] : '';
        for (const part of made) {
          part.value = value;
          if (made.length > 1) part.row = made;
          addPart(part);
        }
        guards.push({ parts: lines.map((i) => made[i] || made[0]), into: from - 1, off: to + 1 });
      }
      let chip = null;
      if (controlled) {
        const [p, q] = [at(controller, c0), at(controller + cells, c0 + cells)];
        chip = makeChip(Math.min(p[0], q[0]), Math.min(p[1], q[1]), cells, cells, true);
        addPart(chip, CONTROLLER);
      }
      const rows = Array.from({ length: phases }, (_, i) => {
        const v = rowOf(i);
        const pads = (from, to) => [{ out: back, pins: [at(from - 1, v)] }, { out: flow, pins: [at(to + 1, v)] }];
        const row = {
          fet: makePower('fet', [at(fet, v - 2), at(fet + 3, v + 2)], pads(fet, fet + 3)),
          coil: makePower('coil', [at(coil, v - size / 2), at(coil + size, v + size / 2)], pads(coil, coil + size)),
          can: makePower('can', [at(can, v - 2), at(can + 4, v + 2)], pads(can, can + 4)),
        };
        // The transistor's gate, on the side its controller line comes by.
        if (chip) row.fet.sides.push({ out: scale(lane, -1), pins: [at(fet + 2, v - 3)] });
        // What they are is printed on them, the same in every row.
        row.coil.value = values.coil;
        row.can.value = values.can;
        for (const part of [row.fet, row.coil, row.can]) addPart(part);
        return row;
      });
      // Straight along each row, every line set to pass its pulse on to the next.
      const line = (points, from, to, phase, bus) => {
        claimTrace(grid, points);
        const trace = addTrace(points, from, to, false, bus);
        trace.phase = phase;
        return trace;
      };
      rows.forEach((row, i) => {
        const join = (from, to) => {
          const [a, b] = [from.sides[1].pins[0], to.sides[0].pins[0]];
          return line([a, add(a, flow), b], from, to, i);
        };
        row.first = join(row.fet, row.coil);
        const second = join(row.coil, row.can);
        const third = stub(row.can, row.can.sides[1].pins[0], flow);
        row.first.next = second;
        if (third) {
          second.next = third;
          third.phase = i;
        }
      });
      for (const side of plug.sides) if (side.out === back) for (const pin of side.pins) stub(plug, pin, back);
      // The supply in, and the controller's lines, the middle rows first so they nest.
      const inner = rows.map((row, i) => i).sort((a, b) => Math.abs(a - (phases - 1) / 2) - Math.abs(b - (phases - 1) / 2));
      for (const i of inner) {
        const [a, b] = [at(last, pinRow(i)), rows[i].fet.sides[0].pins[0]];
        const points = route(a, flow, b, back, budget);
        const source = guards.length ? guards[guards.length - 1].parts[i] : plug;
        let onward = null;
        if (points) {
          onward = line(points, source, rows[i].fet, i);
          onward.next = chip ? null : rows[i].first;
        } else if (source !== plug) stub(source, a, flow);
        // Then back up to the connector, each stretch passing its pulse on to the next.
        for (let k = guards.length - 1; k >= 0; k -= 1) {
          const [from, to] = [k ? guards[k - 1].off : front, guards[k].into];
          const straight = Array.from({ length: to - from + 1 }, (_, n) => at(from + n, pinRow(i)));
          const before = line(straight, k ? guards[k - 1].parts[i] : plug, guards[k].parts[i], i);
          before.next = onward;
          onward = before;
        }
      }
      if (chip) {
        const bus = [];
        const gates = inner.map((i) => {
          const from = at(controller - 1, middle - Math.floor((phases - 1) / 2) + i);
          const gate = rows[i].fet.sides[2];
          const points = route(from, back, gate.pins[0], gate.out, budget);
          if (!points) return null;
          const trace = line(points, chip, rows[i].fet, i, bus);
          bus.push(trace);
          trace.next = rows[i].first; // the transistor switches on: its phase gets a pulse
          return trace;
        });
        traces.push(...gates.filter(Boolean));
      }
      return;
    }
  }

  // Wires these pins of a to those of b, pair by pair in the order given, as one bundle.
  // Each line remembers its place in it (`lane`), so data can go through a part and out
  // the other side on the same lines (makeTraffic).
  function wire(a, pinsA, outA, b, pinsB, outB) {
    const bus = [];
    pinsA.forEach((pin, i) => {
      const points = route(pin, outA, pinsB[i], outB, budget);
      if (!points) return;
      claimTrace(grid, points);
      const trace = addTrace(points, a, b, false, bus);
      trace.lane = i;
      bus.push(trace);
    });
    traces.push(...bus);
    return bus;
  }

  // The connectors (owner request, December 24, 2026): USB, HDMI and Ethernet side by side
  // on the board's left or top edge, as on the back of a computer, up to `most` of them.
  // Behind each, in line, comes the part that stands between it and the board, then the
  // chip that runs it (PORTS), which is wired to the rest of the board like any other.
  // Worked out along u (in from the edge) and v (along it).
  function portRow(most) {
    const names = shuffle(Object.keys(PORTS));
    const roomy = Math.min(seenCols, seenRows) >= 80;
    for (let tries = 0; tries < 60; tries += 1) {
      const top = random() < 0.5;
      const into = top ? [0, 1] : [1, 0];
      const back = scale(into, -1);
      const at = (u, v) => (top ? [v, u] : [u, v]);
      const [length, depth] = top ? [seenCols, seenRows] : [seenRows, seenCols];
      const count = Math.max(1, Math.min(most, 3 - Math.floor(tries / 20)));
      const row = names.slice(0, count).map((name) => {
        const spec = PORTS[name];
        const lines = roomy && tries < 14 && random() < 0.6 ? spec.wide : spec.lines;
        const width = name === 'USB' ? 8 : lines === 8 ? 9 : 7;
        const first = name === 'USB' ? 3 : lines === 8 ? 1 : 2; // v of its first data pin
        const size = lines === 8 ? randInt(9, 10) : randInt(5, 7); // the chip
        const shift = randInt(-2, 2); // how far the lines step sideways on the way to it
        const u1 = spec.deep + 5; // the part behind it
        const u2 = u1 + spec.thick + randInt(5, 8) + 2; // the chip
        const v2 = first - 1 + shift - randInt(0, size - lines - 1);
        return {
          name, spec, lines, width, first, size, shift, u1, u2, v2,
          // Along the edge, with room for the pins on the chip's two sides.
          from: Math.min(0, first - 1, v2 - 2),
          to: Math.max(width, first + lines, v2 + size + 2),
          end: u2 + size + 3,
        };
      });
      const span = row.reduce((n, port) => n + port.to - port.from + 3, -3);
      if (span > length - 6 || row.some((port) => port.end > depth - 3)) continue;
      let v = randInt(3, length - span - 3);
      for (const port of row) {
        port.v = v - port.from;
        v += port.to - port.from + 3;
      }
      if (!row.every((port) => {
        const box = boxOf([at(1, port.v + port.from), at(port.end, port.v + port.to)]);
        return spotIsFree(grid, box.x0, box.y0, box.x1, box.y1, 1);
      })) continue;

      for (const { name, spec, lines, width, first, size, shift, u1, u2, v2, v: v0 } of row) {
        const pins = (u, from) => Array.from({ length: lines }, (_, i) => at(u, v0 + from + i));
        const port = {
          kind: 'port', type: name.toLowerCase(), fixed: true, ...boxOf([at(0, v0), at(spec.deep, v0 + width)]),
          sides: [{ out: into, pins: pins(spec.deep + 1, first) }], label: '',
        };
        // USB also brings power, through a capacitor of its own.
        const supply = name === 'USB' ? at(spec.deep + 1, v0 + 1) : null;
        if (supply) port.sides[0].pins.unshift(supply);
        // An Ethernet socket has two lights: one on while the link is up, one that blinks
        // with the data (makeLeds).
        if (name === 'LAN') {
          port.lamps = [[1, 0], [width - 1, 2]].map(([dv, hue]) => {
            const [x, y] = at(1, v0 + dv);
            return { type: 'led', x0: x, y0: y, x1: x, y1: y, hue, steady: dv === 1, driver: port };
          });
        }
        addPart(port, name);
        if (supply) {
          const cap = inline(port, supply, into, 2, 'cap');
          if (cap) stub(cap, farPad(cap), into);
        }
        const near = pins(u1 - 1, first);
        const far = pins(u1 + spec.thick + 1, first);
        const guard = {
          kind: 'soic', type: spec.behind === 'T' ? 'magnetics' : 'guard', through: true, fixed: true,
          ...boxOf([at(u1, v0 + first - 1), at(u1 + spec.thick, v0 + first + lines)]),
          sides: [{ out: back, pins: near }, { out: into, pins: far }], label: '',
        };
        addPart(guard, `${spec.behind}${(portParts[spec.behind] = (portParts[spec.behind] || 0) + 1)}`);
        guard.numbered = true;
        const [cx, cy] = at(u2, v0 + v2);
        const chip = makeChip(cx, cy, size, size, true);
        chip.port = port;
        addPart(chip, claimName(spec.chip));
        const outer = wire(port, pins(spec.deep + 1, first), into, guard, near, back);
        const inner = wire(guard, far, into, chip, pins(u2 - 1, first + shift), back);
        // One net on both sides of that part, so one colour; and a picture only goes out.
        for (const trace of inner) trace.net = outer;
        if (name === 'HDMI') {
          for (const trace of outer) trace.toward = port;
          for (const trace of inner) trace.toward = guard;
        }
      }
      return;
    }
  }

  // The BIOS chip (owner request, December 24, 2026): a small flash memory close by the
  // PCH and wired to nothing else, by the four lines of its serial bus. Beside the PCH's
  // right side if it fits, toward the edge of the window, where the PCH has no one else
  // to talk to.
  function biosChip(pch) {
    const sides = pch.sides.filter((side) => side.out[1] !== 1);
    for (let tries = 0; tries < 40; tries += 1) {
      const side = (tries < 16 && sides.find(({ out }) => out[0] === 1)) || sides[randInt(0, sides.length - 1)];
      const { out } = side;
      const gap = randInt(6, 9);
      const [w, h] = out[0] ? [4, 5] : [5, 4];
      const x0 = out[0] ? (out[0] > 0 ? pch.x1 + gap : pch.x0 - gap - w) : randInt(pch.x0 - 1, pch.x1 - w + 1);
      const y0 = out[1] ? pch.y0 - gap - h : randInt(pch.y0 - 1, pch.y1 - h + 1);
      if (x0 < 4 || y0 < 4 || x0 + w > seenCols - 5 || y0 + h > seenRows - 5 || !spotIsFree(grid, x0, y0, x0 + w, y0 + h, 3)) continue;
      const bios = makeChip(x0, y0, w, h, false);
      const facing = bios.sides.find((other) => same(other.out, scale(out, -1)));
      const axis = out[0] ? 1 : 0;
      // The four neighbouring free pins of the PCH most nearly straight across.
      const runs = freeRuns(side).flatMap((run) => run.slice(3).map((_, i) => run.slice(i, i + 4)));
      const off = (run) => Math.abs(run[0][axis] - facing.pins[0][axis]);
      const run = runs.sort((p, q) => off(p) - off(q))[0];
      if (!run || off(run) > gap - 4) continue;
      bios.fixed = true;
      addPart(bios, 'BIOS');
      wire(pch, run, out, bios, facing.pins, facing.out);
      return;
    }
  }

  // The coin cell that keeps the PCH's clock going while the power is off (owner request,
  // December 24, 2026): in a round holder within reach of it, one line to a pin of its
  // own and the other side to ground. Only placed where that line gets through.
  function coinCell(pch) {
    const size = 8;
    for (let tries = 0; tries < 60; tries += 1) {
      const x0 = randInt(pch.x0 - 22, pch.x1 + 14);
      const y0 = randInt(pch.y0 - 20, pch.y1 + 10);
      if (x0 < 4 || y0 < 4 || x0 + size > seenCols - 5 || y0 + size > seenRows - 5 || !spotIsFree(grid, x0, y0, x0 + size, y0 + size, 4)) continue;
      const middle = [x0 + size / 2, y0 + size / 2];
      const toward = [centre(pch)[0] - middle[0], centre(pch)[1] - middle[1]];
      const out = Math.abs(toward[0]) > Math.abs(toward[1]) ? [Math.sign(toward[0]), 0] : [0, Math.sign(toward[1])];
      const [plus, minus] = [add(middle, scale(out, size / 2 + 1)), add(middle, scale(out, -size / 2 - 1))];
      // The free pin of the PCH nearest to it, on a side that does not face MKb<3.
      const pins = pch.sides.filter((side) => side.out[1] !== 1)
        .flatMap((side) => freeRuns(side).flat().map((pin) => ({ pin, out: side.out, d: Math.hypot(pin[0] - plus[0], pin[1] - plus[1]) })))
        .sort((a, b) => a.d - b.d);
      if (!pins.length) return;
      const points = route(plus, out, pins[0].pin, pins[0].out, budget);
      if (!points || points.slice(1).some(([x, y]) => x >= x0 - 1 && x <= x0 + size + 1 && y >= y0 - 1 && y <= y0 + size + 1 && !same([x, y], add(plus, out)))) continue;
      const cell = makePower('cell', [[x0, y0], [x0 + size, y0 + size]], [{ out, pins: [plus] }, { out: scale(out, -1), pins: [minus] }]);
      addPart(cell, 'CR2032');
      claimTrace(grid, points);
      addTrace(points, cell, pch, false);
      stub(cell, minus, scale(out, -1));
      return;
    }
  }

  // The reset button (owner request, December 24, 2026): by an edge, where a finger gets
  // to it, one side to ground and the other to a pin of the nearest big chip in reach.
  function resetButton() {
    const size = 4;
    const chips = parts.filter((part) => part.kind === 'qfp' && joins(part) && part.label !== CONTROLLER);
    for (let tries = 0; tries < 60; tries += 1) {
      const edge = randInt(0, 2); // left, top, right
      const x0 = edge === 0 ? randInt(3, 6) : edge === 2 ? seenCols - size - randInt(4, 7) : randInt(4, seenCols - size - 5);
      const y0 = edge === 1 ? randInt(3, 6) : randInt(4, seenRows - size - 5);
      if (!spotIsFree(grid, x0, y0, x0 + size, y0 + size, 3)) continue;
      const middle = [x0 + size / 2, y0 + size / 2];
      const near = chips.map((chip) => ({ chip, d: Math.hypot(centre(chip)[0] - middle[0], centre(chip)[1] - middle[1]) }))
        .filter(({ d }) => d < 44).sort((a, b) => a.d - b.d).slice(0, 2);
      for (const { chip } of near) {
        const toward = [centre(chip)[0] - middle[0], centre(chip)[1] - middle[1]];
        const out = Math.abs(toward[0]) > Math.abs(toward[1]) ? [Math.sign(toward[0]), 0] : [0, Math.sign(toward[1])];
        const [line, ground] = [add(middle, scale(out, size / 2 + 1)), add(middle, scale(out, -size / 2 - 1))];
        const side = chip.sides.find((s) => same(s.out, scale(out, -1)));
        const pin = freeRuns(side).flat().sort((p, q) => Math.hypot(p[0] - line[0], p[1] - line[1]) - Math.hypot(q[0] - line[0], q[1] - line[1]))[0];
        const points = pin && route(pin, side.out, line, out, budget);
        if (!points || points.slice(0, -1).some(([x, y]) => x >= x0 - 1 && x <= x0 + size + 1 && y >= y0 - 1 && y <= y0 + size + 1 && !same([x, y], add(line, out)))) continue;
        const button = { kind: 'passive', type: 'button', ...boxOf([[x0, y0], [x0 + size, y0 + size]]), sides: [{ out, pins: [line] }, { out: scale(out, -1), pins: [ground] }], label: '' };
        addPart(button, 'RST');
        claimTrace(grid, points);
        addTrace(points, chip, button, false);
        stub(button, ground, scale(out, -1));
        return;
      }
    }
  }

  // A mounting hole: its plated ring, and the copper kept clear round it.
  function drill(x, y) {
    holes.push([x, y]);
    for (let hx = x - 2; hx <= x + 2; hx += 1) for (let hy = y - 2; hy <= y + 2; hy += 1) grid.set(hx, hy, POUR);
  }

  // Real boards are screwed down at the corners first (owner request, December 24, 2026):
  // a hole in each corner of the window, or as near to it as there is room. MKb<3's lines
  // often have the bottom right to themselves.
  function cornerHoles() {
    const spots = [];
    for (let i = 4; i <= 13; i += 1) for (let j = 4; j <= 13; j += 1) spots.push([i, j]);
    spots.sort((a, b) => Math.max(...a) - Math.max(...b) || a[0] + a[1] - b[0] - b[1]);
    for (const [right, bottom] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const place = ([i, j]) => [right ? seenCols - i : i, bottom ? seenRows - j : j];
      const spot = spots.map(place).find(([x, y]) => spotIsFree(grid, x - 2, y - 2, x + 2, y + 2, 1));
      if (spot) drill(...spot);
    }
  }

  // Cells kept clear of parts and wires for something drawn on the board that is not a
  // part: they read as kept until the copper goes in, which may then run under it.
  const reserved = [];
  function reserve(x0, y0, x1, y1) {
    const box = { x0, y0, x1, y1 };
    reserved.push(box);
    for (let x = x0; x <= x1; x += 1) for (let y = y0; y <= y1; y += 1) grid.set(x, y, KEEP);
    return box;
  }
  const isReserved = (x, y, pad = 0) => reserved.some((box) => x >= box.x0 - pad && x <= box.x1 + pad && y >= box.y0 - pad && y <= box.y1 + pad);

  // Fiducials (owner request, December 24, 2026): the bare copper dots a placing machine
  // lines the board up by, three of them in an L. MKb<3 has the fourth corner.
  const fiducials = [];
  function alignmentMarks() {
    const spots = [];
    for (let i = 2; i <= 16; i += 1) for (let j = 2; j <= 16; j += 1) spots.push([i, j]);
    spots.sort((a, b) => a[0] + a[1] - b[0] - b[1]);
    for (const [right, bottom] of [[0, 0], [1, 0], [0, 1]]) {
      const place = ([i, j]) => [right ? seenCols - i : i, bottom ? seenRows - j : j];
      const spot = spots.map(place).find(([x, y]) => spotIsFree(grid, x - 1, y - 1, x + 1, y + 1, 0));
      if (!spot) continue;
      fiducials.push(spot);
      reserve(spot[0] - 1, spot[1] - 1, spot[0] + 1, spot[1] + 1);
    }
  }

  // Room for the board's name plate (PLATE): in view and toward an edge, clear of the
  // middle, where the page's own text sits.
  function namePlate() {
    const [w, h] = [PLATE.cols, PLATE.rows];
    for (let tries = 0; tries < 80; tries += 1) {
      const reach = tries < 40 ? 0.2 : 0.45; // how far in from the side it may go
      const side = randInt(3, Math.max(3, Math.round(seenCols * reach) - w));
      const x0 = random() < 0.5 ? side : seenCols - side - w;
      const y0 = randInt(3, seenRows - h - 3);
      if (spotIsFree(grid, x0, y0, x0 + w, y0 + h, 1)) return reserve(x0, y0, x0 + w, y0 + h);
    }
    return null;
  }

  // Would a line planned this way leave the window by the side it set out for (MKb<3's
  // right and bottom: `out` is east or south), not turn at the edge and run along inside
  // it to the other one? Lays nothing.
  function runsOff(start, steps, out) {
    let [x, y] = start;
    for (let i = 0; i < steps.length; i += 1) {
      const [dx, dy] = steps[i];
      const v = grid.get(x + dx, y + dy);
      if (!(v === FREE || (v === KEEP && i === 0)) || (dx && dy && grid.crossed(x, y, x + dx, y + dy))) return false;
      x += dx;
      y += dy;
      if (x >= seenCols || y >= seenRows) return out[0] ? x >= seenCols : y >= seenRows;
      // Off another edge first: that is where the line would really end (layTrace), even if
      // the plan comes back round to the right one out there.
      if (!grid.onBoard(x, y)) return false;
    }
    return false;
  }

  // A bus of the run's pins escaping off across the board.
  function escape(part, run, out) {
    let plans = planBus(run, out);
    if (part.hero) {
      // MKb<3's buses always run off their own edge of the window: about one board in
      // sixty planned one that wandered along the edge or into the other bus and stopped
      // short. A few more plans are tried, then straight out.
      const good = () => run.every((pin, i) => runsOff(pin, plans[i], out));
      for (let tries = 0; tries < 12 && !good(); tries += 1) plans = planBus(run, out);
      if (!good()) plans = run.map(() => Array(24).fill(out));
    }
    const bus = [];
    run.forEach((pin, i) => {
      const laid = layTrace(grid, pin, plans[i]);
      if (laid.points.length > 1) bus.push(addTrace(laid.points, part, null, !laid.offBoard, bus));
    });
    traces.push(...bus);
  }

  // Whatever pins of these parts are still unwired. What has to sit closest to a chip
  // goes first: its crystal, then a row of status lights on a chip or two, then its
  // decoupling. MKb<3 keeps its own rules.
  function finish(group) {
    const chips = group.filter((part) => !part.hero && !part.through && (part.kind === 'qfp' || part.kind === 'soic'));
    const clocked = chips.filter((part) => CLOCKED.has(part.label)).sort((a, b) => (b.label === 'PCH') - (a.label === 'PCH'));
    for (const part of clocked) if (crystalNumber < crystals && !part.clock) addCrystal(part);
    for (const part of shuffle(chips.filter((chip) => chip.kind === 'qfp'))) {
      if (ledGroups > 0 && part.sides.some((side) => freeRuns(side).some((run) => run.length >= 3 && statusLights(part, run, side.out)))) ledGroups -= 1;
    }
    for (const part of chips) decouple(part);
    for (const part of group) {
      for (const side of part.sides) {
        // MKb<3's left and top: real connections only (see the memory and companion).
        if (part.hero && (side.out[0] === -1 || side.out[1] === -1)) continue;
        // Pull-up resistors: a row of them on signals that rest high, all to one supply.
        if (part.kind !== 'header' && !part.hero && joins(part) && random() < 0.4) smallRow(part, side, 'res', { gap: randInt(2, 3), most: randInt(3, 5), least: 2 });
        for (const run of freeRuns(side)) {
          // MKb<3's right and bottom: buses running off the screen's edge (it sits a few
          // cells in from both), so its data comes in from off screen (owner request,
          // October 16, 2026).
          if (part.hero && (side.out[0] === 1 || side.out[1] === 1)) {
            escape(part, run, side.out);
            for (const pin of run) if (!wired.has(keyOf(pin))) stub(part, pin, side.out);
            continue;
          }
          // (The ones with their wiring decided have stubs only.)
          if (run.length >= 2 && joins(part) && random() < 0.5) escape(part, run, side.out);
          for (const pin of run) if (!wired.has(keyOf(pin))) stub(part, pin, side.out);
        }
      }
    }
  }

  // Series resistors (owner request, December 24, 2026): a row of them right across a bus
  // between two chips, one on every line and all level, close to the chip at one end. They
  // take the edge off fast signals, and real boards are full of them. The bus is laid
  // already, so this looks for a stretch where all its lines run straight side by side,
  // and cuts each one there: what was one bus is then two, with the row between them. Data
  // goes straight through on the same lines, as it does behind a port (`through`). Not on
  // MKb<3's buses or on any with its wiring decided (the ports, the BIOS chip).
  function seriesRows() {
    const buses = new Set(traces.filter((trace) => isNet(trace) && [trace.chip, trace.end].every((part) => joins(part) && !part.hero)).map((trace) => trace.bus));
    for (const bus of buses) {
      if (bus.length < 3 || random() > SERIES_SHARE) continue;
      const lines = bus.map((trace) => cellsOf(trace.points));
      let best = null;
      // Every spot along the first line that has two cells of straight wire either side.
      lines[0].forEach((spot, k) => {
        const step = lines[0][k + 1] && [lines[0][k + 1][0] - spot[0], lines[0][k + 1][1] - spot[1]];
        if (!step || (step[0] && step[1])) return;
        const cross = step[0] ? 1 : 0;
        // Where each line passes this level, going the same way and straight for long enough.
        const at = lines.map((cells) => cells.findIndex((cell, i) => cell[1 - cross] === spot[1 - cross] && [-2, -1, 1, 2].every((n) => cells[i + n] && same(cells[i + n], add(cell, scale(step, n))))));
        if (at.some((i) => i < 0)) return;
        const across = lines.map((cells, i) => cells[at[i]][cross]).sort((a, b) => a - b);
        if (across.some((v, i) => i && v - across[i - 1] !== 1)) return;
        // Off the chip a little, so the row reads as its own, and as near to it as that allows.
        const off = Math.min(...lines.map((cells, i) => Math.min(at[i], cells.length - 1 - at[i])));
        if (!best || Math.abs(off - 4) < Math.abs(best.off - 4)) best = { at, step, off };
      });
      if (!best) continue;
      const { at, step } = best;
      const middles = lines.map((cells, i) => cells[at[i]]);
      const count = bus.length;
      const row = {
        kind: 'row', type: 'series', through: true, fixed: true, count,
        // Four or eight lines often share one package, a resistor network.
        pack: (count === 4 || count === 8) && random() < 0.5,
        ...boxOf([[Math.min(...middles.map(([x]) => x)), Math.min(...middles.map(([, y]) => y))], [Math.max(...middles.map(([x]) => x)), Math.max(...middles.map(([, y]) => y))]]),
        sides: [{ out: scale(step, -1), pins: middles.map((cell) => add(cell, scale(step, -1))) }, { out: step, pins: middles.map((cell) => add(cell, step)) }],
        label: '', numbered: true,
      };
      parts.push(row);
      const [before, after] = [[], []];
      bus.forEach((trace, i) => {
        for (const n of [-1, 0, 1]) grid.set(...add(middles[i], scale(step, n)), PART);
        before.push(addTrace(lines[i].slice(0, at[i]), trace.chip, row, false, before));
        after.push(addTrace(lines[i].slice(at[i] + 1), row, trace.end, false, after));
        for (const half of [before[i], after[i]]) half.lane = i;
        after[i].net = before;
      });
      traces.splice(0, traces.length, ...traces.filter((trace) => trace.bus !== bus), ...before, ...after);
    }
  }

  // 1. The board's architecture first (owner request, October 14, 2026: realistic sizes
  // and layouts, a new one every boot): one large processor, its memory in a row beside
  // it, a block of identical chips repeated in a grid, connectors along the edges and a
  // power stage in a corner (powerCorner). Then ordinary chips, and later small fillers.
  const area = cols * rows;
  const place = (part, pad, name = null) => {
    if (part.x0 < 2 || part.y0 < 2 || part.x1 > cols - 2 || part.y1 > rows - 2) return null;
    if (!spotIsFree(grid, part.x0, part.y0, part.x1, part.y1, pad)) return null;
    addPart(part, name);
    return part;
  };
  const between = (lo, hi) => randInt(lo, Math.max(lo, hi));
  let cpu = null;
  let circle = null; // MKb<3 and its neighbours
  let reachOn = null;
  let reachOut = null; // MKb<3's neighbours' way out to the board (set below)
  // MKb<3 sits in the bottom-right corner of the window (owner request, October 15, 2026):
  // on a desktop's home page that corner is clear of the modules and the shells, so its
  // data and its processing lights are in plain view. A few cells of jitter keep each
  // boot's board its own. Where it does not fit there (a small window), anywhere in view.
  // Always a healthy size (owner request, October 17, 2026: it could come out small).
  for (let tries = 0; tries < 30 && !cpu; tries += 1) {
    const n = randInt(HERO_SIZE[0], HERO_SIZE[1]);
    if (n + 16 > cols || n + 16 > rows) continue; // a smaller one may still fit
    cpu = place(makeBga(seenCols - n - between(6, 9), seenRows - n - between(6, 9), n), 6);
  }
  for (let tries = 0; tries < 40 && !cpu; tries += 1) {
    const n = randInt(HERO_SIZE[0], HERO_SIZE[1]);
    if (n + 16 > cols || n + 16 > rows) continue; // a smaller one may still fit
    cpu = place(makeBga(between(Math.round(seenCols * 0.15), Math.round(seenCols * 0.85) - n), between(Math.round(seenRows * 0.12), Math.round(seenRows * 0.88) - n), n), 6);
  }
  if (cpu) cpu.hero = true;
  if (cpu) {
    // Memory: three or four identical DRAM chips in a column along MKb<3's left side
    // (owner requests, October 15 and 17, 2026), a bus's width from it. Each lies with one
    // row of pins facing MKb<3 and the other facing out across the board (no closed loop
    // round the processor), so the memory has room for both its bus to MKb<3 and its links
    // onward. The column is centred on MKb<3 and sized to sit beside it (four chips are a
    // little shorter than three), so every chip has pins straight across from MKb<3's,
    // and lifted if it would run past the bottom of the window. Four that do not fit try
    // three; only a window too narrow for either (a phone) tries the other sides.
    const gap = randInt(7, 10);
    let memorySide = -1;
    let memory = [];
    const counts = randInt(0, 1) ? [4, 3] : [3];
    for (const [side, count] of [2, 0, 1, 3].flatMap((sd) => counts.map((c) => [sd, c]))) {
      if (memory.length) break;
      const long = count === 4 ? 6 : 7;
      const pitch = long + 2; // room between chips for a trace or two
      const span = (count - 1) * pitch + long;
      const chips = [];
      for (let i = 0; i < count; i += 1) {
        const row = side < 2; // above or below: chips lie along the side, pins up and down
        // A column beside MKb<3 is kept above the bottom of the window and the board.
        const lowest = Math.min(rows - 3, seenRows - 1) - span;
        const along = (row ? Math.round((cpu.x0 + cpu.x1 - span) / 2) : Math.min(Math.round((cpu.y0 + cpu.y1 - span) / 2), lowest)) + i * pitch;
        const x0 = row ? along : side === 2 ? cpu.x0 - gap - 4 : cpu.x1 + gap;
        const y0 = row ? (side === 0 ? cpu.y0 - gap - 4 : cpu.y1 + gap) : along;
        chips.push(row ? makeChip(x0, y0, long, 4, false) : makeChip(x0, y0, 4, long, false));
      }
      if (chips.every((chip) => chip.x0 >= 3 && chip.y0 >= 3 && chip.x1 <= cols - 3 && chip.y1 <= rows - 3
        && spotIsFree(grid, chip.x0, chip.y0, chip.x1, chip.y1, 2))) {
        for (const chip of chips) addPart(chip);
        memorySide = side;
        memory = chips;
        break;
      }
    }
    // MKb<3's left and top sides always lead to real parts on screen (owner request,
    // October 15, 2026: a lane wandered off from them to nowhere): its memory on one, and
    // on the other a companion chip (a quad package, like a hub or bridge) facing it. Both
    // are wired to it straight away, and finish() gives those two sides no stubs or
    // escapes, so every pin left or above it is a real connection (unused pins lose their
    // pads). The right and bottom keep their stubs, escapes and power lines.
    if (cpu.hero) {
      const companionSide = memorySide === 0 ? 2 : 0;
      // The bridge is the board's I/O hub, the chipset (owner request, October 16, 2026):
      // always named PCH, a name no other part takes (it is in none of the name lists).
      let companion = null;
      for (let tries = 0; tries < 30 && !companion; tries += 1) {
        const s = randInt(8, 11);
        const gap2 = randInt(8, 12);
        const along = randInt(0, Math.max(0, cpu.x1 - cpu.x0 - s));
        companion = companionSide === 0
          ? place(makeChip(cpu.x0 + along, cpu.y0 - gap2 - s, s, s, true), 3, 'PCH')
          : place(makeChip(cpu.x0 - gap2 - s, cpu.y0 + Math.min(along, Math.max(0, cpu.y1 - cpu.y0 - s)), s, s, true), 3, 'PCH');
      }
      cpu.companions = [...memory, ...(companion ? [companion] : [])];
      for (const chip of memory) connect(cpu, chip, false, true);
      if (companion) connect(cpu, companion, false, true); // a second bundle comes later (below)
      // Its right and bottom sides run off the screen's edges now, before anything else
      // can be routed across those strips (finish() would find the way blocked).
      for (const side of cpu.sides) {
        if (side.out[0] === 1 || side.out[1] === 1) for (const run of freeRuns(side)) escape(cpu, run, side.out);
      }
      if (companion && companionSide === 0) {
        // What a real chipset has beside it, while there is still room there.
        biosChip(companion);
        addCrystal(companion, companion.sides.filter((side) => side.out[1] !== 1));
        coinCell(companion);
      }
    }
  }
  // A phone rarely has room for both; its power corner comes first.
  if (extras) {
    powerCorner();
    portRow(phone ? 1 : 3);
  }
  if (!phone) cornerHoles();
  if (!phone) alignmentMarks();
  const plate = phone ? null : namePlate();
  // A repeated block: identical small chips in a grid (the rows of identical modules on
  // a real board), somewhere still free.
  for (let tries = 0; tries < 30; tries += 1) {
    const n = randInt(5, 7);
    const pitch = n + randInt(7, 9);
    const across = randInt(3, 5);
    const down = randInt(2, 3);
    const w = (across - 1) * pitch + n;
    const h = (down - 1) * pitch + n;
    if (w + 8 > cols || h + 8 > rows) continue;
    const x0 = randInt(4, cols - w - 4);
    const y0 = randInt(4, rows - h - 4);
    if (!spotIsFree(grid, x0, y0, x0 + w, y0 + h, 3)) continue;
    const name = takeName(blockNames, n); // identical chips carry the same marking
    for (let i = 0; i < across; i += 1) for (let j = 0; j < down; j += 1) addPart(makeChip(x0 + i * pitch, y0 + j * pitch, n, n, true), name);
    break;
  }
  // Connectors on the edges: long pin headers lying along them.
  const connectors = randInt(1, 3);
  for (let k = 0, made = 0; k < 40 && made < connectors; k += 1) {
    const count = randInt(8, 16);
    const span = (count - 1) * 2;
    const edge = randInt(0, 3);
    const vertical = edge >= 2;
    const x0 = vertical ? (edge === 2 ? 3 : cols - 3) : randInt(4, cols - span - 4);
    const y0 = vertical ? randInt(4, rows - span - 4) : (edge === 0 ? 3 : rows - 3);
    if (place(makeHeader(x0, y0, count, vertical), 2)) made += 1;
  }
  // 2. Ordinary chips up to the board's count, then everything wired, then leftover pins.
  const chipCount = () => parts.filter(joins).length;
  for (let attempt = 0; attempt < partCount * 40 && chipCount() < partCount; attempt += 1) {
    const part = randomPart(grid, false);
    if (spotIsFree(grid, part.x0, part.y0, part.x1, part.y1, PART_CLEARANCE)) addPart(part);
  }
  // MKb<3's neighbours on its left and top are not a closed loop (owner request, October
  // 15, 2026: it processes the whole board, logically and realistically): each one is
  // also wired to the nearest parts beyond them, the way memory shares its control and
  // data lines with the board and a bridge chip fans out to the peripherals. This runs
  // before connectAll, while their pins are free; the bridge gets two.
  if (cpu && cpu.companions) {
    circle = new Set([cpu, ...cpu.companions]);
    const nearest = (part) => parts
      .filter((other) => !circle.has(other) && joins(other))
      .map((other) => ({ other, d: Math.hypot(centre(other)[0] - centre(part)[0], centre(other)[1] - centre(part)[1]) }))
      .sort((p, q) => p.d - q.d)
      .map(({ other }) => other);
    // While one of them routes out, a fence of kept cells (two to four cells in front of
    // every pin) stands round the others, so its lines cannot wrap round a neighbour and
    // shut that one in. Only cells that were free are fenced, and they are freed after.
    const fence = (except) => {
      const cells = [];
      for (const other of cpu.companions) {
        if (other === except) continue;
        for (const side of other.sides) {
          for (const pin of side.pins) {
            for (const k of [2, 3, 4]) {
              const [x, y] = add(pin, scale(side.out, k));
              if (grid.onBoard(x, y) && grid.get(x, y) === FREE) {
                grid.set(x, y, KEEP);
                cells.push([x, y]);
              }
            }
          }
        }
      }
      return () => {
        for (const [x, y] of cells) if (grid.get(x, y) === KEEP) grid.set(x, y, FREE);
      };
    };
    // Out from the sides facing away from MKb<3 only: the side facing it is its bus.
    const toCpu = (part) => {
      const v = [centre(cpu)[0] - centre(part)[0], centre(cpu)[1] - centre(part)[1]];
      return scale(v, 1 / (Math.hypot(v[0], v[1]) || 1));
    };
    // skip: parts not worth a link (already reached, in the repair below).
    const outward = (part, want, tries, skip = null) => {
      let joined = 0;
      const outer = part.sides.filter((side) => dot(side.out, toCpu(part)) < 0.5);
      const unfence = fence(part);
      for (const other of nearest(part).filter((o) => !skip || !skip.has(o)).slice(0, tries)) {
        if (joined >= want) break;
        if (connect(part, other, outer)) joined += 1;
      }
      unfence();
      return joined;
    };
    const memory = cpu.companions.filter((part) => part.kind !== 'qfp');
    let memoryOut = 0;
    for (const part of cpu.companions) {
      const joined = outward(part, part.kind === 'qfp' ? 2 : 1, 10);
      if (part.kind !== 'qfp') memoryOut += joined;
    }
    // The memory also shares a fly-by bus, chip to chip down the row, as DDR memory does,
    // so a chip hemmed in by its neighbours still reaches the board through the row. If
    // none of the row got out, the farthest chips try further afield.
    for (let i = 1; i < memory.length; i += 1) connect(memory[i - 1], memory[i], true);
    for (const part of [...memory].reverse()) {
      if (memoryOut) break;
      memoryOut += outward(part, 1, 24);
    }
    // Last, any chip still joined to nothing but MKb<3 tries everything in reach: further
    // parts, then its neighbours in the row from any side.
    const linked = (part, ring) => traces.some((trace) => isNet(trace) && joins(trace.chip) && joins(trace.end)
      && ((trace.chip === part && !ring.has(trace.end)) || (trace.end === part && !ring.has(trace.chip))));
    for (const part of memory) {
      if (linked(part, new Set([cpu])) || outward(part, 1, 24)) continue;
      memory.some((other) => other !== part && connect(part, other, true));
    }
    const bridgeOut = cpu.companions.find((part) => part.kind === 'qfp');
    if (bridgeOut && !linked(bridgeOut, circle)) outward(bridgeOut, 1, 30);
    // A second bundle to the bridge only now, so its lines cannot wrap around the bridge
    // and shut it in before it has its own links out.
    const bridge = cpu.companions.find((part) => part.kind === 'qfp');
    if (bridge) connect(cpu, bridge, false, true);
    reachOut = outward;
    // The same from a chip the ring is already wired to, by any of its sides.
    reachOn = (part, reached) => {
      const unfence = fence(null);
      const joined = nearest(part).filter((other) => !reached.has(other)).slice(0, 8).some((other) => connect(part, other, true));
      unfence();
      return joined;
    };
  }
  if (!phone) resetButton();
  // The chips behind the ports first: each to a chip further in, so what comes in by a
  // port has somewhere to go.
  const inland = (part, tries, skip = null) => parts
    .filter((other) => other !== part && !(skip && skip.has(other)) && !other.port && !other.hero && other.kind !== 'header' && joins(other))
    .sort((a, b) => Math.hypot(centre(a)[0] - centre(part)[0], centre(a)[1] - centre(part)[1]) - Math.hypot(centre(b)[0] - centre(part)[0], centre(b)[1] - centre(part)[1]))
    .slice(0, tries).some((other) => connect(part, other, true));
  for (const part of parts.filter((other) => other.port)) inland(part, 6);
  connectAll(parts.slice());
  // Once the board's own nets are in, a neighbour of MKb<3 whose links lead only into a
  // small cluster (a connector, a lone chip) reaches further: links to parts outside what
  // it reaches already, nearest first, until it reaches enough of the board (heartIsOpen).
  // This repairs the layout in place, so a fresh layout (planBoard) is rarely needed.
  if (reachOut) {
    for (let round = 0; round < 6; round += 1) {
      const shut = shutIn({ chips: parts, traces });
      if (!shut.length) break;
      // Whichever of the group has a way out will do: MKb<3's neighbours first, then the
      // chips they are wired to, which often still have pins and room where the memory,
      // hemmed in on both sides, has none.
      const helped = shut.some(({ reached }) => {
        const group = [...reached].filter((other) => other !== cpu && joins(other));
        const near = group.filter((other) => circle.has(other));
        return near.some((other) => reachOut(other, 1, 10, reached))
          || group.some((other) => !circle.has(other) && reachOn(other, reached));
      });
      if (!helped) break;
    }
  }
  // The same for a port's chip that got nowhere: from it, or from what it is wired to.
  for (const { reached } of portsCutOff({ chips: parts, traces })) [...reached].some((part) => joins(part) && inland(part, 10, reached));
  // Every computer's and tablet's board has a connector on its edge. (A big power corner
  // left no room for one on about one laptop board in sixty.)
  const portless = Math.min(seenCols, seenRows) >= 60 && !parts.some((part) => part.kind === 'port');
  yield {
    hero: Boolean(cpu && cpu.hero),
    open: !portless && shutIn({ chips: parts, traces }).length === 0 && portsCutOff({ chips: parts, traces }).length === 0,
  };
  finish(parts.slice());

  // 3: capacitor banks by the big chips, then smaller chips in the gaps, each wired as it
  // lands.
  for (const part of parts.filter((p) => p.kind === 'qfp' && (p.x1 - p.x0 >= BIG_PACKAGE || p.label === CONTROLLER))) {
    if (random() < (part.label === CONTROLLER ? 0.9 : 0.4)) bank(part, 'bulk', randInt(2, 4));
    if (random() < 0.7) bank(part, 'cap', randInt(3, 6));
  }
  for (let attempt = 0; attempt < area / 8; attempt += 1) {
    const part = randomPart(grid, true);
    if (!spotIsFree(grid, part.x0, part.y0, part.x1, part.y1, 3)) continue;
    addPart(part);
    connectAll([part]);
    finish([part]);
  }

  seriesRows();

  // Release the kept cells nobody used, then mounting holes and copper pours.
  for (let i = 0; i < grid.point.length; i += 1) if (grid.point[i] === KEEP) grid.point[i] = FREE;
  for (let attempt = 0; attempt < 200 && holes.length < Math.max(2, Math.round(area / 5000)); attempt += 1) {
    const x = randInt(4, cols - 4);
    const y = randInt(4, rows - 4);
    if (!isReserved(x, y, 3) && spotIsFree(grid, x - 2, y - 2, x + 2, y + 2, 1)) drill(x, y);
  }
  // Copper pour: every free point at least a cell clear of everything else, as one
  // sheet around the parts and traces; specks too small to read as copper stay bare.
  // Stitching vias sit on a regular grid inside it.
  const inPour = new Uint8Array(grid.point.length);
  const clear = (x, y) => {
    for (let dx = -1; dx <= 1; dx += 1) for (let dy = -1; dy <= 1; dy += 1) if (grid.get(x + dx, y + dy) !== FREE) return false;
    return true;
  };
  for (let x = 0; x <= cols; x += 1) for (let y = 0; y <= rows; y += 1) if (clear(x, y)) inPour[grid.at(x, y)] = 1;
  const stitches = [];
  for (let x = 0; x <= cols; x += 1) {
    for (let y = 0; y <= rows; y += 1) {
      if (inPour[grid.at(x, y)] !== 1) continue;
      // Flood the island, then keep it only if it is big enough.
      const island = [[x, y]];
      inPour[grid.at(x, y)] = 2;
      for (let i = 0; i < island.length; i += 1) {
        const [ix, iy] = island[i];
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = ix + dx;
          const ny = iy + dy;
          if (grid.onBoard(nx, ny) && inPour[grid.at(nx, ny)] === 1) {
            inPour[grid.at(nx, ny)] = 2;
            island.push([nx, ny]);
          }
        }
      }
      if (island.length < 16) continue;
      for (const [ix, iy] of island) inPour[grid.at(ix, iy)] = 3;
      pours.push(...island);
    }
  }
  for (const [x, y] of pours) grid.set(x, y, POUR);
  // Where the pour's edge steps along a 45 degree trace, fill half of each notch so the
  // edge runs straight along the trace instead of in stairs. Every triangle winds the
  // same way as the pour's squares, so they all fill as one shape.
  const poured = (x, y) => grid.onBoard(x, y) && inPour[grid.at(x, y)] === 3;
  const chamfers = [];
  for (let x = 0; x <= cols; x += 1) {
    for (let y = 0; y <= rows; y += 1) {
      if (poured(x, y)) continue;
      for (const a of [-1, 1]) {
        for (const b of [-1, 1]) {
          if (!poured(x + a, y) || !poured(x, y + b)) continue;
          const tri = [[x + a / 2, y + b / 2], [x + a / 2, y - b / 2], [x - a / 2, y + b / 2]];
          const [[x1, y1], [x2, y2], [x3, y3]] = tri;
          if ((x2 - x1) * (y3 - y1) - (x3 - x1) * (y2 - y1) < 0) tri.reverse();
          chamfers.push(tri);
        }
      }
    }
  }
  for (const [x, y] of pours) {
    if (x % 4 || y % 4 || isReserved(x, y)) continue;
    if ([[1, 0], [-1, 0], [0, 1], [0, -1]].every(([dx, dy]) => grid.get(x + dx, y + dy) === POUR)) stitches.push([x, y]);
  }
  // A row of vias just inside the top and left edges (owner request, December 24, 2026), as
  // fast boards have all the way round to keep their noise in. It breaks off wherever a
  // connector or a line crosses the edge. The window's other two edges move as it is
  // resized, so they have none.
  const edgeVias = [];
  const fence = (x, y) => { if (poured(x, y) && !isReserved(x, y, 1)) edgeVias.push([x, y]); };
  for (let x = 1; x <= cols; x += 1) fence(x, 1);
  for (let y = 2; y <= rows; y += 1) fence(1, y);

  // No bare pads: a pin with no wire loses its pad; a part left with no pins is dropped.
  for (const part of parts) {
    for (const side of part.sides) side.pins = side.pins.filter((pin) => wired.has(keyOf(pin)));
  }
  const kept = parts.filter((part) => part.sides.some((side) => side.pins.length));
  // About a third of the buses (and lone stubs) run in violet, the rest in teal.
  const tones = new Map();
  for (const trace of traces) {
    const net = trace.net || trace.bus;
    if (!tones.has(net)) tones.set(net, random() < VIOLET_SHARE ? 'violet' : 'teal');
    trace.tone = tones.get(net);
    // What the line carries, for its pulses' colour: power through the power corner and
    // to the capacitors, control through the other small parts (pull-ups, enables, status
    // lights, clocks), data everywhere else (the power corner's controller included: its
    // lines to the transistors are signals, not power).
    const touches = (test) => test(trace.chip) || Boolean(trace.end && test(trace.end));
    trace.signal = trace.chip.kind === 'power' || touches((part) => ON_SUPPLY.has(part.type)) ? 'power'
      : touches((part) => part.kind === 'passive') ? 'control' : 'data';
    // Gold data runs in gold lanes (owner request, October 15, 2026): every power and
    // control line is laid in gold copper, so the board shows where gold data can travel.
    if (trace.signal !== 'data') trace.tone = 'gold';
  }
  heroColours(kept.find((part) => part.hero), traces);
  for (const trace of traces) trace.width = widthOf(trace);
  numberParts(kept);
  const print = printBoard(grid, { chips: kept, traces, holes, vias: [...stitches, ...edgeVias], reserved, plate });
  return { chips: kept, traces, pours, chamfers, stitches, edgeVias, holes, fiducials, print };
}

// How wide a trace's copper is, px. Only power runs wide: gold control lines are signals,
// and MKb<3's own gold lines keep the look they have always had.
function widthOf(trace) {
  if (trace.signal !== 'power' || trace.heroSide) return SIGNAL;
  const { chip, end } = trace;
  if (chip.type === 'plug' || chip.type in INPUT_PARTS || (chip.type === 'can' && !end)) return COPPER.supply;
  if (chip.type === 'cell') return COPPER.battery;
  return chip.kind === 'power' ? COPPER.phase : COPPER.decoupling;
}

// ---------- The print ----------

// Part numbers, as every real board has them: a letter for what the part is, and a number
// counted left to right in bands down the board, so neighbours have close numbers. Chips
// named by number (U12) take theirs from here too.
const LETTERS = Object.freeze({
  res: 'R', series: 'R', shunt: 'R', cap: 'C', can: 'C', bulk: 'C', coil: 'L', bead: 'FB', fuse: 'F', led: 'D', diode: 'D', guard: 'D',
  crystal: 'Y', button: 'SW', plug: 'J', fet: 'Q', cell: 'BT', magnetics: 'T',
});
const BAND = 12; // cells
function numberParts(parts) {
  const letterOf = (part) => (part.pack ? 'RN' : LETTERS[part.type]) || (part.kind === 'header' || part.kind === 'port' ? 'J' : part.numbered && part.label[0] === 'Q' ? 'Q' : 'U');
  const band = (part) => Math.floor(centre(part)[1] / BAND);
  const byPlace = (a, b) => band(a) - band(b) || centre(a)[0] - centre(b)[0] || centre(a)[1] - centre(b)[1];
  const counts = {};
  const done = new Set();
  for (const first of [...parts].sort(byPlace)) {
    if (done.has(first)) continue;
    // A row takes its numbers together, so one label can stand for all of it.
    for (const part of first.row ? [...first.row].sort((a, b) => a.x0 - b.x0 || a.y0 - b.y0) : [first]) {
      done.add(part);
      const letter = letterOf(part);
      const from = (counts[letter] || 0) + 1;
      counts[letter] = from + (part.count && !part.pack ? part.count - 1 : 0);
      part.ref = `${letter}${from}`;
      if (counts[letter] > from) part.lastRef = `${letter}${counts[letter]}`;
      if (part.numbered) part.label = part.ref;
    }
  }
}

// Everything printed on the board, in pixels (owner request, December 24, 2026: real
// boards label nearly everything, ours only named its chips):
//   texts   { text, x, y, size, turned }: its middle, and whether it reads upward
//   lines   chips' corners and sides, each a run of points
//   arrows  the mark by a chip's first pin, three corners each
//   plate   the board's name plate: its box, serial number and bar code
// A text goes in the first of its places that is clear of every wire, pad, part, via and
// other text, or it is left out, as on a crowded real board. MKb<3 has no print: its look
// is settled. tests/bg-circuit.test.mjs checks all of it.
function printBoard(grid, { chips, traces, holes, vias, reserved, plate }) {
  const texts = [];
  const lines = [];
  const arrows = [];
  const taken = new Set([...vias, ...holes.flatMap(([hx, hy]) => Array.from({ length: 25 }, (_, i) => [hx - 2 + (i % 5), hy - 2 + Math.floor(i / 5)]))].map((point) => `${point}`));
  for (const box of reserved) for (let x = box.x0; x <= box.x1; x += 1) for (let y = box.y0; y <= box.y1; y += 1) taken.add(`${[x, y]}`);
  const used = (x, y) => !grid.onBoard(x, y) || grid.get(x, y) === PART || grid.get(x, y) === WIRE || taken.has(`${[x, y]}`);
  const boxes = [];

  // Is a box round (x, y), `w` by `h`, clear? Every grid point near it has to be unused, and
  // no diagonal may cut through it between two points further off.
  function clear(x, y, w, h) {
    for (let gx = Math.ceil((x - w / 2 - PRINT_GAP) / CELL); gx * CELL <= x + w / 2 + PRINT_GAP; gx += 1) {
      for (let gy = Math.ceil((y - h / 2 - PRINT_GAP) / CELL); gy * CELL <= y + h / 2 + PRINT_GAP; gy += 1) if (used(gx, gy)) return false;
    }
    for (let gx = Math.floor((x - w / 2 - 1) / CELL); gx * CELL < x + w / 2 + 1; gx += 1) {
      for (let gy = Math.floor((y - h / 2 - 1) / CELL); gy * CELL < y + h / 2 + 1; gy += 1) if (grid.crossed(gx, gy, gx + 1, gy + 1)) return false;
    }
    return boxes.every((box) => Math.abs(box.x - x) * 2 >= box.w + w + 3 || Math.abs(box.y - y) * 2 >= box.h + h + 3);
  }
  const widthOfText = (text, size = PRINT_SIZE) => text.length * size * 0.62;
  // Prints `text` at the first clear one of `places`, each [x, y, turned].
  function write(text, places, size = PRINT_SIZE) {
    const long = widthOfText(text, size);
    for (const [x, y, turned = false] of places) {
      const [w, h] = turned ? [size, long] : [long, size];
      if (!clear(x, y, w, h)) continue;
      boxes.push({ x, y, w, h });
      texts.push({ text, x, y, size, turned });
      return true;
    }
    return false;
  }

  // What is drawn round the parts first, so that no text lands on it: chips' and coils'
  // corners, the mark by the first pin, and the pin headers' outlines (drawPart).
  const wire = (x, y) => grid.get(x, y) === WIRE;
  const mark = (list, points) => {
    list.push(points);
    const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
    const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    boxes.push({ x: (left + right) / 2, y: (top + bottom) / 2, w: right - left, h: bottom - top });
  };
  const edges = (part) => [part.x0, part.y0, part.x1, part.y1].map((v) => v * CELL);
  const isLevel = (part) => part.kind === 'soic' && part.sides[0].out[1] !== 0; // pins above and below
  const drawn = chips.filter((part) => part.kind === 'qfp' || part.kind === 'soic' || part.type === 'coil');
  for (const part of chips.filter((other) => other.kind === 'header')) {
    const [x, y, w, h] = outline(part);
    boxes.push({ x: x + w / 2, y: y + h / 2, w: w + 4, h: h + 4 });
  }
  for (const part of drawn) {
    const [x0, y0, x1, y1] = edges(part);
    const off = 4; // from the body
    const arm = 4; // of a corner, along the body; the first pin's pad starts at 8
    [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([right, bottom]) => {
      const [cx, cy] = [right ? part.x1 : part.x0, bottom ? part.y1 : part.y0];
      const [sx, sy] = [right ? 1 : -1, bottom ? 1 : -1];
      if (wire(cx + sx, cy) && wire(cx, cy + sy)) return; // a line may cut across the corner
      const [px, py] = [cx * CELL + sx * off, cy * CELL + sy * off];
      if (!right && !bottom && part.type !== 'coil') mark(arrows, [[px - 3, py - 3], [px + 3, py - 3], [px - 3, py + 3]]);
      else if (part.kind !== 'soic') mark(lines, [[px, py - sy * (off + arm)], [px, py], [px - sx * (off + arm), py]]);
    });
    // The small outline ones have a line along each end instead.
    if (part.kind !== 'soic') continue;
    if (isLevel(part)) for (const x of [x0 - off, x1 + off]) mark(lines, [[x, y0 + 2], [x, y1 - 2]]);
    else for (const y of [y0 - off, y1 + off]) mark(lines, [[x0 + 2, y], [x1 - 2, y]]);
  }

  // A can capacitor's polarity: the half of its outline on the minus side is filled in.
  for (const part of chips.filter((other) => other.type === 'can')) {
    const [x0, y0, x1, y1] = edges(part);
    const way = Math.atan2(part.sides[1].out[1], part.sides[1].out[0]);
    for (const out of [2.5, 3.5]) {
      const radius = Math.min(x1 - x0, y1 - y0) / 2 + out;
      mark(lines, Array.from({ length: 13 }, (_, i) => way + ((i - 6) / 6) * 1.35).map((a) => [(x0 + x1) / 2 + Math.cos(a) * radius, (y0 + y1) / 2 + Math.sin(a) * radius]));
    }
  }

  // The number beside each chip that goes by a name, and each coil (its value is on it).
  for (const part of drawn) {
    const coil = part.type === 'coil';
    if (part.numbered && !coil) continue; // its number is on it already
    const [x0, y0, x1, y1] = edges(part);
    const long = widthOfText(part.ref);
    const [mx, my] = [(x0 + x1) / 2, (y0 + y1) / 2];
    const beside = [];
    if (part.kind !== 'qfp') {
      if (isLevel(part)) beside.push([x1 + CELL, my, true], [x0 - CELL, my, true]);
      else beside.push([mx, y0 - CELL], [mx, y1 + CELL]);
    }
    if (coil) beside.push([x1 + CELL, my, true], [x0 - CELL, my, true]);
    for (const y of [y0 - 1, y1 + 1]) beside.push([x0 - 10 - long / 2, y], [x1 + 10 + long / 2, y]);
    for (const x of [x0 - 1, x1 + 1]) beside.push([x, y0 - 10 - long / 2, true], [x, y1 + 10 + long / 2, true]);
    write(part.ref, beside);
  }

  // Pin headers: a number by the pin at each end, then the part number and what it is for.
  const names = HEADER_NAMES.map(([most, list]) => [most, shuffle([...list])]);
  for (const part of chips.filter((other) => other.kind === 'header')) {
    const upright = part.y1 > part.y0;
    const count = (upright ? part.y1 - part.y0 : part.x1 - part.x0) / 2 + 1;
    const [x0, y0, x1, y1] = edges(part);
    const pins = new Set(allPins(part).map(String));
    if (pins.has(`${[part.x0, part.y0]}`)) write('1', [upright ? [x0, y0 - 14] : [x0 - 13, y0]]);
    if (pins.has(`${[part.x1, part.y1]}`)) write(`${count}`, [upright ? [x1, y1 + 14] : [x1 + 13 + (count > 9 ? 2 : 0), y1]]);
    const name = names.find(([most]) => count <= most)[1].pop();
    for (const text of name ? [`${part.ref} ${name}`, part.ref] : [part.ref]) {
      const half = widthOfText(text) / 2;
      const places = upright
        ? [[x0, y0 - 25], [x1, y1 + 25], [x0, y0 - 21 - half, true], [x1, y1 + 21 + half, true], ...[2, 3].flatMap((k) => [[x0 + k * CELL, (y0 + y1) / 2, true], [x0 - k * CELL, (y0 + y1) / 2, true]])]
        : [[x0 - 19 - half, y0], [x1 + 23 + half, y1], ...[2, 3].flatMap((k) => [[(x0 + x1) / 2, y0 - k * CELL], [(x0 + x1) / 2, y0 + k * CELL]])];
      if (write(text, places)) break;
    }
  }

  // The rest, number and all, beside the part: along it, on whichever side is clear.
  // Parts in a tight row have one label for all of them, the first number and the last, at
  // either end of the row or beyond its vias.
  for (const part of chips) {
    const row = part.kind === 'row' ? [part] : part.row;
    if (!row || row[0] !== part) continue;
    const refs = [...row].sort((a, b) => a.x0 - b.x0 || a.y0 - b.y0);
    const [from, to] = [refs[0].ref, refs[refs.length - 1].lastRef || refs[refs.length - 1].ref];
    const [xs, ys] = [0, 1].map((axis) => row.flatMap((one) => [...allPins(one).map((pin) => pin[axis]), axis ? one.y0 : one.x0, axis ? one.y1 : one.x1]).map((v) => v * CELL));
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const [mx, my] = [(x0 + x1) / 2, (y0 + y1) / 2];
    const upright = part.sides[0].out[1] !== 0; // its parts stand up and down, side by side
    for (const text of from === to ? [from] : [`${from}-${to}`, from]) {
      const half = widthOfText(text) / 2;
      const places = [];
      for (const k of [1, 2]) {
        for (const shift of [0, 8, -8, 16, -16]) {
          if (upright) places.push([x1 + k * CELL, my + shift, true], [x0 - k * CELL, my + shift, true]);
          else places.push([mx + shift, y1 + k * CELL], [mx + shift, y0 - k * CELL]);
        }
      }
      for (const k of [2, 3]) {
        if (upright) places.push([mx, y0 - k * CELL - 3], [mx, y1 + k * CELL + 3]);
        else places.push([x0 - k * CELL - 3, my, true], [x1 + k * CELL + 3, my, true]);
      }
      for (const shift of [0, 10, -10]) places.push([x1 + 8 + half, my + shift], [x0 - 8 - half, my + shift]);
      if (write(text, places)) break;
    }
  }
  for (const part of chips) {
    if ((part.kind !== 'passive' && part.kind !== 'power' && part.kind !== 'port') || part.row) continue;
    if (part.type === 'coil' || (part.numbered && part.type !== 'can')) continue; // done above, or on the part
    const [x0, y0, x1, y1] = edges(part);
    const [mx, my] = [(x0 + x1) / 2, (y0 + y1) / 2];
    const half = widthOfText(part.ref) / 2;
    if (hasBody(part) || part.type === 'plug') {
      // Clear of what stands out from its body: a port's tabs, the power plug's housing.
      const out = part.kind === 'port' || part.type === 'plug' ? 9 : 0;
      const around = (long) => [[mx, y0 - CELL - out], [mx, y1 + CELL + out], [x1 + 8 + out + long, my], [x0 - 8 - out - long, my], [x1 + CELL + out, y0 + long, true], [x0 - CELL - out, y0 + long, true], [x1 + 8 + out + long, y0 + 4], [x1 + 8 + out + long, y1 - 4]];
      if (part.type !== 'plug' || !write(`${part.ref} ${part.label}`, around(widthOfText(`${part.ref} ${part.label}`) / 2))) write(part.ref, around(half));
      continue;
    }
    const upright = part.x0 === part.x1;
    const places = [];
    for (const shift of [0, 6, -6]) for (const k of [1, -1]) places.push(upright ? [mx + k * CELL, my + shift, true] : [mx + shift, my + k * CELL]);
    if (upright) for (const k of [1, -1]) places.push([mx + k * (7 + half), my]);
    write(part.ref, places);
  }

  // Test points say which signal they are for.
  const probes = shuffle([...PROBE_NAMES]);
  for (const trace of traces.filter((other) => other.test)) {
    const [x, y] = trace.points[trace.points.length - 1].map((v) => v * CELL);
    const text = probes[0];
    if (!text) break;
    const half = widthOfText(text) / 2;
    if (write(text, [[x + 7 + half, y], [x - 7 - half, y], [x, y - CELL], [x, y + CELL]])) probes.shift();
  }

  // Its serial number and the bars of its sticker, new on every board.
  const digits = (n) => Array.from({ length: n }, () => '0123456789ABCDEF'[randInt(0, 15)]).join('');
  return {
    texts, lines, arrows,
    plate: plate && { ...plate, serial: `S/N ${digits(4)}-${digits(4)}`, bars: Array.from({ length: 40 }, () => randInt(1, 3)) },
  };
}

// MKb<3's wires (owner requests, October 15, 2026), by the side of the chip they leave
// from: left always violet, top always teal, bottom always gold copper carrying only gold
// (power) data, and the right a mix of all three, line by line in turn. The left and top
// lines carry data in their own colour; the gold lines carry power.
function heroColours(hero, traces) {
  if (!hero) return;
  const pinOf = (trace) => (trace.chip === hero ? trace.points[0] : trace.points[trace.points.length - 1]);
  const sideOf = ([x, y]) => (x < hero.x0 ? 'left' : x > hero.x1 ? 'right' : y < hero.y0 ? 'top' : 'bottom');
  const FIXED = { left: 'violet', top: 'teal', bottom: 'gold' };
  // The right side line by line, each taking the next of the three colours in turn from a
  // random start (owner request, October 16, 2026), so all three always show there.
  const MIX = shuffle(['violet', 'teal', 'gold']);
  const right = traces
    .filter((trace) => (trace.chip === hero || trace.end === hero) && sideOf(pinOf(trace)) === 'right')
    .sort((a, b) => pinOf(a)[1] - pinOf(b)[1]);
  const rightTone = new Map();
  right.forEach((trace, i) => rightTone.set(trace, MIX[i % MIX.length]));
  for (const trace of traces) {
    if (trace.chip !== hero && trace.end !== hero) continue;
    const side = sideOf(pinOf(trace));
    const tone = FIXED[side] || rightTone.get(trace);
    trace.tone = tone;
    trace.signal = tone === 'gold' ? 'power' : 'data';
    trace.heroSide = side; // for heroFlow
  }
}

// How data moves on one of MKb<3's lines, by the side it leaves from (owner request,
// October 15, 2026): 'feed' on the right, where data streams in at a high rate in full
// trains; 'rail' on the bottom, where power beats in toward it on a fixed clock (same
// gap, same beats, same speed); null for the left and top, and for every other part,
// which keep the ordinary rules. Feeds and rails only ever run toward MKb<3.
function heroFlow(trace) {
  if (!trace || !trace.heroSide) return null;
  return trace.heroSide === 'right' ? 'feed' : trace.heroSide === 'bottom' ? 'rail' : null;
}

// The lines with a rhythm or a direction of their own. MKb<3's feeds and rails (heroFlow)
// and a crystal's pair ('clock', ticking steadily into its chip) only run toward
// trace.chip; the lines through a resistor to a status light ('drive') only run away
// from it, as the chip switches the light; and the power corner's ('power') only run on
// from the connector or the controller, phase by phase. The coin cell's line only runs
// away from the cell ('drive' again) and the reset button's only in to its chip
// ('press'). null: the ordinary rules.
const OUTWARD = new Set(['drive', 'power']);
const wayOf = (flow) => (flow ? (OUTWARD.has(flow) ? 'out' : 'in') : null);
function lineFlow(trace) {
  const own = heroFlow(trace);
  if (own || !trace) return own;
  if (trace.phase !== undefined) return 'power';
  if (trace.end && trace.end.type === 'crystal') return 'clock';
  if (trace.end && trace.end.type === 'button') return 'press';
  if (trace.end && trace.chip.type === 'cell') return 'drive';
  const lamp = (part) => Boolean(part && (part.type === 'led' || part.light));
  return lamp(trace.chip) || lamp(trace.end) ? 'drive' : null;
}

// The little dots inside a chip, in pixels: a ball-grid processor's balls (all but those
// under its label) and a quad package's thermal vias. They light up gold as the chip
// works (makeLights). Exported for tests; it uses no DOM.
export function chipDots(part) {
  const x = part.x0 * CELL;
  const y = part.y0 * CELL;
  const w = (part.x1 - part.x0) * CELL;
  const h = (part.y1 - part.y0) * CELL;
  const dots = [];
  if (part.kind === 'bga') {
    for (let bx = x + CELL; bx < x + w - 2; bx += CELL) {
      for (let by = y + CELL; by < y + h - 2; by += CELL) {
        const underLabel = bx > x + w * 0.3 - 2 && bx < x + w * 0.7 + 2 && by > y + h * 0.42 - 2 && by < y + h * 0.58 + 2;
        if (!underLabel) dots.push([bx, by]);
      }
    }
  } else if (part.kind === 'qfp') {
    const { share, vias } = thermalPad(part);
    const inset = Math.round(w * share);
    for (let i = 1; i <= vias; i += 1) {
      for (let j = 1; j <= vias; j += 1) dots.push([x + inset + ((w - inset * 2) * i) / (vias + 1), y + inset + ((h - inset * 2) * j) / (vias + 1)]);
    }
  }
  return dots;
}

// A quad package's thermal pad: its inset from the body edge, as a share of the body,
// and its vias a side. A medium package (8 cells or more a side) has a bigger pad with
// 7x7 vias (owner request, October 17, 2026: more glowing dots to match its size); a
// small one 3x3.
function thermalPad(part) {
  const medium = Math.min(part.x1 - part.x0, part.y1 - part.y0) >= 8;
  return medium ? { share: 0.22, vias: 7 } : { share: 0.28, vias: 3 };
}

// The chips at work (owner request, October 15, 2026): their dots switch on and off in
// gold, at random, like a processor's activity, and a run of them lights in sequence
// now and then. Data arriving at a chip (poke) sets a burst going there. Each dot fades
// in and out over LIGHT_FADE seconds. Exported for tests; it uses no DOM.
const LIGHT_FADE = 0.09;
// MKb<3's dots (owner requests, October 16, 2026): 42% of them lit on average, the
// answer to life, the universe and everything. Its rests between flashes are tuned for
// that average (measured over two minutes on eight boards); at its busiest it goes no
// higher than HEART_PEAK.
const HEART_PEAK = 0.48;
export function makeLights(parts, { visible = () => true } = {}) {
  const chips = parts.map((part) => ({ part, dots: chipDots(part) })).filter((chip) => chip.dots.length);
  const dots = [];
  for (const chip of chips) {
    chip.first = dots.length;
    chip.peak = chip.part.hero ? Math.floor(chip.dots.length * HEART_PEAK) : chip.dots.length;
    chip.lit = 0;
    for (const [x, y] of chip.dots) dots.push({ x, y, chip, on: false, level: 0, next: random() * 4 });
  }
  const byPart = new Map(chips.map((chip) => [chip.part, chip]));
  const toggle = (dot, on) => {
    dot.on = on;
    // Busier since October 16, 2026 (owner request: more of them switching): shorter
    // rests between flashes, about a quarter of them lit at once.
    // MKb<3 rests less: these rests give its 42% average.
    dot.next = on ? rand(0.15, 0.8) : dot.chip.part.hero ? rand(0.26, 1.02) : rand(0.4, 2.2);
  };
  function burst(chip, size) {
    // A short run along a row of the grid, one dot after another, like a signal walking
    // across the die.
    const start = Math.floor(random() * chip.dots.length);
    for (let k = 0; k < size && start + k < chip.dots.length; k += 1) {
      const dot = dots[chip.first + start + k];
      dot.on = false;
      dot.next = k * 0.06;
      dot.burst = true;
    }
  }
  return {
    dots,
    tick(dt) {
      // A dot counts as lit while it is switched on (fading in or fully bright).
      for (const chip of chips) chip.lit = 0;
      for (const dot of dots) if (dot.on) dot.chip.lit += 1;
      for (const dot of dots) {
        dot.next -= dt;
        if (dot.next <= 0) {
          // A chip at its peak lights no more until some go out; this one waits a moment.
          if (!dot.on && dot.chip.lit >= dot.chip.peak) {
            dot.next = rand(0.05, 0.3);
            dot.burst = false;
          } else if (dot.burst) {
            dot.chip.lit += 1;
            dot.burst = false;
            dot.on = true;
            dot.next = rand(0.15, 0.4);
          } else {
            if (!dot.on) dot.chip.lit += 1;
            toggle(dot, !dot.on);
          }
        }
        const target = dot.on ? 1 : 0;
        const step = dt / LIGHT_FADE;
        dot.level = dot.level < target ? Math.min(target, dot.level + step) : Math.max(target, dot.level - step);
      }
      for (const chip of chips) if (chip.dots.length > 20 && random() < dt * 1.8) burst(chip, 4 + Math.floor(random() * 6));
    },
    poke(part) {
      const chip = byPart.get(part);
      if (chip) burst(chip, Math.min(chip.dots.length, 3 + Math.floor(random() * 5)));
    },
    // The lit ones, for drawing: [x, y, level].
    lit() {
      return dots.filter((dot) => dot.level > 0.02 && visible(dot)).map((dot) => [dot.x, dot.y, dot.level]);
    },
  };
}

// The status lights (owner request, December 24, 2026). The first of each row is a power
// light, always on; the others blink as a signal reaches them through their resistor, or
// as data reaches the chip that drives them, the way an activity light does. Exported
// for tests; it uses no DOM.
const LED_HOLD = 0.18; // seconds at full strength
const LED_FADE = 0.45; // seconds from there to dark
export function makeLeds(parts) {
  const leds = parts.flatMap((part) => part.lamps || [part]).filter((part) => part.type === 'led').map((part) => ({ part, hold: 0, level: part.steady ? 0.7 : 0 }));
  return {
    leds,
    tick(dt) {
      for (const led of leds) {
        if (led.hold > 0) led.hold -= dt;
        else led.level = Math.max(led.part.steady ? 0.7 : 0, led.level - dt / LED_FADE);
      }
    },
    // A signal or data reached this part: its light, or the lights it drives, blink.
    poke(part) {
      for (const led of leds) {
        if (led.part !== part && led.part.driver !== part) continue;
        led.level = 1;
        led.hold = LED_HOLD;
      }
    },
    // The lit ones, for drawing: [x, y, level, colour].
    lit() {
      return leds.filter((led) => led.level > 0.02).map(({ part, level }) => [((part.x0 + part.x1) / 2) * CELL, ((part.y0 + part.y1) / 2) * CELL, level, COLORS[part.hue]]);
    },
  };
}

// ---------- Drawing and pulses ----------

// A trace in pixels, with the cumulative length at each corner for placing pulses.
function toPixels(trace) {
  const points = trace.points.map(([x, y]) => [x * CELL, y * CELL]);
  const at = [0];
  for (let i = 1; i < points.length; i += 1) {
    at.push(at[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  }
  // Its top-left corner, to tell whether any of it is in view (the window is never
  // offset into the board, so only the near edges matter).
  const minX = Math.min(...points.map((p) => p[0]));
  const minY = Math.min(...points.map((p) => p[1]));
  return { ...trace, points, at, length: at[at.length - 1], minX, minY };
}

function pointAt(trace, distance) {
  const d = Math.max(0, Math.min(trace.length, distance));
  let i = 1;
  while (i < trace.at.length - 1 && trace.at[i] < d) i += 1;
  const [x0, y0] = trace.points[i - 1];
  const [x1, y1] = trace.points[i];
  const span = trace.at[i] - trace.at[i - 1] || 1;
  const t = (d - trace.at[i - 1]) / span;
  return [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t];
}

// The outline a part glows along when a pulse reaches it, in pixels.
function outline(part) {
  const grow = hasBody(part) && part.x1 > part.x0 && part.y1 > part.y0 ? 0 : CELL * 0.6;
  return [part.x0 * CELL - grow, part.y0 * CELL - grow, (part.x1 - part.x0) * CELL + grow * 2, (part.y1 - part.y0) * CELL + grow * 2];
}

// A rounded box's path (arcTo, as older browsers have no roundRect).
function roundedBox(b, x, y, w, h, r) {
  b.beginPath();
  b.moveTo(x + r, y);
  b.arcTo(x + w, y, x + w, y + h, r);
  b.arcTo(x + w, y + h, x, y + h, r);
  b.arcTo(x, y + h, x, y, r);
  b.arcTo(x, y, x + w, y, r);
  b.closePath();
}

// A connector on the board's edge (portRow): its metal shell from above, with the lip that
// faces off the board, the tabs that hold it down and the pins behind it.
function drawPort(b, part) {
  const { out, pins } = part.sides[0];
  // Drawn as if on the top edge, then turned if it is on the left: d runs in from the
  // edge, a along it.
  const box = (a, d, along, deep) => (out[1]
    ? [part.x0 * CELL + a, part.y0 * CELL + d, along, deep]
    : [part.x0 * CELL + d, part.y0 * CELL + a, deep, along]);
  const wide = (out[1] ? part.x1 - part.x0 : part.y1 - part.y0) * CELL;
  const deep = (out[1] ? part.y1 - part.y0 : part.x1 - part.x0) * CELL;
  b.fillStyle = `rgba(${INK.gold}, 0.5)`;
  for (const d of [deep * 0.3, deep * 0.7]) for (const a of [-5, wide]) b.fillRect(...box(a, d - 6, 5, 12));
  b.fillStyle = `rgba(${INK.path}, 0.75)`;
  for (const [px, py] of pins) {
    const [pw, ph] = out[0] ? [CELL, 4] : [4, CELL];
    b.fillRect(px * CELL - out[0] * CELL * 0.5 - pw / 2, py * CELL - out[1] * CELL * 0.5 - ph / 2, pw, ph);
  }
  b.fillStyle = `rgba(${INK.pour}, 0.95)`;
  b.fillRect(...box(0, 0, wide, deep));
  b.strokeStyle = `rgba(${INK.path}, 0.85)`;
  b.lineWidth = 1.2;
  b.strokeRect(...box(0, 0, wide, deep));
  b.fillStyle = `rgba(${INK.path}, 0.6)`;
  b.fillRect(...box(-3, 0, wide + 6, 4)); // the lip
  b.strokeStyle = `rgba(${INK.path}, 0.55)`;
  b.lineWidth = 1;
  if (part.type === 'lan') {
    // The socket's eight contacts, and the windows over its two lights.
    for (let i = 0; i < 8; i += 1) b.strokeRect(...box(wide / 2 - 21 + i * 6 - 1, deep - 20, 1.5, 12));
    b.fillStyle = `rgba(${INK.board}, 0.8)`;
    for (const lamp of part.lamps) b.fillRect(lamp.x0 * CELL - 5, lamp.y0 * CELL - 5, 10, 10);
  } else {
    // The springs that grip the plug: two on USB, two slim ones on HDMI, whose shell also
    // narrows toward the back.
    const slim = part.type === 'hdmi';
    for (const a of [wide * 0.28, wide * 0.72]) b.strokeRect(...box(a - (slim ? 3 : 7), 9, slim ? 6 : 14, slim ? 12 : 9));
    if (slim) b.strokeRect(...box(8, deep - 9, wide - 16, 4));
    else b.strokeRect(...box(6, deep - 11, wide - 12, 5));
  }
  b.fillStyle = `rgba(${INK.path}, 1)`;
  // The name, between the springs or contacts. HDMI's is as long as its shell is deep, so on
  // the left edge it sits further out.
  const middle = part.type === 'lan' ? deep * 0.3 + 7 : part.type === 'usb' ? deep * 0.46 + 7 : out[1] ? 31 : 23;
  const [lx, ly, lw, lh] = box(0, middle, wide, 0);
  b.fillText(part.label, lx + lw / 2, ly + lh / 2);
}

// The coin cell, `box` in pixels: the round battery in its holder, the spring clip that
// touches its top over the side its line leaves from.
function drawCell(b, part, [x, y, w, h]) {
  const cx = x + w / 2;
  const cy = y + h / 2;
  const radius = w / 2;
  const [ox, oy] = part.sides[0].out;
  b.fillStyle = `rgba(${INK.path}, 0.75)`;
  for (const { out, pins: [[px, py]] } of part.sides) {
    const [pw, ph] = out[0] ? [CELL, 12] : [12, CELL];
    b.fillRect(px * CELL - out[0] * CELL * 0.5 - pw / 2, py * CELL - out[1] * CELL * 0.5 - ph / 2, pw, ph);
  }
  b.fillStyle = `rgba(${INK.board}, 0.8)`;
  b.strokeStyle = `rgba(${INK.path}, 0.75)`;
  b.lineWidth = 1.4;
  b.beginPath();
  b.arc(cx, cy, radius, 0, Math.PI * 2);
  b.fill();
  b.stroke();
  b.fillStyle = `rgba(${INK.pour}, 1)`;
  b.lineWidth = 1;
  b.beginPath();
  b.arc(cx, cy, radius - 6, 0, Math.PI * 2);
  b.fill();
  b.stroke();
  b.strokeStyle = `rgba(${INK.path}, 0.4)`;
  b.beginPath();
  b.arc(cx, cy, radius - 10, 0, Math.PI * 2);
  b.stroke();
  // The clip.
  const [kw, kh] = ox ? [12, 16] : [16, 12];
  b.fillStyle = `rgba(${INK.path}, 0.7)`;
  b.fillRect(cx + ox * (radius - 6) - kw / 2, cy + oy * (radius - 6) - kh / 2, kw, kh);
  b.fillStyle = `rgba(${INK.path}, 1)`;
  b.fillText('+', cx, cy - 10);
  b.fillText(part.label, cx, cy + 2);
}

// The reset button: a metal frame on its legs, with the round plunger in the middle.
function drawButton(b, part, [x, y, w, h]) {
  const [ox] = part.sides[0].out;
  b.fillStyle = `rgba(${INK.path}, 0.75)`;
  // Four legs, as the real thing has, though each pair is one contact.
  for (const end of [-1, 1]) {
    for (const k of [-1, 1]) {
      const [lx, ly] = ox ? [x + w / 2 + end * (w / 2 + 3), y + h / 2 + k * 13] : [x + w / 2 + k * 13, y + h / 2 + end * (h / 2 + 3)];
      b.fillRect(lx - 3, ly - 3, 6, 6);
    }
  }
  for (const { out, pins: [[px, py]] } of part.sides) {
    const [pw, ph] = out[0] ? [CELL, 4] : [4, CELL];
    b.fillRect(px * CELL - out[0] * CELL * 0.5 - pw / 2, py * CELL - out[1] * CELL * 0.5 - ph / 2, pw, ph);
  }
  b.fillStyle = `rgba(${INK.pour}, 0.95)`;
  b.strokeStyle = `rgba(${INK.path}, 0.85)`;
  b.lineWidth = 1.2;
  b.fillRect(x, y, w, h);
  b.strokeRect(x, y, w, h);
  b.fillStyle = `rgba(${INK.board}, 0.9)`;
  b.beginPath();
  b.arc(x + w / 2, y + h / 2, w * 0.36, 0, Math.PI * 2);
  b.fill();
  b.stroke();
  b.fillStyle = `rgba(${INK.path}, 1)`;
  b.fillText(part.label, x + w / 2, y + h / 2);
}

// The power corner's parts (makePower), at `box` in pixels.
function drawPower(b, part, [x, y, w, h]) {
  const cx = x + w / 2;
  const cy = y + h / 2;
  b.lineWidth = 1.2;
  if (part.type === 'plug') {
    // The connector: a keyed housing with a latch, ground pins toward the board's edge
    // and the supply pins, in gold, toward the transistors.
    const [ground, supply] = part.sides;
    const [bx, by, bw, bh] = [x - 9, y - 9, w + 18, h + 18];
    b.fillStyle = `rgba(${INK.board}, 0.55)`;
    b.fillRect(bx, by, bw, bh);
    b.strokeStyle = `rgba(${INK.path}, 0.7)`;
    b.strokeRect(bx, by, bw, bh);
    // The latch, in the middle of the edge that faces off the board.
    const [ox, oy] = ground.out;
    b.fillStyle = `rgba(${INK.path}, 0.45)`;
    if (ox) b.fillRect(ox < 0 ? bx - 4 : bx + bw, cy - 7, 4, 14);
    else b.fillRect(cx - 7, oy < 0 ? by - 4 : by + bh, 14, 4);
    for (const [side, ink] of [[ground, `rgba(${INK.path}, 0.85)`], [supply, `rgba(${INK.gold}, 0.7)`]]) {
      b.strokeStyle = ink;
      for (const [px, py] of side.pins) {
        b.strokeRect(px * CELL - 5.5, py * CELL - 5.5, 11, 11);
        b.fillStyle = ink;
        b.fillRect(px * CELL - 2, py * CELL - 2, 4, 4);
      }
    }
    return; // (its name is part of the print)
  }
  // The pads its row runs through, wide ones for the current, and a transistor's gate.
  b.fillStyle = `rgba(${INK.path}, 0.8)`;
  part.sides.forEach(({ out, pins }, i) => {
    for (const [px, py] of pins) {
      const [along, wide] = i < 2 ? [8, part.type === 'fet' ? 22 : part.type in INPUT_PARTS ? 12 : 14] : [CELL, 4];
      const [pw, ph] = out[0] ? [along, wide] : [wide, along];
      const back = i < 2 ? 0 : CELL * 0.5;
      b.fillRect(px * CELL - out[0] * back - pw / 2, py * CELL - out[1] * back - ph / 2, pw, ph);
    }
  });
  b.strokeStyle = `rgba(${INK.path}, 0.75)`;
  if (part.type === 'can') {
    // A can capacitor from above: a round metal can on its square base, the stripe on the
    // side that goes to the power plane.
    const [ox, oy] = part.sides[1].out;
    const radius = Math.min(w, h) / 2;
    b.fillStyle = `rgba(${INK.pour}, 0.95)`;
    b.beginPath();
    b.arc(cx, cy, radius, 0, Math.PI * 2);
    b.fill();
    b.stroke();
    const way = Math.atan2(oy, ox);
    b.fillStyle = `rgba(${INK.path}, 0.6)`;
    b.beginPath();
    b.arc(cx, cy, radius - 2.5, way - 0.85, way + 0.85);
    b.closePath();
    b.fill();
    b.fillStyle = `rgba(${INK.path}, 0.95)`;
    b.fillText(part.value, cx - ox * 4, cy - oy * 5);
    return;
  }
  if (part.type in INPUT_PARTS) {
    drawInput(b, part, [cx, cy]);
    return;
  }
  b.fillStyle = `rgba(${INK.board}, 0.7)`;
  b.fillRect(x, y, w, h);
  b.strokeRect(x, y, w, h);
  if (part.type === 'coil') {
    // A shielded power inductor: a square body with a ring for the winding.
    b.beginPath();
    b.arc(cx, cy, Math.min(w, h) * 0.36, 0, Math.PI * 2);
    b.stroke();
  } else {
    // A power transistor: a metal tab across the side the supply comes in by.
    const [ox, oy] = part.sides[0].out;
    b.fillStyle = `rgba(${INK.pour}, 0.95)`;
    if (ox) b.fillRect(ox < 0 ? x : x + w - 7, y, 7, h);
    else b.fillRect(x, oy < 0 ? y : y + h - 7, w, 7);
  }
  b.fillStyle = `rgba(${INK.path}, 0.85)`;
  const [sx, sy] = part.type === 'fet' ? scale(part.sides[0].out, -3.5) : [0, 0];
  b.fillText(part.value || part.label, cx + sx, cy + sy);
}

// What stands behind the power connector (INPUT_PARTS), centred on (cx, cy). The current
// runs on toward its second side.
function drawInput(b, part, [cx, cy]) {
  const [dx, dy] = part.sides[1].out;
  const long = INPUT_PARTS[part.type] * CELL - 2;
  const wide = part.type === 'shunt' ? Math.max(part.x1 - part.x0, part.y1 - part.y0) * CELL - 4 : part.type === 'diode' ? 15 : 13;
  // A box `from` to `to` px along the current from the middle, across its whole width.
  const box = (from, to, across = wide) => (dx
    ? [cx + Math.min(from * dx, to * dx), cy - across / 2, to - from, across]
    : [cx - across / 2, cy + Math.min(from * dy, to * dy), across, to - from]);
  b.fillStyle = part.type === 'shunt' ? `rgba(${INK.pour}, 0.95)` : `rgba(${INK.board}, 1)`;
  b.fillRect(...box(-long / 2, long / 2));
  if (part.type === 'fuse') {
    // A metal cap at each end, its rating between them.
    b.fillStyle = `rgba(${INK.pour}, 1)`;
    b.fillRect(...box(-long / 2, -long / 2 + 6));
    b.fillRect(...box(long / 2 - 6, long / 2));
  } else if (part.type === 'diode') {
    // The band marks the end the current comes out of.
    b.fillStyle = `rgba(${INK.path}, 0.9)`;
    b.fillRect(...box(long / 2 - 9, long / 2 - 4));
  } else {
    // A strip of bare metal between two long pads.
    b.fillStyle = `rgba(${INK.path}, 0.6)`;
    b.fillRect(...box(-long / 2, -long / 2 + 4));
    b.fillRect(...box(long / 2 - 4, long / 2));
  }
  b.strokeRect(...box(-long / 2, long / 2));
  if (!part.value) return;
  b.fillStyle = `rgba(${INK.path}, 1)`;
  b.save();
  b.font = `${part.type === 'fuse' ? 7 : 9}px ui-monospace, Consolas, monospace`;
  b.translate(cx, cy);
  if (part.type === 'fuse' ? dy : dx) b.rotate(-Math.PI / 2); // along the body, whichever way it lies
  b.fillText(part.value, 0, 0);
  b.restore();
}

// The print (printBoard): over the copper and under the parts, as on a real board.
function drawPrint(b, { texts, lines, arrows, plate }) {
  const ink = `rgba(${INK.print}, ${PRINT_STRENGTH})`;
  b.save();
  b.fillStyle = ink;
  b.strokeStyle = ink;
  b.lineWidth = 1;
  b.beginPath();
  for (const line of lines) line.forEach(([x, y], i) => (i ? b.lineTo(x, y) : b.moveTo(x, y)));
  b.stroke();
  b.beginPath();
  for (const arrow of arrows) {
    arrow.forEach(([x, y], i) => (i ? b.lineTo(x, y) : b.moveTo(x, y)));
    b.closePath();
  }
  b.fill();
  for (const { text, x, y, size, turned } of texts) {
    b.font = `${size}px ui-monospace, Consolas, monospace`;
    if (!turned) {
      b.fillText(text, x, y);
      continue;
    }
    b.save();
    b.translate(x, y);
    b.rotate(-Math.PI / 2);
    b.fillText(text, 0, 0);
    b.restore();
  }
  if (plate) drawPlate(b, plate);
  b.restore();
}

// The board's name plate: its name, revision and date code, and the sticker with its serial
// number in bars.
function drawPlate(b, plate) {
  const x = plate.x0 * CELL + 4;
  const y = plate.y0 * CELL;
  b.textAlign = 'left';
  b.font = 'bold 13px ui-monospace, Consolas, monospace';
  b.fillText(PLATE.name, x, y + 8);
  b.font = '8px ui-monospace, Consolas, monospace';
  b.fillText(`${PLATE.revision}  ${PLATE.date}`, x, y + 21);
  b.strokeRect(x + 0.5, y + 29.5, PLATE.cols * CELL - 9, 20);
  b.font = '7px ui-monospace, Consolas, monospace';
  b.fillText(plate.serial, x + 5, y + 44);
  // Bars and gaps by turns, right across the sticker.
  let at = x + 5;
  plate.bars.forEach((bar, i) => {
    if (i % 2 === 0 && at + bar <= x + PLATE.cols * CELL - 13) b.fillRect(at, y + 32, bar, 7);
    at += bar + 0.5;
  });
}

// A row of series resistors across a bus (seriesRows): one on each line, or one package
// over all of them.
function drawSeries(b, part) {
  const [{ out: [dx], pins }, { pins: far }] = part.sides;
  const box = (x, y, along, across) => (dx ? [x - along / 2, y - across / 2, along, across] : [x - across / 2, y - along / 2, across, along]);
  b.fillStyle = `rgba(${INK.path}, 0.75)`;
  for (const [px, py] of [...pins, ...far]) b.fillRect(...box(px * CELL, py * CELL, 6, part.pack ? 5 : 6));
  b.lineWidth = 1;
  b.strokeStyle = `rgba(${INK.path}, 0.6)`;
  const middles = pins.map(([px, py], i) => [((px + far[i][0]) / 2) * CELL, ((py + far[i][1]) / 2) * CELL]);
  if (!part.pack) {
    for (const [x, y] of middles) b.strokeRect(...box(x, y, 10, 7));
    return;
  }
  const mean = (axis) => middles.reduce((n, point) => n + point[axis], 0) / middles.length;
  const body = box(mean(0), mean(1), 14, (part.count - 1) * CELL + 8);
  b.fillStyle = `rgba(${INK.board}, 1)`;
  b.fillRect(...body);
  b.strokeRect(...body);
  b.fillStyle = `rgba(${INK.path}, 0.85)`;
  b.beginPath();
  b.arc(body[0] + 4, body[1] + 4, 1.4, 0, Math.PI * 2);
  b.fill();
}

function drawPart(b, part) {
  if (part.kind === 'port') {
    drawPort(b, part);
    return;
  }
  if (part.type === 'cell' || part.type === 'button') {
    (part.type === 'cell' ? drawCell : drawButton)(b, part, outline(part));
    return;
  }
  if (part.kind === 'header') {
    const [x, y, w, h] = outline(part);
    b.strokeStyle = `rgba(${INK.path}, 0.45)`;
    b.lineWidth = 1;
    b.strokeRect(x - 2, y - 2, w + 4, h + 4);
    b.lineWidth = 1.6; // (its name is part of the print)
    b.strokeStyle = `rgba(${INK.ring}, 0.6)`;
    allPins(part).forEach(([px, py], i) => {
      b.beginPath();
      if (i === 0) b.rect(px * CELL - 3.5, py * CELL - 3.5, 7, 7);
      else b.arc(px * CELL, py * CELL, 3.6, 0, Math.PI * 2);
      b.stroke();
    });
    return;
  }
  if (part.type === 'crystal') {
    // A metal can: rounded, with the lid's edge pressed in, on four pads.
    const [x, y, w, h] = outline(part);
    b.fillStyle = `rgba(${INK.path}, 0.75)`;
    for (const side of part.sides) {
      for (const [px, py] of side.pins) {
        const [pw, ph] = side.out[0] ? [CELL, 5] : [5, CELL];
        b.fillRect(px * CELL - side.out[0] * CELL * 0.5 - pw / 2, py * CELL - side.out[1] * CELL * 0.5 - ph / 2, pw, ph);
      }
    }
    b.fillStyle = `rgba(${INK.pour}, 0.95)`;
    b.strokeStyle = `rgba(${INK.path}, 0.85)`;
    b.lineWidth = 1.2;
    roundedBox(b, x, y, w, h, 5);
    b.fill();
    b.stroke();
    b.strokeStyle = `rgba(${INK.path}, 0.45)`;
    b.lineWidth = 1;
    roundedBox(b, x + 3, y + 3, w - 6, h - 6, 3);
    b.stroke();
    b.fillStyle = `rgba(${INK.path}, 0.95)`;
    b.fillText(part.label, x + w / 2, y + h / 2);
    return;
  }
  if (part.type === 'bulk') {
    // A block capacitor: a molded box on two pads, with the stripe at its plus end.
    const [x, y, w, h] = outline(part);
    const [dx, dy] = part.sides[0].out;
    b.fillStyle = `rgba(${INK.path}, 0.75)`;
    for (const { out, pins: [[px, py]] } of part.sides) {
      // From just outside its pin right up to the body.
      const [cx, cy] = [px * CELL - out[0] * 3, py * CELL - out[1] * 3];
      b.fillRect(cx - (dx ? 7 : 6), cy - (dx ? 6 : 7), dx ? 14 : 12, dx ? 12 : 14);
    }
    b.fillStyle = `rgba(${INK.pour}, 1)`;
    b.fillRect(x + 1, y + 1, w - 2, h - 2);
    b.fillStyle = `rgba(${INK.path}, 0.7)`;
    if (dx) b.fillRect(dx < 0 ? x + 2 : x + w - 6, y + 1, 4, h - 2);
    else b.fillRect(x + 1, dy < 0 ? y + 2 : y + h - 6, w - 2, 4);
    b.strokeStyle = `rgba(${INK.path}, 0.75)`;
    b.lineWidth = 1.2;
    b.strokeRect(x + 1, y + 1, w - 2, h - 2);
    b.fillStyle = `rgba(${INK.path}, 1)`;
    b.fillText(part.value, x + w / 2 - dx * 2, y + h / 2 - dy * 2);
    return;
  }
  if (part.type === 'series') {
    drawSeries(b, part);
    return;
  }
  if (part.kind === 'passive') {
    // Two pads with the part's body between them: a resistor's is hollow, a capacitor's
    // solid with metal ends, a status light's holds its lens, a bead's is one dark block.
    const flat = part.sides[0].out[0] !== 0;
    const mx = ((part.x0 + part.x1) / 2) * CELL;
    const my = ((part.y0 + part.y1) / 2) * CELL;
    const box = (along, across) => (flat ? [mx - along / 2, my - across / 2, along, across] : [mx - across / 2, my - along / 2, across, along]);
    const cap = part.type === 'cap';
    if (cap) {
      b.fillStyle = `rgba(${INK.pour}, 1)`;
      b.fillRect(...box(18, 8));
    }
    if (part.type === 'bead') {
      b.fillStyle = `rgba(${INK.board}, 1)`;
      b.fillRect(...box(20, 9));
      b.strokeStyle = `rgba(${INK.path}, 0.75)`;
      b.lineWidth = 1;
      b.strokeRect(...box(20, 9));
      b.fillStyle = `rgba(${INK.pour}, 1)`;
      b.fillRect(...box(12, 4));
      return;
    }
    b.fillStyle = `rgba(${INK.path}, 0.75)`;
    for (const [px, py] of allPins(part)) {
      const [pw, ph] = cap ? (flat ? [5, 8] : [8, 5]) : [6, 6];
      b.fillRect(px * CELL - pw / 2, py * CELL - ph / 2, pw, ph);
    }
    if (cap) return;
    b.strokeStyle = `rgba(${INK.path}, 0.6)`;
    b.lineWidth = 1;
    b.strokeRect(...box(10, 7));
    if (part.type === 'led') {
      b.fillStyle = `rgba(${COLORS[part.hue]}, 0.3)`;
      b.fillRect(...box(6, 4));
    }
    return;
  }
  const x = part.x0 * CELL;
  const y = part.y0 * CELL;
  const w = (part.x1 - part.x0) * CELL;
  const h = (part.y1 - part.y0) * CELL;
  if (part.kind === 'power') {
    drawPower(b, part, [x, y, w, h]);
    return;
  }
  if (part.kind === 'bga') {
    // The processor: its ball grid under the body, fan-out vias where traces leave it.
    b.fillStyle = `rgba(${INK.board}, 0.7)`;
    b.fillRect(x, y, w, h);
    b.strokeStyle = `rgba(${INK.path}, 0.75)`;
    b.lineWidth = 1.4;
    b.strokeRect(x, y, w, h);
    b.fillStyle = `rgba(${INK.path}, 0.4)`;
    for (let bx = x + CELL; bx < x + w - 2; bx += CELL) {
      for (let by = y + CELL; by < y + h - 2; by += CELL) {
        b.beginPath();
        b.arc(bx, by, 1.6, 0, Math.PI * 2);
        b.fill();
      }
    }
    b.fillStyle = `rgba(${INK.board}, 0.95)`;
    b.fillRect(x + w * 0.3, y + h * 0.42, w * 0.4, h * 0.16);
    b.fillStyle = `rgba(${INK.path}, 0.85)`;
    b.fillText(part.label, x + w / 2, y + h / 2);
    b.strokeStyle = `rgba(${INK.path}, 0.75)`;
    b.lineWidth = 1;
    for (const side of part.sides) {
      for (const [px, py] of side.pins) {
        b.beginPath();
        b.arc(px * CELL - side.out[0] * CELL * 0.5, py * CELL - side.out[1] * CELL * 0.5, 1.8, 0, Math.PI * 2);
        b.stroke();
      }
    }
    // Pin one's corner mark.
    b.beginPath();
    b.moveTo(x, y + 12);
    b.lineTo(x, y);
    b.lineTo(x + 12, y);
    b.lineWidth = 2;
    b.stroke();
    return;
  }
  b.fillStyle = `rgba(${INK.board}, 0.55)`;
  b.fillRect(x, y, w, h);
  b.strokeStyle = `rgba(${INK.path}, 0.7)`;
  b.lineWidth = 1.2;
  b.strokeRect(x, y, w, h);
  b.fillStyle = `rgba(${INK.path}, 0.75)`;
  for (const side of part.sides) {
    for (const [px, py] of side.pins) {
      // A pad from the body edge out to the pin point, where its trace starts.
      const cx = px * CELL - side.out[0] * CELL * 0.5;
      const cy = py * CELL - side.out[1] * CELL * 0.5;
      const [pw, ph] = side.out[0] ? [CELL, 4] : [4, CELL];
      b.fillRect(cx - pw / 2, cy - ph / 2, pw, ph);
    }
    // A medium quad package (8 cells or more a side) is fine-pitch, like a real LQFP
    // (owner request, October 17, 2026: more pins to match its size): a shorter pad
    // between each two neighbouring pins, a no-connect pin with no trace, drawn only.
    if (part.kind === 'qfp' && Math.min(part.x1 - part.x0, part.y1 - part.y0) >= 8) {
      const along = side.out[0] ? 1 : 0;
      const pins = [...side.pins].sort((p, q) => p[along] - q[along]);
      for (let i = 1; i < pins.length; i += 1) {
        if (pins[i][along] - pins[i - 1][along] !== 1) continue;
        const mx = ((pins[i][0] + pins[i - 1][0]) / 2) * CELL - side.out[0] * CELL * 0.72;
        const my = ((pins[i][1] + pins[i - 1][1]) / 2) * CELL - side.out[1] * CELL * 0.72;
        const [nw, nh] = side.out[0] ? [CELL * 0.56, 2.4] : [2.4, CELL * 0.56];
        b.fillRect(mx - nw / 2, my - nh / 2, nw, nh);
      }
    }
  }
  if (part.type === 'magnetics') {
    // A transformer: the two bars of its core, between the cable's side and the board's.
    const across = part.sides[0].out[1] !== 0;
    b.fillStyle = `rgba(${INK.path}, 0.45)`;
    for (const k of [-1, 1]) {
      if (across) b.fillRect(x + 6, y + h / 2 + k * 8 - 1, w - 12, 2);
      else b.fillRect(x + w / 2 + k * 8 - 1, y + 6, 2, h - 12);
    }
  }
  b.fillStyle = `rgba(${INK.path}, 0.75)`;
  b.beginPath();
  b.arc(x + 6, y + 6, 1.8, 0, Math.PI * 2);
  if (part.type !== 'magnetics') b.fill();
  if (part.kind === 'qfp') {
    // The exposed thermal pad under a quad package, with its via array.
    const { share, vias } = thermalPad(part);
    const inset = Math.round(w * share);
    b.fillStyle = `rgba(${INK.board}, 0.8)`;
    b.fillRect(x + inset, y + inset, w - inset * 2, h - inset * 2);
    b.fillStyle = `rgba(${INK.path}, 0.55)`;
    for (let i = 1; i <= vias; i += 1) {
      for (let j = 1; j <= vias; j += 1) {
        b.beginPath();
        b.arc(x + inset + ((w - inset * 2) * i) / (vias + 1), y + inset + ((h - inset * 2) * j) / (vias + 1), 1.3, 0, Math.PI * 2);
        b.fill();
      }
    }
  }
  b.fillStyle = `rgba(${INK.path}, 0.75)`;
  // A quad package's name sits above its thermal pad, higher on the smallest ones, where
  // it used to run into the pad's dots.
  b.fillText(part.label, x + w / 2, part.kind === 'qfp' ? y + Math.min(h * 0.14 + 4, h * thermalPad(part).share - 4.5) : y + h / 2);
}

// ---------- Lanes: one way at a time on a wire ----------

// The lane rule (owner request, October 16, 2026: data meeting head-on clipped through
// itself). While any data is on a wire, data may only follow it in the same direction:
// it starts once the one ahead has cleared the start by LANE_GAP, and never goes faster,
// so it can never catch up. Once the wire is empty, data may go either way. Data goes as
// trains of pulses (beats), spaced one tail and a gap apart (burstFor, signalBeats).
const LANE_GAP = 10; // px between a pulse's tail and the next one's head
const tailLength = (pulse) => (pulse.tail || TAIL) * TAIL_GAP;
const trainSpacing = (tail) => tail * TAIL_GAP + LANE_GAP;
const MAX_TRAIN = 5;

// How many beats a transfer sends on each of its lines, the way chips move data (owner
// request, October 16, 2026: bursts as well as single bits, with some logic to them):
// an answer back on the bus the data came by is a single acknowledging beat; a wide
// parallel bus moves data in bursts of two to four beats, as memory does; a narrow
// serial link streams a longer run of bits; anything else sends one to three. Now and
// then any of them sends a single beat (a status word, a poll).
function burstFor(link, ack) {
  if (ack || random() < 0.2) return 1;
  const width = link.lines.length;
  if (width >= 6) return 2 + Math.floor(random() * 3);
  if (width <= 2) return 2 + Math.floor(random() * 4);
  return 1 + Math.floor(random() * 3);
}

// The quiet lines: power and control lines toggle (one beat); a bus escaping to a
// connector sends a short word of one to three; a lone stub one or two.
function signalBeats(bundle) {
  const line = bundle.lines[0];
  // MKb<3, the heart, streams longer trains on its own lines.
  if (bundle.part && bundle.part.hero) return 3 + Math.floor(random() * 3);
  if (line && line.signal !== 'data') return 1;
  if (bundle.lines.length > 1) return 1 + Math.floor(random() * 3);
  return random() < 0.6 ? 1 : 2;
}

function makeWires() {
  const onWire = new Map(); // trace -> its pulses
  return {
    add(pulse) {
      if (!onWire.has(pulse.trace)) onWire.set(pulse.trace, []);
      onWire.get(pulse.trace).push(pulse);
    },
    remove(pulse) {
      const here = onWire.get(pulse.trace);
      if (!here) return;
      const i = here.indexOf(pulse);
      if (i >= 0) here.splice(i, 1);
      if (!here.length) onWire.delete(pulse.trace);
    },
    // Can data go this way (inward or not) on this wire now? { ok, speed } where speed is
    // the most it may go (the slowest same-way pulse already on it, or Infinity).
    lane(trace, inward) {
      const here = onWire.get(trace);
      if (!here) return { ok: true, speed: Infinity };
      let speed = Infinity;
      for (const pulse of here) {
        if (pulse.inward !== inward) return { ok: false, speed: 0 };
        if (pulse.d - tailLength(pulse) < LANE_GAP) return { ok: false, speed: 0 };
        speed = Math.min(speed, pulse.speed);
      }
      return { ok: true, speed };
    },
    // Is there anything on this wire going the other way?
    against(trace, inward) {
      const here = onWire.get(trace);
      return Boolean(here && here.some((pulse) => pulse.inward !== inward));
    },
  };
}

// ---------- Traffic ----------

// Data moving between parts over the nets they share (owner request, October 14, 2026:
// a busier board whose flow follows realistic logic). A link is one bundle of traces
// between two parts. The rules, which tests/bg-circuit.test.mjs holds us to:
//   - Data only travels along a net, from one part to the part at its other end.
//   - A transfer is a word on the bus: some of the bundle's lines at once, at one speed.
//     It has arrived when its last line lands (longer lines arrive later, as skew does).
//   - The part it reaches lights up, and a moment later usually acts on it: it answers
//     back on the same bus now and then, otherwise passes data on over one of its other
//     nets. So activity spreads as chains of cause and effect, never jumping between
//     parts that are not wired together. A chain ends at random or after MAX_HOPS.
//   - New chains start on links in view, enough to keep `target` chains going.
//   - Every bus gets its turn (owner request, October 14, 2026: some wires hardly ever
//     lit): a new chain starts on the link in view that has gone longest without data,
//     and a part passing data on picks the bus it has used least lately, the way a
//     controller round-robins its ports. A little jitter keeps it from looking like a
//     sweep.
//   - kick(part) starts a chain at a part, for input arriving on one of its other lines
//     (makeAmbient). It only stands in for a new chain, so the board gets no busier.
//   - The lane rule (makeWires): a bus carrying data one way takes none the other way
//     until it is clear; a part whose bus is busy against it picks another or waits.
//   - What stands behind a port on the edge (portRow, `through`) neither starts data nor
//     answers it: whatever comes in one side goes straight out the other, on the same
//     lines, from the port to its chip or back. A picture only goes out to its port
//     (`toward`).
//     A transfer is a train of beats on each of its lines, as many as the bus would
//     send (burstFor).
// Exported for tests; it uses no DOM.
export function makeTraffic(links, { target = 8, visible = () => true, maxPulses = MAX_PULSES } = {}) {
  const byPart = new Map();
  for (const link of links) {
    for (const [part, forward] of [[link.a, true], [link.b, false]]) {
      if (!byPart.has(part)) byPart.set(part, []);
      byPart.get(part).push({ link, forward });
    }
  }
  const pulses = [];
  const queue = [];
  const log = [];
  const wires = makeWires();
  const heartLinks = links.filter((link) => (link.a && link.a.hero) || (link.b && link.b.hero));
  // MKb<3's inputs (heroFlow): feeds stream in, the stalest first, every FEED_GAP; rails
  // take turns in a fixed order, one every RAIL_GAP. `toHero` is the direction that
  // reaches it (send's `forward`).
  const flowOf = (link) => heroFlow(link.lines[0]);
  const toHero = (link) => !(link.a && link.a.hero);
  const feeds = heartLinks.filter((link) => flowOf(link) === 'feed');
  const rails = heartLinks.filter((link) => flowOf(link) === 'rail');
  let feedAt = 0;
  let railAt = 0;
  let railNext = 0;
  // Data fed in on those is used up by MKb<3: it does not count toward `target` or carry
  // on, so the inputs never crowd out the chains of data on the rest of the board.
  const counts = (link) => !flowOf(link);
  let clock = 0;
  let active = 0; // transfers on the wire, plus parts about to act
  // When each link last carried data; never-used links start slightly apart, at random.
  const lastSent = new Map(links.map((link) => [link, -1 - random()]));
  const staleness = (link) => (lastSent.get(link) ?? 0) + random() * 0.6;
  // The longest-unused of these links (in view, if any are); null for none.
  function stalest(list) {
    let best = null;
    let bestSeen = false;
    let bestAge = Infinity;
    for (const link of list) {
      const seen = visible(link);
      if (bestSeen && !seen) continue;
      const age = staleness(link);
      if ((seen && !bestSeen) || age < bestAge) {
        best = link;
        bestSeen = seen;
        bestAge = age;
      }
    }
    return best;
  }

  // May data go this way on this link at all? MKb<3's feeds and rails only ever carry it
  // in, and a picture only goes out to its port.
  const allowed = (link, forward) => {
    if (flowOf(link)) return forward === toHero(link);
    const { toward } = link.lines[0] || {};
    return !toward || toward === (forward ? link.b : link.a);
  };

  // Starts a chain on this link. What stands behind a port has nothing to say of its own,
  // so there it starts a step further back, at the port or the chip, and comes through.
  function begin(link, forward) {
    if (!allowed(link, forward)) return false;
    const from = forward ? link.a : link.b;
    const before = from && from.through ? byPart.get(from).find((o) => o.link !== link) : null;
    if (from && from.through && !before) return false;
    const [first, way] = before ? [before.link, !before.forward] : [link, forward];
    return send(first, way, 0, toneColour(first.lines[0]), null);
  }

  // Sends a transfer if the lanes allow it; false when the bus is busy against it or
  // none of the chosen lines is clear yet. `through`: a transfer coming straight
  // through a part, to go on over the same lines in as many beats.
  function send(link, forward, hops, color, cause, ack = false, through = null) {
    const inward = !forward;
    const flow = flowOf(link);
    if (!allowed(link, forward)) return false;
    if (link.lines.some((trace) => wires.against(trace, inward))) return false;
    // Data takes the colour of the bus it rides: cyan on teal, lavender on violet.
    if (link.lines[0] && link.lines[0].tone) color = toneColour(link.lines[0]);
    // A rail drives all its lines at one speed; anything else a share of them.
    let lines = flow === 'rail' ? [...link.lines]
      : through ? link.lines.filter((trace) => through.lanes.includes(trace.lane))
        : link.lines.filter(() => random() < 0.7);
    if (!lines.length) lines = [link.lines[Math.floor(random() * link.lines.length)]];
    let speed = flow === 'rail' ? 200 : rand(170, 250);
    lines = lines.filter((trace) => {
      const lane = wires.lane(trace, inward);
      if (lane.ok) speed = Math.min(speed, lane.speed);
      return lane.ok;
    });
    if (!lines.length || (flow === 'rail' && lines.length < link.lines.length)) return false;
    const packets = flow === 'rail' ? RAIL_BEATS : flow === 'feed' ? MAX_TRAIN : through ? through.packets : burstFor(link, ack);
    const transfer = { from: forward ? link.a : link.b, to: forward ? link.b : link.a, link, hops, color, cause, left: lines.length * packets, packets, lanes: lines.map((trace) => trace.lane) };
    for (const trace of lines) {
      for (let k = 0; k < packets; k += 1) {
        const pulse = { trace, d: -k * trainSpacing(TAIL), speed, color, inward, transfer };
        pulses.push(pulse);
        wires.add(pulse);
      }
    }
    log.push(transfer);
    if (log.length > 400) log.shift();
    lastSent.set(link, clock);
    if (counts(link)) active += 1;
    return true;
  }

  // A part acts on data it received; true once something was sent. Its first choice
  // busy against it, it tries its other buses, least used first.
  function act({ part, came, hops, color, cause }) {
    const options = (byPart.get(part) || []).filter((o) => allowed(o.link, o.forward));
    if (!options.length) return true;
    if (part.through) {
      const on = options.find((o) => o.link !== came);
      return !on || send(on.link, on.forward, hops, color, cause, false, cause && cause.lanes ? cause : null);
    }
    const others = options.filter((o) => o.link !== came);
    const back = options.find((o) => o.link === came);
    const onward = stalest(others.map((o) => o.link));
    const pick = !others.length || (back && random() < REPLY_CHANCE)
      ? back
      : others.find((o) => o.link === onward);
    if (pick && send(pick.link, pick.forward, hops, color, cause, pick === back)) return true;
    const rest = [...others].sort((x, y) => staleness(x.link) - staleness(y.link));
    if (back) rest.push(back);
    return rest.some((o) => o !== pick && send(o.link, o.forward, hops, color, cause, o === back));
  }

  return {
    pulses,
    log,
    // Moves everything on by dt seconds; returns the parts data reached, with its colour.
    tick(dt) {
      clock += dt;
      const reached = [];
      for (const pulse of pulses) pulse.d += pulse.speed * dt;
      for (let i = pulses.length - 1; i >= 0; i -= 1) {
        const pulse = pulses[i];
        if (pulse.d < pulse.trace.length + TAIL * TAIL_GAP) continue;
        pulses.splice(i, 1);
        wires.remove(pulse);
        const { transfer } = pulse;
        transfer.left -= 1;
        if (transfer.left) continue;
        reached.push({ part: transfer.to, color: transfer.color });
        if (!counts(transfer.link)) continue;
        active -= 1;
        if (transfer.to.through) {
          queue.push({ at: clock + 0.02, part: transfer.to, came: transfer.link, hops: transfer.hops, color: transfer.color, cause: transfer });
          active += 1;
        } else if (transfer.hops < MAX_HOPS && random() < CARRY_ON) {
          queue.push({ at: clock + rand(0.06, 0.3), part: transfer.to, came: transfer.link, hops: transfer.hops + 1, color: transfer.color, cause: transfer });
          active += 1;
        }
      }
      for (let i = queue.length - 1; i >= 0; i -= 1) {
        if (queue[i].at > clock) continue;
        const [due] = queue.splice(i, 1);
        active -= 1;
        // Every bus busy against it: the part holds the data a moment and tries again,
        // a few times at most.
        if (pulses.length < maxPulses && !act(due) && (due.tries || 0) < 8) {
          queue.push({ ...due, at: clock + rand(0.12, 0.3), tries: (due.tries || 0) + 1 });
          active += 1;
        }
      }
      // MKb<3's inputs, on their own clocks (heroFlow), over and above the chains below.
      // A rail that cannot go yet (data still clearing its lane) keeps its turn, so the
      // beat comes a frame late at most instead of skipping.
      if (feeds.length && clock >= feedAt && pulses.length < maxPulses) {
        const feed = stalest(feeds);
        feedAt = feed && visible(feed) && send(feed, toHero(feed), 0, COLORS[0], null) ? clock + FEED_GAP : clock + 0.05;
      }
      if (rails.length && clock >= railAt && pulses.length < maxPulses) {
        const rail = rails[railNext % rails.length];
        if (!visible(rail) || send(rail, toHero(rail), 0, COLORS[2], null)) {
          railNext += 1;
          railAt = Math.max(railAt, clock - RAIL_GAP) + RAIL_GAP / rails.length;
        }
      }
      // No wire is left dark for long: a link in view that has carried nothing for
      // NEGLECT seconds starts a chain of its own now, busy board or not (a big board's
      // quietest link could otherwise wait its turn for most of a minute).
      if (links.length && pulses.length < maxPulses) {
        const idle = stalest(links);
        if (idle && visible(idle) && clock - (lastSent.get(idle) ?? 0) > NEGLECT) {
          if (!begin(idle, true)) begin(idle, false);
        }
      }
      // The heart of the board: a good share of new chains start on MKb<3's own buses,
      // so its wires are the busiest (owner request, October 16, 2026).
      if (active < target && pulses.length < maxPulses && heartLinks.length && random() < HEART_SHARE) {
        const beat = stalest(heartLinks);
        if (beat && visible(beat)) send(beat, random() < 0.5, 0, toneColour(beat.lines[0]), null);
      }
      if (active < target && pulses.length < maxPulses && links.length) {
        const fresh = stalest(links);
        // The stalest link busy against a new chain: a few others in view instead.
        if (!begin(fresh, random() < 0.5)) {
          for (let k = 0; k < 4; k += 1) {
            const other = links[Math.floor(random() * links.length)];
            if (visible(other) && begin(other, random() < 0.5)) break;
          }
        }
      }
      return reached;
    },
    kick(part) {
      if (active < target && pulses.length < maxPulses) act({ part, came: null, hops: 0, color: COLORS[0], cause: null });
    },
    // What is on the wire, as plain numbers (owner request, October 14, 2026: the pulses
    // keep their places from page to page). Links are named by index, so this only makes
    // sense on the same board (the session seed and size; startCircuit checks).
    //   t: [link, forward 0/1, hops, colour, speed, [[line, distance], ...]] per transfer
    //   q: [link it came by, at that link's b end 0/1, due in ms, hops, colour] per part
    //      about to act
    snapshot() {
      const index = new Map(links.map((link, i) => [link, i]));
      const groups = new Map();
      for (const pulse of pulses) {
        if (!groups.has(pulse.transfer)) groups.set(pulse.transfer, { speed: pulse.speed, lines: [] });
        groups.get(pulse.transfer).lines.push([pulse.transfer.link.lines.indexOf(pulse.trace), Math.round(pulse.d)]);
      }
      return {
        t: [...groups].map(([transfer, group]) => [index.get(transfer.link), transfer.from === transfer.link.a ? 1 : 0,
          transfer.hops, COLORS.indexOf(transfer.color), Math.round(group.speed), group.lines]),
        q: queue.map((due) => [index.get(due.came), due.part === due.came.b ? 1 : 0,
          Math.max(0, Math.round((due.at - clock) * 1000)), due.hops, COLORS.indexOf(due.color)]),
      };
    },
    // Puts a snapshot back, checking every value first (it comes back from storage as
    // untrusted): anything out of range is skipped. The chains carry on from where they
    // were; what caused them is not kept.
    restore(data) {
      const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
      if (!data || !Array.isArray(data.t) || !Array.isArray(data.q)) return;
      for (const entry of data.t.slice(0, maxPulses)) {
        if (!Array.isArray(entry) || entry.length !== 6) continue;
        const [li, forward, hops, colour, speed, lines] = entry;
        if (!int(li, 0, links.length - 1) || !int(forward, 0, 1) || !int(hops, 0, MAX_HOPS) || !int(colour, 0, COLORS.length - 1)
          || !int(speed, 100, 300) || !Array.isArray(lines) || !lines.length) continue;
        const link = links[li];
        const placed = lines.filter((line) => Array.isArray(line) && line.length === 2 && int(line[0], 0, link.lines.length - 1)
          && int(line[1], -MAX_TRAIN * trainSpacing(TAIL), Math.ceil(link.lines[line[0]].length) + TAIL * TAIL_GAP));
        if (!placed.length || pulses.length + placed.length > maxPulses) continue;
        // Kept only if it does not meet data already put back going the other way.
        if (placed.some(([line]) => wires.against(link.lines[line], !forward))) continue;
        if (!allowed(link, forward === 1)) continue;
        const transfer = { from: forward ? link.a : link.b, to: forward ? link.b : link.a, link, hops, color: COLORS[colour], cause: null, left: placed.length };
        for (const [line, d] of placed) {
          const pulse = { trace: link.lines[line], d, speed, color: transfer.color, inward: !forward, transfer };
          pulses.push(pulse);
          wires.add(pulse);
        }
        if (counts(link)) active += 1;
      }
      for (const entry of data.q.slice(0, 200)) {
        if (!Array.isArray(entry) || entry.length !== 5) continue;
        const [li, atB, ms, hops, colour] = entry;
        if (!int(li, 0, links.length - 1) || !int(atB, 0, 1) || !int(ms, 0, 1000) || !int(hops, 0, MAX_HOPS) || !int(colour, 0, COLORS.length - 1)) continue;
        const came = links[li];
        queue.push({ at: clock + ms / 1000, part: atB ? came.b : came.a, came, hops, color: COLORS[colour], cause: null });
        active += 1;
      }
    },
  };
}

// The other lines: stubs down to vias, resistor lines and buses escaping to the board's
// edge, which are most of the wires on the board (owner request, October 14, 2026: every
// wire should light up now and then, with some logic to it, without crowding the board).
// The rules, which tests/bg-circuit.test.mjs holds us to:
//   - Each part works through its own such lines in a fixed order on a slow cycle of its
//     own (AMBIENT_CYCLE seconds), the way a chip polls its I/O. So every line lights
//     once a cycle, and the parts stay out of step with each other.
//   - A bundle goes as one word, all its lines together.
//   - Lines out of view are passed over at once, so a part's cycle covers only what is
//     in view, and a smaller window sees each line more often.
//   - The pulses are quick, short blips, so lighting every line often stays calm.
//   - Most signals go out from the part; some come in, and the part lights up as they
//     land. Data reaching a part over a net (poke) makes it drive its next line soon, so
//     the quiet lines answer the traffic.
//   - At most `cap` pulses at once. A line whose turn comes with no room waits for room
//     instead of being skipped, so none is left dark.
//   - The lane rule (makeWires): data already on a line sets its direction until the line
//     is clear; a bundle that cannot go either way waits a moment. A signal is one to
//     three beats, by what the line carries (signalBeats).
// Exported for tests; it uses no DOM. `visible` takes one trace.
export function makeAmbient(quiet, { visible = () => true, cap = MAX_AMBIENT } = {}) {
  const pulses = [];
  const wires = makeWires();
  const index = new Map(quiet.map((trace, i) => [trace, i]));
  // Bundles: a trace's bus, keeping only its quiet lines, named by the first of them.
  const bundles = new Map();
  const phases = []; // the power corner's: the lines that start each phase's turn
  for (const trace of quiet) {
    // MKb<3's rails (its bottom power lines, often one wide bus) beat one line at a time,
    // in a random order, and its feeds (right side) light line by line, a
    // random two thirds or so of them at once (feed() below).
    // The power corner's lines go one at a time too, in the order the phases switch.
    if (lineFlow(trace) === 'power') {
      if (!phases[trace.phase]) phases[trace.phase] = { flow: 'power', way: 'out', part: trace.chip, lines: [], row: [] };
      phases[trace.phase].row.push(trace);
      if (isLogic(trace.chip) || trace.chip.type === 'plug') phases[trace.phase].lines.push(trace);
      continue;
    }
    const own = heroFlow(trace) ? [trace] : trace.bus && trace.bus.length ? trace.bus : [trace];
    const lines = own.filter((t) => index.has(t));
    const key = lines[0] || trace;
    // drive and press are a direction only: those lines take turns with the rest.
    const flow = lineFlow(key);
    const turns = flow === 'drive' || flow === 'press';
    if (!bundles.has(key)) bundles.set(key, { part: trace.chip, end: trace.end, lines: lines.length ? lines : [trace], flow: turns ? null : flow, way: wayOf(flow) });
  }
  // Each part's round: its bundles in a fixed, shuffled order, one every `step` seconds.
  // MKb<3 has three rounds (heroFlow): its right-side feeds, its bottom rails, and the
  // rest of its lines. Each crystal has one of its own (lineFlow).
  const rounds = new Map();
  const feeds = []; // MKb<3's right-side bundles: no round, see feed() below
  for (const bundle of bundles.values()) {
    if (bundle.flow === 'feed') {
      feeds.push(bundle);
      continue;
    }
    // Named apart from the crystal itself, whose ground pads take ordinary turns.
    const key = bundle.flow === 'clock' ? `clock ${bundle.end.label}` : bundle.flow || bundle.part;
    if (!rounds.has(key)) rounds.set(key, []);
    rounds.get(key).push(bundle);
  }
  if (phases.some((phase) => phase && phase.lines.length)) rounds.set('power', phases.filter((phase) => phase && phase.lines.length));
  let clock = 0;
  const parts = [...rounds.values()].map((list) => {
    const { part, flow } = list[0];
    // The controller switches its phases one after the other, evenly spaced, as a real one
    // does to share the load; what each sets going runs on down its row (tick, below).
    if (flow === 'power') return { part, flow, list, next: 0, step: rand(PHASE_STEP[0], PHASE_STEP[1]), at: 0, last: -Infinity };
    // The rails beat one every RAIL_STEP, never varied in time, each line once a round
    // but in a fresh random order every round (owner request, October 16, 2026: not a
    // uniform sweep).
    if (flow === 'rail') return { part, flow, list: shuffle(list), next: 0, step: RAIL_STEP, at: 0, last: -Infinity };
    // A crystal ticks at one fixed rate of its own.
    if (flow === 'clock') return { part, flow, list, next: 0, step: rand(CLOCK_TICK[0], CLOCK_TICK[1]), at: random(), last: -Infinity };
    // MKb<3, the heart of the board (owner request, October 16, 2026), beats faster.
    const pace = part && part.hero ? HEART_PACE : 1;
    const cycle = part && part.kind === 'passive' ? FOLLOW_CYCLE : AMBIENT_CYCLE;
    const step = rand(cycle[0], cycle[1]) / list.length / pace;
    return { part, flow, list: shuffle(list), next: Math.floor(random() * list.length), step, at: random() * step, last: -Infinity };
  });
  // Data reaching a part hurries its ordinary round (not MKb<3's feeds or rails).
  const byPart = new Map(parts.filter((p) => !p.flow).map((p) => [p.part, p]));
  let holding = null; // the part waiting for room, if any
  // The rails keep their clock: RAIL_RESERVE of the cap is theirs alone, and the other
  // lines share the rest, so the board filling up never holds a beat back.
  const reserve = parts.some((p) => p.flow === 'rail') ? Math.min(RAIL_RESERVE, Math.floor(cap / 4)) : 0;
  // The feeds and the power corner sit outside the cap altogether: they are bounded by
  // their own lines.
  const onRails = () => pulses.reduce((n, pulse) => n + (pulse.rail ? 1 : 0), 0);
  const others = () => pulses.reduce((n, pulse) => n + (pulse.rail || pulse.feed || pulse.power ? 0 : 1), 0);
  const roomFor = (bundle) => (bundle.flow === 'feed' || bundle.flow === 'power'
    ? MAX_TRAIN * bundle.lines.length
    : bundle.flow === 'rail' ? reserve - onRails() : cap - reserve - others());
  let feedShare = rand(FEED_SHARE[0], FEED_SHARE[1]);
  let feedDrift = 0;

  // MKb<3's right side: keeps about feedShare of its lines in view carrying data in,
  // topping up with idle bundles picked at random, so which lines light changes all the
  // time. The share itself wanders every second or two.
  function feed() {
    if (clock >= feedDrift) {
      feedShare = rand(FEED_SHARE[0], FEED_SHARE[1]);
      feedDrift = clock + rand(1, 2);
    }
    const shown = feeds.filter((bundle) => bundle.lines.some(visible));
    if (!shown.length) return;
    const busy = new Set();
    for (const pulse of pulses) if (pulse.feed) busy.add(pulse.trace);
    const total = shown.reduce((n, bundle) => n + bundle.lines.length, 0);
    let lit = shown.reduce((n, bundle) => n + bundle.lines.filter((trace) => busy.has(trace)).length, 0);
    for (const bundle of shuffle(shown.filter((b) => !b.lines.some((trace) => busy.has(trace))))) {
      if (lit >= feedShare * total) break;
      if (fire(bundle)) lit += bundle.lines.length;
    }
  }

  // Is any of it in the window? A phase of the power corner counts as one, all its row.
  const inSight = (bundle) => (bundle.row || bundle.lines).some(visible);

  // One turn of a part's round; false when it has to wait.
  function turn(p) {
    // Its next line in view, passing over the rest; none in view: look again shortly.
    let bundle = null;
    for (let k = 0; k < p.list.length && !bundle; k += 1) {
      if (inSight(p.list[p.next])) bundle = p.list[p.next];
      else p.next = (p.next + 1) % p.list.length;
    }
    if (!bundle) {
      p.at = clock + 1;
      return false;
    }
    // Wait for room (a bundle bigger than the cap still goes once the board is clear).
    // The first part kept waiting goes before any other, so a wide bus is never starved
    // by a stream of single lines slipping into the gaps.
    if (p.flow === 'rail') {
      // A rail beat that cannot go this frame (its share full, its lane not clear yet)
      // goes the next one instead.
      // A line whose last beat is still leaving swaps places with a later one in the
      // round that is clear, so the clock never waits on it.
      let fired = roomFor(bundle) >= bundle.lines.length * RAIL_BEATS && fire(bundle);
      for (let k = p.next + 1; !fired && k < p.list.length && roomFor(bundle) >= RAIL_BEATS; k += 1) {
        if (!p.list[k].lines.some(visible) || !fire(p.list[k])) continue;
        [p.list[p.next], p.list[k]] = [p.list[k], p.list[p.next]];
        fired = true;
      }
      if (!fired) {
        p.at = clock + 0.01;
        return false;
      }
    } else if (p.flow === 'clock' || p.flow === 'power') {
      if (roomFor(bundle) < bundle.lines.length || !fire(bundle)) {
        p.at = clock + 0.01;
        return false;
      }
    } else {
      if (holding && holding !== p) return false;
      if (pulses.length && roomFor(bundle) < bundle.lines.length) {
        holding = p;
        return false;
      }
      holding = null;
      // Its lines busy against it both ways, or not clear yet: try again shortly.
      if (!fire(bundle)) {
        p.at = clock + rand(0.1, 0.25);
        return false;
      }
    }
    p.last = clock;
    p.next = (p.next + 1) % p.list.length;
    if (p.flow === 'rail' && p.next === 0) p.list = shuffle(p.list);
    // A part that fell behind (a hidden tab, a long wait for room) catches up by one turn
    // at most, so it never bursts. The rails and the crystals keep exact time.
    p.at = Math.max(p.at, clock - p.step) + p.step * (p.flow ? 1 : rand(0.8, 1.2));
    return true;
  }

  function fire(bundle) {
    // Some lines only run one way (lineFlow). MKb<3 mostly takes data in (owner request):
    // its lines run toward it, and its feeds and rails only ever do.
    let inward = bundle.way ? bundle.way === 'in' : random() < (bundle.part && bundle.part.hero ? 0.75 : 0.3);
    // Data already on the bundle sets its direction.
    if (bundle.lines.some((trace) => wires.against(trace, inward))) {
      if (bundle.way) return false;
      inward = !inward;
    }
    let speed = bundle.flow === 'rail' || bundle.flow === 'clock' || bundle.flow === 'power' ? 200 : rand(160, 240);
    for (const trace of bundle.lines) {
      const lane = wires.lane(trace, inward);
      if (!lane.ok) return false;
      speed = Math.min(speed, lane.speed);
    }
    // As many beats as fit under the cap (at least one: the turn already waited for room).
    const room = Math.floor(roomFor(bundle) / bundle.lines.length);
    const beats = bundle.flow === 'rail' ? RAIL_BEATS : bundle.flow === 'feed' ? MAX_TRAIN : bundle.flow === 'power' ? 1 : signalBeats(bundle);
    const packets = Math.max(1, Math.min(beats, room));
    for (const trace of bundle.lines) {
      const color = toneColour(trace);
      for (let k = 0; k < packets; k += 1) {
        const pulse = { trace, d: -k * trainSpacing(AMBIENT_TAIL), speed, color, inward, tail: AMBIENT_TAIL, rail: bundle.flow === 'rail', feed: bundle.flow === 'feed', clock: bundle.flow === 'clock', power: bundle.flow === 'power' };
        pulses.push(pulse);
        wires.add(pulse);
      }
    }
    return true;
  }

  return {
    pulses,
    // Moves everything on by dt seconds; returns where signals landed: { part, color,
    // inward } for a part, { x, y, color } for a via, or { clock, color } for a tick from
    // that crystal (kept apart: it is no news to the chip, which gets one every beat).
    tick(dt) {
      clock += dt;
      const landed = [];
      for (let i = pulses.length - 1; i >= 0; i -= 1) {
        const pulse = pulses[i];
        pulse.d += pulse.speed * dt;
        if (pulse.d < pulse.trace.length + AMBIENT_TAIL * TAIL_GAP) continue;
        pulses.splice(i, 1);
        wires.remove(pulse);
        const { trace, color } = pulse;
        // Down the row: transistor to coil to capacitor to the power plane.
        if (trace.next && index.has(trace.next)) fire({ flow: 'power', way: 'out', lines: [trace.next] });
        if (pulse.clock) landed.push({ clock: trace.end, color });
        else if (pulse.inward) landed.push({ part: trace.chip, color, inward: true });
        else if (trace.end) landed.push({ part: trace.end, color, inward: false });
        else if (trace.via) {
          const [x, y] = trace.points[trace.points.length - 1];
          landed.push({ x, y, color });
        }
      }
      // A part with many lines (the processor's fan-out) can be due more than once in a
      // frame; it takes up to TURNS_PER_TICK turns, so its cycle keeps time.
      for (const p of parts) {
        for (let turns = 0; turns < TURNS_PER_TICK && p.at <= clock; turns += 1) {
          if (!turn(p)) break;
        }
      }
      if (feeds.length) feed();
      return landed;
    },
    // Data reached this part: it drives its next line shortly, unless it just did.
    poke(part) {
      const p = byPart.get(part);
      if (p && clock - p.last > 1) p.at = Math.min(p.at, clock + rand(0.05, 0.25));
    },
    // As in makeTraffic, plain numbers: [line, distance, speed, colour, inward 0/1] per
    // pulse, lines named by their index in `quiet`.
    snapshot() {
      return pulses.map((p) => [index.get(p.trace), Math.round(p.d), Math.round(p.speed), COLORS.indexOf(p.color), p.inward ? 1 : 0]);
    },
    // Checks every value first (it comes back from storage as untrusted).
    restore(data) {
      const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
      if (!Array.isArray(data)) return;
      // The cap, plus MKb<3's feeds, which sit outside it (at most a full train per line).
      const feedRoom = feeds.reduce((n, bundle) => n + bundle.lines.length, 0) * MAX_TRAIN;
      const powerRoom = quiet.filter((trace) => lineFlow(trace) === 'power').length * MAX_TRAIN;
      let fed = 0;
      let powered = 0;
      for (const entry of data.slice(0, cap + feedRoom + powerRoom)) {
        if (!Array.isArray(entry) || entry.length !== 5) continue;
        const [ti, d, speed, colour, inward] = entry;
        if (!int(ti, 0, quiet.length - 1) || !int(speed, 100, 300) || !int(colour, 0, COLORS.length - 1) || !int(inward, 0, 1)) continue;
        if (!int(d, -MAX_TRAIN * trainSpacing(AMBIENT_TAIL), Math.ceil(quiet[ti].length) + AMBIENT_TAIL * TAIL_GAP)) continue;
        if (wires.against(quiet[ti], inward === 1)) continue;
        const flow = lineFlow(quiet[ti]);
        if (flow && (wayOf(flow) === 'in') !== (inward === 1)) continue; // one way only (lineFlow)
        if (flow === 'feed' ? fed >= feedRoom : flow === 'power' ? powered >= powerRoom : pulses.length - fed - powered >= cap) continue;
        if (flow === 'feed') fed += 1;
        if (flow === 'power') powered += 1;
        const pulse = { trace: quiet[ti], d, speed, color: COLORS[colour], inward: inward === 1, tail: AMBIENT_TAIL, rail: flow === 'rail', feed: flow === 'feed', clock: flow === 'clock', power: flow === 'power' };
        pulses.push(pulse);
        wires.add(pulse);
      }
    },
  };
}

export function startCircuit({ still = false, resume = false } = {}) {
  return startCanvas({
    className: 'bg-circuit',
    still,
    resume,
    scene: (context) => {
      const board = el('canvas');
      const boardContext = board.getContext('2d');
      let width = 0;
      let height = 0;
      let chips = [];
      let traces = [];
      let pours = [];
      let stitches = [];
      let chamfers = [];
      let holes = [];
      let edgeVias = [];
      let fiducials = [];
      let print = null; // the lettering (printBoard)
      let flashes = [];
      let lights = makeLights([]); // the chips' processing dots
      let leds = makeLeds([]); // the status lights
      let traffic = makeTraffic([]);
      let ambient = makeAmbient([]); // stubs, resistors and escaping buses
      let quiet = []; // traces that are not part-to-part nets
      // The board is planned for the whole screen, not just the window (owner report,
      // October 14, 2026: resizing redrew a new random board on every resize event, so it
      // flickered). Resizing within it only shows more or less of the same board; a window
      // bigger than the board, or a new zoom level, re-plans it once resizing settles.
      let boardW = 0;
      let boardH = 0;
      let boardRatio = 0;
      let rebuild = 0;
      let redraw = () => {};
      let seed = 0;
      let firstPending = false;

      function drawBoard() {
        const ratio = boardRatio;
        board.width = Math.floor(boardW * ratio);
        board.height = Math.floor(boardH * ratio);
        const b = boardContext;
        b.setTransform(ratio, 0, 0, ratio, 0, 0);
        b.lineJoin = 'round';
        b.lineCap = 'round';
        // The page colour under everything, so the canvas is opaque: during a page slide
        // the new page's live board sits over the old page's picture of it and covers it
        // the moment it is drawn, with nothing to blend (layer1.css, "Desktop transitions").
        const page = getComputedStyle(document.body).backgroundColor;
        const backdrop = page && !/rgba\(.*,\s*0\)$/.test(page) && page !== 'transparent' ? page : '#0a0c0e';
        b.fillStyle = backdrop;
        b.fillRect(0, 0, boardW, boardH);
        // Copper pour: one faint sheet (each pour point fills its cell, so neighbours join
        // up), filled once so overlaps never double up, with its stitching vias.
        b.beginPath();
        for (const [x, y] of pours) b.rect(x * CELL - CELL / 2, y * CELL - CELL / 2, CELL, CELL);
        for (const tri of chamfers) {
          tri.forEach(([x, y], i) => (i ? b.lineTo(x * CELL, y * CELL) : b.moveTo(x * CELL, y * CELL)));
          b.closePath();
        }
        b.fillStyle = `rgba(${INK.pour}, 0.32)`;
        b.fill();
        b.strokeStyle = `rgba(${INK.gold}, 0.42)`;
        b.lineWidth = 1;
        for (const [x, y] of [...stitches, ...edgeVias]) {
          b.beginPath();
          b.arc(x * CELL, y * CELL, 1.7, 0, Math.PI * 2);
          b.stroke();
        }
        // Fiducials: a bare dot of the same gold copper in a ring of bare board.
        for (const [x, y] of fiducials) {
          b.fillStyle = backdrop;
          b.beginPath();
          b.arc(x * CELL, y * CELL, 7, 0, Math.PI * 2);
          b.fill();
          b.fillStyle = `rgba(${INK.gold}, 0.7)`;
          b.beginPath();
          b.arc(x * CELL, y * CELL, 3, 0, Math.PI * 2);
          b.fill();
        }
        // Mounting holes: plated gold copper rings and their via ring.
        for (const [hx, hy] of holes) {
          b.strokeStyle = `rgba(${INK.gold}, 0.55)`;
          b.lineWidth = 1.2;
          b.beginPath();
          b.arc(hx * CELL, hy * CELL, CELL * 1.9, 0, Math.PI * 2);
          b.stroke();
          b.beginPath();
          b.arc(hx * CELL, hy * CELL, CELL * 1.1, 0, Math.PI * 2);
          b.stroke();
          b.fillStyle = `rgba(${INK.gold}, 0.6)`;
          for (let k = 0; k < 8; k += 1) {
            const a = (k / 8) * Math.PI * 2;
            b.beginPath();
            b.arc(hx * CELL + Math.cos(a) * CELL * 1.5, hy * CELL + Math.sin(a) * CELL * 1.5, 1.1, 0, Math.PI * 2);
            b.fill();
          }
        }
        // Traces, teal then violet, and the vias where they end (purple rings on violet).
        // Gold copper on the power and control lines, where gold data runs. Power runs wide
        // (widthOf), and fainter the wider it is, so its pulses still stand out on it.
        const inks = [
          ['teal', SIGNAL, `rgba(${INK.path}, 0.55)`],
          ['violet', SIGNAL, `rgba(${INK.violet}, 0.95)`],
          ['gold', SIGNAL, `rgba(${INK.gold}, 0.42)`],
          ...Object.values(COPPER).map((wide) => ['gold', wide, `rgba(${INK.gold}, ${wide > 3 ? 0.26 : 0.36})`]),
        ];
        for (const [tone, wide, ink] of inks) {
          b.strokeStyle = ink;
          b.lineWidth = wide;
          b.beginPath();
          for (const trace of traces) {
            if (trace.tone !== tone || trace.width !== wide) continue;
            trace.points.forEach(([x, y], i) => (i ? b.lineTo(x, y) : b.moveTo(x, y)));
          }
          b.stroke();
        }
        b.lineWidth = 1.1;
        for (const trace of traces) {
          if (!trace.via) continue;
          const [x, y] = trace.points[trace.points.length - 1];
          b.strokeStyle = trace.tone === 'violet' ? `rgba(${INK.ring}, 0.7)` : trace.tone === 'gold' ? `rgba(${INK.gold}, 0.65)` : `rgba(${INK.path}, 0.8)`;
          b.beginPath();
          b.arc(x, y, trace.test ? 4 : Math.max(2.4, trace.width * 0.62), 0, Math.PI * 2);
          b.stroke();
          if (!trace.test) continue;
          // A test point: a round pad filled with bare metal, bigger than a via.
          b.fillStyle = b.strokeStyle;
          b.beginPath();
          b.arc(x, y, 2.6, 0, Math.PI * 2);
          b.fill();
        }
        // Parts.
        b.font = '9px ui-monospace, Consolas, monospace';
        b.textAlign = 'center';
        b.textBaseline = 'middle';
        drawPrint(b, print);
        for (const part of chips) drawPart(b, part);
      }


      function build() {
        rebuild = 0;
        const screen = window.screen || {};
        boardW = Math.max(width, screen.width || 0);
        boardH = Math.max(height, screen.height || 0);
        boardRatio = Math.min(window.devicePixelRatio || 1, 2);
        const count = Math.max(MIN_PARTS, Math.min(MAX_PARTS, Math.round((boardW * boardH) / AREA_PER_PART)));
        seed = sessionSeed();
        const plan = planBoard(Math.ceil(boardW / CELL), Math.ceil(boardH / CELL), count, seed, { cols: Math.ceil(width / CELL), rows: Math.ceil(height / CELL) });
        chips = plan.chips;
        pours = plan.pours;
        stitches = plan.stitches;
        chamfers = plan.chamfers;
        holes = plan.holes;
        edgeVias = plan.edgeVias;
        fiducials = plan.fiducials;
        print = plan.print;
        traces = plan.traces.map(toPixels);
        // Each trace's bundle, in pixels.
        const byPlan = new Map(plan.traces.map((trace, i) => [trace, traces[i]]));
        traces.forEach((trace) => {
          trace.bus = trace.bus.map((t) => byPlan.get(t)).filter(Boolean);
          if (trace.next) trace.next = byPlan.get(trace.next);
        });
        // The nets between chips carry the data; the rest is ambient.
        const links = new Map();
        plan.traces.forEach((trace, i) => {
          if (!isNet(trace)) return;
          if (!links.has(trace.bus)) links.set(trace.bus, { a: trace.chip, b: trace.end, lines: [] });
          links.get(trace.bus).lines.push(traces[i]);
        });
        const all = [...links.values()];
        const seen = (link) => link.lines.some(inView);
        const netsInView = all.filter((link) => seen(link) && link.a.type !== 'series').length; // a bus with a row of resistors on it is still one
        // About two chains of transfers going for every three nets in view: busy, with room
        // left for the quiet lines (makeAmbient) to show.
        traffic = makeTraffic(all, { target: Math.max(7, Math.min(42, Math.round(netsInView * 1.15))), visible: seen });
        quiet = traces.filter((trace) => !isNet(trace));
        ambient = makeAmbient(quiet, { visible: inView });
        lights = makeLights(chips, { visible: (dot) => dot.x <= width + 4 && dot.y <= height + 4 });
        leds = makeLeds(chips);
        flashes = [];
        drawBoard();
        restorePulses();
      }

      // The pulses carry over from page to page (owner request, October 14, 2026): saved
      // as the page is left (pageswap, just before the slide's picture is taken, or
      // pagehide) and put back on the next page's identical board, so they pick up where
      // they stopped. Only for the same seed and board size; a refresh or reboot clears
      // them with the seed (ui/terminal-ui.js).
      function savePulses() {
        if (!context.canvas.isConnected || !traces.length) return;
        writeJson(sessionStore(), SESSION_KEYS.bgPulses, {
          v: 6, seed, w: boardW, h: boardH, at: Date.now(),
          ...traffic.snapshot(),
          a: ambient.snapshot(),
        });
      }
      function restorePulses() {
        const data = readJson(sessionStore(), SESSION_KEYS.bgPulses);
        if (!data || data.v !== 6 || data.seed !== seed || data.w !== boardW || data.h !== boardH) return;
        traffic.restore(data);
        ambient.restore(data.a);
        // Move everything on by the time the page change took (at most two seconds), so
        // the pulses arrive where they would be had they never stopped.
        const away = Number.isFinite(data.at) ? Math.min(2, Math.max(0, (Date.now() - data.at) / 1000)) : 0;
        if (away > 0) {
          traffic.tick(away);
          ambient.tick(away);
        }
      }
      // pageswap is the moment the slide's picture is taken; pagehide is the fallback
      // where it never fires (no transition), so it does not overwrite a pageswap save.
      let saved = false;
      // One signal ends all three when the background stops (view.stop): a listener left
      // on window would keep this whole board in memory, one more for every switch.
      const watch = new AbortController();
      const { signal } = watch;
      window.addEventListener('pageswap', () => { saved = true; savePulses(); }, { signal });
      window.addEventListener('pagehide', () => { if (!saved) savePulses(); }, { signal });
      window.addEventListener('pageshow', () => { saved = false; }, { signal });

      // Any part of the trace in the window, not just its ends (a long line crossing the
      // view with both ends off it used to be counted out, so it hardly ever lit).
      const inView = (trace) => trace.minX <= width && trace.minY <= height;

      // MKb<3 always sits in the bottom-right corner of the visible window (owner request,
      // October 17, 2026: after a resize it could end up off screen, or far from the
      // corner). Once resizing settles, a window that has left it out of its corner gets
      // a board planned for the new window. The bottom allows extra room, so a phone's
      // address bar sliding away while scrolling never re-plans the board.
      const heroInCorner = (w, h) => {
        const hero = chips.find((part) => part.hero);
        // A window under 40 cells across or down plans MKb<3 for 40 (layOut), so there it
        // never sits exactly in the corner; re-planning would not help.
        if (!hero || w < 40 * CELL || h < 40 * CELL) return true;
        const right = w - hero.x1 * CELL;
        const bottom = h - hero.y1 * CELL;
        return right >= CELL && right <= 14 * CELL && bottom >= CELL && bottom <= 20 * CELL;
      };

      const view = {
        resize(w, h) {
          width = w;
          height = h;
          // The first layout waits until the page has painted (owner request, October 14,
          // 2026: page changes were held up by it): the canvas is there, empty, from the
          // start, and the board appears a moment later. During a page slide the old
          // page's picture of the board shows until then.
          if (!boardW) {
            if (!firstPending) {
              firstPending = true;
              window.requestAnimationFrame(() => window.setTimeout(() => {
                if (signal.aborted) return; // switched away before the first layout
                build();
                redraw(); // a still (reduced motion) board has no loop to draw it
              }, 0));
            }
            return;
          }
          const ratio = Math.min(window.devicePixelRatio || 1, 2);
          if (w <= boardW && h <= boardH && ratio === boardRatio && heroInCorner(w, h)) return;
          window.clearTimeout(rebuild);
          rebuild = window.setTimeout(() => {
            build();
            redraw(); // a still (reduced motion) board has no loop to draw it
          }, 250);
        },
        stop() {
          window.clearTimeout(rebuild);
          watch.abort();
        },
        step(dt) {
          // Data between parts (makeTraffic): each part it reaches lights up, and soon
          // drives one of its quiet lines.
          for (const { part, color } of traffic.tick(dt)) {
            flashes.push({ part, life: 0.5, color });
            ambient.poke(part);
            lights.poke(part);
            leds.poke(part);
          }
          lights.tick(dt);
          leds.tick(dt);
          // The quiet lines (makeAmbient). A signal coming in to a part sometimes sets
          // it sending data over a net, as input would.
          for (const landed of ambient.tick(dt)) {
            if (landed.clock) flashes.push({ part: landed.clock, life: 0.25, color: landed.color });
            else if (landed.part) {
              flashes.push({ part: landed.part, life: 0.4, color: landed.color });
              // Through a small part and out the other side: its far line goes next, and a
              // status light at the end of it blinks.
              if (landed.part.kind === 'passive' && !landed.inward) {
                ambient.poke(landed.part);
                leds.poke(landed.part);
              }
              if (landed.inward && random() < 0.3) traffic.kick(landed.part);
            } else flashes.push({ x: landed.x, y: landed.y, life: 0.45, color: landed.color });
          }
          for (const flash of flashes) flash.life -= dt;
          flashes = flashes.filter((f) => f.life > 0);
        },
        draw(fade) {
          const ctx = context;
          ctx.clearRect(0, 0, width, height);
          ctx.globalAlpha = fade;
          if (board.width) ctx.drawImage(board, 0, 0, boardW, boardH);
          // Data on the nets at full strength; the quiet lines' housekeeping a little
          // fainter, so it fills the board in without competing with it.
          for (const [pulses, strength] of [[traffic.pulses, 0.85], [ambient.pulses, 0.6]]) {
            for (const pulse of pulses) {
              const tail = pulse.tail || TAIL;
              for (let k = tail; k >= 0; k -= 1) {
                const d = pulse.d - k * TAIL_GAP;
                if (d < 0 || d > pulse.trace.length) continue;
                const [x, y] = pointAt(pulse.trace, pulse.inward ? pulse.trace.length - d : d);
                const a = (1 - k / (tail + 1)) * strength;
                const r = k === 0 ? 2.2 : 1.4;
                ctx.fillStyle = `rgba(${pulse.color}, ${a.toFixed(3)})`;
                ctx.fillRect(x - r, y - r, r * 2, r * 2);
              }
            }
          }
          // MKb<3's name pulses gold, in time with nothing but itself (owner request,
          // October 15, 2026: to go with the dots switching on and off). It is drawn over
          // the board's own teal label, so at the bottom of each breath the teal shows.
          const hero = chips.find((part) => part.hero);
          if (hero && hero.x0 * CELL <= width && hero.y0 * CELL <= height) {
            const glow = 0.5 + 0.5 * Math.sin((performance.now() / 1000) * ((Math.PI * 2) / 2.6));
            const cx = ((hero.x0 + hero.x1) / 2) * CELL;
            const cy = ((hero.y0 + hero.y1) / 2) * CELL;
            ctx.save();
            ctx.font = '9px ui-monospace, Consolas, monospace';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.shadowColor = `rgba(${INK.gold}, ${(0.8 * glow).toFixed(3)})`;
            ctx.shadowBlur = 4 + 8 * glow;
            ctx.fillStyle = `rgba(255, 214, 140, ${(0.25 + 0.75 * glow).toFixed(3)})`;
            ctx.fillText(hero.label, cx, cy);
            // Its border breathes gold with it (owner request, October 15, 2026).
            ctx.strokeStyle = `rgba(255, 214, 140, ${(0.15 + 0.6 * glow).toFixed(3)})`;
            ctx.lineWidth = 1.4;
            ctx.strokeRect(...outline(hero));
            // ... and so does the plate its name sits on (drawPart's label plate).
            const [hx, hy, hw, hh] = outline(hero);
            ctx.lineWidth = 1.2;
            ctx.strokeRect(hx + hw * 0.3, hy + hh * 0.42, hw * 0.4, hh * 0.16);
            ctx.restore();
          }
          // The other quad chips' thermal pads (the inner square round their vias) breathe
          // gold the same way (owner request, October 15, 2026), each a little out of step
          // with the next so the board never flashes as one.
          ctx.save();
          ctx.lineWidth = 1.1;
          chips.forEach((part, i) => {
            if (part.kind !== 'qfp' || part.x0 * CELL > width || part.y0 * CELL > height) return;
            const pulse = 0.5 + 0.5 * Math.sin((performance.now() / 1000) * ((Math.PI * 2) / 2.6) + i * 1.7);
            const [px, py, pw, ph] = outline(part);
            const inset = Math.round(pw * thermalPad(part).share);
            ctx.shadowColor = `rgba(${INK.gold}, ${(0.6 * pulse).toFixed(3)})`;
            ctx.shadowBlur = 2 + 5 * pulse;
            ctx.strokeStyle = `rgba(255, 214, 140, ${(0.1 + 0.5 * pulse).toFixed(3)})`;
            ctx.strokeRect(px + inset, py + inset, pw - inset * 2, ph - inset * 2);
          });
          ctx.restore();
          // The chips' dots at work: a soft gold halo and a bright core.
          for (const [x, y, level] of lights.lit()) {
            ctx.fillStyle = `rgba(${INK.gold}, ${(level * 0.22).toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(x, y, 3.6, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = `rgba(255, 214, 140, ${(level * 0.95).toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(x, y, 1.7, 0, Math.PI * 2);
            ctx.fill();
          }
          // The status lights: a wide soft glow in the light's own colour, and its lens.
          for (const [x, y, level, color] of leds.lit()) {
            if (x > width + 12 || y > height + 12) continue;
            for (const [radius, alpha] of [[9, 0.1], [5.5, 0.2], [2.6, 0.95]]) {
              ctx.fillStyle = `rgba(${color}, ${(level * alpha).toFixed(3)})`;
              ctx.beginPath();
              ctx.arc(x, y, radius, 0, Math.PI * 2);
              ctx.fill();
            }
          }
          ctx.lineWidth = 1.5;
          for (const flash of flashes) {
            if (flash.part) {
              // The part lights up as data lands on it.
              ctx.strokeStyle = `rgba(${flash.color}, ${(flash.life / 0.5 * 0.6).toFixed(3)})`;
              const [fx, fy, fw, fh] = outline(flash.part);
              if (flash.part.type === 'can' || flash.part.type === 'cell') {
                ctx.beginPath();
                ctx.arc(fx + fw / 2, fy + fh / 2, fw / 2, 0, Math.PI * 2);
                ctx.stroke();
              } else ctx.strokeRect(fx, fy, fw, fh);
              continue;
            }
            ctx.beginPath();
            ctx.arc(flash.x, flash.y, 2.4 + (0.45 - flash.life) * 9, 0, Math.PI * 2);
            ctx.strokeStyle = `rgba(${flash.color}, ${(flash.life / 0.45 * 0.8).toFixed(3)})`;
            ctx.stroke();
          }
          ctx.globalAlpha = 1;
        },
      };
      redraw = () => view.draw(1);
      return view;
    },
  });
}
