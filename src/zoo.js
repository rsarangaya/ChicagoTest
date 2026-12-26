// Lincoln Park Zoo (see src/sites.js): arched iron gates, the older brick halls on the map's outlines, fenced
// paddocks with simple animals, the Lincoln Park Conservatory's glass houses and the wooden arch on the Nature
// Boardwalk at South Pond. The rest of the zoo's buildings stay as the map has them. No logos, no pictures used.
//
// Sources (web search result summaries): the zoo's maps show East, West and North gates and the Nature Boardwalk by
// South Pond; https://EN.wikipedia.com/wiki/Lincoln_Park_Zoo (the boardwalk, 2010, Studio Gang).
// Unconfirmed: where the gates, paddocks and the arch stand, which brick hall is which, every size and colour, and
// which animals are in which paddock.
import { Build } from './wrigley.js';
import { edges, panel, ledge, roof, made } from './museums.js';
import { house } from './conservatory.js';

const BRICK = [158, 92, 72], STONE = [204, 192, 168], TILE = [152, 78, 58], TILE2 = [136, 68, 52], DARK = [46, 46, 52];
const IRON = [42, 52, 46], WOOD = [168, 128, 86], SAND = [186, 162, 120], ROCK = [138, 132, 122];

// ------------------------------------------------------------ brick halls, on the map's outlines
const LION = [
  [-628.1, -3627.7, -622.7, -3627.8, -622.7, -3630.5, -596.8, -3631.3, -596.4, -3622.1, -600, -3622.1, -599.8, -3614.2, -601.3, -3613.1, -597.2, -3609.4, -598.1, -3602.1, -619.6, -3601.6, -620.7, -3607.7, -616.1, -3612.6, -616.3, -3621, -627.8, -3620.4],
  [-640.8, -3601, -574.4, -3602.4, -574.4, -3588.4, -575.5, -3582.9, -581.1, -3580.2, -588.6, -3582.4, -606.2, -3581.7, -606.9, -3578.6, -612.7, -3578.5, -613.8, -3581.5, -618.8, -3578.4, -625.5, -3578.1, -626.8, -3581.4, -638.7, -3581.4, -640.5, -3585.6],
];
const HALL = [-618.5, -3537.1, -620.2, -3551.3, -618.7, -3556.6, -604.8, -3556.9, -601.9, -3561.8, -589.4, -3560.8, -589.4, -3557.4, -575, -3557.7, -573, -3552.7, -573, -3543, -574.8, -3538.2, -590.1, -3537.9, -590, -3536.2, -602.5, -3536, -602.8, -3537.3];
const APES = [-553.1, -3503.9, -553.4, -3510.6, -551.8, -3510.6, -553.3, -3553.8, -554.8, -3561.5, -547.3, -3563.4, -532.1, -3563.9, -524.7, -3560.8, -518.5, -3561, -518.4, -3556.3, -524.5, -3556, -526.2, -3554.2, -524.6, -3512, -523.2, -3504.8, -531.1, -3503.2, -545.4, -3502.7];

// a tiled roof over the rectangle, hipped, its ridge along the longer side
function hip(b, x0, z0, x1, z1, y, rise) {
  const ax = x1 - x0 >= z1 - z0, half = (ax ? z1 - z0 : x1 - x0) / 2;
  const r0 = ax ? [x0 + half, y + rise, (z0 + z1) / 2] : [(x0 + x1) / 2, y + rise, z0 + half];
  const r1 = ax ? [x1 - half, y + rise, (z0 + z1) / 2] : [(x0 + x1) / 2, y + rise, z1 - half];
  const a = [x0, y, z0], c = [x1, y, z0], d = [x1, y, z1], e = [x0, y, z1];
  if (ax) { b.both(a, c, r1, r0, TILE); b.both(e, d, r1, r0, TILE); b.tri(a, e, r0, TILE2); b.tri(e, a, r0, TILE2); b.tri(c, d, r1, TILE2); b.tri(d, c, r1, TILE2); }
  else { b.both(a, e, r1, r0, TILE); b.both(c, d, r1, r0, TILE); b.tri(a, c, r0, TILE2); b.tri(c, a, r0, TILE2); b.tri(e, d, r1, TILE2); b.tri(d, e, r1, TILE2); }
}

function brick(b, ring, H, fine) {
  for (const w of edges(ring)) {
    b.wall(w.a, w.b, 0, H);
    panel(b, w, 0, w.l, 0, H, BRICK);
    panel(b, w, 0, w.l, 0, 0.9, STONE, 0.05);
    ledge(b, w, H - 0.7, H + 0.2, 0.35, STONE);
    const n = Math.floor(w.l / 4.2), step = w.l / n;
    for (let i = 0; i < n; i++) {
      const s = step * (i + 0.5), at = (u, y) => [w.a[0] + w.t[0] * u + w.out[0] * 0.1, y, w.a[1] + w.t[1] * u + w.out[1] * 0.1];
      const door = w.l > 16 && i === n >> 1; // the middle bay of a long side is the way in (it stays shut)
      panel(b, w, s - 1.15, s + 1.15, door ? 0 : 1.6, 4.2, STONE, 0.06);
      panel(b, w, s - 0.9, s + 0.9, door ? 0.12 : 1.8, 4.2, door ? [88, 60, 44] : DARK, 0.1);
      // the round heads
      for (let k = 0; k < (fine ? 6 : 2); k++) {
        const p = k / (fine ? 6 : 2) * Math.PI, q = (k + 1) / (fine ? 6 : 2) * Math.PI;
        const P = at(s + Math.cos(p) * 0.9, 4.2 + Math.sin(p) * 0.9), Q = at(s + Math.cos(q) * 0.9, 4.2 + Math.sin(q) * 0.9), C = at(s, 4.2);
        b.tri(C, P, Q, DARK); b.tri(C, Q, P, DARK);
      }
    }
  }
  roof(b, ring, H + 0.05, TILE2);
}

// middle x, z, the axis the two piers stand on and half the way between them: each over a path, the piers beside it
export const GATES = [[-753, -3635, 'z', 5], [-538, -3636.5, 'z', 5], [-694, -3892.5, 'x', 5.5]];

// an iron arch between two brick piers
function gate(b, x, z, along, half, fine) {
  const ax = along === 'x' ? [1, 0] : [0, 1], P = (s) => [x + ax[0] * s, z + ax[1] * s];
  for (const s of [-half, half]) {
    const [px, pz] = P(s);
    b.post(px, pz, 0, 3.8, 0.7, BRICK);
    b.post(px, pz, 3.8, 4.2, 0.85, STONE);
    b.c.post(px, pz, 0.75, 4);
  }
  const n = 10, w = half - 0.7, arc = (i) => 4.2 + Math.sin(i / n * Math.PI) * 1.6;
  for (let i = 0; i < n; i++) {
    const a = P(-w + 2 * w * i / n), c = P(-w + 2 * w * (i + 1) / n);
    for (const d of [0, -0.7]) b.both([a[0], arc(i) + d, a[1]], [c[0], arc(i + 1) + d, c[1]], [c[0], arc(i + 1) + d + 0.14, c[1]], [a[0], arc(i) + d + 0.14, a[1]], IRON);
    if (fine) { const [mx, mz] = P(-w + 2 * w * (i + 0.5) / n); b.post(mx, mz, (arc(i) + arc(i + 1)) / 2 - 0.6, (arc(i) + arc(i + 1)) / 2 + 0.06, 0.04, IRON); }
  }
  // the name, read by whoever walks up to the gate
  const nx = along === 'x' ? [0, 1] : [1, 0];
  for (const s of [-1, 1]) b.signs.push({ c: [x + nx[0] * 0.08 * s, 4.45, z + nx[1] * 0.08 * s], n: [nx[0] * s, nx[1] * s], w: 6.4, h: 0.8, kind: 'board', lines: ['LINCOLN PARK ZOO'] });
}

// ------------------------------------------------------------ paddocks: a sand floor, a rail fence, some rocks
export const PADS = [
  [-765, -3835, -743, -3805, 'zebra', 4], [-765, -3799, -743, -3769, 'rhino', 2], [-799, -3779, -777, -3749, 'giraffe', 3],
  [-799, -3739, -769, -3717, 'deer', 5], [-763, -3721, -733, -3699, 'giraffe', 2], [-605, -3717, -583, -3687, 'flamingo', 9], [-725, -3583, -695, -3561, 'camel', 3],
];

function paddock(b, [x0, z0, x1, z1, kind], fine) {
  b.floor([x0, 0.16, z0], [x1, 0.16, z0], [x1, 0.16, z1], [x0, 0.16, z1], SAND);
  if (kind === 'flamingo') b.floor([x0 + 4, 0.22, z0 + 5], [x1 - 4, 0.22, z0 + 5], [x1 - 4, 0.22, z1 - 5], [x0 + 4, 0.22, z1 - 5], [92, 136, 150]);
  const ring = [x0, z0, x1, z0, x1, z1, x0, z1];
  for (const w of edges(ring)) {
    b.wall(w.a, w.b, 0, 1.3);
    if (!fine) continue;
    for (let s = 0; s <= w.l + 0.01; s += w.l / Math.ceil(w.l / 2.5)) b.post(w.a[0] + w.t[0] * s, w.a[1] + w.t[1] * s, 0, 1.3, 0.07, IRON);
    for (const y of [0.7, 1.15]) b.bar(w.a, w.b, y, y + 0.07, 0.06, IRON);
  }
  if (!fine) return;
  for (const [x, z, r] of rocks([x0, z0, x1, z1])) {
    const P = (i) => [x + Math.cos(i * 1.256) * r, 0.16, z + Math.sin(i * 1.256) * r];
    for (let i = 0; i < 5; i++) b.tri(P(i + 1), P(i), [x, 0.16 + r * 0.8, z], i % 2 ? ROCK : [152, 146, 134]);
  }
}

// ------------------------------------------------------------ animals: boxes, facing +z, feet at y 0
function box(b, x0, y0, z0, x1, y1, z1, col) {
  b.both([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], col);
  b.both([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], col);
  b.both([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], col);
  b.both([x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0], col);
  b.both([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], col);
}
// four legs, a body, a neck rising to (ny, nz) and a head
function beast(b, { leg, w, h, len, col, leg2 = col, neck, head, hw = 0.16 }) {
  for (const x of [-w / 2 + 0.1, w / 2 - 0.1]) for (const z of [-len / 2 + 0.14, len / 2 - 0.14]) box(b, x - 0.08, 0, z - 0.08, x + 0.08, leg, z + 0.08, leg2);
  box(b, -w / 2, leg, -len / 2, w / 2, leg + h, len / 2, col);
  const [ny, nz] = neck, base = leg + h * 0.6, z = len / 2 - 0.15;
  for (const x of [-hw / 2, hw / 2]) b.both([x, base, z - 0.2], [x, base - 0.15, z + 0.2], [x, ny - 0.1, nz + 0.12], [x, ny + 0.1, nz - 0.1], col);
  b.both([-hw / 2, base, z - 0.2], [hw / 2, base, z - 0.2], [hw / 2, ny + 0.1, nz - 0.1], [-hw / 2, ny + 0.1, nz - 0.1], col);
  b.both([-hw / 2, base - 0.15, z + 0.2], [hw / 2, base - 0.15, z + 0.2], [hw / 2, ny - 0.1, nz + 0.12], [-hw / 2, ny - 0.1, nz + 0.12], col);
  box(b, -hw * 0.75, ny - 0.14, nz - 0.1, hw * 0.75, ny + 0.16, nz + head, col);
}
const KINDS = {
  zebra: (b) => {
    beast(b, { leg: 0.75, w: 0.55, h: 0.6, len: 1.5, col: [226, 224, 216], neck: [1.75, 1], head: 0.45, hw: 0.24 });
    for (let z = -0.6; z < 0.6; z += 0.28) box(b, -0.29, 0.75, z, 0.29, 1.36, z + 0.1, DARK);
  },
  rhino: (b) => {
    const HIDE = [128, 126, 124], DIM = [110, 108, 106], HORN = [236, 228, 204];
    // a side of the animal as a run of slices [z, belly, back, half width], joined: humped shoulders, dipped back
    const body = (list, col) => {
      for (let i = 0; i + 1 < list.length; i++) {
        const [z0, a0, t0, w0] = list[i], [z1, a1, t1, w1] = list[i + 1];
        b.both([-w0, t0, z0], [w0, t0, z0], [w1, t1, z1], [-w1, t1, z1], col);
        b.both([-w0, a0, z0], [w0, a0, z0], [w1, a1, z1], [-w1, a1, z1], DIM);
        for (const s of [-1, 1]) b.both([s * w0, a0, z0], [s * w1, a1, z1], [s * w1, t1, z1], [s * w0, t0, z0], col);
      }
      for (const [z, a, t, w] of [list[0], list[list.length - 1]]) b.both([-w, a, z], [w, a, z], [w, t, z], [-w, t, z], col);
    };
    for (const x of [-0.42, 0.42]) for (const z of [-0.85, 0.75]) box(b, x - 0.17, 0, z - 0.17, x + 0.17, 0.62, z + 0.17, DIM);
    body([[-1.3, 0.85, 1.35, 0.4], [-0.9, 0.55, 1.6, 0.62], [0, 0.5, 1.38, 0.6], [0.75, 0.55, 1.78, 0.62], [1.3, 0.75, 1.35, 0.38]], HIDE);
    body([[1.25, 0.7, 1.32, 0.3], [1.85, 0.45, 1.0, 0.27], [2.45, 0.32, 0.66, 0.18]], HIDE); // neck and head, carried low
    for (const [z, y, h, w] of [[2.3, 0.68, 0.95, 0.17], [1.96, 0.9, 0.62, 0.13]]) {
      const p = [[-w, y, z - w], [w, y, z - w], [w, y, z + w], [-w, y, z + w]], tip = [0, y + h, z + 0.12];
      for (let i = 0; i < 4; i++) b.both(p[i], p[(i + 1) % 4], tip, tip, HORN);
    }
    for (const x of [-0.24, 0.24]) b.both([x - 0.08, 1.2, 1.5], [x + 0.08, 1.2, 1.5], [x, 1.55, 1.46], [x, 1.55, 1.46], DIM); // ears
  },
  giraffe: (b) => {
    beast(b, { leg: 1.9, w: 0.65, h: 0.85, len: 1.6, col: [212, 168, 92], neck: [4.5, 1.5], head: 0.55, hw: 0.28 });
    for (const [y, z] of [[2.0, -0.5], [2.35, 0], [2.05, 0.45]]) box(b, -0.34, y, z, 0.34, y + 0.24, z + 0.26, [128, 82, 46]);
    for (const x of [-0.12, 0.12]) box(b, x - 0.03, 4.66, 1.45, x + 0.03, 4.92, 1.51, [96, 70, 46]);
  },
  deer: (b) => beast(b, { leg: 0.6, w: 0.34, h: 0.42, len: 0.95, col: [170, 122, 78], leg2: [120, 88, 62], neck: [1.45, 0.66], head: 0.28 }),
  camel: (b) => {
    beast(b, { leg: 1.15, w: 0.7, h: 0.75, len: 1.9, col: [186, 148, 98], neck: [2.45, 1.45], head: 0.45, hw: 0.26 });
    for (const z of [-0.45, 0.3]) box(b, -0.2, 1.9, z - 0.22, 0.2, 2.25, z + 0.22, [172, 134, 86]);
  },
  flamingo: (b) => {
    box(b, -0.025, 0, -0.02, 0.025, 0.65, 0.02, [214, 110, 110]);
    box(b, -0.14, 0.65, -0.3, 0.14, 0.92, 0.22, [238, 138, 148]);
    b.both([0, 0.88, 0.2], [0, 0.82, 0.28], [0, 1.3, 0.34], [0, 1.34, 0.27], [238, 138, 148]);
    box(b, -0.05, 1.28, 0.26, 0.05, 1.38, 0.46, [238, 150, 158]);
    box(b, -0.03, 1.22, 0.44, 0.03, 1.32, 0.52, DARK);
  },
};

// an animal's reach from where it stands, whichever way it faces
export const REACH = { zebra: 1.5, rhino: 2.6, giraffe: 2.1, deer: 1, camel: 2, flamingo: 0.6 };
const rocks = ([x0, z0, x1, z1]) => [[0.18, 0.2, 1.3], [0.24, 0.26, 0.8], [0.8, 0.78, 1]].map(([u, v, r]) => [x0 + (x1 - x0) * u, z0 + (z1 - z0) * v, r]);

/** Where every animal stands, paddock by paddock: clear of each other, of the rocks and of the fence. */
export function stand() {
  return PADS.map(([x0, z0, x1, z1, kind, n], p) => {
    const list = [], fl = kind === 'flamingo';
    for (let i = 0; list.length < n && i < 4000; i++) {
      // scattered the same way every time
      const r = (k) => { const v = Math.sin((p * 977 + i) * 12.9898 + k * 78.233) * 43758.5453; return v - Math.floor(v); };
      const size = 0.85 + r(4) * 0.25, R = REACH[kind] * size, mx = fl ? 4 : R + 0.5, mz = fl ? 5 : R + 0.5; // flamingos stay in their pool
      const x = x0 + mx + (x1 - x0 - 2 * mx) * r(1), z = z0 + mz + (z1 - z0 - 2 * mz) * r(2);
      if (list.some((o) => Math.hypot(o.x - x, o.z - z) < R + o.R + 0.5) || rocks([x0, z0, x1, z1]).some(([u, v, s]) => Math.hypot(u - x, v - z) < R + s + 0.3)) continue;
      list.push({ x, z, yaw: r(3) * Math.PI * 2, size, R });
    }
    return { kind, pad: [x0, z0, x1, z1], list, rocks: rocks([x0, z0, x1, z1]), want: n };
  });
}

function herds() {
  const by = new Map();
  for (const { kind, list } of stand()) {
    if (!by.has(kind)) by.set(kind, []);
    for (const a of list) by.get(kind).push(a.x, kind === 'flamingo' ? 0.22 : 0.16, a.z, a.yaw, a.size);
  }
  return [...by].map(([kind, list]) => {
    const b = new Build();
    KINDS[kind](b);
    return { data: b.m.arrays(0, 0), at: Float32Array.from(list) };
  });
}

function zooParts(b, fine) {
  for (const ring of LION) brick(b, ring, 7.5, fine);
  hip(b, -637, -3599.5, -578, -3582.5, 7.75, 4.5);
  brick(b, HALL, 7, fine);
  hip(b, -616, -3555.5, -576, -3540, 7.25, 3.8);
  brick(b, APES, 6.5, fine);
  hip(b, -551, -3553, -526, -3512, 6.75, 4.2);
  for (const g of GATES) gate(b, ...g, fine);
  for (const p of PADS) paddock(b, p, fine);
}

const zooMade = made(-650, -3660, zooParts);
export function* lincolnZoo() {
  const out = yield* zooMade();
  out.herds = herds();
  return out;
}

export const lincolnConservatory = made(-750, -3930, (b, fine) => {
  house(b, -790, -3904, -746, -3878, 'x', 5.5, 8.5, fine);
  house(b, -787, -3969, -759, -3905, 'z', 4, 5, fine);
  house(b, -751, -3975, -720, -3915, 'z', 3.5, 4.5, fine);
  house(b, -730, -3907, -709, -3885, 'z', 3, 3.5, fine);
});

// the pavilion: an arch of bent boards, open at both ends, over the walk along the pond's east bank
export const southPond = made(-566, -3316, (b, fine) => {
  const c = Math.cos(1.745), s = Math.sin(1.745), n = fine ? 12 : 5, ribs = fine ? 9 : 3;
  const W = (t, y, u) => [-566 + c * t - s * u, y, -3316 + s * t + c * u]; // t along the walk, u across it
  const P = (i, k, shift = 0) => {
    const a = i / n * Math.PI, f = k / (ribs - 1), r = 1 + 0.12 * Math.cos(f * Math.PI * 2);
    return W(-8 + 16 * f + shift, 0.1 + Math.sin(a) * 5 * r, -Math.cos(a) * 5.5 * r);
  };
  for (let k = 0; k < ribs; k++) for (let i = 0; i < n; i++) {
    b.both(P(i, k), P(i + 1, k), P(i + 1, k, 0.5), P(i, k, 0.5), WOOD);
    if (k + 1 < ribs && (i + k) % 2) b.both(P(i, k), P(i, k + 1), P(i + 1, k + 1), P(i + 1, k), [188, 196, 188]);
  }
  for (const t of [-8, 8]) for (const u of [-6, 6]) { const [x, , z] = W(t, 0, u); b.c.post(x, z, 0.4, 1.5); }
});
