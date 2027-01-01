// The circuit board background's layout (ui/bg-circuit.js, planBoard), checked on random
// boards: every trace runs from a pin to a pin or a via, no two traces cross or touch,
// nothing runs through a part, pour or mounting hole, and no pad is left bare (owner
// requests, October 14, 2026: the board has to read as a real routed circuit).
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planBoard } from '../site/assets/js/ui/circuit-layout.js';
import { isNet, heartIsOpen, kindOf, openView, centre, BOARD_KINDS, EVERY } from '../site/assets/js/ui/circuit-parts.js';
import { startCircuit, makeTraffic, makeReactions, makeAmbient, makeLights, makeLeds, makeCodes, makeBeeper, chipDots, currentThrough, FIGURES } from '../site/assets/js/ui/bg-circuit.js';

// The boards and their lights use random numbers. Here they come from a fixed seed, set
// again before each test, so a run gives the same result every time and a test that fails
// by chance cannot stop a deploy. To try other boards: BOARD_SEED=7 node --test
// tests/bg-circuit.test.mjs. (planBoard's own seed argument is separate.)
const SEED = Number(process.env.BOARD_SEED) || 1;
let rolls = SEED;
Math.random = () => {
  rolls = (rolls + 0x6d2b79f5) | 0;
  let n = Math.imul(rolls ^ (rolls >>> 15), 1 | rolls);
  n = (n + Math.imul(n ^ (n >>> 7), 61 | n)) ^ n;
  return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
};
beforeEach(() => { rolls = SEED; });

// Every grid point a trace passes through after its first, and every diagonal crossing.
function walk(points) {
  const cells = [];
  const crossings = [];
  for (let i = 1; i < points.length; i += 1) {
    let [x, y] = points[i - 1];
    const [tx, ty] = points[i];
    const dx = Math.sign(tx - x);
    const dy = Math.sign(ty - y);
    assert.ok(tx - x === 0 || ty - y === 0 || Math.abs(tx - x) === Math.abs(ty - y), 'runs are straight or 45 degrees');
    while (x !== tx || y !== ty) {
      if (dx && dy) crossings.push(`${Math.min(x, x + dx)},${Math.min(y, y + dy)}`);
      x += dx;
      y += dy;
      cells.push(`${x},${y}`);
    }
  }
  return { cells, crossings };
}

// A drive in an M.2 socket lies over the board: its chips and lines are on its own card.
const onCard = (trace) => Boolean(trace.chip.onCard || (trace.end && trace.end.onCard));

const pinsOf = (part) => part.sides.flatMap((side) => side.pins.map((pin) => `${pin}`));
const SIZES = [[160, 90], [38, 82], [96, 60], [256, 144]];
const boards = SIZES.flatMap(([cols, rows]) => Array.from({ length: 6 }, () => ({ cols, rows, ...planBoard(cols, rows, 20) })));

test('traces run from a pin of their part to a pin of the part they reach, or a via', () => {
  for (const { chips, traces } of boards) {
    assert.ok(chips.length > 0 && traces.length > 0);
    for (const trace of traces) {
      assert.ok(chips.includes(trace.chip), 'its part is on the board');
      assert.ok(pinsOf(trace.chip).includes(`${trace.points[0]}`), 'starts on a pin');
      if (trace.end) {
        assert.ok(chips.includes(trace.end));
        assert.ok(pinsOf(trace.end).includes(`${trace.points[trace.points.length - 1]}`), 'ends on a pin');
        assert.equal(trace.via, false);
      }
    }
  }
});

test('traces never share a point or a crossing, and never run through a part, pour or hole', () => {
  for (const { chips, traces, pours, holes } of boards) {
    const pins = new Set(chips.flatMap(pinsOf));
    const copper = new Set(pours.map((point) => `${point}`));
    const seen = new Set();
    const crossed = new Set();
    for (const trace of traces) {
      const { cells, crossings } = walk(trace.points);
      const last = `${trace.points[trace.points.length - 1]}`;
      for (const cell of cells) {
        assert.ok(!seen.has(cell), `point ${cell} used twice`);
        seen.add(cell);
        if (!(trace.end && cell === last)) assert.ok(!pins.has(cell), `trace runs over a pin at ${cell}`);
        const [x, y] = cell.split(',').map(Number);
        for (const c of chips) {
          // The rest are rows of pads: headers, the power connector, two-pad parts.
          if (!['qfp', 'soic', 'bga', 'port', 'slot', 'ribbon', 'antenna', 'coax'].includes(c.kind) && !['digits', 'match', 'crystal', 'fet', 'coil', 'can', 'cell', 'button', 'bulk', 'series', 'coupling', 'round', 'fuse', 'diode', 'shunt', 'reg', 'buzzer', 'jumper'].includes(c.type)) continue;
          assert.ok(!(x >= c.x0 && x <= c.x1 && y >= c.y0 && y <= c.y1), `point ${cell} inside a chip`);
        }
        assert.ok(onCard(trace) || !copper.has(cell), `point ${cell} inside the pour`);
        for (const [hx, hy] of holes) assert.ok(Math.abs(x - hx) > 2 || Math.abs(y - hy) > 2, `point ${cell} on a hole`);
      }
      for (const crossing of crossings) {
        assert.ok(!crossed.has(crossing), `diagonals cross at ${crossing}`);
        crossed.add(crossing);
      }
    }
  }
});

test('every pin has exactly one wire, and every part has pins', () => {
  for (const { chips, traces } of boards) {
    const ends = traces.flatMap((trace) => [`${trace.points[0]}`, ...(trace.end ? [`${trace.points[trace.points.length - 1]}`] : [])]);
    assert.equal(new Set(ends).size, ends.length, 'one wire per pin');
    for (const c of chips) {
      const pins = pinsOf(c);
      assert.ok(pins.length > 0, 'part with no pins');
      for (const pin of pins) assert.ok(ends.includes(pin), `bare pad at ${pin}`);
    }
  }
});

test('parts keep clear of each other and stay on the board', () => {
  for (const { cols, rows, chips } of boards) {
    for (const c of chips) {
      assert.ok(c.x0 >= 0 && c.y0 >= 0 && c.x1 <= cols && c.y1 <= rows, 'on the board');
      for (const d of chips) {
        if (c === d) continue;
        const apart = c.x1 < d.x0 || d.x1 < c.x0 || c.y1 < d.y0 || d.y1 < c.y0;
        assert.ok(apart, `${c.kind} and ${d.kind} overlap`);
      }
    }
  }
});

test('parts are wired to each other, not only to vias', () => {
  for (const { traces } of boards.filter((b) => b.cols >= 96)) {
    assert.ok(traces.some(isNet), 'some part-to-part traces');
  }
});

// Data flow (makeTraffic): the board's activity has to follow the wiring.
function linksOf(board) {
  const links = new Map();
  for (const trace of board.traces) {
    if (!isNet(trace)) continue;
    if (!links.has(trace.bus)) links.set(trace.bus, { a: trace.chip, b: trace.end, lines: [] });
    // Lengths in grid steps stand in for pixels here.
    links.get(trace.bus).lines.push({ ...trace, length: trace.points.length * 10 });
  }
  return [...links.values()];
}

test('data only moves along nets, and each hop starts where the last one arrived', () => {
  for (const board of boards.filter((b) => b.cols >= 96)) {
    const links = linksOf(board);
    const traffic = makeTraffic(links, { target: 10 });
    const lines = new Map(links.map((link) => [link, new Set(link.lines)]));
    let chained = 0;
    for (let t = 0; t < 600; t += 1) {
      traffic.tick(0.05);
      for (const pulse of traffic.pulses) assert.ok(lines.get(pulse.transfer.link).has(pulse.trace), 'pulse on its own bus');
    }
    for (const transfer of traffic.log) {
      const { link } = transfer;
      assert.ok((transfer.from === link.a && transfer.to === link.b) || (transfer.from === link.b && transfer.to === link.a), 'between the two ends of a net');
      if (transfer.cause) {
        chained += 1;
        assert.equal(transfer.from, transfer.cause.to, 'a part only passes on data it received');
        assert.ok(transfer.hops <= 10);
      }
    }
    assert.ok(chained > 0, 'data is passed on from part to part');
    assert.ok(traffic.pulses.length <= 240);
  }
});

test('a seed always lays out the same board, so pages share one board', () => {
  const shape = (board) => JSON.stringify({
    chips: board.chips.map((c) => [c.kind, c.x0, c.y0, c.x1, c.y1, c.label]),
    traces: board.traces.map((t) => t.points),
    pours: board.pours.length,
  });
  assert.equal(shape(planBoard(160, 90, 20, 12345)), shape(planBoard(160, 90, 20, 12345)));
  assert.notEqual(shape(planBoard(160, 90, 20, 12345)), shape(planBoard(160, 90, 20, 54321)));
});

test('a traffic snapshot puts every pulse back where it was, and bad values are skipped', () => {
  const board = boards.find((b) => b.cols >= 96);
  const links = linksOf(board);
  const before = makeTraffic(links, { target: 10 });
  for (let t = 0; t < 80; t += 1) before.tick(0.05);
  const data = JSON.parse(JSON.stringify(before.snapshot()));
  const after = makeTraffic(links, { target: 0 });
  after.restore(data);
  const where = (traffic) => traffic.pulses.map((p) => `${links.indexOf(p.transfer.link)}:${p.transfer.link.lines.indexOf(p.trace)}:${Math.round(p.d)}`).sort();
  assert.ok(before.pulses.length > 0);
  assert.deepEqual(where(after), where(before));
  const hostile = makeTraffic(links, { target: 0 });
  hostile.restore({ t: [[999, 1, 0, 0, 200, [[0, 5]]], ['x'], [0, 1, 0, 0, 200, [[999, 5]]], [0, 2, 0, 0, 200, [[0, 5]]]], q: [[0, 1, 99999, 0, 0], null] });
  hostile.restore(null);
  hostile.restore({ t: 'nope', q: [] });
  assert.equal(hostile.pulses.length, 0);
});

// Every wire lights up now and then (owner request, October 14, 2026: some hardly ever
// did): the nets by fair turns of the traffic, the quiet lines by each part's cycle.
function quietOf(board) {
  const quiet = board.traces.filter((trace) => !isNet(trace));
  const copies = new Map(quiet.map((trace) => [trace, { ...trace, length: trace.points.length * 10 }]));
  for (const copy of copies.values()) {
    copy.bus = copy.bus.map((t) => copies.get(t)).filter(Boolean);
    if (copy.next) copy.next = copies.get(copy.next);
  }
  return [...copies.values()];
}

// MKb<3's right-side feeds are the exception: they are picked at random, about 42% of them
// at a time, so one can sit out for longer (17 seconds in the worst of 1,200 boards).
test('every wire on the board lights up within 16 seconds (MKb<3\'s random feeds: 40), and never too many at once', () => {
  for (const board of boards.filter((b) => b.cols >= 96)) {
    const links = linksOf(board);
    const quiet = quietOf(board);
    const traffic = makeTraffic(links, { target: 10 });
    const ambient = makeAmbient(quiet, { cap: 110 });
    const lit = new Set();
    const isFeed = (trace) => trace.heroSide === 'right';
    for (let t = 0; t < 40 * 20; t += 1) {
      if (t === 16 * 20) {
        for (const link of links) assert.ok(link.lines.some((line) => lit.has(line)), 'every net carries data');
        for (const trace of quiet) assert.ok(isFeed(trace) || lit.has(trace), 'every quiet line lights up');
      }
      for (const { part } of traffic.tick(0.05)) ambient.poke(part);
      for (const landed of ambient.tick(0.05)) if (landed.inward) traffic.kick(landed.part);
      for (const pulse of [...traffic.pulses, ...ambient.pulses]) lit.add(pulse.trace);
      // MKb<3's right-side feeds and the power corner sit outside the cap, bounded by
      // their own lines.
      assert.ok(ambient.pulses.filter((p) => !p.feed && !p.power).length <= 110, 'the quiet lines stay under their cap');
      assert.ok(ambient.pulses.filter((p) => p.feed).length <= quiet.length * 5, 'feeds bounded by their lines');
    }
    for (const trace of quiet) assert.ok(lit.has(trace), 'every feed lights up too');
  }
});

test('the quiet lines wait for room rather than skip a turn, and skip lines out of view', () => {
  const board = boards.find((b) => b.cols >= 96);
  const quiet = quietOf(board);
  const shown = new Set(quiet.filter((_, i) => i % 3 === 0));
  const ambient = makeAmbient(quiet, { cap: 4, visible: (trace) => shown.has(trace) });
  const lit = new Set();
  for (let t = 0; t < 60 * 20; t += 1) {
    ambient.tick(0.05);
    for (const pulse of ambient.pulses) lit.add(pulse.trace);
    assert.ok(ambient.pulses.filter((p) => !p.feed && !p.power).length <= Math.max(4, Math.max(...quiet.map((q) => q.bus.length))));
  }
  // (A phase of the power corner runs its whole row when any of it is in view, and so do a
  // voltage regulator and a control board's relay. What one line hands on to the next goes on
  // whether that is in view or not.)
  const handedOn = (trace) => quiet.some((t) => shown.has(t) && t.next === trace);
  const row = (trace) => (['phase', 'regulator', 'relay'].flatMap((key) => (trace[key] === undefined ? [] : quiet.filter((t) => t[key] === trace[key]))));
  for (const trace of lit) assert.ok([trace, ...trace.bus, ...row(trace)].some((t) => shown.has(t)) || handedOn(trace), 'only bundles in view');
  assert.ok(lit.size > 0);
});

test('an ambient snapshot comes back the same, and bad values are skipped', () => {
  const board = boards.find((b) => b.cols >= 96);
  const quiet = quietOf(board);
  const before = makeAmbient(quiet);
  for (let t = 0; t < 80; t += 1) before.tick(0.05);
  const data = JSON.parse(JSON.stringify(before.snapshot()));
  const after = makeAmbient(quiet);
  after.restore(data);
  assert.ok(before.pulses.length > 0);
  assert.deepEqual(after.snapshot(), data);
  const hostile = makeAmbient(quiet);
  hostile.restore([[99999, 5, 150, 0, 0], ['x'], [0, -999, 150, 0, 0], [0, 5, 999, 0, 0], [0, 5, 150, 7, 0], [0, 5, 150, 0, 2], null]);
  hostile.restore('nope');
  hostile.restore(null);
  assert.equal(hostile.pulses.length, 0);
});

test('lines are coloured by what they carry: power, clocks and control in amber, data by its bus', () => {
  for (const board of boards) {
    for (const trace of board.traces) {
      const touches = (what) => [trace.chip, trace.end].some((part) => part && (part.kind === what || part.type === what));
      // (The power corner's controller sends its transistors signals, not power. A USB port's
      // ground is the way back for its supply. A fan's plug has some of each: `carries`.)
      const expected = trace.carries ? trace.carries : trace.chip.kind === 'power' || trace.ground || ['cap', 'bulk', 'bead'].some(touches) ? 'power' : touches('passive') ? 'control' : 'data';
      // MKb<3's lines follow their own rule, by side (tested below).
      if (trace.chip.hero || (trace.end && trace.end.hero)) continue;
      assert.equal(trace.signal, expected);
      assert.equal(trace.tone === 'gold', expected !== 'data', 'gold copper exactly where gold data runs');
    }
  }
  const board = boards.find((b) => b.cols >= 96);
  const ambient = makeAmbient(quietOf(board));
  for (let t = 0; t < 200; t += 1) ambient.tick(0.05);
  for (const pulse of ambient.pulses) {
    const amber = pulse.trace.signal !== 'data';
    assert.equal(pulse.color === '232, 180, 91', amber, 'amber exactly on power and control lines');
  }
});

// MKb<3 (owner requests, October 15, 2026): the processor is always named MKb<3, sits in
// the bottom-right of the window, has one side in violet and one in teal, and always has
// gold (power) data among its lines.
test('MKb<3 is named, placed bottom-right of the view, and wired by side: violet, teal, gold, mixed', () => {
  let placed = 0;
  for (let seed = 1; seed <= 12; seed += 1) {
    const board = planBoard(192, 108, 28, seed, { cols: 192, rows: 108 });
    const hero = board.chips.find((c) => c.kind === 'bga');
    assert.ok(hero, 'every desktop board has the processor');
    assert.equal(hero.label, 'MKb<3');
    assert.ok(hero.hero);
    if (hero.x1 >= 192 - 12 && hero.y1 >= 108 - 12) placed += 1;
    const lines = board.traces.filter((t) => t.chip === hero || t.end === hero);
    const pinOf = (t) => (t.chip === hero ? t.points[0] : t.points[t.points.length - 1]);
    const sideOf = ([x, y]) => (x < hero.x0 ? 'left' : x > hero.x1 ? 'right' : y < hero.y0 ? 'top' : 'bottom');
    const bySide = { left: [], top: [], bottom: [], right: [] };
    for (const t of lines) bySide[sideOf(pinOf(t))].push(t);
    assert.ok(bySide.left.every((t) => t.tone === 'violet' && t.signal === 'data'), 'left: violet');
    // Left and top always lead to a real part on screen, never a via or off the board.
    for (const t of [...bySide.left, ...bySide.top]) {
      const other = t.chip === hero ? t.end : t.chip;
      assert.ok(other && isNet(t) && !t.via, 'left and top wires end at a chip');
      assert.ok(other.x1 <= 192 && other.y1 <= 108 && other.x0 >= 0 && other.y0 >= 0, 'that chip is on screen');
    }
    assert.ok(bySide.left.length + bySide.top.length > 0, 'it is wired left or above');
    assert.ok(bySide.top.every((t) => t.tone === 'teal' && t.signal === 'data'), 'top: teal');
    assert.ok(bySide.bottom.length > 0, 'its bottom side always has wires');
    assert.ok(bySide.bottom.every((t) => t.tone === 'gold' && t.signal === 'power'), 'bottom: gold, power only');
    // The right: always all three colours, and its lines run in from off the screen.
    if (bySide.right.length >= 3) assert.equal(new Set(bySide.right.map((t) => t.tone)).size, 3, 'right: all three');
    // Line by line in turn: no two neighbours share a colour.
    const down = [...bySide.right].sort((a, b) => pinOf(a)[1] - pinOf(b)[1]);
    assert.ok(down.every((t, i) => i === 0 || t.tone !== down[i - 1].tone), 'right: each line its own colour, in turn');
    const offScreen = bySide.right.filter((t) => t.points.some(([x]) => x >= 192)).length;
    assert.ok(offScreen >= bySide.right.length * 0.75, `right: lines come from off screen (${offScreen} of ${bySide.right.length})`);
    // So do the bottom's.
    const offBottom = bySide.bottom.filter((t) => t.points.some(([, y]) => y >= 108)).length;
    assert.ok(offBottom >= bySide.bottom.length * 0.75, `bottom: lines come from off screen (${offBottom} of ${bySide.bottom.length})`);
  }
  assert.ok(placed >= 11, `bottom-right on ${placed} of 12 boards`);
});

test('MKb<3 is fed data fast on its right, and its bottom beats in on a steady clock', () => {
  let fedBoards = 0;
  let railBoards = 0;
  for (let seed = 1; seed <= 8; seed += 1) {
    const board = planBoard(192, 108, 28, seed, { cols: 192, rows: 108 });
    const hero = board.chips.find((c) => c.hero);
    const links = linksOf(board);
    const quiet = quietOf(board);
    const traffic = makeTraffic(links, { target: 10 });
    const ambient = makeAmbient(quiet, { cap: 110 });
    // Every one of its right-side lines, on the nets and the quiet lines alike.
    const rightLines = [...links.flatMap((l) => l.lines), ...quiet].filter((t) => t.heroSide === 'right');
    let litShare = 0;
    const railTimes = [];
    const seen = new Set();
    let logged = 0;
    // Long enough for the average to settle: the share itself wanders every second or two.
    const SECONDS = 40;
    for (let t = 0; t < SECONDS * 20; t += 1) {
      traffic.tick(0.05);
      ambient.tick(0.05);
      // Anything on its right or bottom lines runs toward it (inward means toward the
      // trace's own chip).
      for (const pulse of [...traffic.pulses, ...ambient.pulses]) {
        const side = pulse.trace.heroSide;
        if (side !== 'right' && side !== 'bottom') continue;
        assert.equal(pulse.inward, pulse.trace.chip === hero, `${side}: data only runs in to MKb<3`);
      }
      // What share of its right-side lines carry data in, frame by frame (after a second
      // to get going).
      const busy = new Set([...traffic.pulses, ...ambient.pulses].map((p) => p.trace));
      if (t >= 20 && rightLines.length) litShare += rightLines.filter((line) => busy.has(line)).length / rightLines.length / ((SECONDS - 1) * 20);
      // When each beat on its bottom lines (nets or quiet lines) set off.
      const fresh = traffic.log.slice(logged).some((transfer) => transfer.link.lines[0].heroSide === 'bottom')
        || ambient.pulses.some((p) => p.trace.heroSide === 'bottom' && !seen.has(p));
      for (const p of ambient.pulses) seen.add(p);
      if (fresh) railTimes.push(t);
      logged = traffic.log.length;
    }
    if (rightLines.length >= 6) {
      fedBoards += 1;
      assert.ok(litShare > 0.3 && litShare < 0.55, `right: about 42% lit on average (${litShare.toFixed(2)})`);
    }
    if (railTimes.length) {
      railBoards += 1;
      // A beat on a fixed clock, give or take a frame.
      const gaps = railTimes.slice(1).map((v, i) => v - railTimes[i]);
      assert.ok(gaps.length > 5, 'bottom: beats keep coming');
      assert.ok(Math.max(...gaps) - Math.min(...gaps) <= 2, `bottom: steady (${gaps.join(',')})`);
    }
    // The quiet bottom lines keep a fixed beat too: the same number of pulses each time.
    const quietBottom = ambient.pulses.filter((p) => p.trace.heroSide === 'bottom');
    for (const p of quietBottom) assert.equal(p.speed, 200, 'bottom: one speed');
  }
  assert.ok(fedBoards > 0 && railBoards > 0, 'some boards have feeds and rails to test');
});

test('MKb<3 is always full size, in the bottom-right corner of the window, with 3 or 4 DRAM chips on its left', () => {
  // Board planned for a 2560x1440 screen, seen through windows of these sizes (cells).
  for (const [cols, rows] of [[192, 108], [160, 90], [137, 77], [128, 72], [102, 77], [77, 102], [256, 144]]) {
    for (let seed = 1; seed <= 3; seed += 1) {
      const board = planBoard(256, 144, 28, seed, { cols, rows });
      const hero = board.chips.find((c) => c.hero);
      const size = hero.x1 - hero.x0;
      assert.ok(size >= 20 && size <= 22, `healthy size (${size})`);
      const right = cols - hero.x1;
      const bottom = rows - hero.y1;
      assert.ok(right >= 1 && right <= 13 && bottom >= 1 && bottom <= 13, `bottom-right of a ${cols}x${rows} window (${right}, ${bottom})`);
      const dram = hero.companions.filter((c) => c.kind === 'soic');
      assert.ok(dram.length === 3 || dram.length === 4, `3 or 4 DRAM chips (${dram.length})`);
      assert.ok(dram.every((c) => c.x1 < hero.x0 && c.y0 >= 0 && c.y1 <= rows), 'on its left, in the window');
    }
  }
});

test('MKb<3 is no closed loop: the parts on its left and top reach the rest of the board', () => {
  for (const [cols, rows] of [[192, 108], [160, 90], [256, 144], [128, 72]]) {
    for (let seed = 1; seed <= 6; seed += 1) {
      const board = planBoard(cols, rows, 28, seed, { cols, rows });
      assert.ok(heartIsOpen(board), `open at ${cols}x${rows}, seed ${seed}`);
      const hero = board.chips.find((c) => c.hero);
      assert.ok(hero.companions.some((part) => part.kind === 'qfp' && part.label === 'PCH'), 'it has its PCH');
      assert.equal(board.chips.filter((part) => part.label === 'PCH').length, 1, 'one PCH only');
    }
  }
  // And the check itself catches a closed loop.
  const board = planBoard(192, 108, 28, 3, { cols: 192, rows: 108 });
  const hero = board.chips.find((c) => c.hero);
  const ring = new Set([hero, ...hero.companions]);
  const closed = board.traces.filter((t) => !t.end || (ring.has(t.chip) === ring.has(t.end)) || t.chip === hero || t.end === hero);
  assert.equal(heartIsOpen({ chips: board.chips, traces: closed }), false);
});

// ---------- The small parts round the chips ----------

// Owner request, December 24, 2026: the parts any real board has, placed by the rules real
// boards follow (seven were reviewed for it). Boards for a desktop's screen, several boots'
// worth: each kind of board in turn (stage 9, further down).
const inTurn = (i) => BOARD_KINDS[i % BOARD_KINDS.length];
const desktops = Array.from({ length: 18 }, (_, i) => planBoard(192, 108, 28, i + 1, { cols: 192, rows: 95 }, inTurn(i)));
const typed = (board, type) => board.chips.filter((part) => part.type === type);
// What a small part's two sides are wired to: [near side, far side].
const wiresOf = (board, part) => part.sides.map((side) => board.traces.filter((t) => side.pins.some((pin) => same(pin, t.points[0]) || (t.end && same(pin, t.points[t.points.length - 1])))));
const same = (a, b) => a[0] === b[0] && a[1] === b[1];
const reach = (trace) => trace.points.slice(1).reduce((n, [x, y], i) => n + Math.max(Math.abs(x - trace.points[i][0]), Math.abs(y - trace.points[i][1])), 0);

test('capacitors sit right against the chips they steady, or in a bank between supply and ground', () => {
  for (const board of desktops) {
    const caps = typed(board, 'cap');
    assert.ok(caps.length >= 60, `plenty of them (${caps.length})`);
    for (const cap of caps) {
      const [[near], [far]] = wiresOf(board, cap);
      assert.ok(far.via || far.chip === cap, 'its far side goes to ground');
      assert.equal(far.end, null);
      if (near.end === cap) {
        assert.ok(['qfp', 'soic'].includes(near.chip.kind) || near.chip.type === 'usb', 'it hangs off a chip, or the USB port\'s supply');
        assert.ok(reach(near) <= 2, `as close as it goes (${reach(near)} cells)`);
      } else assert.ok(near.chip === cap && !near.end, 'in a bank: a via at each end');
    }
  }
});

// Stage 5 (owner request, December 24, 2026): real boards carry several capacitors and
// resistors to a chip, many of them in straight rows, where ours had about one and a half.
test('there are enough small parts for a real board, and no big chip goes without capacitors', () => {
  const total = { chips: 0, caps: 0, resistors: 0, big: 0, bare: 0 };
  for (const board of desktops) {
    const chips = board.chips.filter((part) => ['qfp', 'soic', 'bga'].includes(part.kind) && !part.onCard);
    const caps = board.chips.filter((part) => ['cap', 'bulk', 'can'].includes(part.type));
    total.chips += chips.length;
    total.caps += caps.length;
    for (const part of board.chips) if (['res', 'series', 'shunt'].includes(part.type)) total.resistors += part.count || 1;
    for (const chip of chips.filter((part) => part.kind === 'qfp' && part.x1 - part.x0 >= 7)) {
      total.big += 1;
      const gap = Math.min(...caps.map((cap) => Math.max(chip.x0 - cap.x1, cap.x0 - chip.x1, chip.y0 - cap.y1, cap.y0 - chip.y1)));
      if (gap > 6) total.bare += 1;
    }
  }
  assert.ok(total.caps / total.chips >= 2, `capacitors to a chip: ${(total.caps / total.chips).toFixed(2)}`);
  assert.ok(total.resistors / total.chips >= 1, `resistors to a chip: ${(total.resistors / total.chips).toFixed(2)}`);
  assert.ok(total.bare / total.big <= 0.03, `${total.bare} of ${total.big} big chips have none close by`);
});

test('a row of small parts is level, on neighbouring pins of one chip, and lights as one', () => {
  let rows = 0;
  for (const board of desktops) {
    for (const row of new Set(board.chips.filter((part) => part.row && ['cap', 'res'].includes(part.type)).map((part) => part.row))) {
      rows += 1;
      const axis = row[0].sides[0].out[0] ? 1 : 0; // the way the row runs
      const at = row.map((part) => (axis ? part.y0 : part.x0)).sort((a, b) => a - b);
      assert.ok(row.length >= 2 && row.length <= 6 && at.every((v, i) => !i || v - at[i - 1] === 1), `side by side (${at})`);
      assert.equal(new Set(row.map((part) => `${part.type} ${axis ? part.x0 : part.y0}`)).size, 1, 'all alike, all level');
      const wires = row.map((part) => wiresOf(board, part));
      assert.equal(new Set(wires.map(([[near]]) => near.chip)).size, 1, 'one chip');
      assert.equal(new Set(wires.map(([[near]]) => near.bus)).size, 1, 'one supply, so they light together');
      assert.equal(new Set(wires.map(([, [far]]) => far.bus)).size, 1);
      assert.equal(new Set(wires.map(([, [far]]) => reach(far))).size, 1, 'their vias in line');
      assert.ok(wires.every(([, [far]]) => far.via && !far.end));
    }
  }
  assert.ok(rows >= desktops.length * 15, `many of them (${rows} on ${desktops.length})`);
});

test('a row of series resistors has one on every line of a bus, which runs straight on through', () => {
  let rows = 0;
  let packs = 0;
  for (const board of desktops) {
    for (const row of typed(board, 'series')) {
      rows += 1;
      if (row.pack) packs += 1;
      const before = board.traces.filter((t) => t.end === row);
      const after = board.traces.filter((t) => t.chip === row);
      assert.ok(row.count >= 3 && before.length === row.count && after.length === row.count, `every line (${before.length}, ${after.length})`);
      assert.ok(new Set(before.map((t) => t.chip)).size === 1 && new Set(after.map((t) => t.end)).size === 1, 'between two chips');
      assert.deepEqual(before.map((t) => t.lane).sort(), after.map((t) => t.lane).sort());
      assert.equal(new Set([...before, ...after].map((t) => t.tone)).size, 1, 'one colour all the way');
      for (const t of [...before, ...after]) {
        assert.equal(t.signal, 'data', 'it carries the bus\'s data on');
        for (const part of [t.chip, t.end]) assert.ok(part === row || (!part.hero && !part.fixed), 'never on MKb<3\'s buses or a port\'s');
      }
      for (const line of before) {
        const on = after.find((t) => t.lane === line.lane);
        const [near, far] = [line.points[line.points.length - 1], on.points[0]];
        assert.equal(Math.abs(near[0] - far[0]) + Math.abs(near[1] - far[1]), 2, 'straight across');
        assert.ok(near[0] === far[0] || near[1] === far[1]);
      }
    }
  }
  assert.ok(rows >= desktops.length * 4 && packs >= 1 && packs < rows / 2, `${rows} rows, ${packs} of them one package`);
});

test('block capacitors stand in rows between supply and ground, and a bead is on a chip\'s supply', () => {
  let blocks = 0;
  let beads = 0;
  for (const board of desktops) {
    for (const part of typed(board, 'bulk')) {
      blocks += 1;
      const [[near], [far]] = wiresOf(board, part);
      assert.ok(near.via && far.via && near.chip === part && far.chip === part, 'a via at each end');
      assert.ok(part.row.length >= 2 && part.row.every((one) => one.value === part.value), 'two or more of a kind');
      assert.ok(Math.max(part.x1 - part.x0, part.y1 - part.y0) === 3 && Math.min(part.x1 - part.x0, part.y1 - part.y0) === 2, 'chunky');
    }
    for (const part of typed(board, 'bead')) {
      beads += 1;
      const [[near], [far]] = wiresOf(board, part);
      assert.ok(near.end === part && near.chip.kind === 'qfp' && far.via, 'from a chip\'s pin to the supply');
    }
  }
  assert.ok(blocks >= desktops.length && beads >= desktops.length, `some on most boards (${blocks} blocks, ${beads} beads)`);
});

test('crystals sit beside a chip that keeps time, on a pair of its pins, the PCH first', () => {
  const clocked = ['PCH', 'SWITCH', 'BMC', 'RADIO', 'SoC', 'NIC', 'FPGA', 'DSP', 'GPU', 'MCU', 'PHY', 'CLKGEN', 'HUB', 'RTC', 'CODEC'];
  let withPch = 0;
  for (const board of desktops) {
    const crystals = typed(board, 'crystal');
    // (And the thin one for the time of day, on a control board: stage 13.)
    const usual = crystals.filter((part) => !part.tube).length;
    assert.ok(usual >= 1 && usual <= 4, `a few (${usual})`);
    for (const crystal of crystals) {
      assert.match(crystal.label, /^Y\d$/);
      const pair = board.traces.filter((t) => t.end === crystal);
      assert.equal(pair.length, 2, 'two clock lines');
      assert.equal(pair[0].chip, pair[1].chip, 'to one chip');
      assert.ok(clocked.includes(pair[0].chip.label), `${pair[0].chip.label} keeps time`);
      assert.equal(reach({ points: [pair[0].points[0], pair[1].points[0]] }), 1, 'on neighbouring pins');
      assert.ok(pair.every((t) => reach(t) <= 2), 'close by');
      if (pair[0].chip.label === 'PCH') withPch += 1;
    }
  }
  assert.ok(withPch >= desktops.length * 0.75, `the PCH nearly always has one (${withPch} of ${desktops.length})`);
});

test('status lights sit in rows, each behind its own resistor off a chip', () => {
  let rows = 0;
  for (const board of desktops) {
    // (A server has two more kinds of light, with rules of their own: stage 9.)
    // (And a drive has one by itself: stage 11.)
    const lights = typed(board, 'led').filter((light) => light.driver && light.driver.type !== 'm2' && !light.beats);
    const byChip = new Map();
    for (const light of lights) {
      const lead = board.traces.find((t) => t.end === light);
      assert.equal(lead.chip.type, 'res', 'behind a resistor');
      assert.equal(lead.chip.light, light);
      assert.equal(board.traces.find((t) => t.end === lead.chip).chip, light.driver, 'that its chip drives');
      byChip.set(light.driver, (byChip.get(light.driver) || 0) + 1);
    }
    rows += byChip.size;
    for (const count of byChip.values()) assert.ok(count >= 2, 'never one on its own');
  }
  assert.ok(rows >= desktops.length, `a row or more a board (${rows} on ${desktops.length})`);
});

test('chip names are used once, bar one repeated block, and test points end live lines', () => {
  let points = 0;
  for (const board of [...desktops, ...boards]) {
    const names = new Map();
    for (const part of board.chips.filter((c) => c.kind !== 'passive' && c.kind !== 'antenna' && !c.onCard)) {
      assert.ok(part.label || part.type === 'match', `${part.kind} has a name`);
      if (part.hub || part.type === 'match' || part.type === 'lan') continue; // a router has several of these
      names.set(part.label, (names.get(part.label) || 0) + 1);
    }
    const repeated = [...names].filter(([, n]) => n > 1);
    assert.ok(repeated.length <= 1, `one repeated block at most (${repeated})`);
    for (const [name] of repeated) assert.ok(['PHY', 'HUB', 'ADC', 'RETIMER'].includes(name), `${name}: boards carry several`);
    for (const trace of board.traces.filter((t) => t.test)) {
      points += 1;
      assert.ok(trace.via && !trace.end && trace.chip.kind !== 'passive', 'on the end of a chip\'s own line');
    }
  }
  assert.ok(points > 0);
});

test('clocks tick steadily into their chip, and status lights are only ever driven by theirs', () => {
  for (const board of desktops.slice(0, 4)) {
    const ambient = makeAmbient(quietOf(board), { cap: 110 });
    const seen = new Set();
    const ticks = new Map();
    for (let t = 0; t < 30 * 20; t += 1) {
      const landed = ambient.tick(0.05);
      for (const pulse of ambient.pulses) {
        if (seen.has(pulse)) continue;
        seen.add(pulse);
        const parts = [pulse.trace.chip, pulse.trace.end];
        if (parts[1] && parts[1].type === 'crystal') {
          assert.equal(pulse.inward, true, 'from the crystal to the chip');
          if (!ticks.has(parts[1])) ticks.set(parts[1], []);
          ticks.get(parts[1]).push(t);
        }
        // (A server's rail lights hang on a supply: that comes up through a via.)
        if (pulse.trace.flow !== 'press' && parts.some((part) => part && (part.type === 'led' || part.light))) assert.equal(pulse.inward, false, 'from the chip out to its light');
      }
      for (const spot of landed) assert.ok(spot.clock ? spot.clock.type === 'crystal' : spot.part || Number.isFinite(spot.x));
    }
    assert.equal(ticks.size, typed(board, 'crystal').length, 'every crystal runs');
    for (const [crystal, times] of ticks) {
      const beats = [...new Set(times)];
      const gaps = beats.slice(1).map((v, i) => v - beats[i]);
      if (crystal.tube) assert.ok(Math.abs((beats.at(-1) - beats[0]) / gaps.length - 20) < 0.1, 'the clock\'s, once a second');
      assert.ok(gaps.length > 20 && Math.max(...gaps) - Math.min(...gaps) <= 2, `a fixed rate (${Math.min(...gaps)} to ${Math.max(...gaps)} frames)`);
    }
  }
});

test('the first light of a row stays on; the rest blink when their chip gets data, then go dark', () => {
  const board = desktops.find((b) => typed(b, 'led').length);
  const leds = makeLeds(board.chips);
  const blinker = leds.leds.find((led) => !led.part.steady);
  const power = leds.leds.find((led) => led.part.steady);
  assert.equal(blinker.level, 0);
  assert.ok(power.level > 0.5);
  leds.poke(blinker.part.driver);
  assert.equal(blinker.level, 1);
  leds.tick(0.05);
  assert.equal(blinker.level, 1, 'held a moment');
  for (let t = 0; t < 40; t += 1) leds.tick(0.05);
  assert.equal(blinker.level, 0);
  assert.ok(power.level > 0.5, 'the power light never goes out');
  assert.equal(leds.lit().length, leds.leds.filter((led) => led.part.steady).length);
});

// ---------- The power corner ----------

// Stage 2 (owner request, December 24, 2026): a real board's power section. The current
// comes in at a connector and runs, one row to a phase, through a transistor, a coil and a
// can capacitor into the power plane, while a controller switches the transistors in turn.
const powerOf = (board) => {
  const of = (type) => board.chips.filter((part) => part.type === type);
  // (The voltage regulators have coils of their own.)
  return { plugs: of('plug'), fets: of('fet'), coils: of('coil').filter((part) => !part.regulator), cans: of('can'), controller: board.chips.find((part) => part.label === 'PWM') };
};

test('the power corner is a full one on every computer and tablet: connector, rows in the current\'s order, controller', () => {
  const places = new Set();
  const guards = new Set(); // what stands behind the connector, over all these boards
  for (const [cols, rows] of [[192, 95], [137, 63], [154, 73], [82, 111], [118, 75]]) {
    for (let seed = 1; seed <= 8; seed += 1) {
      const board = planBoard(cols, rows + 13, 20, seed, { cols, rows });
      const where = `${cols}x${rows}, seed ${seed}`;
      const { plugs, fets, coils, cans, controller } = powerOf(board);
      assert.equal(plugs.length, 1, where);
      assert.ok(fets.length === 3 || fets.length === 4, `3 or 4 phases (${fets.length}), ${where}`);
      assert.ok(coils.length === fets.length && cans.length === fets.length, `a full row each, ${where}`);
      assert.ok(controller && controller.kind === 'qfp', `a controller, ${where}`);
      const [plug] = plugs;
      const flow = plug.sides[1].out;
      const along = ([x, y]) => x * flow[0] + y * flow[1];
      // At an edge of the window, all of it in view, and not in MKb<3's corner.
      const edges = [plug.x0, plug.y0, cols - plug.x1, rows - plug.y1];
      assert.ok(Math.min(...edges) <= 6, `the connector is at an edge (${edges}), ${where}`);
      for (const part of [plug, ...fets, ...coils, ...cans, controller]) assert.ok(part.x1 <= cols && part.y1 <= rows, `in view, ${where}`);
      places.add(`${flow} ${plug.x0 > cols / 2} ${plug.y0 > rows / 2}`);
      const wire = (from, to) => board.traces.find((t) => t.chip === from && t.end === to);
      for (const fet of fets) {
        // From the connector, through whatever guards it, to the transistor.
        const supply = board.traces.find((t) => t.end === fet && t.chip !== controller);
        const input = [supply];
        while (input[0].chip !== plug) {
          const before = board.traces.find((t) => t.end === input[0].chip && t.phase === supply.phase);
          assert.ok(before && before.next === input[0] && before.tone === 'gold', `straight through and on, ${where}`);
          input.unshift(before);
        }
        const order = ['fuse', 'diode', 'shunt'];
        const kinds = input.slice(1).map((t) => t.chip.type);
        assert.ok(kinds.every((kind, i) => order.includes(kind) && (!i || order.indexOf(kind) > order.indexOf(kinds[i - 1]))), `in the order real boards have (${kinds}), ${where}`);
        guards.add(kinds.join('+'));
        const switched = board.traces.find((t) => t.chip === fet);
        const coil = switched.end;
        const smoothed = board.traces.find((t) => t.chip === coil);
        const can = smoothed.end;
        const plane = board.traces.find((t) => t.chip === can);
        assert.ok(supply && coils.includes(coil) && cans.includes(can) && plane.via, `connector, transistor, coil, capacitor, plane, ${where}`);
        const gate = wire(controller, fet);
        assert.ok(gate, `the controller switches it, ${where}`);
        assert.equal(gate.signal, 'data');
        assert.equal(gate.next, switched, 'which starts its row');
        assert.ok(switched.next === smoothed && smoothed.next === plane);
        for (const line of [supply, switched, smoothed, plane]) assert.equal(line.tone, 'gold');
        // Straight on down the row, away from the connector.
        const spots = [...input, switched, smoothed, plane].map((t) => along(t.points[t.points.length - 1]));
        assert.ok(spots.every((v, i) => i === 0 || v > spots[i - 1]), `in the current's order (${spots}), ${where}`);
      }
      assert.equal(board.traces.filter((t) => t.chip === plug && t.via).length, fets.length, 'its ground pins go to ground');
    }
  }
  assert.ok(places.size >= 4, `not always in the same place (${[...places].join('; ')})`);
  assert.ok(guards.size >= 4, `nor always guarded the same way (${[...guards].join('; ')})`);
});

test('power runs one way down the rows, one phase after the other on a steady beat', () => {
  for (const board of desktops.slice(0, 4)) {
    const { fets, controller } = powerOf(board);
    const quiet = quietOf(board);
    const ambient = makeAmbient(quiet, { cap: 110 });
    const seen = new Set();
    const started = [];
    const lit = new Set();
    for (let t = 0; t < 20 * 20; t += 1) {
      ambient.tick(0.05);
      for (const pulse of ambient.pulses) {
        if (seen.has(pulse) || !pulse.power || pulse.trace.regulator !== undefined) continue;
        seen.add(pulse);
        lit.add(pulse.trace);
        assert.equal(pulse.inward, false, 'away from the connector and the controller');
        if (pulse.trace.chip === controller) started.push([t, pulse.trace.phase]);
      }
    }
    assert.equal(lit.size, quiet.filter((trace) => trace.phase !== undefined).length, 'every line of it runs');
    assert.ok(started.length > 40);
    assert.ok(started.every(([, phase], i) => i === 0 || phase === (started[i - 1][1] + 1) % fets.length), 'each phase in turn');
    const gaps = started.slice(1).map(([t], i) => t - started[i][0]);
    assert.ok(Math.max(...gaps) - Math.min(...gaps) <= 1, `evenly spaced (${Math.min(...gaps)} to ${Math.max(...gaps)} frames)`);
    // And it carries on from where it was on the next page.
    const data = JSON.parse(JSON.stringify(ambient.snapshot()));
    const next = makeAmbient(quiet, { cap: 110 });
    next.restore(data);
    assert.deepEqual(next.snapshot(), data);
    assert.ok(next.pulses.some((pulse) => pulse.power));
  }
});

// ---------- The voltage regulators and the copper areas ----------

// Stage 6 (owner request, December 24, 2026): real boards step the big supply down close to
// where it is used, with one small cell repeated in a column, and lay solid copper where
// the most current runs.
const spreadOut = (trace) => {
  let [x, y] = trace.points[0];
  const cells = [[x, y]];
  for (const [tx, ty] of trace.points.slice(1)) {
    while (x !== tx || y !== ty) {
      x += Math.sign(tx - x);
      y += Math.sign(ty - y);
      cells.push([x, y]);
    }
  }
  return cells;
};
const within = (shape, [x, y]) => {
  let inside = false;
  shape.forEach(([ax, ay], i) => {
    const [bx, by] = shape[(i + 1) % shape.length];
    if ((ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  });
  return inside;
};

test('every computer and tablet has voltage regulators: supply, chip, coil, output, and a line to sense it by', () => {
  const counts = new Map();
  for (const board of [...desktops.map((b, i) => ({ ...b, cols: 192, rows: 95, where: `192x95, seed ${i + 1}` })), ...edgeBoards]) {
    const chips = typed(board, 'reg');
    assert.ok(chips.length >= 1, `at least one, ${board.where}`);
    if (board.cols * board.rows >= 15000) assert.ok(chips.length >= 3, `a column of them on a desktop (${chips.length}), ${board.where}`);
    counts.set(chips.length, true);
    const outputs = new Set();
    for (const chip of chips) {
      assert.ok(chip.x1 <= board.cols && chip.y1 <= board.rows, `in view, ${board.where}`);
      const own = board.traces.filter((t) => t.chip === chip || t.end === chip);
      assert.equal(own.length, 3, 'supply in, power out, and the sense line');
      const supply = own.find((t) => t.supply);
      const out = own.find((t) => t.chip === chip && t.end);
      const sense = own.find((t) => t.end === chip);
      assert.ok(supply.via && supply.signal === 'power', 'its supply comes up from the power plane');
      assert.ok(out.end.type === 'coil' && out.end.regulator === chip && supply.next === out, 'then through its coil');
      const last = out.next;
      assert.ok(last.chip === out.end && last.via, 'and down to a plane of its own');
      assert.ok(sense.chip.type === 'res' && sense.signal === 'control' && sense.width === 1.2, 'a thin line back, through a resistor');
      const probe = board.traces.find((t) => t.chip === sense.chip && t !== sense);
      // The output: a copper area with the end of the sense line and three capacitors on it.
      const area = board.areas.find((one) => one.lines.includes(last));
      const covered = new Set(area.cells.map(String));
      // The capacitor on its supply (owner request, December 24, 2026: right by the chip): on
      // the same copper as the supply pins, two or three cells from them, and then to ground.
      const strip = new Set(board.areas.find((one) => one.lines.includes(supply)).cells.map(String));
      const [px, py] = supply.points[0];
      const input = typed(board, 'cap').filter((cap) => cap.sides.some(({ pins: [[x, y]] }) => Math.hypot(x - px, y - py) < 2.5));
      assert.equal(input.length, 1, `a capacitor right by its supply pins, ${board.where}`);
      const feet = board.traces.filter((t) => t.chip === input[0]).map((t) => strip.has(`${t.points[t.points.length - 1]}`));
      assert.deepEqual(feet.sort(), [false, true], 'one end on the supply, the other to ground');
      assert.ok(!outputs.has(area), 'each has its own');
      outputs.add(area);
      assert.ok(covered.has(`${probe.points[probe.points.length - 1]}`), 'measured at the output');
      const caps = typed(board, 'cap').filter((cap) => board.traces.some((t) => t.chip === cap && covered.has(`${t.points[t.points.length - 1]}`)));
      assert.equal(caps.length, 3, `capacitors on the output, ${board.where}`);
      for (const cap of caps) assert.equal(board.traces.filter((t) => t.chip === cap && t.via && !covered.has(`${t.points[t.points.length - 1]}`)).length, 1, 'their other side to ground');
      assert.ok(board.areas.some((one) => one !== area && one.lines.includes(supply)), 'the supply runs in copper too');
    }
  }
  assert.ok(counts.size >= 3, 'not the same number every time');
});

test('copper areas are solid, hold only their own lines, and keep clear of the pour', () => {
  for (const board of [...desktops, ...edgeBoards, ...narrowBoards, ...boards]) {
    const pour = new Set(board.pours.map(String));
    const covered = new Map();
    for (const area of board.areas) {
      for (const cell of area.cells) {
        assert.ok(area.shapes.some((shape) => within(shape, cell)), 'covered by its shape');
        assert.ok(!covered.has(`${cell}`) || covered.get(`${cell}`) === area, 'no two areas touch');
        covered.set(`${cell}`, area);
      }
      for (const [x, y] of area.cells) for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) assert.ok(!pour.has(`${[x + dx, y + dy]}`), 'a gap between it and the pour');
      assert.ok(area.vias.length >= 6, `vias packed into it (${area.vias.length})`);
      const holes = [...area.vias, ...board.traces.filter((t) => t.via).map((t) => t.points[t.points.length - 1])];
      area.vias.forEach((via, i) => {
        assert.ok(area.shapes.some((shape) => within(shape, via)), 'inside the copper');
        holes.forEach((other, k) => assert.ok(k === i || Math.hypot(other[0] - via[0], other[1] - via[1]) >= 0.6, 'none runs into another'));
      });
      assert.ok(area.lines.length && area.lines.every((t) => board.traces.includes(t) && t.signal === 'power'), 'it carries power');
    }
    for (const trace of board.traces) {
      const cells = spreadOut(trace).map((cell) => covered.get(`${cell}`));
      const crossed = new Set(cells.filter(Boolean));
      if (trace.inside) assert.ok(crossed.size === 1 && cells.every(Boolean) && [...crossed][0].lines.includes(trace), 'a line drawn as an area never leaves it');
      else for (const area of crossed) assert.ok(trace.signal !== 'data' && (cells[0] === area || cells[cells.length - 1] === area), 'only what ends on it touches it');
    }
  }
});

// Owner request, December 24, 2026: current spreads across a whole piece of copper, so it
// is drawn filling the area, not as dots down a lane.
test('current fills a copper area from edge to edge, on its way through and nowhere else', () => {
  let strips = 0;
  for (const board of [...desktops, ...edgeBoards, ...narrowBoards]) {
    const bodies = board.chips.filter((part) => part.kind === 'power' && part.type !== 'can');
    for (const area of board.areas) {
      for (const line of area.lines) {
        const { reach, bands, steady } = currentThrough(area, line, board.chips);
        // Rough on the way in, smooth once it has been through a coil.
        // (What comes in by the main plug, or a card's contacts, is smooth already.)
        assert.equal(steady, ['coil', 'can', 'atx', 'edge'].includes(line.chip.type), 'steady past the coil, and only there');
        const length = line.points.slice(1).reduce((n, [x, y], i) => n + Math.hypot(x - line.points[i][0], y - line.points[i][1]) * 10, 0);
        const when = new Map(); // each lit spot (2 px) -> when the current gets there
        bands.forEach((shades, k) => shades.flat().forEach(([x, y, w, h]) => {
          for (let i = 0; i < w; i += 2) {
            const spot = [(x + i + 1) / 10, (y + h / 2) / 10];
            // (On the very edge counts as on it.)
            assert.ok(area.shapes.some((shape) => [[1, 1], [1, -1], [-1, 1], [-1, -1]].some(([a, b]) => within(shape, [spot[0] + a / 100, spot[1] + b / 100]))), 'only on the copper');
            assert.ok(!bodies.some((p) => spot[0] > p.x0 && spot[0] < p.x1 && spot[1] > p.y0 && spot[1] < p.y1), 'not over a part');
            assert.ok(!when.has(`${spot}`), 'each spot once');
            when.set(`${spot}`, { spot, k });
          }
        }));
        assert.ok(when.size > 100, 'it fills the area');
        if (line.end || line.supply) assert.ok(reach <= length + 1 && reach > length * 0.75, `it lands with its pulse (${reach} of ${length})`);
        if (!line.supply) continue;
        // Past its own chip the strip stays dark: that copper is a dead end for it.
        const [pin, plane] = [line.points[0], line.points[line.points.length - 1]];
        const { out } = line.chip.sides[0];
        const along = out[0] ? 1 : 0; // the way the strip runs, for a column of them
        const lit = [...when.values()];
        if (line.points.length < 3) continue; // one on its own, its strip straight ahead
        const way = Math.sign(pin[along] - plane[along]);
        assert.ok(lit.every(({ spot }) => (spot[along] - pin[along]) * way < 6), 'dark beyond its chip');
        // On the way there, every row across the strip is lit from one edge to the other.
        const edges = area.cells.filter((cell) => (cell[along] - plane[along]) * way === 1).map((cell) => cell[1 - along]);
        const row = lit.filter(({ spot }) => Math.abs(spot[along] - plane[along] - way * 1.1) < 0.05);
        assert.ok(row.length >= (Math.max(...edges) - Math.min(...edges) + 0.8) * 5 - 1, `lit right across (${row.length} spots)`);
        strips += 1;
      }
    }
  }
  assert.ok(strips >= 20, `strips checked (${strips})`);
});

test('when power lands from solid copper, the pulse is handed on so the rest can drain away', () => {
  const quiet = quietOf(desktops[0]);
  const ambient = makeAmbient(quiet, { cap: 110 });
  const drained = new Set();
  for (let t = 0; t < 20 * 10; t += 1) {
    for (const { rest } of ambient.tick(0.05)) {
      if (!rest) continue;
      assert.ok(rest.trace.inside && rest.d >= rest.trace.length && !ambient.pulses.includes(rest));
      drained.add(rest.trace);
    }
  }
  assert.equal(drained.size, quiet.filter((trace) => trace.inside).length, 'every line in copper');
});

test('how much power each turn draws is random, 42% on average, and the same all down its row', () => {
  const loads = [];
  for (const board of desktops.slice(0, 4)) {
    const quiet = quietOf(board);
    const ambient = makeAmbient(quiet, { cap: 110 });
    const seen = new Set();
    const last = new Map(); // a row -> what its latest supply drew
    for (let t = 0; t < 20 * 240; t += 1) {
      ambient.tick(0.05);
      for (const pulse of ambient.pulses) {
        if (seen.has(pulse) || pulse.trace.regulator === undefined) continue;
        seen.add(pulse);
        if (pulse.trace.supply) {
          loads.push(pulse.load);
          last.set(pulse.trace.regulator, pulse.load);
        } else assert.equal(pulse.load, last.get(pulse.trace.regulator), 'what goes in comes out');
      }
    }
  }
  const average = loads.reduce((n, load) => n + load, 0) / loads.length;
  assert.ok(average > 0.405 && average < 0.435, `about 42% on average (${(average * 100).toFixed(1)}%)`);
  assert.ok(Math.min(...loads) < 0.25 && Math.max(...loads) > 0.59 && Math.max(...loads) < 1, 'some turns light, some heavy');
});

test('regulators take turns on a steady beat: supply in, through the coil, out', () => {
  for (const board of desktops.slice(0, 4)) {
    const quiet = quietOf(board);
    const ambient = makeAmbient(quiet, { cap: 110 });
    const total = typed(board, 'reg').length;
    const seen = new Set();
    const lit = new Set();
    const started = [];
    for (let t = 0; t < 20 * 20; t += 1) {
      ambient.tick(0.05);
      for (const pulse of ambient.pulses) {
        if (seen.has(pulse) || pulse.trace.regulator === undefined) continue;
        seen.add(pulse);
        lit.add(pulse.trace);
        assert.ok(pulse.power && pulse.inward === Boolean(pulse.trace.supply), 'one way only');
        if (pulse.trace.supply) started.push([t, pulse.trace.regulator]);
      }
    }
    assert.equal(lit.size, total * 3, 'every line of them runs');
    assert.ok(started.every(([, which], i) => i === 0 || which === (started[i - 1][1] + 1) % total), 'each in turn');
    const gaps = started.slice(1).map(([t], i) => t - started[i][0]);
    assert.ok(Math.max(...gaps) - Math.min(...gaps) <= 1, `evenly spaced (${Math.min(...gaps)} to ${Math.max(...gaps)} frames)`);
    // A stored pulse running the wrong way is not taken back.
    const supply = quiet.findIndex((trace) => trace.supply);
    const next = makeAmbient(quiet, { cap: 110 });
    next.restore([[supply, 5, 200, 2, 0], [supply, 5, 200, 2, 1]]);
    assert.deepEqual(next.pulses.map((pulse) => pulse.inward), [true]);
  }
});

test('a phone gets a small power corner where it fits, never in MKb<3\'s way', () => {
  let found = 0;
  for (let seed = 1; seed <= 12; seed += 1) {
    const board = planBoard(39, 85, 4, seed, { cols: 39, rows: 67 });
    const { plugs, fets, coils, cans } = powerOf(board);
    assert.ok(board.chips.some((part) => part.hero), 'MKb<3 comes first');
    assert.ok(coils.length === fets.length && cans.length === fets.length && plugs.length === (fets.length ? 1 : 0));
    if (fets.length) found += 1;
  }
  assert.ok(found >= 8, `on most (${found} of 12)`);
  // On its side a phone has room for MKb<3's neighbours to reach the board, and that comes
  // first: the corner only goes in where no layout without it managed that.
  let open = 0;
  for (let seed = 1; seed <= 12; seed += 1) {
    const board = planBoard(85, 39, 4, seed, { cols: 85, rows: 34 });
    if (heartIsOpen(board)) open += 1;
    else assert.ok(board.chips.some((part) => part.hero));
  }
  assert.ok(open >= 7, `open on most phones on their side (${open} of 12)`);
});

// ---------- The connectors on the edge, and what sits by the PCH ----------

// Stage 3 (owner request, December 24, 2026): USB, HDMI and Ethernet on the board's edge,
// each with what a real one has behind it, and the PCH's BIOS chip, coin cell and reset
// button. Their data lines run in pairs since stage 7 (the same day), one trace to a pair.
const PORT_CHIP = { usb: ['D', 'HUB'], hdmi: ['D', 'GPU'], lan: ['T', 'NIC'], dp: ['D', 'GPU'] };
const WINDOWS = [[192, 95], [137, 63], [154, 73], [82, 111], [118, 75]];
const edgeBoards = WINDOWS.flatMap(([cols, rows], w) => Array.from({ length: 7 }, (_, i) => ({ cols, rows, where: `${cols}x${rows}, seed ${i + 1}`, ...planBoard(cols, rows + 13, 20, i + 1, { cols, rows }, inTurn(i + w)) })));
// Tall, narrow windows on a big screen, where MKb<3 leaves the least room for the rest.
const narrowBoards = Array.from({ length: 12 }, (_, i) => ({ cols: 64, rows: 95, where: `64x95, seed ${i + 1}`, ...planBoard(192, 108, 28, i + 1, { cols: 64, rows: 95 }, inTurn(i)) }));
const linesFrom = (board, a, b) => board.traces.filter((t) => t.chip === a && t.end === b);
const named = (board, label) => board.chips.find((part) => part.label === label);
// The rows of coupling capacitors behind the ports (the slots have some of their own).
const portRows = (board) => typed(board, 'coupling').filter((row) => !row.onCard && board.traces.some((t) => t.end === row && t.chip.through));
// The bundles from a port to the chip that runs it, in order, through whatever is between.
function portSteps(board, port) {
  const steps = [];
  for (let part = port; part && (part === port || part.through);) {
    const from = part;
    const bus = board.traces.filter((t) => t.chip === from && t.end && (t.end.through || t.end.port === port || t.end.vram)); // (a card's GPU runs all of its ports)
    if (!bus.length) break;
    steps.push(bus);
    part = bus[0].end;
  }
  return steps;
}

test('connectors sit in a row on the edge, each wired through the part behind it to the chip that runs it', () => {
  const edges = new Set();
  const seen = new Map();
  for (const board of edgeBoards) {
    const { where } = board;
    const ports = board.chips.filter((part) => part.kind === 'port');
    assert.ok(ports.length >= 1 && ports.length <= 3, `1 to 3 of them (${ports.length}), ${where}`);
    const top = ports[0].sides[0].out[1] === 1;
    edges.add(top);
    for (const port of ports) {
      seen.set(port.type, (seen.get(port.type) || 0) + 1);
      assert.equal(top ? port.y0 : port.x0, 0, `flush with the edge they share, ${where}`);
      assert.ok(port.x1 <= board.cols && port.y1 <= board.rows, `in view, ${where}`);
      const [letter, name] = PORT_CHIP[port.type];
      const guard = board.traces.filter((t) => t.chip === port && t.end).map((t) => t.end).find((part) => part.through);
      assert.ok(guard && guard.label.startsWith(letter), `${port.label} has its ${letter} part, ${where}`);
      // Several network ports have a PHY each, and share the chip behind those.
      const chip = port.type === 'lan' && ports.filter(({ type }) => type === 'lan').length > 1
        ? board.chips.find((part) => part.port === port) : named(board, name);
      if (chip.label !== name) assert.ok(chip.label === 'PHY' && (!chip.hub || ['SWITCH', 'NIC'].includes(chip.hub.label)), `${chip.label}, ${where}`);
      const steps = portSteps(board, port);
      const pairs = steps[0].length;
      assert.ok(steps[0][0].end === guard && steps[steps.length - 1][0].end === chip, `from the port to its chip, ${where}`);
      assert.ok([2, 4].includes(pairs) && steps.every((bus) => bus.length === pairs && new Set(bus.map((t) => t.end)).size === 1), `every pair goes all the way (${steps.map((bus) => bus.length)}), ${where}`);
      for (const bus of steps) assert.deepEqual(bus.map((t) => t.lane), steps[0].map((t) => t.lane));
      assert.equal(new Set(steps.flat().map((t) => t.tone)).size, 1, `one colour all the way, ${where}`);
      // Right behind the port, and the chip behind that.
      const depth = (part) => (top ? part.y0 : part.x0);
      assert.ok(depth(port) < depth(guard) && depth(guard) < depth(chip) && depth(chip) <= 30, `in line, close by, ${where}`);
      // What comes in gets somewhere: the chip reaches others, not through MKb<3.
      // (A row of resistors on a bus is no chip, but the bus goes on through it.)
      const reached = new Set([chip]);
      for (const part of reached) {
        for (const t of board.traces) {
          if (!isNet(t) || (t.chip !== part && t.end !== part)) continue;
          const other = t.chip === part ? t.end : t.chip;
          if (!other.hero && (!other.fixed || other.type === 'series')) reached.add(other);
        }
      }
      const others = [...reached].filter((part) => part !== chip && part.type !== 'series');
      assert.ok(others.length >= 4, `${name} reaches the board (${others.length} chips), ${where}`);
    }
  }
  assert.equal(edges.size, 2, 'on the left on some boots, along the top on others');
  for (const [type, without] of [['usb', 'router graphics'], ['hdmi', 'router server control'], ['lan', 'laptop graphics'], ['dp', 'desktop laptop server router control']]) {
    const able = edgeBoards.filter(({ kind }) => !without.includes(kind)).length;
    assert.ok(seen.get(type) >= able * 0.7, `${type} on most that have it (${seen.get(type)} of ${able})`);
  }
});

// Stage 7 (owner request, December 24, 2026): fast links run in pairs, and only those for a
// screen go through coupling capacitors, on the side of the chip that sends the picture.
test('a port\'s lines are pairs, well apart from each other, and a screen\'s go through capacitors', () => {
  let rows = 0;
  for (const board of edgeBoards) {
    const { where } = board;
    const paired = board.traces.filter((t) => t.pair && ![t.chip, t.end].some((part) => part.kind === 'slot' || (part.type === 'coupling' && !portRows(board).includes(part))));
    const steps = board.chips.filter((part) => part.kind === 'port').flatMap((port) => portSteps(board, port));
    assert.deepEqual(new Set(paired), new Set(steps.flat()), `those and no others, ${where}`);
    for (const bus of steps) {
      const [first] = bus;
      const lines = bus.map((t) => t.points);
      for (const t of bus) {
        for (const [part, pin] of [[t.chip, t.points[0]], [t.end, t.points[t.points.length - 1]]]) assert.ok(part.pairs.some((other) => same(other, pin)), `both pads drawn for it on ${part.label}, ${where}`);
      }
      // They run side by side, in the same shape, two cells from one to the next.
      lines.slice(1).forEach((points, i) => {
        const gaps = points.map(([x, y], k) => [x - lines[i][k][0], y - lines[i][k][1]]);
        assert.ok(points.length === lines[i].length && gaps.every((gap) => same(gap, gaps[0]) && Math.abs(gap[0]) + Math.abs(gap[1]) === 2), `side by side, ${where}`);
      });
      if (first.end.type !== 'coupling') continue;
      rows += 1;
      const caps = first.end;
      const onward = board.traces.filter((t) => t.chip === caps);
      assert.equal(onward[0].end.label, 'GPU', `by the chip that sends, ${where}`);
      assert.equal(caps.count, bus.length * 2, 'one on each line of every pair');
      assert.ok(Math.max(...onward.map(reach)) < Math.min(...bus.map(reach)) + 1, `nearer to it than to the port, ${where}`);
    }
    const screens = board.chips.filter((part) => ['hdmi', 'dp'].includes(part.type)).length;
    assert.equal(portRows(board).length, screens, `one row for each screen and none for the rest, ${where}`);
  }
  assert.ok(rows >= edgeBoards.filter(({ kind }) => ['desktop', 'laptop', 'graphics'].includes(kind)).length * 0.7, `on most boards with a screen (${rows})`);
  // USB's own supply comes in on one side of its pairs and goes back to ground on the other.
  for (const board of edgeBoards) {
    for (const port of typed(board, 'usb')) {
      const ground = board.traces.filter((t) => t.chip === port && t.ground);
      assert.ok(ground.length === 1 && ground[0].via && ground[0].tone === 'gold', `its ground, ${board.where}`);
    }
  }
});

// ---------- The other connectors ----------

// Stage 8 (owner request, December 25, 2026): what else plugs into a real board. Slots for
// cards, the disks' sockets, the main power plug, fans' plugs, ribbon cables, and pin headers
// in two rows. Each is wired to a chip that would run it, its data and power going the way
// they really do.
const roomyBoards = edgeBoards.filter((board) => board.cols === 192);
const long = (part) => (part.x1 - part.x0 > part.y1 - part.y0 ? 0 : 1); // along x or along y
const farEnd = (t) => t.points[t.points.length - 1];
const scaleBy = ([x, y], k) => [x * k, y * k];

test('a card slot has pairs of its own out to it and back, the ones out through capacitors by the chip', () => {
  const seen = {};
  for (const board of [...desktops, ...edgeBoards]) {
    const { where = 'desktop' } = board;
    const slots = board.chips.filter((part) => part.type === 'pcie' || part.type === 'm2');
    // (A second drive at 1080p, where there is room for it, makes three.)
    assert.ok(slots.length <= 3 && new Set(slots.map((slot) => slot.label)).size === slots.length, `one to three, ${where}`);
    const onTop = board.chips.find((part) => part.kind === 'port').sides[0].out[1] === 1;
    for (const slot of slots) {
      const kind = slot.type === 'm2' ? 'M.2' : slot.label; // (M.2_1 and on where there are more)
      seen[kind] = (seen[kind] || 0) + 1;
      const into = board.traces.filter((t) => t.end === slot);
      // (An M.2 slot's go on to the drive in it, the next test, and one to its light, stage 11.)
      assert.ok(board.traces.every((t) => t.chip !== slot || onCard(t) || (slot.type === 'm2' && t.end && t.end.light)) && into.every((t) => t.pair), `paired lines and nothing else, ${where}`);
      // A graphics card's own drive is on lanes of the slot the card goes in: straight from its
      // contacts, and what the other board sends has been through capacitors there already.
      if (board.kind === 'graphics') {
        const [edge] = typed(board, 'edge');
        assert.ok(into.length === 4 && into.every((t) => t.chip === edge), `from the contacts, ${where}`);
        assert.deepEqual([slot, edge].map((to) => into.filter((t) => t.toward === to).length), [2, 2], `half each way, ${where}`);
        assert.equal(new Set(into.map((t) => t.tone)).size, 1, `one colour, ${where}`);
        continue;
      }
      const rows = [...new Set(into.map((t) => t.chip).filter((part) => part.type === 'coupling'))];
      const back = into.filter((t) => t.chip.type !== 'coupling');
      assert.equal(rows.length, 1, `one row of capacitors, ${where}`);
      const [row] = rows;
      const host = back[0].chip;
      const [out, on] = [board.traces.filter((t) => t.end === row), board.traces.filter((t) => t.chip === row)];
      assert.ok(back.every((t) => t.chip === host) && out.every((t) => t.chip === host) && host.kind === 'qfp' && !host.hero, `all to one chip, ${where}`);
      assert.ok(out.length === on.length && on.length === back.length, `as many out as back, ${where}`);
      assert.equal(back.length, slot.label === 'PCIE X1' ? 1 : 2, where);
      assert.ok(out.every((t) => t.toward === row) && on.every((t) => t.toward === slot) && back.every((t) => t.toward === host), `each one way only, ${where}`);
      assert.equal(new Set([...out, ...on, ...back].map((t) => t.tone)).size, 1, `one colour, ${where}`);
      assert.ok(Math.max(...out.map(reach)) < Math.min(...on.map(reach)) + 1, `nearer the chip that sends, ${where}`);
      // A card's own sockets have to line up with the ports: it runs in from their edge.
      if (slot.type === 'pcie') assert.equal(long(slot), onTop ? 1 : 0, `square to the ports' edge, ${where}`);
    }
    // An M.2 card lies flat: nothing under it but copper, and a post holds its far end. The
    // only parts and lines there are its own.
    assert.equal(board.cards.length, slots.filter((slot) => slot.type === 'm2').length);
    const under = (card, [x, y]) => x >= card.x0 && x <= card.x1 && y >= card.y0 && y <= card.y1;
    for (const card of board.cards) {
      for (const part of board.chips.filter((one) => !one.onCard)) assert.ok(part.x1 < card.x0 || part.x0 > card.x1 || part.y1 < card.y0 || part.y0 > card.y1, `no ${part.kind} under a card, ${where}`);
      for (const t of board.traces.filter((one) => !onCard(one))) assert.ok(!t.points.some((point) => under(card, point)), `no line under a card, ${where}`);
      const copper = board.pours.filter((point) => under(card, point)).length;
      assert.ok(copper > (card.x1 - card.x0) * (card.y1 - card.y0) * 0.85, `on solid copper, ${where}`);
      assert.ok(card.posts.length && card.posts.every((post) => under(card, post.at)), `a post at its end, ${where}`);
      for (const { text } of card.posts) assert.ok(board.print.texts.some((one) => one.text === text), `its size by the post, ${where}`);
    }
  }
  assert.deepEqual(Object.keys(seen).sort(), ['M.2', 'PCIE X1', 'PCIE X16', 'PCIE X4'], JSON.stringify(seen));
  // Owner request, December 25, 2026: a desktop's board had come up without a drive. (Not
  // asked of a smaller one, which cannot always lay one flat.) A graphics card has one as well
  // since the owner missed it there too, the same day.
  for (const board of roomyBoards) assert.equal(board.chips.some((part) => part.type === 'm2'), board.kind !== 'router', `a drive on every full-size board but a router's, ${board.where}`);
});

// Owner request, December 25, 2026: an empty M.2 slot looked odd, so there is a drive in it.
// One drive and the socket it is in, checked; returns the size it is.
const inDrive = ({ drive }) => (part) => part.x0 > drive.x0 - 1 && part.x1 < drive.x1 + 1 && part.y0 > drive.y0 - 1 && part.y1 < drive.y1 + 1;
function checkDrive(board, card) {
  const { drive, out, posts, name } = card;
  const own = board.chips.filter((part) => part.onCard && inDrive(card)(part));
  const slot = typed(board, 'm2').find((one) => same(one.notch, card.notch));
  for (const t of board.traces.filter((one) => own.includes(one.chip) || own.includes(one.end))) assert.ok(t.points.every(([x, y]) => x >= drive.x0 && x <= drive.x1 && y >= drive.y0 && y <= drive.y1), 'its lines on the card');
  // The screw is at the far end of the drive, and no post is hidden under it.
  const along = ([x, y]) => x * out[0] + y * out[1];
  const end = Math.max(along([drive.x0, drive.y0]), along([drive.x1, drive.y1]));
  assert.ok(along(posts[0].at) === end && posts.every((post) => along(post.at) >= end), 'its screw, then any post for a longer one');
  const [ctrl] = own.filter((part) => part.label === 'CTRL');
  const [caps] = own.filter((part) => part.type === 'coupling');
  const nands = own.filter((part) => part.label === 'NAND');
  assert.ok(ctrl && caps && nands.length === { 2230: 1, 2242: 2, 2280: 4 }[posts[0].text] && own.length === 2 + nands.length, 'a controller, capacitors and memory');
  // Straight on through the socket, on the same pairs both ways.
  const [sent, got] = [linesFrom(board, slot, ctrl), linesFrom(board, slot, caps)];
  assert.ok(sent.length === 2 && sent.every((t) => t.pair && t.toward === ctrl), 'in to the controller');
  assert.ok(got.length === 2 && got.every((t) => t.toward === slot) && linesFrom(board, caps, ctrl).every((t) => t.pair && t.toward === caps), 'back out through the capacitors');
  const before = board.traces.filter((t) => t.end === slot);
  const lanesOf = (list) => list.map((t) => t.lane).sort().join();
  assert.equal(lanesOf(before.filter((t) => t.toward === slot)), lanesOf(sent));
  assert.equal(lanesOf(before.filter((t) => t.toward !== slot)), lanesOf(got));
  assert.equal(new Set([...before, ...sent, ...got].map((t) => t.tone)).size, 1, 'one net, one colour');
  // Each memory chip on a bus from the controller, or on a full-sized one from the chip in
  // front of it, which the bus runs on from (owner request, December 27, 2026).
  for (const nand of nands) {
    const from = [ctrl, ...nands].filter((part) => linesFrom(board, part, nand).length >= 3);
    assert.ok(from.length === 1 && (from[0] === ctrl || posts[0].text === '2280'), 'its memory on a bus');
  }
  assert.ok(own.every((part) => !part.ref), 'none of it is in the board\'s own numbering');
  assert.ok(board.print.texts.some((one) => one.text === name.text), 'its name on it');
  return posts[0].text;
}

test('an M.2 slot has a drive in it, whose controller takes what is sent and has memory behind it', () => {
  const lengths = new Set();
  let drives = 0;
  for (const board of [...desktops, ...edgeBoards]) {
    const own = board.chips.filter((part) => part.onCard);
    if (!board.cards.length) assert.equal(own.length, 0);
    assert.ok(own.every((part) => board.cards.some((card) => inDrive(card)(part))), 'all of it on a card');
    for (const card of board.cards) {
      drives += 1;
      lengths.add(checkDrive(board, card));
    }
  }
  assert.ok(drives >= 5 && lengths.size === 2, `both lengths (${drives} drives, ${[...lengths]})`);
});

// Owner requests, December 27, 2026: at 4K the board could be filled out better, "maybe two
// m.2s and have them more full sized", and then "3 m.2's in the 4k version comfortably", the
// same at 1440p if they fit, and at 1080p two or one. (At 125% a 4K screen still shows 307 by
// 164 cells.)
test('a 4K screen has three drives, all full-sized, with slots of their own sizes beside them', () => {
  let made = 0;
  for (const [cols, rows, seed] of [[384, 203, SEED * 10 + 1], [307, 164, SEED * 10 + 2], [384, 216, SEED * 10 + 3]]) {
    // As many main parts as the page asks for there (MAX_PARTS in ui/bg-circuit.js grows past 1440p).
    const px = cols * rows * 100;
    const board = { cols, rows, ...planBoard(cols, rows, Math.min(Math.round(40 * px / (2560 * 1440)), Math.round(px / 75000)), seed, { cols, rows }) };
    const where = `${cols}x${rows}, seed ${seed}`;
    // Every rule a smaller board keeps, on all of that.
    const lacks = EVERY.filter((what) => !board.chips.some((part) => part.label === what || part.type === what || part.kind === what || part[what]));
    assert.deepEqual(lacks, [], where);
    assert.ok(heartIsOpen(board), `open round MKb<3, ${where}`);
    const seen = new Set();
    const crossed = new Set();
    for (const trace of board.traces) {
      const { cells, crossings } = walk(trace.points);
      for (const cell of cells) {
        assert.ok(!seen.has(cell), `point ${cell} used twice, ${where}`);
        seen.add(cell);
      }
      for (const crossing of crossings) {
        assert.ok(!crossed.has(crossing), `diagonals cross at ${crossing}, ${where}`);
        crossed.add(crossing);
      }
    }
    const ends = board.traces.flatMap((trace) => [`${trace.points[0]}`, ...(trace.end ? [`${trace.points[trace.points.length - 1]}`] : [])]);
    assert.equal(new Set(ends).size, ends.length, `one wire per pin, ${where}`);
    for (const part of board.chips) assert.ok(pinsOf(part).length && pinsOf(part).every((pin) => ends.includes(pin)), `no bare pads, ${where}`);
    checkDrives(board, where, 3, '2280');
    made += typed(board, 'pcie').length >= 2 ? 1 : 0;
  }
  assert.ok(made >= 2, `more than one card slot on most (${made})`);
});

// The drives on one board: `count` of them, each checked (checkDrive) and of `size` if given,
// numbered from the one nearest MKb<3 as on a real board, their cards clear of each other and
// in view, and no two slots printed alike.
function checkDrives(board, where, count, size = null) {
  const drives = typed(board, 'm2');
  assert.equal(drives.length, count, where);
  assert.equal(board.cards.length, count, where);
  for (const card of board.cards) {
    const length = checkDrive(board, card);
    if (size) assert.equal(length, size, where);
    assert.ok(card.x1 <= board.cols && card.y1 <= board.rows, `in view, ${where}`);
    for (const other of board.cards.filter((one) => one !== card)) assert.ok(card.x1 < other.x0 || other.x1 < card.x0 || card.y1 < other.y0 || other.y1 < card.y0, `cards apart, ${where}`);
  }
  const hero = board.chips.find((part) => part.hero);
  const near = (part) => Math.hypot(centre(part)[0] - centre(hero)[0], centre(part)[1] - centre(hero)[1]);
  const names = count > 1 ? Array.from({ length: count }, (_, i) => `M.2_${i + 1}`) : ['M.2'];
  assert.deepEqual([...drives].sort((a, b) => near(a) - near(b)).map((slot) => slot.label), names, where);
  const slots = board.chips.filter((part) => part.kind === 'slot');
  assert.equal(new Set(slots.map((slot) => slot.label)).size, slots.length, where);
}

// And then (December 27, 2026) "make sure the 2k m.2s are also full sized and that the 1k is also
// full sized we don't want the short sized m.2s": full-sized from a whole 1080p screen up (the
// wallpaper's, or a browser's full-screen), where they fit. In an ordinary 1080p window (192 by
// 95) one only fitted at the cost of a drive missing from one board in fifteen, so the shorter
// ones stay there and below.
test('a 1440p screen has three full-sized drives too, a whole 1080p screen one or two, and a 1080p window one or two shorter ones', () => {
  for (const [cols, rows] of [[256, 130], [256, 144]]) {
    for (let k = 1; k <= 3; k += 1) {
      const board = { cols, rows, ...planBoard(cols, 144, 40, SEED * 20 + k, { cols, rows }) };
      checkDrives(board, `${cols}x${rows}, seed ${SEED * 20 + k}`, 3, '2280');
    }
  }
  for (const [rows, k] of [[108, 1], [108, 2], [104, 3]]) {
    const board = { cols: 192, rows, ...planBoard(192, 108, 28, SEED * 30 + k, { cols: 192, rows }) };
    const where = `192x${rows}, seed ${SEED * 30 + k}`;
    const lacks = EVERY.filter((what) => !board.chips.some((part) => part.label === what || part.type === what || part.kind === what || part[what]));
    assert.deepEqual(lacks, [], where);
    const drives = typed(board, 'm2').length;
    assert.ok(drives >= 1 && drives <= 2, `${drives}, ${where}`);
    checkDrives(board, where, drives, '2280');
  }
  const counts = { 1: 0, 2: 0 };
  for (const board of [...desktops, ...edgeBoards.filter((one) => one.cols === 192)].filter((one) => ['desktop', 'server', 'control'].includes(one.kind))) {
    const drives = typed(board, 'm2').length;
    assert.ok(drives >= 1 && drives <= 2, `${drives}, ${board.where || 'desktop'}`);
    counts[drives] += 1;
    checkDrives({ ...board, cols: board.cols || 192, rows: board.rows || 95 }, board.where || 'desktop', drives);
  }
  assert.ok(counts[1] > 0, JSON.stringify(counts));
});

test('a slot\'s data goes out on its own pairs and comes back on the others', () => {
  const moved = { out: 0, back: 0, in: 0, written: 0 };
  for (const board of [...roomyBoards, ...desktops]) {
    const links = linksOf(board);
    const traffic = makeTraffic(links, { target: 12 });
    for (let t = 0; t < 40 * 20; t += 1) traffic.tick(0.05);
    for (const { from, to, cause } of traffic.log) {
      if (to.type === 'pcie' || to.type === 'm2') {
        assert.equal(from.type, board.kind === 'graphics' && !from.onCard ? 'edge' : 'coupling', 'through the capacitors by whichever end sends it');
        moved.out += 1;
      }
      if (from.type === 'pcie') {
        assert.equal(to.kind, 'qfp', 'straight back to the chip');
        moved.back += 1;
      }
      // What comes into an M.2 slot from one side goes on out of the other.
      if (from.type === 'm2') {
        assert.ok(cause.to === from && Boolean(cause.from.onCard) !== Boolean(to.onCard), 'through to the other side');
        moved[to.onCard ? 'in' : 'back'] += 1;
      }
      if (to.label === 'NAND') moved.written += 1;
      if (from.label === 'LCD' || to.label === 'CAM') assert.fail('a screen sends nothing, a camera is sent nothing');
    }
  }
  assert.ok(Object.values(moved).every((n) => n > 5), JSON.stringify(moved));
});

test('disks plug in at the edge, each on a pair out and a pair back to one chip', () => {
  let found = 0;
  for (const board of edgeBoards) {
    const { where } = board;
    const ports = typed(board, 'sata');
    assert.ok(ports.length <= 2, where);
    if (!ports.length) continue;
    found += 1;
    const chip = named(board, 'HBA');
    assert.ok(chip, `the chip that runs them, ${where}`);
    for (const port of ports) {
      assert.equal(Math.min(port.x0, port.y0), 0, `flush with the edge, ${where}`);
      const out = linesFrom(board, port, board.traces.find((t) => t.chip === port).end);
      assert.ok(out.length === 2 && out.every((t) => t.pair && t.end.type === 'coupling'), `two pairs, through capacitors, ${where}`);
      const on = linesFrom(board, out[0].end, chip);
      assert.deepEqual(on.map((t) => t.lane), out.map((t) => t.lane), `on to its chip, ${where}`);
    }
  }
  const able = edgeBoards.filter(({ kind }) => kind === 'desktop' || kind === 'server').length;
  assert.ok(found >= able * 0.4, `on some (${found} of ${able})`);
});

test('the main power plug stands by an edge: a row of grounds, and each supply on its own copper', () => {
  let found = 0;
  let printedVolts = 0; // supplies with their voltage printed by them
  for (const board of [...desktops, ...edgeBoards]) {
    const plugs = typed(board, 'atx');
    assert.ok(plugs.length <= 1);
    for (const plug of plugs) {
      found += 1;
      const [grounds, inner] = plug.sides;
      assert.ok(Math.min(plug.x0, plug.y0) <= 6, 'at an edge that stays put when the window changes');
      assert.equal(plug.contacts.length, 24);
      const lines = board.traces.filter((t) => t.chip === plug || t.end === plug);
      const at = (pin) => lines.find((t) => same(t.chip === plug ? t.points[0] : farEnd(t), pin));
      assert.ok(grounds.pins.length === 12 && grounds.pins.every((pin) => at(pin).chip === plug && !at(pin).end && at(pin).tone === 'gold'), 'every outer pin to ground');
      const supplies = inner.pins.map(at).filter((t) => t.inside);
      const areas = supplies.map((t) => board.areas.find((area) => area.lines.includes(t)));
      assert.ok(supplies.length === 3 && new Set(areas).size === 3 && areas.every((area) => area.lines.length === 1), 'three supplies, an area each');
      assert.ok(supplies.every((t) => t.via && t.flow === 'drive' && t.signal === 'power'), 'in from the plug and down to a plane');
      const middle = [(plug.x0 + plug.x1) * 5, (plug.y0 + plug.y1) * 5];
      printedVolts += ['3V3', '5V', '12V'].filter((text) => board.print.texts.some((one) => one.text === text && Math.max(Math.abs(one.x - middle[0]), Math.abs(one.y - middle[1])) < 180)).length;
      // The other two inner pins switch the supply on and say it is steady: slow lines.
      for (const t of inner.pins.map(at).filter((one) => !one.inside && one.end)) assert.ok(t.end === plug && t.chip.kind === 'qfp' && !t.chip.hero && ['drive', 'press'].includes(t.flow));
    }
  }
  assert.ok(found >= 3, `on some of the big boards (${found})`);
  assert.ok(printedVolts >= found * 3 * 0.9, `their voltages printed by them (${printedVolts} of ${found * 3})`);
});

test('a fan\'s plug has all four of its lines: ground, supply, its speed back and the line that sets it', () => {
  let sensed = 0;
  let fans = 0;
  for (const board of edgeBoards) {
    const { where } = board;
    for (const fan of typed(board, 'fan')) {
      fans += 1;
      const pins = fan.sides[0].pins;
      assert.equal(pins.length, 4, where);
      const [ground, supply, tick, set] = [0, 1, 2, 3].map((i) => {
        const pin = same(pins[0], fan.first) ? pins[i] : pins[3 - i];
        return board.traces.find((t) => (t.chip === fan && same(t.points[0], pin)) || (t.end === fan && same(farEnd(t), pin)));
      });
      assert.ok([ground, supply].every((t) => !t || (t.chip === fan && t.via && t.signal === 'power')) && supply.flow === 'press', `power up through a via, ${where}`);
      // At least one of the two gets through to a chip; the other may be left at a via.
      assert.ok([tick, set].some((t) => t.end === fan && t.chip.kind === 'qfp'), `minded by a chip, ${where}`);
      if (set.end === fan) assert.ok(set.flow === 'drive' && set.tone === 'gold', `out to the fan, ${where}`);
      if (tick.end !== fan) continue;
      sensed += 1;
      assert.ok(tick.flow === 'press' && tick.signal === 'data' && tick.tone !== 'gold', `back from the fan, ${where}`);
    }
  }
  assert.ok(fans >= edgeBoards.filter(({ kind }) => kind !== 'router').length * 0.8, `on nearly every board that has them (${fans})`);
  assert.ok(sensed >= fans * 0.4, `most with their speed sent back (${sensed} of ${fans})`);
});

test('a ribbon cable\'s socket has one tight bus straight to its chip', () => {
  let found = 0;
  for (const board of edgeBoards) {
    for (const socket of typed(board, 'ribbon')) {
      found += 1;
      const bus = board.traces.filter((t) => t.chip === socket && isNet(t));
      assert.ok(bus.length >= 6 && bus.every((t) => t.end === bus[0].end && t.bus === bus[0].bus), `one bus, ${board.where}`);
      assert.ok(['LCD', 'CAM', 'KBD'].includes(socket.label), socket.label);
      assert.ok(socket.x0 === 2 || socket.y0 === 2, `by an edge, ${board.where}`);
    }
  }
  // (64% over many boots, and nearly always on a full-size one: `always`, further down.)
  assert.ok(found >= edgeBoards.filter(({ kind }) => kind === 'laptop').length * 0.45, `on about half the laptops' boards or more (${found})`);
});

test('most pin headers have two rows, numbered across, and no two go by one name', () => {
  let [one, two, keyed] = [0, 0, 0];
  for (const board of [...desktops, ...edgeBoards]) {
    const said = [];
    for (const header of board.chips.filter((part) => part.kind === 'header')) {
      const name = board.print.texts.find(({ text }) => text.startsWith(`${header.ref} `));
      if (name) said.push(name.text.split(' ')[1]);
      if (header.rows !== 2) { one += 1; continue; }
      two += 1;
      const [a, b] = header.sides;
      const across = a.out[0] ? 0 : 1;
      assert.ok(a.pins.every((pin) => pin[across] === a.pins[0][across]) && b.pins.every((pin) => pin[across] === a.pins[0][across] + 2), 'two cells apart');
      assert.ok(a.pins.length === header.columns && header.columns - b.pins.length <= 1, 'at most one pin left out');
      if (b.pins.length < a.pins.length) keyed += 1;
    }
    assert.equal(new Set(said).size, said.length, said.join());
  }
  assert.ok(two > one && keyed > 0, `${two} double, ${one} single, ${keyed} keyed`);
});

// Zigzags (stage 7): a line folded up so that it is as long as the longest beside it.
const cellsLong = (t) => (t.path || t.points).slice(1).reduce((n, [x, y], i) => n + Math.hypot(x - (t.path || t.points)[i][0], y - (t.path || t.points)[i][1]), 0);
test('a chip with memory of its own has it on lines folded to exactly the same length', () => {
  for (const board of [...desktops, ...edgeBoards]) {
    const hosts = board.chips.filter((part) => part.memory);
    assert.ok(hosts.length <= 1);
    // (A graphics card's GPU has its own kind: further down.)
    if (desktops.includes(board)) assert.equal(hosts.length, board.kind === 'graphics' ? 0 : 1, 'on every desktop');
    for (const host of hosts) {
      assert.ok(!host.hero && host.kind === 'qfp');
      const { memory } = host;
      const bus = board.traces.filter((t) => isNet(t) && [t.chip, t.end].includes(memory));
      assert.ok(bus.length >= 5 && bus.every((t) => t.chip === host && t.end === memory && t.path), 'wired to its chip and nothing else');
      const long = bus.map(cellsLong);
      assert.ok((Math.max(...long) - Math.min(...long)) * PX < 0.01, `all as long (${long.map((n) => n.toFixed(2))})`);
      const legs = bus.map((t) => (t.path.length - t.points.length) / 4);
      assert.ok(Math.min(...legs) >= 8 && new Set(legs).size > 1, `well folded, each as much as it needs (${legs})`);
    }
  }
  const laptops = edgeBoards.filter((board) => board.cols === 154);
  assert.ok(laptops.filter((board) => board.chips.some((part) => part.memory)).length >= laptops.length / 2, 'on most laptops too');
});

test('data sent down a chip\'s memory lines together lands together', () => {
  let shared = 0;
  for (const board of desktops.slice(0, 4)) {
    const { memory } = board.chips.find((part) => part.memory);
    // Each line as long as it is drawn, as on the page (linksOf only stands in for that).
    const links = linksOf(board).map((link) => ({ ...link, lines: link.lines.map((line) => ({ ...line, length: Number((cellsLong(line) * PX).toFixed(6)) })) }));
    const traffic = makeTraffic(links, { target: 16 });
    const landed = new Map(); // transfer and beat -> the ticks its pulses landed on
    let before = new Set();
    for (let t = 0; t < 60 * 60; t += 1) {
      traffic.tick(1 / 60);
      const now = new Set(traffic.pulses.filter((p) => [p.trace.chip, p.trace.end].includes(memory)));
      for (const pulse of before) {
        if (now.has(pulse)) continue;
        if (!landed.has(pulse.transfer)) landed.set(pulse.transfer, []);
        landed.get(pulse.transfer).push(t);
      }
      before = now;
    }
    for (const [transfer, ticks] of landed) {
      if (before.size && [...before].some((pulse) => pulse.transfer === transfer)) continue; // still on its way
      if (transfer.lanes.length > 1) shared += 1;
      assert.equal(ticks.length, transfer.lanes.length * transfer.packets);
      assert.equal(new Set(ticks).size, transfer.packets, 'every beat on all of its lines at once');
    }
  }
  assert.ok(shared >= 10, `often enough to see it (${shared})`);
});

test('any other folded line makes up the whole difference to its bus, and none of them are MKb<3\'s', () => {
  let folded = 0;
  for (const board of [...desktops, ...edgeBoards, ...boards]) {
    for (const trace of board.traces.filter((t) => t.path)) {
      for (const part of [trace.chip, trace.end]) assert.ok(isNet(trace) && !part.hero && part.kind !== 'header' && part.label !== 'PWM', 'a fast bus between chips');
      assert.ok(same(trace.path[0], trace.points[0]) && same(trace.path[trace.path.length - 1], trace.points[trace.points.length - 1]), 'from the same pin to the same pin');
      if (trace.chip.memory === trace.end) continue;
      folded += 1;
      // A line through a row of resistors is one line, both halves of it.
      const row = [trace.chip, trace.end].find((part) => part.type === 'series');
      const whole = row
        ? board.traces.filter((t) => t.end === row).map((t) => [t, board.traces.find((other) => other.chip === row && other.lane === t.lane)])
        : trace.bus.map((t) => [t]);
      const long = whole.map((line) => line.reduce((n, t) => n + cellsLong(t), 0));
      const mine = long[whole.findIndex((line) => line.includes(trace))];
      assert.ok(Math.abs(Math.max(...long) - mine) * PX < 0.01, `as long as the longest (${mine.toFixed(2)} of ${Math.max(...long).toFixed(2)})`);
      assert.ok((trace.path.length - trace.points.length) / 4 >= 6, 'three folds or more');
    }
  }
  assert.ok(folded >= 20, `there are some (${folded})`);
});

test('a folded line keeps clear of itself and of everything round it', () => {
  for (const board of [...desktops, ...edgeBoards]) {
    const copper = new Set(board.pours.map(String));
    const folded = board.traces.filter((t) => t.path);
    const others = new Map();
    for (const trace of board.traces) {
      for (const [x, y] of spotsOn(trace)) {
        const key = `${Math.floor(x / 20)},${Math.floor(y / 20)}`;
        if (!others.has(key)) others.set(key, []);
        others.get(key).push([trace, x, y]);
      }
    }
    for (const trace of folded) {
      const spots = spotsOn(trace);
      let along = 0;
      const far = spots.map(([x, y], i) => (along += i ? Math.hypot(x - spots[i - 1][0], y - spots[i - 1][1]) : 0));
      spots.forEach(([x, y], i) => {
        assert.ok(!copper.has(`${[Math.round(x / PX), Math.round(y / PX)]}`), 'off the pour');
        for (let k = i + 1; k < spots.length; k += 1) if (far[k] - far[i] > 14 && far[k] - far[i] < 80) assert.ok(Math.hypot(spots[k][0] - x, spots[k][1] - y) > 5.4, 'its legs stay apart');
        for (let kx = -1; kx <= 1; kx += 1) {
          for (let ky = -1; ky <= 1; ky += 1) {
            for (const [other, ox, oy] of others.get(`${Math.floor(x / 20) + kx},${Math.floor(y / 20) + ky}`) || []) {
              if (other !== trace) assert.ok(Math.hypot(ox - x, oy - y) > 5.5, `${Math.hypot(ox - x, oy - y).toFixed(1)} px from another line at ${Math.round(x)},${Math.round(y)}`);
            }
          }
        }
        for (const part of board.chips) {
          if (part !== trace.chip && part !== trace.end) assert.ok(!overlap({ x0: x, y0: y, x1: x, y1: y }, { x0: part.x0 * PX, y0: part.y0 * PX, x1: part.x1 * PX, y1: part.y1 * PX }, 5), `clear of ${part.ref}`);
        }
      });
    }
  }
});

test('data runs straight through the part behind a port, and a picture only goes out', () => {
  let through = 0;
  let pictures = 0;
  for (const board of edgeBoards.filter((_, i) => i % 3 === 0)) {
    const links = linksOf(board);
    const traffic = makeTraffic(links, { target: 12 });
    for (let t = 0; t < 40 * 20; t += 1) traffic.tick(0.05);
    const lanes = (transfer) => [...transfer.lanes].sort().join();
    for (const transfer of traffic.log) {
      if (transfer.from.through) {
        through += 1;
        assert.ok(transfer.cause && transfer.cause.to === transfer.from, 'it never starts data of its own');
        assert.notEqual(transfer.link, transfer.cause.link, 'and never sends it back');
        assert.equal(transfer.packets, transfer.cause.packets, 'as much as came in');
        const came = lanes(transfer.cause).split(',');
        assert.ok(lanes(transfer).split(',').every((lane) => came.includes(lane)), 'on the lines it came in on');
      }
      if (transfer.from.type === 'hdmi') assert.fail('nothing comes back from a screen');
      if (transfer.to.type === 'hdmi') pictures += 1;
    }
  }
  assert.ok(through > 100, `plenty goes through (${through})`);
  assert.ok(pictures > 10, `pictures go out (${pictures})`);
});

test('the PCH has its BIOS chip and coin cell, and a reset button stands by an edge', () => {
  let cells = 0;
  let buttons = 0;
  for (const board of edgeBoards) {
    const { where } = board;
    const pch = named(board, 'PCH');
    const bios = named(board, 'BIOS');
    assert.ok(bios, `a BIOS chip, ${where}`);
    const nets = board.traces.filter((t) => isNet(t) && (t.chip === bios || t.end === bios));
    assert.equal(nets.length, 4, `its four lines, ${where}`);
    assert.ok(nets.every((t) => t.chip === pch && reach(t) <= 14), `straight to the PCH, close by, ${where}`);
    const cell = named(board, 'CR2032');
    if (board.kind === 'graphics') assert.ok(!cell && !named(board, 'RST'), `the board a card plugs into has those, ${where}`);
    if (cell) {
      cells += 1;
      const [[plus], [minus]] = wiresOf(board, cell);
      assert.ok(plus.end === pch && plus.tone === 'gold', `it feeds the PCH, ${where}`);
      assert.ok(minus.via && !minus.end, `and its other side is ground, ${where}`);
    }
    const button = named(board, 'RST');
    if (button) {
      buttons += 1;
      const [[line], [ground]] = wiresOf(board, button);
      assert.ok(line.end === button && line.chip.kind === 'qfp' && line.tone === 'gold', `it resets a chip, ${where}`);
      assert.ok(ground.via && !ground.end);
      assert.ok(Math.min(button.x0, button.y0, board.cols - button.x1) <= 7, `within reach of a finger, ${where}`);
    }
  }
  const able = edgeBoards.filter(({ kind }) => kind !== 'graphics').length;
  assert.ok(cells >= able * 0.75, `a coin cell on most (${cells} of ${able})`);
  // (74% over many boots, but half as often on a server's or desktop's small board as on a big one.)
  assert.ok(buttons >= able * 0.55, `a reset button on most (${buttons} of ${able})`);
});

test('the coin cell only ever feeds its chip, and the reset line only runs in', () => {
  let fed = 0;
  let pressed = 0;
  for (const board of edgeBoards.filter((_, i) => i % 3 === 0)) {
    const ambient = makeAmbient(quietOf(board), { cap: 110 });
    const seen = new Set();
    for (let t = 0; t < 30 * 20; t += 1) {
      ambient.tick(0.05);
      for (const pulse of ambient.pulses) {
        if (seen.has(pulse)) continue;
        seen.add(pulse);
        const { chip, end } = pulse.trace;
        if (chip.type === 'cell' && end) { fed += 1; assert.equal(pulse.inward, false, 'away from the cell'); }
        if (end && end.type === 'button') { pressed += 1; assert.equal(pulse.inward, true, 'in to the chip'); }
      }
    }
  }
  assert.ok(fed > 0 && pressed > 0, `both carry something (${fed}, ${pressed})`);
});

test('an Ethernet port has a light that stays on and one that blinks with its data', () => {
  const board = edgeBoards.find((b) => named(b, 'LAN'));
  const port = named(board, 'LAN');
  const leds = makeLeds(board.chips);
  const [link, activity] = port.lamps.map((lamp) => leds.leds.find((led) => led.part === lamp));
  assert.ok(link.level > 0.5 && activity.level === 0);
  for (const { part } of [link, activity]) assert.ok(part.x0 >= port.x0 && part.x0 <= port.x1 && part.y0 >= port.y0 && part.y0 <= port.y1, 'in the socket');
  leds.poke(port);
  assert.equal(activity.level, 1);
  for (let t = 0; t < 60; t += 1) leds.tick(0.05);
  assert.ok(link.level > 0.5 && activity.level === 0);
});

test('mounting holes go in the corners first', () => {
  for (const board of edgeBoards) {
    const near = (x, y) => board.holes.some(([hx, hy]) => Math.abs(hx - x) <= 13 && Math.abs(hy - y) <= 13);
    const corners = [near(0, 0), near(board.cols, 0), near(0, board.rows), near(board.cols, board.rows)].filter(Boolean).length;
    assert.ok(corners >= 1, `${corners} corners, ${board.where}`);
  }
  const all = edgeBoards.map((board) => [[0, 0], [board.cols, 0], [0, board.rows], [board.cols, board.rows]]
    .filter(([x, y]) => board.holes.some(([hx, hy]) => Math.abs(hx - x) <= 13 && Math.abs(hy - y) <= 13)).length);
  assert.ok(all.reduce((n, v) => n + v, 0) / all.length >= 2, `two or more on average (${all})`);
});

// ---------- The print, copper widths and edges ----------

// Stage 4 (owner request, December 24, 2026), from a second review, of 34 real boards: part
// numbers and names printed beside things, wide copper where the power runs, a row of vias
// along the edge and the dots a placing machine lines the board up by.
const PX = 10; // px to a cell, as in bg-circuit.js
const printed = [...desktops, ...edgeBoards, ...boards];
const textBox = ({ text, x, y, size, turned }) => {
  const long = text.length * size * 0.62;
  const [w, h] = turned ? [size, long] : [long, size];
  return { text, x0: x - w / 2, y0: y - h / 2, x1: x + w / 2, y1: y + h / 2 };
};
const boxAround = (points) => ({ x0: Math.min(...points.map(([x]) => x)), y0: Math.min(...points.map(([, y]) => y)), x1: Math.max(...points.map(([x]) => x)), y1: Math.max(...points.map(([, y]) => y)) });
const overlap = (a, b, gap = 0) => a.x0 - gap < b.x1 && a.x1 + gap > b.x0 && a.y0 - gap < b.y1 && a.y1 + gap > b.y0;
// Spots every 2 px along a trace, each with half the copper's width.
// (A pair's two lines stand 2 px either side of it.)
const spotsOn = (trace) => (trace.path || trace.points).slice(1).flatMap(([x, y], i) => {
  const [fx, fy] = (trace.path || trace.points)[i];
  const steps = Math.ceil(Math.max(Math.abs(x - fx), Math.abs(y - fy)) * 5);
  return Array.from({ length: steps + 1 }, (_, k) => [(fx + ((x - fx) * k) / steps) * PX, (fy + ((y - fy) * k) / steps) * PX, trace.width / 2 + (trace.pair ? 2 : 0)]);
});

test('every part has a number of its own, by kind, counted in reading order', () => {
  const LETTER = {
    res: 'R', shunt: 'R', cap: 'C', coupling: 'C', round: 'C', can: 'C', bulk: 'C', led: 'D', guard: 'D', diode: 'D', crystal: 'Y', coil: 'L', bead: 'FB', fuse: 'F', fet: 'Q', reg: 'U', plug: 'J', cell: 'BT', button: 'SW', magnetics: 'T', atx: 'J', fan: 'J', match: 'L', digits: 'DS', antenna: 'ANT', vram: 'U',
    relay: 'K', flyback: 'D', tell: 'D', driver: 'Q', dip: 'SW', buzzer: 'BZ', jumper: 'JP',
  };
  for (const board of printed) {
    const chips = board.chips.filter((part) => !part.onCard);
    assert.equal(new Set(chips.map((part) => part.ref)).size, chips.length, 'no two alike');
    const last = {};
    const band = (part) => Math.floor((part.y0 + part.y1) / 2 / 12);
    const inOrder = [...chips].sort((a, b) => band(a) - band(b) || a.x0 + a.x1 - b.x0 - b.x1 || a.y0 + a.y1 - b.y0 - b.y1);
    // A row counts as one, from wherever its first part is.
    const counted = [...new Set(inOrder.flatMap((part) => (part.row ? [...part.row].sort((a, b) => a.x0 - b.x0 || a.y0 - b.y0) : [part])))];
    for (const part of counted) {
      const [, letter, number] = part.ref.match(/^([A-Z]+)(\d+)$/);
      if (part.type === 'series') assert.equal(letter, part.pack ? 'RN' : 'R');
      else if (part.type) assert.equal(letter, LETTER[part.type] || 'J', `${part.type} is ${part.ref}`);
      assert.equal(Number(number), (last[letter] || 0) + 1, `${part.ref} is in order`);
      // A row across a bus is one part here, with a number for each of the small ones in it.
      last[letter] = Number(number) + (part.kind === 'row' && !part.pack ? part.count - 1 : 0);
      if (part.lastRef) assert.equal(part.lastRef, `${letter}${last[letter]}`);
      if (part.numbered) assert.equal(part.label, part.ref, 'the number on it is the same one');
    }
  }
});

test('nothing printed is cut off by the window, on any side', () => {
  // (`desktops` were all made for a window of 192 by 95.)
  for (const board of [...edgeBoards, ...desktops.map((one) => ({ cols: 192, rows: 95, where: 'desktop', ...one }))]) {
    const [right, bottom] = [board.cols, board.rows].map((n) => n * PX);
    for (const text of board.print.texts) {
      const box = textBox(text);
      assert.ok(box.x0 >= 2 && box.y0 >= 2, `${text.text} at the top or left`);
      assert.ok(box.x1 < right || box.x0 >= right, `${text.text} at the right, ${board.where}`);
      assert.ok(box.y1 < bottom || box.y0 >= bottom, `${text.text} at the bottom, ${board.where}`);
    }
  }
  // The same in a window smaller than the screen, whose board runs on past it.
  for (let seed = 1; seed <= 6; seed += 1) {
    const { texts } = planBoard(192, 108, 28, seed, { cols: 140, rows: 80 }).print;
    const boxes = texts.map(textBox);
    assert.ok(boxes.every((box) => (box.x1 < 1400 || box.x0 >= 1400) && (box.y1 < 800 || box.y0 >= 800)), `seed ${seed}`);
    assert.ok(boxes.some((box) => box.x0 >= 1400), 'and print there too, for when it grows');
  }
});

test('nothing printed touches a wire, a part, a via, a hole or other print', () => {
  let marked = 0;
  let count = 0;
  for (const board of printed) {
    const { texts, lines, arrows, plate } = board.print;
    const boxes = texts.map(textBox);
    if (plate) boxes.push({ text: 'the name plate', x0: plate.x0 * PX, y0: plate.y0 * PX, x1: plate.x1 * PX, y1: plate.y1 * PX });
    boxes.forEach((box, i) => boxes.slice(i + 1).forEach((other) => assert.ok(!overlap(box, other), `${box.text} on ${other.text}`)));
    // (An M.2 card's outline is a big box with its sizes printed inside it: side by side.)
    const sidesOf = (points) => (Math.max(...points.map(([x]) => x)) - Math.min(...points.map(([x]) => x)) > 80 ? points.slice(1).map((point, i) => [points[i], point]) : [points]);
    for (const points of [...lines, ...arrows].flatMap(sidesOf)) for (const box of boxes) assert.ok(!overlap(box, boxAround(points)), `${box.text} on a chip's corner mark`);
    const spots = [
      ...board.traces.flatMap(spotsOn),
      ...board.traces.filter((t) => t.via).map((t) => [...t.points[t.points.length - 1].map((v) => v * PX), t.test ? 4 : Math.max(2.4, t.width * 0.62)]),
      ...[...board.stitches, ...board.edgeVias].map(([x, y]) => [x * PX, y * PX, 1.7]),
      ...board.fiducials.map(([x, y]) => [x * PX, y * PX, 7]),
      ...board.holes.map(([x, y]) => [x * PX, y * PX, 19]),
      ...board.chips.flatMap((part) => part.sides.flatMap((side) => side.pins.map(([x, y]) => [x * PX, y * PX, 3]))),
    ];
    // Looked up by 40 px squares: every spot against every text would take minutes.
    const near = new Map();
    for (const box of boxes) {
      for (let x = Math.floor((box.x0 - 20) / 40); x * 40 <= box.x1 + 20; x += 1) {
        for (let y = Math.floor((box.y0 - 20) / 40); y * 40 <= box.y1 + 20; y += 1) near.set(`${x},${y}`, [...(near.get(`${x},${y}`) || []), box]);
      }
    }
    for (const [x, y, half] of spots) {
      for (const box of near.get(`${Math.floor(x / 40)},${Math.floor(y / 40)}`) || []) assert.ok(!overlap({ x0: x, y0: y, x1: x, y1: y }, box, half), `${box.text} at ${Math.round(x)},${Math.round(y)}`);
    }
    // The corner marks keep off the lines that pass by them.
    const wires = new Map();
    for (const spot of board.traces.flatMap(spotsOn)) {
      const key = `${Math.floor(spot[0] / 20)},${Math.floor(spot[1] / 20)}`;
      wires.set(key, wires.get(key) || []);
      wires.get(key).push(spot);
    }
    for (const points of [...lines, ...arrows]) {
      const run = arrows.includes(points) ? [...points, points[0]] : points;
      run.slice(1).forEach(([x, y], i) => {
        const [fx, fy] = run[i];
        const steps = Math.ceil(Math.max(Math.abs(x - fx), Math.abs(y - fy)));
        for (let k = 0; k <= steps; k += 1) {
          const [mx, my] = [fx + ((x - fx) * k) / steps, fy + ((y - fy) * k) / steps];
          for (let kx = -1; kx <= 1; kx += 1) {
            for (let ky = -1; ky <= 1; ky += 1) {
              for (const [wx, wy, half] of wires.get(`${Math.floor(mx / 20) + kx},${Math.floor(my / 20) + ky}`) || []) assert.ok(Math.hypot(wx - mx, wy - my) > half + 1, `a corner mark on a line at ${Math.round(mx)},${Math.round(my)}`);
            }
          }
        }
      });
    }
    for (const part of board.chips) {
      const body = { x0: part.x0 * PX, y0: part.y0 * PX, x1: part.x1 * PX, y1: part.y1 * PX };
      const thin = (part.kind === 'passive' && !['crystal', 'button', 'bulk', 'buzzer', 'jumper'].includes(part.type)) || ['series', 'coupling', 'fuse', 'diode'].includes(part.type);
      for (const box of boxes) assert.ok(!overlap(box, body, thin ? 4 : 0), `${box.text} on ${part.ref}`);
    }
    // And real boards print a number by nearly everything.
    // (R4-R9 beside a tight row stands for all six.)
    const said = new Set(texts.flatMap(({ text }) => {
      const span = text.match(/^([A-Z]+)(\d+)-\1(\d+)$/);
      return span ? Array.from({ length: span[3] - span[2] + 1 }, (_, i) => `${span[1]}${Number(span[2]) + i}`) : [text.split(' ')[0]];
    }));
    const small = board.chips.filter((part) => ['res', 'cap', 'led', 'bulk', 'bead', 'fuse', 'diode', 'series', 'coupling'].includes(part.type));
    count += small.length;
    marked += small.filter((part) => said.has(part.ref)).length;
  }
  assert.ok(marked / count > 0.85, `most small parts have their number beside them (${Math.round((marked / count) * 100)}%)`);
});

test('power runs in wide copper, signals and MKb<3\'s own lines do not, and wide copper keeps its distance', () => {
  for (const board of [...desktops, ...edgeBoards]) {
    for (const trace of board.traces) {
      const power = trace.signal === 'power' && !trace.chip.hero && !(trace.end && trace.end.hero);
      assert.equal(trace.width > 1.2, power, `${trace.signal} from ${trace.chip.ref}: ${trace.width} px`);
    }
    const phases = board.traces.filter((t) => t.chip.type === 'fet' || t.chip.type === 'coil');
    assert.ok(phases.length >= 4 && phases.every((t) => t.width >= 3 * 1.2), 'widest where the current is highest');
    // The gap to every other line, and to any part it does not belong to.
    const spots = new Map();
    for (const trace of board.traces) {
      for (const spot of spotsOn(trace)) {
        const key = `${Math.floor(spot[0] / 20)},${Math.floor(spot[1] / 20)}`;
        if (!spots.has(key)) spots.set(key, []);
        spots.get(key).push([trace, ...spot]);
      }
    }
    for (const trace of board.traces.filter((t) => t.width > 1.2)) {
      for (const [x, y, half] of spotsOn(trace)) {
        for (let kx = -1; kx <= 1; kx += 1) {
          for (let ky = -1; ky <= 1; ky += 1) {
            for (const [other, ox, oy, otherHalf] of spots.get(`${Math.floor(x / 20) + kx},${Math.floor(y / 20) + ky}`) || []) {
              if (other === trace) continue;
              const gap = Math.hypot(ox - x, oy - y) - half - otherHalf;
              // (Two lines on one part's two pads may come closer: the pads are between them.)
              if (gap < 1.5) assert.ok([trace.chip, trace.end].some((part) => part && [other.chip, other.end].includes(part)), `${gap.toFixed(1)} px between ${trace.chip.ref} and ${other.chip.ref}`);
            }
          }
        }
      }
    }
  }
});

test('a row of vias runs just inside the top and left edges, and three fiducials stand in an L', () => {
  const share = []; // of those two edges with a via at every cell; ports and lines take the rest
  for (const board of [...desktops.map((b) => ({ ...b, cols: 192, rows: 95 })), ...edgeBoards]) {
    const { cols, rows, edgeVias, fiducials } = board;
    assert.ok(edgeVias.every(([x, y]) => x === 1 || y === 1), 'along those two edges only');
    const crossed = new Set(board.traces.flatMap((t) => [`${t.points[0]}`, ...walk(t.points).cells]));
    for (const via of edgeVias) assert.ok(!crossed.has(`${via}`), 'never on a line that crosses the edge');
    share.push(edgeVias.length / (cols + rows));
    assert.equal(fiducials.length, 3);
    const corner = ([x, y]) => `${x > cols / 2 ? 'right' : 'left'} ${y > rows / 2 ? 'bottom' : 'top'}`;
    assert.deepEqual(fiducials.map(corner).sort(), ['left bottom', 'left top', 'right top'], 'MKb<3 has the fourth corner');
    for (const [x, y] of fiducials) {
      assert.ok(Math.min(x, cols - x) + Math.min(y, rows - y) <= 32, 'near its corner');
      for (let dx = -1; dx <= 1; dx += 1) for (let dy = -1; dy <= 1; dy += 1) assert.ok(!crossed.has(`${x + dx},${y + dy}`), 'with bare board round it');
      for (const part of board.chips) assert.ok(x + 1 < part.x0 || x - 1 > part.x1 || y + 1 < part.y0 || y - 1 > part.y1, `clear of ${part.ref}`);
    }
  }
  assert.ok(share.every((v) => v > 0.08), `some on every board (${Math.min(...share).toFixed(2)})`);
  assert.ok(share.reduce((n, v) => n + v, 0) / share.length > 0.4, 'about half the way along, on average');
});

test('labels lie on the copper or off it, seldom across its edge', () => {
  let across = 0;
  let all = 0;
  for (const board of printed) {
    const pour = new Set(board.pours.map((point) => `${point}`));
    for (const { text, x, y, size, turned } of board.print.texts) {
      const long = text.length * size * 0.62;
      const [w, h] = turned ? [size, long] : [long, size];
      const cells = [];
      for (let gx = Math.round((x - w / 2) / PX); gx <= Math.round((x + w / 2) / PX); gx += 1) for (let gy = Math.round((y - h / 2) / PX); gy <= Math.round((y + h / 2) / PX); gy += 1) cells.push(pour.has(`${[gx, gy]}`));
      all += 1;
      if (new Set(cells).size > 1) across += 1;
    }
  }
  assert.ok(across / all < 0.1, `${across} of ${all}`);
});

test('each computer\'s board has one name plate, always in the bottom left, new every boot, with nothing on it that is a real mark', () => {
  const serials = new Set();
  for (const board of edgeBoards) {
    const { plate } = board.print;
    assert.ok(plate, `one, ${board.where}`);
    assert.ok(plate.x0 >= 0 && plate.y0 >= 0 && plate.x1 <= board.cols && plate.y1 <= board.rows, `in view, ${board.where}`);
    assert.match(plate.serial, /^S\/N [0-9A-F]{4}-[0-9A-F]{4}$/);
    serials.add(plate.serial);
    // Always the window's bottom left (owner request, December 24, 2026), just above where
    // minimized shells wait: up to 38 px from the bottom.
    assert.ok(!plate.lifted && plate.x0 === 3 && board.rows - plate.y1 === 5, `in its corner (${plate.x0}, ${plate.y1}), ${board.where}`);
  }
  for (const board of [...edgeBoards, ...narrowBoards]) {
    const { plate } = board.print;
    if (!plate) continue; // MKb<3 and its memory come first in a very narrow window
    assert.equal(plate.x0, 3, `never far from it, ${board.where}`);
    // On solid copper, with some to spare all round (owner report, December 24, 2026: it
    // hung over the copper's edge on three boards in four).
    const pour = new Set(board.pours.map((point) => `${point}`));
    for (let x = plate.x0 - 1; x <= plate.x1 + 1; x += 1) for (let y = plate.y0 - 1; y <= plate.y1 + 1; y += 1) assert.ok(pour.has(`${[x, y]}`), `copper at ${x},${y}, ${board.where}`);
  }
  assert.equal(serials.size, edgeBoards.length, 'a serial number each');
  // A certification mark is a legal claim, not decoration.
  for (const board of printed) for (const { text } of board.print.texts) assert.doesNotMatch(text, /\b(CE|FCC|UL|UKCA|ROHS|94V)\b/i);
  // The same board on the next page, print and all.
  const again = planBoard(192, 108, 28, 1, { cols: 192, rows: 95 }, desktops[0].kind);
  assert.deepEqual(again.print, desktops[0].print);
  assert.deepEqual([again.edgeVias, again.fiducials], [desktops[0].edgeVias, desktops[0].fiducials]);
});

// ---------- Kinds of board ----------

// Stage 9 (owner go, December 25, 2026): each boot is one kind of board, with only the parts that
// belong together on one.
const ofKind = (kind) => [...desktops, ...edgeBoards].filter((board) => board.kind === kind);

// (Owner request, December 26, 2026: a control board every time, not one boot in nine. The other
// kinds are kept, and tested here by name.)
test('every boot is a control board, whatever the window, and the other kinds can still be made', () => {
  for (let i = 0; i < 2000; i += 1) assert.equal(kindOf(Math.floor(Math.random() * 0xffffffff)), 'control');
  for (const kind of BOARD_KINDS) assert.equal(planBoard(192, 95, 20, 5, { cols: 192, rows: 95 }, kind).kind, kind);
  for (const [cols, rows] of [[192, 95], [96, 95], [137, 63], [82, 111]]) {
    for (let seed = 1; seed <= 4; seed += 1) assert.ok(typed(planBoard(cols, rows, 20, seed, { cols, rows }), 'relay').length >= 2, `relays on it, ${cols}x${rows}, seed ${seed}`);
  }
  for (const [cols, rows] of [[192, 95], [118, 75]]) assert.equal(planBoard(cols, rows, 20, 77, { cols, rows }).kind, kindOf(77));
  assert.equal(planBoard(39, 80, 5, 77, { cols: 39, rows: 66 }).kind, null, 'a phone\'s has no room to be one');
});

test('each kind of board has only the parts that belong on it', () => {
  const has = (board, what) => board.chips.some((part) => [part.kind, part.type, part.label].includes(what));
  // (Only a control board has relays, and what goes with them.)
  for (const board of [...desktops, ...edgeBoards, ...narrowBoards].filter(({ kind }) => kind !== 'control')) for (const what of ['relay', 'terminal', 'flyback', 'tell', 'driver', 'dip', 'buzzer', 'jumper']) assert.ok(!has(board, what), `no ${what} on a ${board.kind}'s`);
  const never = {
    desktop: ['antenna', 'coax', 'ribbon', 'BMC', 'SWITCH', 'RADIO', 'edge', 'dp', 'vram'],
    laptop: ['pcie', 'sata', 'atx', 'header', 'lan', 'antenna', 'digits', 'BMC', 'SWITCH', 'NIC', 'edge', 'dp', 'vram', 'jack', 'round'],
    server: ['hdmi', 'antenna', 'coax', 'ribbon', 'digits', 'SWITCH', 'RADIO', 'GPU', 'CODEC', 'edge', 'dp', 'vram', 'jack', 'round'],
    router: ['usb', 'hdmi', 'slot', 'sata', 'atx', 'fan', 'coax', 'ribbon', 'digits', 'BMC', 'GPU', 'CODEC', 'dp', 'vram', 'jack', 'round'],
    control: ['atx', 'fan', 'antenna', 'coax', 'ribbon', 'BMC', 'SWITCH', 'RADIO', 'edge', 'dp'],
    graphics: ['usb', 'lan', 'pcie', 'sata', 'atx', 'antenna', 'coax', 'ribbon', 'digits', 'cell', 'button', 'BMC', 'SIO', 'SoC', 'SWITCH', 'NIC', 'RADIO', 'CODEC', 'PHY', 'HUB', 'CPU_FAN', 'jack', 'round'],
  };
  const always = { desktop: ['usb', 'hdmi', 'lan', 'digits', 'm2'], laptop: ['usb', 'hdmi', 'coax', 'RADIO', 'm2', 'ribbon'], server: ['lan', 'BMC', 'FLASH', 'NIC', 'm2'], router: ['lan', 'antenna', 'RADIO', 'SWITCH'], graphics: ['hdmi', 'dp', 'edge', 'vram', 'GPU', 'fan', 'm2'], control: ['lan', 'usb', 'hdmi', 'relay', 'terminal', 'dip', 'GPU', 'vram', 'm2', 'pcie', 'sata', 'digits', 'jack', 'CODEC', 'button', 'cell'] };
  for (const board of [...desktops, ...edgeBoards, ...narrowBoards]) for (const what of never[board.kind]) assert.ok(!has(board, what), `no ${what} on a ${board.kind}'s`);
  for (const [kind, odd] of [['server', /AUDIO|LPT/], ['router', /AUDIO|LPT|FPANEL|USB/], ['graphics', /AUDIO|LPT|FPANEL|USB|COM/], ['control', /AUDIO|LPT/]]) {
    for (const board of ofKind(kind)) for (const { text } of board.print.texts.filter((one) => /^J\d+ /.test(one.text))) assert.doesNotMatch(text, odd, `on a ${kind}'s`);
  }
  // All of its own on a full-size one; on a laptop's screen there may not be room for the lot.
  for (const board of [...desktops, ...roomyBoards]) for (const what of always[board.kind]) assert.ok(has(board, what), `${what} on a ${board.kind}'s, ${board.where || 'desktop'}`);
  for (const [kind, what] of [['laptop', 'RADIO'], ['router', 'RADIO'], ['server', 'BMC'], ['graphics', 'edge'], ['control', 'relay']]) {
    const list = ofKind(kind);
    assert.ok(list.length >= 8 && list.filter((board) => has(board, what)).length >= list.length * 0.8, `${what} on nearly every ${kind}'s`);
  }
});

// (Owner request, December 26, 2026: "for desktop resolutions we want every component to always
// spawn so the board looks very natural", with exceptions for mobile. It was a matter of luck.)
test('on a desktop\'s screen a control board always has every component there is for one', () => {
  for (const [cols, rows] of [[192, 95], [192, 104], [256, 130], [307, 164], [344, 130]]) {
    for (let i = 1; i <= 4; i += 1) {
      const seed = SEED * 100 + i; // others for each BOARD_SEED
      const board = planBoard(cols, rows + 13, Math.min(40, Math.round((cols * rows) / 650)), seed, { cols, rows }, 'control');
      const where = `${cols}x${rows}, seed ${seed}`;
      const lacks = EVERY.filter((what) => !board.chips.some((part) => part.label === what || part.type === what || part.kind === what || part[what]));
      assert.deepEqual(lacks, [], where);
      assert.ok(typed(board, 'relay').length === 4 && typed(board, 'reg').length >= 3, `four relays and a column of regulators, ${where}`);
      assert.ok(heartIsOpen(board), `and still open round MKb<3, ${where}`);
      // In view, not only on the part of the board past the window's edges.
      for (const what of ['usb', 'hdmi', 'lan', 'sata', 'pcie', 'm2', 'jack', 'digits', 'relay', 'button', 'cell', 'buzzer', 'jumper']) {
        assert.ok(typed(board, what).some((part) => part.x1 <= cols && part.y1 <= rows), `${what} in view, ${where}`);
      }
    }
  }
});

test('a radio stands in a shield that lines cross only between its pads, wired from its antennas through to one chip', () => {
  let radios = 0;
  let pairs = 0;
  for (const board of [...ofKind('laptop'), ...ofKind('router')]) {
    const { where = 'desktop' } = board;
    const radio = named(board, 'RADIO');
    assert.equal(board.frames.length, radio ? 1 : 0);
    if (!radio) continue;
    radios += 1;
    const [frame] = board.frames;
    const inside = (part) => part.x0 > frame.x0 && part.x1 < frame.x1 && part.y0 > frame.y0 && part.y1 < frame.y1;
    const outside = (part) => part.x1 < frame.x0 || part.x0 > frame.x1 || part.y1 < frame.y0 || part.y0 > frame.y1;
    assert.ok(inside(radio), `in it, ${where}`);
    assert.ok(board.holes.every(([x, y]) => x < frame.x0 - 2 || x > frame.x1 + 2 || y < frame.y0 - 2 || y > frame.y1 + 2), `no screw through it, ${where}`);
    for (const part of board.chips) assert.ok(inside(part) || outside(part), `${part.ref} is on one side of it, ${where}`);
    // From each antenna, through a part that matches it, to the radio.
    const aerials = board.chips.filter((part) => ['antenna', 'coax'].includes(part.kind));
    assert.ok(aerials.length === 1 || aerials.length === 2);
    if (aerials.length === 2) pairs += 1;
    const lines = [];
    for (const aerial of aerials) {
      const feed = board.traces.find((t) => t.chip === aerial && t.end);
      const on = board.traces.find((t) => t.chip === feed.end);
      assert.ok(feed.end.type === 'match' && inside(feed.end) && on.end === radio && on.lane === feed.lane && on.tone === feed.tone, `fed through its own part, ${where}`);
      lines.push(feed);
      if (aerial.kind === 'antenna') {
        const ground = board.traces.find((t) => t.chip === aerial && !t.end);
        assert.ok(ground.via && ground.tone === 'gold', `its other leg to ground, ${where}`);
        assert.ok(Math.min(aerial.x0, aerial.y0) === 1, `along the edge, ${where}`);
      }
    }
    const bus = board.traces.filter((t) => t.chip === radio && isNet(t));
    assert.ok(bus.length === 5 && bus.every((t) => t.end === bus[0].end && t.end.kind === 'qfp' && outside(t.end)), `one bus out to one chip, ${where}`);
    lines.push(...bus);
    // The can has to sit flat on its pads: nothing under it but the lines that go in and out.
    const onEdge = ([x, y]) => x >= frame.x0 && x <= frame.x1 && y >= frame.y0 && y <= frame.y1 && (x === frame.x0 || x === frame.x1 || y === frame.y0 || y === frame.y1);
    for (const t of board.traces) {
      const spots = [t.points[0].join(), ...walk(t.points).cells].map((cell) => cell.split(',').map(Number)).filter(onEdge);
      assert.equal(spots.length, lines.includes(t) ? 1 : 0, `only those cross it, ${where}`);
      for (const [x, y] of spots) {
        for (const [[ax, ay], [bx, by]] of frame.pads) assert.ok(x < Math.min(ax, bx) - 0.7 || x > Math.max(ax, bx) + 0.7 || y < Math.min(ay, by) - 0.7 || y > Math.max(ay, by) + 0.7, `clear of its pads, ${where}`);
        for (const via of frame.vias) assert.ok(Math.hypot(via[0] - x, via[1] - y) >= 1, `and of its vias, ${where}`);
      }
    }
    assert.ok(frame.pads.length >= 20 && frame.vias.length >= 15, `pads and vias all round (${frame.pads.length}, ${frame.vias.length})`);
  }
  assert.ok(radios >= 16 && pairs >= 6, `${radios} radios, ${pairs} with two antennas`);
});

test('there is no copper by an antenna, or round a network port and its transformer', () => {
  let checked = 0;
  for (const board of [...desktops, ...edgeBoards]) {
    const pour = new Set(board.pours.map((point) => `${point}`));
    const clear = (x0, y0, x1, y1) => { for (let x = x0; x <= x1; x += 1) for (let y = y0; y <= y1; y += 1) if (pour.has(`${[x, y]}`)) return false; return true; };
    for (const part of [...typed(board, 'antenna'), ...typed(board, 'lan'), ...typed(board, 'magnetics')]) {
      checked += 1;
      assert.ok(clear(part.x0 - 1, part.y0 - 1, part.x1 + 1, part.y1 + 1), `none by ${part.ref}, ${board.where || 'desktop'}`);
    }
  }
  assert.ok(checked > 60);
});

test('several network ports have a chip each, and share the one behind those', () => {
  let shared = 0;
  for (const board of [...ofKind('server'), ...ofKind('router')]) {
    const phys = board.chips.filter((part) => part.hub);
    if (!phys.length) continue;
    shared += 1;
    const { hub } = phys[0];
    assert.equal(hub.label, board.kind === 'router' ? 'SWITCH' : 'NIC');
    // (Straight there, or through a row of series resistors.)
    const through = (phy) => board.traces.filter((t) => t.chip === phy && isNet(t) && (t.end === hub || (t.end.type === 'series' && board.traces.some((on) => on.chip === t.end && on.end === hub))));
    assert.ok(phys.every((phy) => phy.label === 'PHY' && phy.hub === hub && through(phy).length >= 2), 'a bundle from each');
    if (board.cols === 192 || !board.cols) assert.equal(phys.length, typed(board, 'lan').length, 'every port');
  }
  assert.ok(shared >= 14, `on nearly all of them (${shared})`);
});

// A light that beats for as long as its chip's program runs: on 42% of the time (owner's rule),
// every 2.4 seconds exactly.
function keepsBeat(board, light) {
  const ambient = makeAmbient(quietOf(board), { cap: 110 });
  const leds = makeLeds(board.chips);
  const [led] = leds.leds.filter((one) => one.part === light);
  const starts = [];
  let on = 0;
  const [from, to] = [6, 54]; // twenty beats, once it is under way
  let was = 0;
  for (let t = 0; t < to; t += 1 / 60) {
    for (const landed of ambient.tick(1 / 60)) if (landed.part) leds.poke(landed.part);
    leds.poke(light.driver); // data coming in to the chip must not set it off
    leds.tick(1 / 60);
    const [before, now] = [was, led.level];
    was = now;
    if (t < from) continue;
    if (now > 0.5) on += 1 / 60;
    if (now > 0.5 && before <= 0.5) starts.push(t);
  }
  assert.ok(Math.abs(on / (to - from) - 0.42) < 0.04, `on ${((100 * on) / (to - from)).toFixed(1)}% of the time`);
  const gaps = starts.slice(1).map((t, i) => t - starts[i]);
  assert.ok(gaps.length >= 17 && gaps.every((gap) => Math.abs(gap - 2.4) < 0.05), `a steady beat (${gaps.map((gap) => gap.toFixed(2)).join(', ')})`);
}

test('a server\'s management chip has its own memory and flash, and a light that is on 42% of the time, on a steady beat', () => {
  let beating = 0;
  for (const board of ofKind('server')) {
    const chip = named(board, 'BMC');
    if (!chip) continue;
    assert.ok(chip.memory, 'memory of its own');
    const flash = named(board, 'FLASH');
    if (flash) {
      const bus = board.traces.filter((t) => isNet(t) && [t.chip, t.end].includes(flash));
      assert.ok(bus.length === 4 && bus.every((t) => [t.chip, t.end].includes(chip)), 'its software, on four lines');
    }
    const light = typed(board, 'led').find((one) => one.beats);
    if (!light) continue;
    beating += 1;
    assert.equal(light.driver, chip);
    assert.ok(board.print.texts.some(({ text }) => text === 'BMC_HB') || board.cols < 192, 'with its name by it');
    if (beating <= 3) keepsBeat(board, light);
  }
  assert.ok(beating >= 6, `on most (${beating})`);
});

test('a server has a light for each voltage its regulators make, always on, with its name by it', () => {
  let found = 0;
  for (const board of ofKind('server')) {
    const lights = typed(board, 'led').filter((light) => !light.driver);
    if (!lights.length) continue;
    found += 1;
    assert.ok(lights.length >= 2 && lights.length <= 6 && lights.every((light) => light.steady), 'steady');
    const names = board.print.texts.map(({ text }) => text);
    const made = ['5V', '3V3', '2V5', '1V8', '1V2', '1V05'].filter((rail) => names.includes(rail));
    assert.ok(made.length >= 2, `their names (${made})`);
    for (const light of lights) {
      const lead = board.traces.find((t) => t.end === light);
      const supply = board.traces.find((t) => t.chip === lead.chip && !t.end);
      assert.ok(lead.chip.type === 'res' && lead.chip.light === light && supply.via && supply.flow === 'press', 'up from the supply, through a resistor');
      assert.ok(board.traces.find((t) => t.chip === light).via, 'and down to ground');
    }
  }
  assert.ok(found >= 6, `on most (${found})`);
});

test('a display counts through the boot codes as word of each comes in, ending on 42', () => {
  for (const board of [...ofKind('desktop').slice(0, 3), ...ofKind('control').slice(0, 3)]) {
    const [display] = typed(board, 'digits');
    if (!display) continue;
    const lines = board.traces.filter((t) => t.end === display);
    assert.ok(lines.length >= 1 && lines.every((t) => t.chip.kind === 'qfp' && !t.chip.hero && t.flow === 'drive'), 'on slow lines from a chip');
    const codes = makeCodes(board.chips, { booting: true });
    assert.equal(codes.display, display);
    codes.poke(lines[0].chip);
    assert.equal(codes.code(), '19', 'only what lands on it counts');
    const ambient = makeAmbient(quietOf(board), { cap: 110 });
    const shown = [codes.code()];
    let settled = Infinity;
    for (let t = 0; t < 70 && !codes.up(); t += 0.05) {
      // (Word can land on both its lines at once.)
      for (const landed of ambient.tick(0.05)) {
        codes.poke(landed.part);
        if (codes.code() === shown.at(-1)) continue;
        shown.push(codes.code());
        settled = t;
        if (codes.up()) break;
      }
    }
    assert.deepEqual(shown, ['19', '2B', '4F', '92', 'A2', '42'], 'each in turn');
    assert.ok(settled > 5 && settled < 50, `slowly enough to follow (${settled.toFixed(0)} s)`);
    const already = makeCodes(board.chips);
    assert.ok(already.code() === '42' && already.up(), 'a board that is already up shows it at once');
  }
  assert.equal(makeCodes([]).display, null);
});

// After starting, a real board's display often reads out the processor's temperature, which
// moves (owner request, December 27, 2026: it fluctuates but "defaults" to 42).
test('once up, the display reads a temperature that idles at 42, away about 42% of the time, and only changes as word lands', () => {
  const shares = [];
  const seen = new Set();
  for (const board of [...ofKind('desktop').slice(0, 4), ...ofKind('control').slice(0, 4)]) {
    const [display] = typed(board, 'digits');
    if (!display) continue;
    const codes = makeCodes(board.chips, { booting: true });
    const ambient = makeAmbient(quietOf(board), { cap: 110 });
    const readings = []; // after it is up: what each word that lands on it leaves it showing
    let upAt = null;
    let firstMove = null;
    let home = 0;
    let away = 0;
    for (let t = 0; t < 1200; t += 0.05) {
      const before = codes.code();
      let landedOnIt = false;
      for (const landed of ambient.tick(0.05)) {
        if (landed.part !== display) continue;
        landedOnIt = true;
        const was = codes.up();
        codes.poke(landed.part);
        if (was) readings.push(codes.code());
        else if (codes.up()) {
          upAt = t;
          readings.push(codes.code());
        }
      }
      assert.ok(codes.code() === before || landedOnIt, 'nothing changes it but word landing on it');
      if (upAt === null) continue;
      assert.ok(codes.up(), 'up for good');
      const code = codes.code();
      assert.match(code, /^4\d$/, 'in the forties');
      if (code === '42') home += 0.05;
      else {
        away += 0.05;
        if (firstMove === null) firstMove = t;
      }
    }
    assert.ok(upAt !== null, 'it starts');
    const first = readings.findIndex((code) => code !== '42');
    assert.ok(first >= 4 && firstMove - upAt >= 3, `holds 42 a while when it first gets there (${first} readings, ${(firstMove - upAt).toFixed(0)} s)`);
    for (let i = 1; i < readings.length; i += 1) {
      assert.ok(Math.abs(Number(readings[i]) - Number(readings[i - 1])) <= 3, `no big jumps (${readings[i - 1]} to ${readings[i]})`);
    }
    assert.ok(new Set(readings).size >= 4, `it does move (${[...new Set(readings)]})`);
    for (const code of readings) seen.add(code);
    const share = away / (home + away);
    assert.ok(share > 0.25 && share < 0.6, `away ${(share * 100).toFixed(0)}% of the time`);
    shares.push(share);
  }
  assert.ok(shares.length >= 4, `${shares.length} boards with a display`);
  const mean = shares.reduce((a, b) => a + b) / shares.length;
  assert.ok(mean > 0.36 && mean < 0.48, `about 42% away on average (${(mean * 100).toFixed(1)}%)`);
  assert.ok(seen.has('41') && seen.has('43') && [...seen].some((code) => Number(code) >= 46), `up and down, and sometimes well up (${[...seen].sort()})`);
  for (const code of seen) assert.ok([...code].every((figure) => FIGURES[figure]), `every figure drawn as itself (${code})`);
  for (const code of ['19', '2B', '4F', '92', 'A2', '42']) assert.ok([...code].every((figure) => FIGURES[figure]), code);
});

// ---------- A control board's last small parts ----------
// (Owner go, December 26, 2026: the buzzer, the clear-settings jumper, the clock's crystal and
// the running light. That a desktop's screen always shows them all is tested with EVERY.)

const fullControls = [...desktops.filter(({ kind }) => kind === 'control'), ...[1, 2, 3, 4, 5].map((k) => planBoard(308, 164, 40, SEED * 100 + k, { cols: 308, rows: 164 }, 'control'))];
const controls = [...fullControls, ...edgeBoards.filter(({ kind }) => kind === 'control')];

test('the clock\'s crystal is a thin tube with two legs, the running light beats, and both say what they are', () => {
  let said = 0;
  for (const board of controls) {
    const tubes = typed(board, 'crystal').filter((part) => part.tube);
    if (fullControls.includes(board)) assert.equal(tubes.length, 1);
    for (const tube of tubes) {
      assert.deepEqual([tube.x1 - tube.x0, tube.y1 - tube.y0].sort(), [1, 4]);
      assert.ok(board.traces.filter((t) => t.end === tube).every((t) => t.chip.label === 'RTC'), 'on the chip that tells the time');
      assert.ok(!board.traces.some((t) => t.chip === tube), 'with nothing else to wire');
    }
    const lights = typed(board, 'led').filter((one) => one.beats);
    assert.ok(lights.length <= 1 && lights.every((one) => one.driver.label === 'MCU'));
    if (fullControls.includes(board) && ['RUN', '32.768KHZ'].every((text) => board.print.texts.some((one) => one.text === text))) said += 1;
  }
  assert.ok(said >= fullControls.length * 0.3, `with their names by them (${said} of ${fullControls.length})`);
  for (const board of fullControls.slice(-2)) keepsBeat(board, typed(board, 'led').find((one) => one.beats));
});

test('the clear-settings jumper joins the PCH\'s line to its supply, and its third pin is ground', () => {
  let found = 0;
  let said = 0;
  for (const board of controls) {
    const [jumper, ...more] = typed(board, 'jumper');
    assert.equal(more.length, 0);
    if (!jumper) continue;
    found += 1;
    if (fullControls.includes(board) && board.print.texts.some(({ text }) => text.endsWith('CLR_CMOS'))) said += 1;
    assert.equal(Math.max(jumper.x1 - jumper.x0, jumper.y1 - jumper.y0), 4, 'three pins in a row');
    const lines = board.traces.filter((t) => t.chip === jumper);
    assert.equal(lines.length, 3);
    const toPch = lines.find((t) => t.end);
    assert.equal(toPch.end.label, 'PCH');
    const supply = lines.find((t) => t.flow === 'press');
    assert.ok(supply.via && supply.next === toPch, 'from the supply, through the cap and on');
    assert.ok(lines.find((t) => t !== toPch && t !== supply).via);
    // Nothing reaches the PCH's line but what came through the cap.
    if (found > 3) continue;
    const ambient = makeAmbient(quietOf(board), { cap: 110 });
    let [came, went] = [0, 0];
    for (let t = 0; t < 40; t += 0.05) {
      const before = new Set(ambient.pulses);
      for (const { part, inward } of ambient.tick(0.05)) if (part === jumper && inward) came += 1;
      for (const pulse of ambient.pulses) if (!before.has(pulse) && pulse.trace.chip === jumper && pulse.trace.end) went += 1;
    }
    assert.ok(went >= 2 && went <= came, `${came} came in and ${went} went on`);
  }
  assert.ok(found >= controls.length * 0.6 && said >= fullControls.length * 0.7, `${found} on ${controls.length}, ${said} with its name`);
});

test('the buzzer gives one beep once the board has started, and is silent from then on', () => {
  let found = 0;
  for (const board of controls) {
    const [buzzer, ...more] = typed(board, 'buzzer');
    assert.equal(more.length, 0);
    if (!buzzer) continue;
    found += 1;
    const lines = board.traces.filter((t) => t.end === buzzer);
    assert.ok(lines.length === 1 && lines[0].flow === 'drive' && lines[0].chip.kind === 'qfp', 'one line, out from a chip');
    assert.ok(board.traces.filter((t) => t.chip === buzzer).every((t) => t.via) && board.traces.some((t) => t.chip === buzzer), 'and the other side to ground');
    if (found > 4) continue;
    const codes = makeCodes(board.chips, { booting: true });
    const beeper = makeBeeper(board.chips, codes, { booting: true });
    const silent = makeBeeper(board.chips, makeCodes(board.chips));
    const ambient = makeAmbient(quietOf(board), { cap: 110 });
    const beeps = [];
    let was = false;
    for (let t = 0; t < 90; t += 0.05) {
      for (const { part } of ambient.tick(0.05)) {
        codes.poke(part);
        beeper.poke(part);
        silent.poke(part);
      }
      const rings = beeper.rings();
      assert.ok(rings.every(([spread, level]) => spread >= 0 && spread < 1 && level > 0 && level <= 1));
      assert.equal(silent.rings().length, 0, 'not on a board that was up already');
      if (rings.length && !was) {
        assert.ok(codes.up(), 'not before it has started');
        beeps.push(t);
      }
      was = rings.length > 0;
      beeper.tick(0.05);
      silent.tick(0.05);
    }
    assert.equal(beeps.length, 1, `once (${beeps})`);
    assert.ok(beeps[0] < 70, `in good time (${beeps[0].toFixed(0)} s)`);
  }
  assert.ok(found >= controls.length * 0.6, `${found} on ${controls.length}`);
  assert.deepEqual(makeBeeper([], makeCodes([]), { booting: true }).rings(), []);
});

// ---------- Sound, the drive's light and the buttons ----------

// Stage 11 (owner go, December 26, 2026).
test('the board\'s sound has copper of its own, which only its chip\'s lines cross into, over one bridge', () => {
  let found = 0;
  let able = 0;
  for (const board of [...desktops, ...edgeBoards].filter(({ kind }) => ['desktop', 'control'].includes(kind))) {
    const { where = 'desktop' } = board;
    if (!board.cols || board.cols === 192) able += 1;
    const jacks = typed(board, 'jack');
    if (!jacks.length) continue;
    found += 1;
    const codec = named(board, 'CODEC');
    const top = board.chips.find((part) => part.kind === 'port').sides[0].out[1] === 1;
    // u in from the edge, v along it.
    const uv = ([x, y]) => (top ? [y, x] : [x, y]);
    assert.deepEqual(jacks.map((jack) => jack.label).sort(), ['MIC', 'OUT'], where);
    const own = [];
    for (const jack of jacks) {
      assert.equal(top ? jack.y0 : jack.x0, 0, `flush with the ports' edge, ${where}`);
      const lines = board.traces.filter((t) => t.chip === jack);
      const caps = lines[0].end;
      const on = linesFrom(board, caps, codec);
      assert.ok(lines.length === 2 && caps.type === 'round' && caps.count === 2 && caps.through, `left and right, each through a capacitor, ${where}`);
      assert.deepEqual(on.map((t) => t.lane), lines.map((t) => t.lane), `on to the sound chip, ${where}`);
      const [toCaps, toChip] = jack.label === 'OUT' ? [jack, caps] : [caps, codec];
      assert.ok(lines.every((t) => t.toward === toCaps) && on.every((t) => t.toward === toChip), `${jack.label} only runs one way, ${where}`);
      own.push(...lines, ...on);
    }
    assert.equal(new Set(own.map((t) => t.tone)).size, 1, `one colour, ${where}`);
    // The gap: two cells wide down both sides and behind the chip.
    const sides = jacks.flatMap((jack) => [uv([jack.x0, jack.y0])[1], uv([jack.x1, jack.y1])[1]]);
    const [near, far, back] = [Math.min(...sides), Math.max(...sides), uv([codec.x1, codec.y1])[0]];
    // (On the board only: a bus that runs off the ports' edge beside the gap may end a cell
    // past the edge level with it, where there is no board, and so no gap, to cross.)
    const inGap = (point) => {
      const [u, v] = uv(point);
      if (u < 0 || u > back + 4 || v < near - 4 || v > far + 4) return false;
      return u >= back + 3 || v <= near - 3 || v >= far + 3;
    };
    const over = board.traces.filter((t) => [t.points[0], ...walk(t.points).cells.map((cell) => cell.split(',').map(Number))].some(inGap));
    // (There may be a row of resistors on them, as on any bus.)
    const bus = board.traces.filter((t) => t.chip === codec && isNet(t) && t.end.type !== 'round');
    for (const t of over) assert.ok(bus.includes(t) || bus.some((one) => one.end === t.chip), `nothing else over the gap (${t.chip.ref}), ${where}`);
    assert.ok(bus.length >= 1 && bus.length <= 5 && bus.every((t) => t.end.kind === 'qfp' || t.end.type === 'series'), `up to five lines to the big chips, ${where}`);
    // Copper gets across in one place only, a narrow one.
    const bridge = board.pours.filter(inGap).map(uv);
    const across = bridge.map(([, v]) => v);
    assert.ok(bridge.length >= 4 && bridge.every(([u]) => u >= back + 3) && Math.max(...across) - Math.min(...across) <= 3, `one bridge (${bridge.length}), ${where}`);
    assert.ok(board.pours.map(uv).filter(([u, v]) => u < back + 3 && v > near - 3 && v < far + 3).length >= 40, `copper inside it, ${where}`);
  }
  assert.ok(able >= 5 && found >= able * 0.7, `on most (${found} of ${able})`);
});

test('sound goes out to one jack and comes in from the other, straight through the capacitors', () => {
  const heard = { OUT: 0, MIC: 0 };
  for (const board of desktops.filter((one) => typed(one, 'jack').length).slice(0, 3)) {
    const traffic = makeTraffic(linksOf(board), { target: 12 });
    for (let t = 0; t < 60 * 20; t += 1) traffic.tick(0.05);
    for (const { from, to } of traffic.log) {
      assert.ok(!(from.type === 'jack' && from.label === 'OUT') && !(to.type === 'jack' && to.label === 'MIC'), 'never back');
      if (from.type === 'jack') heard.MIC += 1;
      if (to.type === 'jack') heard.OUT += 1;
    }
  }
  assert.ok(heard.OUT > 0 && heard.MIC > 0, JSON.stringify(heard));
});

test('a drive has a light beside its socket that is dark until the drive works', () => {
  const full = [...desktops, ...roomyBoards].filter((board) => typed(board, 'm2').length);
  let lit = 0;
  for (const board of [...desktops, ...edgeBoards]) {
    const { where = 'desktop' } = board;
    const lights = typed(board, 'led').filter((light) => light.driver && light.driver.type === 'm2');
    assert.ok(new Set(lights.map((light) => light.driver)).size === lights.length, `one at most by each drive, ${where}`);
    if (lights.length && full.includes(board)) lit += 1;
    for (const light of lights) {
      const slot = light.driver;
      const lead = board.traces.find((t) => t.end === light);
      const [start] = board.traces.filter((t) => t.end === lead.chip);
      assert.ok(start.chip === slot && lead.chip.type === 'res' && lead.chip.light === light, `off the socket, through its resistor, ${where}`);
      assert.ok(slot.sides[0].pins.some((pin) => same(pin, start.points[0])) && !start.pair, `from a contact on the chip's side of it, ${where}`);
      assert.ok(board.traces.find((t) => t.chip === light).via && Math.hypot((light.x0 + light.x1 - slot.x0 - slot.x1) / 2, (light.y0 + light.y1 - slot.y0 - slot.y1) / 2) < 18, `close by, ${where}`);
      const leds = makeLeds(board.chips);
      const led = leds.leds.find(({ part }) => part === light);
      assert.equal(led.level, 0, `dark at rest, ${where}`);
      leds.poke(board.traces.find((t) => t.end === slot).chip);
      assert.equal(led.level, 0, 'its chip\'s other work is no news to it');
      leds.poke(slot);
      assert.equal(led.level, 1, 'data at the drive is');
    }
  }
  assert.ok(lit >= full.length * 0.7, `on most full-size boards (${lit} of ${full.length})`);
});

test('a desktop or server has a power button beside the reset one, along the same edge', () => {
  let [found, able] = [0, 0];
  for (const board of [...desktops, ...edgeBoards]) {
    const { where = 'desktop' } = board;
    const buttons = typed(board, 'button');
    const [reset, power] = ['RST', 'PWR'].map((label) => buttons.find((part) => part.label === label));
    assert.equal(buttons.length, Number(Boolean(reset)) + Number(Boolean(power)), where);
    const has = board.kind === 'desktop' || board.kind === 'server';
    if (has && reset) able += 1;
    if (!power) continue;
    found += 1;
    assert.ok(has && reset, `only there, and never alone, ${where}`);
    const [dx, dy] = [Math.abs(power.x0 - reset.x0), Math.abs(power.y0 - reset.y0)];
    assert.ok(Math.min(dx, dy) === 0 && Math.max(dx, dy) === 8, `side by side, ${where}`);
    const [[line], [ground]] = wiresOf(board, power);
    assert.ok(line.end === power && line.chip.kind === 'qfp' && line.tone === 'gold' && ground.via && !ground.end, `one side to a chip, the other to ground, ${where}`);
  }
  assert.ok(found >= able * 0.5, `on most of those (${found} of ${able})`);
});

// ---------- A control board's relays ----------

// Stage 12 (owner go, December 26, 2026).
const controlBoards = () => ofKind('control').filter((board) => typed(board, 'relay').length);
const channelsOf = (board) => typed(board, 'relay').map((relay) => {
  const i = board.traces.find((t) => t.chip === relay).relay;
  const lines = board.traces.filter((t) => t.relay === i);
  const by = (role) => lines.filter((t) => t.role === role);
  return { i, relay, lines, by, screws: by('com')[0].end };
}).sort((a, b) => a.i - b.i);

test('every relay channel is the same: terminals on the edge, a relay, a diode, a light and a transistor its chip switches', () => {
  const tops = new Set();
  for (const board of controlBoards()) {
    const { where = 'desktop' } = board;
    const channels = channelsOf(board);
    assert.ok(channels.length >= 2 && channels.length <= 4 && (board.cols && board.cols * board.rows < 15000 || channels.length === 4), `${channels.length} of them, ${where}`);
    const mcu = named(board, 'MCU');
    const top = channels[0].screws.sides[0].out[1] === 1;
    tops.add(top);
    const shapes = channels.map(({ i, relay, lines, by, screws }) => {
      assert.equal(screws.label, `CH${i + 1}`, where);
      assert.equal(top ? screws.y0 : screws.x0, 0, `flush with the edge, ${where}`);
      const parts = new Set(lines.flatMap((t) => [t.chip, t.end]).filter((part) => part && part !== mcu));
      assert.deepEqual([...parts].map((part) => part.type).sort(), ['driver', 'flyback', 'relay', 'tell', 'terminal'], where);
      // The coil's current, stretch by stretch, from the supply to ground.
      const way = [by('supply')[0]];
      while (way.at(-1).next) way.push(way.at(-1).next);
      assert.deepEqual(way.map((t) => t.role), ['supply', 'coil', 'pull', 'coil', 'coil', 'coil', 'ground'], where);
      assert.ok(way[0].via && way[0].supply && way[6].via && way[2].end === relay && way[3].chip === relay, where);
      assert.equal(way[6].chip.type, 'driver', `the transistor is on the ground side, ${where}`);
      const [gate] = by('gate');
      assert.ok(gate.chip === mcu && gate.end.type === 'driver' && gate.signal === 'data', `switched by the chip, ${where}`);
      // Wide copper for what it switches, and no other way from its contacts to its coil.
      for (const role of ['nc', 'com', 'no']) assert.ok(by(role).length === 1 && by(role)[0].width === 8 && by(role)[0].end === screws, where);
      const [ox, oy] = [screws.x0, screws.y0];
      return JSON.stringify([[...parts].map((part) => [part.type, part.x0 - ox, part.y0 - oy, part.x1 - ox, part.y1 - oy]).sort(), lines.filter((t) => t !== gate).map((t) => [t.role, t.points.map(([x, y]) => [x - ox, y - oy])]).sort()]);
    });
    assert.equal(new Set(shapes).size, 1, `every one alike, ${where}`);
  }
  assert.ok(controlBoards().length >= 8 && tops.size === 2, 'on the left on some boots, along the top on others');
});

test('nothing but its own wide lines is near the side of a relay the machine is wired to', () => {
  for (const board of controlBoards()) {
    const { where = 'desktop' } = board;
    const channels = channelsOf(board);
    const top = channels[0].screws.sides[0].out[1] === 1;
    const uv = ([x, y]) => (top ? [y, x] : [x, y]);
    const ends = channels.flatMap(({ screws }) => [uv([screws.x0, screws.y0])[1], uv([screws.x1, screws.y1])[1]]);
    const [near, far] = [Math.min(...ends), Math.max(...ends)];
    const inside = (point) => { const [u, v] = uv(point); return u <= 15 && v >= near - 1 && v <= far + 1; };
    assert.equal(board.pours.filter(inside).length, 0, `no copper poured there, ${where}`);
    const own = new Set(channels.flatMap(({ by }) => ['nc', 'com', 'no'].flatMap(by)));
    for (const t of board.traces.filter((one) => !own.has(one))) {
      assert.ok(![t.points[0], ...walk(t.points).cells.map((cell) => cell.split(',').map(Number))].some(inside), `no other line there (${t.chip.ref}), ${where}`);
    }
    for (const part of board.chips) if (inside([(part.x0 + part.x1) / 2, (part.y0 + part.y1) / 2])) assert.ok(['terminal', 'relay'].includes(part.type), `no other part there (${part.ref}), ${where}`);
  }
});

test('a relay goes over when its chip says so and is on 42% of the time, its current out by NO then and by NC at rest', () => {
  let [on, all] = [0, 0];
  const [switched, let_go] = [[], []];
  for (const board of controlBoards().slice(0, 6)) {
    const ambient = makeAmbient(quietOf(board));
    const leds = makeLeds(board.chips);
    assert.equal(ambient.relays.length, typed(board, 'relay').length);
    assert.ok(ambient.relays.every((relay) => !relay.on && !relay.swing && leds.leds.some(({ part }) => part === relay.lamp)), 'all at rest at first, each with a light');
    const was = ambient.relays.map(() => ({ on: false, gate: -1 }));
    for (let t = 0; t < 400; t += 0.05) {
      const before = new Set(ambient.pulses);
      ambient.tick(0.05);
      const fresh = ambient.pulses.filter((pulse) => !before.has(pulse));
      ambient.relays.forEach((relay, i) => {
        all += 1;
        if (relay.on) on += 1;
        assert.ok(relay.swing >= 0 && relay.swing <= 1);
        const sent = (role) => fresh.some(({ trace }) => trace.relay === i && trace.role === role);
        if (sent('no')) assert.ok(relay.on || was[i].on, 'NO only while it is on');
        if (sent('nc')) assert.ok(!relay.on || !was[i].on, 'NC only at rest');
        if (sent('gate')) was[i].gate = t;
        if (relay.on !== was[i].on) (relay.on ? switched : let_go).push(t - was[i].gate);
        was[i].on = relay.on;
      });
    }
  }
  assert.ok(Math.abs(on / all - 0.42) < 0.04, `on ${((100 * on) / all).toFixed(1)}% of the time`);
  assert.ok(switched.length > 50 && Math.min(...switched) > 0.5 && Math.max(...switched) < 4, 'the word first, then the coil\'s current, then the arm');
  assert.ok(let_go.length > 50 && Math.min(...let_go) > 0.2 && Math.max(...let_go) < 3, 'and let go as the word lands');
});

test('relays carry on as they were on the next page, and nonsense from storage is ignored', () => {
  const quiet = quietOf(controlBoards()[0]);
  const before = makeAmbient(quiet);
  for (let t = 0; t < 300 && !(before.relays[0].on && before.relays[0].swing === 1); t += 0.05) before.tick(0.05);
  const saved = JSON.parse(JSON.stringify(before.switches()));
  assert.ok(saved.length >= 2 && saved[0][0] === 1);
  const after = makeAmbient(quiet);
  after.restore(null, saved);
  assert.deepEqual(after.switches(), saved);
  assert.ok(after.relays[0].on && after.relays[0].swing === 1, 'already over');
  for (const bad of [null, 'on', [], [[1, 5]], saved.map(() => [2, 100]), saved.map(() => [1, 1e9]), saved.map(() => [1, -4]), saved.map(() => [1, 2.5]), saved.map(() => 'x')]) {
    const hostile = makeAmbient(quiet);
    const at = JSON.stringify(hostile.switches());
    hostile.restore(null, bad);
    assert.equal(JSON.stringify(hostile.switches()), at, JSON.stringify(bad));
  }
});

// (Owner report, December 26, 2026: "I haven't seen it for a while". It was on every board, but
// behind a shell or the page's modules.)
test('the boot code display is where the page leaves the board in view', () => {
  for (const [cols, rows] of [[192, 95], [200, 100], [256, 135], [308, 164]]) {
    const open = openView(cols, rows);
    assert.ok(open.length > 0, `there is such a place, ${cols}x${rows}`);
    for (let k = 1; k <= 3; k += 1) {
      const board = planBoard(cols, rows + 13, 40, SEED * 50 + k, { cols, rows }, 'control');
      const [display, ...more] = typed(board, 'digits');
      assert.ok(display && !more.length, `one display, ${cols}x${rows}`);
      assert.ok(open.some((box) => display.x0 >= box.x0 && display.y0 >= box.y0 && display.x1 <= box.x1 && display.y1 <= box.y1), `in the open at ${display.x0},${display.y0}, ${cols}x${rows}`);
    }
  }
  // A 1920x1080 screen at 125% (Windows scaling, or the browser's zoom) is a window of about
  // 1536x730, and had none at all (owner report, the same day). There is no room for
  // everything there, but nearly always for this.
  for (const [cols, rows, least] of [[154, 73, 4], [154, 86, 5], [144, 80, 5]]) {
    let shown = 0;
    for (let k = 1; k <= 6; k += 1) {
      const [display] = typed(planBoard(cols, rows, 16, SEED * 50 + k, { cols, rows }, 'control'), 'digits');
      if (display && display.x0 > 0 && display.y0 > 0 && display.x1 < cols && display.y1 < rows) shown += 1;
    }
    assert.ok(shown >= least, `on ${shown} of 6, ${cols}x${rows}`);
  }
  // As measured on the page in a 2557x1352 window: tty1 and tty2 down to 920 px in the left
  // margin (to 728), tty3 down to 566 in the right one, and the modules from 751 to 1791.
  const [left, right] = openView(255, 135);
  assert.ok(left.y0 >= 92 && left.y0 <= 96 && left.x1 <= 75 && left.x1 >= 70, JSON.stringify(left));
  assert.ok(right.y0 >= 57 && right.y0 <= 60 && right.x0 >= 179 && right.x0 <= 182, JSON.stringify(right));
  // openView copies these numbers. If one of them changes, it has to follow.
  const [shells, theme] = ['js/ui/terminal-ui.js', 'css/theme.css'].map((file) => readFileSync(new URL(`../site/assets/${file}`, import.meta.url), 'utf8'));
  for (const line of ['const SIDE_GAP = 8;', 'const STARTUP_SHELL_H = 430;', 'Math.round(half * 0.8)']) assert.ok(shells.includes(line), line);
  assert.ok(theme.includes('--content-width: clamp(48rem, calc(100vw - 50rem), 68rem);'));
});

// (Owner request, December 26, 2026: a GPU on every one, after a boot that had none.)
test('every control board has one GPU, with as much memory and as good a port as there is room for', () => {
  const sizes = [[307, 164, 4], [192, 95, 2], [154, 73, 0], [137, 63, 0], [118, 75, 0], [82, 111, 0], [96, 95, 0], [110, 70, 0], [80, 60, 0], [64, 95, 0], [58, 95, 0]];
  for (const [cols, rows, least] of sizes) {
    for (let seed = 1; seed <= 4; seed += 1) {
      const board = planBoard(cols, rows, Math.min(40, Math.round((cols * rows) / 750)), seed, { cols, rows }, 'control');
      const where = `${cols}x${rows}, seed ${seed}`;
      const gpus = board.chips.filter((part) => part.label === 'GPU');
      assert.equal(gpus.length, 1, `one of them, ${where}`);
      const [gpu] = gpus;
      const hero = board.chips.find((part) => part.hero);
      assert.ok((gpu.x1 - gpu.x0) * 1.4 <= hero.x1 - hero.x0, `well short of MKb<3, ${where}`);
      assert.ok(gpu.x0 > 0 && gpu.y0 > 0 && gpu.x1 < cols && gpu.y1 < rows, `in view, ${where}`);
      const vram = typed(board, 'vram');
      assert.ok(vram.length >= least, `${vram.length} memory chips, ${where}`);
      assert.deepEqual(new Set(gpu.vram || []), new Set(vram), `all of it the GPU's, ${where}`);
      const lines = vram.flatMap((chip) => board.traces.filter((t) => t.end === chip || t.chip === chip));
      assert.ok(lines.length === vram.length * 5 && lines.every((t) => t.chip === gpu), `five lines to each, ${where}`);
      if (vram.length) assert.equal(new Set(lines.map(reach)).size, 1, `every one of them as long, ${where}`);
      // It is there for the rest of the board, not only for its own memory and screen.
      // (A row of resistors on a bus is no chip, but the bus goes on through it.)
      const own = new Set([hero, gpu.memory, ...vram]);
      const reached = new Set([gpu]);
      for (const part of reached) {
        for (const t of board.traces) {
          if (!isNet(t) || (t.chip !== part && t.end !== part)) continue;
          const other = t.chip === part ? t.end : t.chip;
          if (!own.has(other) && (!other.fixed || other.type === 'series')) reached.add(other);
        }
      }
      const others = [...reached].filter((part) => part !== gpu && part.type !== 'series');
      assert.ok(others.length >= 4, `wired to the board (${others.length} chips), ${where}`);
      // Its own port, on a big one always, and all the ports on one edge, as on a real panel.
      const [screen] = typed(board, 'hdmi');
      if (least === 4) assert.ok(screen, `a port of its own, ${where}`);
      if (screen) assert.ok(screen === gpu.port && portSteps(board, screen).at(-1)[0].end === gpu, `straight to it, ${where}`);
      const ports = board.chips.filter((part) => part.kind === 'port');
      assert.ok(new Set(ports.map((port) => String(port.sides[0].out))).size <= 1, `on one edge, ${where}`);
    }
  }
});

test('a control board\'s address switches say 42, each wired to the chip on one side and to ground on the other', () => {
  for (const board of controlBoards()) {
    const { where = 'desktop' } = board;
    const [dip] = typed(board, 'dip');
    assert.equal(parseInt(dip.set, 2), 42);
    const [lines, grounds] = wiresOf(board, dip);
    assert.ok(lines.length === dip.set.length && lines.every((t) => t.chip.label === 'MCU' && t.end === dip && t.tone === 'gold' && t.flow === 'press'), `read by the chip, ${where}`);
    assert.ok(grounds.length === dip.set.length && grounds.every((t) => t.via && !t.end), where);
    // The first of them is at the left, or the top, whichever way it lies.
    for (const { pins } of dip.sides) assert.ok(pins.every(([x, y], i) => !i || x + y > pins[i - 1][0] + pins[i - 1][1]), where);
  }
});

// ---------- MKb<3's rules on every boot ----------

// The rare failures (December 24, 2026): a sweep of many boards on 15 screens found MKb<3
// wired to passers-by on its left and top, buses that stopped short of the edge, a memory
// column walled in on narrow windows, and 360 px phones with no MKb<3 at all.
// Stage 10 (owner go for the next stage, December 25, 2026): a graphics card, the one kind of
// board that plugs into another.
const cardBoards = () => ofKind('graphics').filter((board) => typed(board, 'edge').length);

test('a graphics card has its gold contacts along one real edge and its ports along the other', () => {
  const tops = new Set();
  let cards = 0;
  for (const board of cardBoards()) {
    cards += 1;
    const [edge] = typed(board, 'edge');
    const gpu = named(board, 'GPU');
    const { out } = edge.sides[0];
    tops.add(out[1]);
    assert.equal(out[1] ? edge.y0 : edge.x0, 0, 'flush with it');
    const ports = board.chips.filter((part) => part.kind === 'port');
    assert.ok(ports.length >= 2 && ports.every((port) => (out[1] ? port.x0 : port.y0) === 0 && port.sides[0].out[0] === out[1]), 'the ports on the other');
    // Its pairs run straight to the GPU, half of them each way, the ones the GPU sends
    // through capacitors by it.
    const got = linesFrom(board, gpu, edge);
    const caps = typed(board, 'coupling').find((row) => linesFrom(board, row, edge).length);
    const sent = linesFrom(board, caps, edge);
    assert.ok(got.length === 2 && sent.length === 2 && linesFrom(board, gpu, caps).length === 2);
    assert.ok([...got, ...sent].every((t) => t.pair && t.points.length === 2), 'straight');
    assert.ok(got.every((t) => t.toward === gpu) && sent.every((t) => t.toward === edge), 'each only ever one way');
    assert.ok(Math.max(...linesFrom(board, gpu, caps).map(reach)) < Math.min(...sent.map(reach)) + 1, 'nearer to the GPU, which sends');
    // The supply comes in by the short part, before the notch, onto copper of its own.
    const [supply] = board.traces.filter((t) => t.chip === edge && !t.end);
    assert.ok(supply.via && supply.tone === 'gold' && supply.signal === 'power');
    assert.ok(board.areas.some((area) => area.lines.length === 1 && area.lines[0] === supply && area.vias.length > 8), 'with vias down to its plane');
    // That copper starts where the first three contacts end, the only 12 V ones on a real
    // card, and touches no other (Alexis, December 25, 2026: it used to lie over all of them).
    const feed = board.areas.find((area) => area.lines[0] === supply);
    const before = Math.sign(out[1] ? edge.x0 + edge.x1 - edge.notch[0] * 2 : edge.y0 + edge.y1 - edge.notch[1] * 2);
    const spot = (u, v) => (out[1] ? [edge.notch[0] + u * before, edge.y1 + v] : [edge.x1 + v, edge.notch[1] + u * before]);
    for (let k = 0; k < 11; k += 1) {
      const covered = (v) => feed.shapes.some((shape) => within(shape, spot((7.5 + 5 * k) / PX, v)));
      assert.ok(!covered(0.5) && !covered(0.95), `not over contact ${k + 1}`);
      assert.equal(covered(1.05), k < 3, `contact ${k + 1}, ${board.where}`);
      assert.ok(k < 3 || !covered(2), `well clear of contact ${k + 1}`);
    }
    const along = ([x, y]) => Math.abs(out[1] ? x - edge.notch[0] : y - edge.notch[1]) * PX;
    assert.ok(along(supply.points[0]) < edge.key && [...got, ...sent].every((t) => along(farEnd(t)) > edge.key), 'the notch between');
    assert.ok(board.print.texts.some(({ text }) => text === '12V'));
    // Nothing runs through the contacts or past their ends, and there is no copper by them.
    const pour = new Set(board.pours.map((point) => `${point}`));
    for (let x = edge.x0 - 1; x <= edge.x1 + 1; x += 1) for (let y = edge.y0 - 1; y <= edge.y1 + 1; y += 1) assert.ok(!pour.has(`${[x, y]}`), 'bare board');
    // Its drive, on a full-size one, has the lanes at the far end, which the GPU leaves free,
    // but not the short contact there: that only says there is a card in.
    const [slot] = typed(board, 'm2');
    assert.equal(Boolean(slot), gpu.vram.length === 4, `a drive on a big one, ${board.where}`);
    const stored = slot ? linesFrom(board, edge, slot) : [];
    const length = Math.max(edge.x1 - edge.x0, edge.y1 - edge.y0) * PX;
    for (const t of stored) assert.ok(along(t.points[0]) > length / 2 && along(t.points[0]) <= length - 2 * PX, 'the last of the contacts but the short one');
    const mine = new Set([supply, ...got, ...sent, ...stored]);
    for (const trace of board.traces.filter((t) => !mine.has(t))) {
      for (const [x, y] of spreadOut(trace)) assert.ok(x < edge.x0 || y < edge.y0 || x > edge.x1 + out[0] || y > edge.y1 + out[1], `${trace.chip.ref} keeps out of it`);
    }
  }
  assert.ok(cards >= 7 && tops.size === 2, `${cards} of them, either way round`);
});

test('a graphics card\'s GPU has identical memory on two sides, all as far from it, and is well short of MKb<3', () => {
  const counts = new Set();
  for (const board of cardBoards()) {
    const gpu = named(board, 'GPU');
    const hero = board.chips.find((part) => part.hero);
    assert.ok((gpu.x1 - gpu.x0) * 1.4 <= hero.x1 - hero.x0, 'MKb<3 is the big one');
    const { vram } = gpu;
    assert.deepEqual(new Set(typed(board, 'vram')), new Set(vram));
    counts.add(vram.length);
    const ways = vram.map((chip) => chip.sides[0].out);
    assert.equal(new Set(ways.map(String)).size, 2, 'on two sides');
    const lines = vram.map((chip) => board.traces.filter((t) => t.end === chip || t.chip === chip));
    for (const bus of lines) assert.ok(bus.length === 5 && bus.every((t) => t.chip === gpu && t.points.length === 2), 'five lines each, straight to it and nowhere else');
    assert.equal(new Set(lines.flat().map(reach)).size, 1, 'every one of them as long');
    assert.equal(new Set(lines.flat().map((t) => t.tone)).size, 1, 'and one colour');
    assert.equal(new Set(vram.map((chip) => `${chip.x1 - chip.x0}x${chip.y1 - chip.y0}`)).size, 1);
    // Capacitors between the chips on a full-size one.
    if (vram.length === 4) {
      for (const way of new Set(ways.map(String))) {
        const side = gpu.sides.find((one) => `${scaleBy(one.out, -1)}` === way);
        const caps = board.traces.filter((t) => t.chip === gpu && t.end && t.end.type === 'cap' && side.pins.some((pin) => same(pin, t.points[0])));
        assert.ok(caps.length >= 2, 'between them');
      }
    }
  }
  assert.deepEqual([...counts].sort(), [2, 4], 'four on a big one, two on a small one');
});

test('a graphics card\'s GPU works its memory hard, but MKb<3 is still the busiest chip by far', () => {
  const board = cardBoards().find((one) => named(one, 'GPU').vram.length === 4);
  const [traffic, ambient] = [makeTraffic(linksOf(board), { target: 16 }), makeAmbient(quietOf(board), { cap: 110 })];
  const seen = new Set();
  const work = new Map(); // pulses to or from each chip
  for (let t = 0; t < 40 * 30; t += 1) {
    traffic.tick(1 / 30);
    ambient.tick(1 / 30);
    for (const pulse of [...traffic.pulses, ...ambient.pulses]) {
      if (seen.has(pulse)) continue;
      seen.add(pulse);
      for (const part of [pulse.trace.chip, pulse.trace.end]) work.set(part, (work.get(part) || 0) + 1);
    }
  }
  const of = (part) => work.get(part) || 0;
  const [hero, gpu] = [board.chips.find((part) => part.hero), named(board, 'GPU')];
  assert.ok(gpu.vram.every((chip) => of(chip) >= 10), `all of its memory is used (${gpu.vram.map(of)})`);
  assert.ok(of(hero) > of(gpu) * 3, `${of(hero)} against ${of(gpu)}`);
});

test('a graphics card has six to eight phases where there is room, each with a line from the controller', () => {
  const seen = new Set();
  for (const [cols, rows] of [[256, 131], [308, 164]]) {
    for (let seed = 1; seed <= 6; seed += 1) {
      const board = planBoard(cols, rows, 40, seed, { cols, rows }, 'graphics');
      const { fets, coils, cans, controller } = powerOf(board);
      seen.add(fets.length);
      assert.ok(fets.length >= 6 && fets.length <= 8 && coils.length === fets.length && cans.length === fets.length, `${fets.length}, ${cols}x${rows}, seed ${seed}`);
      for (const fet of fets) assert.equal(linesFrom(board, controller, fet).length, 1);
      assert.ok(typed(board, 'edge').length === 1 && heartIsOpen(board));
    }
  }
  assert.ok(seen.size >= 2, 'not always as many');
});

test('MKb<3\'s left and top go to its own memory and PCH only, and its other buses leave the window', () => {
  // The last seeds on two of them had a right-side line leave by the top of the board.
  for (const [cols, rows, ...more] of [[192, 95, 3, 201], [137, 63, 90, 93, 272], [82, 111], [64, 95]]) {
    for (const seed of [101, 102, 103, 104, 105, 106, 107, 108, ...more]) {
      const board = planBoard(192, 111, 28, seed, { cols, rows });
      const where = `${cols}x${rows}, seed ${seed}`;
      assert.ok(heartIsOpen(board), `open at ${where}`);
      const hero = board.chips.find((c) => c.hero);
      const right = [];
      const bottom = [];
      for (const trace of board.traces.filter((t) => t.chip === hero || t.end === hero)) {
        const [pin, other] = trace.chip === hero ? [trace.points[0], trace.end] : [trace.points[trace.points.length - 1], trace.chip];
        if (pin[0] < hero.x0 || pin[1] < hero.y0) assert.ok(hero.companions.includes(other), `left and top: its own parts only, ${where}`);
        else (pin[0] > hero.x1 ? right : bottom).push(trace);
      }
      // Where each line first touches the window's edge: its own one, not the other.
      const leaves = (trace) => walk(trace.chip === hero ? trace.points : [...trace.points].reverse()).cells
        .map((cell) => cell.split(',').map(Number)).find(([x, y]) => x >= cols || y >= rows);
      for (const line of right) assert.ok((leaves(line) || [0])[0] >= cols, `right: every line leaves there, ${where}`);
      for (const line of bottom) assert.ok((leaves(line) || [0, 0])[1] >= rows, `bottom: every line leaves there, ${where}`);
    }
  }
});

test('the narrowest phones have MKb<3 too, in its corner', () => {
  for (const [cols, rows] of [[36, 66], [39, 67], [41, 75]]) {
    for (let seed = 1; seed <= 8; seed += 1) {
      const board = planBoard(cols, rows + 14, 4, seed, { cols, rows });
      const hero = board.chips.find((c) => c.hero);
      assert.ok(hero, `there at ${cols}x${rows}, seed ${seed}`);
      assert.ok(cols - hero.x1 <= 13 && rows - hero.y1 <= 13, 'bottom-right');
    }
  }
});

test('MKb<3 has 42% of its dots lit on average, and never more than 48%', () => {
  let total = 0;
  const seeds = [7, 3, 11];
  for (const seed of seeds) {
    const board = planBoard(192, 108, 28, seed, { cols: 192, rows: 108 });
    const hero = board.chips.find((c) => c.hero);
    const lights = makeLights([hero]);
    let peak = 0;
    let sum = 0;
    let frames = 0;
    for (let t = 0; t < 90 * 60; t += 1) {
      lights.tick(1 / 60);
      if (t % 15 === 0) lights.poke(hero);
      const on = lights.dots.filter((d) => d.on).length / lights.dots.length;
      peak = Math.max(peak, on);
      if (t > 300) {
        sum += on;
        frames += 1;
      }
    }
    total += sum / frames;
    assert.ok(peak <= 0.48, `never over 48% (${(peak * 100).toFixed(1)}%)`);
  }
  const average = total / seeds.length;
  assert.ok(average > 0.405 && average < 0.435, `about 42% on average (${(average * 100).toFixed(1)}%)`);
});

// The board notices its visitor (owner request, December 26, 2026): what they do adds a
// little data on top of an idle flow that stays as it is.
const steps = (traffic, reactions, seconds, each = () => {}) => {
  const orders = []; // the chips told to switch a relay
  for (let t = 0; t < seconds; t += 1 / 30) {
    each(t);
    const reached = traffic.tick(1 / 30);
    for (const { order } of reactions.tick(1 / 30, reached.map(({ guest }) => guest).filter(Boolean))) if (order) orders.push(order);
  }
  return orders;
};
const switchersOf = (board) => new Set(board.traces.filter((t) => t.role === 'gate').map((t) => t.chip));
const guestsOf = (traffic) => traffic.pulses.filter(({ transfer }) => transfer.guest);

test('what a visitor does comes in at the right port and goes on over real nets', () => {
  let [answered, asked] = [0, 0];
  const seen = { fetched: 0, look: 0, found: 0, order: 0, save: 0 };
  for (const board of [...controls.slice(0, 10), ...fullControls.slice(-3)]) {
    const links = linksOf(board);
    const switchers = switchersOf(board);
    const where = `${board.cols}x${board.rows}`;
    // Is there any way over the nets from this port to MKb<3, but by its power lines?
    const joined = (type) => {
      const reached = new Set(board.chips.filter((part) => part.kind === 'port' && part.type === type));
      for (const part of reached) for (const { a, b, lines } of links) if ((a === part || b === part) && lines[0].heroSide !== 'bottom') reached.add(a === part ? b : a);
      return [...reached].some((part) => part.hero);
    };
    for (const visit of ['key', 'move', 'scroll', 'command', 'page']) {
      const traffic = makeTraffic(links, { target: 0 });
      const reactions = makeReactions(links, traffic, { switchers });
      const has = (type) => board.chips.some((part) => part.kind === 'port' && part.type === type); // (a small board leaves some ports out)
      const sent = new Map(); // each kind of word -> its transfers, in order
      reactions.visit(visit);
      const orders = steps(traffic, reactions, 90, () => {
        for (const { kind, sent: transfer } of reactions.words) {
          if (!sent.has(kind)) sent.set(kind, []);
          if (transfer && !sent.get(kind).includes(transfer)) sent.get(kind).push(transfer);
        }
      });
      assert.equal(reactions.words.length + guestsOf(traffic).length, 0, 'it all gets there, or is let go');
      const due = { key: [['key', 'usb']], move: [['move', 'usb']], scroll: [['picture', 'hdmi']], command: [['command', 'usb'], ['picture', 'hdmi']], page: [['answer', 'lan'], ['page', 'lan'], ['picture', 'hdmi']] }[visit];
      // What the board does about it depends on what there is a way to.
      const after = { command: ['look', 'found', 'order'], page: ['save'] }[visit] || [];
      assert.equal(orders.length, sent.has('order') ? 1 : orders.length && switchers.has(sent.get('command').find(({ to }) => !to.through).to) ? 1 : 0, `one relay for a command, ${where}`);
      assert.ok(orders.every((part) => switchers.has(part)), `asked of the chip that runs them, ${where}`);
      assert.deepEqual([...sent.keys()].filter((kind) => !after.includes(kind)).sort(), due.filter(([, port]) => has(port)).map(([kind]) => kind), `${visit}, ${where}`);
      for (const [kind, way] of sent) {
        const [first, last] = [way[0].from, way[way.length - 1].to];
        way.forEach(({ link, from, to, packets }, i) => {
          assert.ok(links.includes(link) && [link.a, link.b].includes(from) && [link.a, link.b].includes(to) && from !== to, 'from one end of a net to the other');
          assert.ok(!i || from === way[i - 1].to, 'on from where it got to');
          assert.equal(packets, way[0].packets, 'as long as it set out');
          assert.ok(link.lines[0].heroSide !== 'bottom', 'never over the power lines of MKb<3');
        });
        assert.ok(!last.through, `to a chip or a port, ${kind}, ${where}`);
        if (kind in seen) seen[kind] += 1;
        if (['key', 'move', 'command'].includes(kind)) assert.equal(first.type, 'usb', where);
        if (kind === 'picture' && first.type === 'vram') seen.fetched += 1;
        // Out of the graphics chip's own memory if that drives the screen.
        if (kind === 'picture') assert.equal(first.type === 'vram', links.some(({ a, b }) => a === way.find(({ from }) => !from.through && from.type !== 'vram').from && b.type === 'vram'), `a picture comes from where it is kept, ${where}`);
        if (kind === 'look') assert.ok(way.length === 1 && first.hero && way[0].link.lines[0].heroSide === 'left', `into MKb<3's memory, ${where}`);
        if (kind === 'found') assert.ok(way[0].link === sent.get('look')[0].link && last.hero && way[0].packets > sent.get('look')[0].packets, `and more comes back, ${where}`);
        if (kind === 'order') assert.ok(switchers.has(last), where);
        // (Its light blinks as data gets to the slot: makeLeds.)
        if (kind === 'save') assert.ok(last.onCard && way.some(({ to }) => to.type === 'm2'), `kept on the drive, ${where}`);
        if (kind === 'key' || kind === 'move') assert.ok(way.slice(0, -1).every(({ to }) => to.through), `only as far as the chip behind the port, ${where}`);
        if (kind === 'picture') assert.equal(last.type, 'hdmi', where);
        if (kind === 'page') assert.equal(last.type, 'lan', `the request goes out, ${where}`);
        if (kind === 'answer') assert.ok(first.type === 'lan' && way[0].packets > sent.get('page')[0].packets, `and the longer answer comes in, ${where}`);
        if (!['command', 'answer'].includes(kind)) continue;
        if (joined(first.type)) asked += 1;
        if (last.hero) answered += 1;
      }
    }
  }
  for (const [kind, count] of Object.entries(seen)) assert.ok(count >= 3, `${kind} on ${count} boards`);
  assert.ok(asked >= 6 && answered >= asked * 0.8, `where there is a way to MKb<3 they get there (${answered} of ${asked})`);
});

test('a board with nobody there is not changed at all, and a busy visitor never floods it', () => {
  const board = fullControls[0];
  const links = linksOf(board);
  const told = ({ log }) => log.map(({ link, from, packets }) => `${links.indexOf(link)}:${from === link.a}:${packets}`).join();
  const start = rolls;
  const alone = makeTraffic(links, { target: 30 });
  for (let t = 0; t < 20; t += 1 / 30) alone.tick(1 / 30);
  rolls = start;
  const watched = makeTraffic(links, { target: 30 });
  steps(watched, makeReactions(links, watched, { switchers: switchersOf(board) }), 20);
  assert.equal(told(watched), told(alone), 'the same to the last beat');
  // Hammering on the keys, Enter and links all at once, with the mouse never still.
  const run = (busy) => {
    const traffic = makeTraffic(links, { target: 30 });
    const reactions = makeReactions(links, traffic, { switchers: switchersOf(board) });
    let [own, count, peak] = [0, 0, 0];
    const used = new Set();
    steps(traffic, reactions, 60, () => {
      if (busy) for (const kind of ['move', 'key', 'key', 'command', 'page', 'scroll']) reactions.visit(kind);
      const guests = guestsOf(traffic).length;
      own += traffic.pulses.length - guests;
      count += 1;
      peak = Math.max(peak, guests);
      for (const { transfer } of traffic.pulses) if (!transfer.guest) used.add(transfer.link);
      const going = (kind) => reactions.words.filter((word) => word.kind === kind).length;
      assert.ok(going('command') <= 2 && going('page') + going('answer') <= 1 && going('picture') <= 1 && going('key') + going('move') <= 11, `few words at once (${going('key')} keys)`);
      assert.ok(going('look') + going('found') <= 1 && going('order') <= 1 && going('save') <= 1, 'and what comes of them one at a time');
      const ways = new Map();
      for (const { trace, inward } of traffic.pulses) {
        assert.ok(!ways.has(trace) || ways.get(trace) === inward, 'one direction per wire');
        ways.set(trace, inward);
      }
    });
    return { own: own / count, peak, used: used.size, traffic };
  };
  const [quiet, busy] = [run(false), run(true)];
  assert.equal(quiet.peak, 0);
  assert.ok(busy.peak > 0 && busy.peak <= 40, `at most 40 pulses of it (${busy.peak})`);
  assert.ok(Math.abs(busy.own / quiet.own - 1) < 0.12, `the idle flow stays level (${quiet.own.toFixed(0)} and ${busy.own.toFixed(0)} pulses)`);
  assert.equal(busy.used, quiet.used, 'on all the same buses');
  // What is kept from page to page is the idle flow alone.
  assert.equal(busy.traffic.snapshot().t.flatMap((entry) => entry[5]).length, busy.traffic.pulses.length - guestsOf(busy.traffic).length);
});

test('a command switches one relay, and a failed one sounds the buzzer, with every quiet line still getting its turn', () => {
  const board = fullControls[0];
  const quiet = quietOf(board);
  const [mcu] = switchersOf(board);
  const buzzer = typed(board, 'buzzer')[0];
  const codes = makeCodes(board.chips);
  const beeper = makeBeeper(board.chips, codes);
  const ambient = makeAmbient(quiet, { cap: 110 });
  assert.ok(mcu && buzzer, 'both there');
  const run = (seconds, each = () => {}) => {
    for (let t = 0; t < seconds; t += 1 / 30) {
      each(t);
      for (const { part } of ambient.tick(1 / 30)) beeper.poke(part);
      beeper.tick(1 / 30);
    }
  };
  run(4);
  // One relay changes over, and only one is told to.
  const before = ambient.relays.map((relay) => relay.asked);
  const soon = ambient.relays.map((relay) => relay.at);
  ambient.order(mcu);
  assert.equal(ambient.relays.filter((relay, i) => relay.at !== soon[i]).length, 1, 'one of them, at once');
  const told = ambient.relays.findIndex((relay, i) => relay.at !== soon[i]);
  run(1);
  assert.notEqual(ambient.relays[told].asked, before[told], 'it is on its way');
  ambient.order(board.chips.find((part) => part.hero)); // no relays of its own: nothing happens
  // The buzzer: once for each time, soon, and never on its own.
  assert.equal(beeper.rings().length, 0);
  assert.ok(ambient.call(buzzer));
  beeper.call();
  let beeps = 0;
  let was = false;
  let first = 0;
  run(30, (t) => {
    const now = beeper.rings().length > 0;
    if (now && !was) {
      beeps += 1;
      first = first || t;
    }
    was = now;
  });
  assert.equal(beeps, 1, 'one beep');
  assert.ok(first < 6, `soon after (${first.toFixed(1)} s)`);
  // Typing nonsense without end: the chip's other lines go on lighting as they did.
  const lit = new Set();
  run(40, (t) => {
    if (Math.round(t * 30) % 20 === 0) {
      ambient.order(mcu);
      if (ambient.call(buzzer)) beeper.call();
    }
    assert.ok(ambient.pulses.filter((pulse) => !pulse.feed && !pulse.power).length <= 110, 'within the cap');
    for (const { trace } of ambient.pulses) lit.add(trace);
  });
  const dark = quiet.filter((trace) => trace.chip === board.traces.find((t) => t.end === buzzer).chip && !lit.has(trace));
  assert.equal(dark.length, 0, `${dark.length} of its lines never lit`);
  // Out of view, or no buzzer at all: nothing to sound.
  assert.equal(makeAmbient(quiet, { visible: () => false }).call(buzzer), false);
  assert.equal(ambient.call(null), false);
});

test('no port in view, no reaction', () => {
  const links = linksOf(fullControls[0]);
  const hidden = makeTraffic(links, { target: 0 });
  const phone = linksOf(boards.find(({ cols }) => cols === 38));
  const small = makeTraffic(phone, { target: 0 });
  for (const [traffic, reactions] of [[hidden, makeReactions(links, hidden, { visible: () => false })], [small, makeReactions(phone, small)]]) {
    for (const kind of ['key', 'move', 'scroll', 'command', 'page']) reactions.visit(kind);
    steps(traffic, reactions, 2);
    assert.equal(traffic.pulses.length, 0);
    assert.equal(reactions.words.length, 0);
  }
});

test('the board stops listening to the visitor when it stops, and never listens when it must keep still', () => {
  const live = [];
  const target = (name) => ({
    addEventListener(type, handler, options) {
      const entry = `${name} ${type}`;
      live.push(entry);
      const signal = options && options.signal;
      if (signal) signal.addEventListener('abort', () => live.splice(live.indexOf(entry), 1));
    },
    removeEventListener(type) { live.splice(live.indexOf(`${name} ${type}`), 1); },
  });
  const element = () => ({ setAttribute() {}, append() {}, prepend() {}, remove() {}, getContext: () => new Proxy({}, { get: () => () => {} }) });
  const kept = [globalThis.window, globalThis.document];
  globalThis.window = { ...target('window'), innerWidth: 1920, innerHeight: 950, requestAnimationFrame: () => 1, cancelAnimationFrame() {}, clearTimeout() {}, setTimeout() {} };
  globalThis.document = { ...target('document'), createElement: element, body: element() };
  try {
    for (let i = 0; i < 3; i += 1) {
      const background = startCircuit();
      for (const type of ['keydown', 'pointerdown', 'pointermove', 'scroll', 'rwa:page', 'rwa:bell']) assert.equal(live.filter((entry) => entry === `document ${type}`).length, 1, `listens for ${type} once`);
      background.stop();
      assert.deepEqual(live, [], 'and leaves nothing behind');
    }
    const still = startCircuit({ still: true });
    assert.ok(!live.some((entry) => /keydown|pointer|scroll|rwa:/.test(entry)), 'not under reduced motion');
    still.stop();
  } finally {
    [globalThis.window, globalThis.document] = kept;
  }
});

test('chip dots light up and go out at random, and data arriving sets a burst going', () => {
  const board = planBoard(192, 108, 28, 7, { cols: 192, rows: 108 });
  const hero = board.chips.find((c) => c.kind === 'bga');
  assert.ok(chipDots(hero).length > 100, 'the processor has its ball grid');
  // Quad packages: 7 thermal vias along a side of 8 cells or more, 3 along a shorter one.
  for (const part of board.chips.filter((c) => c.kind === 'qfp')) {
    const [nx, ny] = [part.x1 - part.x0, part.y1 - part.y0].map((side) => (side >= 8 ? 7 : 3));
    assert.equal(chipDots(part).length, nx * ny, `${part.label} (${part.x1 - part.x0} cells)`);
    assert.ok(chipDots(part).every(([x, y]) => x > part.x0 * PX && x < part.x1 * PX && y > part.y0 * PX && y < part.y1 * PX), 'all of them on it');
  }
  assert.ok(board.chips.some((c) => c.kind === 'qfp' && c.x1 - c.x0 >= 8), 'a medium one to check');
  const lights = makeLights(board.chips);
  let peak = 0;
  let seenOn = new Set();
  for (let t = 0; t < 400; t += 1) {
    lights.tick(0.05);
    if (t === 200) lights.poke(hero);
    const lit = lights.dots.filter((d) => d.level > 0);
    peak = Math.max(peak, lit.length / lights.dots.length);
    for (const d of lit) seenOn.add(d);
  }
  assert.ok(seenOn.size > lights.dots.length * 0.5, 'most dots light up within 20 seconds');
  assert.ok(peak < 0.5, `never more than half lit at once (${peak.toFixed(2)})`);
});

// The lane rule (owner request, October 16, 2026): data on a wire never meets data
// going the other way, and a train following on the same wire never runs into the one
// ahead.
test('data never meets head-on on a wire, and trains never run into each other', () => {
  for (const board of boards.filter((b) => b.cols >= 96)) {
    const links = linksOf(board);
    const quiet = quietOf(board);
    const traffic = makeTraffic(links, { target: 16 });
    const ambient = makeAmbient(quiet, { cap: 64 });
    let trains = 0;
    for (let t = 0; t < 40 * 30; t += 1) {
      for (const { part } of traffic.tick(1 / 30)) ambient.poke(part);
      for (const landed of ambient.tick(1 / 30)) if (landed.inward) traffic.kick(landed.part);
      const byTrace = new Map();
      for (const pulse of [...traffic.pulses, ...ambient.pulses]) {
        if (!byTrace.has(pulse.trace)) byTrace.set(pulse.trace, []);
        byTrace.get(pulse.trace).push(pulse);
      }
      for (const here of byTrace.values()) {
        assert.equal(new Set(here.map((p) => p.inward)).size, 1, 'one direction per wire');
        here.sort((a, b) => b.d - a.d);
        if (here.length > 1) trains += 1;
        for (let i = 1; i < here.length; i += 1) {
          const ahead = here[i - 1];
          const tail = (ahead.tail || 10) * 4;
          assert.ok(here[i].d <= ahead.d - tail + 0.5, 'a following pulse stays behind the tail ahead');
        }
      }
    }
    assert.ok(trains > 0, 'data goes in trains as well as single beats');
  }
});
