// What the circuit board background's boards are made of: the grid they are laid out on, the
// parts, the copper, the router, what is printed on it, and the kinds of board there are.
// ui/circuit-layout.js puts a board together from these and ui/bg-circuit.js draws it. Nothing here touches the page. (Split from
// circuit-layout.js on December 25, 2026, to keep each file under the publish check's size
// limit; the print, the sizes and the kinds followed on December 26.)

export const CELL = 10; // grid pitch, px: trace spacing and pin pitch
const ROUTE_STEPS = 6000; // A* expansions per trace
const VIA_PITCH = 0.7; // cells between the vias packed into a copper area
// Lines folded to a length (foldLine, below), in cells: the space between one leg of the
// zigzag and the next, how much of each corner is cut off, and what a leg loses by that.
export const FOLD_PITCH = 0.6;
const FOLD_CUT = 0.2;
export const FOLD_LOSS = 2 * (2 - Math.SQRT2) * FOLD_CUT;

// What sits on a grid point.
export const FREE = 0;
export const PART = 1; // a part's body or pad
export const WIRE = 2; // a trace or via
export const KEEP = 3; // a pin's first cell, kept for that pin's own trace
export const POUR = 4; // copper pour or mounting hole

// 8 directions, clockwise from east.
export const DIRS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const dirIndex = ([dx, dy]) => DIRS.findIndex(([x, y]) => x === dx && y === dy);

// The board's randomness. planBoard() swaps in a seeded generator while it plans (useSeed), so
// a session's seed always gives the same board (page to page); otherwise Math.random.
export let random = Math.random;
export function useSeed(seed) {
  random = seed === null ? Math.random : seeded(seed);
}
export const rand = (min, max) => min + random() * (max - min);
export const randInt = (min, max) => Math.floor(rand(min, max + 1));
export const sign = () => (random() < 0.5 ? -1 : 1);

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
export const same = (a, b) => a[0] === b[0] && a[1] === b[1];
// An orthogonal direction turned 90 degrees one way (s = 1) or the other (s = -1).
export const turn90 = (d, s) => (s > 0 ? [-d[1], d[0]] : [d[1], -d[0]]);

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
export function makeGrid(cols, rows) {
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
export function makeChip(x0, y0, w, h, quad) {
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
const BODIED = new Set(['qfp', 'soic', 'bga', 'slot', 'ribbon', 'antenna', 'coax']);
export const hasBody = (part) => BODIED.has(part.kind) || part.kind === 'port' || ['crystal', 'button', 'bulk', 'digits', 'dip', 'buzzer', 'jumper'].includes(part.type) || (part.kind === 'power' && !HOUSED.has(part.type));
// The small parts that stand on a supply line, not on a signal.
export const ON_SUPPLY = new Set(['cap', 'bulk', 'bead']);

// Drawn with a housing round its pins, which nothing else may run or end under.
export const HOUSED = new Set(['plug', 'atx', 'fan']);

// Chips and connectors talk to each other over nets; the small parts and the power corner
// only hang off them. Data chains (makeTraffic) run on nets alone, everything else is a
// quiet line (makeAmbient). Exported for tests.
export const isLogic = (part) => part.kind !== 'passive' && part.kind !== 'power';
export const isNet = (trace) => Boolean(trace.end) && isLogic(trace.chip) && isLogic(trace.end);
// Some of them come with their wiring decided: the ports on the edge, the parts behind
// them, the slots and the BIOS chip (`fixed`). The rest are wired to whatever is near, and only those
// count as chips MKb<3's neighbours reach (shutIn).
export const joins = (part) => isLogic(part) && !part.fixed;

// The main processor: a large ball-grid package. Its balls sit under the body; the traces
// leave from fan-out points along its edges, as on a routed board.
export function makeBga(x0, y0, n) {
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
//   relay, flyback, tell, driver   a control board's channels (relayBank): a relay, the diode
//          and the light (with its resistor) that lie across its two coil lines, each line
//          running on through their pads, and the transistor that switches it
// and one more, by the PCH: `cell`, the coin cell that keeps its clock (coinCell).
export function makePower(type, corners, sides) {
  return { kind: 'power', type, ...boxOf(corners), sides, label: '' };
}

// An antenna made of the board's own copper (radioGroup in circuit-layout.js): a ribbon folded
// up and down along the edge, on two legs. One is fed by the radio, the other goes to ground.
// `at` turns u, in from the edge, and w, along it from the legs, into cells; `ribbon` is for
// drawing it, in cells.
export const ANTENNA = Object.freeze({ deep: 6, long: 8, feed: 2 }); // its pins' u, its length, its fed leg
export function makeAntenna(at, out) {
  const { deep, long, feed } = ANTENNA;
  const folds = [[deep, 0], [1, 0], [1, 4], [4, 4], [4, 6], [1, 6], [1, long], [4, long]];
  return {
    kind: 'antenna', type: 'antenna', fixed: true, ...boxOf([at(1, 0), at(deep - 1, long)]),
    sides: [{ out, pins: [at(deep, feed), at(deep, 0)] }], label: '',
    ribbon: [folds, [[deep, feed], [1, feed]]].map((line) => line.map(([u, w]) => at(u, w))),
  };
}

// The box between two opposite corners, given in any order.
export function boxOf([[ax, ay], [bx, by]]) {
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
export function makeArea(at) {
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
    // Joins it to something narrower: a strip from (u0, v0) to (u1, v1) exactly, right up to
    // that thing's own copper but not over it. `points`: the grid points in it.
    neck(u0, v0, u1, v1, points) {
      area.shapes.push([[u0, v0], [u1, v0], [u1, v1], [u0, v1]].map(([u, v]) => at(u, v)));
      for (const [u, v] of points) area.cells.push(at(u, v));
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
export const lengthOf = ({ path, points }) => (path || points).reduce((n, [x, y], i, all) => (i ? n + Math.hypot(x - all[i - 1][0], y - all[i - 1][1]) : 0), 0);

// Folds a line into a zigzag of square, corner-cut legs, to make it longer without moving
// its ends (owner request, December 24, 2026). Signals that travel side by side must land
// together, so on real boards the shorter lines of a fast bus are folded up until all are
// as long as the longest. `from`: the cell on it where the first leg stands, on a stretch
// that runs along `dir`; `levels`: how far out to the side (`out`) each leg goes, in turn,
// ending back at 0. The folds are finer than the grid, so they are a `path` of the trace's
// own, in cells, for drawing it and for the data on it: `points` stays the plain line it
// was routed as, and whoever folds it must hold the cells the folds lie over.
export function foldLine(trace, from, dir, out, levels) {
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

// Through-hole header pins, two cells apart, in one row or two. A single row's traces can
// leave from either side of it, each pin still wired once; each of two rows has its own side.
// Two rows are what most real boards have (owner request, December 25, 2026). `key`: a pin
// left out of the second row, so that a plug only goes on one way round.
export function makeHeader(x0, y0, count, vertical, { rows = 1, key = -1 } = {}) {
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
//   crystal  a chip's clock source (makeCrystal, makeTube), with a solid body
//   button   the reset button (resetButton), with a solid body too
//   fan      a fan's plug, four pins in a housing (fanHeaders)
//   digits   two seven-segment digits, for the board's boot codes (codeDisplay)
//   dip      a control board's row of tiny switches, its address (relayBank)
//   buzzer   a round one, with the hole the sound comes out of (buzzer)
//   jumper   three pins and the cap that joins two of them (clearJumper)
// Those that stand side by side with one label for all of them share a list, `row`.
// This one sits between `near` and `far`, two cells apart along `out`.
export function makePassive(near, out, type = 'res') {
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
export function makeBulk(near, out) {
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
export function makeCrystal([p, q], out, gap) {
  const x = Math.min(p[0], q[0]);
  const y = Math.min(p[1], q[1]);
  const can = out[0]
    ? makeChip(out[0] > 0 ? x + gap + 1 : x - gap - 3, y - 1, 2, 3, false)
    : makeChip(x - 1, out[1] > 0 ? y + gap + 1 : y - gap - 3, 3, 2, false);
  return { ...can, kind: 'passive', type: 'crystal' };
}

// The kind a clock that shows the time runs on: a thin metal tube lying flat, on two legs. It
// swings 32,768 times a second, which is 2 to the 15th, so halved fifteen times it is a second.
export function makeTube(pair, out, gap) {
  const [near, far] = [gap + 1, gap + 5].map((k) => scale(out, k));
  return {
    kind: 'passive', type: 'crystal', tube: true, ...boxOf([add(pair[0], near), add(pair[1], far)]),
    sides: [{ out: scale(out, -1), pins: pair.map((pin) => add(pin, scale(out, gap))) }], label: '',
  };
}

export const allPins = (part) => [...new Set(part.sides.flatMap((side) => side.pins))];
export const centre = (part) => [(part.x0 + part.x1) / 2, (part.y0 + part.y1) / 2];

// Marks a part on the grid: its body (and body cells, so no diagonal cuts a corner), its
// pads, and each pin's first cell kept for that pin.
export function claimPart(grid, part) {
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
  // And the jumper by the outline printed round its pins.
  if (part.type === 'jumper') for (let x = part.x0 - 1; x <= part.x1 + 1; x += 1) for (let y = part.y0 - 1; y <= part.y1 + 1; y += 1) claim(x, y);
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
export function spotIsFree(grid, x0, y0, x1, y1, pad) {
  for (let x = x0 - pad; x <= x1 + pad; x += 1) {
    for (let y = y0 - pad; y <= y1 + pad; y += 1) {
      if (!grid.onBoard(x, y) || grid.get(x, y) !== FREE) return false;
    }
  }
  return true;
}

// A random main or gap-filling part, placed at a random spot (not yet checked). `pinned`: the
// share of the main ones that are pin headers.
export function randomPart(grid, small, pinned = 0.18) {
  const roll = random();
  if (!small && roll < pinned) {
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
export function makeRouter(grid) {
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
export function claimTrace(grid, points) {
  for (let i = 1; i < points.length; i += 1) {
    const [x, y] = points[i - 1];
    const [nx, ny] = points[i];
    if (nx !== x && ny !== y) grid.cross(x, y, nx, ny);
    if (grid.get(nx, ny) !== PART) grid.set(nx, ny, WIRE);
  }
}

// Lays a trace along planned steps from a pin, stopping one step short of anything in
// the way (its own pin's kept cell is fine), or after its first step off the board.
export function layTrace(grid, start, steps) {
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
export function planBus(starts, out) {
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
export function cellsOf(points) {
  return points.flatMap(([x, y], i) => {
    if (!i) return [[x, y]];
    const [px, py] = points[i - 1];
    const steps = Math.max(Math.abs(x - px), Math.abs(y - py));
    return Array.from({ length: steps }, (_, k) => [px + ((x - px) / steps) * (k + 1), py + ((y - py) / steps) * (k + 1)]);
  });
}

// Drops the points where a trace runs straight on, leaving only its corners.
export function corners(points) {
  return points.filter((point, i) => {
    if (i === 0 || i === points.length - 1) return true;
    const [ax, ay] = points[i - 1];
    const [bx, by] = points[i + 1];
    return (point[0] - ax) !== (bx - point[0]) || (point[1] - ay) !== (by - point[1]);
  });
}

// The outline a part glows along when a pulse reaches it, in pixels.
export function outline(part) {
  // A graphics card's memory has no legs: its contacts are under it, so its body reaches out
  // over the points where its lines end.
  if (part.type === 'vram') {
    const [{ out: [dx, dy] }] = part.sides;
    const box = boxOf([[part.x0 + Math.min(0, dx), part.y0 + Math.min(0, dy)], [part.x1 + Math.max(0, dx), part.y1 + Math.max(0, dy)]]);
    return [box.x0 * CELL, box.y0 * CELL, (box.x1 - box.x0) * CELL, (box.y1 - box.y0) * CELL];
  }
  const grow = hasBody(part) && part.x1 > part.x0 && part.y1 > part.y0 ? 0 : CELL * 0.6;
  return [part.x0 * CELL - grow, part.y0 * CELL - grow, (part.x1 - part.x0) * CELL + grow * 2, (part.y1 - part.y0) * CELL + grow * 2];
}

// ---------- What they measure, and what is printed on them ----------

// Copper widths, px (owner request, December 24, 2026). On real boards the copper that
// carries the current is 3 to 10 times as wide as a signal line; ours was all one width.
export const SIGNAL = 1.2;
export const COPPER = Object.freeze({
  battery: 2, // the coin cell's line
  decoupling: 2.6, // to and from the capacitors
  supply: 4.5, // the power connector's lines, and each phase's way down to the power plane
  phase: 8, // transistor to coil to capacitor, where the most current runs
});
export const COIL_VALUES = ['R22', 'R33', 'R47', '1R0']; // printed on the power corner's coils (0.22 uH and so on)
export const CAN_VALUES = ['330', '470', '560', '820']; // and on its can capacitors, uF
export const FUSE_VALUES = ['10A', '15A', '20A']; // on the fuses behind the power connector
export const SHUNT_VALUES = ['R002', 'R003', 'R005']; // and on the strip that measures the current, ohms
// What may stand between the power connector and the phases, in the order real boards have
// it, each with its body's length in cells along the current (powerCorner):
//   fuse   one on each line
//   diode  one on each line, so power plugged in backwards goes nowhere
//   shunt  one metal strip across all the lines, to measure the current by
export const INPUT_PARTS = Object.freeze({ fuse: 3, diode: 3, shunt: 2 });
export const INPUTS = Object.freeze([['fuse', 'diode'], ['fuse', 'shunt'], ['fuse'], ['shunt']]);
// The voltage regulators (regulators): what is printed on their coils, and the supply each
// one makes, highest first, as a board brings them up.
export const REGULATOR_COILS = ['1R5', '2R2', '3R3', '4R7'];
export const RAILS = ['5V', '3V3', '2V5', '1V8', '1V2', '1V05'];
export const REGULATOR_PITCH = 9; // cells from one to the next in their column
export const REGULATOR_LONG = 21; // cells from its chip to the last via of its capacitors
export const TWO_COLUMNS = 25000; // cells in view from which a board has a second lot of them
export const FOLD_LEAST = 1.5; // the least difference in length worth folding a line for
export const LANE_FOLD = 0.7; // how far a memory line folds to either side, at most, in its lane two cells wide
export const MEMORY_HOSTS = ['SoC', 'FPGA', 'DSP', 'BMC', 'MCU']; // chips that have memory of their own beside them
export const SERIES_SHARE = 0.6; // of the buses between chips with room for one: a row of series resistors
export const BEADS = [2, 5]; // chips on a board with a ferrite bead on their supply
// The board's own name plate, once a board. All invented. 4226 is a date code, week 42 of
// 2026; the serial number is new on every boot. The owner approved the wording (December 24, 2026).
export const PLATE = Object.freeze({ name: 'WAFF-MB1', revision: 'REV 4.2', date: '4226', cols: 13, rows: 5 });
// Where it goes, in cells from the window's left and bottom edges (owner request, December
// 24, 2026: always the bottom left). The bottom is just above where minimized shells wait
// as title bars (taskSlot in ui/terminal-ui.js: up to 38 px).
export const PLATE_AT = Object.freeze({ left: 3, bottom: 5 });
// Kept free round it, in cells. The copper stops a cell short of any wire or part, so it
// takes two for the plate to lie on solid copper with some to spare all round (owner
// report, December 24, 2026: it hung over the copper's edge).
export const PLATE_MARGIN = 2;

// The connectors along the board's edge (portRow), in the order real boards wire them:
// from the plug through a part right behind it, then on to the chip that runs it.
//   pairs    data pairs (wirePairs), `wide` where there is room (Ethernet's four, HDMI's
//            four; a slower port has two)
//   deep     its body, in cells from the edge, to about the scale of MKb<3
//   behind   D: a protection array, which takes the static off whatever is plugged in;
//            T: the transformer that keeps the network cable apart from the board
//   chip     the chip that runs it
export const PORTS = Object.freeze({
  USB: { pairs: 2, wide: 2, deep: 6, behind: 'D', thick: 2, chip: 'HUB' },
  HDMI: { pairs: 2, wide: 4, deep: 5, behind: 'D', thick: 2, chip: 'GPU' },
  LAN: { pairs: 2, wide: 4, deep: 7, behind: 'T', thick: 3, chip: 'NIC' },
  DP: { pairs: 2, wide: 2, deep: 6, behind: 'D', thick: 2, chip: 'GPU' }, // DisplayPort, on a graphics card only
});
export const PORT_WIDTH = 8; // cells along the edge, enough for four pairs
export const PORTS_REST = Object.freeze([30, 34]); // what a network and a USB port take up with their chips: along the edge, and in from it
export const PAIR_PITCH = 2; // cells from one pair to the next: well over three times the gap inside one

// The slots cards plug into (expansion; owner request, December 25, 2026): how long each one
// is, in cells, and how many data pairs run to it, half of them out to the card and half
// back. (A long slot wired for only four of its lanes is common on real boards.)
export const SLOTS = Object.freeze({
  'PCIE X16': { type: 'pcie', long: 44, pairs: 4 },
  'PCIE X4': { type: 'pcie', long: 20, pairs: 4 },
  'PCIE X1': { type: 'pcie', long: 12, pairs: 2 },
  'M.2': { type: 'm2', long: 11, pairs: 4 },
});
export const SLOT_DEEP = 3; // cells across a slot
export const SLOT_KEY = 6.5; // cells from the end of a PCIe slot to its notch: the short part is for power
export const CARD_DEEP = 3; // and how far in from the edge a card's own gold contacts reach (cardEdge)
// The first three of those are the 12 V ones: from the ends of them (they are 3 px wide, 5 px
// apart, drawContacts in bg-circuit.js) to where their copper widens, in cells: u0, v0, u1, v1.
export const SUPPLY_CONTACTS = Object.freeze([0.6, 0, 1.9, 2]);
// The memory round a graphics card's GPU (cardEdge): cells a side, and how many lines to each.
export const VRAM = Object.freeze({ size: 6, lines: 5 });
// From that memory to a drive on the same card (planDrive), in cells: the solid copper round
// the drive, and past it room for the lines from the GPU to the rest of the board.
export const DRIVE_ROOM = 7;
export const SLOT_HOSTS = ['SoC', 'FPGA', 'WAFF-1']; // chips that run them, if one of these names is left
// The cards an M.2 socket takes, by how far off the post is that holds the far end down: the
// name says how wide and how long the card is, in millimetres (22 by 30, 22 by 42, 22 by 80),
// at 2 mm to a cell. There is always a drive in it (plugIn; owner request, December 25, 2026:
// an empty one looked odd), the shorter kind 42% of the time where either of the first two
// would fit. The last is the full-sized one most desktop drives are, and the only one from a
// whole 1080p screen up (FULL_DRIVES; owner requests, December 27, 2026: "maybe two m.2s and
// have them more full sized", then "make sure the 2k m.2s are also full sized and that the 1k
// is also full sized we don't want the short sized m.2s"). An ordinary 1080p browser window
// shows about 18,000 cells: a full-sized drive there left one board in fifteen with no drive at
// all and took about a second longer to lay out, so it keeps the shorter ones, as smaller do.
export const CARDS = Object.freeze([['2230', 15], ['2242', 21], ['2280', 40]]);
export const FULL_DRIVES = 19000; // cells in view from which a board's drives are full-sized (a whole 1080p screen has 20,736)
export const CARD_PAIRS = 45000; // and from which each one past the first comes with a card slot (a 4K screen's, at up to 125%)
// How many drives a board has at most, by the cells in view: [from, drives] (owner request,
// December 27, 2026: "3 m.2's in the 4k version comfortably ... if it fits in 2k that would be
// awesome as well and 1k can have 2 or 1 depending what fits comfortably", as the owner's own
// desktop has three). The first goes in with the slots, the others once the parts that need a
// place of their own are in (moreDrives), and where they crowd out anything a board always has
// (EVERY) another layout is tried. Measured on desktop windows, all full-sized from 1440p up:
// three every time at 4K and at 1440p; on a whole 1080p screen one, and two on about one board
// in thirty; in an ordinary 1080p window two of the shorter ones on about one in twenty, and one
// on the rest. A board from 1440p up without all three is laid out again.
export const DRIVES = Object.freeze([[TWO_COLUMNS, 3], [15000, 2]]);
export const DRIVE = 'WAFF-SSD 42GB'; // printed on it; invented, like the name plate
export const RIBBONS = ['LCD', 'CAM', 'KBD']; // what a ribbon cable goes to (ribbon)
// The main power plug (mainPower), pin by pin along its inner row: the supplies, each on a
// copper area of its own, and between them the line that switches the supply on (PS_ON) and
// the one that says it is steady (PWR_OK). The other row is all ground.
export const MAIN_PINS = 12;
export const MAIN_RAILS = Object.freeze([['3V3', 0, 3], ['5V', 6, 8], ['12V', 9, 11]]);
export const FAN_NAMES = ['CPU_FAN', 'SYS_FAN1', 'SYS_FAN2']; // the fan by MKb<3 first
export const CARD_FANS = ['FAN1', 'FAN2']; // a card has only its own
export const COAX_NAMES = ['MAIN', 'AUX']; // a laptop's plugs for the antennas in its lid (radioGroup)
// The audio corner (audioCorner), in cells: a jack's width along the edge and its depth, from
// one jack to the next, and in from the edge where the capacitors' near pads, the sound chip
// and the gap in the copper behind it come. `lines`: where each jack's left and right are,
// `room`: from the jacks out to the gap's far side, `bridge`: the lines and copper over it.
export const AUDIO = Object.freeze({ wide: 6, deep: 6, step: 8, lines: [1, 5], caps: 9, chip: 20, size: 8, gap: 31, room: 4, bridge: 5 });
export const AUDIO_CAPS = ['100', '220']; // uF, on those capacitors
// A control board's relay channels (relayBank), in cells. Along the edge: how wide one is, from
// one to the next, and where in it its contacts' and its coil's lines run. In from the edge:
// its terminals' body, and where each part of it stands, up to the transistor's far pins.
export const RELAY = Object.freeze({ wide: 8, pitch: 11, contacts: [1, 4, 7], coil: [2, 6], terminal: 5, body: [11, 21], guard: 25, tell: 29, driver: [33, 35], gate: 5, source: 7 });
export const RELAY_POLES = Object.freeze(['nc', 'com', 'no']); // its contacts in order: closed at rest, shared, open at rest
export const RELAY_CHIP = 9; // cells a side of the chip that runs them all
export const ADDRESS = (42).toString(2); // what its address switches are set to, one each: 101010

// ---------- The nets ----------

const OPEN_REACH = 4;
// The parts beside MKb<3 (its memory and bridge) that reach too little of the board
// without going through MKb<3, each with what it does reach: { part, reached }.
export function shutIn({ chips, traces }) {
  const hero = chips.find((part) => part.hero);
  if (!hero || !hero.companions) return [];
  return cutOff({ chips, traces }, hero.companions, new Set([hero, ...hero.companions]));
}

// The same for the chips that run the ports: what comes in by a port gets somewhere. (And for a
// control board's GPU, which may have no port, only memory of its own: `linked`, graphicsUnit.)
export const portsCutOff = ({ chips, traces }) => cutOff({ chips, traces }, chips.filter((part) => part.port || part.linked), new Set());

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

// MKb<3's wires (owner requests, October 15, 2026), by the side of the chip they leave
// from: left always violet, top always teal, bottom always gold copper carrying only gold
// (power) data, and the right a mix of all three, line by line in turn. The left and top
// lines carry data in their own colour; the gold lines carry power.
export function heroColours(hero, traces) {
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

// ---------- The print ----------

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

// Part numbers, as every real board has them: a letter for what the part is, and a number
// counted left to right in bands down the board, so neighbours have close numbers. Chips
// named by number (U12) take theirs from here too.
const LETTERS = Object.freeze({
  res: 'R', series: 'R', shunt: 'R', cap: 'C', coupling: 'C', round: 'C', can: 'C', bulk: 'C', coil: 'L', bead: 'FB', fuse: 'F', led: 'D', diode: 'D', guard: 'D',
  relay: 'K', flyback: 'D', tell: 'D', driver: 'Q', dip: 'SW', buzzer: 'BZ', jumper: 'JP',
  match: 'L', antenna: 'ANT', coax: 'J', digits: 'DS', crystal: 'Y', button: 'SW', plug: 'J', atx: 'J', fan: 'J', fet: 'Q', reg: 'U', cell: 'BT', magnetics: 'T',
});
const BAND = 12; // cells
export function numberParts(parts) {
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
export function printBoard(grid, { chips, traces, holes, vias, reserved, plate, voltages, cards, suits, seen }) {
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
  // Does the window's edge cut through this box? The top and left are the board's own edges.
  // It runs on past the right and bottom, where text may stand (a bigger window shows it), but
  // not across the line. (`seen` is in whole cells: the last may only be half in view.)
  const cutOff = (x, y, w, h) => [[x, w], [y, h]].some(([at, size], i) => at - size / 2 < 2 || (at + size / 2 > (seen[i] - 1) * CELL && at - size / 2 < seen[i] * CELL));
  // Prints `text` at the first clear one of `places`, each [x, y, turned].
  function write(text, places, size = PRINT_SIZE) {
    const long = widthOfText(text, size);
    const spots = places
      .map(([x, y, turned = false]) => ({ x, y, turned, w: turned ? size : long, h: turned ? long : size }))
      .filter(({ x, y, w, h }) => !cutOff(x, y, w, h) && clear(x, y, w, h));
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
  // (Not a GPU's memory: its body reaches out over where they would go.)
  const drawn = chips.filter((part) => part.kind === 'qfp' || (part.kind === 'soic' && part.type !== 'vram') || part.type === 'coil' || part.type === 'reg');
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
  const [names, doubleNames] = [HEADER_NAMES, DOUBLE_NAMES].map((all) => all.map(([most, list]) => [most, shuffle(list.filter(suits))]));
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
    if (!['passive', 'power', 'port', 'slot', 'ribbon', 'antenna', 'coax'].includes(part.kind) || part.row) continue;
    if (part.type === 'coil' || (part.numbered && part.type !== 'can')) continue; // done above, or on the part
    const [x0, y0, x1, y1] = edges(part);
    const [mx, my] = [(x0 + x1) / 2, (y0 + y1) / 2];
    const half = widthOfText(part.ref) / 2;
    if (hasBody(part) || HOUSED.has(part.type)) {
      // Clear of what stands out from its body: a port's tabs, a plug's housing, a slot's latch.
      const past = part.kind === 'port' || HOUSED.has(part.type) ? 9 : part.kind === 'slot' ? 5 : part.type === 'flyback' ? 4 : part.type === 'jumper' ? 5 : 0;
      const named = HOUSED.has(part.type) || (['slot', 'ribbon', 'coax'].includes(part.kind) && part.type !== 'terminal') || ['digits', 'dip', 'jumper'].includes(part.type); // the name goes with the number
      const around = (long, out = past) => [[mx, y0 - CELL - out], [mx, y1 + CELL + out], [x1 + 8 + out + long, my], [x0 - 8 - out - long, my], [x1 + CELL + out, y0 + long, true], [x0 - CELL - out, y0 + long, true], [x1 + 8 + out + long, y0 + 4], [x1 + 8 + out + long, y1 - 4]];
      // (Its name may be a little further off, where a line runs close round it.)
      const full = widthOfText(`${part.ref} ${part.label}`) / 2;
      if (named && write(`${part.ref} ${part.label}`, [0, 1, 2].flatMap((k) => around(full, past + k * CELL)))) continue;
      write(part.ref, part.type === 'buzzer' ? [0, 1].flatMap((k) => around(half, k * CELL)) : around(half));
      // The jumper's name is worth having even apart from its number: it says what it does.
      if (part.type === 'jumper') write(part.label, [0, 1, 2].flatMap((k) => around(widthOfText(part.label) / 2, past + k * CELL)));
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

// ---------- The kinds of board ----------

// Quad chips' names, each used once a board; after that they are numbered like the rest
// (U12). Ten of them came with the board review (owner request, December 24, 2026): chips
// real boards carry that this one never named (SIO is the super I/O, BMC the remote
// management controller, CPLD the power-up sequencer). As on real boards, the work-horses
// take the large packages, the helpers the small ones, and only chips that boards carry
// several of make up the repeated block.
export const BIG_NAMES = ['SoC', 'NIC', 'FPGA', 'WAFF-1', 'DSP', 'GPU', 'MCU', 'SIO', 'BMC'];
// The kinds of board (owner go, December 25, 2026): each boot picks one (SHARES), so that only
// parts that really occur together share a board. MKb<3, its memory, its PCH and the power
// corner are on all of them, by their own rules. A phone's board has room for no more than it
// always had, and is of no kind.
//   ports    along the edge (portRow), the first of them first where there is no room for all;
//            `mixed`: in any order
//   hub      the chip that several network ports share (portHub)
//   without  names of chips and of pin headers that kind of board has no use for
//   headers  rows of pins by the edges, least and most, and `pinned`, the share of the other
//            parts that are pin headers: a laptop is too thin for them
//   fans     how many plugs for them, at most
//   card     a card that plugs into another board (cardEdge): gold contacts on one edge in
//            place of slots, no coin cell and no reset button, as the board it goes in has those
export const KINDS = Object.freeze({
  desktop: { ports: ['USB', 'HDMI', 'LAN'], mixed: true, without: ['BMC'], headers: [1, 3], pinned: 0.18, fans: 3 },
  laptop: { ports: ['USB', 'HDMI'], mixed: true, without: ['BMC', 'FPGA', 'NIC'], headers: [0, 0], pinned: 0, fans: 1 },
  server: { ports: ['LAN', 'LAN', 'USB'], hub: 'NIC', without: ['CODEC', 'GPU', 'DSP', 'LPT', 'AUDIO', 'F_AUDIO'], headers: [1, 3], pinned: 0.18, fans: 3 },
  router: { ports: ['LAN', 'LAN', 'LAN'], hub: 'SWITCH', without: ['CODEC', 'GPU', 'SIO', 'BMC', 'NIC', 'LPT', 'AUDIO', 'F_AUDIO', 'FPANEL', 'USB2', 'USB3'], headers: [1, 2], pinned: 0.12, fans: 0 },
  // (Owner go for the next stage, December 25, 2026.)
  graphics: { ports: ['HDMI'], card: true, without: ['BMC', 'SIO', 'NIC', 'FPGA', 'SoC', 'DSP', 'TPM', 'HSM', 'CODEC', 'RTC', 'EMMC', 'PHY', 'HUB', 'LPT', 'AUDIO', 'F_AUDIO', 'FPANEL', 'USB2', 'USB3', 'COM1', 'COM2'], headers: [0, 1], pinned: 0.06, fans: 2 },
  // The computer in a machine's control cabinet, which switches motors and lamps (relayBank).
  // (Owner go for the next stage, December 26, 2026.) It has no fan: dust would kill it, and no
  // PC's main power plug: its 24 volts come in by the power corner. Its GPU
  // is always the one graphicsUnit lays, so no other chip may take the name.
  control: { ports: ['LAN', 'USB'], mixed: true, without: ['BMC', 'GPU', 'CODEC', 'LPT', 'AUDIO', 'F_AUDIO', 'USB3'], headers: [1, 2], pinned: 0.18, fans: 0 },
});
export const BOARD_KINDS = Object.freeze(Object.keys(KINDS));
// What a control board has every time on a desktop's screen, by its label, its type or what is so of it
// (owner request, December 26, 2026: "every component to always spawn so the board looks very
// natural", with exceptions for smaller screens). An industrial board really can have all of
// these. planBoard lays another one out where any of them found no room.
export const EVERY = Object.freeze([
  'HDMI', 'USB', 'LAN', 'GPU', 'HUB', 'NIC', 'MCU', 'ADDR', 'relay', 'PWM', 'fuse', 'diode', 'shunt', 'reg', 'CR2032', 'BIOS', 'RST', 'CODE',
  'm2', 'pcie', 'SATA1', 'HBA', 'OUT', 'MIC', 'CODEC', 'header', 'SoC', 'FPGA', 'WAFF-1', 'SIO',
  'memory', 'bulk', 'TPM', 'ROM', 'HSM', 'PMIC', 'EMMC', 'CLKGEN', 'CPLD', 'RTC',
  'beats',
  'buzzer', 'jumper', 'tube', 'PHY', 'ADC', 'RETIMER', 'DSP', // (but on the smallest, which may do without these)
]);
export const SPARE_NAMES = 7; // how many of them those are
// How often each comes up. Every time a control board (owner request, December 26, 2026: "it
// looks too good"), an exception to the 42% rule. The other kinds still work and are tested, and
// any of them comes back by giving it a share here; it was desktop 0.42 and the rest evenly.
const SHARES = Object.freeze({ control: 1 });
export function pickKind() {
  let roll = random();
  for (const [kind, share] of Object.entries(SHARES)) {
    roll -= share;
    if (roll < 0) return kind;
  }
  return 'control';
}
// The kind of board a seed gives, for the tests.
export function kindOf(seed) {
  useSeed(seed);
  try { return pickKind(); } finally { useSeed(null); }
}
export const SMALL_NAMES = ['TPM', 'ROM', 'HSM', 'PMIC', 'CODEC', 'EMMC', 'CLKGEN', 'CPLD', 'RTC'];
export const BLOCK_NAMES = ['PHY', 'HUB', 'ADC', 'RETIMER'];

// Where the page leaves a desktop's board in view, in cells, for a window this big: down each
// margin beside the modules, from under where its shells stand when the page has loaded
// (sideLayout in ui/terminal-ui.js; --content-width in theme.css, less .site-main's padding).
// Only a good place for something to be read: a visitor may move the shells anywhere. The
// numbers are copied, not measured, so that a board does not depend on the page it is on.
export function openView(cols, rows) {
  const column = Math.min(108.8, Math.max(76.8, cols - 80)) - 4.8;
  const margin = Math.floor((cols - 1.5 - column) / 2); // (1.5: the scrollbar)
  const top = 5.2;
  const half = (rows - top - 1.6) / 2;
  const left = Math.ceil(top + Math.min(43, half) * 2 + 0.8); // under tty2
  const right = Math.ceil(top + half * 0.8); // under tty3
  return [{ x0: 4, y0: left + 1, x1: margin - 2, y1: rows - 5 }, { x0: cols - margin, y0: right + 1, x1: cols - 5, y1: rows - 5 }]
    .filter((box) => box.x1 - box.x0 >= 10 && box.y1 - box.y0 >= 10);
}
