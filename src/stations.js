// What makes each elevated station look like itself: canopies, station house trim, mezzanines, railings,
// stair handrails. Walkable and solid parts are boxes in city.json (tools/stations.py); everything here is
// visual, merged into four meshes by area so that off-screen ones are culled. Facts: docs/stations.md.
import * as THREE from 'three/webgpu';
import { STATIONS } from './cta.js';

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
    return [x0 + dx * f + dx / l * over - dz / l * o * pl.side, y, z0 + dz * f + dz / l * over + dx / l * o * pl.side];
  };
  const edge = (a) => { const [i, f] = sample(a); return pl.edge[i] + (pl.edge[i + 1] - pl.edge[i]) * f; };
  return { P, edge, half, c: pl.cover, w: pl.w, mid: pl.mid, o1: IN + pl.w, oc: IN + pl.w / 2 };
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
function gable(m, f, { roof, rib, trim, eave = 10.45, rise = 0.8 }) {
  const lo = IN + 0.12, hi = f.o1 - 0.04, profile = [[lo, eave], [f.oc, eave + rise], [hi, eave]];
  sheet(m, f, -f.c, f.c, profile, (i) => i % 2 ? roof : rib, 1.6);   // corrugated sheets
  for (const o of [lo, hi]) sheet(m, f, -f.c, f.c, [[o, eave + 0.02], [o, eave - 0.28]], trim);
  sheet(m, f, -f.c, f.c, [[f.oc - 0.08, eave + rise + 0.07], [f.oc + 0.08, eave + rise + 0.07]], trim);
  for (const a of [-f.c, f.c]) fill(m, f, a, profile, trim);
  steps(-f.c + 1.5, f.c - 1.5, 9, (a) => { for (const o of [lo, hi]) m.beam(f.P(a, f.oc, eave - 0.6), f.P(a, o, eave), 0.06, trim); });
}

function curved(m, f, { roof, rib, trim, glass }) {   // 1910s curved roof, glass where it crosses the street
  const profile = arc(IN + 0.12, f.o1 - 0.04, 10.45, 0.85);
  sheet(m, f, -f.c, f.c, profile, (i, k, s) => Math.abs(s + 2) < 15 ? glass : i % 2 ? roof : rib, 2.4);
  for (const o of [IN + 0.12, f.o1 - 0.04]) sheet(m, f, -f.c, f.c, [[o, 10.47], [o, 10.15]], trim);
  for (const a of [-f.c, f.c]) fill(m, f, a, profile, trim);
}

// Washington/Wabash: white steel ribs rising from the outer edge and reaching over the platform, glass between;
// length and pitch of the ribs change along the platform, giving the wave.
function ribs(m, f, phase) {
  const white = 0xf1f3f2, glass = 0xd4f0f6;
  const shape = (a) => {
    const w = Math.sin(a / 17 + phase) * 0.5 + 0.5;
    return [[f.o1 - 0.1, FLOOR], [f.o1 + 0.12, 9.9], [f.o1 - 0.45, 11.2 + w * 0.7], [f.oc - 0.2, 11.3 + w * 1.6], [IN + 0.35 + (1 - w) * 0.6, 11 + w * 2.3]];
  };
  steps(-f.c, f.c, 2.7, (s, t, i, n) => {
    const p = shape(s), q = shape(t);
    for (const [a, sh] of i === n - 1 ? [[s, p], [t, q]] : [[s, p]])
      for (let k = 0; k < 4; k++) m.beam(f.P(a, ...sh[k]), f.P(a, ...sh[k + 1]), 0.13 - k * 0.022, white, 0.11 - k * 0.022, 4, false);
    m.both(f.P(s, ...p[2]), f.P(t - 0.5, ...q[2]), f.P(t - 0.5, ...q[3]), f.P(s, ...p[3]), glass);
    m.beam(f.P(s, ...p[2]), f.P(t, ...q[2]), 0.07, white, 0.07, 4, false);
  });
}

// Washington/Wells: a flat white steel-and-glass box over both platforms and the tracks between them
function box(m, f) {
  const white = 0xe9ecee, glass = 0xaec8d2, far = -f.mid, y = 11.5;
  sheet(m, f, -f.c, f.c, [[far, y], [far + 0.7, y]], glass);
  sheet(m, f, -f.c, f.c, [[far + 0.7, y], [f.o1 + 0.2, y]], white);
  sheet(m, f, -f.c, f.c, [[f.o1 + 0.2, y], [f.o1 + 0.2, y - 0.5]], white);
  steps(-f.c, f.c, 6, (s, t, i, n) => {
    for (const a of i === n - 1 ? [s, t] : [s]) {
      m.beam(f.P(a, f.o1 - 0.05, FLOOR), f.P(a, f.o1 - 0.05, y), 0.11, white, 0.11, 4, false);
      m.beam(f.P(a, far, y - 0.55), f.P(a, f.o1, y - 0.55), 0.07, white);
      for (let k = 0; k < 4; k++) {
        const o = far + (f.o1 - far) * k / 4, p = far + (f.o1 - far) * (k + 1) / 4;
        m.beam(f.P(a, o, y - (k % 2 ? 0.05 : 0.55)), f.P(a, p, y - (k % 2 ? 0.55 : 0.05)), 0.04, white, 0.04, 3, false);
      }
    }
    m.beam(f.P(s, f.o1 - 0.05, 10.2), f.P(t, f.o1 - 0.05, 10.2), 0.05, white, 0.05, 4, false);
  });
}

// Clark/Lake and Merchandise Mart: a roof over the whole structure with a convex skylight down the middle
function full(m, f, { y, roof, frame, mesh }) {
  const far = -f.mid, out = f.o1 + 0.25, sky = arc(far, 0.7, y, 0.9, 4).slice(2);
  sheet(m, f, -f.c, f.c, [[0.7, y], [out, y - 0.15]], roof);
  sheet(m, f, -f.c, f.c, [[out, y - 0.15], [out, y - 0.6]], frame);
  sheet(m, f, -f.c, f.c, [[far, y + 0.9], ...sky.slice(1)], (i) => i % 2 ? 0x9fc0cc : 0xc2dbe2, 2);
  for (const a of [-f.c, f.c]) fill(m, f, a, [[far, y + 0.9], ...sky.slice(1)], frame);
  steps(-f.c, f.c, 7, (s, t, i, n) => {
    for (const a of i === n - 1 ? [s, t] : [s]) {
      m.beam(f.P(a, f.o1 - 0.05, FLOOR), f.P(a, f.o1 - 0.05, y - 0.15), 0.13, frame, 0.13, 4, false);
      m.beam(f.P(a, far, y - 0.4), f.P(a, out, y - 0.4), 0.09, frame);
    }
  });
  if (mesh) {   // wire mesh screens along the outer sides
    for (const h of [9.3, 10, 10.7]) steps(-f.c, f.c, 6, (s, t) => m.beam(f.P(s, f.o1 - 0.05, h), f.P(t, f.o1 - 0.05, h), 0.025, mesh, 0.025, 3, false));
    steps(-f.c, f.c, 0.9, (a) => m.beam(f.P(a, f.o1 - 0.05, 8.75), f.P(a, f.o1 - 0.05, 10.7), 0.02, mesh, 0.02, 3, false));
  }
}

// Harold Washington Library: a green arched train shed over both platforms, open to the sky only at the ends
function shed(m, f) {
  const green = 0x3d6b54, light = 0x6f9a82, glass = 0xb8d4cc, n = 6, far = -f.mid;
  const profile = Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n * Math.PI / 2;
    return [far + (f.o1 - far) * Math.cos(t), 10.5 + 3.2 * Math.sin(t)];
  });
  sheet(m, f, -f.c, f.c, profile, (i, k) => k === n - 1 ? glass : i % 2 ? green : light, 4);
  steps(-f.c, f.c, 8, (s, t, i, c) => {
    for (const a of i === c - 1 ? [s, t] : [s]) {
      for (let k = 0; k < n; k++) m.beam(f.P(a, profile[k][0], profile[k][1] - 0.12), f.P(a, profile[k + 1][0], profile[k + 1][1] - 0.12), 0.1, 0x274a39, 0.1, 4, false);
      m.beam(f.P(a, f.o1 - 0.05, FLOOR), f.P(a, f.o1 - 0.05, 10.6), 0.12, green, 0.12, 4, false);
    }
  });
  for (const a of [-f.c, f.c]) for (let k = 0; k < n; k++) {   // gable ends above the train clearance
    const p = profile[k], q = profile[k + 1], yb = 11.3;
    if (q[1] > yb) m.both(f.P(a, p[0], Math.max(yb, p[1])), f.P(a, q[0], q[1]), f.P(a, q[0], yb), f.P(a, p[0], yb), light);
  }
}

// Roosevelt: one wide flat canopy over the island, on teal columns (the columns are city.json boxes)
function island(m, f) {
  const teal = 0x2e7c78, steel = 0xc3c9cc;
  steps(-f.c, f.c, 6, (s, t) => {
    const P = (a, o, y) => f.P(a, o, y), e = (a) => f.edge(a) + 0.02, i = IN + 0.25;
    m.both(P(s, i, 11.15), P(t, i, 11.15), P(t, e(t), 11.45), P(s, e(s), 11.45), steel);
    m.both(P(s, i, 11.15), P(t, i, 11.15), P(t, i, 10.85), P(s, i, 10.85), teal);
    m.beam(P(s, e(s) - 0.2, 11.1), P(t, e(t) - 0.2, 11.1), 0.12, teal);
    m.beam(P(s, e(s) - 0.15, 11.15), P(s, i, 11.05), 0.08, teal);
  });
}

// Clinton: light canopies along both platforms, glass walls at the east end over the main entrance
function clinton(m, f, pl) {
  gable(m, f, { roof: 0xdfe5df, rib: 0xcfd8d0, trim: 0x3e6b50, rise: 0.45 });
  const east = f.P(f.half, 0, 0)[0] > f.P(-f.half, 0, 0)[0] ? 1 : -1;
  steps(8, f.c, 2.4, (s, t) => {
    const a = east * s, b = east * (t - 0.12);
    if (pl.taken.some(([u, v]) => Math.max(a, b) > u && Math.min(a, b) < v)) return;
    m.both(f.P(a, f.o1 - 0.06, 8.75), f.P(b, f.o1 - 0.06, 8.75), f.P(b, f.o1 - 0.06, 10.3), f.P(a, f.o1 - 0.06, 10.3), 0x9ec2c8);
    m.beam(f.P(a, f.o1 - 0.06, FLOOR), f.P(a, f.o1 - 0.06, 10.45), 0.07, 0x3e6b50);
  });
}

const CANOPY = {
  'Sedgwick': (m, f) => gable(m, f, { roof: 0x56655a, rib: 0x647366, trim: 0x2f4033 }),
  'Chicago': (m, f) => gable(m, f, { roof: 0x5d6668, rib: 0x6c7678, trim: 0x33433c }),
  'Merchandise Mart': (m, f) => full(m, f, { y: 11.3, roof: 0xb9bdbd, frame: 0xe7e9e8 }),
  'Clinton': clinton,
  'Clark/Lake': (m, f) => full(m, f, { y: 14.2, roof: 0x8d949a, frame: 0x646b72, mesh: 0x9aa1a6 }),
  'State/Lake': (m, f) => gable(m, f, { roof: 0x7b7264, rib: 0x8a8070, trim: 0x4b4438, rise: 0.95 }),
  'Washington/Wabash': (m, f, pl, i) => ribs(m, f, i * Math.PI),
  'Adams/Wabash': (m, f) => curved(m, f, { roof: 0x6f6e5c, rib: 0x7d7b67, trim: 0x4d4c3c, glass: 0xa9c6cc }),
  'Harold Washington Library': shed,
  'LaSalle/Van Buren': (m, f) => gable(m, f, { roof: 0x8d9088, rib: 0x9b9e95, trim: 0xe8e4d6 }),
  'Quincy': (m, f) => gable(m, f, { roof: 0x6f7b74, rib: 0x84908a, trim: 0xd6c892, rise: 0.95 }),
  'Washington/Wells': box,
  'Roosevelt': island,
};
const PLANKS = new Set(['Sedgwick', 'Chicago', 'Merchandise Mart', 'Clinton', 'State/Lake', 'Adams/Wabash', 'LaSalle/Van Buren', 'Quincy', 'Washington/Wells']);
const RAIL = {
  'Sedgwick': 0x3e4a3e, 'Chicago': 0x39423e, 'Merchandise Mart': 0xe4e6e6, 'Clinton': 0xe8ece8, 'Clark/Lake': 0x8e959a, 'State/Lake': 0x5a554a,
  'Washington/Wabash': 0xc9d2d4, 'Adams/Wabash': 0x6a6654, 'Harold Washington Library': 0x2f5a45, 'LaSalle/Van Buren': 0xf0eee6, 'Quincy': 0x2f4a3a,
  'Washington/Wells': 0xc4c9cc, 'Roosevelt': 0xaeb6ba,
};

// ---------------------------------------------------------------- platform fittings shared by all stations
function fittings(m, f, pl, name) {
  const col = RAIL[name];
  if (PLANKS.has(name)) steps(-f.half, f.half, 0.9, (s, t, i) => {   // timber decking
    m.quad(...[[s, IN + 0.45], [s, f.o1 - 0.02], [t - 0.04, f.o1 - 0.02], [t - 0.04, IN + 0.45]].map(([a, o]) => f.P(a, o, FLOOR + 0.015))
      [pl.side > 0 ? 'slice' : 'reverse'](), [0x8b7156, 0x7d654d, 0x93795d][i * 7 % 3]);
  });
  for (const [a0, a1] of pl.rails) {   // posts and a middle rail under the solid top rail
    const o = f.o1 - 0.07;
    steps(a0, a1, 2.2, (s, t, i, n) => {
      for (const a of i === n - 1 ? [s, t] : [s]) m.beam(f.P(a, o, FLOOR), f.P(a, o, 8.4), 0.045, col, 0.045, 4, false);
      m.beam(f.P(s, o, 7.95), f.P(t, o, 7.95), 0.028, col, 0.028, 3, false);
      if (name === 'Quincy') {   // the pipe railing's diamond inserts
        const q = [f.P((s + t) / 2, o, 7.95), f.P((s + t) / 2 - 0.45, o, 8.15), f.P((s + t) / 2, o, 8.35), f.P((s + t) / 2 + 0.45, o, 8.15)];
        for (let k = 0; k < 4; k++) m.beam(q[k], q[(k + 1) % 4], 0.025, 0xd6c892, 0.025, 3, false);
      }
    });
  }
  for (const s of pl.signs) {   // the two legs of each name board (the board itself is drawn from cta.js)
    const rx = Math.cos(s.yaw) * 0.8, rz = -Math.sin(s.yaw) * 0.8;
    for (const k of [-1, 1]) m.beam([s.x + rx * k, FLOOR, s.z + rz * k], [s.x + rx * k, s.y + 0.3, s.z + rz * k], 0.04, col, 0.04, 4, false);
  }
  for (const [fx, fz, tx, tz, w, y0, y1] of pl.flights) {   // handrails and stringers
    const l = Math.hypot(tx - fx, tz - fz), nx = -(tz - fz) / l * (w / 2 - 0.04), nz = (tx - fx) / l * (w / 2 - 0.04);
    for (const k of [-1, 1]) {
      const at = (t, h) => [fx + (tx - fx) * t + nx * k, y0 + (y1 - y0) * t + h, fz + (tz - fz) * t + nz * k];
      m.beam(at(0, 1.15), at(1, 1.0), 0.05, col);
      m.beam(at(0.04, 0.05), at(1, -0.3), 0.09, 0x4a4d4f);
      steps(0, 1, 0.19, (t) => m.beam(at(t + 0.02, 0), at(t + 0.02, 1.12), 0.035, col, 0.035, 4, false));
    }
  }
}

// an open or enclosed room hung under the tracks; each platform draws its half
function mezzanine(m, f, a0, a1, wall, trim) {
  const far = -f.mid, out = f.o1 - 0.4;
  steps(a0, a1, 2.5, (s, t) => {
    m.both(f.P(s, out, 3.8), f.P(t, out, 3.8), f.P(t, out, 5.55), f.P(s, out, 5.55), wall);
    m.beam(f.P(s, out, 3.6), f.P(s, out, 5.55), 0.07, trim);
  });
  m.both(f.P(a0, far, 3.8), f.P(a1, far, 3.8), f.P(a1, out, 3.8), f.P(a0, out, 3.8), trim);
  for (const a of [a0, a1]) m.both(f.P(a, far, 3.8), f.P(a, out, 3.8), f.P(a, out, 5.55), f.P(a, far, 5.55), wall);
  m.beam(f.P(a0, out, 3.75), f.P(a1, out, 3.75), 0.12, trim);
}
const MEZZANINE = {   // [from, to] along the platform as shares of its half length
  'Washington/Wabash': [-0.85, 0.85, 0xa9c8ce, 0xe6e9e9],
  'Adams/Wabash': [-0.2, 0.2, 0x77755f, 0x4d4c3c],
  'Washington/Wells': [-0.22, 0.22, 0x9fb6be, 0xc9ced1],
  'Clinton': [0.2, 0.55, 0x9ec2c8, 0x3e6b50],
  'Merchandise Mart': [-0.15, 0.15, 0x9aa0a0, 0xd8d8d2],
};

// ---------------------------------------------------------------- station houses (the walls are city.json boxes)
const HOUSE = {
  quincy: { trim: 0xb59f66, roof: 0x47604f, pane: 0x3a4a48, gable: 1.5, pilasters: true },
  lasalle: { trim: 0xe9e4d2, roof: 0x5f6b60, pane: 0x3c4446, gable: 1.2, pilasters: true },
  chicago: { trim: 0xc7a98a, roof: 0x3d4446, pane: 0x6f8c98, gable: 0.5 },
  peak: { trim: 0x4b4438, roof: 0x6a6254, pane: 0x34383a, gable: 1.6 },
  sedgwick: { trim: 0xc78f66, roof: 0x7a4232, pane: 0x5a3d26, gable: 0.9, doors: 3, pilasters: true },
  library: { trim: 0x3d6b54, roof: 0x3d6b54, pane: 0x9fbcc0, gable: 1.7, doors: 2, awning: true },
  lift: { trim: 0xd9dee0, roof: 0xd9dee0, pane: 0xb4d2da, gable: 0.2 },
};
function house(m, h) {
  const s = HOUSE[h.kind], u = [h.nz, 0, -h.nx], n = [h.nx, 0, h.nz];
  const P = (a, o, y) => [h.x + u[0] * a + n[0] * o, y, h.z + u[2] * a + n[2] * o];   // o > 0: the front
  const W = h.w / 2, D = h.d / 2, top = h.y1;
  const panel = (a0, a1, o, y0, y1, col) => m.both(P(a0, o, y0), P(a1, o, y0), P(a1, o, y1), P(a0, o, y1), col);
  for (const k of [-1, 1]) {   // cornice, roof slopes and gable ends
    panel(-W - 0.2, W + 0.2, k * (D + 0.12), top - 0.45, top + 0.02, s.trim);
    m.both(P(-W - 0.3, k * (D + 0.3), top), P(W + 0.3, k * (D + 0.3), top), P(W + 0.3, 0, top + s.gable), P(-W - 0.3, 0, top + s.gable), s.roof);
    m.tri(P(k * (W + 0.02), -D, top), P(k * (W + 0.02), D, top), P(k * (W + 0.02), 0, top + s.gable * 0.93), s.trim);
    m.tri(P(k * (W + 0.02), D, top), P(k * (W + 0.02), -D, top), P(k * (W + 0.02), 0, top + s.gable * 0.93), s.trim);
  }
  const base = Math.max(h.y0, 0), sill = base ? FLOOR + 0.9 : 1.2;
  if (s.pilasters) steps(-W, W, 2.2, (a, b, i, c) => {
    for (const k of [-1, 1]) for (const x of i === c - 1 ? [a, b] : [a])
      panel(x - 0.13, x + 0.13, k * (D + 0.06), base ? FLOOR - 0.2 : 0, top - 0.45, s.trim);
  });
  if (h.kind !== 'chicago') steps(-W + 0.35, W - 0.35, 2.2, (a, b) => {   // framed windows
    for (const k of [-1, 1]) {
      if (s.doors && k > 0) continue;
      panel(a + 0.4, b - 0.4, k * (D + 0.04), sill, sill + 1.5, s.trim);
      panel(a + 0.5, b - 0.5, k * (D + 0.07), sill + 0.1, sill + 1.4, s.pane);
    }
  });
  if (s.doors) for (let i = 0; i < s.doors; i++) {   // double doors
    const a = (i - (s.doors - 1) / 2) * 2.6;
    panel(a - 1, a + 1, D + 0.05, 0.12, 3, s.trim);
    for (const k of [-0.45, 0.45]) panel(a + k - 0.4, a + k + 0.4, D + 0.08, 0.12, 2.8, s.pane);
  }
  if (s.awning) m.both(P(-W, D, 3.3), P(W, D, 3.3), P(W, D + 2.2, 2.9), P(-W, D + 2.2, 2.9), s.roof);
  if (base > 3 && base < FLOOR) for (const a of [-W + 0.2, W - 0.2]) for (const o of [-D + 0.2, D - 0.2]) m.beam(P(a, o, 0), P(a, o, base), 0.14, 0x4a4d4f);
}

function bridge(m, b, name) {
  const [ax, az, bx, bz] = b, l = Math.hypot(bx - ax, bz - az), nx = -(bz - az) / l, nz = (bx - ax) / l;
  const P = (t, o, y) => [ax + (bx - ax) * t + nx * o, y, az + (bz - az) * t + nz * o];
  const clark = name === 'Clark/Lake', col = clark ? 0x646b72 : 0x4d4c3c;
  for (const o of [-1.24, 1.24]) {
    steps(0, 1, 0.14, (s, t, i, n) => {
      for (const x of i === n - 1 ? [s, t] : [s]) m.beam(P(x, o, 11.4), P(x, o, 13.6), 0.06, col, 0.06, 4, false);
      if (clark) m.both(P(s, o, 12.55), P(t, o, 12.55), P(t, o, 13.4), P(s, o, 13.4), 0xaac6ce);
    });
    m.beam(P(0, o, 11.15), P(1, o, 11.15), 0.12, col);
  }
  for (const k of [-1, 1]) m.both(P(0, k * 1.45, 13.6), P(1, k * 1.45, 13.6), P(1, 0, 14), P(0, 0, 14), clark ? 0x8d949a : 0x6f6e5c);
}

export function addStations(scene) {
  const AREAS = [['Sedgwick', 'Chicago', 'Merchandise Mart'], ['Clinton', 'Washington/Wells', 'Quincy', 'LaSalle/Van Buren'],
    ['Clark/Lake', 'State/Lake', 'Washington/Wabash', 'Adams/Wabash'], ['Harold Washington Library', 'Roosevelt']];
  const material = new THREE.MeshLambertNodeMaterial({ vertexColors: true });
  for (const names of AREAS) {
    const m = new Soup();
    for (const st of STATIONS.filter((s) => names.includes(s.name))) {
      st.platforms.forEach((pl, i) => {
        const f = frameOf(pl), mz = MEZZANINE[st.name];
        CANOPY[st.name](m, f, pl, i);
        fittings(m, f, pl, st.name);
        if (mz) mezzanine(m, f, mz[0] * f.half, mz[1] * f.half, mz[2], mz[3]);
      });
      for (const h of st.houses) house(m, h);
      if (st.bridge) bridge(m, st.bridge, st.name);
    }
    const mesh = new THREE.Mesh(m.geometry(), material);
    mesh.castShadow = mesh.receiveShadow = true;
    scene.add(mesh);
  }
}
