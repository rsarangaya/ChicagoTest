// What makes each elevated station look like itself: canopies, station house trim, mezzanines, railings,
// stair handrails. Walkable and solid parts are boxes in city.json (tools/stations.py); everything here is
// visual, merged into four meshes by area so that off-screen ones are culled. Facts: docs/stations.md.
import { shove } from './clearance.js';
import * as THREE from 'three/webgpu';
import { vertexColor, normalWorld } from 'three/tsl';
import { STATIONS, LINES } from './cta.js';
import { FRONTS, LIFTS, CROSSWALKS, frontWall, crosswalk } from './stationmore.js';

const FLOOR = 7.6, IN = 1.6, TAU = Math.PI * 2;
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const lerp = (a, b, t) => add(a, add(b, a, -1), t);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// Triangle soup with flat normals and vertex colours. Rings run with increasing angle from +x to +z.
export class Soup {
  p = []; n = []; c = []; pivot = []; at = null;   // `at` pins following vertices to a wheel pivot
  tri(a, b, c, col) {
    const n = unit(cross(add(b, a, -1), add(c, a, -1))), k = new THREE.Color(col);
    for (const v of [a, b, c]) { this.p.push(...v); this.n.push(...n); this.c.push(k.r, k.g, k.b); this.pivot.push(...(this.at || v)); }
  }
  quad(a, b, c, d, col) { this.tri(a, b, c, col); this.tri(a, c, d, col); }
  both(a, b, c, d, col) { this.quad(a, b, c, d, col); this.quad(d, c, b, a, col); }
  cap(ring, col) {
    const m = ring.reduce((s, v) => add(s, v, 1 / ring.length), [0, 0, 0]);
    ring.forEach((v, i) => this.tri(m, ring[(i + 1) % ring.length], v, col));
  }
  loft(low, high, col, top = true) {
    low.forEach((v, i) => { const j = (i + 1) % low.length; this.quad(v, high[i], high[j], low[j], col); });
    if (top) this.cap(high, col);
  }
  beam(a, b, r, col, r1 = r, sides = 4, caps = true) {
    const d = unit(add(b, a, -1)), u = unit(cross(d, Math.abs(d[1]) > 0.9 ? [0, 0, 1] : [0, 1, 0])), v = cross(u, d);
    const ring = (m, s) => Array.from({ length: sides }, (_, i) => add(add(m, u, Math.cos(i / sides * TAU) * s), v, Math.sin(i / sides * TAU) * s));
    this.loft(ring(a, r), ring(b, r1), col, caps);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    return g;
  }
}

// One platform's frame: a = metres along from its centre, o = metres from the track towards the platform.
function frameOf(pl) {
  const half = pl.len / 2;
  const sample = (a) => {
    const t = Math.max(0, Math.min(19.999, (a + half) / pl.len * 20)), i = Math.floor(t);
    return [i, t - i];
  };
  const P = (a, o, y) => {
    const [i, f] = sample(a), q = pl.axis, x0 = q[i * 2], z0 = q[i * 2 + 1], dx = q[i * 2 + 2] - x0, dz = q[i * 2 + 3] - z0;
    const l = Math.hypot(dx, dz), over = a - Math.max(-half, Math.min(half, a));   // beyond the ends: straight on
    const x = x0 + dx * f + dx / l * over - dz / l * o * pl.side, z = z0 + dz * f + dz / l * over + dx / l * o * pl.side;
    // out of the trains' way: curves swing the cars out, and some platforms have a second track close behind
    // (asked at window height for all of it, so that a post moves as a whole and does not lean)
    const [mx, mz] = y > FLOOR - 0.05 && y < FLOOR + 3.6 ? shove(x, (pl.floor ?? FLOOR) + 1, z, y > FLOOR + 0.1 ? 0.1 : 0) : [0, 0];
    return [x + mx, y, z + mz];
  };
  const edge = (a) => { const [i, f] = sample(a); return pl.edge[i] + (pl.edge[i + 1] - pl.edge[i]) * f; };
  return { P, edge, half, floor: pl.floor ?? FLOOR, c: pl.cover, w: pl.w, mid: pl.mid, o1: IN + pl.w, oc: IN + pl.w / 2 };
}

const steps = (a0, a1, step, fn) => {
  const n = Math.max(1, Math.round((a1 - a0) / step));
  for (let i = 0; i < n; i++) fn(a0 + (a1 - a0) * i / n, a0 + (a1 - a0) * (i + 1) / n, i, n);
};
// a surface swept along the platform: profile = [[o, y], ...]; colour may depend on the bay and the segment
function sheet(m, f, a0, a1, profile, col, step = 6) {
  steps(a0, a1, step, (s, t, i) => {
    for (let k = 0; k + 1 < profile.length; k++) {
      const [o, y] = profile[k], [p, z] = profile[k + 1];
      m.both(f.P(s, o, y), f.P(t, o, y), f.P(t, p, z), f.P(s, p, z), typeof col === 'function' ? col(i, k, s) : col);
    }
  });
}
const fill = (m, f, a, profile, col) => {   // close the end of a swept roof
  const base = f.P(a, (profile[0][0] + profile.at(-1)[0]) / 2, Math.min(profile[0][1], profile.at(-1)[1]));
  for (let k = 0; k + 1 < profile.length; k++) {
    const p = f.P(a, ...profile[k]), q = f.P(a, ...profile[k + 1]);
    m.tri(base, p, q, col);
    m.tri(base, q, p, col);
  }
};
const arc = (o0, o1, y0, rise, n = 6) => Array.from({ length: n + 1 }, (_, i) => [o0 + (o1 - o0) * i / n, y0 + rise * Math.sin(Math.PI * i / n)]);

// ---------------------------------------------------------------- canopies
const flip = (m, f, pts, col) => m.both(...pts.map(([a, o, y]) => f.P(a, o, y)), col);
// (a long rail whose ends pass but whose middle would cross a track is left out; it holds nothing up)
const stick = (m, f, p, q, r, col, sides = 4) => {
  const a = f.P(...p), b = f.P(...q);
  if (a[1] < FLOOR + 1.5 && b[1] < FLOOR + 1.5 && Math.hypot(b[0] - a[0], b[2] - a[2]) > 1 && [0.2, 0.35, 0.5, 0.65, 0.8].some((t) => Math.hypot(...shove(a[0] + (b[0] - a[0]) * t, f.floor + 1, a[2] + (b[2] - a[2]) * t)) > 0.15)) return;
  m.beam(a, b, r, col, r, sides, false);
};
const bays = (f, c, step, fn) => steps(-c, c, step, (s, t, i, n) => { fn(s, t, i); if (i === n - 1) fn(t, null, n); });

// pitched corrugated roof on centre posts; `under` paints the underside; hipped ends
function gable(m, f, { roof, rib, trim, under, eave = 10.45, rise = 0.8, lattice }) {
  const lo = IN + 0.12, hi = f.o1 + 0.05, profile = [[lo, eave], [f.oc, eave + rise], [hi, eave]], c = f.c - 1.4;
  sheet(m, f, -c, c, profile, (i) => i % 2 ? roof : rib, 3.2);
  if (under) sheet(m, f, -c, c, profile.map(([o, y]) => [o, y - 0.07]), under);
  for (const e of [-1, 1]) {   // hips
    const top = [e * c, f.oc, eave + rise], a0 = [e * f.c, lo, eave], a1 = [e * f.c, hi, eave];
    flip(m, f, [[e * c, lo, eave], a0, top, top], roof);
    flip(m, f, [a0, a1, top, top], rib);
    flip(m, f, [a1, [e * c, hi, eave], top, top], roof);
  }
  for (const o of [lo, hi]) sheet(m, f, -f.c, f.c, [[o, eave + 0.02], [o, eave - 0.2]], trim);
  bays(f, f.c - 1.5, 9, (a) => {
    const half = (hi - lo) / 2, r = Math.min(1.1, half * 0.7);
    for (const k of [-1, 1]) {   // curved knee braces from the post up to the rafters on each side
      const end = [a, f.oc + k * r, eave + rise * (1 - r / half) - 0.1];
      stick(m, f, [a, f.oc, eave - 0.75], [a, f.oc + k * r * 0.4, eave - 0.2], 0.055, trim);
      stick(m, f, [a, f.oc + k * r * 0.4, eave - 0.2], end, 0.055, trim);
      stick(m, f, [a, f.oc, eave + rise - 0.1], end, 0.04, trim);
    }
  });
  if (lattice) steps(-c, c, 1.5, (s, t) => {   // lattice girders under the ridge
    stick(m, f, [s, f.oc, eave - 0.3], [t, f.oc, eave + 0.1], 0.03, trim, 3);
    stick(m, f, [s, f.oc, eave + 0.1], [t, f.oc, eave - 0.3], 0.03, trim, 3);
  });
}

// Washington/Wabash: a white wave. Dense curved ribs cantilever from columns at the back of each platform and reach
// to the platform edge; the height of their tips rises and falls along the block.
function ribs(m, f, phase) {
  const white = 0xf4f5f3, skin = 0xdfe9ea;
  const shape = (a) => {
    const w = Math.sin(a / 7.5 + phase) * 0.5 + 0.5, v = Math.sin(a / 17 + phase * 0.7) * 0.5 + 0.5;
    return [[0, f.o1 - 0.55, 10.5], [0.3, f.oc + 0.3, 11.1 + v * 0.9], [0.7, IN + 0.9, 11.2 + w * 1.7], [1.1, IN + 0.15, 10.5 + w * 3.1]]
      .map(([d, o, y]) => [a + d, o, y]);
  };
  steps(-f.c, f.c - 1.1, 1.45, (s, t, i) => {
    const p = shape(s), q = shape(t);
    for (let k = 0; k < 3; k++) {
      stick(m, f, p[k], p[k + 1], 0.085 - k * 0.015, white, 3);
      if (i % 2 === 0) { const r = shape(s + 2.9); flip(m, f, [p[k], r[k], r[k + 1], p[k + 1]].map(([a, o, y]) => [Math.min(a, f.c), o, y + 0.02]), i % 4 ? skin : white); }
    }
    stick(m, f, p[3], q[3], 0.05, white, 3);
    stick(m, f, p[0], [s, f.o1 + 0.05, 8.8], 0.05, white, 3);
  });
}

// Washington/Wells: flat white steel-and-glass roof over both platforms, open down the middle, windowed walls behind
function box(m, f, pl) {
  const white = 0xe9ecee, glass = 0xaec8d2, far = -f.mid, y = 11.5;
  sheet(m, f, -f.c, f.c, [[0.45, y], [f.o1 + 0.2, y]], 0xc9ced0);
  sheet(m, f, -f.c, f.c, [[f.o1 + 0.2, y], [f.o1 + 0.2, y - 0.4]], white);
  bays(f, f.c, 6, (a, b) => {
    stick(m, f, [a, far, y - 0.05], [a, f.o1, y - 0.05], 0.08, white);
    stick(m, f, [a, far, y - 0.6], [a, f.o1, y - 0.6], 0.06, white);
    for (let k = 0; k < 4; k++) {
      const o = far + (f.o1 - far) * k / 4, p = far + (f.o1 - far) * (k + 1) / 4;
      stick(m, f, [a, o, y - (k % 2 ? 0.05 : 0.6)], [a, p, y - (k % 2 ? 0.6 : 0.05)], 0.04, white, 3);
    }
    stick(m, f, [a, f.o1 - 0.05, FLOOR], [a, f.o1 - 0.05, y], 0.1, white);
    if (b === null || pl.rails.every(([u, v]) => a < u || b > v)) return;
    flip(m, f, [[a, f.o1 - 0.04, FLOOR], [b, f.o1 - 0.04, FLOOR], [b, f.o1 - 0.04, 8.9], [a, f.o1 - 0.04, 8.9]], white);
    flip(m, f, [[a, f.o1 - 0.04, 9.0], [b, f.o1 - 0.04, 9.0], [b, f.o1 - 0.04, 9.9], [a, f.o1 - 0.04, 9.9]], glass);
    stick(m, f, [a, f.o1 - 0.07, 9.95], [b, f.o1 - 0.07, 9.95], 0.06, white);
  });
}

// Clark/Lake and Merchandise Mart: flat white roof on transverse beams over the whole structure, skylight or gap in the middle
function full(m, f, { y, roof, frame, skylight }) {
  const far = -f.mid, out = f.o1 + 0.25;
  sheet(m, f, -f.c, f.c, [[0.75, y], [out, y - 0.1]], roof);
  sheet(m, f, -f.c, f.c, [[out, y - 0.1], [out, y - 0.55]], frame);
  if (skylight) {
    const sky = [[far, y + 0.1], [(far + 0.75) / 2, y + 1.1], [0.75, y]];
    sheet(m, f, -f.c, f.c, sky, (i) => i % 2 ? 0xa9c8d2 : 0xc8dee4, 2.4);
    for (const a of [-f.c, f.c]) fill(m, f, a, sky, frame);
  }
  bays(f, f.c, 5, (a) => {
    stick(m, f, [a, far, y - 0.3], [a, out, y - 0.3], 0.14, frame);
    stick(m, f, [a, f.o1 - 0.05, FLOOR], [a, f.o1 - 0.05, y - 0.3], 0.07, frame);
  });
}

// Harold Washington Library: a pitched green train shed on lattice trusses over both platforms, skylight on the ridge
function shed(m, f) {
  const green = 0x356857, light = 0x5c8c7c, glass = 0xc4dcd8, far = -f.mid, out = f.o1 + 0.3, mid = (far + out) / 2;
  const yAt = (o) => 11.5 + 2.2 * (1 - Math.abs(o - mid) / (out - mid));
  const profile = [out, mid + 0.8, mid - 0.8, far].map((o) => [o, yAt(o)]);
  sheet(m, f, -f.c, f.c, profile, (i, k) => k === 1 ? glass : i % 2 ? green : light, 4);
  for (const o of [out]) sheet(m, f, -f.c, f.c, [[o, 11.5], [o, 11.2]], green);
  bays(f, f.c, 8, (a) => {
    stick(m, f, [a, far, 11.35], [a, out, 11.35], 0.09, green);
    for (let k = 0; k < 6; k++) {
      const o = far + (out - far) * k / 6, p = far + (out - far) * (k + 1) / 6;
      stick(m, f, [a, o, yAt(o) - 0.12], [a, p, yAt(p) - 0.12], 0.08, green);
      stick(m, f, [a, o, 11.35], [a, o, yAt(o) - 0.12], 0.04, green, 3);
      stick(m, f, [a, o, k < 3 ? 11.35 : yAt(o) - 0.12], [a, p, k < 3 ? yAt(p) - 0.12 : 11.35], 0.04, green, 3);
    }
    stick(m, f, [a, f.o1 - 0.05, FLOOR], [a, f.o1 - 0.05, 11.4], 0.11, green);
  });
}

// Roosevelt: one flat corrugated canopy over the island on a row of sage-green columns (city.json boxes)
function island(m, f) {
  const green = 0x5e9c82, roof = 0xc9ccc6;
  const e = (a) => f.edge(a) - 0.25, i = IN + 0.35;
  steps(-f.c, f.c, 5, (s, t, k) => {
    flip(m, f, [[s, i, 11.15], [t, i, 11.15], [t, e(t), 11.35], [s, e(s), 11.35]], k % 2 ? roof : 0xbfc3bd);
    for (const [a, o] of [[i, i], [e(s), e(t)]].map((q, j) => j ? q : [i, i])) stick(m, f, [s, a, 10.95], [t, o, 10.95], 0.1, green);
    stick(m, f, [s, i, 11.0], [s, e(s), 11.15], 0.09, green);
    stick(m, f, [s, i + 0.8, 11.05], [s, e(s), 10.4], 0.05, green);
  });
}

// Clinton: grey steel canopies, and teal glazing along the outer sides toward the east end
function clinton(m, f, pl) {
  const teal = 0x4e9494, steel = 0xc4c9cc, east = f.P(f.half, 0, 0)[0] > f.P(-f.half, 0, 0)[0] ? 1 : -1;
  sheet(m, f, -f.c, f.c, [[IN + 0.2, 10.75], [f.o1 + 0.2, 10.4]], (i) => i % 2 ? 0x8d9598 : 0x989fa2, 3);
  sheet(m, f, -f.c, f.c, [[IN + 0.2, 10.77], [IN + 0.2, 10.5]], steel);
  bays(f, f.c, 4.5, (a) => stick(m, f, [a, IN + 0.2, 10.55], [a, f.o1 + 0.2, 10.2], 0.09, steel));
  steps(8, f.c, 2.4, (s, t) => {
    const a = east * s, b = east * (t - 0.12);
    if (pl.taken.some(([u, v]) => Math.max(a, b) > u && Math.min(a, b) < v)) return;
    flip(m, f, [[a, f.o1 - 0.06, 8.75], [b, f.o1 - 0.06, 8.75], [b, f.o1 - 0.06, 10.3], [a, f.o1 - 0.06, 10.3]], 0x8cc4c6);
    stick(m, f, [a, f.o1 - 0.06, FLOOR], [a, f.o1 - 0.06, 10.4], 0.07, teal);
  });
}

const CANOPY = {
  'Sedgwick': (m, f) => gable(m, f, { roof: 0xe2e4e0, rib: 0xd2d5d1, trim: 0x4a342c, under: 0x6a5448, rise: 0.75 }),
  'Chicago': (m, f) => gable(m, f, { roof: 0xe2e4e0, rib: 0xd2d5d1, trim: 0x5a3a2e, under: 0x74584a, rise: 0.75 }),
  'Merchandise Mart': (m, f) => full(m, f, { y: 11.2, roof: 0xcfd0cc, frame: 0xdcd9cc }),
  'Clinton': clinton,
  'Clark/Lake': (m, f) => full(m, f, { y: 13.9, roof: 0xd9dcda, frame: 0xeceeec, skylight: true }),
  'State/Lake': (m, f) => gable(m, f, { roof: 0x9aa0a4, rib: 0x8c9296, trim: 0xc9a868, under: 0x7d858c, rise: 0.9 }),
  'Washington/Wabash': (m, f, pl, i) => ribs(m, f, i * 2.2),
  'Adams/Wabash': (m, f, pl) => {
    gable(m, f, { roof: 0xdcdcd4, rib: 0xc6c8c0, trim: 0xe8e8e0, under: 0xc4c6bc, rise: 0.85 });
    sheet(m, f, -13, 13, [[IN + 0.3, 10.55], [f.oc, 11.36], [f.o1, 10.5]], 0xa9c8d0, 2.6);   // skylights over Adams St
  },
  'Harold Washington Library': shed,
  'LaSalle/Van Buren': (m, f) => gable(m, f, { roof: 0xe6e8e6, rib: 0xd4d6d4, trim: 0xd8d8d0, under: 0xb8bab4, rise: 0.9 }),
  'Quincy': (m, f) => gable(m, f, { roof: 0xb9bcbc, rib: 0xa9adae, trim: 0x6e3028, under: 0x5e2c26, rise: 0.8, lattice: true }),
  'Washington/Wells': box,
  'Roosevelt': island,
};
const PLANKS = new Set(['Sedgwick', 'Chicago', 'Merchandise Mart', 'Clinton', 'Clark/Lake', 'State/Lake', 'Adams/Wabash', 'LaSalle/Van Buren', 'Quincy', 'Washington/Wells']);
const RAIL = {
  'Sedgwick': 0x9aa2a6, 'Chicago': 0x8c9498, 'Merchandise Mart': 0xe4e6e6, 'Clinton': 0x5c9c9a, 'Clark/Lake': 0xe2e4e2, 'State/Lake': 0xe4e2da,
  'Washington/Wabash': 0xc9d2d4, 'Adams/Wabash': 0xe8e8e0, 'Harold Washington Library': 0x7a3a2c, 'LaSalle/Van Buren': 0xf0eee6, 'Quincy': 0x6e3028,
  'Washington/Wells': 0xd4d8da, 'Roosevelt': 0xa8b4b0,
};
const PICKETS = new Set(['LaSalle/Van Buren', 'Merchandise Mart', 'Washington/Wabash']);   // upright-bar fences

// height of the first thing drawn since vertex triple `from` straight above (x, y, z), or null
function above(m, from, [x, y, z]) {
  let best = null;
  const p = m.p;
  for (let i = from; i < p.length; i += 9) {
    const ax = p[i] - x, az = p[i + 2] - z, bx = p[i + 3] - x, bz = p[i + 5] - z, cx = p[i + 6] - x, cz = p[i + 8] - z;
    const u = bx * cz - bz * cx, v = cx * az - cz * ax, w = ax * bz - az * bx, d = u + v + w;
    if (!d || (u < 0 || v < 0 || w < 0) && (u > 0 || v > 0 || w > 0)) continue;
    const h = (u * p[i + 1] + v * p[i + 4] + w * p[i + 7]) / d;
    if (h > y && (best === null || h < best)) best = h;
  }
  return best;
}

// a lift's shaft on an island platform: glazed on a steel frame, the door at its south end, a flat cap
function liftShaft(m, f, { a, len, wide }) {
  const steel = 0xaab0b4, pane = 0x9fc0cc, top = 10.35;
  const a0 = a - len / 2, a1 = a + len / 2, o0 = f.oc - wide / 2, o1 = f.oc + wide / 2;
  const c = [[a0, o0], [a1, o0], [a1, o1], [a0, o1]];
  c.forEach(([u, v], i) => {
    const [s, t] = c[(i + 1) % 4], P = (x, y, k = 0) => f.P(u + (s - u) * x, v + (t - v) * x, y);
    stick(m, f, [u, v, FLOOR], [u, v, top], 0.07, steel);
    flip(m, f, [[u, v, FLOOR], [s, t, FLOOR], [s, t, top], [u, v, top]], pane);
    for (const y of [FLOOR + 0.12, 8.7, top - 0.1]) m.beam(P(0, y), P(1, y), 0.05, steel, 0.05, 4, false);
    stick(m, f, [(u + s) / 2, (v + t) / 2, FLOOR], [(u + s) / 2, (v + t) / 2, top], 0.03, steel);
  });
  const e = a1 + 0.03;   // the door, a finger proud of the end
  flip(m, f, [[e, f.oc - 0.55, FLOOR], [e, f.oc + 0.55, FLOOR], [e, f.oc + 0.55, 9.75], [e, f.oc - 0.55, 9.75]], 0x747c82);
  stick(m, f, [e + 0.01, f.oc, FLOOR], [e + 0.01, f.oc, 9.75], 0.015, 0x30363a);
  flip(m, f, [[a0 - 0.12, o0 - 0.12, top], [a1 + 0.12, o0 - 0.12, top], [a1 + 0.12, o1 + 0.12, top], [a0 - 0.12, o1 + 0.12, top]], 0x6a7278);
}

// ---------------------------------------------------------------- platform fittings shared by all stations
function fittings(m, f, pl, name, from) {
  const col = RAIL[name], o = f.o1 - 0.07;
  const strip = (a0, a1, v0, v1, y, c) => {
    const q = [[a0, v0], [a0, v1], [a1, v1], [a1, v0]].map(([a, v]) => f.P(a, v, y));
    m.quad(...(pl.side > 0 ? q : q.reverse()), c);
  };
  steps(-f.half, f.half, 3, (s, t) => strip(s, t, IN, IN + 0.55, FLOOR + 0.03, 0x2f7fd0));   // blue tactile edge
  if (PLANKS.has(name)) steps(-f.half, f.half, 1.3, (s, t, i) => {   // weathered timber decking
    m.quad(...[[s, IN + 0.55], [s, f.o1 - 0.02], [t - 0.05, f.o1 - 0.02], [t - 0.05, IN + 0.55]].map(([a, v]) => f.P(a, v, FLOOR + 0.015))
      [pl.side > 0 ? 'slice' : 'reverse'](), [0x8a7a6b, 0x7c6e62, 0x93826f][i * 7 % 3]);
  });
  for (const [a0, a1] of pl.rails) {   // posts and bars under the solid top rail
    const pickets = PICKETS.has(name);
    steps(a0, a1, pickets ? 0.7 : 2.4, (s, t, i, n) => {
      for (const a of i === n - 1 ? [s, t] : [s]) stick(m, f, [a, o, FLOOR], [a, o, 8.4], pickets ? 0.03 : 0.05, col, 3);
    });
    if (!pickets) for (const y of [7.85, 8.12]) steps(a0, a1, 6, (s, t) => stick(m, f, [s, o, y], [t, o, y], 0.03, col, 3));
  }
  const po = pl.island ? 0 : 0.5;
  pl.benches.forEach((a, k) => {   // back rest and legs; the seat is a city.json box, at benchAt from the track
    const v = pl.benchAt[k];
    const wood = name === 'Quincy' || name === 'LaSalle/Van Buren' ? 0x6a4a34 : name === 'Roosevelt' ? 0xd8d6cc : 0xb8c0c4;
    flip(m, f, [[a - 0.9, v + 0.2, 8.15], [a + 0.9, v + 0.2, 8.15], [a + 0.9, v + 0.27, 8.55], [a - 0.9, v + 0.27, 8.55]], wood);
  });
  // the railings of tools/platforms_place.mjs (ends, stair wells, walkways), and posts under the map's bare rail bars.
  // Plain beams: they stand on the edge of a floor, which is out of the trains' way.
  for (const [ax, az, bx, bz, y] of pl.guards ?? []) {
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 1.8));
    for (let i = 0; i <= n; i++) {
      const x = ax + (bx - ax) * i / n, z = az + (bz - az) * i / n;
      m.beam([x, y, z], [x, y + 1.12, z], 0.045, col, 0.045, 3, false);
    }
    for (const [h, t] of [[1.1, 0.055], [0.75, 0.03], [0.4, 0.03]]) m.beam([ax, y + h, az], [bx, y + h, bz], t, col, t, 3, false);
  }
  for (const [x, z, y] of pl.posts ?? []) m.beam([x, y, z], [x, y + 0.78, z], 0.045, col, 0.045, 3, false);
  for (const a of pl.breaks) {   // glazed windbreak: frame and panes around the city.json screen
    const frame = name === 'Roosevelt' ? 0x5e9c82 : col;
    const v = (pl.island ? f.edge(a) - 1 : f.o1 - (po && ['Sedgwick', 'Chicago', 'State/Lake', 'Adams/Wabash', 'LaSalle/Van Buren', 'Quincy'].includes(name) ? 0.45 : 0.95)) + 0.22;
    for (const k of [-1.25, -0.42, 0.42, 1.25]) stick(m, f, [a + k, v, FLOOR], [a + k, v, 9.95], name === 'Roosevelt' ? 0.08 : 0.04, frame);
    flip(m, f, [[a - 1.2, v, 8.3], [a + 1.2, v, 8.3], [a + 1.2, v, 9.8], [a - 1.2, v, 9.8]], 0xb4d0d6);
    flip(m, f, [[a - 1.35, v - 0.7, 10.0], [a + 1.35, v - 0.7, 10.0], [a + 1.35, v + 0.12, 10.05], [a - 1.35, v + 0.12, 10.05]], frame);
  }
  // lamps: pendant globes under the old canopies, tube lights under the others, lamp posts where there is no roof
  const pendant = name === 'Quincy' || name === 'Harold Washington Library';
  steps(-f.c + 3, f.c - 3, 12, (s) => {
    const v = pl.island ? f.edge(s) - 1.4 : f.oc + 0.7, y = 10.15;
    // hung from the roof overhead; where the canopy leaves a gap there is no lamp
    const roof = above(m, from, f.P(s, v, 10.3));
    if (roof === null || roof > 14.5) return;
    stick(m, f, [s, v, pendant ? y : 10.25], [s, v, roof], 0.025, 0x33302c, 3);
    if (pendant) m.beam(f.P(s, v, y - 0.14), f.P(s, v, y), 0.16, 0xfff2cc, 0.24, 6);
    else stick(m, f, [s - 0.6, v, 10.25], [s + 0.6, v, 10.25], 0.07, 0xfdf8e4);
  });
  for (const e of [-1, 1]) for (let a = f.c + 4; a < f.half - 1; a += 9) {
    const v = pl.island ? f.edge(e * a) - 0.3 : f.o1 - 0.25;
    stick(m, f, [e * a, v, FLOOR], [e * a, v, 10.8], 0.06, 0x8c949a);
    stick(m, f, [e * a, v, 10.8], [e * a, v - 0.7, 10.95], 0.04, 0x8c949a);
    m.beam(f.P(e * a, v - 0.7, 10.82), f.P(e * a, v - 0.7, 10.98), 0.2, 0xe8e6da, 0.1, 5);
  }
  for (const s of pl.signs) {   // the two legs of each name board (the board itself is drawn from cta.js)
    const rx = Math.cos(s.yaw) * 0.8, rz = -Math.sin(s.yaw) * 0.8;
    for (const k of [-1, 1]) m.beam([s.x + rx * k, FLOOR, s.z + rz * k], [s.x + rx * k, s.y + 0.3, s.z + rz * k], 0.04, col, 0.04, 4, false);
  }
  for (const [fx, fz, tx, tz, w, y0, y1] of pl.flights) {   // handrails and stringers
    const l = Math.hypot(tx - fx, tz - fz), nx = -(tz - fz) / l * (w / 2 - 0.04), nz = (tx - fx) / l * (w / 2 - 0.04);
    for (const k of [-1, 1]) {
      const at = (t, h) => [fx + (tx - fx) * t + nx * k, y0 + (y1 - y0) * t + h, fz + (tz - fz) * t + nz * k];
      m.beam(at(0, 1.15), at(1, 1.0), 0.06, col, 0.06, 4, false);
      m.beam(at(0.04, 0.05), at(1, -0.3), 0.1, name === 'Quincy' ? 0x6e3028 : 0x8a8e8c, 0.1, 4, false);
      steps(0, 1, 0.19, (t) => m.beam(at(t + 0.02, 0), at(t + 0.02, 1.12), 0.035, col, 0.035, 3, false));
    }
  }
}

// an open or enclosed room hung under the tracks; each platform draws its half
function mezzanine(m, f, a0, a1, wall, trim) {
  const far = -f.mid, out = f.o1 - 0.4;
  steps(a0, a1, 2.5, (s, t) => {
    flip(m, f, [[s, out, 3.8], [t, out, 3.8], [t, out, 5.55], [s, out, 5.55]], wall);
    stick(m, f, [s, out, 3.6], [s, out, 5.55], 0.07, trim);
  });
  flip(m, f, [[a0, far, 3.8], [a1, far, 3.8], [a1, out, 3.8], [a0, out, 3.8]], trim);
  for (const a of [a0, a1]) flip(m, f, [[a, far, 3.8], [a, out, 3.8], [a, out, 5.55], [a, far, 5.55]], wall);
  stick(m, f, [a0, out, 3.75], [a1, out, 3.75], 0.12, trim);
}
const MEZZANINE = {   // [from, to] along the platform as shares of its half length
  'Washington/Wabash': [-0.85, 0.85, 0xa9c8ce, 0xe6e9e9],
  'Adams/Wabash': [-0.2, 0.2, 0xd8d8d0, 0xb8b8ae],
  'Washington/Wells': [-0.22, 0.22, 0x9fb6be, 0xc9ced1],
  'Clinton': [0.2, 0.55, 0x8cc4c6, 0x4e9494],
  'Merchandise Mart': [-0.15, 0.15, 0x9aa0a0, 0xd8d8d2],
};

// ---------------------------------------------------------------- station houses (the walls are city.json boxes)
const HOUSE = {
  quincy: { trim: 0x8e453a, dark: 0x56251f, roof: 0xbfc2c2, pane: 0x2e3c42, door: 0xa4622c },
  lasalle: { trim: 0xf2f0e6, dark: 0xb9b7ab, roof: 0xeceeec, pane: 0x3c4446, door: 0xa8a698 },
  peak: { trim: 0xe6e6de, dark: 0x9a9a92, roof: 0xc2c6c6, pane: 0x44545c, door: 0x8a8e8c },
  chicago: { trim: 0x6e787e, dark: 0x565e64, roof: 0x8c9498, pane: 0xa8c4cc, door: 0x565e64 },
  sedgwick: { trim: 0x96848a, dark: 0x5c2e26, roof: 0x5c2e26, pane: 0x35454c, door: 0xb06c2e },
  library: { trim: 0x6f8c96, dark: 0x4a626c, roof: 0x356857, pane: 0xaccad0, door: 0x4a626c },
  libtower: { trim: 0xd8d0bc, dark: 0x6c3628, roof: 0x356857, pane: 0x40584e },
  lift: { trim: 0xe4e8ea, dark: 0xaab4b8, roof: 0xe4e8ea, pane: 0xb4d2da },
  tower: { trim: 0x8c9498, dark: 0x6e3a26, roof: 0x8c9498, pane: 0xa8c4cc },
  silver: { trim: 0xdfe3e6, dark: 0x8a9298, roof: 0xc6cbd0, pane: 0x8fb4c2 },
  pylon: { trim: 0xd4d8da, dark: 0x8a9094, roof: 0xd4d8da, pane: 0x2a5a94 },
  gen: { trim: 0xd8d4c8, dark: 0x5c5650, roof: 0x8c9094, pane: 0x40525a, door: 0x3c5a74 },
};
function house(m, h) {
  const s = HOUSE[h.kind], u = [h.nz, 0, -h.nx], n = [h.nx, 0, h.nz];
  const P = (a, o, y) => [h.x + u[0] * a + n[0] * o, y, h.z + u[2] * a + n[2] * o];   // o > 0: the front
  const W = h.w / 2, D = h.d / 2, top = h.y1, hollow = h.y0 > 5;
  const panel = (a0, a1, o, y0, y1, col) => m.both(P(a0, o, y0), P(a1, o, y0), P(a1, o, y1), P(a0, o, y1), col);
  const side = (o0, o1, a, y0, y1, col) => m.both(P(a, o0, y0), P(a, o1, y0), P(a, o1, y1), P(a, o0, y1), col);
  const band = (y0, y1, out, col) => {   // a course all round
    for (const k of [-1, 1]) { panel(-W - out, W + out, k * (D + out), y0, y1, col); side(-D - out, D + out, k * (W + out), y0, y1, col); }
  };
  const hip = (y, rise, over, col) => {
    const c = Math.max(0, W - D), e = [[-W - over, -D - over], [W + over, -D - over], [W + over, D + over], [-W - over, D + over]].map(([a, o]) => P(a, o, y));
    const r0 = P(-c, 0, y + rise), r1 = P(c, 0, y + rise);
    for (const [a, b, c0, d] of [[e[0], e[1], r1, r0], [e[2], e[3], r0, r1], [e[1], e[2], r1, r1], [e[3], e[0], r0, r0]]) m.both(a, b, c0, d, col);
  };
  const window = (a, o, y, wd, ht, arched) => {
    const k = Math.sign(o);
    panel(a - wd / 2 - 0.12, a + wd / 2 + 0.12, o + k * 0.04, y - 0.12, y + ht + 0.12, s.trim);
    panel(a - wd / 2, a + wd / 2, o + k * 0.07, y, y + ht, s.pane);
    panel(a - 0.03, a + 0.03, o + k * 0.09, y, y + ht, s.trim);
    panel(a - wd / 2, a + wd / 2, o + k * 0.09, y + ht * 0.5, y + ht * 0.5 + 0.06, s.trim);
    if (!arched) { panel(a - wd / 2 - 0.2, a + wd / 2 + 0.2, o + k * 0.1, y + ht + 0.12, y + ht + 0.3, s.dark); return; }
    for (let i = 0; i < 6; i++) {
      const q = (j, r) => P(a + Math.cos(Math.PI * j / 6) * r, o + k * 0.08, y + ht + Math.sin(Math.PI * j / 6) * r);
      m.both(q(i, wd / 2), q(i, wd / 2 + 0.2), q(i + 1, wd / 2 + 0.2), q(i + 1, wd / 2), s.trim);
      m.tri(P(a, o + k * 0.075, y + ht), q(i, wd / 2), q(i + 1, wd / 2), s.pane);
      m.tri(P(a, o + k * 0.075, y + ht), q(i + 1, wd / 2), q(i, wd / 2), s.pane);
    }
  };
  if (h.kind === 'quincy' || h.kind === 'lasalle' || h.kind === 'peak') {
    const q = h.kind === 'quincy';
    band(top - 0.1, top + 0.15, 0.3, s.dark);                    // projecting cornice
    band(top - 0.55, top - 0.4, 0.08, s.trim);
    band(FLOOR - 0.15, FLOOR, 0.1, s.dark);
    band(6.2, 6.4, 0.12, s.dark);                                // plate girder under the floor
    hip(top + 0.15, q ? 0.75 : h.kind === 'peak' ? 1.3 : 0.9, 0.25, s.roof);
    const bays = Math.max(3, Math.round(h.w / 2.3));
    for (let i = 0; i <= bays; i++) {                            // pilasters with caps, cartouches over them
      const a = -W + h.w * i / bays;
      for (const k of [-1, 1]) {
        panel(a - 0.14, a + 0.14, k * (D + 0.07), 6.4, top - 0.55, s.trim);
        panel(a - 0.2, a + 0.2, k * (D + 0.09), top - 0.8, top - 0.6, s.dark);
        if (q) panel(a - 0.22, a + 0.22, k * (D + 0.32), top + 0.1, top + 0.42, s.trim);
      }
    }
    for (let i = 0; i < bays; i++) {   // street side: tall framed windows. Platform side: windows between the doors
      const a = -W + h.w * (i + 0.5) / bays;
      window(a, -D, FLOOR + 0.9, 0.95, 1.55);
      panel(a - 0.55, a + 0.55, -D - 0.05, 6.55, 7.3, s.trim);
      if (Math.abs(Math.abs(a) - W / 2) > 1.15) window(a, D, FLOOR + 0.9, 0.85, 1.4);
    }
    for (const k of [-1, 1]) for (const o of [-0.8, 0.8]) {   // end windows
      side(o - 0.45, o + 0.45, k * (W + 0.05), FLOOR + 0.9, FLOOR + 2.4, s.trim);
      side(o - 0.35, o + 0.35, k * (W + 0.07), FLOOR + 1, FLOOR + 2.3, s.pane);
    }
    for (const a of [-W / 2, W / 2]) {   // the two doorways: frame, transom and a leaf standing open inward
      for (const e of [-0.82, 0.82]) panel(a + e - 0.09, a + e + 0.09, D + 0.08, FLOOR, FLOOR + 2.9, s.dark);
      panel(a - 0.9, a + 0.9, D + 0.09, FLOOR + 2.5, FLOOR + 2.62, s.dark);
      panel(a - 0.72, a + 0.72, D + 0.06, FLOOR + 2.64, FLOOR + 2.95, s.pane);
      side(D - 1.5, D - 0.24, a - 0.73, FLOOR, FLOOR + 2.45, s.door);
      side(D - 1.3, D - 0.45, a - 0.7, FLOOR + 1.3, FLOOR + 2.2, s.pane);
    }
    band(5.1, 6.2, 0.04, s.trim);                                // deep riveted girder carrying the house
    band(5.1, 5.28, 0.14, s.dark);
    for (let a = -W + 0.5; a < W; a += 0.55) for (const k of [-1, 1]) panel(a - 0.04, a + 0.04, k * (D + 0.07), 5.35, 6.15, s.dark);
    for (const a of [-W + 0.3, W - 0.3]) {   // steel columns and braces down to the street
      m.beam(P(a, -D + 0.3, 0), P(a, -D + 0.3, 6.2), 0.3, s.dark, 0.2, 4, false);
      m.beam(P(a, -D + 0.3, 4.4), P(a * 0.45, -D + 0.3, 6.15), 0.11, s.dark, 0.11, 4, false);
      m.beam(P(a, -D + 0.3, 6), P(a, D, 6), 0.16, s.dark);
    }
    m.beam(P(-W, -D + 0.3, 6), P(W, -D + 0.3, 6), 0.2, s.dark);
    if (q) {   // the old mezzanine walk under the house, with its two closed-off stairs
      m.beam(P(-W, -D + 0.3, 3.7), P(W, -D + 0.3, 3.7), 0.18, s.dark);
      for (const k of [-1, 1]) {
        for (const y of [0, 1.0]) m.beam(P(k * 1, -D + 0.1, 5 + y), P(k * (W - 0.4), -D + 0.1, 3.75 + y), y ? 0.06 : 0.16, s.trim);
        for (let t = 0; t <= 1; t += 0.125) { const a = k * (1 + (W - 1.4) * t), y = 5 - 1.25 * t; m.beam(P(a, -D + 0.1, y), P(a, -D + 0.1, y + 1), 0.035, s.trim, 0.035, 3, false); }
      }
    }
    return;
  }
  if (h.kind === 'chicago') {   // glass and grey mesh fare house with a flat roof
    band(top - 0.25, top + 0.1, 0.25, s.roof);
    hip(top + 0.1, 0.25, 0.3, s.roof);
    for (let a = -W; a <= W + 0.01; a += h.w / 6) for (const k of [-1, 1]) panel(a - 0.05, a + 0.05, k * (D + 0.06), 6.2, top, s.dark);
    steps(-W + 0.1, W - 0.1, 1.5, (a, b) => panel(a + 0.1, b - 0.1, -D - 0.04, FLOOR + 0.3, top - 0.5, s.pane));
    for (const a of [-W / 2, W / 2]) panel(a - 0.75, a + 0.75, D + 0.05, FLOOR + 2.55, top - 0.4, s.pane);
    for (const a of [-W + 0.3, W - 0.3]) m.beam(P(a, -D + 0.3, 0), P(a, -D + 0.3, 6.2), 0.18, 0x9aa0a4, 0.18, 4, false);
    return;
  }
  if (h.kind === 'sedgwick') {   // 1900 brick front: terra-cotta columns, arched windows, two pairs of wooden doors
    band(top - 0.35, top + 0.1, 0.22, s.trim);
    band(top + 0.1, top + 0.75, 0, s.dark);
    band(0.1, 0.8, 0.08, s.trim);
    const bays = 5;
    for (let i = 0; i <= bays; i++) {
      const a = -W + h.w * i / bays;
      for (const k of [-1, 1]) { panel(a - 0.2, a + 0.2, k * (D + 0.1), 0.8, top - 0.35, s.trim); panel(a - 0.28, a + 0.28, k * (D + 0.12), top - 0.8, top - 0.55, s.trim); }
    }
    for (let i = 0; i < bays; i++) {
      const a = -W + h.w * (i + 0.5) / bays;
      if (i % 2 === 0) { window(a, D, 1.2, 1.3, 2.1, true); window(a, -D, 1.2, 1.3, 2.1, true); continue; }
      for (const k of [1, -1]) {   // doors on both faces
        const at = (out) => k * (D + out);
        panel(a - 0.95, a + 0.95, at(0.05), 0.12, 3.6, s.trim);
        panel(a - 0.8, a - 0.03, at(0.09), 0.12, 2.8, s.door);
        panel(a + 0.03, a + 0.8, at(0.09), 0.12, 2.8, s.door);
        panel(a - 0.8, a + 0.8, at(0.09), 2.9, 3.4, s.pane);
        for (const e of [-0.42, 0.42]) panel(a + e - 0.25, a + e + 0.25, at(0.11), 1.4, 2.5, s.pane);
      }
    }
    return;
  }
  if (h.kind === 'library') {   // glazed steel front over brick, green metal canopy along the pavement
    band(top - 0.3, top + 0.1, 0.2, s.dark);
    hip(top + 0.1, 1.5, 0.35, s.roof);
    steps(-W, W, 2, (a, b) => {
      for (const k of [-1, 1]) { panel(a + 0.15, b - 0.15, k * (D + 0.04), 1.3, top - 0.5, s.pane); panel(a - 0.08, a + 0.08, k * (D + 0.07), 0.12, top, s.trim); panel(a + 0.15, b - 0.15, k * (D + 0.08), 2.8, 2.9, s.trim); }
    });
    m.both(P(-W - 1, D, 3.5), P(W + 1, D, 3.5), P(W + 1, D + 2.4, 2.9), P(-W - 1, D + 2.4, 2.9), s.roof);
    for (let a = -W - 0.8; a <= W + 0.9; a += (h.w + 1.6) / 3) m.beam(P(a, D + 2.2, 0.12), P(a, D + 2.2, 2.95), 0.14, 0xd8d0bc, 0.14, 6, false);
    return;
  }
  if (h.kind === 'libtower') {   // brick tower with stone courses and a green pyramid roof
    for (const y of [1, 4.6, 8, 11.6]) band(y, y + 0.3, 0.1, s.trim);
    band(top - 0.2, top + 0.15, 0.3, s.roof);
    hip(top + 0.15, 1.8, 0.35, s.roof);
    for (const k of [-1, 1]) { window(0, k * D, 8.8, 1.6, 1.6, true); window(0, k * D, 5.4, 1.4, 1.6); }
    return;
  }
  if (h.kind === 'pylon') {   // grey entrance towers with a blue name panel, facing both ways along Roosevelt Road
    band(top - 0.2, top, 0.15, s.dark);
    for (const k of [-1, 1]) {
      panel(-W + 0.3, W - 0.3, k * (D + 0.04), top - 2.6, top - 0.8, s.pane);
      for (let i = 0; i < 3; i++) panel(-0.95 + i * 0.7, -0.45 + i * 0.7, k * (D + 0.07), top - 2, top - 1.4, 0xffffff);
    }
    return;
  }
  if (h.kind === 'silver') {   // Roosevelt: a brushed steel and glass entrance with a deep curved eyebrow
    band(0.05, 0.35, 0.08, s.dark);
    steps(-W, W, 1.5, (a, b) => { for (const k of [-1, 1]) { panel(a + 0.1, b - 0.1, k * (D + 0.05), 0.45, 3.1, s.pane); panel(a - 0.05, a + 0.05, k * (D + 0.08), 0.35, 3.3, s.trim); } });
    band(3.3, top, 0.1, s.roof);
    for (const k of [-1, 1]) {   // doors and the eyebrow on both faces
      for (const a of [-1.0, 1.0]) panel(a - 0.08, a + 0.08, k * (D + 0.1), 0.12, 2.8, s.dark);
      panel(-1.0, 1.0, k * (D + 0.1), 2.7, 2.8, s.dark);
      const eave = (j) => [-W - 0.3 + (h.w + 0.6) * j / 6, k * (D + 0.5 + Math.sin(j / 6 * Math.PI) * 0.9)];
      for (let j = 0; j < 6; j++) {
        const [a, o] = eave(j), [b, p] = eave(j + 1);
        for (const y of [3.45, top]) m.both(P(a, k * D, y), P(b, k * D, y), P(b, p, y), P(a, o, y), s.roof);
        m.both(P(a, o, 3.45), P(b, p, 3.45), P(b, p, top), P(a, o, top), s.trim);
      }
    }
    return;
  }
  if (h.kind === 'tower' && h.w < 4) {   // Chicago (Brown): orange lift towers, a glass strip up the front, a slanted glass cap
    for (const k of [-1, 1]) {
      panel(-W * 0.45, W * 0.45, k * (D + 0.05), 0.6, top, s.pane);
      for (let y = 1.6; y < top; y += 1.3) panel(-W * 0.45, W * 0.45, k * (D + 0.07), y, y + 0.07, s.trim);
      panel(-0.04, 0.04, k * (D + 0.08), 0.6, top, s.trim);
    }
    const a = -W, b = W, hi = top + 1.9, lo = top + 0.5;
    m.both(P(a, -D, hi), P(b, -D, lo), P(b, D, lo), P(a, D, hi), s.pane);
    for (const k of [-1, 1]) { m.both(P(a, k * D, top), P(b, k * D, top), P(b, k * D, lo), P(a, k * D, hi), s.pane); m.beam(P(a, k * D, hi), P(b, k * D, lo), 0.07, s.trim, 0.07, 4, false); }
    m.both(P(a, -D, top), P(a, D, top), P(a, D, hi), P(a, -D, hi), s.pane);
    return;
  }
  band(top - 0.2, top + 0.1, 0.15, s.roof);   // glazed lift shafts and the brick tower at Chicago Ave
  for (let y = 0.8; y < top - 0.5; y += 1.6) {
    for (const k of [-1, 1]) {
      panel(-W * 0.6, W * 0.6, k * (D + 0.05), y, y + 1.4, s.pane);
      side(-D * 0.6, D * 0.6, k * (W + 0.05), y, y + 1.4, s.pane);
    }
  }
}

function bridge(m, b, name) {
  const [ax, az, bx, bz] = b, l = Math.hypot(bx - ax, bz - az), nx = -(bz - az) / l, nz = (bx - ax) / l;
  const P = (t, o, y) => [ax + (bx - ax) * t + nx * o, y, az + (bz - az) * t + nz * o];
  const clark = name === 'Clark/Lake', col = clark ? 0xeceeec : 0xe4e4dc;
  for (const o of [-1.24, 1.24]) {
    steps(0, 1, 0.1, (s, t, i, n) => {
      for (const x of i === n - 1 ? [s, t] : [s]) m.beam(P(x, o, 11.4), P(x, o, 13.6), 0.07, col, 0.07, 4, false);
      m.both(P(s, o, 11.4), P(t, o, 11.4), P(t, o, 12.3), P(s, o, 12.3), col);
      if (clark) m.both(P(s, o, 12.6), P(t, o, 12.6), P(t, o, 13.4), P(s, o, 13.4), 0xaac6ce);
    });
    m.beam(P(0, o, 11.05), P(1, o, 11.05), 0.2, col);
  }
  for (const k of [-1, 1]) m.both(P(0, k * 1.45, 13.6), P(1, k * 1.45, 13.6), P(1, 0, 14), P(0, 0, 14), clark ? 0xd9dcda : 0xd0d2ca);
}

export function addStations(scene, camera) {
  for (const _ of stationSteps(scene, camera));
}
/** The same, one area at a time, for a caller with other things to do in between. */
export function* stationSteps(scene, camera) {
  const AREAS = [['Sedgwick', 'Chicago', 'Merchandise Mart'], ['Clinton', 'Washington/Wells', 'Quincy', 'LaSalle/Van Buren'],
    ['Clark/Lake', 'State/Lake', 'Washington/Wabash', 'Adams/Wabash'], ['Harold Washington Library', 'Roosevelt']];
  const material = new THREE.MeshLambertNodeMaterial({ vertexColors: true });
  material.emissiveNode = vertexColor().rgb.mul(normalWorld.y.negate().max(0).mul(0.32));   // bounce light under roofs
  for (const names of AREAS) {
    const m = new Soup();
    for (const st of STATIONS.filter((s) => !s.gen && names.includes(s.name))) {
      st.platforms.forEach((pl, i) => {
        const f = frameOf(pl), mz = MEZZANINE[st.name], from = m.p.length;
        CANOPY[st.name](m, f, pl, i);
        fittings(m, f, pl, st.name, from);
        if (mz) mezzanine(m, f, mz[0] * f.half, mz[1] * f.half, mz[2], mz[3]);
      });
      for (const h of st.houses) house(m, h);
      if (st.bridge) bridge(m, st.bridge, st.name);
    }
    const mesh = new THREE.Mesh(m.geometry(), material);
    mesh.castShadow = mesh.receiveShadow = true;
    scene.add(mesh);
    (scene.userData.roofs ??= []).push(mesh); // the train view keeps out of the roofs (camera.js)
    yield;
  }
  addOutlying(scene, material, camera);
}

// ---------------------------------------------------------------- stations outside downtown (cta.js `gen`)
// Everything is drawn as if the platform were at FLOOR, then moved to its real height.
const HEX = (c) => parseInt(c.slice(1), 16);

// Belmont and Fullerton (2009): pale steel posts, translucent roofs that rise toward the back of the platform
function northside(m, f, pl) {
  const steel = 0xd6dade, roof = 0xc4d4da, rib = 0xaebfc8;
  const mid = pl.island ? f.oc : f.o1 - 0.6;
  const sides = pl.island ? [[mid, IN + 0.3], [mid, f.o1 - 0.3]] : [[mid, IN + 0.3]];
  for (const [o, edge] of sides) {
    sheet(m, f, -f.c, f.c, [[o, 10.55], [edge, 11.5]], (i) => i % 2 ? roof : rib, 2.4);
    bays(f, f.c, 7, (a) => {
      stick(m, f, [a, o, 10.5], [a, edge, 11.45], 0.09, steel);
      stick(m, f, [a, o, 9.6], [a, (o + edge) / 2, 10.95], 0.05, steel);
    });
    sheet(m, f, -f.c, f.c, [[edge, 11.52], [edge, 11.3]], steel);
  }
  bays(f, f.c, 7, (a) => {
    stick(m, f, [a, mid, FLOOR], [a, mid, 10.6], 0.11, steel);
    if (!pl.island) stick(m, f, [a, f.o1 - 0.1, FLOOR], [a, f.o1 - 0.1, 11.3], 0.09, steel);
  });
  screens(m, f, pl, steel);
}
// Garfield (Green): the flights are roofed over, white sloping canopies on thin frames
function covered(m, pl, roof = 0xeceeee, frame = 0xc4c8ca, post = 0xd8dcdc) {
  for (const [fx, fz, tx, tz, w, y0, y1] of pl.flights) {
    const l = Math.hypot(tx - fx, tz - fz), nx = -(tz - fz) / l * (w / 2 + 0.15), nz = (tx - fx) / l * (w / 2 + 0.15);
    const at = (t, k, h) => [fx + (tx - fx) * t + nx * k, y0 + (y1 - y0) * t + h, fz + (tz - fz) * t + nz * k];
    m.both(at(0, -1, 2.7), at(1, -1, 2.7), at(1, 1, 2.7), at(0, 1, 2.7), roof);
    for (const k of [-1, 1]) {
      m.beam(at(0, k, 2.66), at(1, k, 2.66), 0.09, frame, 0.09, 4, false);
      for (let j = 0; j <= 4; j++) m.beam(at(j / 4, k, 0), at(j / 4, k, 2.7), 0.06, post, 0.06, 4, false);
    }
  }
}
// Wilson (2017): wide white steel canopies that curve over the platform
function wilson(m, f) {
  const white = 0xeef0f0;
  const profile = arc(IN + 0.3, f.o1 - 0.3, 10.4, 1.5, 8);
  sheet(m, f, -f.c, f.c, profile, (i, k) => k === 3 || k === 4 ? 0xbcd4dc : white, 3);
  bays(f, f.c, 6, (a) => {
    for (let k = 0; k + 1 < profile.length; k++) stick(m, f, [a, profile[k][0], profile[k][1] - 0.08], [a, profile[k + 1][0], profile[k + 1][1] - 0.08], 0.09, white);
    stick(m, f, [a, f.oc, FLOOR], [a, f.oc, 11.8], 0.15, white, 8);
  });
}
// Ashland on Lake and Conservatory: gabled roofs with a little painted gable tower, after the 1893 Lake Street houses
function victorian(m, f, pl, wall, trim, roof, tower, under = trim) {
  gable(m, f, { roof, rib: roof - 0x080808, trim, under, rise: 0.95, lattice: true });
  if (!tower) return;
  const o = f.o1 - 0.9, d = 0.8;
  for (const k of [-1, 1]) {
    flip(m, f, [[-2.2, o + k * d, 10.5], [2.2, o + k * d, 10.5], [2.2, o + k * d, 12.0], [-2.2, o + k * d, 12.0]], wall);
    flip(m, f, [[k * 2.2, o - d, 10.5], [k * 2.2, o + d, 10.5], [k * 2.2, o + d, 12.0], [k * 2.2, o - d, 12.0]], wall);
    flip(m, f, [[-2.4, o + k * (d + 0.15), 12.0], [2.4, o + k * (d + 0.15), 12.0], [0, o, 14.2], [0, o, 14.2]], k > 0 ? trim : wall);
    flip(m, f, [[k * 2.4, o - d, 12.0], [k * 2.4, o + d, 12.0], [0, o, 14.2], [0, o, 14.2]], roof);
    for (const a of [-1.3, 0, 1.3]) flip(m, f, [[a - 0.4, o + k * (d + 0.02), 10.8], [a + 0.4, o + k * (d + 0.02), 10.8], [a + 0.4, o + k * (d + 0.02), 11.7], [a - 0.4, o + k * (d + 0.02), 11.7]], 0x31444c);
  }
  stick(m, f, [0, o, 14.1], [0, o, 15.3], 0.08, trim);
}
// 35th-Bronzeville-IIT and Garfield on the South Side: arched roofs on riveted steel, glazed back
function southside(m, f, roof, frame) {
  const profile = arc(IN + 0.25, f.o1 - 0.1, 10.35, 1.0);
  sheet(m, f, -f.c, f.c, profile, (i) => i % 2 ? roof : roof - 0x0a0a0a, 3);
  bays(f, f.c, 6, (a) => {
    for (let k = 0; k + 1 < profile.length; k++) stick(m, f, [a, ...profile[k]], [a, ...profile[k + 1]], 0.07, frame);
    stick(m, f, [a, f.oc, FLOOR], [a, f.oc, 11.3], 0.1, frame);
  });
}
// 95th/Dan Ryan: deep flat roof with a red edge, glazed wind walls
function ryan95(m, f, pl) {
  const red = 0xb02a30, roof = 0xd4d8da;
  sheet(m, f, -f.c, f.c, [[IN + 0.3, 11.2], [f.oc, 11.55], [f.o1 - 0.3, 11.2]], roof);
  for (const o of [IN + 0.3, f.o1 - 0.3]) sheet(m, f, -f.c, f.c, [[o, 11.22], [o, 10.7]], red);
  bays(f, f.c, 8, (a) => stick(m, f, [a, f.oc, FLOOR], [a, f.oc, 11.5], 0.14, 0x8c949a));
  for (const o of [IN + 0.3, f.o1 - 0.3]) sheet(m, f, -f.c, f.c, [[o, 10.72], [o, 10.6]], 0xd4d8da);
  screens(m, f, pl, 0x8c949a);
}
// Midway: grey roof on green steel beams pierced with round holes
function midway(m, f) {
  const green = 0x3f7a66, roof = 0xb8bcbc;
  sheet(m, f, -f.c, f.c, [[IN + 0.2, 11.25], [f.o1 - 0.2, 11.55]], (i) => i % 4 === 1 ? 0xbcd4dc : roof, 3);
  for (const o of [IN + 0.8, f.o1 - 0.8]) {
    for (const y of [10.55, 11.15]) sheet(m, f, -f.c, f.c, [[o, y], [o, y + 0.16]], green);
    steps(-f.c, f.c, 1.6, (s) => stick(m, f, [s, o, 10.7], [s + 0.35, o, 11.15], 0.09, green));
  }
  bays(f, f.c, 9, (a) => { stick(m, f, [a, f.oc, FLOOR], [a, f.oc, 11.3], 0.16, 0xe4e6e6); stick(m, f, [a, IN + 0.8, 10.6], [a, f.o1 - 0.8, 10.6], 0.08, green); });
}

// roofs over the Loop's street stairs: sheet, edge beam, posts
const STAIR_ROOF = {
  'Quincy': [0xb9bcbc, 0x6e3028, 0x6e3028], 'Harold Washington Library': [0x356857, 0x4a626c, 0x4a626c],
  'Washington/Wabash': [0xeef0ee, 0xf4f5f3, 0xf4f5f3], 'LaSalle/Van Buren': [0xdcdace, 0x8a8a80, 0x8a8a80],
};
const SPECIAL = {
  // Kimball (2007): long white canopies over both platforms
  'Kimball/Brown': (m, f) => gable(m, f, { roof: 0xf0f2f0, rib: 0xdfe3e2, trim: 0x8a9092, under: 0xc9cecd, rise: 0.55 }),
  'Belmont/Red': northside, 'Fullerton/Red': northside, 'Wilson/Red': wilson,
  ...Object.fromEntries(['Jarvis', 'Morse', 'Loyola', 'Granville', 'Thorndale'].map((n) => [`${n}/Red`, (m, f, pl, i, line) => gullwing(m, f, pl, line)])),
  ...Object.fromEntries(['Lawrence', 'Argyle', 'Berwyn', 'Bryn Mawr'].map((n) => [`${n}/Red`, (m, f, pl, i, line) => rpm(m, f, pl, line)])),
  ...Object.fromEntries(['Southport', 'Paulina', 'Addison', 'Irving Park', 'Montrose', 'Damen', 'Western', 'Armitage', 'Diversey', 'Wellington'].map((n) => [`${n}/Brown`, ravenswood])),
  ...Object.fromEntries(['Indiana', '43rd', '47th', '51st', 'King Drive', 'Cottage Grove', 'Halsted', 'Ashland/63rd'].map((n) => [`${n}/Green`,
    (m, f, pl) => { southside(m, f, 0xd4d8d4, 0x6a7478); screens(m, f, pl, 0x6a7478); }])),
  'Damen/Blue': damen, 'Cermak-McCormick Place/Green': cermak, 'Morgan/Green': morgan,
  'Ashland/Green': (m, f, pl, i) => victorian(m, f, pl, 0x5e7a60, 0xeae6d8, 0x6a7468, i === 0),
  'Conservatory-Central Park Drive/Green': (m, f, pl, i) => conservatory(m, f, pl, i),
  'Howard/Red': (m, f, pl) => howard(m, f, pl),
  '35th-Bronzeville-IIT/Green': (m, f, pl) => { southside(m, f, 0xc8ccc8, 0x3c4448); screens(m, f, pl, 0x3c4448); },
  'Garfield/Green': (m, f, pl) => { southside(m, f, 0xe2e4e2, 0x9aa2a8); screens(m, f, pl, 0xe2e4e2); covered(m, pl); },
  '95th/Dan Ryan/Red': ryan95, 'Midway/Orange': midway,
};
const BY_TYPE = {
  elevated: (m, f, pl, i, line, n) => gable(m, f, { roof: n % 2 ? 0xd9dcda : 0xaeb2b4, rib: n % 2 ? 0xcacdcb : 0xa0a4a6, trim: line, under: 0x7d858c, rise: 0.8 }),
  embankment: (m, f, pl, i, line) => {
    sheet(m, f, -f.c, f.c, [[IN + 0.25, 11.15], [f.o1 - 0.1, 11.25]], 0xc6c9c6);
    for (const o of [IN + 0.25, f.o1 - 0.1]) sheet(m, f, -f.c, f.c, [[o, 11.2], [o, 10.9]], line);
    bays(f, f.c, 9, (a) => stick(m, f, [a, IN + 0.25, 11.05], [a, f.o1 - 0.1, 11.15], 0.08, 0x6a7278));
  },
  median: (m, f, pl, i, line) => expressway(m, f, pl, i, line),
  street: (m, f, pl, i, line) => gable(m, f, { roof: 0x8a4a3a, rib: 0x7c4234, trim: line, under: 0x6a5448, rise: 0.7 }),
};

// a subway entrance: the flight painted down into the pavement, globe lamps and a sign; O'Hare has its glass-block walls
function entrance(m, s) {
  const { x, z } = s.entrance;
  const flat = (x0, x1, z0, z1, y, c) => m.quad([x0, y, z0], [x0, y, z1], [x1, y, z1], [x1, y, z0], c);
  for (let i = 0; i < 10; i++) {
    const shade = 0x60 - i * 8;
    flat(x + 2.4 - (i + 1) * 0.47, x + 2.4 - i * 0.47, z - 1.05, z + 1.05, 0.135, shade * 0x010101);
  }
  for (const k of [-1, 1]) {
    m.beam([x + 2.5, 0, z + k * 1.2], [x + 2.5, 2.3, z + k * 1.2], 0.05, 0x2f4438, 0.05, 4);
    m.beam([x + 2.5, 2.3, z + k * 1.2], [x + 2.5, 2.6, z + k * 1.2], 0.14, 0xe8f0d8, 0.1, 6);
  }
  const line = HEX(LINES.find((l) => s.lines.includes(l.name))?.color ?? '#444444');
  m.both([x + 2.62, 2.0, z - 1.1], [x + 2.62, 2.0, z + 1.1], [x + 2.62, 2.5, z + 1.1], [x + 2.62, 2.5, z - 1.1], line);
  if (s.lines.includes('Red')) for (const k of [-1, 1]) {
    for (const y of [1.2, 1.45]) m.beam([x - 2.5, y, z + k * 1.22], [x + 2.5, y, z + k * 1.22], 0.045, 0xc22a30, 0.045, 6);
    for (let a = -2.5; a <= 2.51; a += 1.25) m.beam([x + a, 0, z + k * 1.22], [x + a, 1.45, z + k * 1.22], 0.05, 0xc22a30, 0.05, 6, false);
  }
  if (s.pavilion) return pavilion(m, s, line);
  if (s.name === 'O\'Hare') {
    for (let i = 0; i < 12; i++) for (let j = 0; j < 6; j++) {
      const a = x - 2.4 + i * 0.4, y = 1.2 + j * 0.4;
      for (const k of [-1.2, 1.2]) m.both([a, y, z + k], [a + 0.36, y, z + k], [a + 0.36, y + 0.36, z + k], [a, y + 0.36, z + k], (i + j) % 2 ? 0xbcd6dc : 0xa4c4cc);
    }
    for (const [dx, dz] of [[-2.6, -1.35], [-2.6, 1.35], [2.5, -1.35], [2.5, 1.35]]) m.beam([x + dx, 0, z + dz], [x + dx, 3.6, z + dz], 0.12, 0xb8302c, 0.12, 8);
    flat(x - 3.2, x + 3.2, z - 1.9, z + 1.9, 3.6, 0xdfe4e6);
    flat(x + 3.2, x - 3.2, z - 1.9, z + 1.9, 3.85, 0x8a9296);
    for (const dz of [-1.9, 1.9]) m.both([x - 3.2, 3.55, z + dz], [x + 3.2, 3.55, z + dz], [x + 3.2, 3.9, z + dz], [x - 3.2, 3.9, z + dz], line);
    for (let j = 0; j < 7; j++) for (let k = 0; k < 8; k++) {   // the glass-block wall at the back
      const b = z - 1.2 + k * 0.3, y = 0.2 + j * 0.4;
      m.both([x - 2.45, y, b], [x - 2.45, y, b + 0.27], [x - 2.45, y + 0.36, b + 0.27], [x - 2.45, y + 0.36, b], (j + k) % 2 ? 0xbcd6dc : 0x9cc0ca);
    }
  }
}

// a glass headhouse: posts and rails over the glazed walls of city.json (glass blocks at O'Hare), a lit roof edge
function pavilion(m, s, line) {
  const { x, z } = s.entrance, { w, d, h } = s.pavilion, W = w / 2 + 0.02, D = d / 2 + 0.02, frame = 0xeef0f2;
  const blocks = s.name === 'O\'Hare';
  const wall = (x0, z0, x1, z1) => {
    const l = Math.hypot(x1 - x0, z1 - z0), n = Math.round(l / 1.6), ux = (x1 - x0) / l, uz = (z1 - z0) / l;
    for (let i = 0; i <= n; i++) m.beam([x0 + ux * l * i / n, 0, z0 + uz * l * i / n], [x0 + ux * l * i / n, h, z0 + uz * l * i / n], 0.06, frame, 0.06, 4, false);
    for (const y of blocks ? [0.2, 1.2, 2.2, 3.2] : [0.25, 2.6]) m.beam([x0, y, z0], [x1, y, z1], 0.05, frame, 0.05, 4, false);
  };
  for (const e of [-1, 1]) { wall(x - W, z + e * D, x + W, z + e * D); }
  wall(x - W, z - D, x - W, z + D);
  for (const e of [-1, 1]) m.beam([x + W, 0, z + e * D], [x + W, h, z + e * D], 0.14, frame, 0.14, 8, false);
  for (const e of [-1, 1]) m.both([x - W - 0.4, h - 0.02, z + e * (D + 0.42)], [x + W + 0.4, h - 0.02, z + e * (D + 0.42)], [x + W + 0.4, h + 0.3, z + e * (D + 0.42)], [x - W - 0.4, h + 0.3, z + e * (D + 0.42)], line);
  m.both([x + W + 0.42, h - 0.02, z - D - 0.4], [x + W + 0.42, h - 0.02, z + D + 0.4], [x + W + 0.42, h + 0.3, z + D + 0.4], [x + W + 0.42, h + 0.3, z - D - 0.4], line);
}

// IIT's stainless tube around the Green Line beside the campus center (not a station, but it belongs to the line)
function iitTube(m) {
  const green = LINES.filter((l) => l.name === 'Green');
  const xAt = (l, z) => {
    for (let i = 0; i + 3 < l.pts.length; i += 2) {
      const a = l.pts[i + 1], b = l.pts[i + 3];
      if ((a - z) * (b - z) <= 0 && a !== b) return l.pts[i] + (l.pts[i + 2] - l.pts[i]) * (z - a) / (b - a);
    }
    return null;
  };
  const ring = (z) => {
    const xs = green.slice(0, 2).map((l) => xAt(l, z)).filter((v) => v !== null);
    if (!xs.length) return null;
    const cx = xs.reduce((a, b) => a + b, 0) / xs.length, rx = (Math.max(...xs) - Math.min(...xs)) / 2 + 3.6;
    return Array.from({ length: 17 }, (_, i) => {
      const t = i / 16 * TAU;
      return [cx + Math.cos(t) * rx, 9.2 + Math.sin(t) * 3.6, z];
    });
  };
  for (let z = 5835; z < 5995; z += 4) {
    const a = ring(z), b = ring(z + 3.8);
    if (a && b) for (let i = 0; i < 16; i++) m.both(a[i], a[i + 1], b[i + 1], b[i], (z - 5835) % 12 ? (i % 2 ? 0xc4c8ca : 0xb2b8bc) : 0xe4e8ea);
  }
  for (let z = 5850; z < 5995; z += 32) {   // the concrete piers that carry it over the line
    const a = ring(z);
    if (!a) continue;
    const xs = a.map((v) => v[0]), x0 = Math.min(...xs) - 0.5, x1 = Math.max(...xs) + 0.5;
    for (const x of [x0, x1]) m.beam([x, 0, z], [x, 9.4, z], 0.55, 0xb9b6ae, 0.45, 8);
  }
}

// A station house over its plain city.json walls: glazed bays, doors, a roof edge in the line's colour. `ring` is the
// mapped footprint, running counter-clockwise in x,z.
const HOUSES = {
  '95th/Dan Ryan': { ceiling: 0xe6e8e6, frame: 0xdfe2e4, glass: 0x6f9aae, fascia: 0xc22a30, over: 1.5, full: true, lattice: true },
  'Howard': { frame: 0xeceef0, glass: 0x7da0ae, fascia: 0xeceef0, over: 1.3, full: true },
  'Midway': { frame: 0x3f7a66, glass: 0x89aab4, fascia: 0x3f7a66, over: 0.7, full: true },
  'Wilson': { frame: 0xe8ecee, glass: 0x7fa4b4, fascia: 0xeef0f0, over: 0.8, full: true },   // the glass house of 2017
  'Conservatory-Central Park Drive': { frame: 0x4f9a94, glass: 0x31444c, fascia: 0x4f9a94, over: 0.45 },
  '35th-Bronzeville-IIT': { frame: 0xaab2b6, glass: 0x6c8c98, fascia: 0x5c4636, over: 0.4 },
  'Garfield': { frame: 0xe6e8e6, glass: 0x7b9aa6, fascia: 0xe6e8e6, over: 0.6, full: true },
  'Belmont': { skin: 0x9a4a34, frame: 0x2e3a40, glass: 0x7fa4b4, fascia: 0xd0d4d8, over: 0.5, full: true },
  'Cermak-McCormick Place': { skin: 0xc2c8cc, frame: 0xeef0f2, glass: 0x7fa4b4, fascia: 0xd8dde0, over: 0.9, full: true },
  'Morgan': { skin: 0x7a848a, frame: 0xd8dde0, glass: 0x8fbcc0, fascia: 0xd8dde0, over: 0.6, full: true },
  'Kimball': { skin: 0xbab2a2, frame: 0x8a9092, glass: 0x5c7884, fascia: 0xd8d4c8, over: 1.4, full: true },
  'Addison/Red': { skin: 0xb49a76, frame: 0xaab0b4, glass: 0x40525a, fascia: 0x8c7a60, over: 0.3 },   // tan brick, stainless steel
  'Damen/Blue': { skin: 0x84392c, frame: 0xd8cdb4, glass: 0x31444c, fascia: 0xd8cdb4, over: 0.35, arches: true },
  'Western/Blue': { skin: 0xe6e2d4, frame: 0x33463c, glass: 0x40585c, fascia: 0xd8d2c0, over: 0.3 },
  ...Object.fromEntries(['Jarvis', 'Morse', 'Loyola', 'Granville', 'Thorndale'].map((n) => [`${n}/Red`, { skin: 0xc0a67a, frame: 0xece4d0, glass: 0x40525a, fascia: 0xece4d0, over: 0.3 }])),
  ...Object.fromEntries(['Lawrence', 'Argyle', 'Berwyn', 'Bryn Mawr'].map((n) => [`${n}/Red`, { skin: 0xdcdcd6, frame: 0xf2f4f4, glass: 0x7da4b2, fascia: 0xf2f4f4, over: 0.9, full: true }])),
  'Garfield/1892': { skin: 0x8a4434, frame: 0xd8cdb4, glass: 0x31444c, fascia: 0x6a4a34, over: 0.7, arches: true, bay: true },
  'Fullerton': { skin: 0x8a3a2a, frame: 0x2e3a40, glass: 0x7fa4b4, fascia: 0xd0d4d8, over: 0.5, full: true },
};
function ceiling(m, h, col) {   // under a house carried on the structure: a pale soffit
  const pts = [];
  for (let i = 0; i < h.ring.length; i += 2) pts.push(new THREE.Vector2(h.ring[i], h.ring[i + 1]));
  for (const t of THREE.ShapeUtils.triangulateShape(pts, [])) {
    const [a, b, c] = t.map((i) => [pts[i].x, h.y0 - 0.03, pts[i].y]);
    m.both(a, b, c, c, col);
  }
}
function stationHouse(m, st, h, line) {
  const median = st.type === 'median';
  const s = HOUSES[h.style] ?? st.lines.map((l) => HOUSES[`${st.name}/${l}`]).find(Boolean) ?? HOUSES[st.name] ?? { frame: 0xe4e2da, glass: 0x4a6472, fascia: line, over: median ? 0.9 : 0.35, full: median };
  const r = h.ring, n = r.length / 2, base = h.y0 || 0, top = h.y1 - base;
  if (base && s.ceiling !== undefined) ceiling(m, h, s.ceiling);
  const key = `${st.name}/${st.lines[0]}`, at = frontWall(r, key);
  for (let i = 0; i < n; i++) {
    const x0 = r[i * 2], z0 = r[i * 2 + 1], x1 = r[(i + 1) % n * 2], z1 = r[(i + 1) % n * 2 + 1];
    const l = Math.hypot(x1 - x0, z1 - z0);
    if (l < 0.6) continue;
    const ux = (x1 - x0) / l, uz = (z1 - z0) / l;
    // on a wall the trains pass close by, everything is painted nearly flat (o > 0: out of the house)
    const flat = [0, 0.25, 0.5, 0.75, 1].some((f) => {
      const [nx, nz] = shove(x0 + (x1 - x0) * f + uz * 0.12, (st.floor ?? FLOOR) + 1, z0 + (z1 - z0) * f - ux * 0.12);
      return nx || nz;
    }) ? 0.2 : 1;
    const P = (a, o, y) => { const out = o <= 0.1 ? o * flat : o; return [x0 + ux * a + uz * out, y + base, z0 + uz * a - ux * out]; };
    const panel = (a0, a1, o, y0, y1, col) => m.both(P(a0, o, y0), P(a1, o, y0), P(a1, o, y1), P(a0, o, y1), col);
    // the roof edge and the underside of its overhang
    // (no further over a track than there is room for)
    let o = s.over;
    const over = (a) => { const q = P(a, o, 0), [mx, mz] = shove(q[0], (st.floor ?? FLOOR) + 1, q[2]); return mx || mz; };
    while (o > 0.05 && [0, 0.25, 0.5, 0.75, 1].some((f) => over(-o * 0.7 + (l + o * 1.4) * f))) o -= 0.15;
    o = Math.max(0.05, o);
    const a0 = -o * 0.7, a1 = l + o * 0.7;
    m.both(P(0, 0, top), P(l, 0, top), P(a1, o, top), P(a0, o, top), 0xc8cacc);
    panel(a0, a1, o, top - 0.05, top + 0.4, s.fascia);
    if (s.fascia !== line) panel(a0, a1, o + 0.02, top - 0.05, top + 0.08, line);
    if (s.lattice) for (let a = 0; a + 1.4 <= l; a += 1.4) {   // the diagonal grid under the eaves
      m.beam(P(a, 0.05, top - 0.04), P(a + 1.4, o - 0.05, top - 0.04), 0.05, 0x9aa0a4, 0.05, 3, false);
      m.beam(P(a + 1.4, 0.05, top - 0.04), P(a, o - 0.05, top - 0.04), 0.05, 0x9aa0a4, 0.05, 3, false);
    }
    if (s.skin !== undefined) panel(0, l, 0.015, 0, top, s.skin);   // the wall's own material over the plain city.json wall
    if (s.bay && i === at) for (let k = 0; k < 6; k++) {   // the half cone of roof over the bay at the front
      const q = (j) => P(l / 2 - Math.cos(j / 6 * Math.PI) * 2.6, Math.sin(j / 6 * Math.PI) * 1.7, 3.15);
      m.both(q(k), q(k + 1), P(l / 2, 0.02, 4.5), P(l / 2, 0.02, 4.5), 0x55463c);
    }
    if (l < 2.2) continue;
    if (base) panel(0, l, 0.02, -0.35, 0.05, s.fascia);
    const bays = Math.max(1, Math.floor(l / 2.4)), w = l / bays, door = i === at && !base ? bays >> 1 : -1, wide = i === at && FRONTS[key] ? 1 : 0;   // a front with three pairs of doors
    const head = s.full ? top - 0.7 : Math.min(2.9, top - 0.8), sill = s.full ? 0.25 : 0.7;
    if (head < 1.6) continue;
    for (let b = 0; b < bays; b++) {
      const a = w * b + w / 2, hw = s.full ? w / 2 - 0.06 : Math.min(0.85, w / 2 - 0.3);
      if (door >= 0 && Math.abs(b - door) <= wide) {   // double doors in a deep frame
        panel(a - 1.15, a + 1.15, 0.05, 0.13, 2.85, s.frame);
        for (const k of [-1, 1]) { panel(a + k * 0.5 - 0.45, a + k * 0.5 + 0.45, 0.08, 0.14, 2.45, 0x252e34); panel(a + k * 0.5 - 0.3, a + k * 0.5 + 0.3, 0.1, 1.0, 2.25, s.glass); }
        panel(a - 1.0, a + 1.0, 0.09, 2.5, 2.75, s.glass);
      } else {
        panel(a - hw - 0.1, a + hw + 0.1, 0.04, sill - 0.1, head + 0.1, s.frame);
        panel(a - hw, a + hw, 0.06, sill, head, s.glass);
        panel(a - 0.04, a + 0.04, 0.08, sill, head, s.frame);
        if (head - sill > 2) panel(a - hw, a + hw, 0.08, head - 0.62, head - 0.54, s.frame);
        if (s.arches) for (let k = 0; k < 6; k++) {   // round heads over the windows
          const q = (j) => P(a - Math.cos(j / 6 * Math.PI) * (hw + 0.14), 0.1, head + Math.sin(j / 6 * Math.PI) * Math.min(0.7, top - head - 0.2));
          m.beam(q(k), q(k + 1), 0.09, s.frame, 0.09, 3, false);
        }
      }
      if (!s.full && top > 5.6) {   // a second storey
        const u = Math.min(0.6, w / 2 - 0.35);
        panel(a - u - 0.1, a + u + 0.1, 0.04, 3.9, top - 0.75, s.frame);
        panel(a - u, a + u, 0.06, 4.0, top - 0.85, s.glass);
      }
    }
  }
}

// Jarvis to Thorndale (1921): "gullwing" canopies on the embankment islands: a centre row of white steel posts, curved
// arms, a roof that rises from the middle to both edges, boarded brown underneath
function gullwing(m, f, pl, line) {
  const white = 0xe6e8e6, lo = IN + 0.35, hi = f.o1 - 0.35, r = (hi - lo) / 2, mid = (lo + hi) / 2;
  const roof = [[lo, 11.3], [mid - r * 0.45, 10.62], [mid, 10.45], [mid + r * 0.45, 10.62], [hi, 11.3]];
  sheet(m, f, -f.c, f.c, roof, (i) => i % 2 ? 0x9aa0a4 : 0x90969a, 3);
  sheet(m, f, -f.c, f.c, roof.map(([o, y]) => [o, y - 0.08]), (i) => i % 2 ? 0x7a5a3c : 0x6c4e34, 3);
  for (const o of [lo, hi]) sheet(m, f, -f.c, f.c, [[o, 11.34], [o, 11.1]], white);
  bays(f, f.c, 6.5, (a) => {
    stick(m, f, [a, mid, FLOOR], [a, mid, 10.4], 0.11, white, 6);
    sheet(m, f, a - 0.04, a + 0.04, [[mid - 0.13, 9.0], [mid + 0.13, 9.0]], line);
    for (const k of [-1, 1]) {
      stick(m, f, [a, mid, 9.4], [a, mid + k * r * 0.3, 10.2], 0.07, white);
      stick(m, f, [a, mid + k * r * 0.3, 10.2], [a, mid + k * r, 11.12], 0.07, white);
    }
  });
}
// Lawrence, Argyle, Berwyn and Bryn Mawr, rebuilt and reopened in July 2025: a wide pale canopy with a glazed
// centre on forked white columns (shape of the canopy unconfirmed: no reachable photo of the finished stations)
function rpm(m, f, pl, line) {
  const white = 0xf0f2f2, lo = IN + 0.25, hi = f.o1 - 0.25, mid = (lo + hi) / 2, g = Math.min(0.6, (hi - lo) / 6);
  sheet(m, f, -f.c, f.c, [[lo, 11.5], [mid - g, 11.0]], white, 4);
  sheet(m, f, -f.c, f.c, [[mid - g, 11.0], [mid + g, 11.0]], 0xbcd6de, 4);
  sheet(m, f, -f.c, f.c, [[mid + g, 11.0], [hi, 11.5]], white, 4);
  for (const o of [lo, hi]) sheet(m, f, -f.c, f.c, [[o, 11.56], [o, 11.34]], 0xc2c8cc);
  bays(f, f.c, 8, (a) => {
    stick(m, f, [a, mid, FLOOR], [a, mid, 9.6], 0.14, white, 6);
    for (const k of [-1, 1]) stick(m, f, [a, mid, 9.5], [a, mid + k * (hi - lo) * 0.36, 11.2], 0.08, white);
    sheet(m, f, a - 0.05, a + 0.05, [[mid - 0.16, 9.0], [mid + 0.16, 9.0]], line);
  });
  screens(m, f, pl, white);
}
// Brown Line stations rebuilt 2006-09: the old hipped canopies re-erected over the middle of new timber platforms,
// galvanised glazed windbreaks beyond them
function ravenswood(m, f, pl) {
  gable(m, f, { roof: 0xdcdedb, rib: 0xcccfcb, trim: 0x5a3a2e, under: 0x74584a, rise: 0.75, lattice: true });
  if (pl.island) return;
  const o = f.o1 - 0.12;
  for (const e of [-1, 1]) steps(f.c + 2, Math.min(f.half - 2, f.c + 14), 2.4, (s, t) => {
    const a = e * s, b = e * (t - 0.12);
    if (pl.taken.some(([u, v]) => Math.max(a, b) > u && Math.min(a, b) < v)) return;
    flip(m, f, [[a, o, 8.4], [b, o, 8.4], [b, o, 9.8], [a, o, 9.8]], 0xa8bec6);
    stick(m, f, [a, o, FLOOR], [a, o, 10.0], 0.05, 0x9aa2a8);
    stick(m, f, [a, o, 9.95], [b, o, 9.95], 0.05, 0x9aa2a8);
  });
}
// Damen (Blue, 1895, renovated 2014): dark old canopy, white board railing, gooseneck lamps
function damen(m, f, pl) {
  gable(m, f, { roof: 0x55504a, rib: 0x4c4742, trim: 0xc8c2b4, under: 0x6a5a48, rise: 0.8, lattice: true });
  const o = f.o1 - 0.05;
  for (const [a0, a1] of pl.rails) for (const y of [8.0, 8.35]) sheet(m, f, a0, a1, [[o, y - 0.08], [o, y + 0.08]], 0xe8e6de, 4);
  for (let a = f.c + 2; a < f.half - 1; a += 7) for (const e of [-1, 1]) {
    stick(m, f, [e * a, o, FLOOR], [e * a, o, 10.3], 0.05, 0xd8d8d0);
    stick(m, f, [e * a, o, 10.3], [e * a, o - 0.3, 10.55], 0.035, 0xd8d8d0);
    stick(m, f, [e * a, o - 0.3, 10.55], [e * a, o - 0.6, 10.3], 0.035, 0xd8d8d0);
    m.beam(f.P(e * a, o - 0.6, 10.08), f.P(e * a, o - 0.6, 10.3), 0.24, 0xe8e6da, 0.08, 6);
  }
}
// Cermak-McCormick Place (2015): a ribbed metal and translucent barrel vault over both platforms and the tracks in
// the middle of the station; each platform draws its half. Plain cantilever canopies beyond it.
function cermak(m, f, pl) {
  const far = -f.mid, out = f.o1 + 0.5, mid = Math.min(f.c, f.half * 0.55);
  const profile = Array.from({ length: 9 }, (_, i) => { const t = i / 8 * Math.PI / 2; return [far + (out - far) * Math.sin(t), 8.6 + 6 * Math.cos(t)]; });
  sheet(m, f, -mid, mid, profile, (i, k) => k === 4 || k === 5 ? 0xa9c4cc : i % 2 ? 0xc8ccce : 0xbcc0c4, 2.2);
  bays(f, mid, 4.4, (a) => {
    for (let k = 0; k + 1 < profile.length; k++) stick(m, f, [a, ...profile[k]], [a, ...profile[k + 1]], 0.09, 0xe8ecee, 3);
    stick(m, f, [a, out, FLOOR], [a, out, 8.6], 0.09, 0xd8dcde);
  });
  for (const e of [-1, 1]) if (f.c > mid + 2) {
    const [a0, a1] = [e * mid, e * f.c].sort((x, y) => x - y);
    sheet(m, f, a0, a1, [[IN + 0.3, 11.3], [f.o1, 11.0]], 0xc6cacc, 4);
    bays(f, Math.abs(a1 - a0) / 2, 5, (a) => stick(m, f, [a + (a0 + a1) / 2, f.o1 - 0.1, FLOOR], [a + (a0 + a1) / 2, f.o1 - 0.1, 11.0], 0.09, 0xd8dcde));
  }
}
// Morgan (2012): green-tinted polycarbonate roofs rising from a perforated steel back wall on raked steel posts
function morgan(m, f, pl) {
  const steel = 0xc8ced0, back = f.o1 - 0.08;
  sheet(m, f, -f.c, f.c, [[back, 10.7], [IN + 0.3, 11.6]], (i) => i % 2 ? 0x9cc4b4 : 0xaed2c2, 2.4);
  bays(f, f.c, 4.8, (a) => {
    stick(m, f, [a, back, FLOOR], [a, back, 10.75], 0.09, steel);
    stick(m, f, [a, back, 10.7], [a, IN + 0.3, 11.58], 0.08, steel);
    stick(m, f, [a, back, 9.4], [a, f.oc, 11.12], 0.05, steel);
  });
  steps(-f.c, f.c, 2.4, (s, t) => {
    if (pl.taken.some(([u, v]) => t > u && s < v)) return;
    flip(m, f, [[s + 0.06, back, 7.75], [t - 0.06, back, 7.75], [t - 0.06, back, 10.1], [s + 0.06, back, 10.1]], 0x8a9296);
  });
}

// What carries an elevated platform, seen from the street: the girder along its outer edge, over the face of the deck.
// 'lattice' is the open riveted truss of the old lines, 'plate' the solid girder of rebuilt stations. Above 6.5 m,
// clear of traffic; left out where stairs or houses take the edge. In the plate kind the upright strips are stiffeners.
function underside(m, f, pl, colour, kind) {
  if (pl.island) return;   // its outer edge is inside the structure
  const o = f.o1 + 0.07, top = FLOOR - 0.12, bottom = 6.25;   // just proud of the 1.4 m deck box
  const free = (a0, a1) => !pl.taken.some(([u, v]) => a1 > u && a0 < v);
  // flat strips facing the street: a truss member is two triangles a side, a fraction of a round bar
  const strip = (a0, y0, a1, y1, w) => flip(m, f, [[a0, o, y0 - w], [a1, o, y1 - w], [a1, o, y1 + w], [a0, o, y0 + w]], colour);
  steps(-f.half, f.half, 6, (s, t) => {
    if (!free(s, t)) return;
    strip(s, top, t, top, 0.09);
    strip(s, bottom, t, bottom, 0.09);
    if (kind === 'plate') {
      flip(m, f, [[s, o - 0.02, top], [t, o - 0.02, top], [t, o - 0.02, bottom], [s, o - 0.02, bottom]], colour);
      for (const a of [s, (s + t) / 2]) strip(a, (top + bottom) / 2, a + 0.1, (top + bottom) / 2, (top - bottom) / 2);
      return;
    }
    const d = (t - s) / 4;
    for (let k = 0; k < 4; k++) strip(s + d * k, k % 2 ? top : bottom, s + d * (k + 1), k % 2 ? bottom : top, 0.07);
    for (const a of [s, (s + t) / 2]) strip(a, (top + bottom) / 2, a + 0.12, (top + bottom) / 2, (top - bottom) / 2);
  });
}
// colour and kind of that structure for a station
function structureOf(st) {
  if (['Belmont', 'Fullerton'].includes(st.name) && st.lines.includes('Red')) return [0x9aa4aa, 'plate'];
  if (RPM.has(st.name) && st.lines.includes('Red')) return [0xc4c2ba, 'plate'];
  if (st.name === 'Cermak-McCormick Place') return [0xaab0b4, 'plate'];
  if (st.lines.includes('Green') || st.lines.includes('Blue')) return [0x9a8458, 'lattice'];   // tan steel of Lake St and Damen
  return [0x86725c, 'lattice'];
}
const RPM = new Set(['Lawrence', 'Argyle', 'Berwyn', 'Bryn Mawr']);

// glazed wind screens along the back of a side platform, in bays with a gap now and then
function screens(m, f, pl, frame, glass = 0xa8c6d0) {
  if (pl.island) return;
  const o = f.o1 - 0.12;
  steps(-f.c, f.c, 2.6, (s, t, i) => {
    if (i % 5 === 4) return;
    stick(m, f, [s, o, FLOOR], [s, o, 9.9], 0.045, frame, 3);
    stick(m, f, [s, o, 9.9], [t, o, 9.9], 0.035, frame, 3);
    flip(m, f, [[s + 0.08, o, 8.5], [t - 0.08, o, 8.5], [t - 0.08, o, 9.75], [s + 0.08, o, 9.75]], glass);
  });
}

// Howard: broad grey gables on steel over the island platforms
function howard(m, f, pl) {
  gable(m, f, { roof: 0x8d9498, rib: 0x7e858a, trim: 0xb6bcc0, under: 0xa8aeb2, rise: 0.9, lattice: true });
  screens(m, f, pl, 0x5a6268);
}
// the expressway-median stations (Dan Ryan, Kennedy): a flat white canopy on white posts, open joists, glass screens
function expressway(m, f, pl, i, line) {
  const white = 0xeceeee, hi = f.o1 - 0.15, lo = IN + 0.2;
  sheet(m, f, -f.c, f.c, [[lo, 11.0], [hi, 11.12]], (k) => k % 3 === 2 ? 0xbfd6de : white, 2.6);
  for (const o of [lo, hi]) { sheet(m, f, -f.c, f.c, [[o, 11.14], [o, 10.72]], white); sheet(m, f, -f.c, f.c, [[o, 10.86], [o, 10.74]], line); }
  bays(f, f.c, 1.3, (a) => stick(m, f, [a, lo, 10.92], [a, hi, 11.04], 0.04, 0xc4c8ca, 3));
  bays(f, f.c, 7, (a) => {
    stick(m, f, [a, f.oc, FLOOR], [a, f.oc, 10.95], 0.11, white);
    stick(m, f, [a, f.oc, 10.2], [a, lo + 0.3, 10.95], 0.05, white, 3);
    stick(m, f, [a, f.oc, 10.2], [a, hi - 0.3, 11.05], 0.05, white, 3);
  });
  if (pl.island) for (const a of [-f.c * 0.5, f.c * 0.15]) {   // waiting room in the middle of the platform
    const o0 = f.oc - 0.8, o1 = f.oc + 0.8;
    for (const o of [o0, o1]) steps(a, a + 5, 1.25, (s, t) => { flip(m, f, [[s, o, 8.2], [t - 0.08, o, 8.2], [t - 0.08, o, 9.9], [s, o, 9.9]], 0xa8c6d0); stick(m, f, [s, o, FLOOR], [s, o, 10.0], 0.04, white, 3); });
    flip(m, f, [[a - 0.1, o0, 10.02], [a + 5.1, o0, 10.02], [a + 5.1, o1, 10.02], [a - 0.1, o1, 10.02]], white);
  }
  screens(m, f, pl, white);
}
// Conservatory: the white Lake Street station house of 1893 (moved here in 2001): boarded walls with teal trim under
// steep gables with finials, along the back of the platform
function conservatory(m, f, pl, i) {
  victorian(m, f, pl, 0xe8ece8, 0x4f9a94, 0xb9bfbc, i === 0, 0xe4e8e4);
  const white = 0xf0f0ea, teal = 0x4f9a94, roof = 0x8a9290, o = f.o1 - 0.14, half = Math.min(13, f.c * 0.6);
  flip(m, f, [[-half, o, FLOOR], [half, o, FLOOR], [half, o, 10.4], [-half, o, 10.4]], white);
  steps(-half, half, 2.6, (s, t, k) => {
    const a = (s + t) / 2;
    for (const [w, y0, y1, c, d] of [[0.72, 8.25, 9.95, teal, 0.04], [0.56, 8.4, 9.8, 0x31444c, 0.06], [0.04, 8.4, 9.8, white, 0.08]]) flip(m, f, [[a - w, o - d, y0], [a + w, o - d, y0], [a + w, o - d, y1], [a - w, o - d, y1]], c);
    stick(m, f, [s, o - 0.08, FLOOR], [s, o - 0.08, 10.4], 0.07, teal);
    if (k % 3 === 1) {   // a little gable with its finial
      flip(m, f, [[s - 0.3, o - 0.2, 10.45], [t + 0.3, o - 0.2, 10.45], [a, o - 0.2, 12.1], [a, o - 0.2, 12.1]], white);
      for (const e of [s - 0.3, t + 0.3]) stick(m, f, [e, o - 0.24, 10.45], [a, o - 0.24, 12.15], 0.09, teal);
      stick(m, f, [a, o - 0.24, 12.1], [a, o - 0.24, 13.0], 0.05, teal);
      flip(m, f, [[s - 0.3, o - 0.2, 10.45], [a, o - 0.2, 12.1], [a, o + 0.5, 12.1], [s - 0.3, o + 0.5, 10.45]], roof);
      flip(m, f, [[t + 0.3, o - 0.2, 10.45], [a, o - 0.2, 12.1], [a, o + 0.5, 12.1], [t + 0.3, o + 0.5, 10.45]], roof);
    }
  });
  stick(m, f, [-half, o - 0.1, 10.4], [half, o - 0.1, 10.4], 0.12, teal);
}

function outlying(m, st, n) {
  if (st.underground) return entrance(m, st);
  const line = HEX(LINES.find((l) => st.lines.includes(l.name))?.color ?? '#888888');
  const special = st.lines.map((l) => SPECIAL[`${st.name}/${l}`]).find(Boolean);
  RAIL[st.name] ??= st.type === 'elevated' ? 0x6a7278 : 0x9aa2a6;
  if (/^(Ashland|Conservatory|35th|Kedzie|California|Cicero|Pulaski)/.test(st.name) && st.lines.includes('Green')) PLANKS.add(st.name);
  const walk = CROSSWALKS[`${st.name}/${st.lines[0]}`];
  if (walk) { const [a, b, c, d] = crosswalk(walk).map(([x, z]) => [x, FLOOR + 0.004, z]); m.both(a, b, c, d, 0x5a554c); }
  st.platforms.forEach((pl, i) => {
    const from = m.p.length, dy = pl.floor - FLOOR;
    const local = { ...pl, signs: pl.signs.map((s) => ({ ...s, y: s.y - dy })), flights: pl.flights.map((q) => [...q.slice(0, 5), q[5] - dy, q[6] - dy]),
      guards: pl.guards?.map((q) => [...q.slice(0, 4), q[4] - dy]), posts: pl.posts?.map(([x, z, y]) => [x, z, y - dy]) };
    const f = frameOf(local);
    (special ?? BY_TYPE[st.type] ?? BY_TYPE.elevated)(m, f, local, i, line, n);
    if (st.type === 'elevated' && pl.floor > 6) underside(m, f, local, ...structureOf(st));
    fittings(m, f, local, st.name, from);
    const lift = pl.island && LIFTS[`${st.name}/${st.lines[0]}`];
    if (lift) liftShaft(m, f, lift);
    if (pl.island) steps(-f.half, f.half, 3, (s, t) => {   // the second tactile edge
      const q = [[s, f.o1 - 0.55], [s, f.o1], [t, f.o1], [t, f.o1 - 0.55]].map(([a, o]) => f.P(a, o, FLOOR + 0.03));
      m.quad(...(pl.side > 0 ? q : q.reverse()), 0x2f7fd0);
    });
    for (let k = from + 1; k < m.p.length; k += 3) m.p[k] += dy;
  });
  for (const h of st.houses) h.ring ? stationHouse(m, st, h, line) : house(m, h);
}

// one mesh per square kilometre or two, not drawn when far away
function addOutlying(scene, material, camera) {
  const cells = new Map();
  STATIONS.forEach((st, n) => {
    if (!st.gen) return;
    const key = `${Math.floor(st.x / 1536)}_${Math.floor(st.z / 1536)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push([st, n]);
  });
  const add_ = (m) => {
    const geo = m.geometry();
    geo.computeBoundingSphere();
    const center = geo.boundingSphere.center.clone();   // translate() recomputes the sphere
    geo.translate(-center.x, -center.y, -center.z);
    const mesh = new THREE.Mesh(geo, material);
    mesh.castShadow = mesh.receiveShadow = true;
    const lod = new THREE.LOD();
    lod.position.copy(center);
    lod.addLevel(mesh, 0);
    lod.addLevel(new THREE.Object3D(), 2000);
    scene.add(lod);
    (scene.userData.roofs ??= []).push(mesh);
  };
  const jobs = [...cells.values()].map((list) => ({ x: list[0][0].x, z: list[0][0].z, run: () => {
    const m = new Soup();
    for (const [st, n] of list) outlying(m, st, n);
    if (m.p.length) add_(m);
  } }));
  jobs.push({ x: -300, z: 800, run: () => {
    const m = new Soup();
    for (const st of STATIONS) if (!st.gen) for (const pl of st.platforms) {
      underside(m, frameOf(pl), pl, 0x8c7456, 'lattice');
      if (st.name !== 'Roosevelt') covered(m, pl, ...(STAIR_ROOF[st.name] ?? [0x8e9694, 0x55605c, 0x55605c]));
    }
    if (m.p.length) add_(m);
  } });
  jobs.push({ x: 0, z: 5915, run: () => {
    const tube = new Soup();
    iitTube(tube);
    if (tube.p.length) add_(tube);
  } });
  if (!camera || typeof window === 'undefined') return jobs.forEach((job) => job.run());
  // in the browser only what is within sight, one cell at a time: nothing of this is needed for the first frame
  const step = () => {
    if (!window.__game?.stats) return setTimeout(step, 300);   // never in the way of the first frame
    const { x, z } = camera.position;
    let best = -1, bd = 2600;
    jobs.forEach((job, i) => { const d = Math.hypot(job.x - x, job.z - z); if (d < bd) { bd = d; best = i; } });
    if (best >= 0) jobs.splice(best, 1)[0].run();
    if (jobs.length) setTimeout(step, best >= 0 ? 0 : 400);
  };
  setTimeout(step, 200);
}
