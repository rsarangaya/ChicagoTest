// The Red and Blue Line's underground stations: an island platform between the two real tracks, built when the player
// comes near. Importing this module eases the two tracks apart round each station (nobody sees a tunnel from outside)
// and gives the stations their platforms, so trains stop, open, announce and carry people there as anywhere else.
// The street entrance is the painted stairwell: walking into it takes you down, the stair on the platform brings you up.
import {
  BufferGeometry, Float32BufferAttribute, Mesh, MeshBasicMaterial, Color, CanvasTexture, SRGBColorSpace, DoubleSide,
} from 'three/webgpu';
import { STATIONS, LINES } from './cta.js';
import { ColBuilder } from './city.worker.js';

export const PLAT = -7;                       // platform top: a car's floor
const BED = -8.15, CEIL = -3.3, HALF = 45;    // track bed, ceiling, half a platform's length
const GAP = 7.6, FLAT = 55, EASE = 110;       // m between the tracks at a station, held for FLAT, gone by EASE
const EDGE = 1.6, WALL = 2.4;                 // track centre to platform edge, and to the outer wall
const STAIR0 = 33, STAIR1 = 43, STAIR_W = 1.7; // the stair up, along the platform
const TUBE = 32;                              // tunnel mouths, for someone on the platform

// ---------------------------------------------------------------- the tracks
const lengths = (p) => {
  const c = [0];
  for (let i = 2; i < p.length; i += 2) c.push(c[c.length - 1] + Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]));
  return c;
};
function pointAt(p, cum, s, out = [0, 0]) {
  let k = 0, hi = cum.length - 2;
  while (k < hi) { const m = (k + hi + 1) >> 1; if (cum[m] <= s) k = m; else hi = m - 1; }
  const t = Math.max(0, Math.min(1, (s - cum[k]) / (cum[k + 1] - cum[k] || 1)));
  out[0] = p[k * 2] + (p[k * 2 + 2] - p[k * 2]) * t; out[1] = p[k * 2 + 1] + (p[k * 2 + 3] - p[k * 2 + 1]) * t;
  return out;
}
function nearest(p, x, z, cum) {
  let best = Infinity, bx = 0, bz = 0, bs = 0;
  for (let i = 0; i + 3 < p.length; i += 2) {
    const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1], t = Math.max(0, Math.min(1, ((x - p[i]) * dx + (z - p[i + 1]) * dz) / (dx * dx + dz * dz || 1)));
    const d = Math.hypot(x - p[i] - dx * t, z - p[i + 1] - dz * t);
    if (d < best) { best = d; bx = p[i] + dx * t; bz = p[i + 1] + dz * t; if (cum) bs = cum[i / 2] + (cum[i / 2 + 1] - cum[i / 2]) * t; }
  }
  return { d: best, x: bx, z: bz, s: bs };
}

// the stretch of a track within r of (x, z), so that nothing below searches 45 km of line for each point
function beside(p, x, z, r) {
  let a = -1, b = -1;
  for (let i = 0; i < p.length; i += 2) {
    if (Math.abs(p[i] - x) < r && Math.abs(p[i + 1] - z) < r) { if (a < 0) a = i; b = i; }
    else if (a >= 0) break;
  }
  return a < 0 ? p : p.slice(Math.max(0, a - 2), b + 4);
}

const pairs = []; // [station index, line a, line b]
STATIONS.forEach((st, i) => {
  if (!st.underground) return;
  const on = LINES.filter((L) => L.stops.some((s) => s.station === i));
  if (on.length === 2) pairs.push([i, on[0], on[1]]);
});

// push both tracks of every station apart, each measured against the other as mapped
function spread() {
  const moves = new Map(); // line -> [{s0, other}]
  for (const [i, A, B] of pairs) for (const [L, M] of [[A, B], [B, A]]) {
    const at = L.stops.find((s) => s.station === i).s;
    if (!moves.has(L)) moves.set(L, []);
    moves.get(L).push({ s0: at, other: beside(M.pts, STATIONS[i].x, STATIONS[i].z, 300) });
  }
  const done = [];
  for (const [L, list] of moves) {
    const p = L.pts, cum = lengths(p), pts = [], y = [];
    for (let k = 0; k < cum.length; k++) {
      const a = cum[k], b = cum[k + 1] ?? a, n = list.some((m) => b > m.s0 - EASE - 5 && a < m.s0 + EASE + 5) ? Math.max(1, Math.ceil((b - a) / 5)) : 1;
      for (let j = 0; j < n; j++) {
        const s = a + (b - a) * j / n, q = pointAt(p, cum, s), h = L.y ? L.y[k] + ((L.y[k + 1] ?? L.y[k]) - L.y[k]) * j / n : 0;
        for (const m of list) {
          const far = Math.abs(s - m.s0);
          if (far >= EASE) continue;
          const o = nearest(m.other, q[0], q[1]);
          if (o.d < 0.5 || o.d >= GAP) continue;
          const w = far <= FLAT ? 1 : (EASE - far) / (EASE - FLAT), push = (GAP - o.d) / 2 * w / o.d;
          q[0] += (q[0] - o.x) * push; q[1] += (q[1] - o.z) * push;
          break;
        }
        pts.push(q[0], q[1]); y.push(h);
        if (b === a) break;
      }
    }
    done.push([L, pts, y]);
  }
  for (const [L, pts, y] of done) { L.pts = pts; if (L.y) L.y = y; }
}

export const SUBWAY = [];
function layout() {
  for (const [i, A, B] of pairs) {
    const st = STATIONS[i], ca = lengths(A.pts), cb = lengths(B.pts), s0 = nearest(A.pts, st.x, st.z, ca).s;
    const nearA = beside(A.pts, st.x, st.z, 300), nearB = beside(B.pts, st.x, st.z, 300);
    // along track a: its point, the other track's beside it, and the way across from one to the other
    const rows = [];
    for (let o = -HALF - TUBE; o <= HALF + TUBE + 0.01; o += 3.5) {
      const a = pointAt(A.pts, ca, s0 + o), b = nearest(nearB, a[0], a[1]);
      const gap = Math.hypot(b.x - a[0], b.z - a[1]) || 1;
      rows.push({ o, ax: a[0], az: a[1], bx: b.x, bz: b.z, nx: (b.x - a[0]) / gap, nz: (b.z - a[1]) / gap, gap });
    }
    // out: written into and returned, for callers that run every frame
    const at = (o, out = {}) => {
      let k = 0;
      while (k < rows.length - 2 && rows[k + 1].o < o) k++;
      const p = rows[k], q = rows[k + 1], t = (o - p.o) / (q.o - p.o);
      out.o = o; out.ax = p.ax + (q.ax - p.ax) * t; out.az = p.az + (q.az - p.az) * t; out.bx = p.bx + (q.bx - p.bx) * t; out.bz = p.bz + (q.bz - p.bz) * t;
      out.nx = p.nx + (q.nx - p.nx) * t; out.nz = p.nz + (q.nz - p.nz) * t; out.gap = p.gap + (q.gap - p.gap) * t;
      return out;
    };
    const c = at(0), x = (c.ax + c.bx) / 2, z = (c.az + c.bz) / 2;
    const e = at(1), f = at(-1), l = Math.hypot(e.ax - f.ax, e.az - f.az) || 1, ux = (e.ax - f.ax) / l, uz = (e.az - f.az) / l;
    const line = A.color;
    SUBWAY.push({ i, name: st.name, x, z, ux, uz, at, color: line, entrance: st.entrance ?? st.stairs[0] });
    // the platforms the trains know: one for each track, along it
    for (const [T, cum, other] of [[A, ca, B], [B, cb, A]]) {
      const mid = nearest(T.pts, x, z, cum).s, axis = [];
      for (let k = 0; k <= 20; k++) axis.push(...pointAt(T.pts, cum, mid - HALF + k * HALF / 10));
      const dx = axis[22] - axis[18], dz = axis[23] - axis[19], d = Math.hypot(dx, dz), o = nearest(other === A ? nearA : nearB, axis[20], axis[21]);
      const side = (o.x - axis[20]) * -dz + (o.z - axis[21]) * dx > 0 ? 1 : -1;
      const gap = o.d;
      st.platforms.push({
        sub: true, x, z, dirx: dx / d, dirz: dz / d, len: HALF * 2, side, island: 1, w: (gap - EDGE * 2) / 2, floor: PLAT, axis,
        ...(T === A ? { benches: [-18, 4, 20], benchAt: [gap / 2, gap / 2, gap / 2] } : {}),
      });
    }
  }
}
spread();
layout();

// ---------------------------------------------------------------- one station's mesh and collision
const tmp = new Color();
class Soup {
  constructor() { this.p = []; this.c = []; }
  quad(a, b, c, d, hex, k = 1) {
    tmp.setHex(hex);
    for (const v of [a, b, c, a, c, d]) { this.p.push(...v); this.c.push(tmp.r * k, tmp.g * k, tmp.b * k); }
  }
  box(x0, y0, z0, x1, y1, z1, ux, uz, hex) { // x along (ux, uz), z across
    const P = (a, y, b) => [x0 + ux * a - uz * b, y, z0 + uz * a + ux * b];
    const a = x1, b = z1;
    this.quad(P(-a, y1, -b), P(a, y1, -b), P(a, y1, b), P(-a, y1, b), hex);
    this.quad(P(-a, y0, -b), P(a, y0, -b), P(a, y1, -b), P(-a, y1, -b), hex, 0.8);
    this.quad(P(a, y0, b), P(-a, y0, b), P(-a, y1, b), P(a, y1, b), hex, 0.8);
    this.quad(P(a, y0, -b), P(a, y0, b), P(a, y1, b), P(a, y1, -b), hex, 0.6);
    this.quad(P(-a, y0, b), P(-a, y0, -b), P(-a, y1, -b), P(-a, y1, b), hex, 0.6);
  }
  geometry() {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(this.p, 3));
    g.setAttribute('color', new Float32BufferAttribute(this.c, 3));
    g.computeBoundingSphere();
    return g;
  }
}

function floorTri(col, a, b, c, up = true) { // the collider walks on what faces up
  const faces = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]) > 0;
  col.tri(...a, ...(faces === up ? b : c), ...(faces === up ? c : b));
}
const floorQuad = (col, a, b, c, d, up) => { floorTri(col, a, b, c, up); floorTri(col, a, c, d, up); };

function build(S) {
  const m = new Soup(), caps = new Soup(), col = new ColBuilder(), STEP = 3.5;
  const line = parseInt(S.color.slice(1), 16);
  // points of a cross-section, `in` metres from track a or b towards the middle (negative: outwards)
  const A = (r, inward, y) => [r.ax + r.nx * inward, y, r.az + r.nz * inward];
  const B = (r, inward, y) => [r.bx - r.nx * inward, y, r.bz - r.nz * inward];
  const M = (r, side, y) => [(r.ax + r.bx) / 2 + r.nx * side, y, (r.az + r.bz) / 2 + r.nz * side];
  const n = Math.ceil(HALF * 2 / STEP);
  for (let k = 0; k < n; k++) {
    const r = S.at(-HALF + k * HALF * 2 / n), t = S.at(-HALF + (k + 1) * HALF * 2 / n), even = k & 1;
    // platform: tiles, a yellow edge with its white line, the sides down to the track bed
    for (const [P, sgn] of [[A, 1], [B, -1]]) {
      m.quad(P(r, EDGE, PLAT), P(t, EDGE, PLAT), P(t, EDGE + 0.55, PLAT), P(r, EDGE + 0.55, PLAT), 0xd9b43a, even ? 0.95 : 0.85);
      m.quad(P(r, EDGE + 0.55, PLAT), P(t, EDGE + 0.55, PLAT), M(t, -sgn * 0.01, PLAT), M(r, -sgn * 0.01, PLAT), 0x8d8a84, even ? 0.92 : 0.8);
      m.quad(P(r, EDGE, BED), P(t, EDGE, BED), P(t, EDGE, PLAT), P(r, EDGE, PLAT), 0x3a3834);
      col.wall(...xz(P(r, EDGE, 0)), ...xz(P(t, EDGE, 0)), BED, PLAT - 0.02);
      // outer wall: dado, tiles, the line's stripe, tiles
      let y0 = BED;
      for (const [y1, hex, lit] of [[-6.6, 0x45423e, 1], [-5.1, 0xcfd0c8, even ? 0.82 : 0.76], [-4.75, line, 0.9], [CEIL, 0xbfc0b8, even ? 0.6 : 0.55]]) {
        m.quad(P(r, -WALL, y0), P(t, -WALL, y0), P(t, -WALL, y1), P(r, -WALL, y1), hex, lit);
        y0 = y1;
      }
      col.wall(...xz(P(r, -WALL, 0)), ...xz(P(t, -WALL, 0)), BED, CEIL);
      // rails
      for (const off of [-0.72, 0.72]) {
        m.quad(P(r, off - 0.05, BED + 0.15), P(t, off - 0.05, BED + 0.15), P(t, off + 0.05, BED + 0.15), P(r, off + 0.05, BED + 0.15), 0xb9b6b0, 0.8);
        m.quad(P(r, off + 0.05 * sgn, BED), P(t, off + 0.05 * sgn, BED), P(t, off + 0.05 * sgn, BED + 0.15), P(r, off + 0.05 * sgn, BED + 0.15), 0x5a4636);
      }
    }
    m.quad(A(r, -WALL, BED), A(t, -WALL, BED), B(t, -WALL, BED), B(r, -WALL, BED), 0x24221f, even ? 1 : 0.8);
    m.quad(A(r, -WALL, CEIL), A(t, -WALL, CEIL), B(t, -WALL, CEIL), B(r, -WALL, CEIL), 0x54524d, even ? 0.62 : 0.5);
    // two rows of light over the platform
    for (const side of [-1.2, 1.2]) m.quad(M(r, side - 0.14, CEIL - 0.02), M(t, side - 0.14, CEIL - 0.02), M(t, side + 0.14, CEIL - 0.02), M(r, side + 0.14, CEIL - 0.02), 0xfff3d0, even ? 1 : 0.25);
    floorQuad(col, M(r, -r.gap / 2 + EDGE, PLAT), M(t, -t.gap / 2 + EDGE, PLAT), M(t, t.gap / 2 - EDGE, PLAT), M(r, r.gap / 2 - EDGE, PLAT));
    floorQuad(col, A(r, -WALL, BED), A(t, -WALL, BED), B(t, -WALL, BED), B(r, -WALL, BED));
    floorQuad(col, A(r, -WALL, CEIL), A(t, -WALL, CEIL), B(t, -WALL, CEIL), B(r, -WALL, CEIL), false);
  }
  // columns down the middle, clear of the benches and the stair
  for (let o = -39; o <= 30; o += 8.5) {
    const r = S.at(o), c = M(r, 0, 0);
    m.box(c[0], PLAT, c[2], 0.22, CEIL, 0.22, S.ux, S.uz, line);
    for (const [a, b] of [[0.22, 0], [0, 0.22]]) col.wall(c[0] - S.ux * a + S.uz * b, c[2] - S.uz * a - S.ux * b, c[0] + S.ux * a - S.uz * b, c[2] + S.uz * a + S.ux * b, PLAT, CEIL);
  }
  // benches (their seats are city.js's, from the platform record)
  for (const o of [-18, 4, 20]) {
    const c = M(S.at(o), 0, 0);
    m.box(c[0], PLAT + 0.38, c[2], 0.95, PLAT + 0.47, 0.32, S.ux, S.uz, 0x6b4a32);
    m.box(c[0], PLAT + 0.47, c[2], 0.95, PLAT + 1.0, 0.04, S.ux, S.uz, 0x6b4a32);
    for (const d of [-0.7, 0.7]) m.box(c[0] + S.ux * d, PLAT, c[2] + S.uz * d, 0.05, PLAT + 0.38, 0.25, S.ux, S.uz, 0x2c2e30);
  }
  // the stair up into the ceiling, and the dark opening it leads through
  const steps = 18, w = STAIR_W / 2;
  for (let k = 0; k < steps; k++) {
    const o0 = STAIR0 + (STAIR1 - STAIR0) * k / steps, o1 = STAIR0 + (STAIR1 - STAIR0) * (k + 1) / steps, y = PLAT + (CEIL - PLAT) * (k + 1) / steps;
    const r = S.at(o0), t = S.at(o1), y0 = PLAT + (CEIL - PLAT) * k / steps;
    m.quad(M(r, -w, y0), M(r, w, y0), M(r, w, y), M(r, -w, y), 0x6c6a66);
    m.quad(M(r, -w, y), M(r, w, y), M(t, w, y), M(t, -w, y), 0x9a9791);
    for (const s of [-w, w]) {
      m.quad(M(r, s, PLAT), M(t, s, PLAT), M(t, s, y), M(r, s, y), 0x55534f);
      m.quad(M(r, s, y + 0.85), M(t, s, y + 0.85 + (CEIL - PLAT) / steps), M(t, s, y + 0.93 + (CEIL - PLAT) / steps), M(r, s, y + 0.93), 0xc8ccd0);
    }
  }
  const p = S.at(STAIR0), q = S.at(STAIR1);
  floorQuad(col, M(p, -w, PLAT), M(q, -w, CEIL), M(q, w, CEIL), M(p, w, PLAT));
  for (const s of [-w, w]) col.wall(...xz(M(p, s, 0)), ...xz(M(q, s, 0)), PLAT, CEIL);
  m.quad(M(S.at(39), -w, CEIL - 0.03), M(q, -w, CEIL - 0.03), M(q, w, CEIL - 0.03), M(S.at(39), w, CEIL - 0.03), 0x0b0d10);
  // the ends: a wall with a mouth over each track; behind the mouths a length of dark tunnel
  for (const o of [-HALF, HALF]) {
    const r = S.at(o), half = 1.95, top = -3.9;
    m.quad(A(r, half, BED), B(r, half, BED), B(r, half, CEIL), A(r, half, CEIL), 0x6b6963);
    for (const P of [A, B]) {
      m.quad(P(r, -WALL, BED), P(r, -half, BED), P(r, -half, CEIL), P(r, -WALL, CEIL), 0x6b6963);
      m.quad(P(r, -half, top), P(r, half, top), P(r, half, CEIL), P(r, -half, CEIL), 0x6b6963);
      const far = S.at(o + Math.sign(o) * TUBE);
      for (const [a, b, ya, yb] of [[-half, -half, BED, top], [half, half, BED, top], [-half, half, top, top], [-half, half, BED, BED]]) {
        caps.quad(P(r, a, ya), P(far, a, ya), P(far, b, yb), P(r, b, yb), 0x0c0d0f, ya === top ? 0.6 : 1);
      }
      caps.quad(P(far, -half, BED), P(far, half, BED), P(far, half, top), P(far, -half, top), 0x000000);
    }
    col.wall(...xz(A(r, -WALL, 0)), ...xz(B(r, -WALL, 0)), BED, CEIL);
  }
  return { m, caps, col: col.build() };
}
const xz = (v) => [v[0], v[2]];

// the station's name on both outer walls, every 18 m, facing the platform
function boards(S) {
  const canvas = document.createElement('canvas');
  canvas.width = 512; canvas.height = 64;
  const g = canvas.getContext('2d');
  g.fillStyle = '#14171a'; g.fillRect(0, 0, 512, 64);
  g.fillStyle = S.color; g.fillRect(0, 54, 512, 10);
  g.fillStyle = '#fff'; g.font = 'bold 36px Helvetica, Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(S.name, 256, 29, 496);
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace; map.anisotropy = 4;
  const p = [], uv = [];
  for (let o = -36; o <= 36; o += 18) for (const [end, sgn] of [['a', -1], ['b', 1]]) {
    const r = S.at(o), t = S.at(o + 1), x = r[`${end}x`], z = r[`${end}z`], tx = t[`${end}x`] - x, tz = t[`${end}z`] - z, l = Math.hypot(tx, tz) || 1;
    const nx = r.nx * sgn, nz = r.nz * sgn; // out from the middle, towards this wall
    const wx = x + nx * (WALL - 0.04), wz = z + nz * (WALL - 0.04);
    // the reader faces the wall: their right is (-nz, nx)
    const way = (tx * -nz + tz * nx) / l > 0 ? 1 : -1, rx = tx / l * way * 1.9, rz = tz / l * way * 1.9;
    const q = [[wx - rx, -5.95, wz - rz, 0, 0], [wx + rx, -5.95, wz + rz, 1, 0], [wx + rx, -5.47, wz + rz, 1, 1], [wx - rx, -5.47, wz - rz, 0, 1]];
    for (const k of [0, 1, 2, 0, 2, 3]) { p.push(q[k][0], q[k][1], q[k][2]); uv.push(q[k][3], q[k][4]); }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(p, 3));
  geo.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  geo.computeBoundingSphere();
  return new Mesh(geo, new MeshBasicMaterial({ map, fog: false, side: DoubleSide }));
}

// ---------------------------------------------------------------- the system
export class Subway {
  constructor(game) {
    this.game = game;
    this.built = new Map(); // station -> { meshes, col }
    this.near = [];         // the built ones, as a list: walked every frame
    this.row = {};
    this.below = false;     // on foot (or sitting) down in a station
    this.wait = 0; this.to = null; this.armed = true;
    this.material = new MeshBasicMaterial({ vertexColors: true, fog: false, side: DoubleSide });
  }

  /** Down at (x, z): between a station's tunnel mouths, give or take `more` metres. */
  covers(x, z, more = 0) {
    const list = this.near;
    for (let i = 0; i < list.length; i++) {
      const S = list[i], u = (x - S.x) * S.ux + (z - S.z) * S.uz;
      if (u < -HALF - more || u > HALF + more) continue;
      const r = S.at(u, this.row);
      if (Math.abs((x - (r.ax + r.bx) / 2) * r.nx + (z - (r.az + r.bz) / 2) * r.nz) < r.gap / 2 + WALL + 1) return S;
    }
    return null;
  }

  _build(S) {
    if (this.built.has(S)) return;
    const d = build(S), meshes = [new Mesh(d.m.geometry(), this.material), new Mesh(d.caps.geometry(), this.material)];
    if (typeof document !== 'undefined') meshes.push(boards(S));
    for (const o of meshes) { o.userData.below = true; o.visible = false; o.matrixAutoUpdate = false; this.game.scene?.add(o); }
    this.built.set(S, { meshes, col: d.col });
    this.near.push(S);
    this.game.col?.addTile(d.col);
  }

  _drop(S) {
    const b = this.built.get(S);
    this.game.col?.removeTile(b.col);
    for (const o of b.meshes) { this.game.scene?.remove(o); o.geometry.dispose(); if (o.material !== this.material) { o.material.map.dispose(); o.material.dispose(); } }
    this.built.delete(S);
    this.near.splice(this.near.indexOf(S), 1);
  }

  _go(x, y, z, yaw) {
    this.to = { x, y, z, yaw };
    this.wait = 0.25;
    this.game.hud?.fade?.(1, 0.2);
  }

  update(dt) {
    const P = this.game.player;
    if (!P) return;
    const p = P.pos, riding = !!P.riding;
    for (let i = 0; i < SUBWAY.length; i++) {
      const S = SUBWAY[i], dx = p.x - S.x, dz = p.z - S.z, far = dx * dx + dz * dz, e = S.entrance;
      const near = far < (riding ? 260 * 260 : 130 * 130) || (p.x - e.x) ** 2 + (p.z - e.z) ** 2 < 40 * 40;
      if (near) this._build(S);
      else if (far > 320 * 320 && this.built.has(S)) this._drop(S);
    }
    const at = p.y < -5.2 ? this.covers(p.x, p.z, 2) : null;
    this.below = !!at && !riding;
    // seen from a platform, or from a train under ground; the dark mouths are only for the platform
    const down = !!this.game.train?.under;
    for (let i = 0; i < this.near.length; i++) {
      const b = this.built.get(this.near[i]);
      b.meshes[0].visible = this.below || down;
      b.meshes[1].visible = this.below;
      if (b.meshes[2]) b.meshes[2].visible = this.below || down;
    }

    if (this.to) {
      if ((this.wait -= dt) > 0) return;
      const t = this.to;
      this.to = null;
      P.teleport(t.x, t.z, t.y);
      P.yaw = t.yaw; this.game.cam?.snap?.(t.yaw);
      this.below = t.y < -5.2; // before the player's own step: down there is not water
      this.game.hud?.fade?.(0, 0.3);
      this.armed = false;
      return;
    }
    if (P.mode !== 'foot' || riding || P.traveling) return;

    // up the platform's stair
    if (this.below || p.y < -3.5) {
      const S = this.covers(p.x, p.z);
      if (S) {
        const u = (p.x - S.x) * S.ux + (p.z - S.z) * S.uz;
        if (u > STAIR0 && p.y > -5.4) {
          const e = S.entrance;
          this._go(e.x + 3.6, this.game.col?.floor(e.x + 3.6, e.z, 2) ?? 0.12, e.z, -Math.PI / 2);
        }
        return;
      }
    }
    // into the stairwell painted on the pavement (stations.js: from x + 2.4 down towards -x)
    let inside = false;
    for (let i = 0; i < SUBWAY.length; i++) {
      const e = SUBWAY[i].entrance, dx = p.x - e.x, dz = p.z - e.z;
      if (dx < -2.6 || dx > 1.4 || dz < -1.15 || dz > 1.15 || Math.abs(p.y) > 0.8) continue;
      inside = true;
      if (!this.armed) break;
      const S = SUBWAY[i];
      this._build(S);
      const r = S.at(STAIR0 - 8); // off the middle line: not behind a column, the camera clear of the stair
      this._go((r.ax + r.bx) / 2 + r.nx * 1.1, PLAT, (r.az + r.bz) / 2 + r.nz * 1.1, Math.atan2(S.ux, S.uz));
      break;
    }
    if (!inside) this.armed = true;
  }
}
