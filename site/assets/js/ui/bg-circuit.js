// The default background (owner decision, October 13, 2026; it was "circuit" before): a
// printed circuit board, with pulses of light running along its traces. "background
// default" brings it back; ui/backgrounds.js starts and stops it, ui/canvas-bg.js runs
// the loop.
//
// ui/circuit-layout.js lays the board out, with how it is done and the rules it keeps, from
// the parts in ui/circuit-parts.js.
// The board is planned for the whole screen and drawn once onto an offscreen canvas, so
// each frame only copies it and draws the pulses, and resizing the window shows more or
// less of the same board. Data flows between parts over their nets as chains of cause and
// effect (makeTraffic, below); each part also works through its stubs, resistors and
// escaping buses on a slow cycle (makeAmbient), so every wire lights up now and then. What a
// visitor does adds a little to that (makeReactions).
//
// Decorative only, on a transparent canvas; the part labels are fixed strings and numbers
// drawn with fillText.

import { el } from '../utils/dom.js';
import { startCanvas } from './canvas-bg.js';
import { sessionStore, readJson, writeJson } from '../core/storage.js';
import { SESSION_KEYS } from '../core/constants.js';
import { COLORS, planBoard } from './circuit-layout.js';
import { CELL, rand, add, scale, dot, shuffle, isLogic, isNet, allPins, outline, centre, SIGNAL, COPPER, INPUT_PARTS, PLATE } from './circuit-parts.js';

// (planBoard is the only thing with a seed: what moves on the board is new every time.
// Looked up at each call, for the tests to put numbers of their own in its place.)
const random = () => Math.random();

const AREA_PER_PART = 75000; // px^2 of board per main part
const MIN_PARTS = 3;
// The most, up to a 1440p screen. Past that it grows with the screen (grown), as at 40 a 4K
// board had no more big chips than a 1440p one on 2.25 times the room, and looked thin
// (owner request, December 27, 2026: the board could be filled out better at 4K).
const MAX_PARTS = 40;
const MAX_PULSES = 240; // data on the nets
const MAX_AMBIENT = 110; // pulses on stubs, resistors and escaping buses at once
// That was set for screens up to 1440p. A 4K one shows 2.25 times as much board, and with the
// same cap its quiet lines queued for their turns: the boot code display took 25 to 98 seconds
// to reach 42, against 11 to 33 at 1440p and 1080p. So above 1440p the cap grows with the
// window (grown; December 27, 2026, as the wallpaper had done for itself), the lines in view
// light as densely as on a 1440p screen, and the display gets there in 12 to 20 seconds.
const UP_TO = 2560 * 1440; // px
const grown = (cap, px) => Math.round(cap * Math.max(1, px / UP_TO));
const PHASE_STEP = [0.26, 0.34]; // seconds between one phase of the power corner and the next, fixed for a board
const REGULATOR_ROUND = [1.7, 2.3]; // seconds for all the voltage regulators to take a turn, fixed for a board
// A control board's relays (relayBank in circuit-layout.js): seconds from its chip's word to
// switch on until the next to switch off, and from that until the next. The current takes
// about 0.8 s to reach the coil, so it is on 4.2 of every 10 on average: the owner's 42%.
const RELAY_ON = [4.2, 5.9];
const RELAY_OFF = [4.2, 6];
const RELAY_LOAD = 1.1; // seconds between pulses of what it switches
const RELAY_THROW = 0.12; // seconds for its arm to swing across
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
// How much of the most it could a chip or a phase draws at each of its turns, at random:
// 42% on average, the owner's rule for anything random here (December 25, 2026; the answer
// to life, the universe and everything). It sets how bright its current is (drawCurrent).
const LOAD = [0.2, 0.64];
const LOAD_AVERAGE = (LOAD[0] + LOAD[1]) / 2;
const TURNS_PER_TICK = 4; // most of those a part starts in one frame
const NEGLECT = 8; // seconds a link in view may go without data before it starts a chain
const MAX_HOPS = 10; // a chain of transfers ends after this many
const REPLY_CHANCE = 0.25; // a part answers back on the bus it was reached on
const CARRY_ON = 0.85; // chance a part passes data on once it arrives
// What a visitor sets off (makeReactions), over and above all that.
const MAX_GUESTS = 40; // pulses at once
const GUEST_LINES = 3; // the most lines of a bus it takes
const GUEST_SPEED = 340; // px a second: quicker than the rest, for the board to seem prompt
const MAX_COMMANDS = 2; // on their way across the board at once
const MAX_KEYS = 2; // keys waiting for the cable: faster typing than it carries runs together
const MAX_KEY_WORDS = 10; // and on it at once, so that they leave the rest some room
const MOVE_GAP = 0.8; // seconds between two beats of a mouse on the move (a real one's come 125 or more a second)
const GUEST_WAIT = 1.2; // seconds a word waits for its next bus to clear before it looks for a way round
const GUEST_PATIENCE = 6; // and before it gives up
const TAIL = 10; // dots in a pulse's tail
const AMBIENT_TAIL = 6; // shorter, on the quiet lines: a quick blip, not a streak
const TAIL_GAP = 4; // px between tail dots
const PAIR_GAP = 4; // px between the two lines of a pair (wirePairs in circuit-layout.js)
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
// ones, muted here (owner pick, December 24, 2026, over the paths' own teal).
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
const toneColour = (trace) => COLORS[!trace ? 0 : trace.tone === 'gold' || trace.signal === 'power' || trace.signal === 'control' ? 2 : trace.tone === 'violet' ? 1 : 0];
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
// ('press'). The voltage regulators ('power' too) take their supply in, then run on to
// their output; the line that senses it has its direction set by the layout (`flow`). A
// control board's relays ('power' as well) each keep a time of their own (makeAmbient).
// null: the ordinary rules.
// 'beat' runs out as well, on a steady tick of its own: a management chip's one slow light.
const OUTWARD = new Set(['drive', 'power', 'beat']);
const wayOf = (trace) => {
  const flow = lineFlow(trace);
  return flow ? (OUTWARD.has(flow) && !trace.supply ? 'out' : 'in') : null;
};
function lineFlow(trace) {
  const own = heroFlow(trace);
  if (own || !trace) return own;
  if (trace.phase !== undefined || trace.regulator !== undefined || trace.relay !== undefined) return 'power';
  if (trace.flow) return trace.flow;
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
    const { inset, vias } = thermalPad(part);
    // (A long, narrow one, like a drive's controller, has more of them along its length.)
    const [nx, ny] = [w, h].map((side) => (side >= 8 * CELL ? 7 : vias));
    for (let i = 1; i <= nx; i += 1) {
      for (let j = 1; j <= ny; j += 1) dots.push([x + inset + ((w - inset * 2) * i) / (nx + 1), y + inset + ((h - inset * 2) * j) / (ny + 1)]);
    }
  }
  return dots;
}

// A quad package's thermal pad: its inset from the body edge, in pixels,
// and its vias a side. A medium package (8 cells or more a side) has a bigger pad with
// 7x7 vias (owner request, October 17, 2026: more glowing dots to match its size); a
// small one 3x3.
function thermalPad(part) {
  const side = Math.min(part.x1 - part.x0, part.y1 - part.y0);
  const [share, vias] = side >= 8 ? [0.22, 7] : [0.28, 3];
  return { inset: Math.round(side * CELL * share), vias };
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
// A server's management chip blinks its light for as long as it is well (managementChip in
// circuit-layout.js): on for 42% of every beat, the fade out included.
const HEARTBEAT = 2.4; // seconds
const BEAT_HOLD = HEARTBEAT * 0.42 - LED_FADE / 2;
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
        const { beats, driver } = led.part;
        if (led.part !== part && (beats || driver !== part)) continue;
        led.level = 1;
        led.hold = beats ? BEAT_HOLD : LED_HOLD;
      }
    },
    // The lit ones, for drawing: [x, y, level, colour].
    lit() {
      return leds.filter((led) => led.level > 0.02).map(({ part, level }) => [((part.x0 + part.x1) / 2) * CELL, ((part.y0 + part.y1) / 2) * CELL, level, COLORS[part.hue]]);
    },
  };
}

// The display on a desktop's board that shows how far it has got with starting up (codeDisplay
// in circuit-layout.js): a new code each time word of one lands on it, these being ones real
// boards show, in the order they come up, ending on the answer (owner's rule). `up` says it
// has got there, for what waits on the board having started (makeBeeper; the wallpaper's music).
//
// Once up it reads out the processor's temperature, as many real boards' displays do after
// starting (on ASUS boards the BIOS's "Q-Code LED Function" picks this; set to "POST Code Only"
// the display holds its last code instead). Owner request, December 27, 2026: "fluctuate to different q-codes but it
// 'defaults' to 42 since the real qcode fluctuates". So 42 is where it idles, in degrees, and
// now and then it wanders off in whole degrees and comes home: a flicker to 41 or 43, a warm
// spell of a few degrees, a jump of up to 7 as if something heavy ran for a moment (up fast,
// down a degree at a time, as a cooler brings it back), or a dip as a fan spins up. Always
// 40 to 49. It is away about 42% of the time (the owner's rate): the stay at 42 after each trip
// lasts in proportion to the trip. Still one reading per word that lands on it, so it changes
// only as a signal arrives, as the boot codes do; it holds 42 for a few readings when it first
// gets there.
// `booting`: false for a board that has been on for a while, or that must keep still (a still
// board has no loop to land anything, so it just shows 42).
const CODES = ['19', '2B', '4F', '92', 'A2', '42'];
const IDLE = 42; // degrees: the last code, read as a temperature
const AWAY = 0.42; // share of readings away from it
const SETTLE = [4, 7]; // readings at 42 when it first gets there, before its first trip
// One trip away from 42 and back, as the degrees off it of each reading. It ends back on 0.
function trip() {
  const roll = random();
  if (roll < 0.4) return [random() < 0.7 ? 1 : -1, 0]; // a flicker of a degree
  const out = [];
  if (roll < 0.52) out.push(-1, -2); // a fan spins up
  else if (roll < 0.82) { // a warm spell: up a degree at a time
    const top = 2 + Math.floor(random() * 2);
    for (let d = 1; d <= top; d += 1) out.push(d);
  } else { // something heavy for a moment: up two or three at a time, to 46 to 49
    const top = 4 + Math.floor(random() * 4);
    for (let d = 2 + Math.floor(random() * 2); d < top; d += 2 + Math.floor(random() * 2)) out.push(d);
    out.push(top);
  }
  // And back a degree at a time, holding a reading now and then as a real one does.
  for (let d = out[out.length - 1]; d !== 0;) {
    if (random() < 0.75) d -= Math.sign(d);
    out.push(d);
  }
  return out;
}
export function makeCodes(parts, { booting = false } = {}) {
  const display = parts.find((part) => part.type === 'digits') || null;
  const last = CODES.length - 1;
  let at = booting ? 0 : last; // the boot code it is on
  let off = 0; // degrees off 42, once up
  let ahead = []; // the rest of the trip it is on
  let away = 0; // readings off 42 on that trip
  let stay = null; // readings at 42 left, counting the one now (the first stay: SETTLE, rolled when it starts)
  return {
    display,
    code: () => (at < last ? CODES[at] : String(IDLE + off)),
    up: () => at === last,
    poke(part) {
      if (part !== display) return;
      if (at < last) {
        at += 1;
        return;
      }
      if (ahead.length) {
        off = ahead.shift();
        // Home: the stay is in proportion to the trip, for 42% of readings away on average.
        if (!ahead.length) stay = Math.max(1, Math.round(away * ((1 - AWAY) / AWAY) * (0.5 + random())));
        return;
      }
      if (stay === null) stay = SETTLE[0] + Math.floor(random() * (SETTLE[1] - SETTLE[0] + 1));
      if (stay > 1) {
        stay -= 1;
        return;
      }
      ahead = trip();
      away = ahead.filter((d) => d !== 0).length;
      off = ahead.shift();
    },
  };
}

// The buzzer's one beep (buzzer in circuit-layout.js; owner go, December 26, 2026): a board
// gives a single short one when it has started and all is well. So it waits until the display
// says so, if there is one (makeCodes), and for the signal to get to it; after that it is
// silent for as long as the board is on, whatever its line does, but for a command that failed
// (call; owner request, December 26, 2026, for more to react to the visitor): the bell of a
// terminal is this very buzzer. Seen, not heard: rings that spread from its hole (rings).
// Exported for tests.
const BEEP = 0.9; // seconds
const BEEP_RING = 0.5; // seconds each ring takes to spread and fade
const BEEP_STEP = 0.15; // from one ring to the next
export function makeBeeper(parts, codes, { booting = false } = {}) {
  const buzzer = parts.find((part) => part.type === 'buzzer') || null;
  let due = booting && Boolean(buzzer);
  let age = Infinity;
  return {
    buzzer,
    tick(dt) { age += dt; },
    // One more, as soon as a signal gets to it; not on top of one that is still going.
    call() { if (buzzer && age >= BEEP) due = true; },
    poke(part) {
      if (!due || part !== buzzer || (codes.display && !codes.up())) return;
      due = false;
      age = 0;
    },
    // Each ring there is now: how far it has spread and how strong it still is, both 0 to 1.
    rings() {
      const list = [];
      for (let from = 0; from < BEEP - BEEP_RING + 0.001; from += BEEP_STEP) {
        const at = (age - from) / BEEP_RING;
        if (at >= 0 && at < 1) list.push([at, 1 - at]);
      }
      return list;
    },
  };
}

// ---------- Drawing and pulses ----------

// A trace in pixels, with the cumulative length at each corner for placing pulses.
function toPixels(trace) {
  const points = (trace.path || trace.points).map(([x, y]) => [x * CELL, y * CELL]); // `path`: folded (foldLine)
  const at = [0];
  for (let i = 1; i < points.length; i += 1) {
    at.push(at[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  }
  // Its top-left corner, to tell whether any of it is in view (the window is never
  // offset into the board, so only the near edges matter).
  const minX = Math.min(...points.map((p) => p[0]));
  const minY = Math.min(...points.map((p) => p[1]));
  const halves = trace.pair ? [-1, 1].map((side) => beside(points, (side * PAIR_GAP) / 2)) : null;
  return { ...trace, points, halves, at, length: at[at.length - 1], minX, minY };
}

// A line running `off` px to one side of these points the whole way, for the two halves of a
// pair. At a bend it goes to where the two straight stretches beside it meet.
function beside(points, off) {
  const normals = points.slice(1).map(([x, y], i) => {
    const [dx, dy] = [x - points[i][0], y - points[i][1]];
    const long = Math.hypot(dx, dy) || 1;
    return [-dy / long, dx / long];
  });
  return points.map(([x, y], i) => {
    const before = normals[Math.max(0, i - 1)];
    const after = normals[Math.min(normals.length - 1, i)];
    const k = off / (1 + dot(before, after));
    return [x + (before[0] + after[0]) * k, y + (before[1] + after[1]) * k];
  });
}

// Where a pulse is `distance` px along a trace, and the direction it runs in there.
function pointAt(trace, distance) {
  const d = Math.max(0, Math.min(trace.length, distance));
  let i = 1;
  while (i < trace.at.length - 1 && trace.at[i] < d) i += 1;
  const [x0, y0] = trace.points[i - 1];
  const [x1, y1] = trace.points[i];
  const span = trace.at[i] - trace.at[i - 1] || 1;
  const t = (d - trace.at[i - 1]) / span;
  return [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, (x1 - x0) / span, (y1 - y0) / span];
}

// ---------- Current in solid copper ----------

// Power on a copper area (makeArea in circuit-layout.js) fills it from edge to edge, as
// current does in a wide piece of copper, instead of running as dots down a lane of its own
// (owner request, December 24, 2026). It comes up out of the packed vias (or in at a part's
// pad), spreads over the full width, and draws together again where it leaves. Only the
// picture changes: it is the same pulse, starting and landing when it always did
// (makeAmbient), so everything after it keeps its timing.
// On its way in, current comes in waves (FLOW_WAVE), as each chip pulls it in bursts. Past
// a coil it has been smoothed, so there the copper keeps a steady glow, fainter where the
// vias have taken some of the current down, and only swells a little as each pulse comes by
// (FLOW_SWELL; owner request, December 24, 2026: true to how these supplies work).
const FLOW_STEP = 2; // px between the points the copper is worked out at
const FLOW_BAND = 3; // px of the way covered by each band drawn
// `front`: px over which the front of it brightens; `tail`: px it takes to fade out behind
// that; `strength`: at its brightest, for the most a chip could draw (LOAD).
const FLOW_WAVE = Object.freeze({ front: 18, tail: 100, strength: 0.9 });
const FLOW_SWELL = Object.freeze({ front: 50, tail: 130, strength: 0.28 });
const FLOW_STEADY = [0.22, 0.1]; // the steady glow, before the vias and at the far end of them
const FLOW_EDGE = 3; // cells off the way through over which it fades out
const FLOW_SHADES = 6; // strengths that fade is drawn in

// How current crosses this area along this line of it. Every point of the copper is so far
// from where the current comes in and so far from where it goes out: the first says when it
// gets there, both together how far out of the way that point is (a dead end stays dark).
// Returns { reach, bands, steady }: how far a pulse goes, in px, to cross all of it; for
// each FLOW_BAND px of that, for each shade, the boxes to fill ([x, y, w, h] in px); and
// whether the current has been through a coil by now (all but the supply has). `area`,
// `trace` and `parts` as planBoard gives them. Exported for tests; it uses no DOM.
export function currentThrough(area, trace, parts) {
  const step = FLOW_STEP / CELL;
  const corners = area.shapes.flat();
  const [left, top] = [0, 1].map((i) => Math.floor(Math.min(...corners.map((c) => c[i])) / step));
  const [right, bottom] = [0, 1].map((i) => Math.ceil(Math.max(...corners.map((c) => c[i])) / step));
  const [wide, high] = [right - left, bottom - top];
  const centre = (i) => [(left + (i % wide) + 0.5) * step, (top + Math.floor(i / wide) + 0.5) * step];
  // The copper, but for what a part's body covers. (Its shapes are all convex.) The pads
  // standing on it carry the current too, but keep their own colour.
  const [near, far] = [[left, top], [right, bottom]].map((c) => c.map((n) => n * step));
  const bodies = parts.filter((p) => p.kind === 'power' && p.x1 > near[0] - 1 && p.x0 < far[0] + 1 && p.y1 > near[1] - 1 && p.y0 < far[1] + 1);
  const pads = bodies.flatMap(powerPads);
  const under = (part, [x, y]) => (part.type === 'can'
    ? Math.hypot(x - (part.x0 + part.x1) / 2, y - (part.y0 + part.y1) / 2) < (part.x1 - part.x0) / 2
    : x > part.x0 && x < part.x1 && y > part.y0 && y < part.y1);
  const inside = (shape, [x, y]) => {
    const turns = shape.map(([ax, ay], i) => {
      const [bx, by] = shape[(i + 1) % shape.length];
      return (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    });
    return turns.every((turn) => turn >= 0) || turns.every((turn) => turn <= 0);
  };
  const copper = Array.from({ length: wide * high }, (_, i) => {
    const spot = centre(i);
    return area.shapes.some((shape) => inside(shape, spot)) && !bodies.some((part) => under(part, spot));
  });
  // How far every point is from the nearest of these, through the copper, in cells: swept
  // down and back up over it until nothing gets nearer.
  const distances = (from) => {
    const away = new Float32Array(wide * high).fill(Infinity);
    for (const [x, y] of from) away[(Math.floor(y / step) - top) * wide + Math.floor(x / step) - left] = 0;
    const beside = [[-1, 0, 1], [0, -1, 1], [-1, -1, Math.SQRT2], [1, -1, Math.SQRT2]];
    for (let moved = true; moved;) {
      moved = false;
      for (const way of [1, -1]) {
        for (let n = 0; n < away.length; n += 1) {
          const i = way > 0 ? n : away.length - 1 - n;
          if (!copper[i]) continue;
          const [x, y] = [i % wide, Math.floor(i / wide)];
          for (const [dx, dy, long] of beside) {
            const [nx, ny] = [x + dx * way, y + dy * way];
            if (nx < 0 || ny < 0 || nx >= wide || ny >= high) continue;
            const d = away[ny * wide + nx] + long * step;
            if (d < away[i] - 1e-4) {
              away[i] = d;
              moved = true;
            }
          }
        }
      }
    }
    return away;
  };
  // An end with a part on it is that part's pad; one without goes to the power plane, by
  // all of the packed vias at once.
  const { points } = trace;
  const plane = [...area.vias, points[points.length - 1]];
  const ends = [[points[0]], trace.end ? [points[points.length - 1]] : plane];
  const [from, to] = (trace.supply ? ends.reverse() : ends).map(distances);
  const total = from.map((d, i) => d + to[i]);
  const at = ([x, y]) => (Math.floor(y / step) - top) * wide + Math.floor(x / step) - left;
  const longest = Math.max(...ends.flat().map((end) => total[at(end)]).filter(Number.isFinite));
  const { length } = toPixels(trace);
  const bands = [];
  let reach = 0;
  for (let i = 0; i < copper.length; i += 1) {
    if (!copper[i] || !Number.isFinite(total[i])) continue;
    const shade = Math.ceil(FLOW_SHADES * Math.min(1, 1 - (total[i] - longest) / FLOW_EDGE));
    if (shade <= 0) continue;
    // Into a part it lands just as the pulse does; down to the plane it runs on past.
    const d = trace.end || trace.supply ? (from[i] / (total[i] || 1)) * length : from[i] * CELL;
    reach = Math.max(reach, d);
    const band = (bands[Math.floor(d / FLOW_BAND)] ||= Array.from({ length: FLOW_SHADES }, () => []));
    const boxes = band[shade - 1];
    const [x, y] = [(left + (i % wide)) * FLOW_STEP, (top + Math.floor(i / wide)) * FLOW_STEP];
    if (pads.some(([px, py, pw, ph]) => x + 1 > px && x + 1 < px + pw && y + 1 > py && y + 1 < py + ph)) continue;
    // Neighbours in a row make one box.
    const last = boxes[boxes.length - 1];
    if (last && last[1] === y && last[0] + last[2] === x) last[2] += FLOW_STEP;
    else boxes.push([x, y, FLOW_STEP, FLOW_STEP]);
  }
  return { reach, bands: Array.from(bands, (band) => band || []), steady: !trace.supply };
}

// The current moving through one area, its front `d` px along, as bright as the `load` it
// serves (LOAD). (`paths`: its bands, ready to fill.)
const moveOf = ({ steady }) => (steady ? FLOW_SWELL : FLOW_WAVE);
function drawCurrent(ctx, current, d, color, load) {
  const { front, tail, strength } = moveOf(current);
  const whole = ctx.globalAlpha;
  ctx.fillStyle = `rgb(${color})`;
  current.paths.forEach((band, k) => {
    const behind = d - (k + 0.5) * FLOW_BAND;
    if (behind <= 0 || behind >= front + tail) return;
    const level = load * strength * (behind < front ? behind / front : (1 - (behind - front) / tail) ** 1.6);
    band.forEach((path, shade) => {
      if (!path) return;
      ctx.globalAlpha = whole * level * ((shade + 1) / FLOW_SHADES);
      ctx.fill(path);
    });
  });
  ctx.globalAlpha = whole;
}

// The steady glow on an area past a coil, as a fill for its shapes: even as far as the pad
// the last stretch starts from, then fainter toward the end. null for the others.
function steadyGlow(b, { lines, shapes }) {
  const last = lines.find((line) => !line.supply && !line.end);
  if (!last) return null;
  const [from, to] = [last.points[0], last.points[last.points.length - 1]];
  const way = [Math.sign(to[0] - from[0]), Math.sign(to[1] - from[1])];
  const long = Math.max(...shapes.flat().map((corner) => dot(add(corner, scale(from, -1)), way)));
  const end = add(from, scale(way, long));
  const glow = b.createLinearGradient(...scale(from, CELL), ...scale(end, CELL));
  FLOW_STEADY.forEach((level, i) => glow.addColorStop(i, `rgba(${INK.gold}, ${level})`));
  return glow;
}

// The pads along one side of a chip or a port, from the body's edge out to the pin point,
// where the trace starts. A pair's pin is two thin ones, a line on each, and between two
// pairs stands the ground pin that keeps them apart: a short pad with no trace, drawn only.
function drawPads(b, part, { out, pins }) {
  const pad = ([px, py], aside, wide, long, back) => {
    const [cx, cy] = [px * CELL - out[0] * CELL * back + (out[0] ? 0 : aside), py * CELL - out[1] * CELL * back + (out[0] ? aside : 0)];
    const [pw, ph] = out[0] ? [long, wide] : [wide, long];
    b.fillRect(cx - pw / 2, cy - ph / 2, pw, ph);
  };
  const along = out[0] ? 1 : 0;
  const paired = pins.filter((pin) => isPaired(part, pin)).sort((p, q) => p[along] - q[along]);
  for (const pin of pins) if (!paired.includes(pin)) pad(pin, 0, 4, CELL, 0.5);
  paired.forEach((pin, i) => {
    for (const side of [-1, 1]) pad(pin, (side * PAIR_GAP) / 2, 2.2, CELL, 0.5);
    if (i && pin[along] - paired[i - 1][along] === 2) pad(pin, -CELL, 2.4, CELL * 0.56, 0.72);
  });
}
const isPaired = (part, [x, y]) => Boolean(part.pairs) && part.pairs.some((pin) => pin[0] === x && pin[1] === y);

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
  const { out } = part.sides[0];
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
  drawPads(b, part, part.sides[0]);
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
    // DisplayPort's are slim too, and one corner of its shell is cut off.
    const slim = part.type !== 'usb';
    for (const a of [wide * 0.28, wide * 0.72]) b.strokeRect(...box(a - (slim ? 3 : 7), 9, slim ? 6 : 14, slim ? 12 : 9));
    if (part.type === 'dp') {
      const [[ax, ay], [bx, by], [cx, cy], [dx, dy], [ex, ey]] = [[8, deep - 5], [8, deep - 13], [wide - 8, deep - 13], [wide - 8, deep - 9], [wide - 13, deep - 5]].map(([a, d]) => box(a, d, 0, 0));
      b.beginPath();
      b.moveTo(ax, ay);
      for (const [px, py] of [[bx, by], [cx, cy], [dx, dy], [ex, ey]]) b.lineTo(px, py);
      b.closePath();
      b.stroke();
    } else if (slim) b.strokeRect(...box(8, deep - 9, wide - 16, 4));
    else b.strokeRect(...box(6, deep - 11, wide - 12, 5));
  }
  b.fillStyle = `rgba(${INK.path}, 1)`;
  // The name, between the springs or contacts. HDMI's is as long as its shell is deep, so on
  // the left edge it sits further out.
  const middle = part.type === 'lan' ? deep * 0.3 + 7 : part.type === 'usb' ? deep * 0.46 + 7 : out[1] ? 31 : 23;
  const [lx, ly, lw, lh] = box(0, middle, wide, 0);
  b.fillText(part.label, lx + lw / 2, ly + lh / 2);
}

// Draws as if the part lay flat with its pins below it and its first corner top left,
// whichever way it really faces: `draw` gets its length along its pins and its depth, px.
function facing(b, part, draw) {
  const [dx, dy] = part.sides[0].out;
  const [x0, y0, x1, y1] = [part.x0, part.y0, part.x1, part.y1].map((v) => v * CELL);
  const [long, deep] = dx ? [y1 - y0, x1 - x0] : [x1 - x0, y1 - y0];
  b.save();
  b.translate((x0 + x1) / 2, (y0 + y1) / 2);
  b.rotate(Math.atan2(dy, dx) - Math.PI / 2);
  // A slot's notch is always toward its left.
  if (part.notch) {
    const [nx, ny] = [part.notch[0] * CELL - (x0 + x1) / 2, part.notch[1] * CELL - (y0 + y1) / 2];
    if (dot([nx, ny], [dy, -dx]) > 0) b.scale(-1, 1);
  }
  b.translate(-long / 2, -deep / 2);
  draw(long, deep);
  b.restore();
}

// The gold contacts of a card that goes in a slot (cardEdge in circuit-layout.js), side by
// side along the board's edge: bare board between them, a notch right through it that only
// fits a slot the right way round, and the board cut back past either end. The lines start
// from the contacts' own ends, so there are no pads.
function drawContacts(b, part) {
  facing(b, part, (long, deep) => {
    b.fillStyle = `rgba(${INK.gold}, 0.62)`;
    const last = long - 7.5;
    for (let x = 7.5; x <= last; x += 5) {
      if (Math.abs(x - part.key) < 7) continue;
      // The one before the last is short: it touches last, once the card is all the way in.
      const top = x === last - 5 ? 12 : 3;
      b.fillRect(x - 1.5, top, 3, deep + CELL - top);
    }
    b.strokeStyle = `rgba(${INK.path}, 0.8)`;
    b.lineWidth = 1.2;
    b.beginPath();
    b.moveTo(part.key - 3.5, 0);
    b.lineTo(part.key - 3.5, deep + 4);
    b.arc(part.key, deep + 4, 3.5, Math.PI, 0, true);
    b.lineTo(part.key + 3.5, 0);
    for (const [x, way] of [[0, -1], [long, 1]]) {
      b.moveTo(x - way * 2, 0);
      b.lineTo(x, 3);
      b.lineTo(x, deep + 4);
      b.lineTo(x + way * 12, deep + 4);
      b.lineTo(x + way * 12, 0);
    }
    b.stroke();
  });
}

// An audio jack from above (audioCorner in circuit-layout.js): a plastic box with the round
// collar a plug goes in by at the board's edge, the hole on through it dashed, as it is out of
// sight, and the two springs that touch the plug, left and right.
function drawJack(b, part) {
  b.fillStyle = `rgba(${INK.path}, 0.75)`;
  drawPads(b, part, part.sides[0]);
  facing(b, part, (long, deep) => {
    const [middle, collar] = [long / 2, 13];
    b.lineWidth = 1.2;
    b.strokeStyle = `rgba(${INK.path}, 0.8)`;
    b.fillStyle = `rgba(${INK.pour}, 1)`;
    b.fillRect(middle - 16, 0, 32, collar);
    b.strokeRect(middle - 16, 0, 32, collar);
    b.fillStyle = `rgba(${INK.board}, 1)`;
    b.fillRect(0, collar, long, deep - collar);
    b.strokeRect(0, collar, long, deep - collar);
    b.strokeStyle = `rgba(${INK.path}, 0.45)`;
    b.setLineDash([3, 3]);
    b.beginPath();
    for (const x of [middle - 9, middle + 9]) {
      b.moveTo(x, 0);
      b.lineTo(x, deep - 21);
    }
    b.stroke();
    b.setLineDash([]);
    b.fillStyle = `rgba(${INK.gold}, 0.6)`;
    for (const x of [middle - 20, middle + 20]) b.fillRect(x - 1.5, collar + 6, 3, deep - collar - 14);
  });
  b.fillStyle = `rgba(${INK.path}, 1)`;
  const [dx, dy] = part.sides[0].out;
  b.fillText(part.label, ((part.x0 + part.x1) / 2) * CELL + dx * 18, ((part.y0 + part.y1) / 2) * CELL + dy * 18);
}

// A relay's screw terminals from above (relayBank in circuit-layout.js): one block with a hole
// for each wire at the board's edge, and over each the screw that clamps it, none of them
// turned quite the same way.
const POLES = ['NC', 'COM', 'NO'];
function drawTerminal(b, part) {
  const [{ out: [dx, dy], pins }] = part.sides;
  b.fillStyle = `rgba(${INK.path}, 0.75)`;
  for (const [x, y] of pins) b.fillRect(x * CELL - (dx ? 5 : 7), y * CELL - (dx ? 7 : 5), dx ? 10 : 14, dx ? 14 : 10);
  facing(b, part, (long, deep) => {
    const pole = 30; // px from one to the next (RELAY.contacts)
    b.lineWidth = 1.2;
    b.strokeStyle = `rgba(${INK.path}, 0.8)`;
    b.fillStyle = `rgba(${INK.board}, 1)`;
    b.fillRect(-5, 0, long + 10, deep);
    b.strokeRect(-5, 0, long + 10, deep);
    for (let k = 0; k < 3; k += 1) {
      const x = long / 2 + (k - 1) * pole;
      if (k) {
        b.beginPath();
        b.moveTo(x - pole / 2, 0);
        b.lineTo(x - pole / 2, deep);
        b.stroke();
      }
      b.fillStyle = `rgba(${INK.pour}, 1)`;
      b.fillRect(x - 8, 0, 16, 5);
      b.beginPath();
      b.arc(x, 19, 9, 0, Math.PI * 2);
      b.fill();
      b.stroke();
      const turn = part.x0 * 0.7 + part.y0 * 1.3 + k * 2.1;
      b.lineWidth = 2.4;
      b.beginPath();
      b.moveTo(x - Math.cos(turn) * 6.5, 19 - Math.sin(turn) * 6.5);
      b.lineTo(x + Math.cos(turn) * 6.5, 19 + Math.sin(turn) * 6.5);
      b.stroke();
      b.lineWidth = 1.2;
    }
  });
  b.fillStyle = `rgba(${INK.path}, 1)`;
  b.save();
  b.font = '7px ui-monospace, Consolas, monospace';
  pins.forEach(([x, y], k) => b.fillText(POLES[k], x * CELL - dx * 21, y * CELL - dy * 20));
  b.restore();
}

// The slots cards plug into and the disks' sockets (expansion and sataPorts in
// circuit-layout.js), from above.
function drawSlot(b, part) {
  const own = { edge: drawContacts, jack: drawJack, terminal: drawTerminal }[part.type];
  if (own) {
    own(b, part);
    return;
  }
  b.fillStyle = `rgba(${INK.path}, 0.75)`;
  drawPads(b, part, part.sides[0]);
  // The contacts of the drive in it that carry data, on to where its lines begin.
  b.fillStyle = `rgba(${INK.gold}, 0.6)`;
  if (part.sides[1]) drawPads(b, part, part.sides[1]);
  facing(b, part, (long, deep) => {
    b.lineWidth = 1.2;
    b.strokeStyle = `rgba(${INK.path}, 0.8)`;
    if (part.type === 'sata') {
      // A shroud open toward the edge, with the L-shaped tongue its plug fits over.
      b.fillStyle = `rgba(${INK.board}, 0.95)`;
      b.fillRect(4, 0, long - 8, deep);
      b.strokeRect(4, 0, long - 8, deep);
      b.fillStyle = `rgba(${INK.pour}, 1)`;
      b.fillRect(9, 9, long - 18, deep - 18);
      b.fillStyle = `rgba(${INK.path}, 0.85)`;
      b.fillRect(14, deep / 2 - 2, long - 28, 4);
      b.fillRect(14, deep / 2 - 2, 4, 9);
      return;
    }
    if (part.type === 'm2') {
      // A low bar over the end of the drive (drawDrive), its spring contacts showing in a
      // row on top of it but for the gap at its key.
      b.fillStyle = `rgba(${INK.board}, 1)`;
      b.fillRect(0, 0, long, deep);
      b.strokeRect(0, 0, long, deep);
      b.fillStyle = `rgba(${INK.path}, 0.55)`;
      for (let x = 6; x < long - 6; x += 4) if (Math.abs(x - part.key) > 5) b.fillRect(x, 4, 1.6, deep - 12);
      return;
    }
    // PCIe: a long bar with the slit for the card's edge down the middle, contacts both sides
    // of it, the bridge its notch goes over, and the latch at the far end.
    b.fillStyle = `rgba(${INK.board}, 1)`;
    b.fillRect(0, 0, long, deep);
    b.strokeRect(0, 0, long, deep);
    b.fillStyle = `rgba(${INK.pour}, 1)`;
    b.fillRect(6, deep / 2 - 4, long - 12, 8);
    b.fillStyle = `rgba(${INK.gold}, 0.45)`;
    for (let x = 10; x < long - 9; x += 5) if (Math.abs(x + 1 - part.key) > 7) for (const y of [deep / 2 - 9, deep / 2 + 5]) b.fillRect(x, y, 2, 4);
    b.fillStyle = `rgba(${INK.board}, 1)`;
    b.fillRect(part.key - 4, deep / 2 - 5, 8, 10);
    if (long <= 120) return; // the shortest has no latch
    b.fillStyle = `rgba(${INK.path}, 0.6)`;
    b.fillRect(long - 5, 5, 9, deep - 10);
    b.fillRect(long + 1, deep / 2 - 5, 7, 10);
  });
}

// The drive in an M.2 socket (plugIn in circuit-layout.js), all but its chips and lines, which
// are drawn with the rest: a small board lying over this one, with gold contacts along the
// end in the socket and a half-round notch at the other, held down by a screw. `backdrop`:
// the page's colour, as the card hides what is under it.
function drawDrive(b, { drive, out, notch, key }, backdrop) {
  facing(b, { ...drive, notch, key, sides: [{ out }] }, (long, deep) => {
    b.beginPath();
    b.moveTo(2, -CELL);
    b.lineTo(2, deep);
    b.lineTo(long / 2 - 9, deep);
    b.arc(long / 2, deep, 9, Math.PI, 0);
    b.lineTo(long - 2, deep);
    b.lineTo(long - 2, -CELL);
    b.closePath();
    b.fillStyle = backdrop;
    b.fill();
    b.fillStyle = `rgba(${INK.pour}, 0.55)`;
    b.fill();
    b.lineWidth = 1.2;
    b.strokeStyle = `rgba(${INK.path}, 0.8)`;
    b.stroke();
    b.fillStyle = `rgba(${INK.gold}, 0.6)`;
    for (let x = 6; x < long - 6; x += 4) if (Math.abs(x - key) > 5) b.fillRect(x, -CELL, 2, CELL - 4);
    // Its screw: a flat head with a cross cut in it.
    b.beginPath();
    b.arc(long / 2, deep, 7, 0, Math.PI * 2);
    b.fillStyle = `rgba(${INK.pour}, 1)`;
    b.fill();
    b.stroke();
    b.beginPath();
    for (const [x, y] of [[3, 0], [0, 3]]) {
      b.moveTo(long / 2 - x, deep - y);
      b.lineTo(long / 2 + x, deep + y);
    }
    b.stroke();
  });
}

// A ribbon cable's socket: fine pins, a low bar, the latch that flips down over the cable
// and the big pad at each end that holds it to the board.
function drawRibbon(b, part) {
  b.fillStyle = `rgba(${INK.path}, 0.75)`;
  drawPads(b, part, part.sides[0]);
  facing(b, part, (long, deep) => {
    b.fillStyle = `rgba(${INK.gold}, 0.5)`;
    for (const x of [-5, long]) b.fillRect(x, deep / 2 - 6, 5, 12);
    b.fillStyle = `rgba(${INK.pour}, 1)`;
    b.fillRect(0, 0, long, deep);
    b.fillStyle = `rgba(${INK.path}, 0.55)`;
    b.fillRect(0, 0, long, 7);
    for (let x = 10; x < long - 4; x += 5) b.fillRect(x, 10, 1.6, deep - 13);
    b.strokeStyle = `rgba(${INK.path}, 0.85)`;
    b.lineWidth = 1.2;
    b.strokeRect(0, 0, long, deep);
  });
}

// A fan's plug: four pins against the tab that keeps its cable the right way round.
function drawFan(b, part) {
  facing(b, part, (long, deep) => {
    b.fillStyle = `rgba(${INK.board}, 0.7)`;
    b.fillRect(-8, -9, long + 16, deep + 16);
    b.strokeStyle = `rgba(${INK.path}, 0.7)`;
    b.lineWidth = 1.2;
    b.strokeRect(-8, -9, long + 16, deep + 16);
    b.fillStyle = `rgba(${INK.path}, 0.55)`;
    b.fillRect(long / 2 - 22, -9, 44, 4);
  });
  b.lineWidth = 1.4;
  b.strokeStyle = `rgba(${INK.path}, 0.9)`;
  for (const [x, y] of allPins(part)) {
    if (x === part.first[0] && y === part.first[1]) b.strokeRect(x * CELL - 3.2, y * CELL - 3.2, 6.4, 6.4);
    else {
      b.beginPath();
      b.arc(x * CELL, y * CELL, 3.2, 0, Math.PI * 2);
      b.stroke();
    }
  }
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

// The reset and power buttons: a metal frame on its legs, with the round plunger in the middle.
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

// A clock's crystal (makeTube): a bright metal tube lying flat, held by its two thin legs.
function drawTube(b, part, [x, y, w, h]) {
  const [{ out: [dx, dy], pins }] = part.sides;
  const [cx, cy] = [x + w / 2, y + h / 2];
  b.strokeStyle = `rgba(${INK.path}, 0.75)`;
  b.lineWidth = 1.6;
  b.beginPath();
  for (const [px, py] of pins) {
    // From its pad to the near end of the tube, the two a little closer together there.
    b.moveTo(px * CELL, py * CELL);
    b.lineTo(dx ? cx + dx * (w / 2) : cx + (px * CELL - cx) * 0.6, dx ? cy + (py * CELL - cy) * 0.6 : cy + dy * (h / 2));
  }
  b.stroke();
  const [bx, by, bw, bh] = dx ? [x, y - 1, w, h + 2] : [x - 1, y, w + 2, h];
  b.fillStyle = `rgba(${INK.pour}, 0.95)`;
  b.strokeStyle = `rgba(${INK.path}, 0.85)`;
  b.lineWidth = 1.2;
  roundedBox(b, bx, by, bw, bh, 4);
  b.fill();
  b.stroke();
  // The base its legs come out of.
  b.fillStyle = `rgba(${INK.path}, 0.7)`;
  if (dx) b.fillRect(dx > 0 ? bx + bw - 5 : bx + 2, by + 1, 3, bh - 2);
  else b.fillRect(bx + 1, dy > 0 ? by + bh - 5 : by + 2, bw - 2, 3);
  b.save();
  b.translate(cx - dx * 2, cy - dy * 2);
  if (dy) b.rotate(-Math.PI / 2);
  b.fillStyle = `rgba(${INK.path}, 1)`;
  b.fillText(part.label, 0, 0);
  b.restore();
}

// The buzzer: a round case with the hole its sound comes out of, and a plus by the pin
// it is driven by.
const buzzerRim = (part) => ((part.x1 - part.x0) / 2) * CELL - 2; // px from its middle
function drawBuzzer(b, part, [x, y, w, h]) {
  const rim = buzzerRim(part);
  const [cx, cy] = [x + w / 2, y + h / 2];
  const [ox, oy] = part.sides[0].out;
  b.fillStyle = `rgba(${INK.path}, 0.75)`;
  for (const { out, pins: [[px, py]] } of part.sides) b.fillRect(px * CELL - out[0] * 5 - (out[0] ? 7 : 3), py * CELL - out[1] * 5 - (out[0] ? 3 : 7), out[0] ? 14 : 6, out[0] ? 6 : 14);
  b.strokeStyle = `rgba(${INK.path}, 0.8)`;
  b.lineWidth = 1.4;
  const ring = (radius, fill) => {
    b.beginPath();
    b.arc(cx, cy, radius, 0, Math.PI * 2);
    if (fill) {
      b.fillStyle = fill;
      b.fill();
    }
    b.stroke();
  };
  ring(rim, `rgba(${INK.board}, 1)`);
  b.strokeStyle = `rgba(${INK.path}, 0.35)`;
  b.lineWidth = 1;
  ring(rim * 0.79);
  b.strokeStyle = `rgba(${INK.path}, 0.8)`;
  ring(rim * 0.16, 'rgba(0, 0, 0, 1)');
  b.fillStyle = `rgba(${INK.path}, 1)`;
  b.fillText('+', cx + ox * rim * 0.55, cy + oy * rim * 0.55);
}

// The clear-settings jumper: three pins, and the cap over the two it joins, with the little
// ridge fingers pull it off by.
function drawJumper(b, part, [x, y, w, h]) {
  b.strokeStyle = `rgba(${INK.path}, 0.45)`;
  b.lineWidth = 1;
  b.strokeRect(x - 2, y - 2, w + 4, h + 4);
  const row = [part.sides[1].pins[0], part.sides[0].pins[0], part.sides[1].pins[1]];
  b.strokeStyle = `rgba(${INK.ring}, 0.6)`;
  b.lineWidth = 1.6;
  row.forEach(([px, py], i) => {
    b.beginPath();
    if (i) b.arc(px * CELL, py * CELL, 3.6, 0, Math.PI * 2);
    else b.rect(px * CELL - 3.5, py * CELL - 3.5, 7, 7);
    b.stroke();
  });
  const [[ax, ay], [bx, by]] = row;
  const box = [Math.min(ax, bx) * CELL - 6.5, Math.min(ay, by) * CELL - 6.5, Math.abs(bx - ax) * CELL + 13, Math.abs(by - ay) * CELL + 13];
  b.fillStyle = `rgba(${INK.violet}, 1)`;
  b.strokeStyle = `rgba(${INK.ring}, 0.9)`;
  b.lineWidth = 1.2;
  roundedBox(b, ...box, 2.5);
  b.fill();
  b.stroke();
  b.beginPath();
  const [cx, cy] = [box[0] + box[2] / 2, box[1] + box[3] / 2];
  const [rx, ry] = ay === by ? [8, 0] : [0, 8];
  b.moveTo(cx - rx, cy - ry);
  b.lineTo(cx + rx, cy + ry);
  b.stroke();
}

// The pads a power part's row runs through, wide ones for the current, and a transistor's gate, as
// [x, y, w, h] in px (the connector's are drawn with it).
function powerPads(part) {
  if (part.type === 'plug' || part.type === 'atx') return [];
  return part.sides.flatMap(({ out, pins }, i) => pins.flatMap(([px, py]) => {
    // A regulator's: three pins side by side, all on the same copper.
    if (part.type === 'reg' && i < 2) return [-8, 0, 8].map((k) => [px * CELL - out[0] * 1.5 + out[1] * k - (out[0] ? 5 : 2), py * CELL - out[1] * 1.5 + out[0] * k - (out[0] ? 2 : 5), out[0] ? 10 : 4, out[0] ? 4 : 10]);
    const [along, wide] = i < 2 ? [8, part.type === 'fet' ? 22 : part.type in INPUT_PARTS ? 12 : 14] : [CELL, 4];
    const [pw, ph] = out[0] ? [along, wide] : [wide, along];
    const back = i < 2 ? 0 : CELL * 0.5;
    return [[px * CELL - out[0] * back - pw / 2, py * CELL - out[1] * back - ph / 2, pw, ph]];
  }));
}

// The power corner's parts (makePower), at `box` in pixels.
function drawPower(b, part, [x, y, w, h]) {
  const cx = x + w / 2;
  const cy = y + h / 2;
  b.lineWidth = 1.2;
  if (part.type === 'plug' || part.type === 'atx') {
    // The connector: a keyed housing with a latch, ground pins toward the board's edge
    // and the supply pins, in gold, toward the transistors. The main plug is the same with
    // more of them, two of which only carry signals.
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
    const contacts = part.contacts || [ground, supply].flatMap((side) => side.pins.map((at) => ({ at, hot: side === supply })));
    for (const { at: [px, py], hot } of contacts) {
      b.strokeStyle = hot ? `rgba(${INK.gold}, 0.7)` : `rgba(${INK.path}, 0.85)`;
      b.fillStyle = b.strokeStyle;
      b.strokeRect(px * CELL - 5.5, py * CELL - 5.5, 11, 11);
      b.fillRect(px * CELL - 2, py * CELL - 2, 4, 4);
    }
    return; // (its name is part of the print)
  }
  const channel = { relay: drawRelay, flyback: drawAcross, tell: drawAcross, driver: drawDriver }[part.type];
  if (channel) {
    channel(b, part, [x, y, w, h]);
    return;
  }
  b.fillStyle = `rgba(${INK.path}, 0.8)`;
  for (const pad of powerPads(part)) b.fillRect(...pad);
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
  } else if (part.type === 'reg') {
    // A voltage regulator: the bare pad under it, which carries its heat away into the
    // board, shows as a faint square, and a dot marks its first pin.
    b.fillStyle = `rgba(${INK.pour}, 0.6)`;
    b.fillRect(x + 7, y + 7, w - 14, h - 14);
    b.fillStyle = `rgba(${INK.path}, 0.8)`;
    b.beginPath();
    b.arc(x + 4.5, y + 4.5, 1.3, 0, Math.PI * 2);
    b.fill();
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

// The parts of a control board's relay channels (relayBank in circuit-layout.js).

// Where things are in a relay, px: `into` runs from its contacts to its coil and `over` from its
// NC side to its NO side; `at` turns a distance along each, from its shared contact's pin, into
// a point. A clear lid, so what is in it shows: the arm on the shared contact stands between
// two fixed ones, and the coil past the end of it pulls it across.
const ARM = Object.freeze({ from: 16, to: 47, off: 5.5, contact: 11 });
function insideRelay(part) {
  const [{ pins: [nc, com, no] }, { out: into }] = part.sides;
  const over = [Math.sign(no[0] - nc[0]), Math.sign(no[1] - nc[1])];
  const at = (u, v) => [com[0] * CELL + into[0] * u + over[0] * v, com[1] * CELL + into[1] * u + over[1] * v];
  // A box from one point to another, whichever way it all faces.
  const box = (u0, v0, u1, v1) => {
    const [[ax, ay], [bx, by]] = [at(u0, v0), at(u1, v1)];
    return [Math.min(ax, bx), Math.min(ay, by), Math.abs(ax - bx), Math.abs(ay - by)];
  };
  return { at, box };
}

// The relay, all but its arm, which moves (drawArm).
function drawRelay(b, part, [x, y, w, h]) {
  const { at, box } = insideRelay(part);
  const line = (points) => {
    b.beginPath();
    points.forEach(([u, v], i) => (i ? b.lineTo(...at(u, v)) : b.moveTo(...at(u, v))));
    b.stroke();
  };
  b.fillStyle = `rgba(${INK.path}, 0.8)`;
  for (const v of [-30, 0, 30]) b.fillRect(...box(-5, v - 7, 5, v + 7));
  const [far] = [part.sides[1].pins.map(([px, py]) => [px * CELL, py * CELL])];
  for (const [px, py] of far) b.fillRect(px - 5, py - 5, 10, 10);
  roundedBox(b, x, y, w, h, 5);
  b.fillStyle = `rgba(${INK.board}, 1)`;
  b.fill();
  b.strokeStyle = `rgba(${INK.path}, 0.85)`;
  b.stroke();
  b.strokeStyle = `rgba(${INK.path}, 0.35)`;
  b.lineWidth = 1;
  roundedBox(b, x + 3, y + 3, w - 6, h - 6, 3);
  b.stroke();
  // The two fixed contacts, on blades from their own pins.
  b.strokeStyle = `rgba(${INK.gold}, 0.6)`;
  b.fillStyle = `rgba(${INK.gold}, 0.8)`;
  b.lineWidth = 3;
  for (const side of [-1, 1]) {
    line([[13, side * 30], [ARM.to, side * 30], [ARM.to, side * ARM.contact]]);
    b.beginPath();
    b.arc(...at(ARM.to, side * ARM.contact), 3, 0, Math.PI * 2);
    b.fill();
  }
  // The coil: wire wound on a bobbin, its core sticking out toward the arm.
  b.lineWidth = 1.2;
  b.strokeStyle = `rgba(${INK.path}, 0.75)`;
  for (const v of [-20, 20]) line([[110, v], [98, v]]);
  b.fillStyle = `rgba(${INK.pour}, 1)`;
  b.fillRect(...box(56, 2, 64, 14));
  b.strokeRect(...box(56, 2, 64, 14));
  b.fillRect(...box(64, -28, 98, 28));
  b.strokeRect(...box(64, -28, 98, 28));
  b.strokeStyle = `rgba(${INK.path}, 0.4)`;
  b.lineWidth = 1;
  for (let v = -24; v <= 24; v += 4) line([[66, v], [96, v]]);
  const [cx, cy] = at(81, 0);
  b.fillStyle = `rgba(${INK.board}, 1)`;
  b.fillRect(cx - 15, cy - 6, 30, 12);
  b.fillStyle = `rgba(${INK.path}, 1)`;
  b.fillText('24VDC', cx, cy + 0.5);
}

// Its arm: `swing` is how far over it is, 0 at rest on NC and 1 pulled across to NO. Drawn
// every frame, with the glow of its coil while that holds it there.
function drawArm(ctx, part, swing) {
  const { at, box } = insideRelay(part);
  const [from, to] = [at(ARM.from, 0), at(ARM.to, (swing * 2 - 1) * ARM.off)];
  if (swing > 0) {
    ctx.fillStyle = `rgba(${INK.gold}, ${(swing * 0.24).toFixed(3)})`;
    ctx.fillRect(...box(64, -28, 98, 28));
  }
  ctx.lineCap = 'round';
  ctx.strokeStyle = `rgba(${INK.gold}, 0.9)`;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(...from);
  ctx.lineTo(...to);
  ctx.stroke();
  ctx.lineCap = 'butt';
  ctx.fillStyle = `rgba(${INK.gold}, 0.95)`;
  for (const [point, r] of [[from, 3.4], [to, 3]]) {
    ctx.beginPath();
    ctx.arc(...point, r, 0, Math.PI * 2);
    ctx.fill();
  }
}

// What lies across a relay's two coil lines: the diode, its band toward the supply, or the light
// and its resistor end to end. Each line runs on under the pad at that end, and that stretch is
// drawn with the lines, so that it joins them without a seam.
function drawAcross(b, part) {
  const [{ pins: near }, { out: [dx], pins: far }] = part.sides;
  const ends = near.map(([px, py], i) => [((px + far[i][0]) / 2) * CELL, ((py + far[i][1]) / 2) * CELL]);
  // k: how far along the part, 0 at its supply end and 1 at the other.
  const between = (k) => [ends[0][0] + (ends[1][0] - ends[0][0]) * k, ends[0][1] + (ends[1][1] - ends[0][1]) * k];
  const box = ([cx, cy], along, across) => (dx ? [cx - across / 2, cy - along / 2, across, along] : [cx - along / 2, cy - across / 2, along, across]);
  b.fillStyle = `rgba(${INK.path}, 0.75)`;
  const diode = part.type === 'flyback';
  for (const k of diode ? [0, 1] : [0, 0.5, 1]) b.fillRect(...box(between(k), diode ? 10 : 7, diode ? 12 : 8));
  b.lineWidth = 1;
  b.strokeStyle = `rgba(${INK.path}, 0.75)`;
  if (diode) {
    b.fillStyle = `rgba(${INK.board}, 1)`;
    b.fillRect(...box(between(0.5), 30, 16));
    b.strokeRect(...box(between(0.5), 30, 16));
    b.fillStyle = `rgba(${INK.path}, 0.9)`;
    b.fillRect(...box(between(0.26), 4, 16));
    return;
  }
  for (const k of [0.25, 0.75]) b.strokeRect(...box(between(k), 11, 8));
  b.fillStyle = `rgba(${COLORS[2]}, 0.3)`;
  b.fillRect(...box(between(0.75), 6, 5));
}

// The small transistor that switches a relay: three legs, one on the coil's side.
function drawDriver(b, part, [x, y, w, h]) {
  b.fillStyle = `rgba(${INK.path}, 0.75)`;
  for (const { out, pins } of part.sides) for (const [px, py] of pins) b.fillRect(px * CELL - out[0] * 5 - (out[0] ? 5 : 3), py * CELL - out[1] * 5 - (out[0] ? 3 : 5), out[0] ? 10 : 6, out[0] ? 6 : 10);
  const [ox, oy] = part.sides[1].out;
  const [bx, by, bw, bh] = [x + (ox ? 2 : -3), y + (oy ? 2 : -3), w + (ox ? -4 : 6), h + (oy ? -4 : 6)];
  b.fillStyle = `rgba(${INK.board}, 1)`;
  b.strokeStyle = `rgba(${INK.path}, 0.8)`;
  b.fillRect(bx, by, bw, bh);
  b.strokeRect(bx, by, bw, bh);
}

// A row of tiny switches that sets the board's address (relayBank): white sliders, each up for
// a 1 (`set`). Read from the left (or the top) they say 101010, which is 42.
function drawDip(b, part, [x, y, w, h]) {
  const [{ out: [ox] }] = part.sides;
  b.fillStyle = `rgba(${INK.path}, 0.75)`;
  for (const { out, pins } of part.sides) for (const [px, py] of pins) b.fillRect(px * CELL - out[0] * 5 - (ox ? 5 : 2), py * CELL - out[1] * 5 - (ox ? 2 : 5), ox ? 10 : 4, ox ? 4 : 10);
  b.fillStyle = `rgba(${INK.board}, 1)`;
  b.strokeStyle = `rgba(${INK.path}, 0.85)`;
  b.lineWidth = 1.2;
  b.fillRect(x, y, w, h);
  b.strokeRect(x, y, w, h);
  part.sides[0].pins.forEach(([px, py], k) => {
    const on = part.set[k] === '1';
    const [cx, cy] = ox ? [x + w / 2, py * CELL] : [px * CELL, y + h / 2];
    b.fillStyle = `rgba(${INK.pour}, 0.9)`;
    b.fillRect(cx - (ox ? 9 : 5), cy - (ox ? 5 : 9), ox ? 18 : 10, ox ? 10 : 18);
    // (Up, or to the right where the row stands on end.)
    const off = (on ? 1 : -1) * (ox ? 4 : -4);
    b.fillStyle = `rgba(${INK.print}, 0.8)`;
    b.fillRect(cx - 4 + (ox ? off : 0), cy - 4 + (ox ? 0 : off), 8, 8);
  });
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

// The big round capacitors behind an audio jack, one on each line (audioCorner): cans like the
// power corner's (drawPower) but slimmer, the stripe on the side toward the jack. `rounds`:
// the middle of each, px.
const ROUND = 13; // px, its radius
const rounds = ({ sides: [{ pins }, { pins: far }] }) => pins.map(([x, y], i) => [((x + far[i][0]) / 2) * CELL, ((y + far[i][1]) / 2) * CELL]);
function drawRounds(b, part) {
  const [{ out: [ox, oy] }] = part.sides;
  b.fillStyle = `rgba(${INK.path}, 0.75)`;
  for (const side of part.sides) for (const [x, y] of side.pins) b.fillRect(x * CELL - 4, y * CELL - 4, 8, 8);
  b.lineWidth = 1.2;
  b.strokeStyle = `rgba(${INK.path}, 0.75)`;
  const way = Math.atan2(oy, ox);
  for (const [x, y] of rounds(part)) {
    b.fillStyle = `rgba(${INK.pour}, 1)`;
    b.beginPath();
    b.arc(x, y, ROUND, 0, Math.PI * 2);
    b.fill();
    b.stroke();
    b.fillStyle = `rgba(${INK.path}, 0.6)`;
    b.beginPath();
    b.arc(x, y, ROUND - 2, way - 0.75, way + 0.75);
    b.closePath();
    b.fill();
    b.fillStyle = `rgba(${INK.path}, 0.95)`;
    b.save();
    b.font = '7px ui-monospace, Consolas, monospace';
    b.fillText(part.value, x - ox * 2.5, y - oy * 3);
    b.restore();
  }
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

// An antenna in the board's own copper (makeAntenna in circuit-parts.js). `ink` gives the
// colour for a point this share of the way along the ribbon, 0 at the feed.
function strokeAntenna(b, { ribbon: [folds, feed] }, ink, wide) {
  const long = folds.slice(1).reduce((n, [x, y], i) => n + Math.abs(x - folds[i][0]) + Math.abs(y - folds[i][1]), 0);
  b.save();
  b.lineCap = 'square';
  b.lineWidth = wide;
  let along = 0;
  for (const line of [feed, folds]) {
    for (let i = 1; i < line.length; i += 1) {
      const [[ax, ay], [bx, by]] = [line[i - 1], line[i]];
      b.strokeStyle = ink(along / long);
      b.beginPath();
      b.moveTo(ax * CELL, ay * CELL);
      b.lineTo(bx * CELL, by * CELL);
      b.stroke();
      if (line === folds) along += Math.abs(bx - ax) + Math.abs(by - ay);
    }
  }
  b.restore();
}

// The plug for an antenna's cable: a square of plastic, a gold ring to snap onto and a pin.
function drawCoax(b, part) {
  const [x, y, w, h] = outline(part);
  b.fillStyle = `rgba(${INK.board}, 1)`;
  b.fillRect(x, y, w, h);
  b.strokeStyle = `rgba(${INK.path}, 0.7)`;
  b.lineWidth = 1.2;
  b.strokeRect(x, y, w, h);
  drawPads(b, part, part.sides[0]);
  b.strokeStyle = `rgba(${INK.gold}, 0.7)`;
  b.lineWidth = 2;
  b.beginPath();
  b.arc(x + w / 2, y + h / 2, 6.5, 0, Math.PI * 2);
  b.stroke();
  b.fillStyle = `rgba(${INK.gold}, 0.8)`;
  b.beginPath();
  b.arc(x + w / 2, y + h / 2, 1.8, 0, Math.PI * 2);
  b.fill();
}

// The pads a radio's shield is soldered to, and the vias between them (shield in
// circuit-layout.js).
function drawFrame(b, { pads, vias }) {
  b.save();
  b.lineCap = 'butt';
  b.strokeStyle = `rgba(${INK.path}, 0.6)`;
  b.lineWidth = 7;
  b.beginPath();
  for (const [from, to] of pads) {
    b.moveTo(from[0] * CELL, from[1] * CELL);
    b.lineTo(to[0] * CELL, to[1] * CELL);
  }
  b.stroke();
  b.strokeStyle = `rgba(${INK.gold}, 0.5)`;
  b.lineWidth = 1;
  for (const [x, y] of vias) {
    b.beginPath();
    b.arc(x * CELL, y * CELL, 1.7, 0, Math.PI * 2);
    b.stroke();
  }
  b.restore();
}

// Seven-segment digits. Each segment as a line across a digit one wide and two tall, and the
// ones that make up each figure: a at the top, then clockwise, g across the middle.
const SEGMENTS = Object.freeze({ a: [0, 0, 1, 0], b: [1, 0, 1, 1], c: [1, 1, 1, 2], d: [0, 2, 1, 2], e: [0, 1, 0, 2], f: [0, 0, 0, 1], g: [0, 1, 1, 1] });
// Every hex figure, as the boot codes and the temperature after them can be any (b and d in
// lower case, as on real displays, so they do not read as 8 and 0). Exported for tests.
export const FIGURES = Object.freeze({
  0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abcdg', 4: 'fgbc', 5: 'acdfg', 6: 'acdefg', 7: 'abc',
  8: 'abcdefg', 9: 'abcdfg', A: 'abcefg', B: 'cdefg', C: 'adef', D: 'bcdeg', E: 'adefg', F: 'aefg',
});
const DIGIT = 0.22; // of the display's width, each across
function strokeDigits(b, part, code, ink, wide) {
  const [x, y, w, h] = outline(part);
  const size = Math.round(w * DIGIT);
  const gap = Math.round(w * 0.18); // between the two
  b.save();
  b.lineCap = 'butt';
  b.strokeStyle = ink;
  b.lineWidth = wide * (size / 13);
  b.beginPath();
  [...code].forEach((figure, i) => {
    const left = x + w / 2 + (i ? gap / 2 : -gap / 2 - size);
    const top = y + h / 2 - size;
    for (const name of FIGURES[figure] || 'abcdefg') {
      const [ax, ay, bx, by] = SEGMENTS[name].map((v) => v * size);
      // Cut back at both ends, so the segments stand apart as real ones do.
      const [dx, dy] = [Math.sign(bx - ax) * 2, Math.sign(by - ay) * 2];
      b.moveTo(left + ax + dx, top + ay + dy);
      b.lineTo(left + bx - dx, top + by - dy);
    }
  });
  b.stroke();
  b.restore();
}

// The display they are on: a dark block with all its segments out.
function drawDigits(b, part) {
  const [x, y, w, h] = outline(part);
  drawPads(b, part, part.sides[0]);
  b.fillStyle = 'rgba(6, 9, 12, 1)';
  b.fillRect(x, y, w, h);
  b.strokeStyle = `rgba(${INK.path}, 0.75)`;
  b.lineWidth = 1.2;
  b.strokeRect(x, y, w, h);
  strokeDigits(b, part, '??', `rgba(${INK.path}, 0.14)`, 3);
}

// The coupling capacitors on a port's pairs (portRow): one on each half of every pair.
function drawCoupling(b, part) {
  const [{ out: [dx], pins }, { pins: far }] = part.sides;
  const box = (x, y, along, across) => (dx ? [x - along / 2, y - across / 2, along, across] : [x - across / 2, y - along / 2, across, along]);
  pins.forEach(([px, py], i) => {
    for (const aside of [-PAIR_GAP, PAIR_GAP]) {
      const ends = [[px, py], far[i]].map(([x, y]) => [x * CELL + (dx ? 0 : aside), y * CELL + (dx ? aside : 0)]);
      b.fillStyle = `rgba(${INK.pour}, 1)`;
      b.fillRect(...box((ends[0][0] + ends[1][0]) / 2, (ends[0][1] + ends[1][1]) / 2, 18, 6));
      b.fillStyle = `rgba(${INK.path}, 0.75)`;
      for (const [x, y] of ends) b.fillRect(...box(x, y, 5, 6));
    }
  });
}

function drawPart(b, part, backdrop) {
  if (part.kind === 'port') {
    drawPort(b, part);
    return;
  }
  if (part.kind === 'slot' || part.kind === 'ribbon' || part.type === 'fan') {
    (part.kind === 'slot' ? drawSlot : part.kind === 'ribbon' ? drawRibbon : drawFan)(b, part);
    return;
  }
  if (part.kind === 'antenna') {
    strokeAntenna(b, part, () => `rgba(${INK.path}, 0.8)`, 5);
    return;
  }
  if (part.kind === 'coax' || part.type === 'digits') {
    (part.kind === 'coax' ? drawCoax : drawDigits)(b, part);
    return;
  }
  const own = part.tube ? drawTube : { cell: drawCell, button: drawButton, dip: drawDip, buzzer: drawBuzzer, jumper: drawJumper }[part.type];
  if (own) {
    own(b, part, outline(part));
    return;
  }
  if (part.kind === 'header') {
    const [x, y, w, h] = outline(part);
    b.strokeStyle = `rgba(${INK.path}, 0.45)`;
    b.lineWidth = 1;
    b.strokeRect(x - 2, y - 2, w + 4, h + 4);
    b.lineWidth = 1.6; // (its name is part of the print)
    b.strokeStyle = `rgba(${INK.ring}, 0.6)`;
    allPins(part).forEach(([px, py]) => {
      b.beginPath();
      if (px === part.x0 && py === part.y0) b.rect(px * CELL - 3.5, py * CELL - 3.5, 7, 7);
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
  if (part.kind === 'row') {
    ({ coupling: drawCoupling, round: drawRounds }[part.type] || drawSeries)(b, part);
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
  if (part.type === 'vram') {
    // A graphics card's memory: it has no legs, its contacts are all underneath, so its lines
    // just run in under the edge of it.
    const [bx, by, bw, bh] = outline(part);
    b.fillStyle = backdrop;
    b.fillRect(bx, by, bw, bh);
    b.fillStyle = `rgba(${INK.board}, 0.55)`; // over that, the same as any other chip
    b.fillRect(bx, by, bw, bh);
    b.strokeStyle = `rgba(${INK.path}, 0.7)`;
    b.lineWidth = 1.2;
    b.strokeRect(bx, by, bw, bh);
    b.fillStyle = `rgba(${INK.path}, 0.75)`;
    b.beginPath();
    b.arc(bx + 7, by + 7, 1.8, 0, Math.PI * 2);
    b.fill();
    b.fillStyle = `rgba(${INK.path}, 1)`;
    b.fillText(part.label, bx + bw / 2, by + bh / 2);
    return;
  }
  b.fillStyle = `rgba(${INK.board}, 0.55)`;
  b.fillRect(x, y, w, h);
  b.strokeStyle = `rgba(${INK.path}, 0.7)`;
  b.lineWidth = 1.2;
  b.strokeRect(x, y, w, h);
  b.fillStyle = `rgba(${INK.path}, 0.75)`;
  for (const side of part.sides) {
    drawPads(b, part, side);
    // A medium quad package (8 cells or more a side) is fine-pitch, like a real LQFP
    // (owner request, October 17, 2026: more pins to match its size): a shorter pad
    // between each two neighbouring pins, a no-connect pin with no trace, drawn only.
    if (part.kind === 'qfp' && Math.min(part.x1 - part.x0, part.y1 - part.y0) >= 8) {
      const along = side.out[0] ? 1 : 0;
      const pins = [...side.pins].sort((p, q) => p[along] - q[along]);
      for (let i = 1; i < pins.length; i += 1) {
        if (pins[i][along] - pins[i - 1][along] !== 1 || isPaired(part, pins[i]) || isPaired(part, pins[i - 1])) continue;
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
    const { inset } = thermalPad(part);
    b.fillStyle = `rgba(${INK.board}, 0.8)`;
    b.fillRect(x + inset, y + inset, w - inset * 2, h - inset * 2);
    b.fillStyle = `rgba(${INK.path}, 0.55)`;
    for (const [dx, dy] of chipDots(part)) {
      b.beginPath();
      b.arc(dx, dy, 1.3, 0, Math.PI * 2);
      b.fill();
    }
  }
  b.fillStyle = `rgba(${INK.path}, 0.75)`;
  // A quad package's name sits above its thermal pad, higher on the smallest ones, where
  // it used to run into the pad's dots.
  if (part.onCard) {
    // On a drive's narrow chips: along the memory, and no room for one on the controller.
    if (part.kind === 'qfp') return;
    b.save();
    b.translate(x + w / 2, y + h / 2);
    if (w < 40 && h > w) b.rotate(-Math.PI / 2);
    b.fillText(part.label, 0, 0);
    b.restore();
    return;
  }
  b.fillText(part.label, x + w / 2, part.kind === 'qfp' ? y + Math.min(h * 0.14 + 4, thermalPad(part).inset - 4.5) : y + h / 2);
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
// serial link, or one that runs in pairs, streams a longer run of bits; anything else sends
// one to three. Now and then any of them sends a single beat (a status word, a poll).
function burstFor(link, ack) {
  if (ack || random() < 0.2) return 1;
  const width = link.lines.length;
  if (width >= 6) return 2 + Math.floor(random() * 3);
  if (width <= 2 || link.lines[0].pair) return 2 + Math.floor(random() * 4);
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
//   - carry() puts a visitor's data on a link (makeReactions). It keeps the lane rule like
//     anything else, but nothing above counts it: not the target, the cap, whose turn a bus
//     is, or what is kept from page to page. So the board idles just the same with it.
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
  let guests = 0; // pulses that carry() put there
  const full = () => pulses.length - guests >= maxPulses;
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

  // Where a link goes on to on the other side of a `through` part: the one there on the same
  // lines (a card slot has two, the pairs out and the pairs back).
  const lanesOf = (link) => link.lines.map((trace) => trace.lane);
  const beyond = (part, link) => byPart.get(part).find((o) => o.link !== link && lanesOf(o.link).some((lane) => lanesOf(link).includes(lane)));

  // Starts a chain on this link. What stands behind a port has nothing to say of its own,
  // so there it starts further back, at the port or the chip, and comes through.
  function begin(link, forward) {
    if (!allowed(link, forward)) return false;
    let [first, way] = [link, forward];
    const source = () => (way ? first.a : first.b);
    while (source() && source().through) {
      const before = beyond(source(), first);
      if (!before) return false;
      [first, way] = [before.link, !before.forward];
    }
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
      const on = beyond(part, came);
      return !on || !options.includes(on) || send(on.link, on.forward, hops, color, cause, false, cause && cause.lanes ? cause : null);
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

  // Sends `beats` on a few of this link's lines, or on just these `lanes` of it (straight on
  // through a part); null when it cannot go yet.
  function carry(link, forward, beats, lanes = null) {
    const inward = !forward;
    if (!allowed(link, forward) || link.lines.some((trace) => wires.against(trace, inward))) return null;
    let speed = GUEST_SPEED;
    const lines = link.lines.filter((trace) => {
      const lane = wires.lane(trace, inward);
      if (!lane.ok || (lanes && !lanes.includes(trace.lane))) return false;
      speed = Math.min(speed, lane.speed);
      return true;
    }).slice(0, GUEST_LINES);
    if (!lines.length || guests + lines.length * beats > MAX_GUESTS) return null;
    const color = toneColour(link.lines[0]);
    const transfer = { from: forward ? link.a : link.b, to: forward ? link.b : link.a, link, color, guest: true, left: lines.length * beats, packets: beats, lanes: lines.map((trace) => trace.lane) };
    for (const trace of lines) {
      for (let k = 0; k < beats; k += 1) {
        const pulse = { trace, d: -k * trainSpacing(TAIL), speed, color, inward, transfer };
        pulses.push(pulse);
        wires.add(pulse);
      }
    }
    guests += transfer.left;
    return transfer;
  }

  return {
    pulses,
    log,
    allowed,
    beyond,
    carry,
    // Moves everything on by dt seconds; returns the parts data reached, with its colour
    // (and the transfer, if carry() sent it).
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
        if (transfer.guest) guests -= 1;
        if (transfer.left) continue;
        reached.push({ part: transfer.to, color: transfer.color, guest: transfer.guest ? transfer : null });
        if (transfer.guest || !counts(transfer.link)) continue;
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
        if (!full() && !act(due) && (due.tries || 0) < 8) {
          queue.push({ ...due, at: clock + rand(0.12, 0.3), tries: (due.tries || 0) + 1 });
          active += 1;
        }
      }
      // MKb<3's inputs, on their own clocks (heroFlow), over and above the chains below.
      // A rail that cannot go yet (data still clearing its lane) keeps its turn, so the
      // beat comes a frame late at most instead of skipping.
      if (feeds.length && clock >= feedAt && !full()) {
        const feed = stalest(feeds);
        feedAt = feed && visible(feed) && send(feed, toHero(feed), 0, COLORS[0], null) ? clock + FEED_GAP : clock + 0.05;
      }
      if (rails.length && clock >= railAt && !full()) {
        const rail = rails[railNext % rails.length];
        if (!visible(rail) || send(rail, toHero(rail), 0, COLORS[2], null)) {
          railNext += 1;
          railAt = Math.max(railAt, clock - RAIL_GAP) + RAIL_GAP / rails.length;
        }
      }
      // No wire is left dark for long: a link in view that has carried nothing for
      // NEGLECT seconds starts a chain of its own now, busy board or not (a big board's
      // quietest link could otherwise wait its turn for most of a minute).
      if (links.length && !full()) {
        const idle = stalest(links);
        if (idle && visible(idle) && clock - (lastSent.get(idle) ?? 0) > NEGLECT) {
          if (!begin(idle, true)) begin(idle, false);
        }
      }
      // The heart of the board: a good share of new chains start on MKb<3's own buses,
      // so its wires are the busiest (owner request, October 16, 2026).
      if (active < target && !full() && heartLinks.length && random() < HEART_SHARE) {
        const beat = stalest(heartLinks);
        if (beat && visible(beat)) send(beat, random() < 0.5, 0, toneColour(beat.lines[0]), null);
      }
      if (active < target && !full() && links.length) {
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
      if (active < target && !full()) act({ part, came: null, hops: 0, color: COLORS[0], cause: null });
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
        if (pulse.transfer.guest) continue;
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

// The board notices its visitor (owner request, December 26, 2026: keep the level idle flow
// as it is, and add a level of reaction on top). Each thing they do comes in where it would
// on a real board, and goes on over real nets:
//   key      a key or a click, from the keyboard or mouse: one beat in from the USB port to
//            the chip that runs it.
//   move     the mouse on the move: the same, one beat every MOVE_GAP.
//   scroll   the picture on the screen changes: the graphics chip fetches it from one of its
//            memory chips, each in turn, and sends it out of the HDMI port.
//   command  Enter at a prompt: a word in from the USB port, on from chip to chip the
//            shortest way to MKb<3, which looks something up in its memory. The chip behind
//            the port also has the one that runs the relays switch one. The picture changes
//            too.
//   page     another page came in: the request goes out of the network port, and once it is
//            gone the answer, longer, comes back in and on to MKb<3. The chip behind the port
//            also sends it to the drive, to keep, as a browser does. The picture changes too.
// (Moves, scrolls, and what MKb<3 does about it: owner request the same day, for a bit more of
// it across the board. A command that failed also sounds the buzzer: startCircuit, makeBeeper.)
// They only ever add to what makeTraffic does (carry), at most MAX_GUESTS pulses, and one
// that finds no room or no port in view is let go: a busy visitor never floods the board.
// No more is known here than which of the three it was, never which key.
// Exported for tests; it uses no DOM. tick gets the transfers that tick of makeTraffic
// finished, and returns the ports that sent something, for them to light up, and as { order }
// a chip that has been told to switch a relay. `switchers`: the chips that can.
export function makeReactions(links, traffic, { visible = () => true, switchers = new Set() } = {}) {
  const byPart = new Map();
  for (const link of links) {
    for (const [part, forward] of [[link.a, true], [link.b, false]]) {
      if (!byPart.has(part)) byPart.set(part, []);
      byPart.get(part).push({ link, forward });
    }
  }
  const farEnd = ({ link, forward }) => (forward ? link.b : link.a);
  const portOf = (type) => [...byPart].find(([part, steps]) => part.kind === 'port' && part.type === type && steps.some(({ link }) => visible(link)))?.[0];
  const lengthOf = (link) => link.lines.reduce((sum, trace) => sum + trace.length, 0) / link.lines.length;

  // The shortest way over nets in view from a part to the first one that `there` accepts, as
  // steps ({ link, forward }); null for none. MKb<3's power lines carry no data, and what
  // stands behind a port leads only straight on (`through`). `back`: a way to be taken from
  // its far end, so that is the way its links have to allow. `not`: a link to keep off.
  function route(from, there, { back = false, not = null } = {}) {
    const best = new Map([[from, { cost: 0, step: null, before: null }]]);
    const open = new Set([from]);
    while (open.size) {
      let part = null;
      for (const other of open) if (!part || best.get(other).cost < best.get(part).cost) part = other;
      open.delete(part);
      const here = best.get(part);
      if (part !== from && there(part)) {
        const way = [];
        for (let at = here; at.step; at = best.get(at.before)) way.unshift(at.step);
        return way;
      }
      const on = part.through && here.step ? [traffic.beyond(part, here.step.link)] : byPart.get(part);
      for (const step of on) {
        if (!step || step.link === not || !visible(step.link) || heroFlow(step.link.lines[0]) === 'rail' || !traffic.allowed(step.link, step.forward !== back)) continue;
        const to = farEnd(step);
        // (The 40 is about what a chip's moment to act comes to, in px at GUEST_SPEED.)
        const cost = here.cost + lengthOf(step.link) + 40;
        if (best.has(to) && best.get(to).cost <= cost) continue;
        best.set(to, { cost, step, before: part });
        open.add(to);
      }
    }
    return null;
  }

  // Words on their way: { kind, way, at, beats, due, since, lanes, sent, turned, spare }. `at`: which
  // step of its way it is on; `sent`: the transfer it is on the wire as, or null while it
  // waits, since `since`; `turned`: it has looked for a way round once, and that is enough;
  // `spare`: it can do without its first step if that stays busy; `taken`: a chip has it.
  const words = [];
  let clock = 0;
  let keys = 0;
  let moveAt = 0; // when the mouse may next be heard from
  const turns = { vram: 0, memory: 0 }; // whose turn it is
  const going = (...kinds) => words.some((word) => kinds.includes(word.kind));
  const post = (kind, way, beats, wait = 0, spare = false) => {
    if (way && way.length) words.push({ kind, way, at: 0, beats, due: clock + wait, since: clock + wait, lanes: null, sent: null, turned: false, spare, taken: false });
  };
  const back = ({ link, forward }) => ({ link, forward: !forward });
  // The next in turn of the buses from this part to parts of its own (`mine`), as a step out.
  const inTurn = (part, whose, mine) => {
    const steps = byPart.get(part).filter((step) => mine(step) && visible(step.link) && traffic.allowed(step.link, true) && traffic.allowed(step.link, false));
    if (!steps.length) return null;
    turns[whose] += 1;
    return steps[turns[whose] % steps.length];
  };
  const isChip = (part) => !part.through;
  const isHero = (part) => part.hero;
  // From a port to its chip, and from there to MKb<3 if there is a way.
  function inward(port) {
    const first = route(port, isChip);
    if (!first) return null;
    return [...first, ...(route(farEnd(first[first.length - 1]), isHero) || [])];
  }
  // The same first part the other way: from its chip out to a port.
  const outward = (port) => {
    const way = port && route(port, isChip, { back: true });
    return way ? way.reverse().map(back) : null;
  };
  // One at a time: a screen that changes again meanwhile shows it in the same one.
  const picture = () => {
    if (going('picture')) return;
    const out = outward(portOf('hdmi'));
    if (!out) return;
    const [{ link, forward }] = out;
    const store = inTurn(forward ? link.a : link.b, 'vram', (step) => farEnd(step).type === 'vram');
    if (store) post('picture', [back(store), ...out], 2, 0, true);
    else post('picture', out, 2, 0.4);
  };
  // What a word sets off at the first chip that has it, while it goes on itself: sent from there
  // and not from MKb<3, which is often most of the board away, it still looks like the visitor's
  // doing. One of each at a time, and behind the word itself where they go the same way.
  function pass({ kind }, part, orders) {
    if (kind === 'command' && !going('order')) {
      if (switchers.has(part)) orders.push({ order: part });
      else post('order', route(part, (other) => switchers.has(other)), 1, 0.3);
    } else if (kind === 'answer' && !going('save')) post('save', route(part, (other) => other.onCard && isChip(other)), 2, 0.3);
  }
  // And where it ends.
  function follow({ kind, way }, part, orders) {
    if (kind === 'page') post('answer', inward(part), 4, 0.5);
    else if (kind === 'order') orders.push({ order: part });
    else if (kind === 'look') post('found', way.map(back), 3, 0.1);
    else if (kind === 'command' && isHero(part) && !going('look', 'found')) {
      const memory = inTurn(part, 'memory', ({ link }) => link.lines[0].heroSide === 'left');
      if (memory) post('look', [memory], 1, 0.1);
    }
  }

  // Is anything still waiting to come in from the keyboard or mouse?
  const atPort = () => words.some((word) => word.at === 0 && !word.sent && ['key', 'move', 'command'].includes(word.kind));

  return {
    words,
    visit(kind) {
      if (kind === 'page') {
        // One at a time: pages changed faster than that show once.
        if (going('page', 'answer')) return;
        post('page', outward(portOf('lan')), 1);
        picture();
        return;
      }
      if (kind === 'scroll') {
        picture();
        return;
      }
      // (First, for a mouse says so many times a second.)
      if (kind === 'move' && clock < moveAt) return;
      const port = portOf('usb');
      if (!port) return;
      if (kind === 'move') {
        moveAt = clock + MOVE_GAP;
        if (!keys && !atPort()) post('move', route(port, isChip), 1);
        return;
      }
      if (kind === 'command' && words.filter((word) => word.kind === 'command').length < MAX_COMMANDS) {
        post('command', inward(port), 3);
        picture();
      } else keys = Math.min(MAX_KEYS, keys + 1);
    },
    tick(dt, landed = []) {
      clock += dt;
      if (keys && words.filter((word) => word.kind === 'key' || word.kind === 'move').length < MAX_KEY_WORDS && !atPort()) {
        keys -= 1;
        const port = portOf('usb');
        post('key', port && route(port, isChip), 1);
      }
      const lit = [];
      for (const transfer of landed) {
        const word = words.find((other) => other.sent === transfer);
        if (!word) continue;
        word.sent = null;
        word.at += 1;
        // Straight on through what stands behind a port; a chip takes a moment to act.
        word.lanes = transfer.to.through ? transfer.lanes : null;
        word.since = clock;
        word.due = clock + (transfer.to.through ? 0.02 : 0.15);
        if (!word.taken && isChip(transfer.to)) {
          word.taken = true;
          pass(word, transfer.to, lit);
        }
        if (word.at < word.way.length) continue;
        words.splice(words.indexOf(word), 1);
        follow(word, transfer.to, lit);
      }
      for (const word of [...words]) {
        if (word.sent || word.due > clock) continue;
        const { link, forward } = word.way[word.at];
        word.sent = traffic.carry(link, forward, word.beats, word.lanes);
        if (word.sent) {
          if (word.sent.from.kind === 'port') lit.push({ part: word.sent.from, color: word.sent.color });
          continue;
        }
        const here = forward ? link.a : link.b;
        if (clock - word.since > GUEST_PATIENCE) words.splice(words.indexOf(word), 1);
        else if (clock - word.since > GUEST_WAIT && word.spare && word.at === 0) {
          word.spare = false;
          word.way.shift();
        } else if (clock - word.since > GUEST_WAIT && !word.turned && isChip(here) && isHero(farEnd(word.way[word.way.length - 1]))) {
          word.turned = true;
          word.way.splice(word.at, Infinity, ...(route(here, isHero, { not: link }) || word.way.slice(word.at)));
        }
      }
      return lit;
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
  const regulators = []; // the same for each voltage regulator: its supply line
  const relays = []; // a control board's, each with its lines by what they do (turnRelay)
  for (const trace of quiet) {
    if (trace.relay !== undefined) {
      if (!relays[trace.relay]) relays[trace.relay] = { all: [], on: false, asked: false, swing: 0, at: rand(0.5, RELAY_OFF[1]), load: random() };
      const relay = relays[trace.relay];
      relay.all.push(trace);
      relay[trace.role] = trace;
      if (trace.role === 'com') relay.part = trace.chip;
      if (trace.role === 'supply') [relay.lamp] = trace.chip.lamps;
      if (trace.role === 'pull') relay.guard = trace.chip;
      continue;
    }
    // MKb<3's rails (its bottom power lines, often one wide bus) beat one line at a time,
    // in a random order, and its feeds (right side) light line by line, a
    // random two thirds or so of them at once (feed() below).
    // The power corner's lines go one at a time too, in the order the phases switch.
    // The regulators take turns in the same way, on a slower beat of their own.
    if (lineFlow(trace) === 'power') {
      const [turns, i, way] = trace.regulator === undefined ? [phases, trace.phase, 'out'] : [regulators, trace.regulator, 'in'];
      if (!turns[i]) turns[i] = { flow: 'power', way, part: trace.chip, lines: [], row: [] };
      turns[i].row.push(trace);
      if (isLogic(trace.chip) || trace.chip.type === 'plug' || trace.supply) turns[i].lines.push(trace);
      continue;
    }
    // Set off by the line before it (tick): a heartbeat's second half, and the jumper's line.
    if ((lineFlow(trace) === 'beat' && trace.chip.kind === 'passive') || (trace.chip.type === 'jumper' && trace.end)) continue;
    const own = heroFlow(trace) ? [trace] : trace.bus && trace.bus.length ? trace.bus : [trace];
    const lines = own.filter((t) => index.has(t));
    const key = lines[0] || trace;
    // drive and press are a direction only: those lines take turns with the rest.
    const flow = lineFlow(key);
    const turns = flow === 'drive' || flow === 'press';
    if (!bundles.has(key)) bundles.set(key, { part: trace.chip, end: trace.end, lines: lines.length ? lines : [trace], flow: turns ? null : flow, way: wayOf(key) });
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
  for (const turns of [phases, regulators]) {
    const list = turns.filter((one) => one && one.lines.length);
    if (list.length) rounds.set(turns, list);
  }
  let clock = 0;
  const parts = [...rounds.values()].map((list) => {
    const { part, flow } = list[0];
    // The controller switches its phases one after the other, evenly spaced, as a real one
    // does to share the load; what each sets going runs on down its row (tick, below).
    if (flow === 'power') {
      const step = list[0].way === 'in' ? rand(REGULATOR_ROUND[0], REGULATOR_ROUND[1]) / list.length : rand(PHASE_STEP[0], PHASE_STEP[1]);
      return { part, flow, list, next: 0, step, at: 0, last: -Infinity };
    }
    // The rails beat one every RAIL_STEP, never varied in time, each line once a round
    // but in a fresh random order every round (owner request, October 16, 2026: not a
    // uniform sweep).
    if (flow === 'rail') return { part, flow, list: shuffle(list), next: 0, step: RAIL_STEP, at: 0, last: -Infinity };
    // A crystal ticks at one fixed rate of its own: once a second exactly for the clock's
    // (makeTube), which is what it is for.
    if (flow === 'clock') return { part, flow, list, next: 0, step: list[0].end.tube ? 1 : rand(CLOCK_TICK[0], CLOCK_TICK[1]), at: random(), last: -Infinity };
    if (flow === 'beat') return { part, flow, list, next: 0, step: HEARTBEAT, at: random(), last: -Infinity };
    // MKb<3, the heart of the board (owner request, October 16, 2026), beats faster.
    const pace = part && part.hero ? HEART_PACE : 1;
    const cycle = part && part.kind === 'passive' ? FOLLOW_CYCLE : AMBIENT_CYCLE;
    const step = rand(cycle[0], cycle[1]) / list.length / pace;
    return { part, flow, list: shuffle(list), next: Math.floor(random() * list.length), step, at: random() * step, last: -Infinity };
  });
  // Data reaching a part hurries its ordinary round (not MKb<3's feeds or rails).
  const byPart = new Map(parts.filter((p) => !p.flow).map((p) => [p.part, p]));
  let holding = null; // the part waiting for room, if any
  let orders = 0; // relays switched because of the visitor (order)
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

  // One control board relay, as the real thing goes. A pulse from the chip tells its transistor
  // to let current through its coil (or to stop); that current runs in from the supply, through
  // the coil and down to ground, and as it gets to the coil the arm swings over (relayLanded).
  // All the while what it switches runs in by COM and out by NO, or by NC while it rests.
  function turnRelay(relay) {
    if (!relay.all.some(visible)) return;
    const send = (line) => fire({ flow: 'power', way: wayOf(line), lines: [line] });
    if (clock >= relay.at && relay.gate && send(relay.gate)) {
      relay.asked = !relay.asked;
      relay.at = clock + rand(...(relay.asked ? RELAY_ON : RELAY_OFF));
    }
    if (clock >= relay.load && send(relay.com)) relay.load = clock + RELAY_LOAD;
  }

  // A pulse got to the end of one of a relay's lines. Only what does something shows it: not the
  // terminals and the small parts across the coil, which would flicker without end.
  function relayLanded(relay, { role, end, next, points }, color, landed) {
    const send = (line) => line && fire({ flow: 'power', way: wayOf(line), lines: [line] });
    if (role === 'gate') {
      landed.push({ part: end, color, inward: false });
      if (relay.asked) send(relay.supply);
      else if (relay.on) {
        // Let go: what is left in the coil dies away round through the diode.
        relay.on = false;
        landed.push({ part: relay.guard, color: COLORS[2], inward: false });
      }
    } else if (role === 'com') send(relay.on ? relay.no : relay.nc);
    else if (role === 'ground') landed.push({ x: points[points.length - 1][0], y: points[points.length - 1][1], color });
    else if (next) {
      if (role === 'pull' && relay.asked && !relay.on) {
        relay.on = true;
        landed.push({ part: relay.part, color, inward: false });
      }
      send(next);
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
    } else if (p.flow === 'clock' || p.flow === 'beat' || p.flow === 'power') {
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
    let speed = ['rail', 'clock', 'beat', 'power'].includes(bundle.flow) ? 200 : rand(160, 240);
    for (const trace of bundle.lines) {
      const lane = wires.lane(trace, inward);
      if (!lane.ok) return false;
      speed = Math.min(speed, lane.speed);
    }
    // As many beats as fit under the cap (at least one: the turn already waited for room).
    const room = Math.floor(roomFor(bundle) / bundle.lines.length);
    const beats = bundle.flow === 'rail' ? RAIL_BEATS : bundle.flow === 'feed' ? MAX_TRAIN : bundle.flow === 'power' ? 1 : signalBeats(bundle);
    const packets = Math.max(1, Math.min(beats, room));
    // Power passed on down its row is as much as came in. (The main plug's supplies take
    // ordinary turns, but fill copper too.)
    const load = bundle.flow === 'power' || bundle.lines[0].inside ? bundle.load || rand(LOAD[0], LOAD[1]) : 0;
    for (const trace of bundle.lines) {
      const color = toneColour(trace);
      for (let k = 0; k < packets; k += 1) {
        const pulse = { trace, d: -k * trainSpacing(AMBIENT_TAIL), speed, color, inward, tail: AMBIENT_TAIL, rail: bundle.flow === 'rail', feed: bundle.flow === 'feed', clock: bundle.flow === 'clock', power: bundle.flow === 'power', load };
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
        if (trace.relay !== undefined) {
          relayLanded(relays[trace.relay], trace, color, landed);
          continue;
        }
        const first = landed.length;
        // Down the row: transistor (or regulator) to coil to capacitor to the power plane.
        // A heartbeat goes on through its resistor the same way, and the clear-settings line
        // through its jumper's cap.
        if (trace.next && index.has(trace.next)) fire({ flow: lineFlow(trace), way: 'out', lines: [trace.next], load: pulse.load });
        if (pulse.clock) landed.push({ clock: trace.end, color });
        else if (pulse.inward) landed.push({ part: trace.chip, color, inward: true });
        else if (trace.end) landed.push({ part: trace.end, color, inward: false });
        else if (trace.via) {
          const [x, y] = trace.points[trace.points.length - 1];
          landed.push({ x, y, color });
        }
        // In solid copper the rest of the current is still on its way (drawCurrent).
        if (trace.inside && landed[first]) landed[first].rest = pulse;
      }
      // A part with many lines (the processor's fan-out) can be due more than once in a
      // frame; it takes up to TURNS_PER_TICK turns, so its cycle keeps time.
      for (const p of parts) {
        for (let turns = 0; turns < TURNS_PER_TICK && p.at <= clock; turns += 1) {
          if (!turn(p)) break;
        }
      }
      if (feeds.length) feed();
      for (const relay of relays) {
        turnRelay(relay);
        relay.swing = relay.on ? Math.min(1, relay.swing + dt / RELAY_THROW) : Math.max(0, relay.swing - dt / RELAY_THROW);
      }
      return landed;
    },
    relays,
    // What the visitor sets off (makeReactions, startCircuit). The line out to this part has its
    // turn next, ahead of the others of the chip that drives it, which all still get theirs.
    // False if there is none in view.
    call(part) {
      for (const p of parts) {
        const i = p.flow ? -1 : p.list.findIndex((bundle) => part && bundle.end === part);
        if (i < 0 || !inSight(p.list[i])) continue;
        const [bundle] = p.list.splice(i, 1);
        if (i < p.next) p.next -= 1;
        p.list.splice(p.next, 0, bundle);
        p.at = Math.min(p.at, clock);
        return true;
      }
      return false;
    },
    // This chip switches the next of its relays now rather than when it was going to. One still
    // on its way over is left to get there.
    order(part) {
      const own = relays.filter((relay) => relay.gate && relay.gate.chip === part && relay.asked === relay.on && relay.all.some(visible));
      if (!own.length) return;
      orders += 1;
      const relay = own[orders % own.length];
      relay.at = Math.min(relay.at, clock);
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
    // The relays the same way, in order: [on 0/1, ms until it is next told to switch].
    switches: () => relays.map((relay) => [relay.asked ? 1 : 0, Math.max(0, Math.round((relay.at - clock) * 1000))]),
    // Checks every value first (it comes back from storage as untrusted).
    restore(data, switches) {
      const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
      if (Array.isArray(switches) && switches.length === relays.length) {
        switches.forEach((entry, i) => {
          if (!Array.isArray(entry) || entry.length !== 2 || !int(entry[0], 0, 1) || !int(entry[1], 0, RELAY_OFF[1] * 1000)) return;
          const on = entry[0] === 1;
          Object.assign(relays[i], { on, asked: on, swing: on ? 1 : 0, at: clock + entry[1] / 1000 });
        });
      }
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
        if (flow && (wayOf(quiet[ti]) === 'in') !== (inward === 1)) continue; // one way only (lineFlow)
        if (flow === 'feed' ? fed >= feedRoom : flow === 'power' ? powered >= powerRoom : pulses.length - fed - powered >= cap) continue;
        if (flow === 'feed') fed += 1;
        if (flow === 'power') powered += 1;
        const pulse = { trace: quiet[ti], d, speed, color: COLORS[colour], inward: inward === 1, tail: AMBIENT_TAIL, rail: flow === 'rail', feed: flow === 'feed', clock: flow === 'clock', power: flow === 'power', load: flow === 'power' || quiet[ti].inside ? LOAD_AVERAGE : 0 };
        pulses.push(pulse);
        wires.add(pulse);
      }
    },
  };
}

// This session's board seed: read back as untrusted (a whole number in range) or made and
// kept now (SESSION_KEYS.bgSeed). `fresh`: this is a new board, starting up.
const SEED_MAX = 0xffffffff;
function sessionSeed() {
  const store = sessionStore();
  const kept = readJson(store, SESSION_KEYS.bgSeed);
  if (Number.isInteger(kept) && kept >= 0 && kept <= SEED_MAX) return { seed: kept, fresh: false };
  const seed = Math.floor(Math.random() * SEED_MAX);
  writeJson(store, SESSION_KEYS.bgSeed, seed);
  return { seed, fresh: true };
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
      let areas = [];
      let chamfers = [];
      let holes = [];
      let edgeVias = [];
      let fiducials = [];
      let cards = []; // where M.2 cards go
      let frames = []; // where a radio's shield goes
      let print = null; // the lettering (printBoard)
      let flashes = [];
      let lights = makeLights([]); // the chips' processing dots
      let leds = makeLeds([]); // the status lights
      let codes = makeCodes([]); // the display that shows how far the board has started
      let beeper = makeBeeper([], codes); // and the buzzer that says when it has
      let traffic = makeTraffic([]);
      let reactions = makeReactions([], traffic); // what the visitor sets off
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
        // The copper areas where the most power runs (makeArea), in the same gold as the
        // power lines and fainter still, being wider, with their vias packed tight.
        for (const area of areas) {
          b.fillStyle = `rgba(${INK.gold}, 0.17)`;
          b.beginPath();
          for (const shape of area.shapes) {
            shape.forEach(([x, y], i) => (i ? b.lineTo(x * CELL, y * CELL) : b.moveTo(x * CELL, y * CELL)));
            b.closePath();
          }
          b.fill();
          // Smoothed power on it glows all the time (drawCurrent adds what moves).
          const glow = steadyGlow(b, area);
          if (!glow) continue;
          b.fillStyle = glow;
          b.fill();
        }
        b.strokeStyle = `rgba(${INK.gold}, 0.5)`;
        for (const [x, y] of areas.flatMap((area) => area.vias)) {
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
        // The posts that hold down an M.2 card: a threaded stud on a plated ring.
        for (const [x, y] of cards.flatMap((card) => card.posts.map((post) => post.at))) {
          b.strokeStyle = `rgba(${INK.gold}, 0.55)`;
          b.lineWidth = 2.4;
          b.beginPath();
          b.arc(x * CELL, y * CELL, 9, 0, Math.PI * 2);
          b.stroke();
          b.fillStyle = backdrop;
          b.beginPath();
          b.arc(x * CELL, y * CELL, 5, 0, Math.PI * 2);
          b.fill();
        }
        for (const card of cards) drawDrive(b, card, backdrop);
        for (const frame of frames) drawFrame(b, frame);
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
            if (trace.tone !== tone || trace.width !== wide || trace.inside) continue;
            for (const line of trace.halves || [trace.points]) line.forEach(([x, y], i) => (i ? b.lineTo(x, y) : b.moveTo(x, y)));
          }
          // A relay's coil lines run on under what lies across them (drawAcross).
          if (tone === 'gold' && wide === COPPER.decoupling) {
            for (const { type, sides } of chips) {
              if (type !== 'flyback' && type !== 'tell') continue;
              sides[0].pins.forEach(([x, y], i) => {
                b.moveTo(x * CELL, y * CELL);
                b.lineTo(sides[1].pins[i][0] * CELL, sides[1].pins[i][1] * CELL);
              });
            }
          }
          b.stroke();
        }
        b.lineWidth = 1.1;
        for (const trace of traces) {
          if (!trace.via) continue;
          const [x, y] = trace.points[trace.points.length - 1];
          b.strokeStyle = trace.tone === 'violet' ? `rgba(${INK.ring}, 0.7)` : trace.tone === 'gold' ? `rgba(${INK.gold}, 0.65)` : `rgba(${INK.path}, 0.8)`;
          b.beginPath();
          b.arc(x, y, trace.test ? 4 : trace.inside ? 2.4 : Math.max(2.4, trace.width * 0.62), 0, Math.PI * 2);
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
        for (const part of chips) drawPart(b, part, backdrop);
      }

      function build() {
        rebuild = 0;
        const screen = window.screen || {};
        boardW = Math.max(width, screen.width || 0);
        boardH = Math.max(height, screen.height || 0);
        boardRatio = Math.min(window.devicePixelRatio || 1, 2);
        const count = Math.max(MIN_PARTS, Math.min(grown(MAX_PARTS, boardW * boardH), Math.round((boardW * boardH) / AREA_PER_PART)));
        const session = sessionSeed();
        seed = session.seed;
        const plan = planBoard(Math.ceil(boardW / CELL), Math.ceil(boardH / CELL), count, seed, { cols: Math.ceil(width / CELL), rows: Math.ceil(height / CELL) });
        chips = plan.chips;
        pours = plan.pours;
        stitches = plan.stitches;
        areas = plan.areas;
        chamfers = plan.chamfers;
        holes = plan.holes;
        edgeVias = plan.edgeVias;
        fiducials = plan.fiducials;
        cards = plan.cards;
        frames = plan.frames;
        print = plan.print;
        traces = plan.traces.map(toPixels);
        // Each trace's bundle, in pixels.
        const byPlan = new Map(plan.traces.map((trace, i) => [trace, traces[i]]));
        traces.forEach((trace) => {
          trace.bus = trace.bus.map((t) => byPlan.get(t)).filter(Boolean);
          if (trace.next) trace.next = byPlan.get(trace.next);
        });
        for (const area of areas) {
          for (const line of area.lines) {
            const { reach, bands, steady } = currentThrough(area, line, chips);
            const paths = bands.map((band) => band.map((boxes) => {
              if (!boxes.length) return null;
              const path = new Path2D();
              for (const box of boxes) path.rect(...box);
              return path;
            }));
            byPlan.get(line).current = { reach, paths, steady };
          }
        }
        // The nets between chips carry the data; the rest is ambient.
        const links = new Map();
        plan.traces.forEach((trace, i) => {
          if (!isNet(trace)) return;
          if (!links.has(trace.bus)) links.set(trace.bus, { a: trace.chip, b: trace.end, lines: [] });
          links.get(trace.bus).lines.push(traces[i]);
        });
        const all = [...links.values()];
        const seen = (link) => link.lines.some(inView);
        const netsInView = all.filter((link) => seen(link) && link.a.kind !== 'row').length; // a bus with a row of resistors or capacitors on it is still one
        // About two chains of transfers going for every three nets in view: busy, with room
        // left for the quiet lines (makeAmbient) to show.
        traffic = makeTraffic(all, { target: Math.max(7, Math.min(42, Math.round(netsInView * 1.15))), visible: seen });
        quiet = traces.filter((trace) => !isNet(trace));
        const switchers = new Set(quiet.filter((trace) => trace.role === 'gate').map((trace) => trace.chip));
        reactions = makeReactions(all, traffic, { visible: seen, switchers });
        ambient = makeAmbient(quiet, { visible: inView, cap: grown(MAX_AMBIENT, width * height) });
        lights = makeLights(chips, { visible: (dot) => dot.x <= width + 4 && dot.y <= height + 4 });
        leds = makeLeds(chips);
        codes = makeCodes(chips, { booting: session.fresh && !still });
        beeper = makeBeeper(chips, codes, { booting: session.fresh && !still });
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
          v: 11, seed, w: boardW, h: boardH, at: Date.now(),
          ...traffic.snapshot(),
          a: ambient.snapshot(),
          r: ambient.switches(),
        });
      }
      function restorePulses() {
        const data = readJson(sessionStore(), SESSION_KEYS.bgPulses);
        if (!data || data.v !== 11 || data.seed !== seed || data.w !== boardW || data.h !== boardH) return;
        traffic.restore(data);
        ambient.restore(data.a, data.r);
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
      // One signal ends these, and the visitor's below, when the background stops
      // (view.stop): a listener left on window would keep this whole board in memory, one
      // more for every switch.
      const watch = new AbortController();
      const { signal } = watch;
      window.addEventListener('pageswap', () => { saved = true; savePulses(); }, { signal });
      window.addEventListener('pagehide', () => { if (!saved) savePulses(); }, { signal });
      window.addEventListener('pageshow', () => { saved = false; }, { signal });

      // What the visitor does, for the board to notice (makeReactions). Only that a key went
      // down, the mouse moved, the page scrolled, or Enter at a prompt, gets there: never which
      // key, where to, or how the command went wrong, and nothing is kept. A held
      // key counts once, as on a real keyboard (the repeats are the computer's own), and a
      // sudo prompt shows nothing here either (.is-secret, ui/terminal-ui.js). The keys that
      // wake the screensaver never reach this. Not for a board that must keep still.
      if (!still) {
        document.addEventListener('keydown', ({ key, repeat, target }) => {
          const at = target instanceof Element ? target : null;
          if (repeat || (at && at.closest('.is-secret'))) return;
          reactions.visit(key === 'Enter' && at && at.matches('input') ? 'command' : 'key');
        }, { signal });
        document.addEventListener('pointerdown', () => reactions.visit('key'), { signal, passive: true });
        // (Not a finger's: that drags the page along, which is a scroll.)
        document.addEventListener('pointermove', ({ pointerType }) => { if (pointerType === 'mouse') reactions.visit('move'); }, { signal, passive: true });
        document.addEventListener('scroll', () => reactions.visit('scroll'), { signal, passive: true });
        document.addEventListener('rwa:page', () => reactions.visit('page'), { signal }); // core/router.js
        // A command failed (ui/terminal-ui.js): the chip that runs the buzzer sounds it.
        document.addEventListener('rwa:bell', () => { if (ambient.call(beeper.buzzer)) beeper.call(); }, { signal });
      }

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

      // The same for the name plate, in the bottom left (unless a small window lifted it).
      const plateInCorner = (h) => {
        const plate = print && print.plate;
        if (!plate || plate.lifted) return true;
        const bottom = h - plate.y1 * CELL;
        return bottom >= CELL && bottom <= 20 * CELL;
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
          if (w <= boardW && h <= boardH && ratio === boardRatio && heroInCorner(w, h) && plateInCorner(h)) return;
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
          const reached = traffic.tick(dt);
          for (const { part, color } of reached) {
            flashes.push({ part, life: 0.5, color });
            ambient.poke(part);
            lights.poke(part);
            leds.poke(part);
          }
          // A port lights up as what the visitor did comes in through it.
          for (const { part, color, order } of reactions.tick(dt, reached.map(({ guest }) => guest).filter(Boolean))) {
            if (order) ambient.order(order);
            else flashes.push({ part, life: 0.5, color });
          }
          // An antenna glows with what it picks up, as it does with what it sends.
          for (const { transfer: { from }, d, speed, color } of traffic.pulses) {
            if (from.kind === 'antenna' && d >= 0 && d < speed * dt) flashes.push({ part: from, life: 0.5, color });
          }
          lights.tick(dt);
          leds.tick(dt);
          beeper.tick(dt);
          // The quiet lines (makeAmbient). A signal coming in to a part sometimes sets
          // it sending data over a net, as input would.
          for (const landed of ambient.tick(dt)) {
            if (landed.rest && landed.rest.trace.current) {
              // The pulse is done, but the current behind it still has to drain away.
              const { trace: { current }, d, speed, load } = landed.rest;
              const { front, tail } = moveOf(current);
              flashes.push({ current, d, speed, load, color: landed.color, life: (current.reach + front + tail - d) / speed });
              if (!landed.part) continue; // down all the vias at once: no ring round one of them
            }
            if (landed.clock) flashes.push({ part: landed.clock, life: 0.25, color: landed.color });
            else if (landed.part) {
              flashes.push({ part: landed.part, life: 0.4, color: landed.color });
              codes.poke(landed.part);
              beeper.poke(landed.part);
              // Through a small part and out the other side: its far line goes next, and a
              // status light at the end of it blinks.
              if (landed.part.kind === 'passive' && !landed.inward) {
                ambient.poke(landed.part);
                leds.poke(landed.part);
              }
              if (landed.inward && random() < 0.3) traffic.kick(landed.part);
            } else flashes.push({ x: landed.x, y: landed.y, life: 0.45, color: landed.color });
          }
          // A relay's light is on for as long as its coil is.
          for (const { on, lamp } of ambient.relays) if (on && lamp) leds.poke(lamp);
          for (const flash of flashes) {
            flash.life -= dt;
            if (flash.current) flash.d += flash.speed * dt;
          }
          flashes = flashes.filter((f) => f.life > 0);
        },
        draw(fade) {
          const ctx = context;
          ctx.clearRect(0, 0, width, height);
          ctx.globalAlpha = fade;
          if (board.width) ctx.drawImage(board, 0, 0, boardW, boardH);
          // Data on the nets at full strength; the quiet lines' housekeeping a little
          // fainter, so it fills the board in without competing with it.
          // Power in solid copper goes under both, filling it (drawCurrent).
          for (const { current, d, color, load } of flashes) if (current) drawCurrent(ctx, current, d, color, load);
          for (const { trace, d, color, load } of ambient.pulses) if (trace.current && inView(trace)) drawCurrent(ctx, trace.current, d, color, load);
          for (const [pulses, strength] of [[traffic.pulses, 0.85], [ambient.pulses, 0.6]]) {
            for (const pulse of pulses) {
              if (pulse.trace.current) continue;
              const tail = pulse.tail || TAIL;
              for (let k = tail; k >= 0; k -= 1) {
                const d = pulse.d - k * TAIL_GAP;
                if (d < 0 || d > pulse.trace.length) continue;
                const [x, y, dx, dy] = pointAt(pulse.trace, pulse.inward ? pulse.trace.length - d : d);
                const a = (1 - k / (tail + 1)) * (pulse.transfer && pulse.transfer.guest ? 1 : strength); // a visitor's a touch brighter
                ctx.fillStyle = `rgba(${pulse.color}, ${a.toFixed(3)})`;
                if (pulse.trace.pair) {
                  // One signal, on both lines of the pair at once.
                  const r = k === 0 ? 1.5 : 1;
                  for (const side of [-PAIR_GAP / 2, PAIR_GAP / 2]) ctx.fillRect(x - dy * side - r, y + dx * side - r, r * 2, r * 2);
                  continue;
                }
                const r = k === 0 ? 2.2 : 1.4;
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
            const { inset } = thermalPad(part);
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
          for (const { part, swing } of ambient.relays) {
            if (part && part.x0 * CELL <= width && part.y0 * CELL <= height) drawArm(ctx, part, swing);
          }
          // The boot code: the lit segments, with a soft glow round them.
          if (codes.display && codes.display.x0 * CELL <= width && codes.display.y0 * CELL <= height) {
            strokeDigits(ctx, codes.display, codes.code(), `rgba(${COLORS[0]}, 0.16)`, 8);
            strokeDigits(ctx, codes.display, codes.code(), `rgba(${COLORS[0]}, 0.95)`, 3);
          }
          ctx.lineWidth = 1.5;
          // The beep, out from the hole to well past the rim.
          for (const [spread, level] of beeper.rings()) {
            const [x, y] = centre(beeper.buzzer).map((v) => v * CELL);
            ctx.beginPath();
            ctx.arc(x, y, 5 + spread * buzzerRim(beeper.buzzer) * 1.5, 0, Math.PI * 2);
            ctx.strokeStyle = `rgba(${COLORS[2]}, ${(level * 0.8).toFixed(3)})`;
            ctx.stroke();
          }
          for (const flash of flashes) {
            if (flash.current) continue; // drawn above
            if (flash.part && flash.part.kind === 'antenna') {
              // Strongest by the feed and nothing at the far end, as the current in one is.
              const level = flash.life / 0.5;
              for (const [wide, alpha] of [[11, 0.16], [5, 0.75]]) strokeAntenna(ctx, flash.part, (along) => `rgba(${flash.color}, ${(level * alpha * (1 - along * 0.9)).toFixed(3)})`, wide);
              continue;
            }
            if (flash.part) {
              // The part lights up as data lands on it.
              ctx.strokeStyle = `rgba(${flash.color}, ${(flash.life / 0.5 * 0.6).toFixed(3)})`;
              const [fx, fy, fw, fh] = outline(flash.part);
              if (flash.part.type === 'round') {
                for (const [x, y] of rounds(flash.part)) {
                  ctx.beginPath();
                  ctx.arc(x, y, ROUND, 0, Math.PI * 2);
                  ctx.stroke();
                }
              } else if (['can', 'cell', 'coax', 'buzzer'].includes(flash.part.type)) {
                ctx.beginPath();
                ctx.arc(fx + fw / 2, fy + fh / 2, flash.part.type === 'buzzer' ? buzzerRim(flash.part) : fw / 2, 0, Math.PI * 2);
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
