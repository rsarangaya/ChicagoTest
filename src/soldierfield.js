// Soldier Field (see src/sites.js): the two Doric colonnades of 1924 on their stone ranges, and inside them the bowl
// of 2003, which rises over them. One walks in at the south gate to the field and up the aisles to the seats.
// No logos, no statues, no pictures used. It takes the place of the map's footprints there, which it follows.
//
// Sources (text only):
// - Doric colonnades of 1924 above the east and west sides, kept in 2003 with a new bowl that reaches over them:
//   https://en.wikipedia.org/wiki/Soldier_Field, https://www.nps.gov/subjects/nationalhistoriclandmarks/grant-park-stadium-soldier-field.htm
// - general seats all on one side and the suites stacked on the other, the suites on the east; the western
//   grandstand cantilevered about 60 ft out over the western colonnade (from search summaries of
//   https://www.aisc.org/globalassets/modern-steel/archives/2004/07/2004v07_field_goals.pdf and
//   https://www.structuremag.org/wp-content/uploads/2014/09/D-SL-Soldier-Field-Feb-061.pdf)
// Unconfirmed, no source says: every height and the count of the columns, the ends, the boards and the colours. The
// field is the standard 120 x 53 1/3 yards, goals north and south.
import { Build } from './wrigley.js';
import { S } from './city.worker.js';

const CX = 769, CZ = 2960;
const HX = 33, HZ = 65; // half sizes of the grass inside the first row
const STONE = [208, 198, 174], STONE2 = [226, 218, 196], BASE = [176, 162, 136], DARK = [54, 58, 66];
const CONC = [168, 166, 160], STEP = [190, 188, 180], SEAT = [36, 56, 104], RAIL = [200, 204, 208];
const GLASS = [104, 142, 168], PANE = [72, 100, 124], STEEL = [142, 148, 154];
const GRASS = [74, 134, 54], GRASS2 = [90, 152, 62], ZONE = [30, 46, 92], CHALK = [240, 240, 232], GOAL = [240, 200, 40];

// ------------------------------------------------------------ the bowl's shape
// a rounded rectangle d metres out from the grass, the same number of points at every d: from the north-east corner
// down the east side, along the south, up the west and along the north
const NS = 18, NE = 9, NC = 5; // segments along a side, along an end, round a corner
export function ring(d) {
  const r = 10 + d * 0.7, a = HX + d - r, c = HZ + d - r, out = [];
  const line = (x0, z0, x1, z1, n) => { for (let i = 0; i < n; i++) out.push([CX + x0 + (x1 - x0) * i / n, CZ + z0 + (z1 - z0) * i / n]); };
  const turn = (x, z, from) => { for (let i = 0; i < NC; i++) { const t = from + i / NC * Math.PI / 2; out.push([CX + x + Math.cos(t) * r, CZ + z + Math.sin(t) * r]); } };
  line(a + r, -c, a + r, c, NS); turn(a, c, 0);
  line(a, c + r, -a, c + r, NE); turn(-a, c, Math.PI / 2);
  line(-a - r, c, -a - r, -c, NS); turn(-a, -c, Math.PI);
  line(-a, -c - r, a, -c - r, NE); turn(a, -c, Math.PI * 1.5);
  return out;
}
const M = 2 * (NS + NE) + 4 * NC;
const SOUTH = NS + NC, WEST = NS + 2 * NC + NE, NORTH = 2 * NS + 3 * NC + NE;
const GATE = SOUTH + (NE >> 1); // the segment the way in cuts through
// all of them, and the runs that the upper decks stand on
const ALL = Array.from({ length: M }, (_, i) => i);
const run = (from, to) => Array.from({ length: (to - from + M) % M }, (_, i) => (from + i) % M);
const EAST_SIDE = run(M - 2, NS + 2), WEST_SIDE = run(WEST - 2, WEST + NS + 2), SOUTH_END = run(SOUTH - 1, SOUTH + NE + 1);

const P = (p, y) => [p[0], y, p[1]];
// for each segment of a list: the two points of two rings, as a quad between heights
function strip(b, ks, inner, outer, y0, y1, col, up = true) {
  for (const k of ks) {
    const j = (k + 1) % M, q = [P(inner[k], y0), P(inner[j], y0), P(outer[j], y1), P(outer[k], y1)];
    if (up) b.floor(...q, col); else b.soffit(...q, col);
  }
}
const band = (b, ks, lo, hi, y0, y1, col) => { for (const k of ks) { const j = (k + 1) % M; b.both(P(lo[k], y0), P(lo[j], y0), P(hi[j], y1), P(hi[k], y1), col); } };

// rows of seats from d0 to d1, y0 to y1, over the segments ks
function tier(b, ks, d0, d1, y0, y1, rows) {
  const R = Array.from({ length: rows + 1 }, (_, i) => ring(d0 + (d1 - d0) * i / rows));
  for (let i = 0; i < rows; i++) {
    const ya = y0 + (y1 - y0) * i / rows, yb = y0 + (y1 - y0) * (i + 1) / rows;
    for (const k of ks) {
      const j = (k + 1) % M, p = R[i][k], q = R[i][j], u = R[i + 1][k], v = R[i + 1][j], aisle = k % 6 === 2;
      b.floor(P(p, ya), P(q, ya), P(v, yb), P(u, yb), aisle ? STEP : CONC, 1);
      if (aisle) continue;
      const m = (s, t) => [s[0] + (t[0] - s[0]) * 0.45, s[1] + (t[1] - s[1]) * 0.45];
      const a = m(p, u), c = m(q, v), y = ya + (yb - ya) * 0.45;
      b.both(P(a, y), P(c, y), P(c, y + 0.6), P(a, y + 0.6), SEAT);
    }
  }
  return R;
}

// the end of a raised deck: the side of its profile, from the front of the rows to the skin
function cheek(b, k, pts) {
  const q = pts.map(([d, y]) => P(ring(d)[k % M], y));
  for (let i = 2; i < q.length; i++) { b.tri(q[0], q[i - 1], q[i], STONE); b.tri(q[0], q[i], q[i - 1], STONE); }
}

// A raised deck: rows d0..d1 and y0..y1, and the glass-and-steel skin behind it that leans from (dBase, yBase) out
// to (dTop, y1 + 1), over whatever stands below
function deck(b, ks, { d0, d1, y0, y1, rows, dBase, yBase, dTop }, fine) {
  const front = ring(d0), back = ring(d1), base = ring(dBase), top = ring(dTop), lip = y1 + 1.4;
  if (fine) tier(b, ks, d0, d1, y0, y1, rows);
  else strip(b, ks, front, back, y0, y1, [96, 108, 134]);
  strip(b, ks, front, back, y0 - 1, y1 - 1, STEEL, false);
  band(b, ks, front, front, y0 - 1, y0 + 0.3, RAIL);
  strip(b, ks, back, top, y1, y1, CONC);
  band(b, ks, back, back, y1 - 1, y1, STEEL);
  // the skin, in bands of glass between steel floors
  const N = fine ? 6 : 1;
  for (let i = 0; i < N; i++) {
    const at = (f) => [ring(dBase + (dTop - dBase) * f * f), yBase + (lip - yBase) * f];
    const [lo, ya] = at(i / N), [hi, yb] = at((i + 1) / N);
    band(b, ks, lo, hi, ya, yb, i % 2 ? PANE : GLASS);
    if (fine) for (const k of ks) b.bar(lo[k], lo[(k + 1) % M], ya, ya + 0.35, 0.25, RAIL);
  }
  for (const k of [ks[0], ks[ks.length - 1] + 1]) cheek(b, k, [[d0, y0 - 1], [d0, y0], [d1, y1], [dTop, lip], [dBase, yBase]]);
  if (!fine) return;
  // ribs down the skin, and the raking columns that carry it
  for (const k of ks) {
    if (k % 3) continue;
    for (let i = 0; i < N; i++) {
      const f = i / N, g = (i + 1) / N, p = ring(dBase + (dTop - dBase) * f * f + 0.2)[k], q = ring(dBase + (dTop - dBase) * g * g + 0.2)[k];
      const t = [(q[0] - p[0]), (q[1] - p[1])];
      const w = ring(dBase)[(k + 1) % M], s = ring(dBase)[k], l = Math.hypot(w[0] - s[0], w[1] - s[1]) || 1, n = [(w[0] - s[0]) / l * 0.25, (w[1] - s[1]) / l * 0.25];
      b.both([p[0] - n[0], yBase + (lip - yBase) * f, p[1] - n[1]], [p[0] + n[0], yBase + (lip - yBase) * f, p[1] + n[1]],
        [p[0] + n[0] + t[0], yBase + (lip - yBase) * g, p[1] + n[1] + t[1]], [p[0] - n[0] + t[0], yBase + (lip - yBase) * g, p[1] - n[1] + t[1]], RAIL);
    }
    if (Math.abs(k - GATE - 0.5) < 3) continue; // nothing stands before the gate
    const s = ring(Math.max(26, dBase - 5))[k];
    b.post(s[0], s[1], 0, yBase + 0.3, 0.45, STEEL);
    b.c.post(s[0], s[1], 0.45, yBase);
  }
}

// The general seats are all on the west, cantilevered 60 ft (18 m) out over the western colonnade; the suites are
// stacked on the east, behind glass over the eastern one.
const EAST = { d0: 30, d1: 46, y0: 28, y1: 37, rows: 8, dBase: 46, yBase: 13, dTop: 56 };
const WESTD = { d0: 28, d1: 58, y0: 17, y1: 42, rows: 18, dBase: 46, yBase: 13, dTop: 64 };
const SOUTHD = { d0: 28, d1: 40, y0: 15, y1: 24, rows: 9, dBase: 40, yBase: 12, dTop: 43 };

// the suite wall under the east deck: floors of dark windows between pale slabs, facing the field
function suites(b, fine) {
  const front = ring(26), back = ring(31);
  band(b, EAST_SIDE, front, front, 11, 27, PANE);
  strip(b, EAST_SIDE, front, back, 27, 27, CONC);
  for (const y of fine ? [11, 14.2, 17.4, 20.6, 23.8, 26.6] : [11, 26.6]) for (const k of EAST_SIDE) b.bar(front[k], front[(k + 1) % M], y, y + 0.55, 0.6, STONE2);
  if (fine) for (const k of EAST_SIDE) for (let f = 0; f < 1; f += 0.34) {
    const p = front[k], q = front[(k + 1) % M];
    b.post(p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f, 11, 27, 0.12, DARK);
  }
  for (const k of [EAST_SIDE[0], EAST_SIDE[EAST_SIDE.length - 1] + 1]) cheek(b, k, [[26, 10], [26, 27], [31, 27], [31, 10]]);
}

// the lower bowl all round, cut at the south for the way in, and the wall behind it
function lower(b) {
  const open = ALL.filter((k) => k !== GATE);
  const R = tier(b, open, 2, 24, 0.14, 10, 17), back = R[17], outer = ring(26);
  strip(b, open, back, outer, 10, 10, CONC);
  for (const k of ALL) {
    const j = (k + 1) % M, cut = k === GATE;
    b.both(P(outer[k], cut ? 4.6 : 0), P(outer[j], cut ? 4.6 : 0), P(outer[j], 11.2), P(outer[k], 11.2), BASE);
    if (!cut) b.wall(outer[k], outer[j], 0, 11.2);
    b.bar(outer[k], outer[j], 11.2, 11.7, 0.6, STONE2);
    // tall windows in the wall
    if (Math.abs(k - GATE) < 2 || k % 2) continue;
    const s = ring(26.12), m = (f) => [s[k][0] + (s[j][0] - s[k][0]) * f, s[k][1] + (s[j][1] - s[k][1]) * f];
    b.both(P(m(0.25), 3), P(m(0.75), 3), P(m(0.75), 8.4), P(m(0.25), 8.4), DARK);
  }
  // the way in: its two sides under the rows, and the roof of the last part
  for (const k of [GATE, GATE + 1]) {
    for (let i = 0; i < 17; i++) {
      const p = R[i][k], q = R[i + 1][k], y0 = 0.14 + 9.86 * i / 17, y1 = 0.14 + 9.86 * (i + 1) / 17;
      b.both(P(p, 0), P(q, 0), P(q, y1), P(p, y0), DARK);
      b.wall(p, q, 0, y0 + 0.3);
    }
    b.both(P(back[k], 0), P(outer[k], 0), P(outer[k], 10), P(back[k], 10), DARK);
    b.wall(back[k], outer[k], 0, 10);
  }
  b.soffit(P(R[10][GATE], 6), P(R[10][GATE + 1], 6), P(outer[GATE + 1], 4.6), P(outer[GATE], 4.6), STEEL);
  const s = ring(26.4), x = (s[GATE][0] + s[GATE + 1][0]) / 2, z = s[GATE][1];
  b.signs.push({ c: [x, 7.4, z], n: [0, 1], w: 15, h: 2.2, kind: 'name', lines: ['SOLDIER FIELD'] });
}

// the paved plaza before the south gate and the walk that leads to it
function plaza(b) {
  const z = ring(26)[GATE][1], pave = (x0, z0, x1, z1, y) => b.floor([x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1], [192, 184, 170], 0, S.walk);
  pave(CX - 24, z, CX + 24, z + 30, 0.15);
  pave(CX - 5, z + 30, CX + 5, CZ + 172, 0.15);
  b.bar([CX - 24, z + 30], [CX - 5, z + 30], 0.12, 0.3, 0.4, STONE);
  b.bar([CX + 5, z + 30], [CX + 24, z + 30], 0.12, 0.3, 0.4, STONE);
}

function field(b, fine) {
  const flat = (x0, z0, x1, z1, y, col) => b.floor([CX + x0, y, CZ + z0], [CX + x1, y, CZ + z0], [CX + x1, y, CZ + z1], [CX + x0, y, CZ + z1], col);
  const W = 24.4, L = 54.86, Y = 0.9144, G = 50 * Y;
  // the surround, out to the first row
  const edge = ring(2);
  for (let k = 0; k < M; k++) b.floor([CX, 0.135, CZ], P(edge[k], 0.135), P(edge[(k + 1) % M], 0.135), [CX, 0.135, CZ], GRASS);
  for (let i = -10; i < 10; i++) flat(-W, i * 5 * Y, W, (i + 1) * 5 * Y, 0.15, i & 1 ? GRASS : GRASS2);
  for (const s of [-1, 1]) flat(-W, Math.min(s * G, s * L), W, Math.max(s * G, s * L), 0.16, ZONE);
  for (let i = -10; i <= 10; i++) flat(-W, i * 5 * Y - 0.07, W, i * 5 * Y + 0.07, 0.175, CHALK);
  for (const x of [-W, W]) flat(x - 0.1, -L, x + 0.1, L, 0.18, CHALK);
  for (const z of [-L, L]) flat(-W, z - 0.1, W, z + 0.1, 0.18, CHALK);
  if (!fine) return;
  for (let i = -49; i < 50; i++) if (i % 5) for (const x of [-3.1, 3.1]) flat(x - 0.45, i * Y - 0.04, x + 0.45, i * Y + 0.04, 0.185, CHALK);
  for (const s of [-1, 1]) { // goal posts
    const z = CZ + s * (L + 0.4);
    b.post(CX, z, 0.14, 3.05, 0.14, GOAL);
    b.c.post(CX, z, 0.14, 3);
    b.bar([CX - 2.82, z], [CX + 2.82, z], 3.0, 3.14, 0.14, GOAL);
    for (const x of [-2.82, 2.82]) b.post(CX + x, z, 3.05, 13.7, 0.07, GOAL);
  }
}

// the boards over the open north end
function boards(b, fine) {
  const z = CZ - HZ - 33;
  for (const x of [-24, 24]) {
    b.bar([CX + x - 16, z], [CX + x + 16, z], 15, 27, 2, DARK);
    for (const dx of [-11, 11]) { b.post(CX + x + dx, z, 0, 15, 0.7, STEEL); b.c.post(CX + x + dx, z, 0.7, 15); }
    if (fine) for (const s of [-1, 1]) b.signs.push({ c: [CX + x, 21, z + s * 1.1], n: [0, s], w: 30, h: 10.5, kind: 'video', bright: true, lines: [s > 0 ? 'CHICAGO' : 'SOLDIER FIELD'] });
  }
}

// ------------------------------------------------------------ the colonnades
// a Doric column: tapered, fluted by its flat sides, a plain cushion and square slab on top, no base
export function column(b, x, z, y0, y1, r, sides) {
  const at = (i, y, rr) => [x + Math.cos(i / sides * Math.PI * 2) * rr, y, z + Math.sin(i / sides * Math.PI * 2) * rr];
  const neck = y1 - 0.9;
  for (let i = 0; i < sides; i++) {
    b.quad(at(i + 1, y0, r), at(i, y0, r), at(i, neck, r * 0.78), at(i + 1, neck, r * 0.78), i % 2 ? STONE : STONE2);
    if (sides > 5) b.quad(at(i + 1, neck, r * 0.78), at(i, neck, r * 0.78), at(i, y1 - 0.45, r * 1.15), at(i + 1, y1 - 0.45, r * 1.15), STONE2);
  }
  b.bar([x - r * 1.2, z], [x + r * 1.2, z], y1 - 0.45, y1, r * 2.4, STONE2);
}

// one side: a tall stone range with its windows and doors, the columns on it in two rows, and a temple front at
// each end. x: its middle; out: which way the street is; z0..z1: its length
const FLOOR1 = 12, TOP1 = 24, DEPTH = 11;
function colonnade(b, x, out, z0, z1, fine) {
  const xo = x + out * DEPTH / 2, xi = x - out * DEPTH / 2;
  const rect = (a, c, y0, y1, col) => { // a solid block from x a to x c
    b.bar([(a + c) / 2, z0], [(a + c) / 2, z1], y0, y1, Math.abs(c - a), col);
  };
  rect(xi, xo, 0, FLOOR1, BASE);
  rect(xi - out * 0.4, xo + out * 0.4, FLOOR1 - 0.7, FLOOR1, STONE2);
  for (const [p, q] of [[[xi, z0], [xo, z0]], [[xo, z0], [xo, z1]], [[xo, z1], [xi, z1]], [[xi, z1], [xi, z0]]]) b.wall(p, q, 0, FLOOR1);
  if (fine) for (const [face, side] of [[xo + out * 0.06, out], [xi - out * 0.06, -out]]) {
    for (let z = z0 + 4; z < z1 - 3; z += 5) {
      const panel = (w, y0, y1, col, proud) => b.both([face + side * proud, y0, z - w], [face + side * proud, y0, z + w], [face + side * proud, y1, z + w], [face + side * proud, y1, z - w], col);
      panel(1.35, 0.14, 4.2, STONE, 0);
      panel(1.0, 0.14, 3.8, DARK, 0.03);
      panel(1.0, 5.6, 9.6, STONE, 0);
      panel(0.7, 5.9, 9.3, DARK, 0.03);
    }
  }
  // the columns, between the end pavilions
  const PAV = 16, n = Math.max(1, Math.floor((z1 - z0 - 2 * PAV) / 4.4)), step = (z1 - z0 - 2 * PAV) / n;
  for (let i = 0; i <= n; i++) {
    const z = z0 + PAV + step * i;
    for (const cx of fine ? [x - 3, x + 3] : [x + out * 3]) column(b, cx, z, FLOOR1, TOP1, 1.05, fine ? 10 : 4);
  }
  // entablature over the columns: architrave, frieze with its triglyphs, cornice
  rect(x - 4.4, x + 4.4, TOP1, TOP1 + 1.4, STONE);
  rect(x - 4.3, x + 4.3, TOP1 + 1.4, TOP1 + 2.6, STONE2);
  rect(x - 4.9, x + 4.9, TOP1 + 2.6, TOP1 + 3.2, STONE);
  if (fine) for (let z = z0 + PAV; z < z1 - PAV; z += 2.2) for (const side of [-1, 1]) {
    const f = x + side * 4.33;
    b.both([f, TOP1 + 1.4, z - 0.35], [f, TOP1 + 1.4, z + 0.35], [f, TOP1 + 2.6, z + 0.35], [f, TOP1 + 2.6, z - 0.35], BASE);
  }
  // the pavilions: four columns across the front and a pediment over them
  for (const [a, c] of [[z0, z0 + PAV - 2], [z1 - PAV + 2, z1]]) {
    for (let i = 0; i < 4; i++) {
      const z = a + 1.5 + (c - a - 3) * i / 3;
      for (const cx of fine ? [xo - out * 1.3, xi + out * 1.3] : [xo - out * 1.3]) column(b, cx, z, FLOOR1, TOP1, 1.15, fine ? 10 : 4);
    }
    const mid = (a + c) / 2;
    for (const [y0, y1, over, col] of [[TOP1, TOP1 + 1.4, 0, STONE], [TOP1 + 1.4, TOP1 + 2.6, -0.1, STONE2], [TOP1 + 2.6, TOP1 + 3.2, 0.5, STONE]]) {
      b.bar([x, a - over], [x, c + over], y0, y1, DEPTH + over * 2, col);
    }
    const y = TOP1 + 3.2, peak = y + 3.6, A = xo + out * 0.4, B = xi - out * 0.4;
    for (const f of [A, B]) { b.tri([f, y, a], [f, y, c], [f, peak, mid], STONE); b.tri([f, y, c], [f, y, a], [f, peak, mid], STONE); }
    for (const end of [a, c]) b.both([A, y, end], [B, y, end], [B, peak, mid], [A, peak, mid], BASE);
  }
}

function structures(b, fine) {
  colonnade(b, 672, -1, 2848, 3040, fine);
  colonnade(b, 866, 1, 2836, 3024, fine);
}

function far() {
  const b = new Build();
  structures(b, false);
  strip(b, ALL, ring(2), ring(24), 0.14, 10, [92, 104, 132]);
  band(b, ALL, ring(26), ring(26), 0, 11.2, BASE);
  strip(b, ALL, ring(24), ring(26), 10, 10, CONC);
  field(b, false);
  plaza(b);
  deck(b, EAST_SIDE, EAST, false);
  deck(b, WEST_SIDE, WESTD, false);
  deck(b, SOUTH_END, SOUTHD, false);
  suites(b, false);
  boards(b, false);
  return b.m.arrays(CX, CZ);
}

/** Yields between pieces of work; returns the whole (see src/sites.js). */
export function* build() {
  const coarse = far();
  yield;
  const b = new Build();
  structures(b, true);
  yield;
  lower(b);
  plaza(b);
  yield;
  field(b, true);
  boards(b, true);
  yield;
  deck(b, EAST_SIDE, EAST, true);
  yield;
  deck(b, WEST_SIDE, WESTD, true);
  suites(b, true);
  yield;
  deck(b, SOUTH_END, SOUTHD, true);
  yield;
  const near = b.m.arrays(CX, CZ);
  yield;
  return { origin: [CX, CZ], far: coarse, near, col: b.c.build(), signs: b.signs, ways: b.ways };
}
