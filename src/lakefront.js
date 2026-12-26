// Harbours and beaches (see src/sites.js): the floating docks with their gangways and the boats in their berths and on
// their moorings, the breakwaters the map's ground lacks, the Chicago Harbor Lighthouse, lifeguard chairs, umbrellas,
// volleyball nets and swim buoys on the beaches, and the North Avenue and 63rd Street beach houses on the map's outlines.
// Where docks, breakwaters and beaches lie is the map's (src/lakefront_data.js, tools/lakefront.py). No logos.
//
// Sources (text only, web search result summaries): https://chicagoharbors.info/harbors (slips, star docks and mooring
// cans; Monroe is moorings alone); https://en.wikipedia.org/wiki/Chicago_Harbor_Light (tower about 20 m, cylindrical
// base, frustum tower, attached buildings); https://www.architecture.org/online-resources/buildings-of-chicago/north-avenue-beach-house
// (an ocean liner's shape, two smokestacks, an upper promenade); https://en.wikipedia.org/wiki/63rd_Street_Bathing_Pavilion
// and the city's landmark report (1919, Classical Revival, loggia, pilasters, balustrade, two courtyards).
// Unconfirmed, estimates all: which berths are taken and every boat's size and colour, dock widths and heights, where
// gangways, chairs, umbrellas, nets and buoys stand, the number of courts, every height and colour of the buildings.
import { Build } from './wrigley.js';
import { made, edges, panel, ledge, roof } from './museums.js';
import { HARBOURS, BEACHES, MOLES, HOUSES } from './lakefront_data.js';

const DOCK = [158, 148, 130], SKIRT = [78, 70, 60], PILE = [74, 58, 44], RAIL = [150, 156, 160], STONE = [150, 146, 136], STONE2 = [118, 114, 106];
const HULL = [236, 236, 232], DECK = [204, 196, 178], CABIN = [222, 222, 218], GLASS = [46, 62, 78], MAST = [190, 194, 198], COVER = [42, 72, 130], BOOT = [150, 40, 44], CAN = [228, 120, 36];
const WHITE = [240, 240, 236], RED = [190, 48, 44], WOOD = [150, 112, 72], CREAM = [222, 208, 176], CREAM2 = [238, 228, 202], BLUE = [40, 92, 156], DARK = [50, 54, 62];
const PARASOL = [[214, 62, 56], [44, 110, 180], [238, 196, 54], [54, 140, 92], [228, 128, 44], [236, 236, 228]];
const SIZES = [[8.6, 2.7], [9.8, 3.0], [7.2, 2.5], [8.6, 2.7]]; // as tools/lakefront.py places them: sail, covered, motor, moored
const DOCK_Y = -4.45, SAND = 0.114;

// ------------------------------------------------------------ boats: one shape a kind, drawn once for each
function boat(kind) {
  const b = new Build(), [L, B] = SIZES[kind], h = L / 2, w = B / 2;
  const top = kind === 2 ? -4.2 : -4.3;
  // the outline from the bow (-z) round the starboard side to the stern and back
  const P = [[0, -h], [w * 0.72, -h * 0.55], [w, 0], [w * 0.86, h], [-w * 0.86, h], [-w, 0], [-w * 0.72, -h * 0.55]];
  for (let i = 0; i < P.length; i++) {
    const [ax, az] = P[i], [cx, cz] = P[(i + 1) % P.length];
    b.quad([cx * 0.9, -5.05, cz * 0.96], [ax * 0.9, -5.05, az * 0.96], [ax * 0.96, -4.78, az], [cx * 0.96, -4.78, cz], kind === 1 ? COVER : kind === 2 ? DARK : BOOT);
    b.quad([cx * 0.96, -4.78, cz], [ax * 0.96, -4.78, az], [ax, top, az], [cx, top, cz], HULL);
  }
  for (let i = 1; i + 1 < P.length; i++) b.tri([P[0][0], top, P[0][1]], [P[i + 1][0], top, P[i + 1][1]], [P[i][0], top, P[i][1]], DECK);
  const box = (x, z0, z1, y0, y1, col) => {
    b.quad([x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0], col); b.quad([-x, y0, z1], [-x, y0, z0], [-x, y1, z0], [-x, y1, z1], col);
    b.quad([-x, y0, z0], [x, y0, z0], [x, y1, z0], [-x, y1, z0], col); b.quad([x, y0, z1], [-x, y0, z1], [-x, y1, z1], [x, y1, z1], col);
    b.floor([-x, y1, z0], [x, y1, z0], [x, y1, z1], [-x, y1, z1], col);
  };
  if (kind === 2) { // a motor boat: cabin with windows all round, a screen above
    box(w * 0.62, -h * 0.25, h * 0.4, top, top + 0.45, CABIN);
    box(w * 0.58, -h * 0.22, h * 0.3, top + 0.45, top + 0.75, GLASS);
    box(w * 0.66, -h * 0.26, h * 0.34, top + 0.75, top + 0.88, HULL);
  } else { // a sailing boat: low cabin, mast, boom with the sail furled on it
    box(w * 0.5, -h * 0.2, h * 0.35, top, top + 0.38, CABIN);
    const m = -h * 0.14;
    for (const [dx, dz] of [[0.07, 0], [0, 0.07]]) b.both([-dx, top, m - dz], [dx, top, m + dz], [dx * 0.5, top + L * 1.2, m + dz * 0.5], [-dx * 0.5, top + L * 1.2, m - dz * 0.5], MAST);
    box(0.13, m + 0.1, h * 0.72, top + 1.05, top + 1.34, kind === 1 ? COVER : WHITE);
  }
  if (kind === 3) box(0.3, -h - 0.9, -h - 0.3, -5.1, -4.62, CAN); // its mooring can
  return b.m.arrays(0, 0);
}

function fleet(fine, b, list) {
  const at = [[], [], [], []];
  for (let i = 0; i < list.length; i += 4) {
    const x = list[i], z = list[i + 1], yaw = list[i + 2] * Math.PI / 180, k = list[i + 3];
    const [L, B] = SIZES[k], fx = -Math.sin(yaw), fz = -Math.cos(yaw), sx = -fz, sz = fx;
    const P = (a, s, y) => [x + fx * a * L / 2 + sx * s * B / 2, y, z + fz * a * L / 2 + sz * s * B / 2];
    if (!fine) { // from far off: a pointed deck, and a mast's sliver
      b.floor(P(1, 0, -4.3), P(0, 1, -4.3), P(-1, 0.8, -4.3), P(-1, -0.8, -4.3), HULL);
      b.tri(P(1, 0, -4.3), P(-1, -0.8, -4.3), P(0, -1, -4.3), HULL);
      if (k !== 2) b.both(P(0.05, 0, -4.3), P(0.18, 0, -4.3), P(0.12, 0, -4.3 + L), P(0.1, 0, -4.3 + L), MAST);
      continue;
    }
    at[k].push(x, 0, z, yaw, 1);
    // to stand on, and to bump into
    b.c.tri(...P(1, 0, -4.3), ...P(-1, 1, -4.3), ...P(-1, -1, -4.3));
    const c = [P(1, 0, 0), P(0.2, 1, 0), P(-1, 0.85, 0), P(-1, -0.85, 0), P(0.2, -1, 0)];
    for (let j = 0; j < 5; j++) b.c.wall(c[j][0], c[j][2], c[(j + 1) % 5][0], c[(j + 1) % 5][2], -5.4, -4.3);
  }
  return at;
}

// ------------------------------------------------------------ docks
function docks(b, h, fine) {
  for (const d of h.docks) {
    let len = 0;
    for (let i = 0; i + 3 < d.length; i += 2) len += Math.hypot(d[i + 2] - d[i], d[i + 3] - d[i + 1]);
    const half = len > 22 ? 1.2 : 0.55;
    for (let i = 0; i + 3 < d.length; i += 2) {
      let ax = d[i], az = d[i + 1], bx = d[i + 2], bz = d[i + 3];
      const l = Math.hypot(bx - ax, bz - az);
      if (l < 0.2) continue;
      const ux = (bx - ax) / l, uz = (bz - az) / l, nx = -uz * half, nz = ux * half;
      if (i) { ax -= ux * half * 0.7; az -= uz * half * 0.7; } // no notch at a bend
      const q = [[ax + nx, az + nz], [bx + nx, bz + nz], [bx - nx, bz - nz], [ax - nx, az - nz]];
      const p = (j, y) => [q[j][0], y, q[j][1]];
      b.floor(p(0, DOCK_Y), p(1, DOCK_Y), p(2, DOCK_Y), p(3, DOCK_Y), DOCK, fine ? 1 : 0);
      if (!fine) continue;
      for (let j = 0; j < 4; j++) b.both(p(j, -5.15), p((j + 1) % 4, -5.15), p((j + 1) % 4, DOCK_Y), p(j, DOCK_Y), SKIRT);
      for (let s = 0.4; s < l; s += 14) b.post(bx - ux * s + nx * 1.1, bz - uz * s + nz * 1.1, -5.3, -3.8, 0.13, PILE);
    }
  }
  if (!fine) return;
  for (let i = 0; i < h.ramps.length; i += 4) { // gangways, from just inside the quay down to the dock
    let [ax, az, bx, bz] = h.ramps.slice(i, i + 4);
    const l = Math.hypot(bx - ax, bz - az) || 1, ux = (bx - ax) / l, uz = (bz - az) / l, nx = -uz * 0.75, nz = ux * 0.75;
    ax -= ux * 0.7; az -= uz * 0.7;
    b.floor([ax + nx, 0.13, az + nz], [bx + nx, DOCK_Y + 0.02, bz + nz], [bx - nx, DOCK_Y + 0.02, bz - nz], [ax - nx, 0.13, az - nz], RAIL, 1);
    for (const s of [1, -1]) {
      const x0 = ax + nx * s, z0 = az + nz * s, x1 = bx + nx * s, z1 = bz + nz * s;
      b.both([x0, 1.05, z0], [x1, DOCK_Y + 0.95, z1], [x1, DOCK_Y + 1.03, z1], [x0, 1.13, z0], RAIL);
      for (let k = 0; k <= 4; k++) {
        const t = k / 4, x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t, y = 0.13 + (DOCK_Y - 0.13) * t;
        b.post(x, z, y, y + 0.95, 0.04, RAIL);
      }
    }
  }
}

// ------------------------------------------------------------ breakwaters, each with the nearest harbour or beach
const PLACES = [...Object.entries(HARBOURS), ...Object.entries(BEACHES)];
const nearest = (ring) => {
  let x = 0, z = 0;
  for (let i = 0; i < ring.length; i += 2) { x += ring[i]; z += ring[i + 1]; }
  x *= 2 / ring.length; z *= 2 / ring.length;
  let best = null, d = 1500;
  for (const [n, p] of PLACES) { const e = Math.hypot(p.at[0] - x, p.at[1] - z); if (e < d) { d = e; best = n; } }
  return best;
};
function moles(b, name) {
  const Y = -3.6;
  for (const line of MOLES.lines ?? []) {
    if (nearest(line) !== name) continue;
    for (let i = 0; i + 3 < line.length; i += 2) {
      const ax = line[i], az = line[i + 1], bx = line[i + 2], bz = line[i + 3], l = Math.hypot(bx - ax, bz - az);
      if (l < 0.2) continue;
      const nx = -(bz - az) / l, nz = (bx - ax) / l;
      const P = (x, z, o, y) => [x + nx * o, y, z + nz * o];
      b.floor(P(ax, az, 2.5, Y), P(bx, bz, 2.5, Y), P(bx, bz, -2.5, Y), P(ax, az, -2.5, Y), STONE, 1);
      for (const s of [1, -1]) b.both(P(ax, az, s * 2.5, Y), P(bx, bz, s * 2.5, Y), P(bx, bz, s * 4.5, -5.6), P(ax, az, s * 4.5, -5.6), STONE2);
      b.wall([ax + nx * 3, az + nz * 3], [bx + nx * 3, bz + nz * 3], -6, Y);
      b.wall([ax - nx * 3, az - nz * 3], [bx - nx * 3, bz - nz * 3], -6, Y);
    }
  }
  for (const ring of MOLES.areas ?? []) {
    if (nearest(ring) !== name) continue;
    const from = b.m.count;
    b.m.flat(ring.slice(), null, Y, 1, STONE[0], STONE[1], STONE[2], 0, null);
    // the same triangles to stand on
    const ix = b.m.ix, p = b.m.p;
    for (let k = ix.length - 1; k >= 2 && ix[k] >= from; k -= 3) {
      const v = [ix[k - 2], ix[k - 1], ix[k]].map((j) => [p[j * 3], p[j * 3 + 1], p[j * 3 + 2]]);
      const up = (v[1][2] - v[0][2]) * (v[2][0] - v[0][0]) - (v[1][0] - v[0][0]) * (v[2][2] - v[0][2]);
      b.c.tri(...v[0], ...v[up > 0 ? 1 : 2], ...v[up > 0 ? 2 : 1]);
    }
    for (const w of edges(ring)) { panel(b, w, 0, w.l, -6, Y, STONE2); b.wall(w.a, w.b, -6, Y); }
  }
}

function harbour(name) {
  const h = HARBOURS[name];
  return function* () {
    let herds = [];
    const value = yield* made(h.at[0], h.at[1], (b, fine) => {
      docks(b, h, fine);
      moles(b, name);
      const at = fleet(fine, b, h.boats);
      if (fine) herds = at.map((list, k) => ({ data: boat(k), at: new Float32Array(list) })).filter((q) => q.at.length);
    })();
    value.herds = herds;
    return value;
  };
}

// ------------------------------------------------------------ beaches
function chair(b, x, z, yaw, fine) {
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw), sx = -fz, sz = fx;
  const P = (a, s, y) => [x + fx * a + sx * s, y, z + fz * a + sz * s];
  if (!fine) { b.post(x, z, SAND, 2.9, 0.45, WHITE); return; }
  for (const a of [-1, 1]) for (const s of [-1, 1]) {
    const p = P(a * 0.85, s * 0.8, SAND), q = P(a * 0.45, s * 0.55, 2);
    for (const [dx, dz] of [[0.07, 0], [0, 0.07]]) b.both([p[0] - dx, p[1], p[2] - dz], [p[0] + dx, p[1], p[2] + dz], [q[0] + dx, q[1], q[2] + dz], [q[0] - dx, q[1], q[2] - dz], WHITE);
  }
  b.floor(P(0.6, -0.7, 2), P(0.6, 0.7, 2), P(-0.6, 0.7, 2), P(-0.6, -0.7, 2), WHITE);
  b.both(P(-0.5, -0.65, 2), P(-0.5, 0.65, 2), P(-0.68, 0.65, 3), P(-0.68, -0.65, 3), RED);
  for (const s of [-0.68, 0.68]) b.both(P(0.55, s, 2.35), P(-0.55, s, 2.35), P(-0.55, s, 2.45), P(0.55, s, 2.45), RED);
  b.c.post(x, z, 0.6, 2);
}

function parasol(b, x, z, k, fine) {
  const col = PARASOL[k], n = fine ? 8 : 4, r = 1.25, turn = x % 1 * 6.283;
  const rim = (i) => [x + Math.cos(turn + i / n * 6.283) * r, 1.85, z + Math.sin(turn + i / n * 6.283) * r];
  for (let i = 0; i < n; i++) {
    const c = i % 2 ? WHITE : col, top = [x, 2.3, z];
    b.both(rim(i), rim(i + 1), top, top, c);
  }
  if (!fine) return;
  b.post(x, z, SAND, 2.3, 0.035, WHITE);
  b.c.post(x, z, 0.08, 1.8);
  const c = Math.cos(turn), s = Math.sin(turn);
  const t = (a, o) => [x + c * a - s * o, SAND + 0.022, z + s * a + c * o];
  b.floor(t(0.5, -0.45), t(2.4, -0.45), t(2.4, 0.45), t(0.5, 0.45), PARASOL[(k + 2) % 6]);
}

function court(b, x, z) { // 8 x 16 m, the net across the middle
  const line = (x0, z0, x1, z1) => b.floor([x0, SAND + 0.02, z0], [x1, SAND + 0.02, z0], [x1, SAND + 0.02, z1], [x0, SAND + 0.02, z1], BLUE);
  for (const s of [-4, 4]) line(x + s - 0.06, z - 8, x + s + 0.06, z + 8);
  for (const s of [-8, 8]) line(x - 4, z + s - 0.06, x + 4, z + s + 0.06);
  for (const s of [-4.7, 4.7]) { b.post(x + s, z, SAND, 2.5, 0.06, WOOD); b.c.post(x + s, z, 0.1, 2.5); }
  for (const [y0, y1] of [[2.35, 2.43], [1.45, 1.5]]) b.both([x - 4.7, y0, z], [x + 4.7, y0, z], [x + 4.7, y1, z], [x - 4.7, y1, z], y0 > 2 ? WHITE : DARK);
  for (let s = -4.5; s <= 4.5; s += 0.5) b.both([x + s, 1.45, z], [x + s + 0.02, 1.45, z], [x + s + 0.02, 2.4, z], [x + s, 2.4, z], DARK);
}

function beach(name) {
  const h = BEACHES[name];
  return made(h.at[0], h.at[1], (b, fine) => {
    for (let i = 0; i < h.chairs.length; i += 3) chair(b, h.chairs[i], h.chairs[i + 1], h.chairs[i + 2] * Math.PI / 180, fine);
    for (let i = 0; i < h.parasols.length; i += 3) parasol(b, h.parasols[i], h.parasols[i + 1], h.parasols[i + 2], fine);
    for (let i = 0; i < h.nets.length; i += 3) court(b, h.nets[i], h.nets[i + 1]);
    moles(b, name);
    if (!fine) return;
    for (let i = 0; i < h.buoys.length; i += 2) {
      const x = h.buoys[i], z = h.buoys[i + 1], p = [[x - 0.3, -4.85, z], [x, -4.85, z + 0.3], [x + 0.3, -4.85, z], [x, -4.85, z - 0.3]];
      for (let j = 0; j < 4; j++) { b.tri(p[j], p[(j + 1) % 4], [x, -4.45, z], CAN); b.tri(p[(j + 1) % 4], p[j], [x, -5.2, z], CAN); }
    }
  });
}

// ------------------------------------------------------------ the two beach houses
// an upright prism on an outline: walls, a flat roof and the walls to bump into
function prism(b, ring, y0, y1, wall, top) {
  for (const w of edges(ring)) { panel(b, w, 0, w.l, y0, y1, wall); b.wall(w.a, w.b, y0, y1); }
  roof(b, ring, y1, top);
}
// a row of openings along every wall long enough, `o` out of it
function row(b, ring, y0, y1, wide, step, col, o = 0.06) {
  for (const w of edges(ring)) {
    const n = Math.floor((w.l - 1) / step);
    for (let i = 0; i < n; i++) { const c = w.l / 2 + (i - (n - 1) / 2) * step; panel(b, w, c - wide / 2, c + wide / 2, y0, y1, col, o); }
  }
}

function northHouse(b, fine) {
  const ring = HOUSES['North Avenue Beach House'];
  prism(b, ring, 0, 4.4, WHITE, DECK);
  for (const w of edges(ring)) { ledge(b, w, 4.4, 4.65, 0.5, BLUE); panel(b, w, 0, w.l, 0, 0.6, BLUE, 0.03); }
  if (fine) {
    row(b, ring, 1.1, 2.9, 1.6, 2.6, DARK);
    for (const w of edges(ring)) {
      for (let s = 0.3; s < w.l; s += 2.2) b.post(w.a[0] + w.t[0] * s, w.a[1] + w.t[1] * s, 4.65, 5.7, 0.04, WHITE);
      b.bar(w.a, w.b, 5.62, 5.7, 0.08, WHITE);
    }
  }
  // along the hull from the south-west end to the north-east: the bridge house and the two stacks
  const at = (s, o) => [106 + s * 0.858 + o * -0.514, -2751 + s * 0.514 + o * 0.858];
  const cabin = [at(36, -5), at(68, -5), at(68, 5), at(36, 5)].flat();
  prism(b, cabin, 4.4, 7.4, WHITE, DECK);
  if (fine) row(b, cabin, 5.5, 6.6, 0.9, 1.8, GLASS);
  for (const s of [44, 59]) {
    const [x, z] = at(s, 0), n = fine ? 14 : 6;
    const ring2 = (y) => Array.from({ length: n }, (_, i) => [x + Math.cos(i / n * 6.283) * 1.9, y, z + Math.sin(i / n * 6.283) * 1.9]);
    for (const [y0, y1, col] of [[7.4, 10.4, WHITE], [10.4, 11.6, RED], [11.6, 12.2, DARK]]) {
      const lo = ring2(y0), hi = ring2(y1);
      for (let i = 0; i < n; i++) b.quad(lo[(i + 1) % n], lo[i], hi[i], hi[(i + 1) % n], col);
    }
    b.m.flat(ring2(12.2).flatMap((p) => [p[0], p[2]]), null, 12.2, 1, DARK[0], DARK[1], DARK[2], 0, null);
  }
}

function southHouse(b, fine) {
  const ring = HOUSES['63rd Street Beach Pavilion'];
  prism(b, ring, 0, 6.8, CREAM, [186, 176, 156]);
  for (const w of edges(ring)) {
    ledge(b, w, 6.8, 7.3, 0.7, CREAM2);
    panel(b, w, 0, w.l, 0, 0.9, STONE, 0.04);
    if (!fine || w.l < 3) continue;
    const n = Math.max(1, Math.round(w.l / 4.2)), step = w.l / n;
    for (let i = 0; i <= n; i++) b.post(w.a[0] + w.t[0] * step * i + w.out[0] * 0.2, w.a[1] + w.t[1] * step * i + w.out[1] * 0.2, 0.9, 6.8, 0.28, CREAM2); // pilasters
    for (let i = 0; i < n; i++) { // the loggia's and the windows' arches, as dark openings
      const c = step * (i + 0.5), r = Math.min(1.25, step / 2 - 0.5);
      if (r < 0.4) continue;
      panel(b, w, c - r, c + r, 1.1, 4.1, DARK, 0.06);
      panel(b, w, c - r * 0.6, c + r * 0.6, 4.1, 4.1 + r * 0.55, DARK, 0.06);
      panel(b, w, c - r - 0.15, c + r + 0.15, 5.4, 5.55, CREAM2, 0.08);
    }
    // balustrade
    for (let s = 0.4; s < w.l; s += 0.9) b.post(w.a[0] + w.t[0] * s, w.a[1] + w.t[1] * s, 7.3, 8.1, 0.11, CREAM2);
    b.bar(w.a, w.b, 8.1, 8.28, 0.32, CREAM2);
  }
}

// ------------------------------------------------------------ Chicago Harbor Lighthouse
// on the breakwater's end, which the map draws as ground at street height
function light(b, fine) {
  const x = 2938, z = -38, n = fine ? 16 : 8, G = 0.12;
  const tier = (y0, y1, r0, r1, col) => {
    const P = (i, y, r) => [x + Math.cos(i / n * 6.283) * r, y, z + Math.sin(i / n * 6.283) * r];
    for (let i = 0; i < n; i++) b.quad(P(i + 1, y0, r0), P(i, y0, r0), P(i, y1, r1), P(i + 1, y1, r1), col);
    b.m.flat(Array.from({ length: n }, (_, i) => [P(i, 0, r1)[0], P(i, 0, r1)[2]]).flat(), null, y1, 1, col[0], col[1], col[2], 0, null);
  };
  tier(G, 5, 4.4, 4.4, WHITE);
  tier(5, 15.4, 3.5, 2.4, WHITE);
  tier(15.4, 15.8, 3.2, 3.2, DARK);
  tier(15.8, 18, 1.7, 1.7, fine ? GLASS : RED);
  tier(18, 19.8, 2, 0.2, RED);
  b.c.post(x, z, 3.6, 15);
  for (const [x0, x1] of [[2927, 2934], [2942, 2949]]) { // the keeper's buildings with their red roofs
    const house = [x0, -42, x1, -42, x1, -34, x0, -34];
    prism(b, house, G, 4, WHITE, WHITE);
    b.both([x0, 4, -42], [x1, 4, -42], [x1, 6, -38], [x0, 6, -38], RED);
    b.both([x0, 4, -34], [x1, 4, -34], [x1, 6, -38], [x0, 6, -38], RED);
    for (const s of [x0, x1]) { b.tri([s, 4, -42], [s, 4, -34], [s, 6, -38], WHITE); b.tri([s, 4, -34], [s, 4, -42], [s, 6, -38], WHITE); }
    if (fine) row(b, house, 1.2, 2.5, 0.8, 2, DARK);
  }
}

/** The build of one of src/sites.js's harbours, beaches, beach houses or the lighthouse. */
export function lakefront(name) {
  if (HARBOURS[name]) return harbour(name);
  if (BEACHES[name]) return beach(name);
  if (name === 'North Avenue Beach House') return made(150, -2720, northHouse);
  if (name === '63rd Street Beach House') return made(4335, 11942, southHouse);
  if (name === 'Chicago Harbor Lighthouse') return made(2938, -38, light);
  throw new Error(`no lakefront site ${name}`);
}
