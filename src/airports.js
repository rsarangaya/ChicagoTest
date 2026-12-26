// Midway and O'Hare (see src/sites.js): runway and taxiway markings and the fence on the airfields the map paves,
// the terminals on the map's outlines and in their stead, control towers, jet bridges and parked airliners.
// Everything on a runway or taxiway is flat paint: no posts, no walls. No logos, no airline's colours copied.
//
// Data: runway and taxiway lines from Overture Maps infrastructure (src/airports_data.js, ODbL, see README.md);
// outlines and heights from the map. Sources for the rest (web search result summaries): the O'Hare tower heights,
// https://www.skyscrapercenter.com/complex/6314 ; Terminal 1's glass vaults are by Murphy/Jahn (from general
// knowledge, unconfirmed here).
// Unconfirmed: the markings' sizes, the fence's line, which building is which tower, the gates and their number, the
// aircraft, the garages' decks and every colour.
import { edges, panel, roof, made } from './museums.js';
import { FIELDS, TERMINALS } from './airports_data.js';
import { PORTALS } from './portals.js';

const PAINT = [222, 222, 214], YELLOW = [224, 184, 40], FENCE = [178, 184, 188];
const CONC = [192, 188, 180], GLASS = [70, 100, 124], MULL = [206, 210, 212], TRIM = [226, 228, 228], FLAT = [142, 140, 136], DECK = [176, 172, 164], DARK = [58, 60, 66], STEEL = [150, 156, 162], WHITE = [232, 234, 236];

// ---- paint: a flat quad from a to b (x, z), `w` wide, a little above the asphalt
function stripe(b, a, c, w, y, col) {
  const dx = c[0] - a[0], dz = c[1] - a[1], l = Math.hypot(dx, dz);
  if (l < 0.3) return;
  const nx = -dz / l * w / 2, nz = dx / l * w / 2;
  b.floor([a[0] + nx, y, a[1] + nz], [c[0] + nx, y, c[1] + nz], [c[0] - nx, y, c[1] - nz], [a[0] - nx, y, a[1] - nz], col);
}

// block letters on a 3 x 5 grid, rows from the top
const GLYPH = {
  0: '111101101101111', 1: '010110010010111', 2: '111001111100111', 3: '111001111001111', 4: '101101111001001',
  5: '111100111001111', 6: '111100111101111', 7: '111001001001001', 8: '111101111101111', 9: '111101111001111',
  L: '100100100100111', C: '111100100100111', R: '110101110101101',
};

// a runway's paint: thresholds, numbers, aiming blocks, centre line and edges
function runway(b, [ax, az, bx, bz, na, nb], all, y, fine) {
  const l = Math.hypot(bx - ax, bz - az), u = [(bx - ax) / l, (bz - az) / l];
  // s along, v to the right of someone heading along u
  const P = (s, v) => [ax + u[0] * s - u[1] * v, az + u[1] * s + u[0] * v];
  const crossed = (s, v) => all.some(([cx, cz, dx, dz]) => {
    if (cx === ax && cz === az) return false;
    const m = Math.hypot(dx - cx, dz - cz), p = P(s, v), t = ((p[0] - cx) * (dx - cx) + (p[1] - cz) * (dz - cz)) / m;
    return t > -5 && t < m + 5 && Math.abs((p[0] - cx) * (dz - cz) - (p[1] - cz) * (dx - cx)) / m < 24;
  });
  for (let s = 90; s < l - 110; s += 50) stripe(b, P(s, 0), P(s + 30, 0), 1, y, PAINT);
  for (const [name, at] of [[na, (s, v) => P(s, v)], [nb, (s, v) => P(l - s, -v)]]) {
    for (let k = 0; k < 6; k++) for (const side of [-1, 1]) stripe(b, at(6, side * (2.7 + k * 3.2)), at(36, side * (2.7 + k * 3.2)), 1.8, y, PAINT);
    for (const side of [-1, 1]) stripe(b, at(290, side * 10), at(335, side * 10), 6, y, PAINT);
    if (!fine) continue;
    // the number, and under it (nearer the threshold) the letter
    const word = (text, s0) => [...text].forEach((ch, i) => {
      const g = GLYPH[ch], v0 = (i - (text.length - 1) / 2) * 11;
      for (let row = 0; row < 5; row++) for (let col = 0; col < 3; col++) {
        if (g[row * 3 + col] !== '1') continue;
        const s = s0 + (4 - row) * 3.4, v = v0 + (col - 1) * 2.6;
        stripe(b, at(s, v), at(s + 3.4, v), 2.6, y, PAINT);
      }
    });
    const num = name.replace(/\D/g, ''), letter = name.replace(/\d/g, '');
    word(letter, 46);
    word(num, 68);
  }
  if (!fine) return;
  for (let s = 40; s < l - 40; s += 20) for (const v of [-21, 21]) if (!crossed(s + 10, v)) stripe(b, P(s, v), P(Math.min(s + 20, l - 40), v), 0.9, y, PAINT);
}

function fence(b, list) {
  for (const [x0, z0, x1, z1] of list) {
    b.wall([x0, z0], [x1, z1], 0, 2.6);
    // a crossed post, so it shows from every side, and three rails
    b.both([x0 - 0.16, 0, z0], [x0 + 0.16, 0, z0], [x0 + 0.16, 2.6, z0], [x0 - 0.16, 2.6, z0], FENCE);
    b.both([x0, 0, z0 - 0.16], [x0, 0, z0 + 0.16], [x0, 2.6, z0 + 0.16], [x0, 2.6, z0 - 0.16], FENCE);
    for (const h of [0.7, 1.55, 2.4]) b.both([x0, h, z0], [x1, h, z1], [x1, h + 0.2, z1], [x0, h + 0.2, z0], FENCE);
  }
}

// ---- control tower: a shaft, the glazed cab wider than it, the antennas
function tower(b, [x, z, H], fine) {
  const ring = (r, y, n, i) => [x + Math.cos(i / n * Math.PI * 2) * r, y, z + Math.sin(i / n * Math.PI * 2) * r];
  const n = 8, drum = (r0, r1, y0, y1, col) => { for (let i = 0; i < n; i++) b.quad(ring(r0, y0, n, i + 1), ring(r0, y0, n, i), ring(r1, y1, n, i), ring(r1, y1, n, i + 1), col); };
  const lid = (r, y, up, col) => { for (let i = 0; i < n; i++) { const p = ring(r, y, n, i), q = ring(r, y, n, i + 1); if (up) b.tri(q, p, [x, y, z], col); else b.tri(p, q, [x, y, z], col); } };
  drum(5.2, 3.8, 0, H - 9, CONC);
  lid(7, H - 9, false, TRIM);
  drum(7, 7, H - 9, H - 7.6, TRIM);
  drum(5.6, 6.8, H - 7.6, H - 3.6, GLASS);
  drum(7.2, 7.2, H - 3.6, H - 2.8, TRIM);
  lid(7.2, H - 2.8, true, FLAT);
  b.post(x, z, H - 2.8, H + 4, 0.2, STEEL);
  b.post(x + 2.5, z, H - 2.8, H + 1, 0.12, STEEL);
  if (fine) for (let i = 0; i < n; i++) { const p = ring(5.65, H - 7.6, n, i), q = ring(6.85, H - 3.6, n, i); b.both([p[0] - 0.12, p[1], p[2]], [p[0] + 0.12, p[1], p[2]], [q[0] + 0.12, q[1], q[2]], [q[0] - 0.12, q[1], q[2]], MULL); }
  b.c.post(x, z, 4.6, H - 9);
}

// ---- buildings on their outlines
function building(b, { t, h, lo, ring }, fine) {
  const base = t === 'bridge' || (t === 'garage' && lo > 1) ? lo : 0; // decks on stilts leave the ground under them free
  if (t === 'garage') {
    // open decks: slabs with a parapet, on columns round the edge
    const floors = Math.max(2, Math.round((h - base) / 3.3)), step = (h - base) / floors;
    for (const w of edges(ring)) {
      // a tunnel mouth in this face (src/portals.js): no slab below its top (4.3 m) and no column runs across it
      const gaps = [];
      for (const [cx, cz, nx, nz, tx, tz, left, right] of PORTALS) {
        const dx = cx - w.a[0], dz = cz - w.a[1], s = dx * w.t[0] + dz * w.t[1], turn = tx * w.t[0] + tz * w.t[1];
        if (s < 0 || s > w.l || Math.abs(dx * w.out[0] + dz * w.out[1]) > 1) continue;
        gaps.push([s + Math.min(-left * turn, right * turn) - 0.3, s + Math.max(-left * turn, right * turn) + 0.3]);
      }
      for (let k = 1; k <= floors; k++) {
        const y0 = base + k * step - 0.5, y1 = y0 + 1.2;
        let from = 0;
        if (y0 < 4.6) for (const [g0, g1] of gaps.sort((p, q) => p[0] - q[0])) { if (g0 > from) panel(b, w, from, g0, y0, y1, DECK); from = g1; }
        if (from < w.l) panel(b, w, from, w.l, y0, y1, DECK);
      }
      panel(b, w, 0, w.l, base, h, DARK, -0.6);
      if (lo <= 1) b.wall(w.a, w.b, 0, h);
      if (fine) for (let s = 1; s < w.l; s += 8) if (!gaps.some(([g0, g1]) => s + 0.7 > g0 && s < g1)) panel(b, w, s, s + 0.7, base, h, CONC, 0.04);
    }
    roof(b, ring, h, FLAT);
    return;
  }
  const H = Math.max(h, base + 3.2);
  for (const w of edges(ring)) {
    if (base < 1) b.wall(w.a, w.b, 0, H);
    const sill = Math.min(base + (t === 'bridge' ? 0.9 : 3.2), H - 1.6), head = H - 0.9;
    panel(b, w, 0, w.l, base, sill, CONC);
    panel(b, w, 0, w.l, sill, head, GLASS);
    panel(b, w, 0, w.l, head, H + 0.3, TRIM);
    if (!fine) continue;
    for (let s = 3; s < w.l - 1; s += 6) panel(b, w, s - 0.14, s + 0.14, sill, head, MULL, 0.07);
    if (head - sill > 5) panel(b, w, 0, w.l, (sill + head) / 2 - 0.15, (sill + head) / 2 + 0.15, MULL, 0.09);
    if (base < 1 && w.l > 14) for (let s = 9; s < w.l - 4; s += 30) panel(b, w, s - 1, s + 1, 0, 2.6, DARK, 0.06);
  }
  if (base >= 1) b.m.flat(ring.slice(), null, base, -1, ...CONC, 6, null);
  if (t === 'vault') vault(b, ring, H, fine);
  else roof(b, ring, H, FLAT);
}

// the glass barrel vault over a long concourse (Terminal 1)
function vault(b, ring, H, fine) {
  roof(b, ring, H, FLAT);
  // the vault runs the outline's length, along its middle
  const pts = [];
  for (let i = 0; i < ring.length; i += 2) pts.push([ring[i], ring[i + 1]]);
  const c = pts.reduce((m, p) => [m[0] + p[0] / pts.length, m[1] + p[1] / pts.length], [0, 0]);
  let xx = 0, xz = 0, zz = 0;
  for (const [x, z] of pts) { xx += (x - c[0]) ** 2; xz += (x - c[0]) * (z - c[1]); zz += (z - c[1]) ** 2; }
  const a = 0.5 * Math.atan2(2 * xz, xx - zz), u = [Math.cos(a), Math.sin(a)];
  const along = pts.map(([x, z]) => (x - c[0]) * u[0] + (z - c[1]) * u[1]), s0 = Math.min(...along) + 8, s1 = Math.max(...along) - 8;
  const R = 7, n = 8, P = (s, i) => { const t = i / n * Math.PI, v = -Math.cos(t) * R; return [c[0] + u[0] * s - u[1] * v, H + 0.1 + Math.sin(t) * R * 0.8, c[1] + u[1] * s + u[0] * v]; };
  for (let i = 0; i < n; i++) {
    b.both(P(s0, i), P(s1, i), P(s1, i + 1), P(s0, i + 1), i % 2 ? [150, 188, 204] : [136, 174, 192]);
    for (const s of [s0, s1]) { const m = [c[0] + u[0] * s, H + 0.1, c[1] + u[1] * s]; b.tri(P(s, i), P(s, i + 1), m, GLASS); b.tri(P(s, i + 1), P(s, i), m, GLASS); }
  }
  if (fine) for (let s = s0; s < s1; s += 9) for (let i = 0; i < n; i++) {
    const p = P(s, i), q = P(s, i + 1), r = P(s + 0.5, i + 1), t = P(s + 0.5, i);
    for (const v of [p, q, r, t]) v[1] += 0.08;
    b.both(p, t, r, q, WHITE);
  }
}

// ---- the parked airliner: nose toward +z, wheels on y 0
const TAILS = [[46, 92, 170], [180, 54, 52], [36, 48, 90], [44, 132, 130], [118, 124, 134]];
function airliner(tail) {
  const made = new (BUILD())();
  const b = made, n = 8;
  const rings = [[19, 0.15, 3.2], [17.2, 1.3, 3.35], [14, 1.95, 3.5], [-9, 1.95, 3.5], [-15, 1.1, 3.9], [-19, 0.25, 4.4]];
  const P = ([z, r, y], i) => [Math.cos(i / n * Math.PI * 2) * r, y + Math.sin(i / n * Math.PI * 2) * r, z];
  for (let k = 0; k + 1 < rings.length; k++) for (let i = 0; i < n; i++) b.quad(P(rings[k], i), P(rings[k], i + 1), P(rings[k + 1], i + 1), P(rings[k + 1], i), WHITE);
  const plate = (a, c, d, e, col) => b.both(a, c, d, e, col);
  for (const s of [-1, 1]) {
    plate([s * 1.8, 2.8, 4], [s * 17, 3.6, -4.5], [s * 17, 3.6, -6.5], [s * 1.8, 2.8, -3], STEEL); // wing
    plate([s * 0.8, 4.1, -14.5], [s * 7, 4.5, -18], [s * 7, 4.5, -19.3], [s * 0.6, 4.2, -18], STEEL); // tailplane
    const e = [[3.6, 1.6], [0, 1.6]], x = s * 6;
    for (let i = 0; i < 6; i++) {
      const q = (z, j, r = 1.05) => [x + Math.cos(j / 6 * Math.PI * 2) * r, e[0][1] + Math.sin(j / 6 * Math.PI * 2) * r, z];
      b.quad(q(3.4, i), q(3.4, i + 1), q(-0.4, i + 1, 0.8), q(-0.4, i, 0.8), [200, 204, 208]);
      b.tri(q(3.4, i + 1), q(3.4, i), [x, 1.6, 3.4], DARK);
    }
    box(b, s * 2.6 - 0.25, 0, -2.4, s * 2.6 + 0.25, 2.4, -1.6, DARK);
    for (let z = -8; z < 13; z += 1.4) plate([s * 1.97, 3.8, z], [s * 1.97, 3.8, z + 0.6], [s * 1.95, 4.2, z + 0.6], [s * 1.95, 4.2, z], DARK); // windows
  }
  plate([0, 5.2, -12.5], [0, 11, -17.5], [0, 11, -20], [0, 4.8, -18], tail); // fin
  plate([0, 4.4, 16.3], [0, 4.9, 16.3], [1.25, 4.3, 16], [1.25, 3.9, 16], DARK);
  plate([0, 4.4, 16.3], [0, 4.9, 16.3], [-1.25, 4.3, 16], [-1.25, 3.9, 16], DARK);
  box(b, -0.2, 0, 13.6, 0.2, 1.7, 14.2, DARK);
  return b.m.arrays(0, 0);
}
let Builder;
const BUILD = () => Builder;
function box(b, x0, y0, z0, x1, y1, z1, col) {
  b.both([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], col); b.both([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], col);
  b.both([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], col); b.both([x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0], col);
}

// jet bridges and the aircraft's collision
function gate(b, [x, z, yaw, , wx, wz, dx, dz], fine) {
  const l = Math.hypot(dx - wx, dz - wz), nx = -(dz - wz) / l * 1.5, nz = (dx - wx) / l * 1.5;
  const q = [[wx + nx, wz + nz], [dx + nx, dz + nz], [dx - nx, dz - nz], [wx - nx, wz - nz]];
  for (let i = 0; i < 4; i++) { const p = q[i], r = q[(i + 1) % 4]; b.both([p[0], 3, p[1]], [r[0], 3, r[1]], [r[0], 5.4, r[1]], [p[0], 5.4, p[1]], i % 2 ? DARK : MULL); }
  b.floor([q[0][0], 5.4, q[0][1]], [q[1][0], 5.4, q[1][1]], [q[2][0], 5.4, q[2][1]], [q[3][0], 5.4, q[3][1]], TRIM);
  const px = wx + (dx - wx) * 0.75, pz = wz + (dz - wz) * 0.75;
  b.post(px, pz, 0, 3, 0.35, STEEL);
  b.c.post(px, pz, 0.45, 3);
  const f = [Math.sin(yaw), Math.cos(yaw)];
  for (let s = -16; s <= 16; s += 4) b.c.post(x + f[0] * s, z + f[1] * s, 1.8, 5);
  for (const s of [-6, 6]) b.c.post(x + f[1] * s + f[0] * 1.5, z - f[0] * s + f[1] * 1.5, 1.1, 2.8);
}

// ---- the sites
const middle = (lines) => {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const l of lines) for (let i = 0; i < l.length; i += 2) { x0 = Math.min(x0, l[i]); x1 = Math.max(x1, l[i]); z0 = Math.min(z0, l[i + 1]); z1 = Math.max(z1, l[i + 1]); }
  return [Math.round((x0 + x1) / 2), Math.round((z0 + z1) / 2)];
};

function field(key) {
  const F = FIELDS[key], [ox, oz] = middle(F.runways.map((r) => r.slice(0, 4)));
  return made(ox, oz, (b, fine) => {
    for (const r of F.runways) runway(b, r, F.runways, fine ? 0.02 : 0.05, fine);
    if (F.tower) tower(b, F.tower, fine);
    if (!fine) return;
    for (const line of F.taxi) for (let i = 0; i + 3 < line.length; i += 2) stripe(b, [line[i], line[i + 1]], [line[i + 2], line[i + 3]], 0.45, 0.012, YELLOW);
    fence(b, F.fence);
  });
}

function terminal(key) {
  const T = TERMINALS[key], [ox, oz] = middle(T.builds.map((s) => s.ring));
  const towers = [...(T.towers ?? []), ...(T.tower ? [T.tower] : [])];
  const parts = made(ox, oz, (b, fine) => {
    Builder = b.constructor;
    for (const s of T.builds) building(b, s, fine);
    for (const t of towers) tower(b, t, fine);
    for (const g of T.gates) gate(b, g, fine);
  });
  return function* () {
    const value = yield* parts();
    value.herds = TAILS.map((tail, k) => ({ data: airliner(tail), at: new Float32Array(T.gates.filter((g) => g[3] === k).flatMap((g) => [g[0], 0, g[1], g[2], 1])) })).filter((h) => h.at.length);
    return value;
  };
}

export const midwayField = field('mdw'), ohareField = field('ord');
export const midway = terminal('midway'), terminal1 = terminal('t1'), terminals23 = terminal('t23'), terminal5 = terminal('t5');
