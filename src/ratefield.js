// Rate Field (see src/sites.js), 333 W 35th: the ball park in the map's stead on the map's outline, home plate to the
// north-west and centre field to the south-east, the precast front with its arched windows, the two decks with the
// flat canopy over the top one, and the video board with pinwheels on it past centre field. One walks in from 35th
// Street to the field and up the aisles. No logos, no statues, no pictures used.
//
// Sources (text only): https://en.wikipedia.org/wiki/Rate_Field (arched windows of the front after the old Comiskey
// Park; 330 ft to left, 400 to centre, 335 to right; the wall 8 ft; the flat canopy about 20 ft above the upper
// seats; the exploding scoreboard). Unconfirmed, no source says: which way the field faces (read off the map's own
// field), every height of the stands, the colours, the pinwheels' number and look.
import { Build } from './wrigley.js';
import { S } from './city.worker.js';

const OX = -640, OZ = 6570;
const HX = -686, HZ = 6535; // home plate: the left field line runs east, the right field line south
const FT = 0.3048;
const WALL = [180, 144, 118], WALL2 = [204, 176, 150], BASE = [132, 108, 94], DARK = [48, 52, 60];
const CONC = [170, 166, 158], STEP = [192, 188, 178], SEAT = [30, 82, 62], STEEL = [52, 56, 62], RAIL = [198, 202, 206];
const GRASS = [78, 140, 56], GRASS2 = [92, 154, 64], DIRT = [178, 122, 80], CHALK = [242, 242, 234], PAD = [28, 66, 52];
const GOAL = [240, 200, 40], GLASS = [84, 112, 134];

const OUTLINE = [-633, 6462, -652, 6463, -682, 6465, -698, 6467, -710, 6471, -722, 6478, -734, 6490, -750, 6489, -742, 6495, -738, 6495, -746, 6512, -749, 6520, -750, 6536, -746, 6560, -754, 6561, -759, 6564, -749, 6602, -736, 6600, -729, 6622, -719, 6646, -726, 6650, -720, 6661, -713, 6658, -703, 6669, -692, 6677, -678, 6682, -665, 6680, -633, 6678, -625, 6678, -614, 6675, -597, 6671, -586, 6666, -576, 6660, -559, 6647, -547, 6632, -531, 6639, -528, 6633, -535, 6630, -524, 6606, -518, 6594, -522, 6592, -520, 6581, -527, 6580, -526, 6560, -516, 6555, -516, 6548, -525, 6548, -532, 6507, -539, 6496, -548, 6484, -558, 6476, -572, 6470, -608, 6464];

const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const gap = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const polar = (deg, r) => [HX + Math.cos(deg * Math.PI / 180) * r, HZ + Math.sin(deg * Math.PI / 180) * r];
// the outfield wall: metres from home along each bearing, 0 the left field line and 90 the right
const FENCE = [[0, 330 * FT], [22.5, 375 * FT], [45, 400 * FT], [67.5, 375 * FT], [90, 335 * FT]];

// the grandstand as pairs [front, back], from the right field pole round behind home to the left field pole
const DOORX = [-645, -637];
const GRAND = [
  [polar(90, 335 * FT), [-699, 6670]], [[-699, 6602], [-734, 6614]], [[-699, 6568], [-744, 6570]], [[-699, 6542], [-743, 6530]],
  [[-698, 6524], [-730, 6492]], [[-687, 6520], [-700, 6474]], [[-662, 6519], [-662, 6468]],
  [[DOORX[0], 6519], [DOORX[0], 6466]], [[DOORX[1], 6519], [DOORX[1], 6466]],
  [[-610, 6519], [-606, 6469]], [polar(0, 330 * FT), [-562, 6481]],
];
// the station at the west side of the way in, and the one at its east side
const gateW = (s) => Math.abs(s.F[0] - DOORX[0]) < 0.5, gateE = (s) => Math.abs(s.F[0] - DOORX[1]) < 0.5;
// the outfield seats: behind the fence from the left field pole round to the right
const BLEACH = [
  [polar(0, 330 * FT), [-540, 6512]], [polar(22.5, 375 * FT), [-531, 6560]], [polar(34, 392 * FT), [-532, 6598]],
  [polar(45, 400 * FT), [-552, 6630]], [polar(56, 392 * FT), [-578, 6652]], [polar(67.5, 375 * FT), [-614, 6668]],
  [polar(90, 335 * FT), [-699, 6670]],
];

// stations along a run of pairs: F the front, u towards the back, W the depth
function stations(pairs, step) {
  const out = [];
  for (let i = 0; i + 1 < pairs.length; i++) {
    const [f0, o0] = pairs[i], [f1, o1] = pairs[i + 1], n = step ? Math.max(1, Math.round(Math.max(gap(f0, f1), gap(o0, o1)) / step)) : 1;
    for (let k = i ? 1 : 0; k <= n; k++) {
      const F = mix(f0, f1, k / n), O = mix(o0, o1, k / n), W = gap(F, O);
      out.push({ F, W, u: [(O[0] - F[0]) / W, (O[1] - F[1]) / W] });
    }
  }
  return out;
}
// a point `d` of the way from the front to the back
const at = (s, d, y) => [s.F[0] + s.u[0] * s.W * d, y, s.F[1] + s.u[1] * s.W * d];
const xz = (p) => [p[0], p[2]];

// rows of seats between two stations, from depth d0 at y0 to d1 at y1
function rows(b, s, n, d0, d1, y0, y1, count, aisle) {
  for (let i = 0; i < count; i++) {
    const a = d0 + (d1 - d0) * i / count, c = d0 + (d1 - d0) * (i + 1) / count;
    const ya = y0 + (y1 - y0) * i / count, yc = y0 + (y1 - y0) * (i + 1) / count;
    b.floor(at(s, a, ya), at(n, a, ya), at(n, c, yc), at(s, c, yc), aisle ? STEP : CONC, 1);
    if (aisle) continue;
    const m = a + (c - a) * 0.45, y = ya + (yc - ya) * 0.45;
    b.both(at(s, m, y), at(n, m, y), at(n, m, y + 0.6), at(s, m, y + 0.6), SEAT);
  }
}

function grandstand(b, fine) {
  const G = stations(GRAND, fine ? 9 : 0);
  for (let i = 0; i + 1 < G.length; i++) {
    const s = G[i], n = G[i + 1], gate = gateW(s) && gateE(n), aisle = fine && i % 4 === 1;
    // the field wall, the lower seats, the walk at their back
    // an aisle runs down to the grass, and the field wall is open there: that is the way up
    const foot = aisle && !gate ? 0.14 : 1.2;
    if (foot > 1) b.both(at(s, 0.02, 0), at(n, 0.02, 0), at(n, 0.02, 1.3), at(s, 0.02, 1.3), PAD);
    else for (const e of [s, n]) b.both(at(e, 0.02, 0.14), at(e, 0.6, 10), at(e, 0.6, 10), at(e, 0.02, 1.3), PAD);
    if (!gate) {
      if (foot > 1) b.wall(xz(at(s, 0.02, 0)), xz(at(n, 0.02, 0)), 0, 1.2);
      if (fine) rows(b, s, n, 0.02, 0.6, foot, 10, 15, aisle);
      else b.floor(at(s, 0.02, 1.2), at(n, 0.02, 1.2), at(n, 0.6, 10), at(s, 0.6, 10), SEAT);
    }
    b.floor(at(s, 0.6, 10), at(n, 0.6, 10), at(n, 0.72, 10), at(s, 0.72, 10), CONC, 1);
    b.soffit(at(s, 0.45, 7), at(n, 0.45, 7), at(n, 0.72, 9.6), at(s, 0.72, 9.6));
    // the suites: a band of glass under the upper deck
    b.both(at(s, 0.66, 10), at(n, 0.66, 10), at(n, 0.66, 15.4), at(s, 0.66, 15.4), GLASS);
    if (fine) for (const y of [10, 12.7, 15.4]) b.bar(xz(at(s, 0.655, 0)), xz(at(n, 0.655, 0)), y, y + 0.4, 0.5, WALL2);
    // the upper deck, its underside and its front
    if (fine) rows(b, s, n, 0.45, 0.96, 17, 31, 17, aisle);
    else b.floor(at(s, 0.45, 17), at(n, 0.45, 17), at(n, 0.96, 31), at(s, 0.96, 31), SEAT);
    b.soffit(at(s, 0.45, 15.8), at(n, 0.45, 15.8), at(n, 0.96, 29.8), at(s, 0.96, 29.8));
    b.both(at(s, 0.45, 15.8), at(n, 0.45, 15.8), at(n, 0.45, 18), at(s, 0.45, 18), WALL2);
    b.both(at(s, 0.96, 10), at(n, 0.96, 10), at(n, 0.96, 33), at(s, 0.96, 33), BASE);
    // the flat canopy over the top rows, about 6 m up
    b.floor(at(s, 0.68, 36.6), at(n, 0.68, 36.6), at(n, 1, 36.6), at(s, 1, 36.6), STEEL);
    b.soffit(at(s, 0.68, 36.2), at(n, 0.68, 36.2), at(n, 1, 36.2), at(s, 1, 36.2), [96, 100, 108]);
    b.both(at(s, 0.68, 35.6), at(n, 0.68, 35.6), at(n, 0.68, 36.6), at(s, 0.68, 36.6), STEEL);
    if (fine) b.both(at(s, 0.96, 33), at(n, 0.96, 33), at(n, 0.96, 36.2), at(s, 0.96, 36.2), RAIL);
  }
  for (let i = 0; i < G.length; i++) {
    const s = G[i];
    if (fine && i % 2 === 0 && !gateW(s) && !gateE(s)) {
      const p = at(s, 0.95, 0), q = at(s, 0.7, 0);
      b.post(p[0], p[2], 10, 36.4, 0.2, STEEL);
      b.post(q[0], q[2], 0, 10, 0.3, STEEL);
      b.c.post(q[0], q[2], 0.3, 9);
    }
  }
  // the two ends of the decks
  for (const s of [G[0], G[G.length - 1]]) {
    for (const [a, c, y0, y1] of [[0.02, 0.6, 1.2, 10], [0.45, 0.96, 17, 31]]) {
      b.both(at(s, a, y0 === 17 ? 15.8 : 0), at(s, c, y0 === 17 ? 29.8 : 0), at(s, c, y1 + 1), at(s, a, y0 + 1), WALL);
    }
    b.wall(xz(at(s, 0.02, 0)), xz(at(s, 0.6, 0)), 0, 8);
  }
  // the way in under the seats
  if (!fine) return;
  const k = G.findIndex(gateW);
  for (const s of [G[k], G[k + 1]]) {
    for (let i = 0; i < 8; i++) {
      const a = 0.02 + 0.58 * i / 8, c = 0.02 + 0.58 * (i + 1) / 8, y0 = 1.2 + 8.8 * i / 8, y1 = 1.2 + 8.8 * (i + 1) / 8;
      b.both(at(s, a, 0), at(s, c, 0), at(s, c, y1), at(s, a, y0), DARK);
      b.wall(xz(at(s, a, 0)), xz(at(s, c, 0)), 0, y0 + 0.3);
    }
  }
}

function bleachers(b, fine) {
  const G = stations(BLEACH, fine ? 9 : 0);
  for (let i = 0; i + 1 < G.length; i++) {
    const s = G[i], n = G[i + 1];
    // the outfield wall and the track of dirt before it
    b.both(at(s, 0, 0), at(n, 0, 0), at(n, 0, 8 * FT), at(s, 0, 8 * FT), PAD);
    b.wall(xz(at(s, 0, 0)), xz(at(n, 0, 0)), 0, 8 * FT);
    b.bar(xz(at(s, 0, 0)), xz(at(n, 0, 0)), 8 * FT, 8 * FT + 0.12, 0.3, GOAL);
    const depth = 0.75;
    if (fine) rows(b, s, n, 0.08, depth, 2.6, 11, 13, i % 4 === 1);
    else b.floor(at(s, 0.08, 2.6), at(n, 0.08, 2.6), at(n, depth, 11), at(s, depth, 11), SEAT);
    b.floor(at(s, 0, 8 * FT), at(n, 0, 8 * FT), at(n, 0.08, 2.6), at(s, 0.08, 2.6), CONC, 1);
    b.floor(at(s, depth, 11), at(n, depth, 11), at(n, 0.98, 11), at(s, 0.98, 11), CONC, 1);
    b.both(at(s, depth, 0), at(n, depth, 0), at(n, depth, 11), at(s, depth, 11), BASE);
    b.wall(xz(at(s, depth, 0)), xz(at(n, depth, 0)), 0, 10);
  }
}

function field(b, fine) {
  const Y = (y) => (p) => [p[0], y, p[1]];
  // the whole floor of the park, fanned from the middle of the diamond
  const edge = [...stations(GRAND, 0).map((s) => [s.F[0], s.F[1]]), ...BLEACH.slice(1, -1).map((p) => p[0])];
  const mid = polar(45, 40);
  for (let i = 0; i < edge.length; i++) b.floor(Y(0.2)(mid), Y(0.2)(edge[i]), Y(0.2)(edge[(i + 1) % edge.length]), Y(0.2)(mid), DIRT);
  // grass of the outfield and of the infield, in wedges of two greens
  const fence = (deg) => { let i = 0; while (i + 2 < FENCE.length && deg > FENCE[i + 1][0]) i++; const [a, ra] = FENCE[i], [c, rc] = FENCE[i + 1]; return ra + (rc - ra) * (deg - a) / (c - a); };
  for (let i = 0; i < 18; i++) {
    const a = i * 5, c = a + 5, col = i & 1 ? GRASS : GRASS2;
    b.floor(Y(0.26)(polar(a, 47)), Y(0.26)(polar(a, fence(a) - 4)), Y(0.26)(polar(c, fence(c) - 4)), Y(0.26)(polar(c, 47)), col);
  }
  const B = 90 * FT;
  const box = (x0, z0, x1, z1, y, col) => b.floor([x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1], col);
  box(HX + 2.4, HZ + 2.4, HX + B - 2.4, HZ + B - 2.4, 0.26, GRASS);
  // the foul lines, the bases, the mound
  box(HX, HZ - 0.07, HX + 330 * FT, HZ + 0.07, 0.31, CHALK);
  box(HX - 0.07, HZ, HX + 0.07, HZ + 335 * FT, 0.31, CHALK);
  for (const [x, z] of [[B, 0], [B, B], [0, B]]) box(HX + x - 0.3, HZ + z - 0.3, HX + x + 0.3, HZ + z + 0.3, 0.34, CHALK);
  box(HX - 0.3, HZ - 0.3, HX + 0.3, HZ + 0.3, 0.34, CHALK);
  const mound = polar(45, 60.5 * FT);
  for (let i = 0; i < 14; i++) {
    const P = (k) => [mound[0] + Math.cos(k / 14 * Math.PI * 2) * 2.7, mound[1] + Math.sin(k / 14 * Math.PI * 2) * 2.7];
    b.floor([mound[0], 0.45, mound[1]], Y(0.32)(P(i)), Y(0.32)(P(i + 1)), [mound[0], 0.45, mound[1]], DIRT);
  }
  if (!fine) return;
  for (const p of [polar(0, 330 * FT), polar(90, 335 * FT)]) b.post(p[0], p[1], 0.14, 14, 0.12, GOAL);
}

// the video board past centre field, seven pinwheels along its top
function board(b, fine) {
  const c = polar(45, 143), u = [Math.SQRT1_2, -Math.SQRT1_2], n = [-Math.SQRT1_2, -Math.SQRT1_2];
  const P = (s, o = 0) => [c[0] + u[0] * s + n[0] * o, c[1] + u[1] * s + n[1] * o];
  b.bar(P(-22), P(22), 15, 33, 2.4, DARK);
  for (const s of [-18, -6, 6, 18]) { const p = P(s, -0.5); b.post(p[0], p[1], 0, 15, 0.6, STEEL); b.c.post(p[0], p[1], 0.6, 12); }
  if (!fine) return;
  b.signs.push({ c: [P(0, 1.3)[0], 24, P(0, 1.3)[1]], n, w: 34, h: 15, kind: 'video', bright: true, lines: ['CHICAGO'] });
  const HUE = [[220, 60, 50], [240, 190, 40], [60, 140, 220], [70, 170, 90]];
  b.lit(0.7, () => {
    for (let k = -3; k <= 3; k++) {
      const s = k * 6.6, y = 36.4 + (k % 2 ? 0 : 0.8), R = 2.6;
      const q = (a, r, o) => { const p = P(s + Math.cos(a) * r, o); return [p[0], y + Math.sin(a) * r, p[1]]; };
      for (let i = 0; i < 8; i++) {
        const a = i / 8 * Math.PI * 2;
        b.tri(q(0, 0, 0.3), q(a, R, 0.3), q(a + 0.55, R * 0.75, 0.3), HUE[(i + k + 3) % 4]);
        b.tri(q(a, R, 0.3), q(0, 0, 0.3), q(a + 0.55, R * 0.75, 0.3), HUE[(i + k + 3) % 4]);
      }
      const p = P(s, 0);
      b.post(p[0], p[1], 33, y, 0.15, STEEL);
    }
  });
}

// the front: a base, two rows of windows with the upper ones round-headed, a cornice
function front(b, fine) {
  let area = 0;
  const p = [];
  for (let i = 0; i < OUTLINE.length; i += 2) p.push([OUTLINE[i], OUTLINE[i + 1]]);
  for (let i = 0; i < p.length; i++) { const q = p[(i + 1) % p.length]; area += p[i][0] * q[1] - q[0] * p[i][1]; }
  const sign = area > 0 ? 1 : -1, H = 18;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], c = p[(i + 1) % p.length], l = gap(a, c), t = [(c[0] - a[0]) / l, (c[1] - a[1]) / l], o = [t[1] * sign, -t[0] * sign];
    const P = (s, y, d = 0) => [a[0] + t[0] * s + o[0] * d, y, a[1] + t[1] * s + o[1] * d];
    const panel = (s0, s1, y0, y1, col, d = 0) => b.both(P(s0, y0, d), P(s1, y0, d), P(s1, y1, d), P(s0, y1, d), col);
    const door = a[1] < 6466 && c[1] < 6466 && Math.min(a[0], c[0]) < DOORX[0] && Math.max(a[0], c[0]) > DOORX[1];
    const cuts = door ? DOORX.map((x) => (x - a[0]) / t[0]).sort((u, v) => u - v) : null;
    const pieces = door ? [[0, cuts[0], 0], [cuts[0], cuts[1], 5], [cuts[1], l, 0]] : [[0, l, 0]];
    for (const [s0, s1, y0] of pieces) {
      panel(s0, s1, y0, H, WALL);
      if (y0 === 0) { panel(s0, s1, 0, 3.4, BASE, 0.06); b.wall(xz(P(s0, 0)), xz(P(s1, 0)), 0, H); }
    }
    panel(0, l, 16.4, 17.2, WALL2, 0.2);
    panel(0, l, H, H + 0.8, WALL2, 0.12);
    if (!fine || l < 6) continue;
    const bays = Math.floor(l / 6), step = l / bays;
    for (let k = 0; k < bays; k++) {
      const m = step * (k + 0.5), h = Math.min(1.8, step * 0.32);
      if (door && m + h > cuts[0] - 0.5 && m - h < cuts[1] + 0.5) continue;
      panel(m - h, m + h, 4.6, 7.4, DARK, 0.08);
      panel(m - h - 0.3, m + h + 0.3, 8.6, 12.6, WALL2, 0.07);
      panel(m - h, m + h, 9, 12.6, GLASS, 0.11);
      for (let j = 0; j < 6; j++) for (const [r, col, d] of [[h + 0.3, WALL2, 0.07], [h, GLASS, 0.11]]) {
        const q = (v) => P(m - Math.cos(v / 6 * Math.PI) * r, 12.6 + Math.sin(v / 6 * Math.PI) * r, d);
        b.tri(P(m, 12.6, d), q(j), q(j + 1), col);
        b.tri(P(m, 12.6, d), q(j + 1), q(j), col);
      }
      panel(m - 0.07, m + 0.07, 9, 12.6 + h, WALL2, 0.14);
    }
  }
  const mid = (DOORX[0] + DOORX[1]) / 2;
  b.bar([DOORX[0] - 1, 6460.6], [DOORX[1] + 1, 6460.6], 5, 5.4, 3, DARK);
  if (fine) b.signs.push({ c: [mid, 6.6, 6458.9], n: [0, -1], w: 16, h: 2.2, kind: 'name', lines: ['RATE FIELD'] });
  // the paved walk before the door
  b.floor([-662, 0.15, 6448], [-620, 0.15, 6448], [-620, 0.15, 6462.5], [-662, 0.15, 6462.5], [190, 182, 170], 0, S.walk);
  b.floor([DOORX[0], 0.145, 6462], [DOORX[1], 0.145, 6462], [DOORX[1], 0.145, 6520], [DOORX[0], 0.145, 6520], CONC);
}

function parts(b, fine) {
  front(b, fine);
  field(b, fine);
  grandstand(b, fine);
  bleachers(b, fine);
  board(b, fine);
}

/** Yields between pieces of work; returns the whole (see src/sites.js). */
export function* build() {
  const f = new Build();
  parts(f, false);
  const far = f.m.arrays(OX, OZ);
  yield;
  const b = new Build();
  front(b, true);
  yield;
  field(b, true);
  board(b, true);
  yield;
  grandstand(b, true);
  yield;
  bleachers(b, true);
  yield;
  const near = b.m.arrays(OX, OZ);
  yield;
  return { origin: [OX, OZ], far, near, col: b.c.build(), signs: b.signs, ways: b.ways };
}
