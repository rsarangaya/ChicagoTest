// Wrigley Field (see src/sites.js). Metres, x east, z south. The field is the map's own: plate in the south-west
// corner, centre field to the north-east, 355 ft to left (north), 400 ft to centre, 353 ft to right (east).
// Pictures were looked at for reference only; none is used here.
import { Mesh, ColBuilder, S } from './city.worker.js';

const OX = -2450, OZ = -6570;
const BRIDGE = -6607; // z of the bridge from the upper-deck ramp
const WALK = 0.125, CROSS = 4.9, UPPER0 = 8.6, UPPER1 = 13, AT = 0.45; // m
// depths from the field wall towards the street, in the grandstand
const LOW0 = 2.2, LOW1 = 22, CROSS1 = 25, INNER = 14, STAIR1 = 36, UP0 = 20, UP1 = 34, BACK = 37;

const CREAM = [228, 220, 196], STEEL = [236, 232, 216], TRIM = [46, 94, 69], SEAT = [34, 86, 60], SEATTOP = [52, 112, 80];
const CONCRETE = [176, 170, 158], SOFFIT = [120, 116, 108], BRICK = [150, 78, 58], IVY = [66, 118, 46], IVY2 = [76, 130, 50];
const GRASS = [78, 138, 56], GRASS2 = [94, 156, 66], DIRT = [176, 118, 76], CHALK = [240, 240, 232], PAD = [34, 72, 52];
const AISLE = [88, 112, 90], IVY3 = [58, 106, 42], NUMBER_AT = [-4, 17, 39, 61, 82], DOOR_AT = [8, 29, 70]; // bearings from the plate
const BOARD = [28, 70, 52], DARK = [38, 42, 46], ROOF = [92, 100, 96], LAMP = [236, 236, 220], YELLOW = [240, 200, 40];

// the map's own field: warning track outside and in, infield dirt and the grass inside it
const TRACK_OUT = [-2366, -6557, -2396, -6554, -2452, -6532, -2481, -6532, -2484, -6535, -2485, -6579, -2482, -6614, -2485, -6652, -2457, -6652, -2453, -6650, -2404, -6643, -2393, -6639, -2387, -6635, -2381, -6628, -2378, -6622, -2376, -6613, -2372, -6584, -2371, -6582, -2367, -6580, -2367, -6578];
const TRACK_IN = [-2389, -6626, -2394, -6631, -2401, -6635, -2409, -6638, -2453, -6643, -2456, -6645, -2475, -6646, -2477, -6645, -2479, -6641, -2478, -6622, -2481, -6581, -2480, -6541, -2480, -6539, -2476, -6536, -2474, -6536, -2453, -6536, -2395, -6558, -2376, -6561, -2374, -6564, -2376, -6575, -2378, -6580, -2382, -6613, -2385, -6619];
const DIRT_OUT = [-2467, -6543, -2469, -6541, -2472, -6540, -2475, -6541, -2476.5, -6545, -2474, -6548, -2478, -6581, -2469, -6585, -2461, -6587, -2450, -6585, -2442, -6581, -2436, -6574, -2432, -6566, -2432, -6557, -2434, -6547, -2451, -6544, -2451, -6545];
const DIRT_IN = [-2471, -6571, -2472, -6570, -2474, -6568, -2472, -6549, -2468, -6548, -2467, -6545, -2448, -6547, -2448, -6549, -2445, -6551, -2447, -6570, -2453, -6574];

// front of the stands and outer wall, in pairs: Addison, the gate corner and Clark, from left field round to right
const GRAND = [
  [[-2485, -6646], [-2541, -6649]], [[-2483, -6614], [-2539, -6614]], [[-2485, -6579], [-2539, -6579]],
  [[-2484, -6548], [-2539, -6545]], [[-2483, -6537], [-2531, -6511]], [[-2481, -6532], [-2516, -6492]],
  [[-2473, -6532], [-2499, -6483]], [[-2452, -6532], [-2470, -6479]], [[-2424, -6543], [-2440, -6479]],
  [[-2396, -6554], [-2405, -6480]], [[-2368, -6557], [-2366, -6481]],
];
// outfield wall and the street side of the bleachers
const BLEACH = [
  [[-2485, -6652], [-2485, -6661]], [[-2457, -6652], [-2456, -6661.5]], [[-2430, -6648], [-2430, -6662]],
  [[-2404, -6643], [-2404, -6662.5]], [[-2393, -6639], [-2378, -6662]], [[-2381, -6628], [-2362, -6655]],
  [[-2376, -6613], [-2356.5, -6628]], [[-2372, -6584], [-2356.5, -6588]], [[-2366, -6557], [-2356.5, -6560]],
];
export const GATES = { main: [-2516, -6492], bleacher: null };

const mid = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const gap = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

// stations along a run of pairs, about `step` apart: { F, u (towards the street), W, t (along) }
function stations(pairs, step) {
  const out = [];
  for (let i = 0; i + 1 < pairs.length; i++) {
    const [f0, o0] = pairs[i], [f1, o1] = pairs[i + 1], n = Math.max(1, Math.round(Math.max(gap(f0, f1), gap(o0, o1)) / step));
    for (let k = i ? 1 : 0; k <= n; k++) out.push(station(mid(f0, f1, k / n), mid(o0, o1, k / n)));
  }
  return out;
}
function station(F, O) {
  const W = gap(F, O);
  return { F, O, W, u: [(O[0] - F[0]) / W, (O[1] - F[1]) / W] };
}
const at = (s, d, y) => [s.F[0] + s.u[0] * d, y, s.F[1] + s.u[1] * d];
const between = (a, b, t) => station(mid(a.F, b.F, t), mid(a.O, b.O, t));
const nearest = (list, p) => list.reduce((best, s, i) => (gap(s.O, p) < gap(list[best].O, p) ? i : best), 0);

// ------------------------------------------------------------ shapes
export class Build {
  constructor() { this.m = new Mesh(); this.c = new ColBuilder(); this.signs = []; this.ways = { stairs: [], aisles: [], bleacher: null }; }
  // triangle seen from the side its corners run counterclockwise
  tri(a, b, c, col, st = S.plain) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-9) return;
    nx /= l; ny /= l; nz /= l;
    const m = this.m, k = m.vert(a[0], a[1], a[2], nx, ny, nz, a[0], a[2], col[0], col[1], col[2], st);
    m.vert(b[0], b[1], b[2], nx, ny, nz, b[0], b[2], col[0], col[1], col[2], st);
    m.vert(c[0], c[1], c[2], nx, ny, nz, c[0], c[2], col[0], col[1], col[2], st);
    m.ix.push(k, k + 1, k + 2);
  }
  // what `draw` adds is lit from inside: `share` of its own colour is given off (materials.js)
  lit(share, draw) {
    const m = this.m, from = m.count;
    draw();
    for (let i = from; i < m.count; i++) { m.t[i * 4 + 3] = S.lit; m.uv[i * 2] = share; }
  }
  quad(a, b, c, d, col, st) { this.tri(a, b, c, col, st); this.tri(a, c, d, col, st); }
  both(a, b, c, d, col, st) { this.quad(a, b, c, d, col, st); this.quad(d, c, b, a, col, st); }
  // a quad seen from above, whatever order it is given in; walk: also a floor
  floor(a, b, c, d, col, walk = 0, st = S.plain) {
    for (const [p, q, r] of [[a, b, c], [a, c, d]]) {
      const up = (q[2] - p[2]) * (r[0] - p[0]) - (q[0] - p[0]) * (r[2] - p[2]);
      const [x, y] = up > 0 ? [q, r] : [r, q];
      this.tri(p, x, y, col, st);
      if (walk) this.c.tri(...p, ...x, ...y, walk);
    }
  }
  // triangles that only rays meet: they face down, so nobody stands on them and the camera stays on its side
  lid(a, b, c, d) {
    for (const [p, q, r] of [[a, b, c], [a, c, d]]) {
      const up = (q[2] - p[2]) * (r[0] - p[0]) - (q[0] - p[0]) * (r[2] - p[2]);
      const [x, y] = up > 0 ? [r, q] : [q, r];
      this.c.tri(...p, ...x, ...y);
    }
  }
  soffit(a, b, c, d, col = SOFFIT) { this.lit(0.6, () => this.quad(...down(a, b, c, d), col)); this.lid(a, b, c, d); }
  // a box standing on the line a -> b (x, z), `w` thick
  bar(a, b, y0, y1, w, col) {
    const l = gap(a, b) || 1, nx = -(b[1] - a[1]) / l * w / 2, nz = (b[0] - a[0]) / l * w / 2;
    const p = [[a[0] + nx, a[1] + nz], [b[0] + nx, b[1] + nz], [b[0] - nx, b[1] - nz], [a[0] - nx, a[1] - nz]];
    for (let i = 0; i < 4; i++) {
      const q = p[i], r = p[(i + 1) % 4];
      this.quad([q[0], y0, q[1]], [r[0], y0, r[1]], [r[0], y1, r[1]], [q[0], y1, q[1]], col);
    }
    this.floor([p[0][0], y1, p[0][1]], [p[1][0], y1, p[1][1]], [p[2][0], y1, p[2][1]], [p[3][0], y1, p[3][1]], col);
    this.quad(...down([p[0][0], y0, p[0][1]], [p[1][0], y0, p[1][1]], [p[2][0], y0, p[2][1]], [p[3][0], y0, p[3][1]]), col);
  }
  post(x, z, y0, y1, half, col) { this.bar([x - half, z], [x + half, z], y0, y1, half * 2, col); }
  wall(a, b, y0, y1) { if (gap(a, b) > 0.05) this.c.wall(a[0], a[1], b[0], b[1], y0, y1); }
  // a wall along a station from depth d0 to d1 whose foot and head follow y(d), cut into short pieces
  cross(s, d0, d1, y0, y1) {
    const n = Math.max(1, Math.ceil(Math.abs(d1 - d0) / 3));
    for (let i = 0; i < n; i++) {
      const a = d0 + (d1 - d0) * i / n, b = d0 + (d1 - d0) * (i + 1) / n, p = at(s, a, 0), q = at(s, b, 0);
      this.wall([p[0], p[2]], [q[0], q[2]], Math.min(y0(a), y0(b)), Math.max(y1(a), y1(b)));
    }
  }
}
const xz = (p) => [p[0], p[2]];

// one opening at street height between p and q of a wall, on the side away from the park
function opening(b, p, q, kind) {
  const l = gap(p, q), t = [(q[0] - p[0]) / l, (q[1] - p[1]) / l];
  let o = [-t[1], t[0]];
  if (((p[0] + q[0]) / 2 + 2450) * o[0] + ((p[1] + q[1]) / 2 + 6570) * o[1] < 0) o = [t[1], -t[0]];
  const P = (along, y, out = 0.05) => [p[0] + t[0] * along + o[0] * out, y, p[1] + t[1] * along + o[1] * out];
  const panel = (a0, a1, y0, y1, col, out) => b.both(P(a0, y0, out), P(a1, y0, out), P(a1, y1, out), P(a0, y1, out), col);
  if (kind === 0) { // an iron gate before a dark way in
    panel(0, l, 0.05, 3.1, DARK, 0.05);
    for (let a = 0.2; a < l; a += 0.36) panel(a - 0.035, a + 0.035, 0.05, 3.1, TRIM, 0.11);
    for (const y of [1.2, 2.5]) panel(0, l, y, y + 0.08, TRIM, 0.13);
    panel(-0.15, l + 0.15, 3.1, 3.4, CREAM, 0.13);
  } else if (kind === 1) { // a roller shutter
    panel(0, l, 0.05, 2.9, [128, 140, 132], 0.05);
    for (let y = 0.3; y < 2.8; y += 0.28) panel(0, l, y, y + 0.05, [88, 100, 94], 0.08);
    panel(-0.1, l + 0.1, 2.9, 3.25, TRIM, 0.12);
  } else { // ticket windows under a green awning
    for (const c of [l * 0.27, l * 0.73]) {
      panel(c - 0.6, c + 0.6, 1, 2.35, CREAM, 0.05);
      panel(c - 0.45, c + 0.45, 1.15, 2.2, DARK, 0.08);
      panel(c - 0.6, c + 0.6, 0.95, 1.08, STEEL, 0.14);
    }
    b.both(P(0, 2.95, 0.05), P(l, 2.95, 0.05), P(l, 2.55, 0.8), P(0, 2.55, 0.8), TRIM);
  }
}
const lowY = (d) => WALK + Math.max(0, Math.min(1, (d - LOW0) / (LOW1 - LOW0))) * (CROSS - WALK);
const upY = (d) => UPPER0 + Math.max(0, Math.min(1, (d - UP0) / (UP1 - UP0))) * (UPPER1 - UPPER0);
const stairY = (d) => CROSS + (WALK - CROSS) * Math.max(0, Math.min(1, (d - CROSS1) / (STAIR1 - CROSS1)));

// ------------------------------------------------------------ the grandstand
function* grandstand(b) {
  let G = stations(GRAND, 6);
  // the stairs from the concourse up to the cross aisle are one station segment each, 3.6 m wide at the top
  const stairs = [];
  for (const p of [GATES.main, [-2539, -6572], [-2430, -6479]]) {
    const i = Math.min(G.length - 2, nearest(G, p)), s = G[i], n = G[i + 1];
    const half = Math.min(0.45, 1.9 / gap(xz(at(s, CROSS1, 0)), xz(at(n, CROSS1, 0))));
    const a = between(s, n, 0.5 - half), c = between(s, n, 0.5 + half);
    G.splice(i + 1, 0, a, c);
    stairs.push(a);
    b.ways.stairs.push(between(a, c, 0.5));
  }
  const west = (s) => s.F[0] < -2478 && s.F[1] < -6540; // the Clark side, where the ramp to the upper deck stands
  const rampRoom = (s) => west(s) && s.F[1] < -6588;

  for (let i = 0; i + 1 < G.length; i++) {
    const s = G[i], n = G[i + 1], stair = stairs.includes(s);
    // concourse floor and the walk along the field wall
    b.floor(at(s, 0, WALK), at(n, 0, WALK), at(n, LOW0, WALK), at(s, LOW0, WALK), CONCRETE, 1);
    b.lit(0.2, () => b.floor(at(s, INNER, WALK), at(n, INNER, WALK), at(n, n.W, WALK), at(s, s.W, WALK), CONCRETE, 1));
    // lower bowl, its underside, the cross aisle
    b.floor(at(s, LOW0, WALK), at(n, LOW0, WALK), at(n, LOW1, CROSS), at(s, LOW1, CROSS), CONCRETE, 1);
    b.soffit(at(s, INNER, lowY(INNER) - 0.3), at(n, INNER, lowY(INNER) - 0.3), at(n, LOW1, CROSS - 0.3), at(s, LOW1, CROSS - 0.3));
    b.floor(at(s, LOW1, CROSS), at(n, LOW1, CROSS), at(n, CROSS1, CROSS), at(s, CROSS1, CROSS), CONCRETE, 1);
    b.soffit(at(s, LOW1, CROSS - 0.3), at(n, LOW1, CROSS - 0.3), at(n, CROSS1, CROSS - 0.3), at(s, CROSS1, CROSS - 0.3));
    b.both(at(s, INNER, WALK), at(n, INNER, WALK), at(n, INNER, lowY(INNER) - 0.3), at(s, INNER, lowY(INNER) - 0.3), BRICK);
    b.wall(xz(at(s, INNER, 0)), xz(at(n, INNER, 0)), 0, lowY(INNER) - 0.3);
    if (stair) {
      b.floor(at(s, CROSS1, CROSS), at(n, CROSS1, CROSS), at(n, STAIR1, WALK), at(s, STAIR1, WALK), [196, 190, 178], 1);
      for (let d = CROSS1; d < STAIR1 - 0.4; d += 0.55) b.bar(xz(at(s, d, 0)), xz(at(n, d, 0)), stairY(d) - 0.02, stairY(d) + 0.03, 0.12, TRIM);
      for (const e of [s, n]) {
        b.cross(e, CROSS1, STAIR1, () => 0, (d) => stairY(d) + 1);
        b.both(at(e, CROSS1, WALK), at(e, STAIR1, WALK), at(e, STAIR1, WALK + 1), at(e, CROSS1, CROSS + 1), CREAM);
      }
      b.wall(xz(at(s, CROSS1, 0)), xz(at(n, CROSS1, 0)), 0, CROSS - 0.35);
      b.both(at(s, CROSS1, WALK), at(n, CROSS1, WALK), at(n, CROSS1, CROSS - 0.35), at(s, CROSS1, CROSS - 0.35), CREAM);
    } else {
      // the rail at the back of the cross aisle
      b.wall(xz(at(s, CROSS1, 0)), xz(at(n, CROSS1, 0)), CROSS - 0.1, CROSS + 1.1);
      b.bar(xz(at(s, CROSS1, 0)), xz(at(n, CROSS1, 0)), CROSS + 1, CROSS + 1.1, 0.1, TRIM);
      b.bar(xz(at(s, CROSS1, 0)), xz(at(n, CROSS1, 0)), CROSS - 0.3, CROSS + 0.12, 0.16, CREAM);
    }
    // upper deck: floor, front fascia, underside, top walk and its rails
    b.lit(0.15, () => b.floor(at(s, UP0, UPPER0), at(n, UP0, UPPER0), at(n, UP1, UPPER1), at(s, UP1, UPPER1), CONCRETE, 1));
    b.lit(0.15, () => b.floor(at(s, UP1, UPPER1), at(n, UP1, UPPER1), at(n, BACK, UPPER1), at(s, BACK, UPPER1), CONCRETE, 1));
    b.soffit(at(s, UP0, UPPER0 - 0.4), at(n, UP0, UPPER0 - 0.4), at(n, UP1, UPPER1 - 0.4), at(s, UP1, UPPER1 - 0.4));
    b.soffit(at(s, UP1, UPPER1 - 0.4), at(n, UP1, UPPER1 - 0.4), at(n, BACK, UPPER1 - 0.4), at(s, BACK, UPPER1 - 0.4));
    b.both(at(s, UP0, UPPER0 - 0.5), at(n, UP0, UPPER0 - 0.5), at(n, UP0, UPPER0 + 0.5), at(s, UP0, UPPER0 + 0.5), TRIM);
    b.wall(xz(at(s, UP0, 0)), xz(at(n, UP0, 0)), UPPER0 - 0.2, UPPER0 + 1.1);
    b.bar(xz(at(s, UP0, 0)), xz(at(n, UP0, 0)), UPPER0 + 1, UPPER0 + 1.1, 0.08, STEEL);
    // the back rail, left open where the bridge from the ramp comes in
    const p = xz(at(s, BACK, 0)), q = xz(at(n, BACK, 0));
    const rail = (t0, t1) => {
      if (t1 - t0 < 0.02) return;
      b.wall(mid(p, q, t0), mid(p, q, t1), UPPER1 - 0.3, UPPER1 + 1.1);
      b.bar(mid(p, q, t0), mid(p, q, t1), UPPER1 + 1, UPPER1 + 1.1, 0.1, TRIM);
    };
    if (!west(s) && !west(n)) rail(0, 1);
    else {
      const t = [BRIDGE - 0.1, BRIDGE + 5.1].map((z) => Math.max(0, Math.min(1, (z - p[1]) / (q[1] - p[1] || 1e-6)))).sort((u, v) => u - v);
      rail(0, t[0]);
      rail(t[1], 1);
    }
    // the roof over the upper seats, leaning up towards the street
    b.floor(at(s, 23, 16.2), at(n, 23, 16.2), at(n, 39, 17.8), at(s, 39, 17.8), ROOF);
    b.soffit(at(s, 23, 16), at(n, 23, 16), at(n, 39, 17.6), at(s, 39, 17.6));
    b.both(at(s, 23, 15.7), at(n, 23, 15.7), at(n, 23, 16.25), at(s, 23, 16.25), TRIM);
    // the floor above the concourse, between the upper deck and the street
    if (!rampRoom(s) && !rampRoom(n) && s.W > BACK + 2) {
      b.floor(at(s, BACK, 6.5), at(n, BACK, 6.5), at(n, n.W, 6.5), at(s, s.W, 6.5), ROOF);
      // ducts and hatches, so that the flat roof does not read as one slab
      if (i % 2 === 0) b.bar(xz(at(s, BACK + 3, 0)), xz(at(s, Math.max(BACK + 4, s.W - 3), 0)), 6.5, 6.9, 0.5, TRIM);
      b.soffit(at(s, BACK, 6.2), at(n, BACK, 6.2), at(n, n.W, 6.2), at(s, s.W, 6.2));
    }
    if (i % 3 === 2) yield;
  }
  // columns: under the deck at its front, through the cross aisle's edge, and along the back for the roof
  for (let i = 1; i < G.length - 1; i += 2) {
    const s = G[i];
    if (stairs.includes(s) || stairs.includes(G[i - 1])) continue;
    const p = at(s, CROSS1 - 0.2, 0), q = at(s, BACK - 0.3, 0);
    b.post(p[0], p[2], CROSS, 16.1, 0.11, TRIM);
    b.post(p[0], p[2], 0, CROSS, 0.16, STEEL);
    b.post(q[0], q[2], UPPER1, 17.5, 0.12, TRIM);
    b.post(q[0], q[2], 0, UPPER1, 0.2, STEEL);
    b.c.post(p[0], p[2], 0.16, CROSS + 2);
    b.c.post(q[0], q[2], 0.2, 6);
  }
  // the two ends: walls under the seats, rails on the edges
  for (const s of [G[0], G[G.length - 1]]) {
    b.cross(s, LOW0, CROSS1, () => 0, (d) => lowY(d) - 0.35);
    b.cross(s, LOW0, CROSS1, (d) => lowY(d) - 0.15, (d) => lowY(d) + 1.1);
    b.cross(s, UP0, BACK, (d) => upY(d) - 0.3, (d) => upY(d) + 1.1);
    for (let d = LOW0; d < CROSS1 - 0.1; d += 3.8) b.both(at(s, d, 0), at(s, Math.min(CROSS1, d + 3.8), 0), at(s, Math.min(CROSS1, d + 3.8), lowY(d + 3.8) + 0.9), at(s, d, lowY(d) + 0.9), CREAM);
    b.both(at(s, UP0, UPPER0 - 0.4), at(s, BACK, UPPER1 - 0.4), at(s, BACK, UPPER1 + 1), at(s, UP0, UPPER0 + 1), CREAM);
  }
  yield;
  // seats: rows in blocks, with an aisle between blocks; each block is fenced so that the way is the aisle
  const blocks = (front, back, y, every) => {
    // an aisle goes where the stations on both sides stand well apart at the front (they close up at the corners)
    const wide = (k) => [k - 1, k + 1].every((o) => !G[o] || gap(xz(at(G[k], front, 0)), xz(at(G[o], front, 0))) > 2.4);
    const cuts = [0];
    for (let k = 1; k < G.length - 1; k++) if (k - cuts[cuts.length - 1] >= every && wide(k) && G.length - 1 - k >= 2) cuts.push(k);
    cuts.push(G.length - 1);
    for (let c = 0; c + 1 < cuts.length; c++) {
      const i = cuts[c], run = G.slice(i, cuts[c + 1] + 1);
      if (y === lowY && c) b.ways.aisles.push(G[i]);
      const s = run[0], n = run[run.length - 1];
      // half an aisle in from the station at each end, along the run of stations
      const inset = (d, list) => {
        let left = 0.8, k = 0;
        for (; k + 2 < list.length; k++) { const l = gap(xz(at(list[k], d, 0)), xz(at(list[k + 1], d, 0))); if (l > left) break; left -= l; }
        const l = gap(xz(at(list[k], d, 0)), xz(at(list[k + 1], d, 0)));
        return { first: between(list[k], list[k + 1], Math.min(0.9, left / l)), skip: k + 1 };
      };
      const line = (d) => {
        const head = inset(d, run), tail = inset(d, [...run].reverse());
        return [head.first, ...run.slice(head.skip, run.length - tail.skip), tail.first];
      };
      for (let d = front + 0.5; d < back - 0.4; d += 0.85) {
        const P = line(d);
        for (let k = 0; k + 1 < P.length; k++) {
          const a = P[k], c2 = P[k + 1], h = y(d);
          // the back of a row seen from behind, and its top seen from the field side
          b.both(at(a, d, h + 0.18), at(c2, d, h + 0.18), at(c2, d + 0.08, h + 0.62), at(a, d + 0.08, h + 0.62), SEAT);
          b.floor(at(a, d - 0.36, h + 0.3), at(c2, d - 0.36, h + 0.3), at(c2, d, h + 0.34), at(a, d, h + 0.34), SEATTOP);
        }
      }
      for (let d = front; d < back - 0.1; d += 4) {
        const d1 = Math.min(back, d + 4), P = line(d), Q = line(d1);
        for (let k = 0; k + 1 < Math.min(P.length, Q.length); k++) b.lid(at(P[k], d, y(d) + 0.68), at(P[k + 1], d, y(d) + 0.68), at(Q[k + 1], d1, y(d1) + 0.68), at(Q[k], d1, y(d1) + 0.68));
      }
      for (const d of [front, back]) {
        const P = line(d);
        for (let k = 0; k + 1 < P.length; k++) b.wall(xz(at(P[k], d, 0)), xz(at(P[k + 1], d, 0)), y(d) - 0.1, y(d) + 0.6);
      }
      for (const end of [0, 1]) {
        const steps = Math.ceil((back - front) / 3);
        const corner = (d) => { const P = line(d); return xz(at(P[end ? P.length - 1 : 0], d, 0)); };
        for (let k = 0; k < steps; k++) {
          const d0 = front + (back - front) * k / steps, d1 = front + (back - front) * (k + 1) / steps;
          b.wall(corner(d0), corner(d1), y(d0) - 0.1, y(d1) + 0.6);
        }
      }
    }
  };
  blocks(LOW0 + 0.3, LOW1 - 0.4, lowY, 3);
  yield;
  blocks(UP0 + 1.4, UP1 - 0.2, upY, 4);
  yield;

  // the way to the upper deck: one long ramp up the Clark side, and a bridge to the top walk
  const x = -2529.5, z0 = -6642, z1 = BRIDGE, w = 1.6;
  b.floor([x - w, WALK, z0], [x + w, WALK, z0], [x + w, UPPER1, z1], [x - w, UPPER1, z1], CONCRETE, 1);
  b.soffit([x - w, WALK - 0.4, z0], [x + w, WALK - 0.4, z0], [x + w, UPPER1 - 0.4, z1], [x - w, UPPER1 - 0.4, z1]);
  const end = G.reduce((best, s) => (west(s) && Math.abs(s.F[1] + 6605) < Math.abs(best.F[1] + 6605) ? s : best), G[0]);
  const inX = at(end, BACK, 0)[0];
  b.floor([x - w, UPPER1, z1], [inX, UPPER1, z1], [inX, UPPER1, z1 + 5], [x - w, UPPER1, z1 + 5], CONCRETE, 1);
  const rail = (a, c, y0, y1) => {
    b.both([a[0], y0, a[1]], [c[0], y1, c[1]], [c[0], y1 + 1, c[1]], [a[0], y0 + 1, a[1]], TRIM);
    const n = Math.ceil(gap(a, c) / 3);
    for (let i = 0; i < n; i++) {
      const p = mid(a, c, i / n), q = mid(a, c, (i + 1) / n), h = y0 + (y1 - y0) * i / n, g = y0 + (y1 - y0) * (i + 1) / n;
      b.wall(p, q, Math.min(h, g) - 0.2, Math.max(h, g) + 1.1);
    }
  };
  rail([x - w, z0], [x - w, z1], WALK, UPPER1);
  rail([x + w, z0], [x + w, z1], WALK, UPPER1);
  rail([x - w, z1], [x - w, z1 + 5], UPPER1, UPPER1);
  rail([x - w, z1 + 5], [inX, z1 + 5], UPPER1, UPPER1);
  rail([x + w, z1], [inX, z1], UPPER1, UPPER1);
  for (const [px, pz, h] of [[x, z0 + 17, 6], [x, z1, UPPER1 - 0.4], [x, z1 + 5, UPPER1 - 0.4]]) { b.post(px - 1.3, pz, 0, h, 0.15, STEEL); b.c.post(px - 1.3, pz, 0.15, h); }
  yield;
  yield* facade(b, G);
  return G;
}
const down = (a, b, c, d) => {
  const up = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
  return up > 0 ? [d, c, b, a] : [a, b, c, d];
};

// the street front: cream piers, cross beams, green panels and iron gates, open behind
function* facade(b, G) {
  // the front as one line, with the gates in it
  const line = G.map((s) => s.O);
  const length = [0];
  for (let i = 1; i < line.length; i++) length.push(length[i - 1] + gap(line[i - 1], line[i]));
  const total = length[length.length - 1];
  const point = (l) => {
    let i = 1;
    while (i < line.length - 1 && length[i] < l) i++;
    return mid(line[i - 1], line[i], Math.max(0, Math.min(1, (l - length[i - 1]) / (length[i] - length[i - 1] || 1))));
  };
  const near = (p) => { let best = 0; for (let l = 0; l < total; l += 0.5) if (gap(point(l), p) < gap(point(best), p)) best = l; return best; };
  const main = near(GATES.main), openings = [[main - 4.4, main + 4.4], ...[[-2539, -6630], [-2425, -6480]].map((p) => { const l = near(p); return [l - 2.2, l + 2.2]; })];
  const open = (l) => openings.some(([a, c]) => l > a && l < c);
  const n = Math.round(total / 5.4), bay = total / n;
  for (let k = 0; k < n; k++) {
    const l0 = k * bay, l1 = l0 + bay, p = point(l0), q = point(l1), top = 12.6;
    // piers and beams
    if (!open(l0)) { b.post(p[0], p[1], 0, top, 0.3, CREAM); b.c.post(p[0], p[1], 0.3, top); b.post(p[0], p[1], top, top + 0.5, 0.4, TRIM); }
    for (const [y0, y1, col] of [[3.7, 4.3, CREAM], [6.3, 6.8, STEEL], [9.5, 9.8, STEEL], [12, 12.6, CREAM]]) b.bar(p, q, y0, y1, 0.3, col);
    // green panels under the middle beam, a low parapet over the top
    for (let i = 0; i < 3; i++) {
      const a = mid(p, q, i / 3 + 0.04), c = mid(p, q, (i + 1) / 3 - 0.04);
      b.both([a[0], 4.3, a[1]], [c[0], 4.3, c[1]], [c[0], 5.5, c[1]], [a[0], 5.5, a[1]], TRIM);
      for (const y of [7.6, 8.7, 10.8]) b.bar(a, c, y, y + 0.07, 0.07, TRIM);
      b.bar(mid(p, q, i / 3), mid(p, q, i / 3 + 0.015), 6.8, 12, 0.09, STEEL);
    }
    b.both([p[0], 12.6, p[1]], [q[0], 12.6, q[1]], [q[0], 13.2, q[1]], [p[0], 13.2, p[1]], CREAM);
    // iron fence at the foot, up to the lintel
    for (let l = l0 + 0.35; l < l1 - 0.2; l += 0.42) {
      if (open(l)) continue;
      const a = point(l - 0.035), c = point(l + 0.035);
      b.both([a[0], 0, a[1]], [c[0], 0, c[1]], [c[0], 3.2, c[1]], [a[0], 3.2, a[1]], TRIM);
    }
    if (k % 4 === 3) yield;
  }
  for (let l = 0; l < total - 0.01; l += 1.5) {
    const a = Math.min(total, l + 1.5);
    // the collision of the front, cut exactly at the gates
    let from = l;
    for (const [g0, g1] of openings) {
      if (g1 <= from || g0 >= a) continue;
      if (g0 > from) b.wall(point(from), point(g0), 0, 12);
      from = g1;
    }
    if (from < a) { b.wall(point(from), point(a), 0, 12); b.bar(point(from), point(a), 1.4, 1.5, 0.1, TRIM); }
  }
  // gates: posts 1.2 m apart let a person through and no car, under a green head
  for (const [g0, g1] of openings) {
    const count = Math.floor((g1 - g0) / 1.2);
    for (let i = 0; i <= count; i++) {
      const p = point(g0 + (g1 - g0) * i / count);
      b.post(p[0], p[1], 0, 1.1, 0.09, TRIM);
      b.c.post(p[0], p[1], 0.09, 1.1);
    }
    b.bar(point(g0), point(g1), 3.2, 3.7, 0.5, TRIM);
    b.wall(point(g0), point(g1), 3.2, 12);
  }
  // the red marquee over the main gate, with the lit board under it
  const c = point(main), a = point(main - 4), e = point(main + 4), l = gap(a, e);
  let nx = -(e[1] - a[1]) / l, nz = (e[0] - a[0]) / l;
  if ((c[0] + 2450) * nx + (c[1] + 6570) * nz < 0) { nx = -nx; nz = -nz; }
  const out = (d, t) => [c[0] + nx * d - nz * t, c[1] + nz * d + nx * t];
  const RED = [176, 32, 38];
  b.bar(out(1, -5.6), out(1, 5.6), 5.1, 8.4, 0.7, RED);
  b.bar(out(1, -4), out(1, 4), 8.4, 9, 0.7, RED);
  b.bar(out(1, -2.2), out(1, 2.2), 9, 9.45, 0.7, RED);
  b.bar(out(1.05, -5.75), out(1.05, 5.75), 4.95, 5.15, 0.85, STEEL);
  b.bar(out(1, -5.2), out(1, 5.2), 3.75, 4.95, 0.6, DARK);
  for (const t of [-5.3, 5.3]) b.bar(out(0.2, t), out(1, t), 5.5, 5.8, 0.2, DARK);
  const sign = (y, w, h, kind, lines, d = 1.37) => b.signs.push({ c: [out(d, 0)[0], y, out(d, 0)[1]], n: [nx, nz], w, h, kind, lines });
  sign(7.0, 10.8, 3.2, 'marquee', ['WRIGLEY FIELD', 'HOME OF', 'CHICAGO CUBS']);
  sign(4.35, 10, 1, 'ticker', ['WELCOME TO THE FRIENDLY CONFINES'], 1.32);
}

// ------------------------------------------------------------ bleachers, the outfield wall and what stands on them
// the point of the outfield wall seen from home plate at a bearing (degrees from north), and its face to the field
function onWall(bearing) {
  const a = bearing * Math.PI / 180, d = [Math.sin(a), -Math.cos(a)], o = [-2471, -6545];
  for (let i = 0; i + 1 < BLEACH.length; i++) {
    const p = BLEACH[i][0], q = BLEACH[i + 1][0], e = [q[0] - p[0], q[1] - p[1]], det = e[0] * d[1] - e[1] * d[0];
    if (Math.abs(det) < 1e-9) continue;
    const t = ((o[0] - p[0]) * d[1] - (o[1] - p[1]) * d[0]) / det, far = (e[0] * (o[1] - p[1]) - e[1] * (o[0] - p[0])) / -det;
    if (t < -0.02 || t > 1.02 || far < 0) continue;
    let n = [e[1], -e[0]];
    const l = Math.hypot(n[0], n[1]) * (n[0] * d[0] + n[1] * d[1] > 0 ? -1 : 1);
    n = [n[0] / l, n[1] / l];
    return { p: mid(p, q, Math.max(0, Math.min(1, t))), n };
  }
  throw new Error(`no wall at ${bearing}`);
}
const noise = (p, k) => { const v = Math.sin(p[0] * 12.9898 + p[1] * 78.233 + k * 37.7) * 43758.5453; return v - Math.floor(v); };
// the ivy: a green skin from the ground to about the top, uneven in edge and thickness, with tufts of leaves on it
function ivy(b, s, n, wallY, marks) {
  const len = gap(s.F, n.F), cols = Math.max(1, Math.ceil(len / 0.9)), greens = [IVY, IVY2, IVY3];
  const clear = (p) => marks.some(([m, r]) => gap(p, m) < r);
  // every face of it is turned to the field, whichever way this run of wall was walked
  const flip = (n.F[0] - s.F[0]) * s.u[1] - (n.F[1] - s.F[1]) * s.u[0] < 0;
  const tri = (p, q, r, col) => (flip ? b.tri(p, r, q, col) : b.tri(p, q, r, col));
  const quad = (p, q, r, o, col) => { tri(p, q, r, col); tri(p, r, o, col); };
  const edge = (t) => {
    const e = between(s, n, t), F = e.F, top = wallY(e) - 0.05 - 0.6 * noise(F, 1);
    return { e, F, top, low: noise(F, 2) < 0.14 ? 0.35 + 0.3 * noise(F, 3) : 0.12, half: top * (0.4 + 0.25 * noise(F, 4)), d: -0.05 - 0.12 * noise(F, 5) };
  };
  let a = edge(0);
  for (let j = 0; j < cols; j++) {
    const c = edge((j + 1) / cols), m = mid(a.F, c.F, 0.5);
    if (!clear(m)) {
      quad(at(c.e, -0.05, c.low), at(a.e, -0.05, a.low), at(a.e, a.d, a.half), at(c.e, c.d, c.half), greens[Math.floor(noise(m, 6) * 3)]);
      quad(at(c.e, c.d, c.half), at(a.e, a.d, a.half), at(a.e, -0.04, a.top), at(c.e, -0.04, c.top), greens[Math.floor(noise(m, 7) * 3)]);
    }
    a = c;
  }
  for (let j = 0, many = Math.round(len * 2.6); j < many; j++) {
    const e = between(s, n, (j + 0.5) / many), F = e.F;
    if (clear(F)) continue;
    const y = 0.35 + noise(F, 8) * (wallY(e) - 0.55), e2 = between(s, n, Math.min(1, (j + 0.5) / many + (0.3 + 0.35 * noise(F, 9)) / len));
    tri(at(e2, -0.17, y - 0.12), at(e, -0.17, y), at(e, -0.12, y + 0.25 + 0.2 * noise(F, 10)), greens[Math.floor(noise(F, 11) * 3)]);
  }
}
function* bleachers(b) {
  let B = stations(BLEACH, 6);
  // the gate and stair at the corner of Waveland and Sheffield: one station segment 3.6 m wide
  let i = 0;
  for (let k = 0; k + 1 < B.length; k++) if (gap(mid(B[k].O, B[k + 1].O, 0.5), [-2358, -6640]) < gap(mid(B[i].O, B[i + 1].O, 0.5), [-2358, -6640])) i = k;
  const s0 = B[i], n0 = B[i + 1], half = Math.min(0.45, 1.8 / gap(s0.O, n0.O));
  const stair = between(s0, n0, 0.5 - half);
  B.splice(i + 1, 0, stair, between(s0, n0, 0.5 + half));
  b.ways.bleacher = between(s0, n0, 0.5);
  const TOP = 6; // m from the wall: where the stair comes out among the seats
  const wallY = (s) => (gap(s.F, [-2485, -6652]) < 14 || gap(s.F, [-2366, -6557]) < 14 ? 4.6 : 3.5);
  const backY = (s) => Math.min(8.2, wallY(s) + 0.42 * (s.W - 1));
  const seatY = (s, d) => wallY(s) + Math.max(0, (d - 1) / Math.max(1, s.W - 1)) * (backY(s) - wallY(s));

  // where the wall is kept clear: the distances, the doors, and the ends by the foul poles
  const marks = [[[-2482.2, -6652.2], 2.6], [[-2366, -6557], 2.6]];
  NUMBER_AT.forEach((bearing, i) => {
    const w = onWall(bearing);
    marks.push([w.p, 1.7]);
    b.signs.push({ c: [w.p[0] + w.n[0] * 0.2, 2.05, w.p[1] + w.n[1] * 0.2], n: w.n, w: 2.9, h: 1.7, kind: 'number', lines: [['355', '368', '400', '368', '353'][i]] });
  });
  for (const bearing of DOOR_AT) {
    const w = onWall(bearing), t = [-w.n[1], w.n[0]];
    marks.push([w.p, 1.2]);
    const P = (side, y) => [w.p[0] + t[0] * side + w.n[0] * 0.04, y, w.p[1] + t[1] * side + w.n[1] * 0.04];
    b.both(P(-0.75, 0.12), P(0.75, 0.12), P(0.75, 2.35), P(-0.75, 2.35), PAD);
  }
  for (let k = 0; k + 1 < B.length; k++) {
    const s = B[k], n = B[k + 1], way = s === stair;
    const back = way ? Math.min(TOP, s.W) : null;
    // the brick wall, its ivy and the basket along the top
    b.both(at(s, 0, 0), at(n, 0, 0), at(n, 0, wallY(n)), at(s, 0, wallY(s)), BRICK);
    b.wall(xz(at(s, 0, 0)), xz(at(n, 0, 0)), 0, Math.max(wallY(s), wallY(n)));
    b.floor(at(s, -0.9, wallY(s) - 0.15), at(n, -0.9, wallY(n) - 0.15), at(n, 0, wallY(n) - 0.35), at(s, 0, wallY(s) - 0.35), DARK);
    b.both(at(s, -0.9, wallY(s) - 0.15), at(n, -0.9, wallY(n) - 0.15), at(n, -0.9, wallY(n) + 0.02), at(s, -0.9, wallY(s) + 0.02), PAD);
    ivy(b, s, n, wallY, marks);
    // the seats: a slope to walk on, drawn as benches
    const top = (e) => (way ? back : e.W);
    b.floor(at(s, 0, wallY(s)), at(n, 0, wallY(n)), at(n, 1, wallY(n)), at(s, 1, wallY(s)), AISLE, 1);
    if (way) {
      b.floor(at(s, 1, wallY(s)), at(n, 1, wallY(n)), at(n, back, seatY(n, back)), at(s, back, seatY(s, back)), AISLE, 1);
      b.floor(at(s, back, seatY(s, back)), at(n, back, seatY(n, back)), at(n, n.W, WALK), at(s, s.W, WALK), [196, 190, 178], 1);
      for (let d = back + 0.3; d < s.W - 0.4; d += 0.55) {
        const y = seatY(s, back) + (WALK - seatY(s, back)) * (d - back) / (s.W - back);
        b.bar(xz(at(s, d, 0)), xz(at(n, d, 0)), y - 0.02, y + 0.03, 0.12, TRIM);
      }
      for (const e of [s, n]) {
        const y = (d) => seatY(e, back) + (WALK - seatY(e, back)) * (d - back) / (e.W - back);
        b.cross(e, back, e.W - 0.1, () => 0, (d) => seatY(e, d) + 1);
        for (let d = back; d < e.W - 0.1; d += 3) {
          const d1 = Math.min(e.W, d + 3);
          b.both(at(e, d, WALK), at(e, d1, WALK), at(e, d1, y(d1) + 0.9), at(e, d, y(d) + 0.9), CREAM);
        }
      }
    } else {
      b.floor(at(s, 1, wallY(s)), at(n, 1, wallY(n)), at(n, n.W, backY(n)), at(s, s.W, backY(s)), AISLE, 1);
    }
    for (let d = 1.5; d < Math.min(top(s), top(n)) - 0.5; d += 0.8) {
      const ya = seatY(s, d), yb = seatY(n, d);
      b.both(at(s, d, ya + 0.05), at(n, d, yb + 0.05), at(n, d, yb + 0.3), at(s, d, ya + 0.3), SEAT);
      b.floor(at(s, d - 0.3, ya + 0.3), at(n, d - 0.3, yb + 0.3), at(n, d, yb + 0.3), at(s, d, ya + 0.3), SEATTOP);
    }
    // the rail at the front, the wall to the street behind
    b.wall(xz(at(s, 0.25, 0)), xz(at(n, 0.25, 0)), wallY(s) - 0.2, wallY(s) + 1.1);
    b.bar(xz(at(s, 0.2, 0)), xz(at(n, 0.2, 0)), wallY(s) + 0.95, wallY(s) + 1.03, 0.08, TRIM);
    const top0 = backY(s) + 1.1, top1 = backY(n) + 1.1;
    if (way) {
      // the gate: posts, a head, and the name of nothing but a way in
      b.bar(s.O, n.O, 3.4, 4, 0.5, TRIM);
      b.wall(s.O, n.O, 3.4, top0);
      b.both([s.O[0], 4, s.O[1]], [n.O[0], 4, n.O[1]], [n.O[0], top1, n.O[1]], [s.O[0], top0, s.O[1]], BRICK);
      const count = Math.floor(gap(s.O, n.O) / 1.2);
      for (let j = 0; j <= count; j++) { const p = mid(s.O, n.O, j / count); b.post(p[0], p[1], 0, 1.1, 0.09, TRIM); b.c.post(p[0], p[1], 0.09, 1.1); }
      const c = mid(s.O, n.O, 0.5);
      b.signs.push({ c: [c[0] + s.u[0] * 0.3, 4.7, c[1] + s.u[1] * 0.3], n: s.u, w: 3.6, h: 0.9, kind: 'ticker', lines: ['BLEACHERS'] });
    } else {
      b.both([s.O[0], 0, s.O[1]], [n.O[0], 0, n.O[1]], [n.O[0], top1, n.O[1]], [s.O[0], top0, s.O[1]], BRICK);
      b.wall(s.O, n.O, 0, Math.max(top0, top1));
      b.bar(s.O, n.O, Math.min(top0, top1) - 0.15, Math.max(top0, top1) + 0.1, 0.35, CREAM);
      for (let l = 1.5; l < gap(s.O, n.O) - 1; l += 4) {
        const t = l / gap(s.O, n.O), p = mid(s.O, n.O, t), q = mid(s.O, n.O, Math.min(1, t + 2.6 / gap(s.O, n.O)));
        opening(b, p, q, (k + Math.round(l / 4)) % 3);
      }
    }
    if (k % 2) yield;
  }
  // the two ends of the bleachers
  for (const s of [B[0], B[B.length - 1]]) {
    b.cross(s, 0, s.W, () => 0, (d) => seatY(s, d) + 1.1);
    for (let d = 0; d < s.W - 0.1; d += 3) {
      const d1 = Math.min(s.W, d + 3);
      b.both(at(s, d, 0), at(s, d1, 0), at(s, d1, seatY(s, d1) + 0.6), at(s, d, seatY(s, d) + 0.6), BRICK);
    }
  }
  // between the end of the grandstand and the bleachers in the two corners
  // (the street front goes on round them: piers, green panels and a cream head)
  for (const [p, q, h] of [[[-2541, -6649], [-2485, -6661], 8], [[-2366, -6481], [-2356.5, -6517], 11], [[-2356.5, -6517], [-2356.5, -6560], 11]]) {
    b.both([p[0], 0, p[1]], [q[0], 0, q[1]], [q[0], h, q[1]], [p[0], h, p[1]], BRICK);
    b.bar(p, q, h - 0.3, h + 0.3, 0.45, CREAM);
    b.bar(p, q, 3.7, 4.3, 0.3, CREAM);
    b.wall(p, q, 0, h);
    const n = Math.round(gap(p, q) / 5.4);
    for (let i = 0; i <= n; i++) { const v = mid(p, q, i / n); b.post(v[0], v[1], 0, h, 0.3, CREAM); }
    for (let i = 0; i < n; i++) {
      b.bar(mid(p, q, (i + 0.2) / n), mid(p, q, (i + 0.8) / n), 5.2, h - 1.4, 0.2, TRIM);
      opening(b, mid(p, q, (i + 0.14) / n), mid(p, q, (i + 0.86) / n), [0, 2, 1][i % 3]);
    }
  }
  b.floor([-2541, WALK, -6649], [-2485, WALK, -6661], [-2485, WALK, -6652], [-2485, WALK, -6646], CONCRETE, 1);
  b.floor([-2366, WALK, -6481], [-2356.5, WALK, -6517], [-2356.5, WALK, -6560], [-2368, WALK, -6557], CONCRETE, 1);
  b.wall([-2485, -6646], [-2485, -6652], 0, 1.2);
  yield;
}

// centre field scoreboard with its clock and flags, the plain video boards, foul poles, light banks
function furniture(b, G) {
  // the hand-turned board: faces home plate
  const n = [-0.629, 0.777], along = [0.777, 0.629], c = [-2386, -6649];
  const P = (t, d = 0) => [c[0] + along[0] * t + n[0] * d, c[1] + along[1] * t + n[1] * d];
  b.bar(P(-11.5), P(11.5), 13, 21.2, 1.6, BOARD);
  b.bar(P(-6), P(6), 21.2, 22.2, 1.6, BOARD);
  for (const t of [-7, 7]) { const p = P(t, -0.3); b.post(p[0], p[1], 3.5, 13, 0.25, BOARD); }
  b.signs.push({ c: [P(0, 0.86)[0], 17.1, P(0, 0.86)[1]], n, w: 22.6, h: 7.8, kind: 'score', lines: [] });
  b.bar(P(-1.6), P(1.6), 22.2, 25.2, 0.7, BOARD);
  b.signs.push({ c: [P(0, 0.4)[0], 23.7, P(0, 0.4)[1]], n, w: 2.8, h: 2.8, kind: 'clock', lines: [] });
  const top = P(0);
  b.post(top[0], top[1], 25.2, 31.6, 0.08, STEEL);
  for (let i = -2; i <= 2; i++) {
    if (!i) continue;
    const p = P(i * 3.4);
    b.post(p[0], p[1], 21.6, 27.1, 0.06, STEEL);
    const q = P(i * 3.4 + 1.3);
    b.both([p[0], 26.2, p[1]], [q[0], 26.2, q[1]], [q[0], 27.1, q[1]], [p[0], 27.1, p[1]], [[40, 70, 160], [236, 236, 230], [180, 40, 44], [240, 240, 240]][i < 0 ? i + 2 : i + 1]);
  }
  // video boards, plain, behind left and right field
  const panel = (p, q, y0, y1, face) => {
    b.bar(p, q, y0, y1, 0.8, BOARD);
    const c2 = mid(p, q, 0.5);
    for (const t of [0.15, 0.85]) { const s = mid(p, q, t); b.post(s[0], s[1], 3, y0, 0.25, TRIM); }
    b.signs.push({ c: [c2[0] + face[0] * 0.43, (y0 + y1) / 2, c2[1] + face[1] * 0.43], n: face, w: gap(p, q) - 0.8, h: y1 - y0 - 0.8, kind: 'video', lines: [] });
  };
  panel([-2474, -6658], [-2450, -6658], 9, 17, [0, 1]);
  panel([-2360, -6606], [-2360, -6584], 9, 16, [-1, 0]);
  // foul poles
  for (const [x, z, h] of [[-2482.2, -6652.2, 4.6], [-2366, -6557, 4.6]]) {
    b.post(x, z, h - 0.5, 16, 0.13, YELLOW);
  }
  // light banks on the roof and two behind the outfield
  const bank = (x, z, y0, fx, fz) => {
    const ax = -fz, az = fx;
    for (const t of [-2.2, 2.2]) b.post(x + ax * t, z + az * t, y0, y0 + 6, 0.14, DARK);
    b.bar([x - ax * 3.6, z - az * 3.6], [x + ax * 3.6, z + az * 3.6], y0 + 6, y0 + 8.6, 0.35, DARK);
    for (let i = -3; i <= 3; i++) for (let j = 0; j < 3; j++) {
      const p = [x + ax * i * 0.95 + fx * 0.2, z + az * i * 0.95 + fz * 0.2], h = y0 + 6.3 + j * 0.72;
      b.both([p[0] + ax * 0.34, h, p[1] + az * 0.34], [p[0] - ax * 0.34, h, p[1] - az * 0.34], [p[0] - ax * 0.34, h + 0.5, p[1] - az * 0.34], [p[0] + ax * 0.34, h + 0.5, p[1] + az * 0.34], LAMP);
    }
  };
  for (const p of [[-2539, -6612], [-2538, -6550], [-2512, -6488], [-2450, -6479], [-2398, -6480]]) {
    const s = G[nearest(G, p)], q = at(s, 34, 0);
    bank(q[0], q[2], 17.2, -s.u[0], -s.u[1]);
  }
  bank(-2430, -6660, 8, 0, 1);
}

// the field over the map's own grass and sand: mown stripes, dirt, bases, mound and chalk
function field(b) {
  const flat = (ring, y, col, surf) => {
    const coords = ring.slice();
    const before = b.m.count;
    b.m.flat(coords, null, y, 1, col[0], col[1], col[2], S.plain, null);
    if (surf) for (let i = b.m.ix.length - (ring.length / 2 - 2) * 3; i < b.m.ix.length; i += 3) {
      const [p, q, r] = [b.m.ix[i], b.m.ix[i + 1], b.m.ix[i + 2]].map((k) => [b.m.p[k * 3], y, b.m.p[k * 3 + 2]]);
      b.c.tri(...p, ...q, ...r, surf);
    }
    return before;
  };
  flat(TRACK_OUT, 0.128, DIRT, 4);
  flat(TRACK_IN, 0.136, GRASS, 0);
  // stripes: the parts of the grass between lines 6 m apart, running towards centre field
  const nx = 0.777, nz = 0.629; // across them
  const clip = (poly, limit, sign) => {
    const out = [];
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i], q = poly[(i + 1) % poly.length];
      const dp = sign * (p[0] * nx + p[1] * nz - limit), dq = sign * (q[0] * nx + q[1] * nz - limit);
      if (dp >= 0) out.push(p);
      if ((dp >= 0) !== (dq >= 0)) out.push(mid(p, q, dp / (dp - dq)));
    }
    return out;
  };
  const grass = [];
  for (let i = 0; i < TRACK_IN.length; i += 2) grass.push([TRACK_IN[i], TRACK_IN[i + 1]]);
  const along = grass.map((p) => p[0] * nx + p[1] * nz), lo = Math.min(...along);
  for (let l = lo + 6; l < Math.max(...along); l += 12) {
    const part = clip(clip(grass, l, 1), l + 6, -1);
    if (part.length > 2) flat(part.flat(), 0.142, GRASS2, 0);
  }
  flat(DIRT_OUT, 0.15, DIRT, 0);
  flat(DIRT_IN, 0.158, GRASS, 0);
  const plate = [-2471, -6545], first = [0.9945, -0.1045], third = [-0.1045, -0.9945];
  const P = (f, t) => [plate[0] + first[0] * f + third[0] * t, plate[1] + first[1] * f + third[1] * t];
  const patch = (c, r, y, col, sides) => {
    const ring = [];
    for (let i = 0; i < sides; i++) ring.push(c[0] + Math.cos(i / sides * Math.PI * 2) * r, c[1] + Math.sin(i / sides * Math.PI * 2) * r);
    flat(ring, y, col, 0);
  };
  // the mound, a low cone, and its rubber
  const mound = P(13.05, 13.05);
  for (let i = 0; i < 16; i++) {
    const a = i / 16 * Math.PI * 2, c = (i + 1) / 16 * Math.PI * 2;
    b.floor([mound[0] + Math.cos(a) * 2.75, 0.16, mound[1] + Math.sin(a) * 2.75], [mound[0] + Math.cos(c) * 2.75, 0.16, mound[1] + Math.sin(c) * 2.75],
      [mound[0] + Math.cos(c) * 0.7, 0.4, mound[1] + Math.sin(c) * 0.7], [mound[0] + Math.cos(a) * 0.7, 0.4, mound[1] + Math.sin(a) * 0.7], DIRT);
  }
  patch(mound, 0.7, 0.4, DIRT, 16);
  b.bar([mound[0] - 0.3, mound[1] + 0.03], [mound[0] + 0.3, mound[1] - 0.03], 0.4, 0.43, 0.15, CHALK);
  for (const [f, t] of [[27.4, 0.3], [27.4, 27.4], [0.3, 27.4]]) { const c = P(f, t); b.bar([c[0] - 0.25, c[1]], [c[0] + 0.25, c[1]], 0.158, 0.22, 0.5, CHALK); }
  patch(P(0, 0), 0.3, 0.166, CHALK, 5);
  // foul lines to the poles, and the batters' boxes
  const line = (p, q) => {
    const l = gap(p, q), dx = -(q[1] - p[1]) / l * 0.06, dz = (q[0] - p[0]) / l * 0.06;
    b.floor([p[0] + dx, 0.164, p[1] + dz], [q[0] + dx, 0.164, q[1] + dz], [q[0] - dx, 0.164, q[1] - dz], [p[0] - dx, 0.164, p[1] - dz], CHALK);
  };
  line(P(0.9, 0), [-2366, -6557]);
  line(P(0, 0.9), [-2482, -6652]);
  for (const side of [-1, 1]) {
    const o = (side * 0.95), A = (f, t) => P(f * 0.707 + (t + o) * 0.707, f * 0.707 - (t + o) * 0.707);
    for (const [p, q] of [[A(-0.9, -0.6), A(0.9, -0.6)], [A(0.9, -0.6), A(0.9, 0.6)], [A(0.9, 0.6), A(-0.9, 0.6)], [A(-0.9, 0.6), A(-0.9, -0.6)]]) line(p, q);
  }
  // dugouts on the field side of the wall along both foul lines, open to the field, a head's height under the roof
  for (const [p, q, out] of [[[-2446, -6534.5], [-2430, -6540.6], [-0.36, -0.93]], [[-2482.5, -6566], [-2483.4, -6583], [1, -0.05]]]) {
    const off = (v, d) => [v[0] + out[0] * d, v[1] + out[1] * d];
    const roof = (v, y) => [v[0], y, v[1]];
    b.bar(off(p, 1.3), off(q, 1.3), 2.25, 2.45, 2.6, PAD);
    b.lid(roof(off(p, 0), 2.2), roof(off(q, 0), 2.2), roof(off(q, 2.6), 2.2), roof(off(p, 2.6), 2.2));
    b.bar(off(p, 0.5), off(q, 0.5), 0.13, 0.55, 0.4, DARK);
    for (let i = 0; i <= 4; i++) { const v = off(mid(p, q, i / 4), 2.45); b.post(v[0], v[1], 0.13, 2.25, 0.07, STEEL); b.c.post(v[0], v[1], 0.07, 2.25); }
    b.wall(p, off(p, 2.45), 0, 1.2);
    b.wall(q, off(q, 2.45), 0, 1.2);
    for (const v of [p, q]) b.both(roof(v, 0.13), roof(off(v, 2.45), 0.13), roof(off(v, 2.45), 1.2), roof(v, 1.2), PAD);
  }
}

// the low wall round the field in front of the grandstand, with ways through to the grass
function fieldWall(b, G) {
  const gates = [[-2455, -6532], [-2484, -6558], [-2412, -6548]];
  const F = G.map((s) => s.F);
  for (let i = 0; i + 1 < F.length; i++) {
    const len = gap(F[i], F[i + 1]), n = Math.ceil(len / 1.6);
    for (let k = 0; k < n; k++) {
      const p = mid(F[i], F[i + 1], k / n), q = mid(F[i], F[i + 1], (k + 1) / n);
      if (gates.some((g) => gap(mid(p, q, 0.5), g) < 2)) continue;
      b.bar(p, q, 0.12, 1.1, 0.3, BRICK);
      b.bar(p, q, 1.1, 1.25, 0.4, PAD);
      b.wall(p, q, 0, 1.25);
    }
  }
}

// ------------------------------------------------------------ what is seen from far off
function far(G) {
  const b = new Build();
  const run = (pairs) => stations(pairs, 1e3);
  for (const [list, profile] of [
    [run(GRAND), [[(s) => s.W, 0, CREAM], [(s) => s.W, 12.6, ROOF], [() => 39, 17.8, ROOF], [() => 23, 16.2, TRIM], [() => 23, 9, SEAT], [() => 2, 0.5, SEAT]]],
    [run(BLEACH), [[(s) => s.W, 0, BRICK], [(s) => s.W, 9, SEAT], [() => 0.5, 3.5, IVY], [() => 0, 0, IVY]]],
  ]) {
    for (let i = 0; i + 1 < list.length; i++) {
      const s = list[i], n = list[i + 1];
      for (let k = 0; k + 1 < profile.length; k++) {
        const [d0, y0, col] = profile[k], [d1, y1] = profile[k + 1];
        b.both(at(s, d0(s), y0), at(n, d0(n), y0), at(n, d1(n), y1), at(s, d1(s), y1), col);
      }
    }
  }
  b.m.flat(TRACK_OUT.slice(), null, 0.2, 1, DIRT[0], DIRT[1], DIRT[2], S.plain, null);
  b.m.flat(TRACK_IN.slice(), null, 0.3, 1, GRASS[0], GRASS[1], GRASS[2], S.plain, null);
  b.m.flat(DIRT_OUT.slice(), null, 0.4, 1, DIRT[0], DIRT[1], DIRT[2], S.plain, null);
  b.m.flat(DIRT_IN.slice(), null, 0.5, 1, GRASS[0], GRASS[1], GRASS[2], S.plain, null);
  b.bar([-2394.9, -6656.2], [-2377, -6641.8], 13, 22, 1.6, BOARD);
  b.bar([-2474, -6658], [-2450, -6658], 9, 17, 0.8, DARK);
  for (const [x, z] of [[-2510, -6612], [-2510, -6550], [-2497, -6508], [-2448, -6500], [-2400, -6503], [-2430, -6660]]) {
    b.post(x, z, 16, 24, 0.3, DARK);
    b.bar([x - 3, z], [x + 3, z], 24, 26.4, 0.4, LAMP);
  }
  return b.m.arrays(OX, OZ);
}

/** Yields between pieces of work; returns the whole (see src/sites.js). */
export function* build() {
  const coarse = far();
  yield;
  const b = new Build();
  field(b);
  yield;
  const G = yield* grandstand(b);
  fieldWall(b, G);
  yield;
  yield* bleachers(b);
  furniture(b, G);
  yield;
  const near = b.m.arrays(OX, OZ);
  yield;
  const col = b.c.build();
  return { origin: [OX, OZ], far: coarse, near, col, signs: b.signs, ways: b.ways };
}
