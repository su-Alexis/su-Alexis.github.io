// The circuit board background's layout: planBoard() decides what is on the board and
// where, and ui/bg-circuit.js draws it and runs the data over it. Nothing here touches the
// page. (Split from bg-circuit.js on December 24, 2026, to keep each file under the
// publish check's size limit.)
//
// Laid out like a real routed board (owner requests, October 14, 2026, with a real board
// layout as the reference: traces must connect things, nothing scattered at random, no
// bare pads, no big empty patches). planBoard() works on a grid, in this order:
//   1. Parts: MKb<3 first, in the window's bottom right, and the board's name plate, in
//      its bottom left (namePlate). Then the power corner (owner request, December 24,
//      2026): the connector the current comes in by, a row of transistor, coil and
//      capacitor for each phase, and the controller that switches them in turn
//      (powerCorner). By MKb<3's PCH go its BIOS chip, its crystal and its coin cell, and
//      along the left or top edge a row of connectors, each with its protection or
//      transformer and the chip that runs it, all on paired lines (portRow; owner request,
//      December 24, 2026). One big chip gets a memory chip of its own beside it, on lines
//      folded to the same length (memoryBus; the same request).
//      Mounting holes take the corners that are left. Near the power corner goes a column
//      of voltage regulators (regulators; the same request), on solid areas of copper
//      (makeArea). Then the quad (QFP) and small outline (SOIC) chips and pin headers,
//      spread out, and a reset button by an edge.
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
//      over whatever is left. Before the pours, the short lines of some buses are folded
//      to match the longest where there is room beside them (matchLengths).
//   5. Print: part numbers, chip corners, connector names and the board's own name, each
//      only where it is clear of everything else (printBoard; owner request, December 24,
//      2026, after a second review, of 34 boards).
// Traces never cross or touch: every grid point and every diagonal crossing is claimed
// once. A pin that still ends up with no wire loses its pad, so none is left bare.
// tests/bg-circuit.test.mjs checks these rules on random boards.

export const CELL = 10; // grid pitch, px: trace spacing and pin pitch
const HERO_SIZE = [20, 22]; // MKb<3's size in cells, never smaller (owner request, October 17, 2026)
const PART_CLEARANCE = 5; // cells between main parts, room for their traces
const NEIGHBOURS = 4; // neighbours each part is wired to, at most
const NET_REACH = 90; // cells: parts further apart are not wired together
const ROUTE_STEPS = 6000; // A* expansions per trace
const MINDED_STEPS = 9000; // and for all the slow lines of one connector (minded)
const LAYOUT_TRIES = 24; // layouts tried for one that is open round MKb<3 (planBoard)
const PHONE_TRIES = 8; // the same on a phone, before the power corner is let in
const PORT_LOOKS = 5; // how hard to look for room for all three connectors, then two, then one
const PORT_TRIES = 10; // of those, how many may go by for want of a connector on the edge
const PORT_ROOM = 8000; // cells in view from which a board should have one: any laptop or tablet
const ROUTE_BUDGET = 1200000; // A* expansions per board, so a huge screen stays quick
// Pulse colours, stored by index: 0 rides teal paths, 1 violet ones, 2 power and control
// lines (toneColour).
export const COLORS = ['103, 220, 232', '185, 154, 255', '232, 180, 91'];
const VIOLET_SHARE = 0.32;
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
export const SIGNAL = 1.2;
export const COPPER = Object.freeze({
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
  [5, ['UART', 'I2C', 'SMBUS']],
  [8, ['SPI', 'SWD', 'COM1', 'AUDIO']],
  [Infinity, ['JTAG', 'GPIO', 'FPANEL', 'DEBUG', 'LPT']],
]);
const DOUBLE_NAMES = Object.freeze([ // the same for two rows of them, by how many in each
  [5, ['USB2', 'COM2', 'F_AUDIO', 'ISP']],
  [Infinity, ['GPIO', 'FPANEL', 'USB3', 'LPT', 'DEBUG']],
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
export const INPUT_PARTS = Object.freeze({ fuse: 3, diode: 3, shunt: 2 });
const INPUTS = Object.freeze([['fuse', 'diode'], ['fuse', 'shunt'], ['fuse'], ['shunt']]);
// The voltage regulators (regulators): what is printed on their coils, and the supply each
// one makes, highest first, as a board brings them up.
const REGULATOR_COILS = ['1R5', '2R2', '3R3', '4R7'];
const RAILS = ['5V', '3V3', '2V5', '1V8', '1V2', '1V05'];
const REGULATOR_PITCH = 9; // cells from one to the next in their column
const REGULATOR_LONG = 21; // cells from its chip to the last via of its capacitors
const TWO_COLUMNS = 25000; // cells in view from which a board has a second lot of them
const VIA_PITCH = 0.7; // cells between the vias packed into a copper area
// Lines folded to a length (foldLine, below), in cells: the space between one leg of the
// zigzag and the next, how much of each corner is cut off, and what a leg loses by that.
const FOLD_PITCH = 0.6;
const FOLD_CUT = 0.2;
const FOLD_LOSS = 2 * (2 - Math.SQRT2) * FOLD_CUT;
const FOLD_LEAST = 1.5; // the least difference in length worth folding a line for
const LANE_FOLD = 0.7; // how far a memory line folds to either side, at most, in its lane two cells wide
const MEMORY_HOSTS = ['SoC', 'FPGA', 'DSP', 'BMC', 'MCU']; // chips that have memory of their own beside them
const SERIES_SHARE = 0.6; // of the buses between chips with room for one: a row of series resistors
const BEADS = [2, 5]; // chips on a board with a ferrite bead on their supply
// The board's own name plate, once a board. All invented. 4226 is a date code, week 42 of
// 2026; the serial number is new on every boot. The owner approved the wording (December 24, 2026).
export const PLATE = Object.freeze({ name: 'WAFF-MB1', revision: 'REV 4.2', date: '4226', cols: 13, rows: 5 });
// Where it goes, in cells from the window's left and bottom edges (owner request, December
// 24, 2026: always the bottom left). The bottom is just above where minimized shells wait
// as title bars (taskSlot in ui/terminal-ui.js: up to 38 px).
const PLATE_AT = Object.freeze({ left: 3, bottom: 5 });
// Kept free round it, in cells. The copper stops a cell short of any wire or part, so it
// takes two for the plate to lie on solid copper with some to spare all round (owner
// report, December 24, 2026: it hung over the copper's edge).
const PLATE_MARGIN = 2;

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
export const rand = (min, max) => min + random() * (max - min);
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

export const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
export const scale = (a, k) => [a[0] * k, a[1] * k];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const same = (a, b) => a[0] === b[0] && a[1] === b[1];
// An orthogonal direction turned 90 degrees one way (s = 1) or the other (s = -1).
const turn90 = (d, s) => (s > 0 ? [-d[1], d[0]] : [d[1], -d[0]]);

export function shuffle(list) {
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
    crossing,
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
const BODIED = new Set(['qfp', 'soic', 'bga', 'slot', 'ribbon']);
const hasBody = (part) => BODIED.has(part.kind) || part.kind === 'port' || ['crystal', 'button', 'bulk'].includes(part.type) || (part.kind === 'power' && !HOUSED.has(part.type));
// The small parts that stand on a supply line, not on a signal.
const ON_SUPPLY = new Set(['cap', 'bulk', 'bead']);

// Drawn with a housing round its pins, which nothing else may run or end under.
const HOUSED = new Set(['plug', 'atx', 'fan']);

// Chips and connectors talk to each other over nets; the small parts and the power corner
// only hang off them. Data chains (makeTraffic) run on nets alone, everything else is a
// quiet line (makeAmbient). Exported for tests.
export const isLogic = (part) => part.kind !== 'passive' && part.kind !== 'power';
export const isNet = (trace) => Boolean(trace.end) && isLogic(trace.chip) && isLogic(trace.end);
// Some of them come with their wiring decided: the ports on the edge, the parts behind
// them, the slots and the BIOS chip (`fixed`). The rest are wired to whatever is near, and only those
// count as chips MKb<3's neighbours reach (shutIn).
const joins = (part) => isLogic(part) && !part.fixed;

// The main processor: a large ball-grid package. Its balls sit under the body; the traces
// leave from fan-out points along its edges, as on a routed board.
function makeBga(x0, y0, n) {
  return { ...makeChip(x0, y0, n, n, true), kind: 'bga' };
}

// The parts of the power corner (powerCorner), all of kind 'power'. `type` says which:
//   plug   the power connector: pins only, two rows of them
//   atx    the main power plug, the same with more pins (mainPower)
//   fet    a power transistor, which its phase's controller line switches
//   coil   a power inductor, a big square body with a large pad either side
//   can    a can capacitor, round
//   reg    a voltage regulator: a small power chip with a coil of its own (regulators)
//   fuse, diode, shunt   what the current goes through first (INPUT_PARTS)
// and one more, by the PCH: `cell`, the coin cell that keeps its clock (coinCell).
function makePower(type, corners, sides) {
  return { kind: 'power', type, ...boxOf(corners), sides, label: '' };
}

// The box between two opposite corners, given in any order.
function boxOf([[ax, ay], [bx, by]]) {
  return { x0: Math.min(ax, bx), y0: Math.min(ay, by), x1: Math.max(ax, bx), y1: Math.max(ay, by) };
}

// A copper area (owner request, December 24, 2026): where the most current runs, a real
// board joins the pads with one solid shape instead of a line, its corners cut, and ties it
// to the power plane inside the board with vias packed tight. `at` turns the caller's own
// u and v into cells. Its shapes overlap and all wind the same way, so they fill as one.
//   shapes   polygons, in cells
//   cells    every grid point they cover, which nothing else may use
//   vias     the packed ones, in cells (not on the grid: closer together than that)
//   lines    the traces that run inside it: the area is their copper, so they are not
//            drawn, and power on them fills it (currentThrough in bg-circuit.js)
function makeArea(at) {
  const area = { shapes: [], cells: [], vias: [], lines: [] };
  return {
    area,
    // Covers the grid points from (u0, v0) to (u1, v1), and most of half a cell round them.
    cover(u0, v0, u1, v1) {
      const [a, b, c, d] = [u0 - 0.45, v0 - 0.45, u1 + 0.45, v1 + 0.45];
      const cut = 0.7;
      area.shapes.push([[a + cut, b], [c - cut, b], [c, b + cut], [c, d - cut], [c - cut, d], [a + cut, d], [a, d - cut], [a, b + cut]].map(([u, v]) => at(u, v)));
      for (let u = u0; u <= u1; u += 1) for (let v = v0; v <= v1; v += 1) area.cells.push(at(u, v));
    },
    // Packs vias into a box of it, clear of the lines and vias already there (`taken`).
    pack(u0, v0, u1, v1, taken) {
      const steps = (from, to) => {
        const n = Math.max(1, Math.round((to - from) / VIA_PITCH));
        return Array.from({ length: n + 1 }, (_, i) => from + ((to - from) * i) / n);
      };
      for (const u of steps(u0, u1)) {
        for (const v of steps(v0, v1)) {
          const [x, y] = at(u, v);
          if (taken.every(([tx, ty]) => Math.hypot(tx - x, ty - y) >= 0.62)) area.vias.push([x, y]);
        }
      }
    },
  };
}

// How long a line is, in cells, as it is drawn.
const lengthOf = ({ path, points }) => (path || points).reduce((n, [x, y], i, all) => (i ? n + Math.hypot(x - all[i - 1][0], y - all[i - 1][1]) : 0), 0);

// Folds a line into a zigzag of square, corner-cut legs, to make it longer without moving
// its ends (owner request, December 24, 2026). Signals that travel side by side must land
// together, so on real boards the shorter lines of a fast bus are folded up until all are
// as long as the longest. `from`: the cell on it where the first leg stands, on a stretch
// that runs along `dir`; `levels`: how far out to the side (`out`) each leg goes, in turn,
// ending back at 0. The folds are finer than the grid, so they are a `path` of the trace's
// own, in cells, for drawing it and for the data on it: `points` stays the plain line it
// was routed as, and whoever folds it must hold the cells the folds lie over.
function foldLine(trace, from, dir, out, levels) {
  const { points } = trace;
  const k = points.findIndex((point, i) => {
    const next = points[i + 1];
    if (!next) return false;
    const [a, b] = [add(from, scale(point, -1)), add(next, scale(from, -1))];
    return dot(a, out) === 0 && dot(b, out) === 0 && dot(a, dir) >= 0 && dot(b, dir) > 0;
  });
  const spot = (along, aside) => add(from, add(scale(dir, along), scale(out, aside)));
  const turns = levels.flatMap((level, i) => [spot(i * FOLD_PITCH, i ? levels[i - 1] : 0), spot(i * FOLD_PITCH, level)]);
  const line = [points[k], ...turns, points[k + 1]];
  const toward = (a, b) => scale(add(b, scale(a, -1)), FOLD_CUT / Math.hypot(b[0] - a[0], b[1] - a[1]));
  const cut = turns.flatMap((turn, i) => [add(turn, toward(turn, line[i])), add(turn, toward(turn, line[i + 2]))]);
  trace.path = [...points.slice(0, k + 1), ...cut, ...points.slice(k + 1)];
}

// The connectors along the board's edge (portRow), in the order real boards wire them:
// from the plug through a part right behind it, then on to the chip that runs it.
//   pairs    data pairs (wirePairs), `wide` where there is room (Ethernet's four, HDMI's
//            four; a slower port has two)
//   deep     its body, in cells from the edge, to about the scale of MKb<3
//   behind   D: a protection array, which takes the static off whatever is plugged in;
//            T: the transformer that keeps the network cable apart from the board
//   chip     the chip that runs it
const PORTS = Object.freeze({
  USB: { pairs: 2, wide: 2, deep: 6, behind: 'D', thick: 2, chip: 'HUB' },
  HDMI: { pairs: 2, wide: 4, deep: 5, behind: 'D', thick: 2, chip: 'GPU' },
  LAN: { pairs: 2, wide: 4, deep: 7, behind: 'T', thick: 3, chip: 'NIC' },
});
const PORT_WIDTH = 8; // cells along the edge, enough for four pairs
const PAIR_PITCH = 2; // cells from one pair to the next: well over three times the gap inside one

// The slots cards plug into (expansion; owner request, December 25, 2026): how long each one
// is, in cells, and how many data pairs run to it, half of them out to the card and half
// back. (A long slot wired for only four of its lanes is common on real boards.)
export const SLOTS = Object.freeze({
  'PCIE X16': { type: 'pcie', long: 44, pairs: 4 },
  'PCIE X4': { type: 'pcie', long: 20, pairs: 4 },
  'PCIE X1': { type: 'pcie', long: 12, pairs: 2 },
  'M.2': { type: 'm2', long: 11, pairs: 4 },
});
const SLOT_DEEP = 3; // cells across a slot
const SLOT_HOSTS = ['SoC', 'FPGA', 'WAFF-1']; // chips that run them, if one of these names is left
// The cards an M.2 socket takes, by how far off the post is that holds the far end down: the
// name says how wide and how long the card is, in millimetres (22 by 30, 22 by 42), at 2 mm to
// a cell. There is always a drive in it (plugIn; owner request, December 25, 2026: an empty
// one looked odd), the shorter kind 42% of the time where either would fit.
const CARDS = Object.freeze([['2230', 15], ['2242', 21]]);
const DRIVE = 'WAFF-SSD 42GB'; // printed on it; invented, like the name plate
const RIBBONS = ['LCD', 'CAM', 'KBD']; // what a ribbon cable goes to (ribbon)
// The main power plug (mainPower), pin by pin along its inner row: the supplies, each on a
// copper area of its own, and between them the line that switches the supply on (PS_ON) and
// the one that says it is steady (PWR_OK). The other row is all ground.
const MAIN_PINS = 12;
const MAIN_RAILS = Object.freeze([['3V3', 0, 3], ['5V', 6, 8], ['12V', 9, 11]]);
const FAN_NAMES = ['CPU_FAN', 'SYS_FAN1', 'SYS_FAN2']; // the fan by MKb<3 first

// Through-hole header pins, two cells apart, in one row or two. A single row's traces can
// leave from either side of it, each pin still wired once; each of two rows has its own side.
// Two rows are what most real boards have (owner request, December 25, 2026). `key`: a pin
// left out of the second row, so that a plug only goes on one way round.
function makeHeader(x0, y0, count, vertical, { rows = 1, key = -1 } = {}) {
  const row = (off) => Array.from({ length: count }, (_, i) => (vertical ? [x0 + off, y0 + i * 2] : [x0 + i * 2, y0 + off]));
  const [near, far] = [row(0), row((rows - 1) * 2)];
  const [x1, y1] = far[count - 1];
  const outs = vertical ? [[-1, 0], [1, 0]] : [[0, -1], [0, 1]];
  const sides = rows === 1
    ? outs.map((out) => ({ out, pins: near }))
    : [{ out: outs[0], pins: near }, { out: outs[1], pins: far.filter((_, i) => i !== key) }];
  return { kind: 'header', x0, y0, x1, y1, sides, label: '', rows, columns: count };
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
//   fan      a fan's plug, four pins in a housing (fanHeaders)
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

export const allPins = (part) => [...new Set(part.sides.flatMap((side) => side.pins))];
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
  if (part.kind !== 'power' && part.type !== 'fan') return;
  if (HOUSED.has(part.type)) {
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
    const rows = random() < 0.5 ? 2 : 1;
    const count = rows === 2 ? randInt(4, 6) : randInt(4, 10);
    const vertical = random() < 0.5;
    const [span, deep] = [(count - 1) * 2, (rows - 1) * 2];
    const x0 = randInt(3, grid.cols - (vertical ? deep : span) - 3);
    const y0 = randInt(3, grid.rows - (vertical ? span : deep) - 3);
    return makeHeader(x0, y0, count, vertical, { rows, key: count === 5 ? randInt(0, 4) : -1 });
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
  // Straight on the grid's own arrays, without its helpers: a busy board is mapped dozens of
  // times over, and this was half of all the time a layout took. A slanted step also needs
  // its cell uncrossed (grid.crossed), given here as how far that cell is from p.
  const across = grid.width;
  const straight = [1, -1, across, -across];
  const slanted = [across + 1, -across - 1, 1 - across, across - 1];
  const through = [0, -across - 1, -across, -1];
  const { point, crossing } = grid;
  const inBounds = new Uint8Array(point.length);
  for (let y = 0; y <= grid.rows; y += 1) for (let x = 0; x <= grid.cols; x += 1) inBounds[grid.at(x, y)] = 1;
  function mapRegions() {
    region.fill(0);
    let regions = 0;
    for (let start = 0; start < point.length; start += 1) {
      if (!inBounds[start] || region[start] || point[start] !== FREE) continue;
      regions += 1;
      region[start] = regions;
      open[0] = start;
      let left = 1;
      while (left) {
        left -= 1;
        const p = open[left];
        for (let k = 0; k < 4; k += 1) {
          const next = p + straight[k];
          if (point[next] === FREE && !region[next] && inBounds[next]) {
            region[next] = regions;
            open[left] = next;
            left += 1;
          }
          const slant = p + slanted[k];
          if (point[slant] === FREE && !region[slant] && inBounds[slant] && crossing[p + through[k]] !== 1) {
            region[slant] = regions;
            open[left] = slant;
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
    // One without a connector on the edge is passed over too, for a while (PORT_TRIES).
    let kept = null;
    let best = 0;
    for (let attempt = 0; attempt < (phone ? PHONE_TRIES + 2 : LAYOUT_TRIES); attempt += 1) {
      const extras = !phone || attempt >= PHONE_TRIES;
      const draft = layOut(cols, rows, partCount, view, { phone, extras });
      const { hero, open, ports } = draft.next().value;
      const worth = (open ? 2 : 0) + (ports ? 1 : 0);
      if (!kept || (hero && worth >= best)) {
        kept = draft;
        best = hero ? worth : 0;
      }
      if (best === 3 || (best === 2 && attempt >= PORT_TRIES) || (hero && phone && extras)) break;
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
  const areas = []; // of solid copper (makeArea)
  const voltages = []; // printed by the regulators: { text, places }
  const cards = []; // where an M.2 card lies: its box, and the posts that hold it (laySlot)
  let regulatorNumber = 0;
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
    else if (part.kind === 'power') part.label = part.type === 'plug' ? 'PWR' : `${{ fet: 'Q', coil: 'L', can: 'C', reg: 'U' }[part.type]}${(chipNumber += 1)}`;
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

  // Puts a copper area on the board: nothing else may use the grid points it covers.
  function addArea(area) {
    for (const [x, y] of area.cells) if (grid.get(x, y) !== PART) grid.set(x, y, WIRE);
    for (const trace of area.lines) trace.inside = true;
    areas.push(area);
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
    // With a cell to spare all round if there is one, or else right between the lines: in a
    // tightly packed block of chips the corner between four of them is all there is.
    [1, 0].some((spare) => [3, 2, 1].some((count) => bank(part, 'cap', count, 3, 120, spare)));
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
  // `bulk`. `reach`: how far off it may stand, in cells; `looks`: how many spots to try;
  // `spare`: cells to keep free round it.
  function bank(part, type, count, reach = 9, looks = 24, spare = 1) {
    const bulk = type === 'bulk';
    const [long, pitch, edge] = bulk ? [9, 3, 1] : [6, 2, 0]; // via to via; one to the next; half a body
    for (let tries = 0; tries < looks; tries += 1) {
      const upright = random() < 0.5; // the capacitors stand up and down, the row runs across
      const across = (count - 1) * pitch + edge * 2;
      const [w, h] = upright ? [across, long] : [long, across];
      const x0 = randInt(part.x0 - w - reach, part.x1 + reach);
      const y0 = randInt(part.y0 - h - reach, part.y1 + reach);
      if (!spotIsFree(grid, x0, y0, x0 + w, y0 + h, spare)) continue;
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
    for (let tries = 0; tries < 120; tries += 1) {
      const phases = Math.max(2, (big ? randInt(3, 4) : 3) - Math.floor(tries / 12));
      const size = big && tries < 24 && random() < 0.4 ? 6 : 4; // coil, cells
      // Rows far enough apart for a controller line to turn out from between two transistors
      // and run down the lane.
      const pitch = size === 6 ? 9 : 8;
      // On a laptop's short board the bottom left is tried more often: it is harder to fit
      // beside the name plate, and at the top it leaves little edge for the connectors.
      const [right, bottom] = [[0, 0], [1, 0], [0, 1], [0, 1], [0, 1]][randInt(0, seenRows < 80 ? 4 : 2)];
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
      // In the bottom left it starts just past the name plate: above it, or to its right.
      const past = !plate || right || !bottom ? 0 : (level ? seenRows - plate.y0 : plate.x1) + PLATE_MARGIN - 1;
      const inset = past + randInt(3, Math.max(3, Math.round((wide - past - (v1 - v0)) * 0.2)));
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
        if (!third) return;
        second.next = third;
        third.phase = i;
        // From the coil on, each row is one solid piece of copper, with vias packed round the
        // end of it: this is where the board's highest current goes down to the plane.
        const { area, cover, pack } = makeArea(at);
        const v = rowOf(i);
        cover(coil + size + 1, v - 1, plane + 1, v + 1);
        area.lines.push(second, third);
        pack(can + 5.7, v - 1, plane + 1, v + 1, cellsOf(third.points));
        addArea(area);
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
      return at(plane / 2, middle);
    }
    return null;
  }

  // The voltage regulators (owner request, December 24, 2026): the big supply is no use to
  // most chips as it is, so every real board steps it down close to where it is used, with
  // the same small cell over and over in a column:
  //
  //   trunk            the incoming supply, one wide copper area running past all of them,
  //                    fed from the power plane by the vias packed in at its head
  //   chip             switches the supply on and off, a capacitor right by its supply pins:
  //                    it gives the chip the sharp gulps of current it takes, so the way
  //                    round through it has to be short (owner request, December 24, 2026)
  //   coil             smooths that into a steady, lower voltage
  //   output           a copper area with three capacitors on it, and vias down to a plane
  //                    of its own, which the chips it feeds take their supply from
  //   sense line       a thin line back to the chip through a resistor, so it can hold the
  //                    voltage steady
  //
  // As in powerCorner, u is the way the current runs and v is across it, here down the
  // column. Each cell's supply has a lane of its own in the trunk, the first cell's nearest,
  // so they turn off one by one and never cross. One on its own has its trunk straight in
  // front of it. `near`: a point they should stand close to. True if any fit.
  function regulators(most, near) {
    for (let count = most; count >= 1; count -= 1) {
      const alone = count === 1;
      const wide = alone ? 4 : count; // the trunk, in cells along u
      const chipAt = wide + (alone ? 1 : 3); // room for that capacitor between the two
      const last = (count - 1) * REGULATOR_PITCH;
      const [v0, v1] = [alone ? -3 : -6, last + 5];
      const long = chipAt + REGULATOR_LONG;
      // The free place closest to where they should be.
      let best = null;
      for (let tries = 0; tries < (alone ? 600 : 160); tries += 1) {
        const flow = DIRS[randInt(0, 3) * 2];
        const lane = turn90(flow, sign());
        const [w, h] = flow[0] ? [long, v1 - v0] : [v1 - v0, long];
        const [x0, y0] = [randInt(3, seenCols - w - 3), randInt(3, seenRows - h - 3)];
        if (x0 < 3 || y0 < 3) continue;
        const d = Math.hypot(x0 + w / 2 - near[0], y0 + h / 2 - near[1]);
        if ((best && d >= best.d) || !spotIsFree(grid, x0, y0, x0 + w, y0 + h, 1)) continue;
        const turn = add(flow, lane);
        // Where u = 0 and v = 0 fall: the box starts from whichever corner they run from.
        const origin = [turn[0] > 0 ? x0 : x0 + w, turn[1] > 0 ? y0 : y0 + h];
        best = { d, flow, lane, origin: add(origin, scale(lane, -v0)) };
      }
      if (!best) continue;
      const { flow, lane, origin } = best;
      const back = scale(flow, -1);
      const at = (u, v) => add(origin, add(scale(flow, u), scale(lane, v)));
      const run = (points, from, to, bus = null) => {
        const cells = cellsOf(points);
        claimTrace(grid, cells);
        const trace = addTrace(cells, from, to, !to, bus);
        if (bus) bus.push(trace);
        return trace;
      };
      const small = (u, v, out, type) => {
        const part = makePassive(at(u, v), out, type);
        parts.push(part);
        claimPart(grid, part);
        return part;
      };
      // A capacitor from a via in a copper area to one to ground.
      const across = (u, v, out, nearBus, farBus) => {
        const cap = small(u, v, out, 'cap');
        const ends = cap.sides.map((side, i) => run([side.pins[0], add(side.pins[0], side.out)], cap, null, i ? farBus : nearBus));
        return ends[0].points[1];
      };
      const coilValue = REGULATOR_COILS[randInt(0, REGULATOR_COILS.length - 1)];
      const rails = shuffle([...RAILS]).slice(0, count).sort((a, b) => RAILS.indexOf(a) - RAILS.indexOf(b));
      const trunk = makeArea(at);
      const taken = []; // what the trunk's packed vias keep clear of
      if (alone) trunk.cover(0, -1, chipAt - 1, 1);
      else trunk.cover(0, v0, wide - 1, last + 1);
      for (let i = 0; i < count; i += 1) {
        const v = i * REGULATOR_PITCH;
        const chip = makePower('reg', [at(chipAt, v - 2), at(chipAt + 4, v + 2)], [
          { out: back, pins: [at(chipAt - 1, v)] },
          { out: flow, pins: [at(chipAt + 5, v)] },
          { out: lane, pins: [at(chipAt + 3, v + 3)] },
        ]);
        const coil = makePower('coil', [at(chipAt + 8, v - 2), at(chipAt + 12, v + 2)], [
          { out: back, pins: [at(chipAt + 7, v)] },
          { out: flow, pins: [at(chipAt + 13, v)] },
        ]);
        coil.value = coilValue;
        coil.regulator = chip;
        addPart(chip);
        addPart(coil);
        // The supply, drawn from the chip out to the plane but always running in.
        const from = at(chipAt - 1, v);
        const own = wide - 1 - i; // its lane
        const supply = run(alone ? [from, at(1, 0)] : [from, at(own + 1, v), at(own, v - 1), at(own, -4)], chip, null);
        const switched = run([at(chipAt + 5, v), at(chipAt + 7, v)], chip, coil);
        const out = run([at(chipAt + 13, v), at(chipAt + 15, v)], coil, null);
        supply.supply = true;
        supply.next = switched;
        switched.next = out;
        for (const trace of [supply, switched, out]) trace.regulator = regulatorNumber;
        regulatorNumber += 1;
        trunk.area.lines.push(supply);
        taken.push(...cellsOf(supply.points));
        // (Well into the strip, so the cut corners of the two leave no notch between them.)
        if (!alone) trunk.cover(wide - 2, v - 1, chipAt - 1, v + 1);
        taken.push(across(chipAt - 2, v + 2, lane));
        // The output, and what stands on it.
        const output = makeArea(at);
        output.cover(chipAt + 13, v - 2, chipAt + 17, v + 2);
        output.area.lines.push(out);
        const busy = cellsOf(out.points);
        const [nearBus, farBus] = [[], []];
        for (const dv of [-2, 0, 2]) busy.push(across(chipAt + 18, v + dv, flow, nearBus, farBus));
        traces.push(...nearBus, ...farBus);
        // The sense line: from the output, through its resistor, to the chip.
        const resistor = small(chipAt + 6, v + 5, flow, 'res');
        const sense = [
          run([at(chipAt + 8, v + 5), at(chipAt + 13, v + 5), at(chipAt + 16, v + 2)], resistor, null),
          run([at(chipAt + 6, v + 5), at(chipAt + 4, v + 5), at(chipAt + 3, v + 4), at(chipAt + 3, v + 3)], resistor, chip),
        ];
        sense[0].flow = 'press';
        sense[1].flow = 'drive';
        busy.push(at(chipAt + 16, v + 2));
        output.pack(chipAt + 14, v - 2, chipAt + 16, v + 2, busy);
        addArea(output.area);
        const beside = [-3, 3].map((dv) => [...scale(at(chipAt + 15, v + dv), CELL), !flow[0]]);
        voltages.push({ text: rails[i], places: beside });
      }
      if (alone) trunk.pack(0, -1, 2, 1, taken);
      else trunk.pack(0, v0, wide - 1, -4, taken);
      addArea(trunk.area);
      return true;
    }
    return false;
  }

  // Wires these pins of a to those of b, pair by pair in the order given, as one bundle.
  function wire(a, pinsA, outA, b, pinsB, outB) {
    const bus = [];
    pinsA.forEach((pin, i) => {
      const points = route(pin, outA, pinsB[i], outB, budget);
      if (!points) return;
      claimTrace(grid, points);
      bus.push(addTrace(points, a, b, false, bus));
    });
    traces.push(...bus);
    return bus;
  }

  // The same for differential pairs (owner request, December 24, 2026). A fast link sends
  // every signal down two lines at once, one the mirror image of the other, kept so close
  // together that noise hits both alike and cancels out. So a pair is one signal: here it is
  // one trace, `pair`, on one pin of each part, and only the drawing splits it in two
  // (PAIR_GAP). It keeps two cells from the next pair the whole way, which the router knows
  // nothing about, so these are laid directly: straight out along `out`, one jog of 45
  // degrees all together, and straight in. The way must be clear (portRow checks its box).
  // Each pair remembers its place in the bundle (`lane`), so data can go through a part and
  // out the other side on the same ones (makeTraffic).
  function wirePairs(a, pinsA, b, pinsB, out) {
    const bus = wireAcross(a, pinsA, b, pinsB, out);
    for (const trace of bus) trace.pair = true;
    for (const [part, pins] of [[a, pinsA], [b, pinsB]]) part.pairs = [...(part.pairs || []), ...pins];
    return bus;
  }

  // The same laying for single lines side by side.
  function wireAcross(a, pinsA, b, pinsB, out) {
    const bus = [];
    pinsA.forEach((from, i) => {
      const to = pinsB[i];
      const long = dot(add(to, scale(from, -1)), out);
      const aside = add(add(to, scale(from, -1)), scale(out, -long));
      const jog = Math.abs(aside[0] + aside[1]);
      const first = Math.floor((long - jog) / 2);
      const turn = add(from, scale(out, first));
      const cells = cellsOf([from, ...(jog ? [turn, add(add(turn, aside), scale(out, jog))] : []), to]);
      claimTrace(grid, cells);
      const trace = addTrace(cells, a, b, false, bus);
      trace.lane = i;
      bus.push(trace);
    });
    traces.push(...bus);
    return bus;
  }

  // A row of coupling capacitors right across some pairs, two to each: they let the signal by
  // and hold back its steady voltage. `u`: where their near pads go, `lanes`: the pairs' v's.
  function couplingRow(at, u, lanes, out) {
    const pins = (off) => lanes.map((v) => at(u + off, v));
    const [first, last] = [lanes[0], lanes[lanes.length - 1]];
    const caps = {
      kind: 'row', type: 'coupling', through: true, fixed: true, count: lanes.length * 2,
      ...boxOf([at(u + 1, first), at(u + 1, last)]), // its middle, without the pads
      sides: [{ out: scale(out, -1), pins: pins(0) }, { out, pins: pins(2) }], label: '', numbered: true,
    };
    parts.push(caps);
    claimPart(grid, caps);
    // They stand wider than the lines, so nothing may stand right beside the row.
    for (const off of [0, 1, 2]) for (const v of [first - 1, last + 1]) grid.set(...at(u + off, v), PART);
    return caps;
  }

  // Between two pairs is a ground pin, which has no line of its own (drawPads): takes those
  // off a chip's side, where `facing` are its pairs.
  function groundBetween(side, facing) {
    const next = (p, q) => Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) === 1;
    side.pins = side.pins.filter((pin) => facing.filter((one) => next(one, pin)).length < 2);
  }

  // The connectors (owner request, December 24, 2026): USB, HDMI and Ethernet side by side
  // on the board's left or top edge, as on the back of a computer, up to `most` of them.
  // Behind each, in line, comes the part that stands between it and the board, then the
  // chip that runs it (PORTS), which is wired to the rest of the board like any other.
  // The lines between them run in pairs. HDMI's also go through a row of coupling
  // capacitors, two to a pair, close to the chip that sends the picture: they let the
  // signal by and hold back its steady voltage, which the screen must not get.
  // Worked out along u (in from the edge) and v (along it). Returns the edge: true for the
  // top, false for the left, null if none fit.
  function portRow(most) {
    const names = shuffle(Object.keys(PORTS));
    const roomy = Math.min(seenCols, seenRows) >= 80;
    for (let tries = 0; tries < 60 * PORT_LOOKS; tries += 1) {
      const top = random() < 0.5;
      const into = top ? [0, 1] : [1, 0];
      const back = scale(into, -1);
      const at = (u, v) => (top ? [v, u] : [u, v]);
      const [length, depth] = top ? [seenCols, seenRows] : [seenRows, seenCols];
      const count = Math.max(1, Math.min(most, 3 - Math.floor(tries / (20 * PORT_LOOKS))));
      const row = names.slice(0, count).map((name) => {
        const spec = PORTS[name];
        const pairs = roomy && tries < 14 && random() < 0.6 ? spec.wide : spec.pairs;
        const across = (pairs - 1) * PAIR_PITCH; // from its first pair to its last
        const first = (PORT_WIDTH - across) / 2; // v of its first pair
        const size = pairs === 4 ? randInt(9, 10) : randInt(5, 7); // the chip
        const shift = randInt(-2, 2); // how far the pairs step sideways on the way to it
        const u1 = spec.deep + 5; // the part behind it
        const reach = name === 'HDMI' ? randInt(9, 11) : randInt(5, 8); // from there to the chip
        const u2 = u1 + spec.thick + reach + 2; // the chip
        const v2 = first - 1 + shift - randInt(0, size - across - 2);
        return {
          name, spec, pairs, first, size, shift, u1, u2, v2,
          // Along the edge, with room for the pins on the chip's two sides.
          from: Math.min(0, v2 - 2),
          to: Math.max(PORT_WIDTH, v2 + size + 2),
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

      for (const { name, spec, pairs, first, size, shift, u1, u2, v2, v: v0 } of row) {
        const pins = (u, from) => Array.from({ length: pairs }, (_, i) => at(u, v0 + from + i * PAIR_PITCH));
        const last = first + (pairs - 1) * PAIR_PITCH;
        const port = {
          kind: 'port', type: name.toLowerCase(), fixed: true, ...boxOf([at(0, v0), at(spec.deep, v0 + PORT_WIDTH)]),
          sides: [{ out: into, pins: pins(spec.deep + 1, first) }], label: '',
        };
        // USB also brings power, on the pins either side of its pairs: the supply, through a
        // capacitor of its own, and the ground it goes back by.
        const [supply, ground] = name === 'USB' ? [1, PORT_WIDTH - 1].map((dv) => at(spec.deep + 1, v0 + dv)) : [];
        if (supply) port.sides[0].pins.push(supply, ground);
        // An Ethernet socket has two lights: one on while the link is up, one that blinks
        // with the data (makeLeds).
        if (name === 'LAN') {
          port.lamps = [[1, 0], [PORT_WIDTH - 1, 2]].map(([dv, hue]) => {
            const [x, y] = at(1, v0 + dv);
            return { type: 'led', x0: x, y0: y, x1: x, y1: y, hue, steady: dv === 1, driver: port };
          });
        }
        addPart(port, name);
        if (supply) {
          const cap = inline(port, supply, into, 2, 'cap');
          if (cap) stub(cap, farPad(cap), into);
          const down = layTrace(grid, ground, [into, into]);
          if (down.points.length > 1) addTrace(down.points, port, null, true).ground = true;
        }
        const near = pins(u1 - 1, first);
        const far = pins(u1 + spec.thick + 1, first);
        const guard = {
          kind: 'soic', type: spec.behind === 'T' ? 'magnetics' : 'guard', through: true, fixed: true,
          ...boxOf([at(u1, v0 + first - 1), at(u1 + spec.thick, v0 + last + 1)]),
          sides: [{ out: back, pins: near }, { out: into, pins: far }], label: '',
        };
        addPart(guard, `${spec.behind}${(portParts[spec.behind] = (portParts[spec.behind] || 0) + 1)}`);
        guard.numbered = true;
        const [cx, cy] = at(u2, v0 + v2);
        const chip = makeChip(cx, cy, size, size, true);
        chip.port = port;
        const facing = pins(u2 - 1, first + shift);
        groundBetween(chip.sides.find(({ out }) => same(out, back)), facing);
        addPart(chip, claimName(spec.chip));
        // One net from the port to the chip whatever it goes through, so one colour; and a
        // picture only goes out.
        const steps = [[port, pins(spec.deep + 1, first), guard, near]];
        if (name === 'HDMI') {
          const caps = couplingRow(at, u2 - 6, Array.from({ length: pairs }, (_, i) => v0 + first + shift + i * PAIR_PITCH), into);
          steps.push([guard, far, caps, caps.sides[0].pins], [caps, caps.sides[1].pins, chip, facing]);
        } else steps.push([guard, far, chip, facing]);
        let net = null;
        for (const [a, pinsA, b, pinsB] of steps) {
          const bus = wirePairs(a, pinsA, b, pinsB, into);
          net = net || bus;
          for (const trace of bus) {
            trace.net = net;
            if (name === 'HDMI') trace.toward = a;
          }
        }
      }
      return top;
    }
    return null;
  }

  // The slots cards plug into (owner request, December 25, 2026): one or two of them, each
  // square on to a side of the chip that runs it, on paired lines. A PCIe or M.2 link has
  // pairs of its own each way: half carry data out to the card, through coupling capacitors
  // by the chip that sends it, and half bring it back (the card carries the capacitors for
  // those). As on a real board, a PCIe slot runs in from the edge the ports are on, where the
  // card's own sockets have to line up with them, and an M.2 card lies flat over the board,
  // its far end held down by a screw. `plans`: what to try, best first; `top`: the ports'
  // edge. Worked out along u, out from the chip, and v, along its side.
  function expansion(plans, top) {
    const into = top ? [0, 1] : [1, 0];
    for (const names of plans) {
      for (let tries = 0; tries < 160; tries += 1) {
        const size = randInt(9, 10);
        const [hx, hy] = [randInt(4, seenCols - size - 4), randInt(4, seenRows - size - 4)];
        if (!spotIsFree(grid, hx, hy, hx + size, hy + size, 3)) continue;
        const host = makeChip(hx, hy, size, size, true);
        const used = [];
        const slots = names.map((name) => {
          const spec = SLOTS[name];
          const sides = shuffle(host.sides.filter((side) => !used.includes(side) && (spec.type !== 'pcie' || dot(side.out, into) === 0)));
          return sides.length ? planSlot(name, spec, sides[0], used) : null;
        });
        const boxes = slots.flatMap((slot) => (slot ? slot.boxes : []));
        const clash = ([a, pad], [b]) => a.x0 - pad <= b.x1 && a.x1 + pad >= b.x0 && a.y0 - pad <= b.y1 && a.y1 + pad >= b.y0;
        if (slots.some((slot) => !slot) || boxes.some(([box, pad]) => box.x0 < 3 || box.y0 < 3 || box.x1 > seenCols - 3 || box.y1 > seenRows - 3 || !spotIsFree(grid, box.x0, box.y0, box.x1, box.y1, pad))) continue;
        if (slots.length > 1 && slots[0].boxes.some((a) => slots[1].boxes.some((b) => clash(a, b)))) continue;
        for (const slot of slots) groundBetween(slot.side, slot.lanes.map((v) => slot.at(0, v)));
        const name = takeName(bigNames.filter((one) => SLOT_HOSTS.includes(one)), size);
        addPart(host, name && claimName(name));
        slots.forEach((slot) => laySlot(host, slot));
        return true;
      }
    }
    return false;
  }

  // Where a slot would go, off this side of its chip: its pairs, and every box it needs, each
  // with the cells to keep clear round it.
  function planSlot(name, spec, side, used) {
    used.push(side);
    const { out } = side;
    const lane = turn90(out, sign());
    const [start] = [...side.pins].sort((p, q) => dot(p, lane) - dot(q, lane));
    const at = (u, v) => add(start, add(scale(out, u), scale(lane, v)));
    const across = (spec.pairs - 1) * PAIR_PITCH;
    const first = randInt(0, side.pins.length - 1 - across);
    const lanes = Array.from({ length: spec.pairs }, (_, i) => first + i * PAIR_PITCH);
    const reach = randInt(8, 10); // from the chip's pins to the slot's
    // The lanes come right after the notch in a PCIe slot, and in the middle of an M.2 one.
    const v0 = first - (spec.type === 'pcie' ? Math.min(8, spec.long - across - 1) : 2);
    const [near, far] = [reach + 1, reach + 1 + SLOT_DEEP];
    const boxes = [[boxOf([at(1, first - 1), at(reach, first + across + 1)]), 0], [boxOf([at(near, v0), at(far, v0 + spec.long)]), 2]];
    let card = null;
    if (spec.type === 'm2') {
      const lengths = CARDS.slice(0, seenCols * seenRows >= 15000 && random() < 0.6 ? 2 : 1);
      card = { from: far + 1, to: far + 1 + lengths[lengths.length - 1][1], lengths };
      boxes.push([boxOf([at(card.from, v0 - PLATE_MARGIN), at(card.to + PLATE_MARGIN + 1, v0 + spec.long + PLATE_MARGIN)]), 0]);
    }
    return { name, spec, side, at, out, lanes, reach, v0, near, far, card, boxes };
  }

  function laySlot(host, { name, spec, at, out, lanes, reach, v0, near, far, card }) {
    const pins = (u, list) => list.map((v) => at(u, v));
    if (card) {
      // Room for the card, on solid copper with some to spare round it.
      const rim = boxOf([at(card.from, v0 - PLATE_MARGIN), at(card.to + PLATE_MARGIN + 1, v0 + spec.long + PLATE_MARGIN)]);
      reserve(rim.x0, rim.y0, rim.x1, rim.y1);
    }
    const slot = {
      kind: 'slot', type: spec.type, fixed: true, ...boxOf([at(near, v0), at(far, v0 + spec.long)]),
      sides: [{ out: scale(out, -1), pins: pins(reach, lanes) }, ...(card ? [{ out, pins: pins(card.from, lanes) }] : [])], label: '',
      // Data goes straight through it to a card.
      through: Boolean(card),
      // Its notch, for drawing it: which end that is nearer, and how far along from there, px.
      notch: at(near, v0), key: (spec.type === 'pcie' ? 6.5 : 2.5) * CELL,
    };
    addPart(slot, name);
    host.port = host.port || slot;
    const half = lanes.length / 2;
    const [sent, got] = random() < 0.5 ? [lanes.slice(0, half), lanes.slice(half)] : [lanes.slice(half), lanes.slice(0, half)];
    const caps = couplingRow(at, 3, sent, out);
    const buses = [
      wirePairs(host, pins(0, sent), caps, caps.sides[0].pins, out),
      wirePairs(caps, caps.sides[1].pins, slot, pins(reach, sent), out),
      wirePairs(host, pins(0, got), slot, pins(reach, got), out),
    ];
    buses.forEach((bus, i) => bus.forEach((trace) => {
      trace.net = buses[0]; // one colour for all of the slot's
      trace.toward = i === 2 ? host : trace.end; // each pair only ever runs one way
      if (i === 2) trace.lane += half; // so that what comes through the slot goes on on its own pairs
    }));
    if (card) plugIn(slot, { at, out, sent, got, v0, long: spec.long, card, net: buses[0] });
  }

  // The drive in an M.2 socket (owner request, December 25, 2026): a small board of its own
  // lying over this one, its edge in the socket and its far end under a screw. What the host
  // sends comes in on its pairs to the drive's controller, which writes it to the memory
  // behind it, and what it reads goes back on the other pairs, through the capacitors that
  // are on the card for those. Its parts are real ones as far as the data goes, only marked
  // `onCard`: they are no part of the main board's numbering or print. `k`: cells along the card.
  function plugIn(slot, { at, out, sent, got, v0, long, card, net }) {
    const { lengths, from } = card;
    const [[, length], ...longer] = lengths.length > 1 && random() < 0.42 ? lengths : lengths.slice(-1);
    const across = (k, list) => list.map((v) => at(from + k, v0 + v));
    const lanes = [...sent, ...got].map((v) => v - v0).sort((a, b) => a - b);
    const chip = (kind, label, a, b, v1, v2, sides) => {
      const part = { kind, ...boxOf([at(from + a, v0 + v1), at(from + b, v0 + v2)]), sides, label, fixed: true, onCard: true };
      parts.push(part);
      claimPart(grid, part);
      return part;
    };
    const back = scale(out, -1);
    const big = length > 18;
    const deep = big ? 4 : 3; // of the controller
    const rear = 5 + deep + 1; // where its pins to the memory are
    const front = rear + (big ? 3 : 2); // where the memory's are
    // One memory chip on the short card, two side by side on the long one.
    const memory = big ? [[1, 5, [2, 3, 4], [2, 3, 4]], [6, 10, [6, 7, 8], [7, 8, 9]]] : [[1, 9, [3, 4, 5, 6, 7], [3, 4, 5, 6, 7]]];
    const caps = couplingRow(at, from + 1, got, out);
    caps.onCard = true;
    const controller = chip('qfp', 'CTRL', 5, 5 + deep, 1, 9, [
      { out: back, pins: across(4, lanes) },
      { out, pins: across(rear, memory.flatMap(([, , pins]) => pins)) },
    ]);
    const half = sent.length;
    const offs = (list) => list.map((v) => v - v0);
    const buses = [
      wirePairs(slot, across(0, offs(sent)), controller, across(4, offs(sent)), out),
      wirePairs(slot, across(0, offs(got)), caps, caps.sides[0].pins, out),
      wirePairs(caps, caps.sides[1].pins, controller, across(4, offs(got)), out),
    ];
    buses.forEach((bus, i) => bus.forEach((trace) => {
      trace.net = net; // the same lines still, so the same colour
      trace.toward = i ? trace.chip : controller;
      if (i) trace.lane += half;
    }));
    for (const [v1, v2, pins, ends] of memory) {
      const nand = chip('soic', 'NAND', front + 1, front + (big ? 5 : 3), v1, v2, [{ out: back, pins: across(front, ends) }]);
      wireAcross(controller, across(rear, pins), nand, across(front, ends), out);
    }
    // The posts to be seen: the one its screw goes in, and any for longer cards beyond it.
    const post = ([text, k]) => ({ text, at: at(from + k, v0 + long / 2), side: turn90(out, 1) });
    const used = lengths.find(([, k]) => k === length);
    cards.push({
      ...boxOf([at(from, v0), at(card.to, v0 + long)]), out, notch: slot.notch, key: slot.key,
      drive: boxOf([at(from, v0), at(from + length, v0 + long)]),
      name: { text: DRIVE, at: at(from + length / 2 - 0.5, v0 + long - 1), turned: out[1] !== 0 },
      posts: [used, ...longer].map(post),
    });
  }

  // The disks' sockets (owner request, December 25, 2026): one or two SATA ports flush with
  // an edge the other ports are not on, with one chip behind them. Each has a pair out and a
  // pair back, all through coupling capacitors. `top`: which edge. As in portRow, u runs in
  // from the edge and v along it. True if they fit.
  function sataPorts(count, top) {
    const into = top ? [0, 1] : [1, 0];
    const at = (u, v) => (top ? [v, u] : [u, v]);
    const [length, depth] = top ? [seenCols, seenRows] : [seenRows, seenCols];
    const [deep, step] = [4, PORT_WIDTH + 1];
    const size = count === 2 ? 9 : 7;
    const u2 = randInt(17, 19); // the chip
    const wide = (count - 1) * step + PORT_WIDTH;
    const c0 = Math.round((wide - size) / 2); // v of its side
    // Each port's two pairs, and the chip's pins for them: side by side, in the middle.
    const from = Array.from({ length: count }, (_, i) => [3, 5].map((v) => i * step + v));
    const to = Array.from({ length: count }, (_, i) => [0, 2].map((v) => c0 + 1 + (count === 2 ? 0 : 1) + i * 4 + v));
    if (u2 + size > depth - 6) return false;
    for (let tries = 0; tries < 60; tries += 1) {
      const v0 = randInt(4, length - wide - 4);
      const box = boxOf([at(1, v0), at(u2 + size, v0 + wide)]);
      if (!spotIsFree(grid, box.x0, box.y0, box.x1, box.y1, 1)) continue;
      const pins = (u, list) => list.map((v) => at(u, v0 + v));
      const corner = at(u2, v0 + c0);
      const chip = makeChip(corner[0], corner[1], size, size, true);
      const facing = pins(u2 - 1, to.flat());
      groundBetween(chip.sides.find(({ out }) => same(out, scale(into, -1))), facing);
      addPart(chip, claimName('HBA'));
      for (let i = 0; i < count; i += 1) {
        const port = {
          kind: 'slot', type: 'sata', fixed: true, ...boxOf([at(0, v0 + i * step), at(deep, v0 + i * step + PORT_WIDTH)]),
          sides: [{ out: into, pins: pins(deep + 1, from[i]) }], label: '',
        };
        addPart(port, `SATA${i + 1}`);
        chip.port = chip.port || port;
        const caps = couplingRow(at, u2 - 5, to[i].map((v) => v0 + v), into);
        const buses = [
          wirePairs(port, port.sides[0].pins, caps, caps.sides[0].pins, into),
          wirePairs(caps, caps.sides[1].pins, chip, pins(u2 - 1, to[i]), into),
        ];
        for (const trace of buses.flat()) trace.net = buses[0];
      }
      return true;
    }
    return false;
  }

  // The main power plug (owner request, December 25, 2026): the big one from the power
  // supply, in two rows by an edge. Each supply lands on a copper area of its own (MAIN_RAILS)
  // with vias down to its plane; the row by the edge is ground. Its two control lines are
  // laid later, once there are chips to run them to (minded). True if it fits.
  function mainPower(top) {
    const into = top ? [0, 1] : [1, 0];
    const back = scale(into, -1);
    const at = (u, v) => (top ? [v, u] : [u, v]);
    const length = top ? seenCols : seenRows;
    const [u0, wide] = [randInt(4, 5), (MAIN_PINS - 1) * 2];
    for (let tries = 0; tries < 60; tries += 1) {
      const v0 = randInt(5, length - wide - 5);
      const box = boxOf([at(1, v0 - 1), at(u0 + 10, v0 + wide + 1)]);
      if (!spotIsFree(grid, box.x0, box.y0, box.x1, box.y1, 1)) continue;
      const pin = (u, i) => at(u, v0 + i * 2);
      const rails = MAIN_RAILS.map(([text, a, b]) => ({ text, a, b, middle: Math.floor((a + b) / 2) }));
      const plug = makePower('atx', [at(u0, v0), at(u0 + 2, v0 + wide)], [
        { out: back, pins: Array.from({ length: MAIN_PINS }, (_, i) => pin(u0, i)) },
        { out: into, pins: [...rails.map(({ middle }) => middle), 4, 5].map((i) => pin(u0 + 2, i)) },
      ]);
      // Every contact in its housing, for drawing it: a supply's others touch its copper too.
      plug.contacts = [0, 2].flatMap((off) => Array.from({ length: MAIN_PINS }, (_, i) => ({ at: pin(u0 + off, i), hot: off > 0 && i !== 4 && i !== 5 })));
      addPart(plug, 'MAIN PWR');
      const ground = [];
      for (const from of plug.sides[0].pins) {
        const { points, offBoard } = layTrace(grid, from, [back, back]);
        if (points.length > 1) ground.push(addTrace(points, plug, null, !offBoard, ground));
      }
      traces.push(...ground);
      for (const { text, a, b, middle } of rails) {
        const { area, cover, pack } = makeArea((u, v) => at(u0 + 2 + u, v0 + v));
        cover(0, a * 2, 4, b * 2);
        const cells = cellsOf([pin(u0 + 2, middle), pin(u0 + 5, middle)]);
        claimTrace(grid, cells);
        const trace = addTrace(cells, plug, null, true);
        trace.flow = 'drive';
        area.lines.push(trace);
        pack(2.6, a * 2, 4, b * 2, cells);
        addArea(area);
        voltages.push({ text, places: [8, 9, 10, 11].flatMap((u) => [0, 1, -1, 2, -2].map((v) => [...scale(at(u0 + u, v0 + middle * 2 + v), CELL), false])) });
      }
      plug.minds = [[4, 'press'], [5, 'drive']].map(([i, flow]) => ({ pin: pin(u0 + 2, i), out: into, flow }));
      return true;
    }
    return false;
  }

  // A ribbon cable's socket (owner request, December 25, 2026): by an edge, a low bar with a
  // latch and a row of fine pins, one tight bus straight to the chip that runs it, with a
  // step sideways on the way. A screen is only ever sent data and a camera only sends it.
  function ribbon(top) {
    const into = top ? [0, 1] : [1, 0];
    const at = (u, v) => (top ? [v, u] : [u, v]);
    const length = top ? seenCols : seenRows;
    const [u0, wide] = [2, 12];
    for (let tries = 0; tries < 60; tries += 1) {
      const [size, gap, shift] = [randInt(7, 9), randInt(8, 11), randInt(-3, 3)];
      const v0 = randInt(6, length - wide - 6);
      const c0 = v0 + randInt(0, wide - size) + shift;
      const u2 = u0 + 3 + gap + 1; // the chip
      const box = boxOf([at(1, Math.min(v0, c0 - 1)), at(u2 + size, Math.max(v0 + wide, c0 + size + 1))]);
      if (!spotIsFree(grid, box.x0, box.y0, box.x1, box.y1, 1)) continue;
      const socket = {
        kind: 'ribbon', type: 'ribbon', fixed: true, ...boxOf([at(u0, v0), at(u0 + 2, v0 + wide)]),
        sides: [{ out: into, pins: Array.from({ length: wide - 1 }, (_, i) => at(u0 + 3, v0 + 1 + i)) }], label: '',
      };
      addPart(socket, RIBBONS[randInt(0, RIBBONS.length - 1)]);
      const corner = at(u2, c0);
      const chip = makeChip(corner[0], corner[1], size, size, true);
      addPart(chip);
      chip.port = socket;
      const lines = Array.from({ length: size - 1 }, (_, i) => c0 + 1 + i);
      const bus = wireAcross(socket, lines.map((v) => at(u0 + 3, v - shift)), chip, lines.map((v) => at(u2 - 1, v)), into);
      const toward = { LCD: socket, CAM: chip }[socket.label];
      if (toward) for (const trace of bus) trace.toward = toward;
      return true;
    }
    return false;
  }

  // What goes on the edges besides the ports: the disks' sockets, the main power plug or a
  // ribbon cable's, up to `most` of them, on the ports' other edge if there is room there.
  function edgeConnectors(most, top) {
    const makers = [
      (edge) => sataPorts(roomy && random() < 0.7 ? 2 : 1, edge),
      ...(roomy ? [mainPower] : []),
      ribbon,
    ];
    let made = 0;
    for (const maker of shuffle(makers)) {
      if (made >= most) return;
      if (maker(!top) || maker(top)) made += 1;
    }
  }

  // Slow lines between a connector and the chip that minds it (`lines`: a pin of the
  // connector each, and which way it runs): the super I/O or the board's management chip if
  // one is in reach, as on real boards, or else the nearest that has a way through. Returns
  // how many of them were laid.
  function minded(part, lines) {
    const middle = centre(part);
    const minder = (chip) => (['SIO', 'BMC'].includes(chip.label) ? 1 : 0);
    const chips = parts.filter((chip) => chip.kind === 'qfp' && joins(chip) && chip.label !== CONTROLLER && !(cpu && cpu.companions && cpu.companions.includes(chip)))
      .map((chip) => ({ chip, d: Math.hypot(centre(chip)[0] - middle[0], centre(chip)[1] - middle[1]) }))
      .filter(({ d }) => d < NET_REACH)
      .sort((a, b) => minder(b.chip) - minder(a.chip) || a.d - b.d).slice(0, 4);
    let left = lines;
    const effort = { left: MINDED_STEPS }; // a line with no way through is not worth a long look
    for (const { chip } of chips) {
      for (const { pin, out, flow, carries } of left) {
        const near = chip.sides.flatMap((side) => freeRuns(side).flat().map((from) => ({ from, out: side.out, d: Math.hypot(from[0] - pin[0], from[1] - pin[1]) })))
          .sort((a, b) => a.d - b.d).slice(0, 5);
        for (const { from, out: away } of near) {
          const points = route(from, away, pin, out, effort);
          if (!points) continue;
          claimTrace(grid, points);
          Object.assign(addTrace(points, chip, part, false), { flow, carries });
          break;
        }
      }
      left = left.filter((line) => !wired.has(keyOf(line.pin)));
      if (!left.length) break;
    }
    return lines.length - left.length;
  }

  // Fans' plugs (owner request, December 25, 2026): the first as near MKb<3 as there is room,
  // the rest by the edges. Four pins, as on every real one: ground, the fan's supply, a line
  // back that ticks as it turns, so the board knows its speed, and one out that sets it. Only
  // where those last two can get through to a chip.
  function fanHeaders(most) {
    for (let k = 0; k < most; k += 1) {
      const spots = [];
      for (let tries = 0; tries < 150; tries += 1) {
        const out = DIRS[randInt(0, 3) * 2]; // the way its lines leave; the tab is behind it
        const lane = turn90(out, sign());
        const start = [randInt(4, seenCols - 4), randInt(4, seenRows - 4)];
        const at = (u, v) => add(start, add(scale(out, u), scale(lane, v)));
        const box = boxOf([at(-1, -1), at(4, 7)]);
        if (box.x0 < 3 || box.y0 < 3 || box.x1 > seenCols - 3 || box.y1 > seenRows - 3) continue;
        const [mx, my] = at(0, 3);
        const off = k === 0 && cpu
          ? Math.max(cpu.x0 - mx, mx - cpu.x1, cpu.y0 - my, my - cpu.y1)
          : Math.min(mx, my, seenCols - mx, seenRows - my);
        if (spotIsFree(grid, box.x0, box.y0, box.x1, box.y1, 1)) spots.push({ off, out, at, box });
      }
      spots.sort((a, b) => a.off - b.off).slice(0, 5).some(({ out, at, box }) => {
        const pins = [0, 2, 4, 6].map((v) => at(0, v));
        const fan = { kind: 'passive', type: 'fan', ...boxOf([pins[0], pins[3]]), sides: [{ out, pins }], label: '', first: pins[0] };
        addPart(fan, FAN_NAMES[k]);
        if (!minded(fan, [{ pin: pins[3], out, flow: 'drive' }, { pin: pins[2], out, flow: 'press', carries: 'data' }])) {
          // No way through from here: off again, and try the next spot.
          parts.pop();
          for (let x = box.x0 - 1; x <= box.x1 + 1; x += 1) for (let y = box.y0 - 1; y <= box.y1 + 1; y += 1) grid.set(x, y, FREE);
          return false;
        }
        const [ground, supply] = [pins[0], pins[1]].map((pin) => stub(fan, pin, out));
        if (ground) ground.carries = 'power';
        if (supply) Object.assign(supply, { carries: 'power', flow: 'press' }); // up from the plane, in to the pin
        return true;
      });
    }
  }

  // A big chip with a memory chip of its own beside it (owner request, December 24, 2026).
  // The lines between them spread out from the pins into lanes two cells apart, where each
  // is folded (foldLine) as much as it takes for all of them to come out the same length:
  // the outer ones go further round, so the middle ones get more folds. That is what the
  // zigzags beside the memory on a real board are for, and here too: data sent down all of
  // them at once lands at once. Worked out along u, from the big chip to the memory, and v,
  // across the lines. The big chip is wired on to the rest of the board like any other.
  // MKb<3's own memory has none: its look is settled.
  function memoryBus() {
    const roomy = seenCols * seenRows >= 15000;
    const count = roomy ? randInt(5, 6) : 5; // lines
    const size = roomy ? randInt(8, 10) : randInt(7, 8); // the big chip
    const folds = roomy ? randInt(8, 10) : randInt(6, 7); // the folded stretch, cells
    const before = Math.floor((count - 1) / 2);
    const aside = (i) => i - before; // how far line i moves over to its lane
    const most = count - 1 - before;
    const long = folds + 4 + most * 2; // pin to pin
    const c0 = -1 - randInt(0, size - count - 1);
    const [v0, v1] = [Math.min(c0, -before - 1), Math.max(c0 + size, count + most)];
    for (let tries = 0; tries < 200; tries += 1) {
      const flow = DIRS[randInt(0, 3) * 2];
      const lane = turn90(flow, sign());
      const [w, h] = flow[0] ? [size + long + 6, v1 - v0] : [v1 - v0, size + long + 6];
      const [x0, y0] = [randInt(4, seenCols - w - 4), randInt(4, seenRows - h - 4)];
      if (x0 < 4 || y0 < 4 || !spotIsFree(grid, x0, y0, x0 + w, y0 + h, 3)) continue;
      const turn = add(flow, lane);
      const origin = add([turn[0] > 0 ? x0 : x0 + w, turn[1] > 0 ? y0 : y0 + h], add(scale(flow, size + 1), scale(lane, -v0)));
      const at = (u, v) => add(origin, add(scale(flow, u), scale(lane, v)));
      const chipIn = (a, b, quad) => {
        const box = boxOf([a, b]);
        return makeChip(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0, quad);
      };
      const host = chipIn(at(-1 - size, c0), at(-1, c0 + size), true);
      const name = takeName(bigNames.filter((one) => MEMORY_HOSTS.includes(one)), size);
      addPart(host, name && claimName(name));
      const memory = chipIn(at(long + 1, -1), at(long + 5, count), false);
      memory.fixed = true;
      addPart(memory);
      host.memory = memory;
      const bus = [];
      for (let i = 0; i < count; i += 1) {
        const [side, far] = [i + aside(i), Math.abs(aside(i))];
        const cells = cellsOf([at(0, i), at(1, i), ...(far ? [at(1 + far, side), at(long - 1 - far, side)] : []), at(long - 1, i), at(long, i)]);
        claimTrace(grid, cells);
        bus.push(addTrace(cells, host, memory, false, bus));
      }
      // As many legs on the shortest line as its lane has room for; the rest to match it.
      const legs = Math.floor(folds / FOLD_PITCH) + 1;
      const target = Math.min(...bus.map(lengthOf)) + 2 * LANE_FOLD * (legs - 1) - legs * FOLD_LOSS;
      bus.forEach((trace, i) => {
        const need = target - lengthOf(trace);
        const n = Math.ceil((need + 2 * LANE_FOLD) / (2 * LANE_FOLD - FOLD_LOSS) - 1e-9);
        const height = (need + n * FOLD_LOSS) / (2 * (n - 1));
        const side = i + aside(i);
        foldLine(trace, at(2 + most, side), flow, lane, Array.from({ length: n }, (_, k) => (k === n - 1 ? 0 : k % 2 ? -height : height)));
        for (let u = 2 + most; u <= 2 + most + folds; u += 1) for (const v of [side - 1, side + 1]) grid.set(...at(u, v), WIRE);
      });
      traces.push(...bus);
      return true;
    }
    return false;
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
  // often have the bottom right to themselves, and the name plate has the bottom left, so
  // that hole goes just above it.
  function cornerHoles() {
    const spots = [];
    for (let i = 4; i <= 17; i += 1) for (let j = 4; j <= 17; j += 1) spots.push([i, j]);
    spots.sort((a, b) => Math.max(...a) - Math.max(...b) || a[0] + a[1] - b[0] - b[1]);
    for (const [right, bottom] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const place = ([i, j]) => [right ? seenCols - i : i, bottom ? seenRows - j : j];
      const reach = bottom && !right ? 17 : 13;
      const spot = spots.filter((at) => Math.max(...at) <= reach).map(place).find(([x, y]) => spotIsFree(grid, x - 2, y - 2, x + 2, y + 2, 1));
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

  // Room for the board's name plate (PLATE_AT), claimed before anything but MKb<3 and the
  // chips beside it, so everything else goes round it. Only where those already hold the corner
  // (a small window: their rules come first) is it lifted up the left edge, as little as
  // will do, or left out.
  function namePlate() {
    const [w, h] = [PLATE.cols, PLATE.rows];
    const x0 = PLATE_AT.left;
    const lowest = seenRows - PLATE_AT.bottom - h;
    for (let y0 = lowest; y0 >= seenRows / 2; y0 -= 1) {
      if (!spotIsFree(grid, x0, y0, x0 + w, y0 + h, PLATE_MARGIN)) continue;
      const box = reserve(x0, y0, x0 + w, y0 + h);
      for (let x = x0 - PLATE_MARGIN; x <= x0 + w + PLATE_MARGIN; x += 1) {
        for (let y = y0 - PLATE_MARGIN; y <= y0 + h + PLATE_MARGIN; y += 1) grid.set(x, y, KEEP);
      }
      box.lifted = y0 < lowest;
      return box;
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
    const chips = group.filter((part) => !part.hero && !part.through && !part.onCard && (part.kind === 'qfp' || part.kind === 'soic'));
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
          if (run.length >= 2 && joins(part) && part.rows !== 2 && random() < 0.5) escape(part, run, side.out);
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

  // Length matching on the ordinary buses between chips (owner request, December 24, 2026).
  // Where a bus goes round a corner its lines come out different lengths, and the shortest,
  // on the inside, often has bare board beside it: there it is folded (foldLine) until it is
  // as long as the longest. Only where it can make up all of the difference. A line that
  // goes through a row of resistors counts as one, both halves of it. Not on MKb<3's buses,
  // nor on any with its wiring decided, nor on those to pin headers or the power controller,
  // which are slow enough not to need it.
  function matchLengths() {
    const crossesOver = (trace) => trace.end.type === 'series';
    const fast = (part) => joins(part) && !part.hero && part.kind !== 'header' && part.label !== CONTROLLER;
    const buses = new Set(traces.filter((trace) => isNet(trace) && fast(trace.chip) && (fast(trace.end) || crossesOver(trace)) && !trace.path).map((trace) => trace.bus));
    for (const bus of buses) {
      if (bus.length < 3) continue;
      const rest = crossesOver(bus[0]) ? traces.filter((trace) => trace.chip === bus[0].end) : [];
      if (rest.some((trace) => !fast(trace.end))) continue;
      const lines = bus.map((trace) => [trace, ...rest.filter((other) => other.lane === trace.lane)]);
      const long = lines.map((line) => line.reduce((n, trace) => n + lengthOf(trace), 0));
      const longest = Math.max(...long);
      lines.forEach((line, i) => {
        const need = longest - long[i];
        if (need < FOLD_LEAST) return;
        const place = line.map((trace) => roomToFold(trace, need)).find(Boolean);
        if (!place) return;
        const { trace, from, dir, out, folds, height } = place;
        foldLine(trace, from, dir, out, Array.from({ length: folds * 2 }, (_, k) => (k % 2 ? 0 : height)));
        for (let t = -1; t <= Math.ceil((folds * 2 - 1) * FOLD_PITCH); t += 1) {
          for (let k = 1; k <= Math.ceil(height); k += 1) {
            const [x, y] = add(add(scale(dir, t), scale(out, k)), from.map(Math.round));
            if (grid.get(x, y) === FREE) grid.set(x, y, WIRE);
          }
        }
      });
    }
  }

  // Somewhere along a line to fold `need` more cells into it, to one side: a straight stretch
  // with free cells beside it, one deep or two. As many folds as fit there, up to ten, so
  // they are low and even; at least three, or it would look like a mistake. Null if there is
  // none.
  function roomToFold(trace, need) {
    const { points } = trace;
    for (let i = 1; i < points.length; i += 1) {
      const step = add(points[i], scale(points[i - 1], -1));
      const long = Math.abs(step[0]) + Math.abs(step[1]);
      if ((step[0] && step[1]) || long < 6) continue;
      const dir = scale(step, 1 / long);
      for (const out of shuffle([turn90(dir, 1), turn90(dir, -1)])) {
        const free = (t, k) => grid.get(...add(points[i - 1], add(scale(dir, t), scale(out, k)))) === FREE;
        let start = 2;
        for (let t = 2; t <= long - 1; t += 1) {
          if (t < long - 1 && free(t, 1)) continue;
          const [first, room] = [start, t - 1 - start]; // free from `first` for `room` cells
          start = t + 1;
          const deep = Array.from({ length: Math.max(0, room + 1) }, (_, k) => first + k).every((k) => free(k, 2));
          const most = Math.min(10, Math.floor((room / FOLD_PITCH + 1) / 2));
          for (let folds = most; folds >= 3; folds -= 1) {
            const height = (need / folds + 2 * FOLD_LOSS) / 2;
            if (height > (deep ? 1.8 : 0.9)) break;
            if (height < 0.55) continue;
            const spare = room - (folds * 2 - 1) * FOLD_PITCH;
            return { trace, from: add(points[i - 1], scale(dir, first + spare / 2)), dir, out, folds, height };
          }
        }
      }
    }
    return null;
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
  let plate = null; // the name plate's box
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
      // Before its lines: now and then a bus on its way off the bottom edge came over here.
      if (!phone) plate = namePlate();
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
  if (!phone && !(cpu && cpu.hero)) plate = namePlate();
  // A repeated block: identical small chips in a grid (the rows of identical modules on
  // a real board), somewhere still free.
  const repeatedBlock = () => {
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
      return;
    }
  };
  // A phone rarely has room for both of these; its power corner comes first.
  let power = null; // the middle of it
  let portsOnTop = null; // the edge the ports are on
  if (extras) {
    power = powerCorner();
    portsOnTop = portRow(phone ? 1 : 3);
  }
  if (!phone) cornerHoles();
  if (!phone) alignmentMarks();
  // The regulators go by the power corner, and on a big screen some more elsewhere. A
  // laptop's or tablet's board has room for two, once its repeated block is in; a phone's
  // has none to spare.
  const room = seenCols * seenRows;
  const roomy = room >= 15000;
  if (!roomy) repeatedBlock();
  if (!phone) regulators(roomy ? randInt(3, 4) : 2, power || [0, 0]);
  if (!phone && room >= TWO_COLUMNS) regulators(randInt(1, 3), [randInt(0, seenCols), randInt(0, seenRows)]);
  if (!phone && roomy) {
    memoryBus();
    repeatedBlock();
    const pair = shuffle([['PCIE X16', 'M.2'], ['PCIE X4', 'M.2'], ['PCIE X16', 'PCIE X1'], ['PCIE X4', 'PCIE X1']]);
    expansion([...pair, ...shuffle([['M.2'], ['PCIE X4']]), ['PCIE X1']], portsOnTop);
    edgeConnectors(room >= TWO_COLUMNS ? 3 : 2, portsOnTop);
  } else if (!phone) {
    // A smaller board has room for one or two of these, not the same ones every time.
    const slot = () => expansion([['M.2'], ['PCIE X1']], portsOnTop);
    for (const add of random() < 0.6 ? [memoryBus, slot] : [slot, memoryBus]) add();
    edgeConnectors(1, portsOnTop);
  }
  // Pin headers on the edges, lying along them, most of them in two rows.
  const connectors = randInt(1, 3);
  for (let k = 0, made = 0; k < 40 && made < connectors; k += 1) {
    const pinRows = random() < 0.7 ? 2 : 1;
    const count = pinRows === 2 ? randInt(5, 14) : randInt(8, 16);
    const [span, deep] = [(count - 1) * 2, (pinRows - 1) * 2];
    const edge = randInt(0, 3);
    const vertical = edge >= 2;
    const x0 = vertical ? (edge === 2 ? 3 : cols - 3 - deep) : randInt(4, cols - span - 4);
    const y0 = vertical ? randInt(4, rows - span - 4) : (edge === 0 ? 3 : rows - 3 - deep);
    if (place(makeHeader(x0, y0, count, vertical, { rows: pinRows, key: count <= 10 ? randInt(0, count - 1) : -1 }), 2)) made += 1;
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
  if (!phone) {
    resetButton();
    for (const plug of parts.filter((other) => other.minds)) minded(plug, plug.minds);
    fanHeaders(room >= TWO_COLUMNS ? 3 : roomy ? 2 : 1);
  }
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
  yield {
    hero: Boolean(cpu && cpu.hero),
    // Every computer's and tablet's board should have a connector on its edge. (A big power
    // corner left no room for one on about one laptop board in sixty.) Not asked of a tall,
    // narrow window: one seldom fits there, and every layout tried costs time.
    ports: seenCols * seenRows < PORT_ROOM || parts.some((part) => part.kind === 'port'),
    open: shutIn({ chips: parts, traces }).length === 0 && portsCutOff({ chips: parts, traces }).length === 0,
  };
  finish(parts.slice());

  // 3: capacitor banks by the big chips, then smaller chips in the gaps, each wired as it
  // lands.
  for (const part of parts.filter((p) => p.kind === 'qfp' && !p.onCard && (p.x1 - p.x0 >= BIG_PACKAGE || p.label === CONTROLLER))) {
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
  matchLengths();

  // Release the kept cells nobody used, then mounting holes and copper pours.
  for (let i = 0; i < grid.point.length; i += 1) if (grid.point[i] === KEEP) grid.point[i] = FREE;
  for (let attempt = 0; attempt < 200 && holes.length < Math.max(2, Math.round(area / 5000)); attempt += 1) {
    const x = randInt(4, cols - 4);
    const y = randInt(4, rows - 4);
    if (!isReserved(x, y, 3 + PLATE_MARGIN) && spotIsFree(grid, x - 2, y - 2, x + 2, y + 2, 1)) drill(x, y);
  }
  // Copper pour: every free point at least a cell clear of everything else, as one
  // sheet around the parts and traces; specks too small to read as copper stay bare.
  // Stitching vias sit on a regular grid inside it.
  // (A drive's chips and lines are on its own card, over the sheet: it runs on under them.)
  for (const { x0, y0, x1, y1 } of cards) for (let x = x0; x <= x1; x += 1) for (let y = y0; y <= y1; y += 1) grid.set(x, y, FREE);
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
    // `carries`: set already, for the lines of a plug that has some of each (fanHeaders).
    const touches = (test) => test(trace.chip) || Boolean(trace.end && test(trace.end));
    trace.signal = trace.carries ? trace.carries : trace.chip.kind === 'power' || trace.ground || touches((part) => ON_SUPPLY.has(part.type)) ? 'power'
      : touches((part) => part.kind === 'passive') ? 'control' : 'data';
    // Gold data runs in gold lanes (owner request, October 15, 2026): every power and
    // control line is laid in gold copper, so the board shows where gold data can travel.
    if (trace.signal !== 'data') trace.tone = 'gold';
  }
  heroColours(kept.find((part) => part.hero), traces);
  for (const trace of traces) trace.width = widthOf(trace);
  const own = kept.filter((part) => !part.onCard); // what the main board itself numbers and prints
  numberParts(own);
  const print = printBoard(grid, { chips: own, traces, holes, vias: [...stitches, ...edgeVias], reserved, plate, voltages, cards });
  return { chips: kept, traces, pours, chamfers, stitches, edgeVias, areas, holes, fiducials, cards, print };
}

// How wide a trace's copper is, px. Only power runs wide: gold control lines are signals,
// and MKb<3's own gold lines keep the look they have always had.
function widthOf(trace) {
  if (trace.signal !== 'power' || trace.heroSide) return SIGNAL;
  const { chip, end } = trace;
  if (chip.type === 'plug' || (chip.type === 'atx' && !trace.inside) || chip.type in INPUT_PARTS || (['can', 'reg'].includes(chip.type) && !end)) return COPPER.supply;
  if (chip.type === 'cell') return COPPER.battery;
  return chip.kind === 'power' ? COPPER.phase : COPPER.decoupling;
}

// ---------- The print ----------

// Part numbers, as every real board has them: a letter for what the part is, and a number
// counted left to right in bands down the board, so neighbours have close numbers. Chips
// named by number (U12) take theirs from here too.
const LETTERS = Object.freeze({
  res: 'R', series: 'R', shunt: 'R', cap: 'C', coupling: 'C', can: 'C', bulk: 'C', coil: 'L', bead: 'FB', fuse: 'F', led: 'D', diode: 'D', guard: 'D',
  crystal: 'Y', button: 'SW', plug: 'J', atx: 'J', fan: 'J', fet: 'Q', reg: 'U', cell: 'BT', magnetics: 'T',
});
const BAND = 12; // cells
function numberParts(parts) {
  const letterOf = (part) => (part.pack ? 'RN' : LETTERS[part.type]) || (['header', 'port', 'slot', 'ribbon'].includes(part.kind) ? 'J' : part.numbered && part.label[0] === 'Q' ? 'Q' : 'U');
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
// other text, or it is left out, as on a crowded real board. Places right on the copper or
// right off it come before those across its edge. MKb<3 has no print: its look
// is settled. tests/bg-circuit.test.mjs checks all of it.
function printBoard(grid, { chips, traces, holes, vias, reserved, plate, voltages, cards }) {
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
  // Is a box all on the copper pour, or all off it? (Each pour point fills its cell.)
  function onOneSide(x, y, w, h) {
    const cell = (v) => Math.round(v / CELL);
    let poured = 0;
    let all = 0;
    for (let gx = cell(x - w / 2); gx <= cell(x + w / 2); gx += 1) {
      for (let gy = cell(y - h / 2); gy <= cell(y + h / 2); gy += 1) {
        all += 1;
        if (grid.get(gx, gy) === POUR) poured += 1;
      }
    }
    return !poured || poured === all;
  }
  // Prints `text` at the first clear one of `places`, each [x, y, turned].
  function write(text, places, size = PRINT_SIZE) {
    const long = widthOfText(text, size);
    const spots = places
      .map(([x, y, turned = false]) => ({ x, y, turned, w: turned ? size : long, h: turned ? long : size }))
      .filter(({ x, y, w, h }) => x - w / 2 >= 2 && y - h / 2 >= 2 && clear(x, y, w, h)); // none cut off by the edge
    const spot = spots.find(({ x, y, w, h }) => onOneSide(x, y, w, h)) || spots[0];
    if (!spot) return false;
    const { x, y, w, h, turned } = spot;
    boxes.push({ x, y, w, h });
    texts.push({ text, x, y, size, turned });
    return true;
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
  const drawn = chips.filter((part) => part.kind === 'qfp' || part.kind === 'soic' || part.type === 'coil' || part.type === 'reg');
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

  // Where an M.2 card lies: its outline, and past each post the size of card it is for. The
  // drive's own name is on the drive, along the side its chips leave free.
  for (const { x0, y0, x1, y1, out, posts, name } of cards) {
    const [a, b, c, d] = [x0, y0, x1, y1].map((v) => v * CELL);
    const ends = out[0] ? [out[0] > 0 ? a : c, out[0] > 0 ? c : a] : [out[1] > 0 ? b : d, out[1] > 0 ? d : b];
    lines.push(out[0] ? [[ends[0], b], [ends[1], b], [ends[1], d], [ends[0], d]] : [[a, ends[0]], [a, ends[1]], [c, ends[1]], [c, ends[0]]]);
    for (const { text, at: [x, y], side } of posts) {
      const [px, py] = add(scale([x, y], CELL), add(scale(side, 26), scale(out, 14)));
      texts.push({ text, x: px, y: py, size: PRINT_SIZE, turned: !side[0] });
      boxes.push({ x: px, y: py, w: 20, h: 20 });
    }
    const [nx, ny] = scale(name.at, CELL);
    texts.push({ text: name.text, x: nx, y: ny, size: PRINT_SIZE, turned: name.turned });
  }

  // The voltage each regulator makes, by its output, and each supply from the main plug.
  for (const { text, places } of voltages) write(text, places);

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
  // Two rows of pins are counted across, odd numbers down one and even down the other.
  const [names, doubleNames] = [HEADER_NAMES, DOUBLE_NAMES].map((all) => all.map(([most, list]) => [most, shuffle([...list])]));
  const given = new Set(); // no name twice, though a few are in both lists
  for (const part of chips.filter((other) => other.kind === 'header')) {
    const { columns: count, rows } = part;
    const upright = part.sides[0].out[0] !== 0;
    const [x0, y0, x1, y1] = edges(part);
    const [mx, my] = [(x0 + x1) / 2, (y0 + y1) / 2];
    const pins = new Set(allPins(part).map(String));
    // Its corners: the first and last pin of each row, and what they are numbered.
    for (const row of rows === 2 ? [0, 1] : [0]) {
      for (const last of [false, true]) {
        const [x, y] = upright ? [part.x0 + row * 2, last ? part.y1 : part.y0] : [last ? part.x1 : part.x0, part.y0 + row * 2];
        if (!pins.has(`${[x, y]}`)) continue;
        const number = `${last ? (count - 1) * rows + row + 1 : row + 1}`;
        const away = (upright ? 14 : 13 + (number.length > 1 ? 2 : 0)) * (last ? 1 : -1);
        write(number, [upright ? [x * CELL, y * CELL + away] : [x * CELL + away, y * CELL]]);
      }
    }
    const list = (rows === 2 ? doubleNames : names).find(([most]) => count <= most)[1];
    while (list.length && given.has(list[list.length - 1])) list.pop();
    const name = list.pop();
    given.add(name);
    for (const text of name ? [`${part.ref} ${name}`, part.ref] : [part.ref]) {
      const half = widthOfText(text) / 2;
      const places = upright
        ? [[mx, y0 - 25], [mx, y1 + 25], [mx, y0 - 21 - half, true], [mx, y1 + 21 + half, true], ...[2, 3].flatMap((k) => [[x1 + k * CELL, my, true], [x0 - k * CELL, my, true]])]
        : [[x0 - 21 - half, my], [x1 + 23 + half, my], ...[2, 3].flatMap((k) => [[mx, y0 - k * CELL], [mx, y1 + k * CELL]])];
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
    if (!['passive', 'power', 'port', 'slot', 'ribbon'].includes(part.kind) || part.row) continue;
    if (part.type === 'coil' || (part.numbered && part.type !== 'can')) continue; // done above, or on the part
    const [x0, y0, x1, y1] = edges(part);
    const [mx, my] = [(x0 + x1) / 2, (y0 + y1) / 2];
    const half = widthOfText(part.ref) / 2;
    if (hasBody(part) || HOUSED.has(part.type)) {
      // Clear of what stands out from its body: a port's tabs, a plug's housing, a slot's latch.
      const past = part.kind === 'port' || HOUSED.has(part.type) ? 9 : part.kind === 'slot' ? 5 : 0;
      const named = HOUSED.has(part.type) || part.kind === 'slot' || part.kind === 'ribbon'; // the name goes with the number
      const around = (long, out = past) => [[mx, y0 - CELL - out], [mx, y1 + CELL + out], [x1 + 8 + out + long, my], [x0 - 8 - out - long, my], [x1 + CELL + out, y0 + long, true], [x0 - CELL - out, y0 + long, true], [x1 + 8 + out + long, y0 + 4], [x1 + 8 + out + long, y1 - 4]];
      // (Its name may be a little further off, where a line runs close round it.)
      const full = widthOfText(`${part.ref} ${part.label}`) / 2;
      if (!named || !write(`${part.ref} ${part.label}`, [0, 1, 2].flatMap((k) => around(full, past + k * CELL)))) write(part.ref, around(half));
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

// The outline a part glows along when a pulse reaches it, in pixels.
export function outline(part) {
  const grow = hasBody(part) && part.x1 > part.x0 && part.y1 > part.y0 ? 0 : CELL * 0.6;
  return [part.x0 * CELL - grow, part.y0 * CELL - grow, (part.x1 - part.x0) * CELL + grow * 2, (part.y1 - part.y0) * CELL + grow * 2];
}
