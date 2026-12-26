// The streets round Wrigley Field (see src/sites.js): the rooftop grandstands on Sheffield and Waveland, the lawn of
// Gallagher Way with its screen, and the bars along Clark. All of it stands on or before the map's own buildings,
// which stay. Heights and faces are the map's. Names are plain ones: no business's name, logo or lettering.
//
// Sources (for what is where; no picture is used):
// - rooftop addresses, 3609-3643 N Sheffield (right field) and 1010-1050 W Waveland (left field), each a flat or
//   three-storey house with tiers of seats on top: https://en.wikipedia.org/wiki/Wrigley_Rooftops
// - Gallagher Way, the open lawn between the ballpark, Clark and the office building at 1101 W Waveland with its big
//   screen: https://stantec.com/en/projects/united-states-projects/-/1101-west-waveland-and-the-park-at-gallagher-way
//   and https://urbanland.uli.org/fall-meeting/uli-fall-meeting-2021-tour-play-ball-wrigley-fields-redevelopment-story
import { Build } from './wrigley.js';

const OX = -2450, OZ = -6550;

const STEEL = [58, 62, 66], DECK = [128, 120, 108], RAIL = [200, 196, 186], SEAT = [34, 96, 62], SEATB = [40, 62, 120];
const HOUSE = [156, 82, 62], TRIM = [226, 218, 196], GLASS = [52, 68, 86], ROOF = [78, 76, 74];
const STONE = [[196, 188, 170], [150, 74, 56], [176, 170, 160], [132, 66, 52]];
const LAWN = [84, 140, 58], LAWN2 = [98, 154, 66], PAVE = [182, 176, 164], WOOD = [128, 92, 60], LAMP = [255, 232, 170];
const AWNING = [[34, 66, 128], [160, 34, 40], [34, 104, 70], [40, 42, 46], [170, 110, 30]];

// houses with seats on top: [x0, z0, x1, z1] of the roof, its height, the way to the field
const ROOFTOPS = [
  // Sheffield, looking west. Each rectangle lies inside the map's outline of its house
  [-2334.1, -6620.2, -2325.1, -6612.4, 13.3, -1, 0], [-2334, -6607.7, -2322.5, -6600.4, 17.7, -1, 0],
  [-2333.5, -6598.4, -2322.6, -6592.9, 17.6, -1, 0], [-2333.3, -6555.5, -2322.7, -6549.7, 11.1, -1, 0],
  [-2336.3, -6543.5, -2324.7, -6533.8, 17.4, -1, 0], [-2336.1, -6533.5, -2324.4, -6524.3, 17.3, -1, 0],
  // Waveland, looking south
  [-2515.1, -6693.4, -2509.5, -6683.9, 10.5, 0, 1], [-2508.3, -6695.9, -2501.7, -6684.7, 9.5, 0, 1], [-2477.7, -6688.3, -2471.2, -6680.3, 12.6, 0, 1],
  [-2470.9, -6692.4, -2463.7, -6680.5, 13.1, 0, 1], [-2428.9, -6689.4, -2420.5, -6682.4, 9.8, 0, 1],
];
// bar fronts: the two ends of a wall on the street and, where the map names no business there, a plain name
const BARS = [
  [[-2510.9, -6454.8], [-2502.5, -6442], 'DRAFT HOUSE'],
  [[-2533, -6452.4], [-2523.2, -6435.7]],
  [[-2507.9, -6409.5], [-2496, -6390.4]],
  [[-2484.7, -6372], [-2471.9, -6350.6]],
  [[-2471.9, -6350.6], [-2464.5, -6338.3]],
  [[-2644.6, -6638.7], [-2640.5, -6631.6]],
  [[-2340.7, -6645], [-2340.7, -6658.6]],
];
// Gallagher Way, clockwise from its north-west corner
const LAWN_AT = [[-2590, -6605], [-2546, -6612], [-2546, -6534], [-2555, -6534]];
// the screen on the office building's south face
const SCREEN = { x: -2558.4, z: -6627.7, w: 13.4, y0: 5, y1: 12.4 };

// one house's tiers: seats rising away from the field, a rail, a bar under its own roof behind, a stair hood
function rooftop(b, [x0, z0, x1, z1, hi, fx, fz], k) {
  // u runs away from the field, v along the front
  const depth = fx ? x1 - x0 : z1 - z0, wide = fx ? z1 - z0 : x1 - x0;
  const front = fx ? (fx < 0 ? x0 : x1) : (fz > 0 ? z1 : z0);
  const P = (u, v) => (fx ? [front - fx * u, z0 + v] : [x0 + v, front - fz * u]);
  const Q = (u, v, y) => { const p = P(u, v); return [p[0], y, p[1]]; };
  const y = hi + 0.35, rows = 5, run = 1.1, rise = 0.42, start = 0.6, back = Math.min(depth - 0.4, start + rows * run);
  const seat = k % 3 === 2 ? SEATB : SEAT;
  // the steel deck on its own feet
  b.floor(Q(0, 0, y), Q(0, wide, y), Q(back, wide, y), Q(back, 0, y), DECK);
  for (const u of [0.15, back - 0.15]) {
    for (const v of [0.15, wide - 0.15]) { const p = P(u, v); b.post(p[0], p[1], hi - 0.1, y, 0.09, STEEL); }
  }
  b.bar(P(0, 0), P(0, wide), y - 0.25, y, 0.14, STEEL);
  for (let i = 0; i < rows; i++) {
    const u = start + i * run, h = y + i * rise;
    if (u + run > back + 0.01) break;
    // the step's face, its tread and the bench on it
    b.both(Q(u, 0.2, h), Q(u, wide - 0.2, h), Q(u, wide - 0.2, h + rise), Q(u, 0.2, h + rise), STEEL);
    b.floor(Q(u, 0.2, h + rise), Q(u, wide - 0.2, h + rise), Q(u + run, wide - 0.2, h + rise), Q(u + run, 0.2, h + rise), DECK);
    b.bar(P(u + 0.55, 0.5), P(u + 0.55, wide - 0.5), h + rise + 0.3, h + rise + 0.45, 0.35, seat);
    for (let v = 0.55; v < wide - 0.5; v += 1.2) b.both(Q(u + 0.72, v, h + rise + 0.45), Q(u + 0.72, v + 1, h + rise + 0.45), Q(u + 0.72, v + 1, h + rise + 0.82), Q(u + 0.72, v, h + rise + 0.82), seat);
  }
  // rails: along the front and up both sides
  const top = y + (rows - 1) * rise + 1.45;
  b.bar(P(0.1, 0), P(0.1, wide), y + 1, y + 1.08, 0.07, RAIL);
  for (let v = 0.1; v < wide; v += 1.6) { const p = P(0.1, v); b.post(p[0], p[1], y, y + 1, 0.03, RAIL); }
  for (const v of [0.05, wide - 0.05]) {
    b.both(Q(0.1, v, y + 1), Q(back, v, top), Q(back, v, top + 0.08), Q(0.1, v, y + 1.08), RAIL);
    for (let u = 1.2; u < back; u += 1.6) { const p = P(u, v); b.post(p[0], p[1], y, y + 1 + (top - y - 1) * u / back, 0.03, RAIL); }
  }
  // behind the top row: the club room with its window band and a sign that faces the park
  const u0 = back, u1 = Math.min(depth - 0.2, back + 4.5), y1 = y + 4.6;
  if (u1 - u0 > 1.2) {
    const c = [P(u0, 0.4), P(u0, wide - 0.4), P(u1, wide - 0.4), P(u1, 0.4)];
    for (let i = 0; i < 4; i++) {
      const p = c[i], q = c[(i + 1) % 4];
      b.both([p[0], y, p[1]], [q[0], y, q[1]], [q[0], y1, q[1]], [p[0], y1, p[1]], k % 2 ? HOUSE : TRIM);
    }
    b.both(Q(u0 - 0.05, 0.9, y + 2.5), Q(u0 - 0.05, wide - 0.9, y + 2.5), Q(u0 - 0.05, wide - 0.9, y + 3.8), Q(u0 - 0.05, 0.9, y + 3.8), GLASS);
    b.floor(Q(u0 - 0.9, 0.2, y1 + 0.12), Q(u0 - 0.9, wide - 0.2, y1 + 0.12), Q(u1, wide - 0.2, y1 + 0.12), Q(u1, 0.2, y1 + 0.12), ROOF);
    b.bar(P(u0 - 0.9, 0.2), P(u0 - 0.9, wide - 0.2), y1 - 0.02, y1 + 0.12, 0.08, STEEL);
    const s = P(u0 - 0.95, wide / 2);
    b.signs.push({ c: [s[0], y1 + 0.75, s[1]], n: [fx, fz], w: Math.min(wide - 1, 7), h: 1.1, kind: 'ticker', lines: ['ROOFTOP CLUB'] });
    b.bar(P(u0 - 0.88, wide / 2 - Math.min(wide - 1, 7) / 2), P(u0 - 0.88, wide / 2 + Math.min(wide - 1, 7) / 2), y1 + 0.15, y1 + 1.35, 0.08, STEEL);
  }
}

// the face the house turns to the street: one or two bay windows from the first floor up, under a heavy cornice
function bays(b, [x0, z0, x1, z1, hi, fx, fz], k) {
  const wide = fx ? z1 - z0 : x1 - x0, stone = STONE[k % STONE.length];
  const front = fx ? (fx < 0 ? x0 : x1) : (fz > 0 ? z1 : z0);
  // v along the face, out into the street
  const P = (v, out) => (fx ? [front + fx * out, z0 + v] : [x0 + v, front + fz * out]);
  const Q = (v, out, y) => { const p = P(v, out); return [p[0], y, p[1]]; };
  const y0 = 3.3, y1 = hi - 0.5;
  for (const c of wide > 13 ? [wide * 0.27, wide * 0.73] : [wide / 2]) {
    const shape = [[c - 1.7, 0.02], [c - 1.05, 0.75], [c + 1.05, 0.75], [c + 1.7, 0.02]];
    for (let i = 0; i < 3; i++) {
      const [v0, o0] = shape[i], [v1, o1] = shape[i + 1];
      b.both(Q(v0, o0, y0), Q(v1, o1, y0), Q(v1, o1, y1), Q(v0, o0, y1), stone);
      // a window a floor on each of the three sides, a finger proud of the wall
      const at = (t, y) => Q(v0 + (v1 - v0) * t, o0 + (o1 - o0) * t + 0.03, y);
      for (let y = y0 + 0.9; y + 1.6 < y1; y += 3.2) {
        b.both(at(0.18, y), at(0.82, y), at(0.82, y + 1.6), at(0.18, y + 1.6), GLASS);
        b.both(at(0.12, y - 0.14), at(0.88, y - 0.14), at(0.88, y), at(0.12, y), TRIM);
      }
    }
    for (const [y, col] of [[y0, STEEL], [y1, ROOF]]) b.both(Q(shape[0][0], 0.02, y), Q(shape[1][0], 0.75, y), Q(shape[2][0], 0.75, y), Q(shape[3][0], 0.02, y), col);
  }
  b.bar(P(0.1, 0.15), P(wide - 0.1, 0.15), hi - 0.5, hi + 0.05, 0.4, TRIM);
}

// a bar's front: a striped awning above whatever the wall already says, lamps on arms, a name if it has none
function bar(b, [p, q, name], k) {
  const L = Math.hypot(q[0] - p[0], q[1] - p[1]), t = [(q[0] - p[0]) / L, (q[1] - p[1]) / L];
  // out of the wall, towards its street: Sheffield, or Clark, which runs north-west to south-east
  const street = p[0] > -2400 ? -2350 : -2568 + (p[1] + 6530) * 0.6;
  let n = [-t[1], t[0]];
  if (n[0] > 0 !== street > p[0]) n = [t[1], -t[0]];
  const Q = (a, out, y) => [p[0] + t[0] * a + n[0] * out, y, p[1] + t[1] * a + n[1] * out];
  const col = AWNING[k % AWNING.length];
  const m = Math.max(2, Math.round((L - 0.8) / 0.9)), step = (L - 0.8) / m;
  for (let i = 0; i < m; i++) {
    const a = 0.4 + i * step, c = i % 2 ? TRIM : col;
    b.both(Q(a, 0.05, 4.55), Q(a + step, 0.05, 4.55), Q(a + step, 1.15, 4.1), Q(a, 1.15, 4.1), c);
    b.both(Q(a, 1.15, 4.1), Q(a + step, 1.15, 4.1), Q(a + step, 1.15, 3.9), Q(a, 1.15, 3.9), c);
  }
  const w = name ? Math.min(L - 1.2, 7.5) : 0, mid = L / 2;
  if (name) {
    b.both(Q(mid - w / 2 - 0.15, 0.1, 4.6), Q(mid + w / 2 + 0.15, 0.1, 4.6), Q(mid + w / 2 + 0.15, 0.1, 5.8), Q(mid - w / 2 - 0.15, 0.1, 5.8), col);
    const s = Q(mid, 0.14, 5.2);
    b.signs.push({ c: s, n, w, h: 1, kind: 'ticker', lines: [name] });
  }
  for (let a = 0.8; a < L - 0.5; a += 2.4) {
    if (name && Math.abs(a - mid) < w / 2 + 0.3) continue;
    b.both(Q(a, 0.05, 5.85), Q(a + 0.05, 0.05, 5.85), Q(a + 0.05, 0.6, 5.85), Q(a, 0.6, 5.85), STEEL);
    b.both(Q(a - 0.12, 0.6, 5.62), Q(a + 0.17, 0.6, 5.62), Q(a + 0.17, 0.6, 5.86), Q(a - 0.12, 0.6, 5.86), LAMP);
  }
}

// Gallagher Way: a paved walk round a mown lawn, strings of lamps across it, benches, and the big screen
function lawn(b) {
  const [a, c, d, e] = LAWN_AT, mid = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
  // the same four corners drawn in: u across, v down
  const P = (u, v, y) => { const p = mid(mid(a, c, u), mid(e, d, u), v); return [p[0], y, p[1]]; };
  b.floor(P(0, 0, 0.132), P(1, 0, 0.132), P(1, 1, 0.132), P(0, 1, 0.132), PAVE);
  for (let i = 0; i < 10; i++) {
    const v0 = 0.05 + i * 0.09;
    b.floor(P(0.1, v0, 0.146), P(0.86, v0, 0.146), P(0.86, v0 + 0.09, 0.146), P(0.1, v0 + 0.09, 0.146), i % 2 ? LAWN : LAWN2);
  }
  const post = (u, v, h) => { const p = P(u, v, 0); b.post(p[0], p[2], 0, h, 0.09, STEEL); b.c.post(p[0], p[2], 0.12, h); return p; };
  for (const v of [0.12, 0.38, 0.64, 0.9]) {
    post(0.05, v, 5.2);
    post(0.92, v, 5.2);
    for (let i = 0; i < 16; i++) {
      const u = 0.05 + 0.87 * i / 15, sag = 5.1 - Math.sin(Math.PI * i / 15) * 0.7, p = P(u, v, sag);
      b.bar([p[0] - 0.09, p[2]], [p[0] + 0.09, p[2]], sag - 0.16, sag, 0.18, LAMP);
    }
  }
  // wire and lamps
  for (const v of [0.12, 0.38, 0.64, 0.9]) {
    for (let i = 0; i < 15; i++) {
      const at = (j) => P(0.05 + 0.87 * j / 15, v, 5.1 - Math.sin(Math.PI * j / 15) * 0.7);
      const p = at(i), q = at(i + 1);
      b.both(p, q, [q[0], q[1] + 0.03, q[2]], [p[0], p[1] + 0.03, p[2]], STEEL);
    }
  }
  // benches along both sides, facing in: the sitter looks along (-sin yaw, -cos yaw), as city.js has it
  for (const v of [0.22, 0.5, 0.76]) {
    for (const [u, yaw] of [[0.04, -Math.PI / 2], [0.93, Math.PI / 2]]) {
      const [x, , z] = P(u, v, 0), fx = -Math.sin(yaw), fz = -Math.cos(yaw), ax = -fz, az = fx;
      const at = (along, out) => [x + ax * along + fx * out, z + az * along + fz * out];
      b.bar(at(-0.9, 0.04), at(0.9, 0.04), 0.55, 0.6, 0.4, WOOD);
      for (const y of [0.78, 0.98]) b.bar(at(-0.9, -0.22), at(0.9, -0.22), y, y + 0.15, 0.05, WOOD);
      for (const k of [-0.8, 0.8]) for (const [o, h] of [[0.18, 0.55], [-0.22, 1.13]]) { const p = at(k, o); b.post(p[0], p[1], 0.12, h, 0.035, STEEL); }
      b.wall(at(-0.9, 0), at(0.9, 0), 0.12, 0.6);
      b.seats.push(x, z, yaw);
    }
  }
  const { x, z, w, y0, y1 } = SCREEN;
  b.bar([x - w / 2 - 0.3, z + 0.15], [x + w / 2 + 0.3, z + 0.15], y0 - 0.3, y1 + 0.3, 0.2, STEEL);
  b.signs.push({ c: [x, (y0 + y1) / 2, z + 0.28], n: [0, 1], w, h: y1 - y0, kind: 'video', lines: [] });
}

// from far off: the decks and the club rooms as two slabs a house, the lawn as one
function far() {
  const b = new Build();
  ROOFTOPS.forEach(([x0, z0, x1, z1, hi, fx, fz], k) => {
    const depth = fx ? x1 - x0 : z1 - z0, back = Math.min(depth - 0.4, 6.1);
    const front = fx ? (fx < 0 ? x0 : x1) : (fz > 0 ? z1 : z0);
    const P = (u, v) => (fx ? [front - fx * u, z0 + v] : [x0 + v, front - fz * u]);
    const wide = fx ? z1 - z0 : x1 - x0, y = hi + 0.35;
    const Q = (u, v, h) => { const p = P(u, v); return [p[0], h, p[1]]; };
    b.both(Q(0.6, 0, y), Q(0.6, wide, y), Q(back, wide, y + 2.1), Q(back, 0, y + 2.1), k % 3 === 2 ? SEATB : SEAT);
    b.bar(P(back + 2, 0.4), P(back + 2, wide - 0.4), y, y + 4.7, 4, k % 2 ? HOUSE : TRIM);
  });
  const [a, c, d, e] = LAWN_AT;
  b.floor([a[0], 0.3, a[1]], [c[0], 0.3, c[1]], [d[0], 0.3, d[1]], [e[0], 0.3, e[1]], LAWN);
  return b.m.arrays(OX, OZ);
}

/** Yields between pieces of work; returns the whole (see src/sites.js). */
export function* build() {
  const coarse = far();
  yield;
  const b = new Build();
  b.seats = [];
  ROOFTOPS.forEach((r, k) => { rooftop(b, r, k); bays(b, r, k); });
  yield;
  BARS.forEach((r, k) => bar(b, r, k));
  lawn(b);
  yield;
  return { origin: [OX, OZ], far: coarse, near: b.m.arrays(OX, OZ), col: b.c.build(), signs: b.signs, ways: b.ways, seats: b.seats };
}
