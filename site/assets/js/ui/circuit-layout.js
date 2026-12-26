// The circuit board background's layout: planBoard() decides what is on the board and
// where, and ui/bg-circuit.js draws it and runs the data over it. Nothing here touches the
// page. (Split from bg-circuit.js on December 24, 2026, to keep each file under the
// publish check's size limit; what the boards are made of, the grid, the parts and the
// router, went to ui/circuit-parts.js on December 25, and the print and the kinds of board on
// December 26.)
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
//      spread out, and a reset button by an edge, on some with a power button beside it.
//      (An audio corner, on copper of its own, goes in beside the ports: audioCorner.
//      A control board's relays go on an edge before anything else but MKb<3: relayBank.)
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

import {
  CELL, FOLD_PITCH, FOLD_LOSS, FREE, PART, WIRE, KEEP, POUR, DIRS, random, useSeed, randInt, sign, add, scale, dot,
  same, turn90, shuffle, makeGrid, makeChip, ON_SUPPLY, isLogic, isNet, joins, makeBga, makePower, boxOf, makeArea,
  lengthOf, foldLine, makeHeader, makePassive, makeBulk, makeCrystal, centre, claimPart, spotIsFree, randomPart,
  makeRouter, claimTrace, layTrace, planBus, cellsOf, corners, makeAntenna, ANTENNA, numberParts, printBoard,
  KINDS, pickKind, EVERY, SPARE_NAMES, BIG_NAMES, SMALL_NAMES, BLOCK_NAMES,
} from './circuit-parts.js';

const HERO_SIZE = [20, 22]; // MKb<3's size in cells, never smaller (owner request, October 17, 2026)
const PART_CLEARANCE = 5; // cells between main parts, room for their traces
const NEIGHBOURS = 4; // neighbours each part is wired to, at most
const NET_REACH = 90; // cells: parts further apart are not wired together
const MINDED_STEPS = 9000; // A* expansions for all the slow lines of one connector (minded)
const LAYOUT_TRIES = 24; // layouts tried for one that is open round MKb<3 (planBoard)
const PHONE_TRIES = 8; // the same on a phone, before the power corner is let in
const PORT_LOOKS = 5; // how hard to look for room for all three connectors, then two, then one
const PORT_TRIES = 10; // of those, how many may go by for want of a connector on the edge
const TIGHT_TRIES = 16; // and for all of a control board's parts on a smaller desktop's screen (EVERY)
const NO_REGULATOR = 100; // how badly a control board without one counts, in missing parts: worth trying on for
const SMALL_TRIES = 4; // the same in a small window, where a layout costs as much and seldom has it all
const CARD_COLS = 80; // cells across from which a graphics card's end of the board can fit
const PORT_ROOM = 8000; // cells in view from which a board should have one: any laptop or tablet
const ROUTE_BUDGET = 1200000; // A* expansions per board, so a huge screen stays quick
// Pulse colours, stored by index: 0 rides teal paths, 1 violet ones, 2 power and control
// lines (toneColour).
export const COLORS = ['103, 220, 232', '185, 154, 255', '232, 180, 91'];
const VIOLET_SHARE = 0.32;
const CONTROLLER = 'PWM'; // the power corner's, named for how it switches the transistors
const BIG_PACKAGE = 7; // cells a side
// The ones that keep time by a crystal of their own beside them.
const CLOCKED = new Set(['PCH', 'SoC', 'SWITCH', 'BMC', 'NIC', 'FPGA', 'DSP', 'GPU', 'MCU', 'PHY', 'CLKGEN', 'HUB', 'RTC', 'CODEC']);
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
  DP: { pairs: 2, wide: 2, deep: 6, behind: 'D', thick: 2, chip: 'GPU' }, // DisplayPort, on a graphics card only
});
const PORT_WIDTH = 8; // cells along the edge, enough for four pairs
const PORTS_REST = Object.freeze([30, 34]); // what a network and a USB port take up with their chips: along the edge, and in from it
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
const SLOT_KEY = 6.5; // cells from the end of a PCIe slot to its notch: the short part is for power
const CARD_DEEP = 3; // and how far in from the edge a card's own gold contacts reach (cardEdge)
// The first three of those are the 12 V ones: from the ends of them (they are 3 px wide, 5 px
// apart, drawContacts in bg-circuit.js) to where their copper widens, in cells: u0, v0, u1, v1.
const SUPPLY_CONTACTS = Object.freeze([0.6, 0, 1.9, 2]);
// The memory round a graphics card's GPU (cardEdge): cells a side, and how many lines to each.
const VRAM = Object.freeze({ size: 6, lines: 5 });
// From that memory to a drive on the same card (planDrive), in cells: the solid copper round
// the drive, and past it room for the lines from the GPU to the rest of the board.
const DRIVE_ROOM = 7;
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
const CARD_FANS = ['FAN1', 'FAN2']; // a card has only its own
const COAX_NAMES = ['MAIN', 'AUX']; // a laptop's plugs for the antennas in its lid (radioGroup)
// The audio corner (audioCorner), in cells: a jack's width along the edge and its depth, from
// one jack to the next, and in from the edge where the capacitors' near pads, the sound chip
// and the gap in the copper behind it come. `lines`: where each jack's left and right are,
// `room`: from the jacks out to the gap's far side, `bridge`: the lines and copper over it.
const AUDIO = Object.freeze({ wide: 6, deep: 6, step: 8, lines: [1, 5], caps: 9, chip: 20, size: 8, gap: 31, room: 4, bridge: 5 });
const AUDIO_CAPS = ['100', '220']; // uF, on those capacitors
// A control board's relay channels (relayBank), in cells. Along the edge: how wide one is, from
// one to the next, and where in it its contacts' and its coil's lines run. In from the edge:
// its terminals' body, and where each part of it stands, up to the transistor's far pins.
const RELAY = Object.freeze({ wide: 8, pitch: 11, contacts: [1, 4, 7], coil: [2, 6], terminal: 5, body: [11, 21], guard: 25, tell: 29, driver: [33, 35], gate: 5, source: 7 });
const RELAY_POLES = Object.freeze(['nc', 'com', 'no']); // its contacts in order: closed at rest, shared, open at rest
const RELAY_CHIP = 9; // cells a side of the chip that runs them all
const ADDRESS = (42).toString(2); // what its address switches are set to, one each: 101010

// ---------- The board ----------

// The whole board in grid units for a cols x rows grid: parts (chips, headers,
// resistors), traces (each from a pin of `chip`; `end` is the part it reaches, if any;
// `via` says whether it ends in a via), copper pours and mounting holes. A `seed` (a whole
// number) makes it repeatable: the page uses the session's seed, so every page draws the
// same board (a new boot, a new seed, a new board). `view` is the window's share of the
// board in cells, where the processor goes. `kind`: the kind of board to make (KINDS) in place
// of a random one, for the tests. Exported for tests/bg-circuit.test.mjs.
export function planBoard(cols, rows, partCount, seed = null, view = null, kind = null) {
  useSeed(seed);
  try {
    // What kind of board it is comes first, from the seed alone, so that it stays the same
    // whatever size the window is.
    const picked = pickKind();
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
    // (On a smaller desktop's screen a control board has to have more, so it gets longer.)
    const inView = view ? view.cols * view.rows : cols * rows;
    const patience = view && inView < PORT_ROOM ? SMALL_TRIES : inView >= 15000 && inView < TWO_COLUMNS ? TIGHT_TRIES : PORT_TRIES;
    let kept = null;
    let best = 0;
    let fewest = 0; // parts missing from the one kept (EVERY)
    for (let attempt = 0; attempt < (phone ? PHONE_TRIES + 2 : LAYOUT_TRIES); attempt += 1) {
      const extras = !phone || attempt >= PHONE_TRIES;
      const cramped = attempt >= PORT_TRIES;
      const draft = layOut(cols, rows, partCount, view, { phone, extras, cramped, again: attempt > 0, kind: phone ? null : kind || picked });
      const { hero, open, ports, powered, missing } = draft.next().value;
      const worth = powered ? (open ? 2 : 0) + (ports ? 1 : 0) : 0;
      if (!kept || (hero && (worth > best || (worth === best && missing <= fewest)))) {
        kept = draft;
        fewest = missing;
        best = hero ? worth : 0;
      }
      if (best === 3 || (best === 2 && attempt >= patience && fewest < NO_REGULATOR) || (hero && phone && extras)) break;
    }
    return kept.next().value;
  } finally {
    useSeed(null);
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

// The same for the chips that run the ports: what comes in by a port gets somewhere. (And for a
// control board's GPU, which may have no port, only memory of its own: `linked`, graphicsUnit.)
const portsCutOff = ({ chips, traces }) => cutOff({ chips, traces }, chips.filter((part) => part.port || part.linked), new Set());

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
// `extras`: whether to give it a power corner and connectors on its edge; `cramped`: many
// layouts have failed, so what every board must have comes before what is nice; `again`: at
// least one has; `kind`: which kind of board it is (KINDS), null on a phone.
function* layOut(cols, rows, partCount, view, { phone, extras, cramped, again, kind }) {
  const set = KINDS[kind || 'desktop'];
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
  const notes = []; // printed by other parts, the same way
  const rails = []; // the voltages the regulators make, for their lights (railLights)
  const frames = []; // round the radio (radioGroup): the pads of its shield, and the vias between
  const bare = []; // boxes where no copper is poured: by an antenna, round a network port
  const cards = []; // where an M.2 card lies: its box, and the posts that hold it (laySlot)
  let regulatorNumber = 0;
  const wired = new Set(); // pins with a trace
  const suits = (name) => !kind || !set.without.includes(name);
  // A control board on a smaller desktop's screen has room for everything (EVERY), but only just:
  // what needs the most of it goes in first, and always in the same places.
  const tight = kind === 'control' && seenCols * seenRows >= 15000 && seenCols * seenRows < TWO_COLUMNS;
  // On the smallest of those, and on any where chance did not manage it: relays and power corner
  // share the short edge, the ports have the long one, and each thing goes right after the last.
  const small = tight && (seenCols * seenRows < 17500 || Math.min(seenCols, seenRows) < 93);
  const packed = tight && (again || small);
  const bigNames = shuffle(BIG_NAMES.filter(suits));
  const smallNames = shuffle(SMALL_NAMES.filter(suits));
  const blockNames = shuffle(BLOCK_NAMES.filter(suits));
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

  // Only the chip with that job may be a server's BMC: with no room for it (managementChip), an
  // ordinary one used to take the name, about once in a hundred tablets' boards.
  if (kind === 'server') claimName('BMC');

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

  // Is everything in front of a pin free, `far` cells out?
  function roomInFront(pin, out, far) {
    for (let k = 2; k <= far; k += 1) {
      const [x, y] = add(pin, scale(out, k));
      if (!grid.onBoard(x, y) || grid.get(x, y) !== FREE) return false;
    }
    return true;
  }

  // A row of status lights: pin to resistor, resistor to light, light to ground. Only
  // where there is room for two or more; true if they went in.
  function statusLights(part, run, out) {
    const clear = (pin) => roomInFront(pin, out, 12);
    if (run.filter((pin, i) => i % 2 === 0 && clear(pin)).length < 2) return false;
    let made = 0;
    for (let i = 0; i < run.length && made < 4; i += 2) {
      // The first of a row is the power light: always on.
      if (clear(run[i]) && lightOn(part, run[i], out, { hue: randInt(0, COLORS.length - 1), steady: made === 0 })) made += 1;
    }
    return made > 0;
  }

  // One light on a pin of a chip, behind its resistor; null if there is no room.
  function lightOn(part, pin, out, how) {
    const resistor = inline(part, pin, out, 3, 'res');
    return resistor && lightBehind(resistor, part, out, how);
  }
  function lightBehind(resistor, part, out, how) {
    const light = inline(resistor, farPad(resistor), out, 2, 'led');
    stub(light || resistor, farPad(light || resistor), out);
    if (!light) return null;
    resistor.light = light;
    return Object.assign(light, { driver: part }, how);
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
    // A graphics card's GPU draws more than anything else on any board, so where there is room
    // for them it has twice the phases, sharing the work.
    const many = set.card && seenCols * seenRows >= TWO_COLUMNS;
    // And as the GPU has its corner already (cardEdge), or a control board's relays a stretch of
    // an edge, this may stand anywhere along one, which takes more looking.
    const [each, along] = set.card ? [60, 1] : kind === 'control' ? [150, 1] : [12, 0.2];
    for (let tries = 0; tries < each * 10; tries += 1) {
      const phases = Math.max(2, (many ? randInt(6, 8) : big ? randInt(3, 4) : 3) - Math.floor(tries / each));
      const size = big && tries < 24 && random() < 0.4 ? 6 : 4; // coil, cells
      // Rows far enough apart for a controller line to turn out from between two transistors
      // and run down the lane.
      const pitch = size === 6 ? 9 : 8;
      // On a laptop's short board the bottom left is tried more often: it is harder to fit
      // beside the name plate, and at the top it leaves little edge for the connectors.
      const inShort = packed && tries < each * 3;
      const [right, bottom] = inShort ? [0, 0] : [[0, 0], [1, 0], [0, 1], [0, 1], [0, 1]][randInt(0, seenRows < 80 ? 4 : 2)];
      const level = inShort ? seenCols >= seenRows : random() < 0.6; // the current runs across the board, not down it
      const flow = level ? [right ? -1 : 1, 0] : [0, bottom ? -1 : 1];
      const lane = turn90(flow, sign());
      // Where things sit along u, from the connector's ground pins at 0.
      const front = 2;
      const cells = Math.max(5, phases + 1); // the controller: a pin for each phase
      const spread = Math.min(8, Math.ceil(((phases - 1) * (pitch - 2)) / 2) + 3); // room to fan out to the rows
      // Fuses, diodes or a shunt (INPUT_PARTS), where the board is long enough to have them
      // and still leave room for the rest of it.
      const lengthOf = (inputs) => inputs.reduce((n, type) => n + INPUT_PARTS[type] + 4, front);
      const whole = (inputs) => lengthOf(inputs) + spread + size + 21 + phases + cells;
      const inputs = shuffle([...INPUTS, ...(kind === 'control' && seenCols * seenRows >= 15000 ? [['fuse', 'diode', 'shunt']] : [])]).sort((a, b) => b.length - a.length)
        .find((list) => big && whole(list) <= (level ? seenCols : seenRows) * (tight ? 0.68 : 0.6)) || [];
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
      const inset = past + randInt(3, Math.max(3, Math.round((wide - past - (v1 - v0)) * along)));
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
      if (!controlled && big && tries < each * 3) continue;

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
      for (let tries = 0; tries < (alone || tight ? 600 : 160); tries += 1) {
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
      const made = shuffle([...RAILS]).slice(0, count).sort((a, b) => RAILS.indexOf(a) - RAILS.indexOf(b));
      rails.push(...made.filter((rail) => !rails.includes(rail)));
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
        voltages.push({ text: made[i], places: beside });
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
  // on the board's left or top edge, as on the back of a computer: `names`, or as many of
  // them as there is room for, from the first.
  // Behind each, in line, comes the part that stands between it and the board, then the
  // chip that runs it (PORTS), which is wired to the rest of the board like any other.
  // The lines between them run in pairs. HDMI's also go through a row of coupling
  // capacitors, two to a pair, close to the chip that sends the picture: they let the
  // signal by and hold back its steady voltage, which the screen must not get.
  // Several network ports have identical parts behind them, each with a PHY to turn what is on
  // the cable into data, and one chip that all of those share (portHub).
  // Worked out along u (in from the edge) and v (along it). Returns the edge: true for the
  // top, false for the left, null if none fit. `beside`: the edge a GPU's own port is on
  // already (graphicsUnit), in the same form: all of them go on one, as a real panel has them.
  function portRow(names, beside = null) {
    const roomy = Math.min(seenCols, seenRows) >= 80;
    for (let tries = 0; tries < 60 * PORT_LOOKS; tries += 1) {
      const top = beside === null ? random() < 0.5 : beside;
      const into = top ? [0, 1] : [1, 0];
      const back = scale(into, -1);
      const at = (u, v) => (top ? [v, u] : [u, v]);
      const [length, depth] = top ? [seenCols, seenRows] : [seenRows, seenCols];
      const count = Math.max(1, Math.min(names.length, 3 - Math.floor(tries / (20 * PORT_LOOKS))));
      const alike = {};
      const row = names.slice(0, count).map((name) => {
        if (alike[name]) return { ...alike[name] };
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
        alike[name] = {
          name, spec, pairs, first, size, shift, u1, u2, v2,
          // Along the edge, with room for the pins on the chip's two sides.
          from: Math.min(0, v2 - 2),
          to: Math.max(PORT_WIDTH, v2 + size + 2),
          end: u2 + size + 3,
        };
        return { ...alike[name] };
      });
      if (random() < 0.5) row.reverse();
      const several = row.filter(({ name }) => name === 'LAN').length > 1;
      const phys = [];
      const span = row.reduce((n, port) => n + port.to - port.from + 3, -3);
      if (span > length - 6 || row.some((port) => port.end > depth - 3)) continue;
      let v = packed ? 3 + Math.round(((tries % 100) / 99) * (length - span - 6)) : randInt(3, length - span - 3);
      for (const port of row) {
        port.v = v - port.from;
        v += port.to - port.from + 3;
      }
      if (!row.every((port) => {
        const box = boxOf([at(1, port.v + port.from), at(port.end, port.v + port.to)]);
        return spotIsFree(grid, box.x0, box.y0, box.x1, box.y1, 1);
      })) continue;
      // Where the chip that several network ports share goes: behind theirs, about in the
      // middle. With no room for it there are fewer ports: several with nothing to join them
      // up would make no sense.
      let hub = null;
      if (several && set.hub) {
        const lans = row.filter(({ name }) => name === 'LAN');
        const size = randInt(10, 11);
        const middle = (Math.min(...lans.map((port) => port.v + port.v2)) + Math.max(...lans.map((port) => port.v + port.v2 + port.size))) / 2;
        for (let k = 0; k < 6 && !hub; k += 1) {
          const [u, w] = [Math.max(...lans.map((port) => port.u2 + port.size)) + randInt(9, 12), Math.round(middle - size / 2) + (k ? randInt(-k, k) * 2 : 0)];
          const box = boxOf([at(u, w), at(u + size, w + size)]);
          if (box.x0 > 3 && box.y0 > 3 && box.x1 < seenCols - 4 && box.y1 < seenRows - 4 && spotIsFree(grid, box.x0, box.y0, box.x1, box.y1, 4)) hub = box;
        }
        if (!hub) continue;
      }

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
        const guard = guardPart(spec, [at(u1, v0 + first - 1), at(u1 + spec.thick, v0 + last + 1)], near, far, into);
        const [cx, cy] = at(u2, v0 + v2);
        const chip = makeChip(cx, cy, size, size, true);
        chip.port = port;
        const facing = pins(u2 - 1, first + shift);
        groundBetween(chip.sides.find(({ out }) => same(out, back)), facing);
        addPart(chip, claimName(several && name === 'LAN' ? 'PHY' : spec.chip));
        if (several && name === 'LAN') phys.push(chip);
        // No copper round a network port's jack and transformer: nothing on the board may pick
        // up what a long cable brings in.
        if (name === 'LAN') bare.push(boxOf([at(0, v0 - 2), at(u1 + spec.thick + 1, v0 + PORT_WIDTH + 2)]));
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
      if (hub) portHub(set.hub, hub, phys, into);
      return top;
    }
    return null;
  }

  // The part right behind a port, straight in line with its pairs (PORTS, `behind`).
  function guardPart(spec, corners, near, far, into) {
    const guard = {
      kind: 'soic', type: spec.behind === 'T' ? 'magnetics' : 'guard', through: true, fixed: true, ...boxOf(corners),
      sides: [{ out: scale(into, -1), pins: near }, { out: into, pins: far }], label: '',
    };
    addPart(guard, `${spec.behind}${(portParts[spec.behind] = (portParts[spec.behind] || 0) + 1)}`);
    guard.numbered = true;
    return guard;
  }

  // The chip that several network ports share (owner go, December 25, 2026): a router's
  // switch, which passes data from port to port, or the server's network controller. In
  // `box`, behind their PHYs, with a bundle from each. What comes in by a port gets to the
  // rest of the board through it.
  function portHub(name, { x0, y0, x1, y1 }, phys, into) {
    const along = into[0] ? 1 : 0; // the axis the ports stand along
    const each = phys.length > 2 ? 3 : 4; // lines to each
    const row = [...phys].sort((a, b) => centre(a)[along] - centre(b)[along]);
    const back = scale(into, -1);
    const hub = makeChip(x0, y0, x1 - x0, y1 - y0, true);
    addPart(hub, claimName(name));
    const facing = hub.sides.find(({ out }) => same(out, back)).pins;
    const first = Math.floor((facing.length - each * row.length) / 2);
    row.forEach((phy, i) => {
      const pins = phy.sides.find(({ out }) => same(out, into)).pins;
      const from = Math.max(0, Math.floor((pins.length - each) / 2));
      const ends = facing.slice(first + i * each, first + (i + 1) * each);
      const pairs = pins.slice(from, from + each).map((pin, k) => [pin, ends[k]]);
      // Lines go straight on for as long as they can, so the one that has to turn last goes
      // first and the rest nest inside it: the one furthest from the chip.
      const over = Math.sign(centre(hub)[along] - centre(phy)[along]);
      pairs.sort(([p], [q]) => (p[along] - q[along]) * over);
      if (wire(phy, pairs.map(([pin]) => pin), into, hub, pairs.map(([, pin]) => pin), back).length) phy.hub = hub;
    });
    hub.port = phys[0].port;
  }

  // The board's sound (owner go for the next stage, December 26, 2026; a desktop's, and a full
  // control board's since the same day): two jacks on the edge
  // the ports are on, as near those as there is room, each side of each jack through a big
  // round capacitor, which holds back a steady voltage no headphone should get, to the chip that
  // turns data into sound and back. What it hears is tiny, so real boards keep all of it on
  // copper of its own, with a gap right round it that the rest of the board's noise cannot
  // cross. One narrow bridge joins the two, and the chip's own data lines cross there and
  // nowhere else: a line over the gap itself would pick the noise straight up again.
  // u runs in from the edge and v along it, as in portRow. True if it fits.
  function audioCorner(top, near) {
    const into = top ? [0, 1] : [1, 0];
    const { wide, deep, step, lines, caps, chip: u2, size, gap, room, bridge } = AUDIO;
    const last = step + wide; // v of the second jack's far side
    const c0 = randInt(2, 4); // v of the chip
    const turned = random() < 0.5; // the same the other way round along the edge
    const length = top ? seenCols : seenRows;
    // Every place along the edge that is free, the one nearest the ports' middle first.
    const spots = [];
    for (let v0 = 4 + room; v0 <= length - last - room - 4; v0 += 1) {
      const at = (u, v) => (top ? [v0 + (turned ? last - v : v), u] : [u, v0 + (turned ? last - v : v)]);
      const box = boxOf([at(1, -room), at(gap + 2, last + room)]);
      if (box.x1 < seenCols - 3 && box.y1 < seenRows - 3 && spotIsFree(grid, box.x0, box.y0, box.x1, box.y1, 1)) spots.push({ at, off: Math.abs(v0 + last / 2 - near) });
    }
    if (!spots.length) return false;
    const [{ at }] = spots.sort((a, b) => a.off - b.off);
    const pins = (u, list) => list.map((v) => at(u, v));
    const chip = makeChip(...Object.values(boxOf([at(u2, c0), at(u2 + size, c0 + size)])).slice(0, 2), size, size, true);
    const facing = pins(u2 - 1, [1, 3, 5, 7].map((v) => c0 + v));
    groundBetween(chip.sides.find(({ out }) => same(out, scale(into, -1))), facing);
    // Its data lines are the first few pins of its far side, by the bridge's copper.
    const behind = chip.sides.find(({ out }) => same(out, into));
    behind.pins = pins(u2 + size + 1, Array.from({ length: bridge }, (_, i) => c0 + 1 + i));
    chip.way = behind;
    addPart(chip, claimName('CODEC'));
    let net = null;
    shuffle(['OUT', 'MIC']).forEach((name, i) => {
      const own = lines.map((v) => i * step + v);
      const jack = {
        kind: 'slot', type: 'jack', fixed: true, ...boxOf([at(0, i * step), at(deep, i * step + wide)]),
        sides: [{ out: into, pins: pins(deep + 1, own) }], label: '',
      };
      addPart(jack, name);
      chip.port = chip.port || jack;
      const pair = {
        kind: 'row', type: 'round', through: true, fixed: true, count: own.length, value: AUDIO_CAPS[randInt(0, AUDIO_CAPS.length - 1)],
        ...boxOf([at(caps + 1, own[0] - 1), at(caps + 3, own[1] + 1)]),
        sides: [{ out: scale(into, -1), pins: pins(caps, own) }, { out: into, pins: pins(caps + 4, own) }], label: '', numbered: true,
      };
      parts.push(pair);
      claimPart(grid, pair);
      const buses = [
        wireAcross(jack, jack.sides[0].pins, pair, pair.sides[0].pins, into),
        wireAcross(pair, pair.sides[1].pins, chip, facing.slice(i * 2, i * 2 + 2), into),
      ];
      net = net || buses[0];
      // What is played only goes out, and what a microphone hears only comes in.
      for (const trace of buses.flat()) Object.assign(trace, { net, toward: name === 'OUT' ? trace.chip : trace.end });
    });
    // The gap: down both sides and behind the chip, but for the bridge. Its data lines' own way
    // over is `open` until they are laid (crossed). The bridge's copper runs on past the gap,
    // so that the lines cannot turn across the front of it and cut it off.
    const over = c0 + bridge + 1; // v of the clear cell between the lines and that copper
    for (const [a, b] of [[-room, 1 - room], [last + room - 1, last + room]]) bare.push(boxOf([at(0, a), at(gap + 1, b)]));
    for (const [a, b] of [[2 - room, c0], [over + 4, last + room - 2]]) if (a <= b) bare.push(boxOf([at(gap, a), at(gap + 1, b)]));
    bare.push({ ...boxOf([at(gap, c0 + 1), at(gap + 1, over)]), open: true });
    hold(boxOf([at(gap - 1, over), at(gap + 6, over + 4)]));
    return true;
  }

  // A control board's outputs (owner go for the next stage, December 26, 2026): two to four
  // channels along an edge, every one the same, as on the real thing. In each a relay lets the
  // board's small voltage switch something big. From the edge in:
  //
  //   terminals  screws for the machine's own wires: NC is joined to COM while the relay
  //              rests, NO while it is on
  //   relay      a coil that pulls a contact over from one to the other. The two halves only
  //              meet as a magnet and a lever, so nothing on the machine's side can get in
  //   flyback    a diode across the coil's two lines: a coil fights being switched off, and
  //              this gives its current somewhere to go but through the transistor
  //   tell       a light behind its resistor, across the same two lines: lit while it is on
  //   driver     the transistor that lets the coil's current down to ground, told to by a line
  //              from the chip that runs all the channels (an MCU)
  //
  // There is no copper on the machine's side but its own wide lines, and nothing else goes
  // near them (`bare`). Beside the chip is a row of tiny switches that sets the board's address.
  // u runs in from the edge and v along it, as in portRow. Each line knows its relay and its
  // part in it (`relay`, `role`), for the current through it (makeAmbient). True if it fits.
  function relayBank() {
    const { wide, pitch, contacts, coil, terminal, body, guard, tell, driver, gate, source } = RELAY;
    const size = RELAY_CHIP;
    // (A smaller board keeps room for its power corner.)
    for (const count of seenCols * seenRows >= 17500 ? [4, 3, 2] : seenCols * seenRows >= 10000 ? [3, 2] : [2]) {
      const across = (count - 1) * pitch + wide;
      const c0 = Math.round((across - size) / 2); // v of the chip
      const row = c0 + size + 8; // v of the switches' near edge
      for (const gap of count > 2 ? [15, 10] : [10, 6]) { // for the lines to the chip to fan in
        const u1 = driver[1] + 1 + gap; // u of the chip's near pins
        for (const top of tight ? [seenRows > seenCols, seenRows <= seenCols] : shuffle([true, false])) {
          const length = top ? seenCols : seenRows;
          if (across > length * 0.62) continue;
          const spots = [];
          for (let v0 = 4; v0 + across <= length - 5; v0 += 1) {
            const at = (u, v) => (top ? [v0 + v, u] : [u, v0 + v]);
            const box = boxOf([at(1, -2), at(u1 + size + 4, Math.max(across + 2, row + 6))]);
            if (box.x1 < seenCols - 3 && box.y1 < seenRows - 3 && spotIsFree(grid, box.x0, box.y0, box.x1, box.y1, 1)) spots.push(at);
          }
          if (!spots.length) continue;
          // (On a smaller board as near one end of the edge as it can be, to leave the rest whole.)
          const at = packed ? spots[0] : spots[seenCols * seenRows >= 15000 && !tight ? randInt(0, spots.length - 1) : random() < 0.5 ? 0 : spots.length - 1];
          const into = top ? [0, 1] : [1, 0];
          const back = scale(into, -1);
          const chip = makeChip(...Object.values(boxOf([at(u1 + 1, c0), at(u1 + 1 + size, c0 + size)])).slice(0, 2), size, size, true);
          addPart(chip, claimName('MCU'));
          const channels = Array.from({ length: count }, (_, i) => {
            const pin = (u, v) => at(u, i * pitch + v);
            const both = (u) => coil.map((v) => pin(u, v)); // on the coil's two lines
            const part = (type, u0, v0, uEnd, vEnd, near, far) => {
              const made = makePower(type, [pin(u0, v0), pin(uEnd, vEnd)], [{ out: back, pins: near }, { out: into, pins: far }]);
              addPart(made);
              return made;
            };
            const screws = {
              kind: 'slot', type: 'terminal', fixed: true, ...boxOf([pin(0, 0), pin(terminal, wide)]),
              sides: [{ out: into, pins: contacts.map((v) => pin(terminal + 1, v)) }], label: '',
            };
            addPart(screws, `CH${i + 1}`);
            // Its name goes between its wide lines, where there is always room for it.
            notes.push({ text: screws.label, places: [[8, 2.5], [8, 5.5]].map(([u, v]) => scale(pin(u, v), CELL)) });
            const relay = part('relay', body[0], 0, body[1], wide, contacts.map((v) => pin(body[0] - 1, v)), both(body[1] + 1));
            const diode = part('flyback', guard, coil[0], guard, coil[1], both(guard - 1), both(guard + 1));
            const light = part('tell', tell, coil[0], tell, coil[1], both(tell - 1), both(tell + 1));
            // The light itself is by the switched line, its resistor by the supply.
            light.lamps = [{ type: 'led', hue: 2, driver: light, ...boxOf([pin(tell, coil[1] - 1), pin(tell, coil[1] - 1)]) }];
            const fet = part('driver', driver[0], gate, driver[1], source, [pin(driver[0] - 1, coil[1])], [pin(driver[1] + 1, gate), pin(driver[1] + 1, source)]);
            // A line straight in or out from one part to the next.
            const line = (from, a, to, b, role, more) => {
              const cells = cellsOf([a, b]);
              claimTrace(grid, cells);
              return Object.assign(addTrace(cells, from, to, !to), { relay: i, role }, more);
            };
            contacts.forEach((v, k) => line(relay, pin(body[0] - 1, v), screws, pin(terminal + 1, v), RELAY_POLES[k], { supply: RELAY_POLES[k] === 'com' }));
            // The way the coil's current goes, each stretch passing it on to the next: up from
            // the supply, through the coil and back out to the transistor, and to ground.
            const [plus, minus] = coil;
            const way = [
              line(light, pin(tell + 1, plus), null, pin(tell + 3, plus), 'supply', { supply: true }),
              line(light, pin(tell - 1, plus), diode, pin(guard + 1, plus), 'coil'),
              line(diode, pin(guard - 1, plus), relay, pin(body[1] + 1, plus), 'pull'),
              line(relay, pin(body[1] + 1, minus), diode, pin(guard - 1, minus), 'coil'),
              line(diode, pin(guard + 1, minus), light, pin(tell - 1, minus), 'coil'),
              line(light, pin(tell + 1, minus), fet, pin(driver[0] - 1, minus), 'coil'),
              line(fet, pin(driver[1] + 1, source), null, pin(driver[1] + 3, source), 'ground'),
            ];
            way.forEach((trace, k) => { trace.next = way[k + 1]; });
            return { screws, fet };
          });
          chip.port = channels[0].screws;
          // The chip's lines to the transistors, the middle ones first so that they nest.
          const first = c0 + 1 + Math.floor((size - 1 - (count * 2 - 1)) / 2);
          let net = null;
          for (const i of channels.map((_, k) => k).sort((a, b) => Math.abs(a - (count - 1) / 2) - Math.abs(b - (count - 1) / 2))) {
            const points = route(at(u1, first + i * 2), back, at(driver[1] + 1, i * pitch + gate), into, budget);
            if (!points) continue;
            claimTrace(grid, points);
            const trace = addTrace(points, chip, channels[i].fet, false);
            net = net || trace;
            Object.assign(trace, { relay: i, role: 'gate', net });
          }
          // The address switches: each joins its line to ground or leaves it open.
          const along = top ? [1, 0] : [0, 1]; // the way v runs
          const [near, far] = [row - 1, row + 4].map((v) => [...ADDRESS].map((_, k) => at(u1 + k * 2, v)));
          const dip = { kind: 'passive', type: 'dip', ...boxOf([at(u1 - 1, row), at(u1 + ADDRESS.length * 2 - 1, row + 3)]), sides: [{ out: scale(along, -1), pins: near }, { out: along, pins: far }], label: '', set: ADDRESS };
          addPart(dip, 'ADDR');
          const bus = wire(chip, near.map((_, k) => at(u1 + 3 + k, c0 + size + 1)), along, dip, near, scale(along, -1));
          for (const trace of bus) trace.flow = 'press';
          for (const pin of far) stub(dip, pin, along);
          bare.push(boxOf([at(0, -2), at(Math.round((body[0] + body[1]) / 2), across + 2)]));
          return true;
        }
      }
    }
    return false;
  }

  // Somewhere in view with room for a box w by h, `clear` cells from everything: by chance, or
  // where that finds none, wherever there is one. Null if there is not.
  function openSpot(w, h, clear) {
    const fits = (x, y) => spotIsFree(grid, x, y, x + w, y + h, clear);
    const [across, down] = [seenCols - w - 8, seenRows - h - 8];
    for (let tries = 0; tries < 60; tries += 1) {
      const [x, y] = [randInt(4, 4 + across), randInt(4, 4 + down)];
      if (fits(x, y)) return [x, y];
    }
    const from = randInt(0, across * down - 1);
    for (let k = 0; k < across * down; k += 1) {
      const n = (from + k) % (across * down);
      const [x, y] = [4 + (n % across), 4 + Math.floor(n / across)];
      if (fits(x, y)) return [x, y];
    }
    return null;
  }

  // Holds a place w by h by the left, top or right edge, for something that can only be wired once
  // there are chips to wire it to. Returns its cells, to be freed for that.
  function byEdge(w, h) {
    for (let tries = 0; tries < 200; tries += 1) {
      const edge = randInt(0, 2);
      const [x0, y0] = edge === 1 ? [randInt(3, seenCols - w - 4), 2] : [edge ? seenCols - w - 3 : 2, randInt(3, seenRows - h - 4)];
      if (spotIsFree(grid, x0, y0, x0 + w, y0 + h, 0)) return hold({ x0, y0, x1: x0 + w, y1: y0 + h });
    }
    return [];
  }

  // Keeps the free cells of a box for good: nothing else is laid there. Returns them.
  function hold({ x0, y0, x1, y1 }) {
    const cells = [];
    for (let x = x0; x <= x1; x += 1) for (let y = y0; y <= y1; y += 1) if (grid.get(x, y) === FREE) cells.push([x, y]);
    for (const [x, y] of cells) grid.set(x, y, KEEP);
    return cells;
  }

  // The radio (owner go, December 25, 2026), as one group, the way routers and laptops have
  // it. From the antenna in:
  //
  //   antenna   copper folded up and down at the board's edge, with no other copper near it
  //             (`printed`: a router); or a small round plug for the cable to one in the lid
  //             (a laptop)
  //   match     a small part in line, tuned so that no signal bounces back off the antenna
  //   radio     the chip that turns data into radio waves and back
  //   shield    a frame of solder pads round it all, for the metal can that keeps its noise
  //             in and everyone else's out; tied to ground by the vias between them. Lines
  //             only get through between its pads
  //   host      the chip whose data it carries, by a bus out of the back
  //
  // Two antennas where there is room, as most have now; on a small board one, and all of it
  // closer together. Worked out along u, in from the antennas, and v, across. True if it fits.
  function radioGroup(printed) {
    const big = seenCols * seenRows >= 15000;
    const front = printed ? ANTENNA.deep : 4; // where the antennas' pins are
    for (let tries = 0; tries < 300; tries += 1) {
      const chains = big && tries < 200 ? 2 : 1;
      const out = printed ? [[1, 0], [0, 1]][randInt(0, 1)] : DIRS[randInt(0, 3) * 2];
      const lane = printed ? [out[1], out[0]] : turn90(out, sign());
      const size = randInt(8, 9); // the host
      const shift = randInt(-2, 2);
      const radioAt = front + (big ? 12 : 10);
      const back = radioAt + 6 + (big ? 4 : 3); // the far side of the shield
      const hostAt = back + (big ? randInt(8, 9) : 6);
      const [near, wide] = [front + 3, big ? 13 : 11]; // its front side, and how far it goes either way
      const origin = printed
        ? scale(lane, randInt(wide + 3, (out[0] ? seenRows : seenCols) - wide - 3))
        : [randInt(3, seenCols - 3), randInt(3, seenRows - 3)];
      const at = (u, v) => add(origin, add(scale(out, u), scale(lane, v)));
      const side = chains === 2 ? 4 : 0; // how far off the middle the feeds are
      const reach = printed ? side + ANTENNA.long - ANTENNA.feed + 2 : side + 3; // and the antennas' far ends
      const start = printed ? 0 : 1;
      const clear = printed ? boxOf([at(0, chains === 2 ? -reach : -ANTENNA.feed - 2), at(front + 1, reach)]) : null;
      const boxes = [
        [clear || boxOf([at(start, -reach), at(front + 1, reach)]), 0],
        [boxOf([at(near - 1, -wide - 1), at(back + 1, wide + 1)]), 1],
        [boxOf([at(back + 2, -4 + shift), at(hostAt + size, size - 4 + shift)]), 2],
      ];
      if (boxes.some(([{ x0, y0, x1, y1 }, pad]) => x1 > seenCols - 3 || y1 > seenRows - 3 || !spotIsFree(grid, x0, y0, x1, y1, pad))) continue;

      const back2 = scale(out, -1);
      const corner = (u, v, long) => boxOf([at(u, v), at(u + long, v + long)]);
      const radioBox = corner(radioAt, -3, 6);
      const radio = makeChip(radioBox.x0, radioBox.y0, 6, 6, true);
      Object.assign(radio, { fixed: true, finished: true });
      const [facing, behind] = [back2, out].map((way) => radio.sides.find((one) => same(one.out, way)));
      const feeds = chains === 2 ? [-1, 1] : [1];
      feeds.forEach((way, i) => {
        const v = way * side;
        const antenna = printed
          ? makeAntenna((u, w) => at(u, v + way * (w - ANTENNA.feed)), out)
          : { kind: 'coax', type: 'coax', fixed: true, ...boxOf([at(front - 3, v - 1), at(front - 1, v + 1)]), sides: [{ out, pins: [at(front, v)] }], label: '' };
        addPart(antenna, printed ? '' : COAX_NAMES[i]);
        const match = {
          kind: 'row', type: 'match', through: true, fixed: true, count: 1, ...boxOf([at(front + 6, v), at(front + 6, v)]),
          sides: [{ out: back2, pins: [at(front + 5, v)] }, { out, pins: [at(front + 7, v)] }], label: '', numbered: true,
        };
        parts.push(match);
        claimPart(grid, match);
        if (!i) addPart(radio, 'RADIO');
        const feed = wireAcross(antenna, [at(front, v)], match, match.sides[0].pins, out);
        const rest = wireAcross(match, match.sides[1].pins, radio, [at(radioAt - 1, chains === 2 ? way * 2 : 0)], out);
        for (const trace of [...feed, ...rest]) trace.net = feed;
        if (!printed) return;
        const { points } = layTrace(grid, antenna.sides[0].pins[1], [out]);
        addTrace(points, antenna, null, true).ground = true;
      });
      // The host, on a straight bus out through the back of the shield.
      const hostBox = corner(hostAt, -4 + shift, size);
      const host = makeChip(hostBox.x0, hostBox.y0, size, size, true);
      const name = takeName(bigNames.filter((one) => ['SoC', 'MCU', 'WAFF-1'].includes(one)), size);
      addPart(host, name && claimName(name));
      host.port = radio;
      const lines = [-2, -1, 0, 1, 2];
      wireAcross(radio, lines.map((v) => at(radioAt + 7, v)), host, lines.map((v) => at(hostAt - 1, v + shift)), out);
      shield([near, -wide, back, wide], at);
      // Its crystal and capacitors, inside with it, and then the lid is on: nothing else goes
      // in there.
      const sides = shuffle(radio.sides.filter((one) => one !== facing && one !== behind));
      if (crystalNumber < crystals - 1) addCrystal(radio, [sides[0]]); // (the PCH's comes first)
      for (const one of sides) smallRow(radio, one, 'cap', { most: 4, least: 2 });
      hold(boxOf([at(near, -wide), at(back, wide)]));
      hold(boxes[0][0]);
      if (clear) bare.push(clear);
      return true;
    }
    return false;
  }

  // The pads of a shield, right round a box ([u0, v0, u1, v1]): each two cells long, a via in
  // each space between, and a wider space wherever a line goes through.
  function shield([u0, v0, u1, v1], at) {
    const pads = [];
    const vias = [];
    const edges = [[(k) => at(u0, k), v0, v1], [(k) => at(u1, k), v0, v1], [(k) => at(k, v0), u0, u1], [(k) => at(k, v1), u0, u1]];
    for (const [spot, from, to] of edges) {
      const cells = Array.from({ length: to - from + 1 }, (_, i) => from + i);
      const lines = cells.filter((k) => grid.get(...spot(k)) === WIRE);
      const step = 3; // a pad and the space after it
      for (let k = from; k < to; k += step) {
        const [a, b] = [k, Math.min(to, k + step - 1)];
        // Cut back from any line, and left out if there is next to nothing left of it.
        const free = [];
        let start = a;
        for (const line of lines.filter((one) => one > a - 1 && one < b + 1)) {
          free.push([start, line - 0.8]);
          start = line + 0.8;
        }
        free.push([start, b]);
        for (const [c, d] of free) if (d - c >= 0.9) pads.push([spot(c), spot(d)]);
        const middle = k + step - 0.5;
        if (middle < to && lines.every((line) => Math.abs(line - middle) > 1)) vias.push(spot(middle));
      }
      for (const k of cells) if (grid.get(...spot(k)) !== WIRE) grid.set(...spot(k), WIRE);
    }
    frames.push({ pads, vias, ...boxOf([at(u0, v0), at(u1, v1)]) });
  }

  // A server's management chip (owner go, December 25, 2026): a small computer of its own that
  // watches over the big one, on even while that is off. It has its own memory, a flash chip
  // with its software and a crystal, and it blinks one light slowly for as long as it is well.
  function managementChip() {
    const chip = memoryBus('BMC');
    if (!chip) return;
    flashChip(chip, 'FLASH', chip.sides);
    if (crystalNumber < crystals) addCrystal(chip);
    for (const side of shuffle([...chip.sides])) {
      const { out } = side;
      const pin = freeRuns(side).flat().find((one) => opens(one, out) && roomInFront(one, out, 12));
      const light = pin && lightOn(chip, pin, out, { hue: 0, beats: true });
      if (!light) continue;
      // Each beat goes straight on through the resistor, so the light keeps exact time.
      const lead = traces.find((trace) => trace.chip === chip && trace.end && trace.end.light === light);
      lead.next = traces.find((trace) => trace.end === light);
      lead.flow = 'beat';
      lead.next.flow = 'beat';
      const [x, y] = scale(centre(light), CELL);
      const beside = out[0] ? [[x, y - 10], [x, y + 10]] : [[x + 10, y, true], [x - 10, y, true]];
      notes.push({ text: 'BMC_HB', places: beside });
      return;
    }
  }

  // One light for each voltage a server's regulators make (owner go, December 25, 2026), in a
  // column by them: all lit means all is well. Each stands between two vias, from its supply
  // through its resistor and the light to ground.
  function railLights(near) {
    const count = Math.min(6, rails.length);
    if (count < 2) return;
    const [long, across] = [9, (count - 1) * 2];
    let best = null;
    for (let tries = 0; tries < 120; tries += 1) {
      const level = random() < 0.5;
      const [w, h] = level ? [long, across] : [across, long];
      const [x0, y0] = [randInt(4, seenCols - w - 7), randInt(4, seenRows - h - 7)];
      const d = Math.hypot(x0 + w / 2 - near[0], y0 + h / 2 - near[1]);
      if ((best && d >= best.d) || !spotIsFree(grid, x0, y0, x0 + w, y0 + h, 3)) continue;
      best = { d, x0, y0, out: level ? [1, 0] : [0, 1], lane: level ? [0, 1] : [1, 0] };
    }
    if (!best) return;
    const { x0, y0, out, lane } = best;
    const at = (u, v) => add([x0, y0], add(scale(out, u), scale(lane, v)));
    hold(boxOf([at(long + 1, 0), at(long + 3, across)])); // room for their names
    rails.slice(0, count).sort((a, b) => RAILS.indexOf(a) - RAILS.indexOf(b)).forEach((rail, i) => {
      const resistor = makePassive(at(1, i * 2), out, 'res');
      parts.push(resistor);
      claimPart(grid, resistor);
      const light = inline(resistor, farPad(resistor), out, 2, 'led');
      Object.assign(light, { hue: 0, steady: true });
      resistor.light = light;
      stub(resistor, resistor.sides[0].pins[0], scale(out, -1)).flow = 'press'; // up from the supply
      stub(light, farPad(light), out);
      const [x, y] = scale(at(long + 1, i * 2), CELL);
      notes.push({ text: rail, places: out[0] ? [[x + 6, y], [x - long * CELL - 26, y]] : [[x, y + 8, true], [x, y - long * CELL - 26, true]] });
    });
  }

  // Two digits that show how far the board has got with starting up (owner go, December 25,
  // 2026), as better desktop boards have, and industrial ones, which nobody may be near: by an edge, where they can be read, on two slow
  // lines from the chip that minds such things. (What they show: makeCodes in bg-circuit.js.)
  function codeDisplay() {
    const [w, h] = [6, 5];
    const spots = [];
    for (let tries = 0; tries < 300; tries += 1) {
      const [x0, y0] = [randInt(4, seenCols - w - 5), randInt(4, seenRows - h - 5)];
      if (spotIsFree(grid, x0, y0, x0 + w, y0 + h, 3)) spots.push({ x0, y0, off: Math.min(x0, y0, seenCols - x0 - w, seenRows - y0 - h) });
    }
    spots.sort((a, b) => a.off - b.off).slice(0, tight ? 60 : 12).some(({ x0, y0 }) => {
      const out = [0, y0 < seenRows / 2 ? 1 : -1]; // its pins on the side nearer the middle
      const y = out[1] > 0 ? y0 + h + 1 : y0 - 1;
      const pins = [[x0 + 2, y], [x0 + 4, y]];
      const digits = { kind: 'passive', type: 'digits', x0, y0, x1: x0 + w, y1: y0 + h, sides: [{ out, pins }], label: '' };
      addPart(digits, 'CODE');
      if (minded(digits, pins.map((pin) => ({ pin, out, flow: 'drive' })))) return true;
      return takeOff(digits);
    });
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
      for (let tries = 0; tries < 600; tries += 1) { // most are turned down at once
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

  function laySlot(host, { name, spec, at, out, lanes, reach, v0, near, far, card, jog }) {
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
      notch: at(near, v0), key: (spec.type === 'pcie' ? SLOT_KEY : 2.5) * CELL,
    };
    addPart(slot, name);
    host.port = host.port || slot;
    const { sent, got, net } = linkUp(host, slot, at, out, lanes, reach, jog);
    if (card) plugIn(slot, { at, out, sent, got, v0, long: spec.long, card, net });
    if (card) driveLight(slot, at, reach, v0, spec.long);
  }

  // The light by a drive that blinks as it works (owner go for the next stage, December 26,
  // 2026): an M.2 socket has a contact for one, which the drive itself switches. It leaves by
  // the end of the socket's row of contacts, whichever end has room, turns along the socket, and
  // its resistor and the light stand in line there.
  function driveLight(slot, at, reach, v0, long) {
    for (const [v, way] of [[v0 + long - 1, 1], [v0 + 1, -1]]) {
      const spot = (k) => at(reach - 2, v + k * way);
      const box = boxOf([at(reach - 3, v + way), at(reach - 1, v + 12 * way)]);
      const lead = [at(reach, v), at(reach - 1, v), spot(1), spot(2), spot(3)];
      if (box.x0 < 2 || box.y0 < 2 || box.x1 > seenCols - 2 || box.y1 > seenRows - 2 || !spotIsFree(grid, box.x0, box.y0, box.x1, box.y1, 0)) continue;
      if (lead.slice(0, 2).some((cell) => grid.get(...cell) !== FREE)) continue;
      const out = add(spot(1), scale(spot(0), -1));
      const resistor = makePassive(spot(3), out, 'res');
      parts.push(resistor);
      claimPart(grid, resistor);
      grid.set(...lead[0], PART);
      slot.sides[0].pins.push(lead[0]);
      claimTrace(grid, lead);
      addTrace(lead, slot, resistor, false);
      lightBehind(resistor, slot, out, { hue: 2 });
      const [x, y] = scale(spot(7), CELL);
      notes.push({ text: 'M2_ACT', places: [-10, 10, -18, 18].map((off) => (out[0] ? [x, y + off] : [x + off, y, true])) });
      return;
    }
  }

  // The pairs between a chip and a slot, or a card's own contacts: half of them each way, the
  // ones out through coupling capacitors by the chip that sends. `at`, `out`: as in planSlot.
  // `jog`: given, it is a link with none of them, as its sender is on another board and has
  // them there (planDrive), and it starts that many cells to one side of where it ends.
  function linkUp(host, slot, at, out, lanes, reach, jog = null) {
    const pins = (u, list) => list.map((v) => at(u, v));
    const half = lanes.length / 2;
    const [sent, got] = random() < 0.5 ? [lanes.slice(0, half), lanes.slice(half)] : [lanes.slice(half), lanes.slice(0, half)];
    const caps = jog === null ? couplingRow(at, 3, sent, out) : null;
    const start = (list) => pins(0, list.map((v) => v - (jog || 0)));
    const buses = [
      ...(caps ? [
        wirePairs(host, start(sent), caps, caps.sides[0].pins, out),
        wirePairs(caps, caps.sides[1].pins, slot, pins(reach, sent), out),
      ] : [wirePairs(host, start(sent), slot, pins(reach, sent), out)]),
      wirePairs(host, start(got), slot, pins(reach, got), out),
    ];
    const back = buses.length - 1;
    buses.forEach((bus, i) => bus.forEach((trace) => {
      trace.net = buses[0]; // one colour for all of the slot's
      trace.toward = i === back ? host : trace.end; // each pair only ever runs one way
      if (i === back) trace.lane += half; // so that what comes through the slot goes on on its own pairs
    }));
    return { sent, got, net: buses[0] };
  }

  // A GPU's memory (cardEdge, graphicsUnit): identical chips on the given sides of it, two to a
  // side if it is `full`, else one, all `gap` from its pins so that every line is as long as the
  // next. Each side: the way it faces, the way along it, and the corner it starts from.
  function memoryRound(gpu, sides, gap, full) {
    const size = gpu.x1 - gpu.x0;
    gpu.vram = [];
    let ring = null; // the first of its bundles: one colour for all of it
    for (const [out, across, corner] of sides) {
      const spot = (k, w) => add(corner, add(scale(out, k), scale(across, w)));
      for (const w of full ? [0, size - VRAM.size] : [randInt(0, size - VRAM.size)]) {
        const pins = (k) => Array.from({ length: VRAM.lines }, (_, i) => spot(k, w + 1 + i));
        const chip = {
          kind: 'soic', type: 'vram', fixed: true, ...boxOf([spot(gap + 2, w), spot(gap + 2 + VRAM.size, w + VRAM.size)]),
          sides: [{ out: scale(out, -1), pins: pins(gap + 1) }], label: '',
        };
        addPart(chip);
        // It is drawn right out over its pins (drawPart), so nothing may end by them either.
        for (const end of [w, w + VRAM.size]) grid.set(...spot(gap + 1, end), PART);
        gpu.vram.push(chip);
        const bus = wireAcross(gpu, pins(1), chip, pins(gap + 1), out);
        ring = ring || bus;
        for (const trace of bus) trace.net = ring;
      }
      if (full) smallRow(gpu, gpu.sides.find((side) => same(side.out, out)), 'cap', { most: 3, least: 2 });
    }
  }

  // The GPU of a control board (owner request, December 26, 2026: one on every board). A
  // machine's computer has one to see with its cameras or to draw the operator's screen. On two
  // sides it has memory of its own, as on a graphics card, and where an edge has room for it an
  // HDMI port, through the same parts as a card's. The rest of its pins are for the board. The
  // less room there is, the less of all that it gets, down to the bare chip. Returns the edge
  // its port is on, as portRow does, or null if it has none.
  function graphicsUnit() {
    const area = seenCols * seenRows;
    const plans = [
      ...(area >= TWO_COLUMNS ? [{ size: 14, full: true, screen: true }] : []),
      ...(area >= 15000 ? [{ size: 11, screen: true }] : []),
      { size: 11 },
    ];
    const spec = PORTS.HDMI;
    for (const { size, full = false, screen = false } of plans) {
      for (let tries = 0; tries < 400; tries += 1) {
        const top = tight ? seenCols >= seenRows : random() < 0.5; // (its relays have the other one)
        const [into, along] = top ? [[0, 1], [1, 0]] : [[1, 0], [0, 1]];
        const at = (u, v) => add(scale(into, u), scale(along, v));
        const [deep, wide] = top ? [seenRows, seenCols] : [seenCols, seenRows];
        const gap = randInt(6, 7); // from its pins to its memory's
        const far = size + gap + 2 + VRAM.size; // the memory's far side, from its own near one
        const up = random() < 0.5; // which side of it the second lot of memory is on
        const [low, high] = up ? [-1, far] : [size - far, size + 1]; // of all of it, along the edge
        // How far its port's lines step sideways, and where everything on their way stands.
        const step = screen ? randInt(-2, 2) : 0;
        const u1 = spec.deep + 5;
        const caps = u1 + 3 + Math.abs(step) + randInt(2, 3);
        const gu = screen ? caps + 6 : randInt(4, Math.max(4, deep - far - 5));
        const most = Math.max(4 - low, wide - high - 5);
        const gv = packed ? Math.min(most, 4 - low + (tries % 100)) : randInt(4 - low, most);
        if (gu + far > deep - 4 || gv + high > wide - 4) continue;
        const to = gv + randInt(3, size - 5); // the first of its pins for the port
        const from = to - step; // and where that line starts
        const v0 = from - (PORT_WIDTH - PAIR_PITCH) / 2; // the port
        const boxes = [boxOf([at(gu - 1, gv + low), at(gu + far, gv + high)]), ...(screen ? [boxOf([at(1, v0 - 1), at(gu, v0 + PORT_WIDTH + 1)])] : [])];
        if ((screen && (v0 < 3 || v0 + PORT_WIDTH > wide - 4)) || !boxes.every(({ x0, y0, x1, y1 }) => spotIsFree(grid, x0, y0, x1, y1, 1))) continue;
        // Its port shares the edge with the board's others (portRow), so it leaves them a clear
        // stretch of it, unless there is none to be had.
        if (screen && tries < 320) {
          const [from0, to0] = [Math.min(gv + low, v0) - 2, Math.max(gv + high, v0 + PORT_WIDTH) + 2];
          const clear = (v) => {
            const box = boxOf([at(1, v), at(PORTS_REST[1], v + PORTS_REST[0])]);
            return (v + PORTS_REST[0] < from0 || v > to0) && spotIsFree(grid, box.x0, box.y0, box.x1, box.y1, 1);
          };
          if (!Array.from({ length: Math.max(0, Math.ceil((wide - PORTS_REST[0] - 6) / 3)) }, (_, i) => 3 + i * 3).some(clear)) continue;
        }

        const body = boxOf([at(gu, gv), at(gu + size, gv + size)]);
        const gpu = makeChip(body.x0, body.y0, size, size, true);
        const pins = (u, near) => [at(u, near), at(u, near + PAIR_PITCH)];
        if (screen) groundBetween(gpu.sides.find((side) => same(side.out, scale(into, -1))), pins(gu - 1, to));
        addPart(gpu, 'GPU');
        if (screen) {
          const port = {
            kind: 'port', type: 'hdmi', fixed: true, ...boxOf([at(0, v0), at(spec.deep, v0 + PORT_WIDTH)]),
            sides: [{ out: into, pins: pins(spec.deep + 1, from) }], label: '',
          };
          addPart(port, 'HDMI');
          gpu.port = port;
          pictureOut(at, into, port, gpu, { spec, u1, caps, from, to, gu });
        }
        memoryRound(gpu, [[into, along, at(gu + size, gv)], up ? [along, into, at(gu, gv + size)] : [scale(along, -1), into, at(gu, gv)]], gap, full);
        gpu.linked = true; // it has to reach the board (portsCutOff)
        return screen ? top : null;
      }
    }
    const folded = memoryBus('GPU');
    if (folded) folded.linked = true;
    if (folded) return null;
    const alone = (x0, y0, size, clear) => {
      if (!spotIsFree(grid, x0, y0, x0 + size, y0 + size, clear)) return false;
      const gpu = makeChip(x0, y0, size, size, true);
      gpu.linked = true;
      addPart(gpu, 'GPU');
      return true;
    };
    for (let tries = 0; tries < 400; tries += 1) {
      const size = 9 - Math.floor(tries / 100);
      if (alone(randInt(4, seenCols - size - 5), randInt(4, seenRows - size - 5), size, 3)) return null;
    }
    // In a very small window chance may not find the last free spot, so look at every one.
    for (const size of [7, 6, 5]) {
      for (let y = 4; y < seenRows - size - 4; y += 1) for (let x = 4; x < seenCols - size - 4; x += 1) if (alone(x, y, size, 2)) return null;
    }
    return null;
  }

  // A picture's way from a GPU to a port on the edge: coupling capacitors, then the part that
  // takes the static off. `from`: v of the port's first pair, and `to` of the GPU's.
  function pictureOut(at, into, port, gpu, { spec, u1, caps, from, to, gu }) {
    const pins = (u, near) => [at(u, near), at(u, near + PAIR_PITCH)];
    const [near, away] = [pins(u1 - 1, from), pins(u1 + 3, from)];
    const guard = guardPart(spec, [at(u1, from - 1), at(u1 + 2, from + PAIR_PITCH + 1)], near, away, into);
    const coupling = couplingRow(at, caps, [to, to + PAIR_PITCH], into);
    const [before, after] = coupling.sides.map((side) => side.pins);
    let net = null;
    for (const [a, pinsA, b, pinsB] of [[port, port.sides[0].pins, guard, near], [guard, away, coupling, before], [coupling, after, gpu, pins(gu - 1, to)]]) {
      const bus = wirePairs(a, pinsA, b, pinsB, into);
      net = net || bus;
      for (const trace of bus) Object.assign(trace, { net, toward: a });
    }
  }

  // A graphics card's own end of the board (owner go for the next stage, December 25, 2026),
  // laid out as on a real one, all of it round one chip:
  //
  //   ports     two DisplayPorts and an HDMI port on one edge, each through the part that
  //             takes the static off, and coupling capacitors, straight to the GPU: a picture
  //             only ever goes out
  //   contacts  the gold ones that go in the slot, along the board's other edge, with no copper
  //             near them: a short part whose first three bring the 12 V supply in, onto
  //             copper of its own, the notch, and the pairs to and from the GPU right after it
  //   GPU       a big chip, though well short of MKb<3
  //   memory    identical chips on its other two sides, all as far from it as each other, so
  //             that every line is as long as the next, with capacitors between
  //   drive     on a full-size one, an M.2 drive past the memory (owner request, December 25,
  //             2026). Rare, but there is a real card with one: its GPU leaves the far lanes of
  //             the slot free, so the drive's pairs run straight from the contacts at that end,
  //             not from the GPU, and the board the card goes in has the capacitors for them
  //
  // The window's top and left are the only real edges of the board (see the row of vias), so
  // it takes both. `at`: u, in from the ports' edge, and v, in from the contacts'. A small
  // board has a smaller one of these, with fewer of each. Returns the ports' edge, as portRow
  // does, or null if there is no room.
  function cardEdge() {
    const wide = seenCols * seenRows >= 15000;
    for (let tries = 0; tries < 300; tries += 1) {
      const full = wide && tries < 200;
      const names = shuffle(full ? ['DP', 'DP', 'HDMI'] : ['DP', 'HDMI']);
      const [size, long] = full ? [14, SLOTS['PCIE X16'].long] : [11, 28];
      const top = random() < 0.5;
      const [into, along] = top ? [[0, 1], [1, 0]] : [[1, 0], [0, 1]];
      const at = (u, v) => add(scale(into, u), scale(along, v));
      const step = PORT_WIDTH + 3; // from port to port
      const row = (names.length - 1) * step + PORT_WIDTH; // all of them, along the edge
      const v0 = randInt(9, full ? 15 : 11); // the first one
      const gv = Math.round(v0 + (row - size) / 2) + randInt(-1, 1); // the GPU
      // Where each port's two pairs start, and the GPU's pins for them.
      const first = gv + 1 + (full ? 0 : randInt(0, 2));
      const from = names.map((_, i) => v0 + i * step + (PORT_WIDTH - PAIR_PITCH) / 2);
      const to = names.map((_, i) => first + i * 5);
      const jog = Math.max(...from.map((v, i) => Math.abs(v - to[i])));
      const u1 = Math.max(...names.map((name) => PORTS[name].deep)) + 5; // the parts behind them, in one row
      const caps = u1 + 3 + jog + randInt(2, 3);
      const gu = caps + 6;
      const reach = gv - 2 - CARD_DEEP; // from the GPU's pins to the contacts
      if (reach < 8) continue;
      const gap = randInt(6, 7); // from the GPU's pins to its memory's
      const far = size + gap + 2 + VRAM.size; // the memory's far side, from the GPU's near one
      const lane = gu + 1; // the first of the pairs between the GPU and the contacts
      const start = lane - 8; // the contacts' near end: the pairs come right after the notch
      const drive = full ? planDrive(at, along, gu + far + DRIVE_ROOM, start + long) : null;
      const boxes = [
        boxOf([at(1, v0 - 1), at(gu, v0 + row + 1)]),
        boxOf([at(start - 2, 0), at(start + long + 2, CARD_DEEP + 5)]),
        boxOf([at(gu - 1, CARD_DEEP + 1), at(gu + far, gv + far)]),
        ...(drive ? drive.boxes.map(([box]) => box) : []),
      ];
      if (boxes.some(({ x0, y0, x1, y1 }) => x1 > seenCols - 4 || y1 > seenRows - 4 || !spotIsFree(grid, x0, y0, x1, y1, 0))) continue;

      const body = boxOf([at(gu, gv), at(gu + size, gv + size)]);
      const gpu = makeChip(body.x0, body.y0, size, size, true);
      const sideTo = (out) => gpu.sides.find((side) => same(side.out, out));
      // Between the lines from the ports its pins are all ground (as in groundBetween).
      const lanes = to.flatMap((v) => [v, v + PAIR_PITCH]);
      const facing = sideTo(scale(into, -1));
      const used = lanes.map((v) => at(gu - 1, v));
      facing.pins = facing.pins.filter((pin) => used.some((one) => same(one, pin)) || dot(pin, along) < lanes[0] || dot(pin, along) > lanes[lanes.length - 1]);
      const link = [0, 2, 4, 6]; // the pairs to the contacts, from `lane` on
      groundBetween(sideTo(scale(along, -1)), link.map((w) => at(lane + w, gv - 1)));
      addPart(gpu, claimName('GPU'));

      let number = 0;
      names.forEach((name, i) => {
        const spec = PORTS[name];
        const v = v0 + i * step;
        const pins = (u, near) => [at(u, near), at(u, near + PAIR_PITCH)];
        const port = {
          kind: 'port', type: name.toLowerCase(), fixed: true, ...boxOf([at(0, v), at(spec.deep, v + PORT_WIDTH)]),
          sides: [{ out: into, pins: pins(spec.deep + 1, from[i]) }], label: '',
        };
        addPart(port, name === 'DP' ? `DP${(number += 1)}` : name);
        gpu.port = gpu.port || port;
        pictureOut(at, into, port, gpu, { spec, u1, caps, from: from[i], to: to[i], gu });
      });

      // The memory, on the two sides that face the rest of the board.
      memoryRound(gpu, [[into, along, at(gu + size, gv)], [along, into, at(gu, gv + size)]], gap, full);

      const edge = {
        kind: 'slot', type: 'edge', fixed: true, ...boxOf([at(start, 0), at(start + long, CARD_DEEP)]),
        sides: [{ out: along, pins: [...link.map((w) => at(lane + w, CARD_DEEP + 1)), ...(drive ? drive.lanes.map((w) => drive.at(0, w - drive.jog)) : []), at(start + 1, CARD_DEEP + 1)] }], label: '',
        notch: at(start, 0), key: SLOT_KEY * CELL,
      };
      addPart(edge, full ? 'PCIE X16' : 'PCIE X8');
      // Every contact is as long as the ones in use, so nothing may run across their ends.
      for (let u = start; u <= start + long; u += 1) grid.set(...at(u, CARD_DEEP + 1), PART);
      linkUp(gpu, edge, (k, w) => at(lane + w, gv - 1 - k), scale(along, -1), link, reach);
      if (drive) laySlot(edge, drive);
      // The supply. On a real card only the first three contacts on this side are 12 V, and
      // the fourth is ground, so its copper starts where those three end and stays well away
      // from the others (Alexis spotted it lying over all of them, December 25, 2026).
      const { area, neck, cover, pack } = makeArea((u, v) => at(start + u, CARD_DEEP + 1 + v));
      neck(...SUPPLY_CONTACTS, [[1, 0], [1, 1]]);
      cover(0, 2, 4, 4);
      const cells = cellsOf([[1, 0], [1, 2], [2, 3]].map(([u, v]) => at(start + u, CARD_DEEP + 1 + v)));
      claimTrace(grid, cells);
      const supply = addTrace(cells, edge, null, true);
      Object.assign(supply, { flow: 'drive', carries: 'power' });
      area.lines.push(supply);
      pack(0, 2, 4, 4, cells);
      addArea(area);
      voltages.push({ text: '12V', places: [6, 7, 8].flatMap((v) => [2, 1, 3, 4, 5].map((u) => [...scale(at(start + u, CARD_DEEP + v), CELL), false])) });
      bare.push(boxOf([at(start - 2, 0), at(start + long + 2, CARD_DEEP + 1)]));
      return top;
    }
    return null;
  }

  // Where a card's own drive goes (cardEdge), as planSlot has it for a chip's: its socket from
  // `v0` on along the contacts, the drive lying away from them. Here u runs in from the ends of
  // the contacts and v along them, and `end` is where they end: the drive has the last few, but
  // for the very last, a short one that tells the other board there is a card in (drawContacts).
  function planDrive(place, out, v0, end) {
    const spec = SLOTS['M.2'];
    const at = (u, v) => place(v, CARD_DEEP + 1 + u);
    const lanes = Array.from({ length: spec.pairs }, (_, i) => v0 + 2 + i * PAIR_PITCH);
    const jog = lanes[lanes.length - 1] - (end - 2);
    const reach = Math.max(8, jog + randInt(4, 5));
    const [near, far] = [reach + 1, reach + 1 + SLOT_DEEP];
    const lengths = CARDS.slice(0, random() < 0.6 ? 2 : 1);
    const card = { from: far + 1, to: far + 1 + lengths[lengths.length - 1][1], lengths };
    const boxes = [
      [boxOf([at(1, lanes[0] - Math.max(jog, 0) - 1), at(far, v0 + spec.long + PLATE_MARGIN)]), 0],
      [boxOf([at(card.from, v0 - PLATE_MARGIN), at(card.to + PLATE_MARGIN + 1, v0 + spec.long + PLATE_MARGIN)]), 0],
    ];
    return { name: 'M.2', spec, at, out, lanes, reach, v0, near, far, card, boxes, jog };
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
    for (let tries = 0; tries < (tight ? 200 : 60); tries += 1) {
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
  const ribbons = shuffle([...RIBBONS]);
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
      addPart(socket, ribbons.pop());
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

  // What goes on the edges besides the ports, on the ports' other edge if there is room there:
  // a laptop's ribbon cables, or the disks' sockets and the main power plug, up to `most`.
  function edgeConnectors(most, top) {
    const makers = kind === 'laptop' ? [ribbon, ribbon] : [
      (edge) => sataPorts(roomy && random() < 0.7 ? 2 : 1, edge) || (tight && sataPorts(1, edge)),
      ...(roomy && kind !== 'control' ? [mainPower] : []), // (a control board's supply comes in by its power corner)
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
    const chips = parts.filter((chip) => chip.kind === 'qfp' && joins(chip) && !chip.way && chip.label !== CONTROLLER && !(cpu && cpu.companions && cpu.companions.includes(chip)))
      .map((chip) => ({ chip, d: Math.hypot(centre(chip)[0] - middle[0], centre(chip)[1] - middle[1]) }))
      .filter(({ d }) => d < NET_REACH)
      .sort((a, b) => minder(b.chip) - minder(a.chip) || a.d - b.d).slice(0, 4);
    let left = lines;
    const effort = { left: MINDED_STEPS }; // a line with no way through is not worth a long look
    for (const { chip } of chips) {
      // The pin nearest the chip first, so that the next one's line can go round that one.
      const [cx, cy] = centre(chip);
      const off = ({ pin: [x, y] }) => Math.hypot(x - cx, y - cy);
      for (const { pin, out, flow, carries } of [...left].sort((a, b) => off(a) - off(b))) {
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
        addPart(fan, (set.card ? CARD_FANS : FAN_NAMES)[k]);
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
  // MKb<3's own memory has none: its look is settled. `named`: which chip it is, if that
  // matters. Returns the big chip, or null if there is no room.
  function memoryBus(named = null) {
    const roomy = seenCols * seenRows >= 15000 && !tight;
    const count = roomy ? randInt(5, 6) : 5; // lines
    const size = roomy ? randInt(8, 10) : randInt(7, 8); // the big chip
    const folds = roomy ? randInt(8, 10) : randInt(6, 7); // the folded stretch, cells
    const before = Math.floor((count - 1) / 2);
    const aside = (i) => i - before; // how far line i moves over to its lane
    const most = count - 1 - before;
    const long = folds + 4 + most * 2; // pin to pin
    const c0 = -1 - randInt(0, size - count - 1);
    const [v0, v1] = [Math.min(c0, -before - 1), Math.max(c0 + size, count + most)];
    for (let tries = 0; tries < (tight ? 1500 : 200); tries += 1) {
      const flow = DIRS[randInt(0, 3) * 2];
      const lane = turn90(flow, sign());
      const [w, h] = flow[0] ? [size + long + 6, v1 - v0] : [v1 - v0, size + long + 6];
      const [x0, y0] = [randInt(4, seenCols - w - 4), randInt(4, seenRows - h - 4)];
      if (x0 < 4 || y0 < 4 || !spotIsFree(grid, x0, y0, x0 + w, y0 + h, tight ? 2 : 3)) continue;
      const turn = add(flow, lane);
      const origin = add([turn[0] > 0 ? x0 : x0 + w, turn[1] > 0 ? y0 : y0 + h], add(scale(flow, size + 1), scale(lane, -v0)));
      const at = (u, v) => add(origin, add(scale(flow, u), scale(lane, v)));
      const chipIn = (a, b, quad) => {
        const box = boxOf([a, b]);
        return makeChip(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0, quad);
      };
      const host = chipIn(at(-1 - size, c0), at(-1, c0 + size), true);
      const name = named || takeName(bigNames.filter((one) => MEMORY_HOSTS.includes(one)), size);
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
      return host;
    }
    return null;
  }

  // The BIOS chip (owner request, December 24, 2026): a small flash memory close by the
  // PCH and wired to nothing else, by the four lines of its serial bus. Beside the PCH's
  // right side if it fits, toward the edge of the window, where the PCH has no one else
  // to talk to. A server's management chip has one too. `sides`: where it may go.
  function flashChip(pch, label, sides) {
    for (let tries = 0; tries < 40; tries += 1) {
      const side = (tries < 16 && sides.find(({ out }) => out[0] === 1)) || sides[randInt(0, sides.length - 1)];
      const { out } = side;
      const gap = randInt(6, 9);
      const [w, h] = out[0] ? [4, 5] : [5, 4];
      const x0 = out[0] ? (out[0] > 0 ? pch.x1 + gap : pch.x0 - gap - w) : randInt(pch.x0 - 1, pch.x1 - w + 1);
      const y0 = out[1] ? (out[1] > 0 ? pch.y1 + gap : pch.y0 - gap - h) : randInt(pch.y0 - 1, pch.y1 - h + 1);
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
      addPart(bios, label);
      wire(pch, run, out, bios, facing.pins, facing.out);
      return;
    }
  }

  // The coin cell that keeps the PCH's clock going while the power is off (owner request,
  // December 24, 2026): in a round holder within reach of it, one line to a pin of its
  // own and the other side to ground. Only placed where that line gets through.
  function coinCell(pch) {
    const size = 8;
    for (let tries = 0; tries < (tight ? 300 : 60); tries += 1) {
      const more = tries < 100 ? 0 : 14; // not beside it: a little further off then
      const x0 = randInt(pch.x0 - 22 - more, pch.x1 + 14 + more);
      const y0 = randInt(pch.y0 - 20 - more, pch.y1 + 10 + more);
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

  // The reset button (owner request, December 24, 2026): by an edge, where a finger gets to
  // it, one side to ground and the other to the chip that minds such things (minded). A
  // desktop's or a server's board has one to switch it on by as well, beside it along the
  // edge, for whoever works on it with no case round it (`both`; owner go for the next stage,
  // December 26, 2026).
  function buttons(both) {
    const size = 4;
    const push = (x0, y0, out, name) => {
      const middle = [x0 + size / 2, y0 + size / 2];
      const [line, ground] = [1, -1].map((way) => add(middle, scale(out, way * (size / 2 + 1))));
      const button = { kind: 'passive', type: 'button', ...boxOf([[x0, y0], [x0 + size, y0 + size]]), sides: [{ out, pins: [line] }, { out: scale(out, -1), pins: [ground] }], label: '' };
      addPart(button, name);
      if (!minded(button, [{ pin: line, out, flow: 'press' }])) return takeOff(button);
      stub(button, ground, scale(out, -1));
      return true;
    };
    for (let tries = 0, looks = 0; tries < (tight ? 600 : 200) && looks < (tight ? 40 : 14); tries += 1) {
      const pair = both && looks < 10;
      const span = pair ? size * 2 + 4 : size; // the two of them, with room between for a finger
      const edge = randInt(0, 2); // left, top, right
      const x0 = edge === 0 ? randInt(3, 6) : edge === 2 ? seenCols - size - randInt(4, 7) : randInt(4, seenCols - span - 5);
      const y0 = edge === 1 ? randInt(3, 6) : randInt(4, seenRows - span - 5);
      if (!spotIsFree(grid, x0, y0, x0 + (edge === 1 ? span : size), y0 + (edge === 1 ? size : span), 3)) continue;
      looks += 1;
      const out = [[1, 0], [0, 1], [-1, 0]][edge]; // in from the edge
      // The other one's place, and its way out, stay clear while this one's line goes in.
      const [x, y] = edge === 1 ? [x0 + size + 4, y0] : [x0, y0 + size + 4];
      const place = { x0: x - (edge === 2 ? 5 : 2), y0: y - 2, x1: x + size + (edge === 0 ? 5 : 2), y1: y + size + (edge === 1 ? 5 : 2) };
      const cells = pair ? hold(place) : [];
      const made = push(x0, y0, out, 'RST');
      for (const [cx, cy] of cells) grid.set(cx, cy, FREE);
      if (!made) continue;
      if (pair) push(x, y, out, 'PWR');
      return;
    }
  }

  // Takes the last part put on off again, where it turned out to have no way through.
  function takeOff(part) {
    parts.pop();
    for (let x = part.x0 - 2; x <= part.x1 + 2; x += 1) for (let y = part.y0 - 2; y <= part.y1 + 2; y += 1) grid.set(x, y, FREE);
    return false;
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
    const chips = group.filter((part) => !part.hero && !part.through && !part.onCard && !part.finished && (part.kind === 'qfp' || part.kind === 'soic'));
    const clocked = chips.filter((part) => CLOCKED.has(part.label)).sort((a, b) => (b.label === 'PCH') - (a.label === 'PCH'));
    for (const part of clocked) if (crystalNumber < crystals && !part.clock) addCrystal(part);
    for (const part of shuffle(chips.filter((chip) => chip.kind === 'qfp'))) {
      if (ledGroups > 0 && part.sides.some((side) => freeRuns(side).some((run) => run.length >= 3 && statusLights(part, run, side.out)))) ledGroups -= 1;
    }
    for (const part of chips) decouple(part);
    for (const part of group.filter((one) => !one.finished)) {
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
  let battery = null; // puts the coin cell in, where that has to wait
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
        flashChip(companion, 'BIOS', companion.sides.filter((side) => side.out[1] !== 1));
        addCrystal(companion, companion.sides.filter((side) => side.out[1] !== 1));
        if (tight) battery = () => coinCell(companion); // once the audio corner is in: it was in the way of that
        else if (!set.card) coinCell(companion);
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
  const room = seenCols * seenRows;
  const roomy = room >= 15000;
  if (extras) {
    // A graphics card's end of the board goes first: it can only be in the one corner. In a
    // small window the power corner may then have no room, and that one matters more.
    const first = set.card && !cramped && seenCols >= CARD_COLS && seenCols * seenRows >= PORT_ROOM;
    if (first) portsOnTop = cardEdge();
    // A control board's relays go before it as well: they need a whole stretch of one edge.
    if (kind === 'control') relayBank();
    if (!tight || packed) power = powerCorner();
    if (set.card && !first) portsOnTop = cardEdge();
    // Its GPU comes with a port of its own on a big one. (On a smaller one it goes in later.)
    const beside = kind === 'control' && seenCols * seenRows >= 15000 ? graphicsUnit() : null;
    const ports = parts.length;
    if (portsOnTop === null) portsOnTop = portRow(phone ? shuffle([...KINDS.desktop.ports]).slice(0, 1) : set.mixed ? shuffle([...set.ports]) : set.ports, beside);
    if (portsOnTop === null) portsOnTop = beside;
    if ((kind === 'desktop' || kind === 'control') && portsOnTop !== null && seenCols * seenRows >= 15000) {
      const row = parts.slice(ports).filter((part) => part.kind === 'port').map((part) => centre(part)[portsOnTop ? 0 : 1]);
      audioCorner(portsOnTop, row.reduce((sum, v) => sum + v, 0) / row.length);
    }
    if (tight) {
      edgeConnectors(1, portsOnTop);
      if (!packed) power = powerCorner();
      if (battery) battery();
    }
  }
  if (!phone) cornerHoles();
  if (!phone) alignmentMarks();
  for (const box of bare) if (!box.open) hold(box); // (after those: the ports may stand by a corner)
  // A router's network ports leave no need for slots, a laptop has none for tall cards, and a
  // card goes in one itself (its drive came with its contacts: cardEdge).
  const slots = () => {
    if (kind === 'router' || set.card) return;
    // Every other board has a drive, as nearly all real ones do (owner request, December 25,
    // 2026), and on a big one a slot for a card beside it, not always the same one. Slots
    // without a drive are only for a board with no room to lay one flat.
    // (Where it is tight, the shortest slot there is, and first of all beside the drive.)
    const pairs = roomy ? shuffle(['PCIE X16', 'PCIE X4', 'PCIE X1']).map((name) => [name, 'M.2']) : [];
    if (tight) {
      if (!expansion([['PCIE X1', 'M.2']], portsOnTop)) for (const name of ['M.2', 'PCIE X1']) expansion([[name]], portsOnTop);
      return;
    }
    expansion(kind === 'laptop' || (kind === 'control' && !roomy) ? [['M.2']] : [...pairs, ['M.2'], ...(roomy ? [['PCIE X4']] : []), ['PCIE X1']], portsOnTop);
  };
  const radio = kind === 'router' || kind === 'laptop' ? () => radioGroup(kind === 'router') : null;
  // What makes it the kind of board it is (KINDS). On a smaller one a radio comes before
  // anything else, and next the drive: they need the most room, and there is little of it.
  // (A server's drive waits for its regulators, which its row of lights is for.)
  if (!roomy && radio) radio();
  if (!roomy && !phone && kind !== 'server') slots();
  if (!roomy && kind === 'control') graphicsUnit(); // there is always room for some kind of GPU, seldom for a drive
  // (Servers and cards have theirs, and so has a control board whose GPU is the chip with it.)
  const memory = () => { if (kind !== 'server' && !set.card && !parts.some((part) => part.memory)) memoryBus(); };
  if (phone) repeatedBlock();
  const edges = kind !== 'router' && !set.card; // is there any use for more of them on the edges?
  const promised = tight ? [[13, 11], [11, 10]].map(([w, h]) => byEdge(w, h)) : []; // for the display and the button
  if (tight) {
    regulators(small ? 2 : 3, power || [0, 0]);
    slots();
    memory();
  }
  // The regulators go by the power corner, and on a big screen some more elsewhere. A
  // laptop's or tablet's board has room for two at most; a phone's has none to spare.
  if (!phone && !tight) regulators(roomy ? randInt(3, 4) : 2, power || [0, 0]);
  if (!phone && room >= TWO_COLUMNS) regulators(randInt(1, 3), [randInt(0, seenCols), randInt(0, seenRows)]);
  if (kind === 'server') railLights(power || [0, 0]);
  if (roomy && radio) radio();
  if (kind === 'server') managementChip();
  if (!phone && roomy && !tight) {
    if (kind === 'laptop') slots(); // its one, for the drive: not to be crowded out
    memory();
    repeatedBlock();
    if (kind !== 'laptop') slots(); // (tried again without one: `ports` below)
    if (edges) edgeConnectors(room >= TWO_COLUMNS ? 3 : 2, portsOnTop);
  } else if (!phone && !roomy) {
    // A smaller board has room for one or two of these, not the same ones every time.
    if (kind === 'server') slots();
    for (const make of shuffle([memory, repeatedBlock])) make();
    if (edges) edgeConnectors(1, portsOnTop);
  }
  // Pin headers on the edges, lying along them, most of them in two rows.
  // (A full control board always has one in view, a short one if need be: EVERY.)
  const connectors = randInt(...set.headers);
  const [across, down, looks] = kind === 'control' && roomy ? [seenCols, seenRows, 400] : [cols, rows, 40];
  for (let k = 0, made = 0; k < looks && made < connectors && (k < 40 || !made); k += 1) {
    const pinRows = random() < 0.7 ? 2 : 1;
    const count = k >= 40 ? (pinRows === 2 ? 5 : 8) : pinRows === 2 ? randInt(5, 14) : randInt(8, 16);
    const [span, deep] = [(count - 1) * 2, (pinRows - 1) * 2];
    const edge = randInt(0, 3);
    const vertical = edge >= 2;
    const x0 = vertical ? (edge === 2 ? 3 : across - 3 - deep) : randInt(4, across - span - 4);
    const y0 = vertical ? randInt(4, down - span - 4) : (edge === 0 ? 3 : down - 3 - deep);
    if (place(makeHeader(x0, y0, count, vertical, { rows: pinRows, key: count <= 10 ? randInt(0, count - 1) : -1 }), 2)) made += 1;
  }
  // Then the rest of the named chips, so that none is left out (EVERY).
  if (kind === 'control' && roomy) {
    for (const [names, sizes] of [[bigNames, [9, 8, 7]], [smallNames, [6, 5, 4]], [blockNames, [6, 5, 4]]]) {
      // The longest first, which only go on the larger packages.
      for (const name of [...names].sort((a, b) => b.length - a.length)) {
        const fits = sizes.filter((size) => name.length * 6 <= size * CELL - 14).map((size) => [size, PART_CLEARANCE]);
        [...fits, [fits[fits.length - 1][0], 3]].some(([size, clear]) => {
          const spot = openSpot(size, size, clear);
          if (spot) addPart(makeChip(...spot, size, size, true), claimName(name));
          return spot;
        });
      }
    }
  }
  // Big capacitors by a chip that draws a lot, before the last of the room is gone.
  if (kind === 'control' && roomy) shuffle(parts.filter((part) => part.kind === 'qfp' && !part.onCard && part.x1 - part.x0 >= BIG_PACKAGE)).some((part) => bank(part, 'bulk', 2, 9, 60));
  if (tight) {
    for (const [x, y] of promised.flat()) grid.set(x, y, FREE);
    codeDisplay();
    buttons(false);
  }
  // 2. Ordinary chips up to the board's count, then everything wired, then leftover pins.
  const chipCount = () => parts.filter(joins).length;
  for (let attempt = 0; attempt < partCount * 40 && chipCount() < partCount; attempt += 1) {
    const part = randomPart(grid, false, set.pinned);
    if (spotIsFree(grid, part.x0, part.y0, part.x1, part.y1, PART_CLEARANCE)) addPart(part);
  }
  // From a chip behind a port to one further in, so what comes in by the port has somewhere
  // to go: the nearest there is a way to.
  const inland = (part, tries, skip = null) => parts
    .filter((other) => other !== part && !(skip && skip.has(other)) && !other.port && !other.hero && other.kind !== 'header' && joins(other))
    .sort((a, b) => Math.hypot(centre(a)[0] - centre(part)[0], centre(a)[1] - centre(part)[1]) - Math.hypot(centre(b)[0] - centre(part)[0], centre(b)[1] - centre(part)[1]))
    .slice(0, tries).some((other) => connect(part, other, part.way ? [part.way] : true));
  // The sound chip goes before anything else: it has one way out, over its bridge, which any
  // other line could block. After it, nothing more crosses the gap (audioCorner).
  for (const part of parts.filter((other) => other.way)) {
    // To the big chip it works for; where only a line or two got through, to one more.
    const past = new Set(parts.filter((other) => other.kind !== 'qfp'));
    for (let k = 0; k < 3 && part.way.pins.filter((pin) => wired.has(keyOf(pin))).length < 3; k += 1) {
      inland(part, 16, past);
      for (const { chip, end } of traces) if (chip === part && end) past.add(end);
    }
    part.way.pins = part.way.pins.filter((pin) => wired.has(keyOf(pin)));
    for (const box of bare) if (box.open) hold(box);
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
    if (!set.card && !tight) buttons(kind === 'desktop' || kind === 'server');
    for (const plug of parts.filter((other) => other.minds)) minded(plug, plug.minds);
    if (kind === 'desktop' || (kind === 'control' && roomy && !tight)) codeDisplay();
    fanHeaders(Math.min(set.fans, room >= TWO_COLUMNS ? 3 : roomy ? 2 : 1));
  }
  // The chips behind the ports first (but the sound chip, which has gone already).
  for (const part of parts.filter((other) => (other.port || other.linked) && !other.hub && !other.way)) inland(part, 6);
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
  const relayed = parts.some((part) => part.type === 'relay');
  // A window this small never has room for relays, so it is no use trying again for them.
  const relayless = seenCols < 60 || Math.max(seenCols, seenRows) < 90;
  const cornered = parts.some((part) => part.label === CONTROLLER) && parts.filter((part) => part.type === 'fet').length > 2;
  const little = seenCols * seenRows < PORT_ROOM;
  // What a control board should have at this size and does not. On a laptop's screen there is
  // room for a few of them only; a regulator every computer's board has, so that one counts most.
  const needs = kind !== 'control' || little ? [] : roomy ? EVERY.slice(0, small ? -SPARE_NAMES : undefined) : room >= 10000 ? ['reg', 'USB', 'LAN', 'M.2', 'RST'] : ['reg'];
  const missing = needs.filter((what) => !parts.some((part) => [part.label, part.type, part.kind].includes(what) || part[what]))
    .reduce((sum, what) => sum + (what === 'reg' ? NO_REGULATOR : 1), 0)
    + (kind === 'control' && roomy && parts.filter((part) => part.type === 'reg').length < (small ? 2 : 3) ? 1 : 0);
  yield {
    missing,
    hero: Boolean(cpu && cpu.hero),
    // Every computer's and tablet's board should have a connector on its edge. (A big power
    // corner left no room for one on about one laptop board in sixty.) Not asked of a tall,
    // narrow window: one seldom fits there, and every layout tried costs time. The same goes
    // for a regulator, and for what makes it the kind of board it is. A full-size one but a
    // router's has its drive as well.
    ports: little ? kind !== 'control' || relayless || (relayed && (cornered || seenCols < 75)) : (parts.some((part) => part.kind === 'port') && parts.some((part) => part.type === 'reg')
      && (!radio || frames.length > 0) && (kind !== 'server' || (parts.some((part) => part.label === 'BMC') && (!roomy || parts.some((part) => part.label === 'FLASH'))))
      && (!set.card || seenCols < CARD_COLS || parts.some((part) => part.type === 'edge'))
      && (kind !== 'control' || (relayed && missing === 0 && parts.some((part) => part.label === 'GPU')))
      && (!roomy || kind === 'router' || (set.card && seenCols < CARD_COLS) || parts.some((part) => part.type === 'm2'))),
    // (The power corner goes in first on every other kind, so it only ever comes out short, or
    // not at all, on a card or beside a control board's relays. A small window seldom has room
    // for both, so there the relays come first, being what makes it that board, and the corner is
    // only looked for, a while, and in a narrow one not even that: `ports`. After PORT_TRIES, or
    // in one too small for relays, there is no use in waiting for either.)
    powered: kind === 'control' && little ? relayed || cramped || relayless : (kind !== 'control' && !set.card) || cornered,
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
    if ([...frames, ...bare].some((box) => x > box.x0 - 4 && x < box.x1 + 4 && y > box.y0 - 4 && y < box.y1 + 4)) continue; // no screw by a radio
    if (!isReserved(x, y, 3 + PLATE_MARGIN) && spotIsFree(grid, x - 2, y - 2, x + 2, y + 2, 1)) drill(x, y);
  }
  // Copper pour: every free point at least a cell clear of everything else, as one
  // sheet around the parts and traces; specks too small to read as copper stay bare.
  // Stitching vias sit on a regular grid inside it.
  // (A drive's chips and lines are on its own card, over the sheet: it runs on under them.)
  for (const { x0, y0, x1, y1 } of cards) for (let x = x0; x <= x1; x += 1) for (let y = y0; y <= y1; y += 1) grid.set(x, y, FREE);
  const inPour = new Uint8Array(grid.point.length);
  const isBare = (x, y) => bare.some((box) => x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1);
  const clear = (x, y) => {
    for (let dx = -1; dx <= 1; dx += 1) for (let dy = -1; dy <= 1; dy += 1) if (grid.get(x + dx, y + dy) !== FREE) return false;
    return true;
  };
  for (let x = 0; x <= cols; x += 1) for (let y = 0; y <= rows; y += 1) if (clear(x, y) && !isBare(x, y)) inPour[grid.at(x, y)] = 1;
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
  const print = printBoard(grid, { chips: own, traces, holes, vias: [...stitches, ...edgeVias], reserved, plate, voltages: [...voltages, ...notes], cards, suits, seen: [seenCols, seenRows] });
  return { kind, chips: kept, traces, pours, chamfers, stitches, edgeVias, areas, holes, fiducials, cards, frames, bare, print };
}

// How wide a trace's copper is, px. Only power runs wide: gold control lines are signals,
// and MKb<3's own gold lines keep the look they have always had.
function widthOf(trace) {
  if (trace.signal !== 'power' || trace.heroSide) return SIGNAL;
  const { chip, end } = trace;
  if (trace.role) return RELAY_POLES.includes(trace.role) ? COPPER.phase : COPPER.decoupling;
  if (chip.type === 'plug' || (chip.type === 'atx' && !trace.inside) || chip.type in INPUT_PARTS || (['can', 'reg'].includes(chip.type) && !end)) return COPPER.supply;
  if (chip.type === 'cell') return COPPER.battery;
  return chip.kind === 'power' ? COPPER.phase : COPPER.decoupling;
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
