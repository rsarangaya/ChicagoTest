// Fetches, decodes and meshes the city. Also importable from Node (tools/test_collision.mjs):
// the pure functions are exported and the message handler only installs itself inside a worker.
import earcut from 'three/src/extras/lib/earcut.js';

// Style ids, stored in tint.a. 0..5 are the building styles of build_map.py. Keep in sync with materials.js.
export const S = {
  plain: 0, roof: 6, asphalt: 7, walk: 8, grass: 9, sand: 10, ballast: 11,
  stone: 12, paint: 13, metal: 14, wood: 15, under: 16,
};
const WALK_Y = 0.12, UNDER_Y = -0.9, RIVER_BOTTOM = -8;
const BAY = [3.0, 2.6, 1.6, 3.0, 4.0, 2.4];
const FLOOR = [3.6, 3.5, 3.9, 3.7, 3.4, 3.7];

// ---------------------------------------------------------------- decode
export function decode(buf) {
  const s = new Int16Array(buf), u = new Uint16Array(buf);
  let i = 0;
  const n = () => u[i++];
  const i16 = () => s[i++];
  // ring: count, first point absolute, then deltas
  const ring = (k) => {
    const c = n(), a = new Float32Array(c * 2);
    let x = 0, z = 0;
    for (let j = 0; j < c; j++) {
      x += s[i++]; z += s[i++];
      a[j * 2] = x * k; a[j * 2 + 1] = z * k;
    }
    return a;
  };
  const poly = (k) => {
    const c = n(), r = [];
    for (let j = 0; j < c; j++) r.push(ring(k));
    return r;
  };
  const list = (f) => {
    const c = n(), r = [];
    for (let j = 0; j < c; j++) r.push(f());
    return r;
  };
  const NX = n(), NZ = n(), TILE = n(), X0 = i16(), Z0 = i16();
  const tiles = [];
  for (let tz = 0; tz < NZ; tz++) for (let tx = 0; tx < NX; tx++) {
    const t = { tx, tz, x0: X0 + tx * TILE, z0: Z0 + tz * TILE, x1: X0 + (tx + 1) * TILE, z1: Z0 + (tz + 1) * TILE };
    t.buildings = list(() => {
      const lo = i16() * 0.1, hi = i16() * 0.1, apex = i16() * 0.1, a = n(), b = n();
      return { lo, hi, apex, r: a >> 8, g: a & 255, b: b >> 8, style: b & 255, ring: ring(0.1) };
    });
    t.layers = [];
    for (let l = 0; l < 6; l++) t.layers.push(list(() => poly(0.1)));
    t.shore = list(() => ring(0.1));
    t.rails = list(() => ring(0.1));
    const nt = n();
    t.trees = new Float32Array(nt * 2);
    for (let j = 0; j < nt * 2; j++) t.trees[j] = i16() * 0.1;
    tiles.push(t);
  }
  const nn = n();
  const nx = new Float32Array(nn), nz = new Float32Array(nn), sig = new Uint8Array(nn);
  for (let j = 0; j < nn; j++) { nx[j] = i16() * 0.1; nz[j] = i16() * 0.1; sig[j] = n(); }
  const out = Array.from({ length: nn }, () => []);
  const edges = list(() => {
    const a = n(), b = n(), cls = n(), oneway = n(), w = n() * 0.1, pts = ring(0.1);
    let len = 0;
    for (let k = 2; k < pts.length; k += 2) len += Math.hypot(pts[k] - pts[k - 2], pts[k + 1] - pts[k - 1]);
    return { a, b, cls, oneway, w, pts, len };
  });
  edges.forEach((e, k) => {
    out[e.a].push(k * 2);
    if (!e.oneway) out[e.b].push(k * 2 + 1);
  });
  const loop = ring(0.1);
  const lLines = list(() => ring(0.1));
  const farLand = list(() => poly(0.4));
  const farBuildings = list(() => {
    const h = i16() * 0.4, a = n(), b = n();
    return { lo: 0, hi: h, apex: 0, r: a >> 8, g: a & 255, b: b >> 8, style: b & 255, ring: ring(0.4) };
  });
  if (i !== u.length) throw new Error(`city.bin: read ${i} of ${u.length} words`);
  return { NX, NZ, TILE, X0, Z0, tiles, graph: { nx, nz, sig, edges, out }, loop, lLines, farLand, farBuildings };
}

// ---------------------------------------------------------------- mesh building
export class Mesh {
  constructor() { this.p = []; this.n = []; this.uv = []; this.t = []; this.ix = []; this.count = 0; }
  vert(x, y, z, nx, ny, nz, u, v, r, g, b, st) {
    this.p.push(x, y, z); this.n.push(nx, ny, nz); this.uv.push(u, v); this.t.push(r, g, b, st);
    return this.count++;
  }
  // vertical quad from a to b, front side = normal (dz, 0, -dx)
  wall(ax, az, bx, bz, y0, y1, u0, u1, v0, v1, r, g, b, st) {
    const dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz) || 1, nx = dz / l, nz = -dx / l;
    const k = this.vert(ax, y0, az, nx, 0, nz, u0, v0, r, g, b, st);
    this.vert(ax, y1, az, nx, 0, nz, u0, v1, r, g, b, st);
    this.vert(bx, y1, bz, nx, 0, nz, u1, v1, r, g, b, st);
    this.vert(bx, y0, bz, nx, 0, nz, u1, v0, r, g, b, st);
    this.ix.push(k, k + 1, k + 2, k, k + 2, k + 3);
  }
  // triangle wound so that its normal has the wanted y sign (up: 1, down: -1)
  tri(a, b, c, r, g, bl, st, up = 1) {
    let ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    let vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (ny * up < 0) { const s = b; b = c; c = s; nx = -nx; ny = -ny; nz = -nz; }
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    const k = this.vert(a[0], a[1], a[2], nx, ny, nz, a[0], a[2], r, g, bl, st);
    this.vert(b[0], b[1], b[2], nx, ny, nz, b[0], b[2], r, g, bl, st);
    this.vert(c[0], c[1], c[2], nx, ny, nz, c[0], c[2], r, g, bl, st);
    this.ix.push(k, k + 1, k + 2);
  }
  // horizontal polygon; coords = flat x,z of outer ring then holes
  flat(coords, holes, y, up, r, g, b, st, floor) {
    const idx = earcut(coords, holes, 2);
    const base = this.count, ny = up;
    for (let j = 0; j < coords.length; j += 2) this.vert(coords[j], y, coords[j + 1], 0, ny, 0, coords[j], coords[j + 1], r, g, b, st);
    for (let j = 0; j < idx.length; j += 3) {
      let a = idx[j], c = idx[j + 1], d = idx[j + 2];
      const area = (coords[c * 2] - coords[a * 2]) * (coords[d * 2 + 1] - coords[a * 2 + 1])
        - (coords[d * 2] - coords[a * 2]) * (coords[c * 2 + 1] - coords[a * 2 + 1]);
      // 3D normal y of (a,c,d) is -area
      if (-area * up < 0) { const s = c; c = d; d = s; }
      this.ix.push(base + a, base + c, base + d);
      if (floor) floor.tri(coords[a * 2], y, coords[a * 2 + 1], coords[c * 2], y, coords[c * 2 + 1], coords[d * 2], y, coords[d * 2 + 1]);
    }
  }
  // axis-rotated box: centre, half sizes along (ux,uz) and its perpendicular
  box(cx, cz, y0, y1, hx, hz, ux, uz, r, g, b, st, col, bottom) {
    const vx = -uz, vz = ux;
    const c = [
      cx - ux * hx - vx * hz, cz - uz * hx - vz * hz, cx + ux * hx - vx * hz, cz + uz * hx - vz * hz,
      cx + ux * hx + vx * hz, cz + uz * hx + vz * hz, cx - ux * hx + vx * hz, cz - uz * hx + vz * hz,
    ];
    for (let j = 0; j < 4; j++) {
      const k = (j + 1) % 4;
      this.wall(c[j * 2], c[j * 2 + 1], c[k * 2], c[k * 2 + 1], y0, y1, 0, 0, 0, 0, r, g, b, st);
      if (col) col.wall(c[j * 2], c[j * 2 + 1], c[k * 2], c[k * 2 + 1], y0, y1);
    }
    this.flat(c, null, y1, 1, r, g, b, st, col);
    if (bottom) this.flat(c, null, y0, -1, r, g, b, st, null);
  }
  arrays() {
    const tint = new Uint8Array(this.t);
    return {
      position: new Float32Array(this.p), normal: new Float32Array(this.n), uv: new Float32Array(this.uv), tint,
      index: this.count > 65535 ? new Uint32Array(this.ix) : new Uint16Array(this.ix),
    };
  }
}

// ---------------------------------------------------------------- collision data
const CELL = 16;
export class ColBuilder {
  constructor() { this.f = []; this.w = []; }
  tri(ax, ay, az, bx, by, bz, cx, cy, cz) { this.f.push(ax, ay, az, bx, by, bz, cx, cy, cz); }
  wall(x0, z0, x1, z1, y0, y1) { this.w.push(x0, z0, x1, z1, y0, y1); }
  // kind per floor triangle: 1 walkable (facing up), 0 ceiling (ray only)
  build(kinds) {
    const tris = new Float32Array(this.f), walls = new Float32Array(this.w);
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity, y1 = -Infinity, y0 = Infinity;
    const grow = (x, y, z) => {
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
    };
    for (let j = 0; j < tris.length; j += 3) grow(tris[j], tris[j + 1], tris[j + 2]);
    for (let j = 0; j < walls.length; j += 6) { grow(walls[j], walls[j + 4], walls[j + 1]); grow(walls[j + 2], walls[j + 5], walls[j + 3]); }
    if (x0 > x1) { x0 = z0 = y0 = 0; x1 = z1 = y1 = 0; }
    const nx = Math.max(1, Math.ceil((x1 - x0) / CELL)), nz = Math.max(1, Math.ceil((z1 - z0) / CELL));
    const cx = (x) => Math.min(nx - 1, Math.max(0, ((x - x0) / CELL) | 0));
    const cz = (z) => Math.min(nz - 1, Math.max(0, ((z - z0) / CELL) | 0));
    const csr = (count, bounds) => {
      const start = new Uint32Array(nx * nz + 1);
      const b = new Float64Array(4);
      for (let j = 0; j < count; j++) {
        bounds(j, b);
        for (let z = cz(b[1]); z <= cz(b[3]); z++) for (let x = cx(b[0]); x <= cx(b[2]); x++) start[z * nx + x + 1]++;
      }
      for (let c = 0; c < nx * nz; c++) start[c + 1] += start[c];
      const items = new Uint32Array(start[nx * nz]), at = start.slice(0, nx * nz);
      for (let j = 0; j < count; j++) {
        bounds(j, b);
        for (let z = cz(b[1]); z <= cz(b[3]); z++) for (let x = cx(b[0]); x <= cx(b[2]); x++) items[at[z * nx + x]++] = j;
      }
      return { start, items };
    };
    const F = csr(tris.length / 9, (j, b) => {
      const k = j * 9;
      b[0] = Math.min(tris[k], tris[k + 3], tris[k + 6]); b[1] = Math.min(tris[k + 2], tris[k + 5], tris[k + 8]);
      b[2] = Math.max(tris[k], tris[k + 3], tris[k + 6]); b[3] = Math.max(tris[k + 2], tris[k + 5], tris[k + 8]);
    });
    const W = csr(walls.length / 6, (j, b) => {
      const k = j * 6;
      b[0] = Math.min(walls[k], walls[k + 2]); b[1] = Math.min(walls[k + 1], walls[k + 3]);
      b[2] = Math.max(walls[k], walls[k + 2]); b[3] = Math.max(walls[k + 1], walls[k + 3]);
    });
    const kind = new Uint8Array(tris.length / 9);
    for (let j = 0; j < kind.length; j++) {
      const k = j * 9;
      // normal y sign
      const ny = (tris[k + 5] - tris[k + 2]) * (tris[k + 6] - tris[k]) - (tris[k + 3] - tris[k]) * (tris[k + 8] - tris[k + 2]);
      kind[j] = ny > 0 ? 1 : 0;
    }
    return { x0, z0, x1, z1, y0, y1, nx, nz, cell: CELL, tris, kind, walls, fStart: F.start, fItems: F.items, wStart: W.start, wItems: W.items };
  }
}

// ---------------------------------------------------------------- helpers
function rand(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function inRing(r, x, z) {
  let c = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    if ((r[i + 1] > z) !== (r[j + 1] > z) && x < (r[j] - r[i]) * (z - r[i + 1]) / (r[j + 1] - r[i + 1]) + r[i]) c = !c;
  }
  return c;
}
function inPolys(polys, x, z) {
  for (const p of polys) {
    let c = false;
    for (const r of p) if (inRing(r, x, z)) c = !c;
    if (c) return true;
  }
  return false;
}
function ringArea(r) {
  let a = 0;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) a += r[j] * r[i + 1] - r[i] * r[j + 1];
  return a / 2;
}
function concat(rings) {
  if (rings.length === 1) return { coords: rings[0], holes: null };
  let n = 0;
  for (const r of rings) n += r.length;
  const coords = new Float32Array(n), holes = [];
  let at = 0;
  for (const r of rings) {
    if (at) holes.push(at / 2);
    coords.set(r, at); at += r.length;
  }
  return { coords, holes };
}
const onBorder = (ax, az, bx, bz, x0, z0, x1, z1) =>
  (Math.abs(ax - bx) < 0.05 && (Math.abs(ax - x0) < 0.15 || Math.abs(ax - x1) < 0.15)) ||
  (Math.abs(az - bz) < 0.05 && (Math.abs(az - z0) < 0.15 || Math.abs(az - z1) < 0.15));

// ---------------------------------------------------------------- buildings
function building(m, col, b, rnd, details) {
  const { lo, hi, apex, r, g, style, ring } = b;
  const bl = b.b, n = ring.length / 2;
  const h = hi - lo;
  if (h <= 0.05 && apex <= 0) return;
  const floors = Math.max(1, Math.round(h / FLOOR[style] || 1));
  const v0 = lo > 0.5 ? 1 : 0; // ground-floor shop fronts only on the ground
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ax = ring[i * 2], az = ring[i * 2 + 1], bx = ring[j * 2], bz = ring[j * 2 + 1];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 0.05) continue;
    const bays = style === 0 || len < 1.6 ? 0 : Math.max(1, Math.round(len / BAY[style]));
    if (hi > lo) m.wall(ax, az, bx, bz, lo, hi, 0, bays, v0, v0 + floors, r, g, bl, style);
    if (hi - lo > 0.3) col.wall(ax, az, bx, bz, lo, hi);
  }
  if (lo > 0.3) m.flat(ring, null, lo, -1, r * 0.85, g * 0.85, bl * 0.85, S.under, col);
  // roof colour: wall colour greyed, varied per building
  const k = 0.3 + rnd() * 0.25, grey = 95 + rnd() * 75;
  const rr = r + (grey - r) * (1 - k), rg = g + (grey - g) * (1 - k), rb = bl + (grey - 4 - bl) * (1 - k);
  if (apex > 0.05) {
    let cx = 0, cz = 0;
    for (let i = 0; i < n; i++) { cx += ring[i * 2]; cz += ring[i * 2 + 1]; }
    const top = [cx / n, hi + apex, cz / n];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const a = [ring[i * 2], hi, ring[i * 2 + 1]], c = [ring[j * 2], hi, ring[j * 2 + 1]];
      // outward facing: order a, top, c
      const ux = top[0] - a[0], uz = top[2] - a[2], vx = c[0] - a[0], vz = c[2] - a[2];
      const up = uz * vx - ux * vz >= 0 ? 1 : -1;
      m.tri(a, top, c, r * 0.75, g * 0.75, bl * 0.75, S.roof, up);
      col.tri(a[0], a[1], a[2], top[0], top[1], top[2], c[0], c[1], c[2]);
    }
    return;
  }
  // tiny seeded height offset stops coplanar roofs of overlapping parts from flickering
  const top = hi + (style === 0 ? 0 : (rnd() - 0.5) * 0.09);
  m.flat(ring, null, top, 1, rr, rg, rb, S.roof, col);
  if (!details || style === 0 || hi < 9) return;
  const area = Math.abs(ringArea(ring));
  // parapet rim: a low band just above the roof edge
  if (area > 80) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ax = ring[i * 2], az = ring[i * 2 + 1], bx = ring[j * 2], bz = ring[j * 2 + 1];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 1.5) continue;
      m.wall(ax, az, bx, bz, hi, hi + 0.7, 0, 0, 0, 0, r, g, bl, S.plain);
      m.wall(bx, bz, ax, az, top, hi + 0.7, 0, 0, 0, 0, r * 0.7, g * 0.7, bl * 0.7, S.plain);
    }
  }
  if (area < 220) return;
  // longest edge gives the box orientation
  let ux = 1, uz = 0, best = 0, mnx = Infinity, mnz = Infinity, mxx = -Infinity, mxz = -Infinity;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, dx = ring[j * 2] - ring[i * 2], dz = ring[j * 2 + 1] - ring[i * 2 + 1], l = Math.hypot(dx, dz);
    if (l > best) { best = l; ux = dx / l; uz = dz / l; }
    mnx = Math.min(mnx, ring[i * 2]); mxx = Math.max(mxx, ring[i * 2]);
    mnz = Math.min(mnz, ring[i * 2 + 1]); mxz = Math.max(mxz, ring[i * 2 + 1]);
  }
  const placed = [];
  const spot = (rad) => {
    for (let t = 0; t < 14; t++) {
      const x = mnx + rnd() * (mxx - mnx), z = mnz + rnd() * (mxz - mnz);
      let ok = true;
      for (let a = 0; a < 8 && ok; a++) ok = inRing(ring, x + Math.cos(a * 0.785) * rad, z + Math.sin(a * 0.785) * rad);
      for (const p of placed) if (Math.hypot(p[0] - x, p[1] - z) < p[2] + rad) ok = false;
      if (ok) { placed.push([x, z, rad]); return [x, z]; }
    }
    return null;
  };
  if ((style === 1 || style === 4) && hi > 18 && hi < 130 && rnd() < 0.45) {
    const p = spot(3.4);
    if (p) tank(m, col, p[0], p[1], top, 2 + rnd() * 0.8);
  }
  const boxes = Math.min(5, 1 + Math.floor(area / 600 + rnd() * 2));
  for (let t = 0; t < boxes; t++) {
    const hx = 1.2 + rnd() * Math.min(6, Math.sqrt(area) * 0.14), hz = 1 + rnd() * 2.5;
    const p = spot(Math.hypot(hx, hz) + 0.6);
    if (!p) continue;
    const shade = 105 + rnd() * 70;
    m.box(p[0], p[1], top, top + 1.2 + rnd() * (hi > 60 ? 5 : 2.2), hx, hz, ux, uz, shade, shade - 3, shade - 8, S.plain, col, false);
  }
}

function tank(m, col, x, z, y, rad) {
  const y0 = y + 2.4, y1 = y0 + rad * 1.7;
  for (let a = 0; a < 4; a++) {
    const ang = a * Math.PI / 2 + Math.PI / 4;
    m.box(x + Math.cos(ang) * rad * 0.65, z + Math.sin(ang) * rad * 0.65, y, y0, 0.14, 0.14, 1, 0, 50, 42, 36, S.metal, null, false);
  }
  const N = 9, pts = [];
  for (let i = 0; i < N; i++) pts.push(x + Math.cos(i / N * Math.PI * 2) * rad, z + Math.sin(i / N * Math.PI * 2) * rad);
  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N, ax = pts[i * 2], az = pts[i * 2 + 1], bx = pts[j * 2], bz = pts[j * 2 + 1];
    m.wall(ax, az, bx, bz, y0, y1, i * 3, i * 3 + 3, 0, y1 - y0, 128, 92, 62, S.wood);
    m.tri([ax, y1, az], [x, y1 + rad * 0.75, z], [bx, y1, bz], 78, 62, 52, S.metal, 1);
    col.wall(ax, az, bx, bz, y0, y1);
  }
  m.flat(pts, null, y0, -1, 60, 45, 32, S.under, null);
  m.flat(pts, null, y1, 1, 78, 62, 52, S.metal, col);
}

// ---------------------------------------------------------------- tile
const LAYER_STYLE = [
  [0, S.asphalt, 74, 76, 82],
  [WALK_Y, S.walk, 184, 178, 168],
  [WALK_Y, S.grass, 104, 142, 66],
  [WALK_Y, S.sand, 214, 194, 148],
  [WALK_Y, S.ballast, 118, 104, 90],
  [UNDER_Y, S.under, 74, 66, 60],
];

function pieces(line, max, fn) {
  for (let i = 0; i + 3 < line.length; i += 2) {
    const ax = line[i], az = line[i + 1], bx = line[i + 2], bz = line[i + 3];
    const l = Math.hypot(bx - ax, bz - az), k = Math.max(1, Math.ceil(l / max));
    for (let j = 0; j < k; j++) {
      fn(ax + (bx - ax) * j / k, az + (bz - az) * j / k, ax + (bx - ax) * (j + 1) / k, az + (bz - az) * (j + 1) / k);
    }
  }
}

export function meshTile(t, city) {
  const m = new Mesh(), col = new ColBuilder();
  const rnd = rand(t.tx * 73856093 ^ t.tz * 19349663);
  for (const b of t.buildings) building(m, col, b, rnd, true);
  // ground
  for (let l = 0; l < 6; l++) {
    const [y, st, r, g, b] = LAYER_STYLE[l];
    for (const p of t.layers[l]) {
      const { coords, holes } = concat(p);
      m.flat(coords, holes, y, l === 5 ? -1 : 1, r, g, b, st, col);
    }
  }
  // curbs: face from the road up to the pavement
  for (const p of t.layers[0]) for (const r of p) {
    const n = r.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, ax = r[i * 2], az = r[i * 2 + 1], bx = r[j * 2], bz = r[j * 2 + 1];
      if (onBorder(ax, az, bx, bz, t.x0, t.z0, t.x1, t.z1)) continue;
      m.wall(bx, bz, ax, az, 0, WALK_Y, 0, 0, 0, 0, 205, 200, 190, S.plain);
    }
  }
  // river walls, visible from both sides
  const X1 = city.X0 + city.NX * city.TILE, Z1 = city.Z0 + city.NZ * city.TILE;
  for (const line of t.shore) pieces(line, 6, (ax, az, bx, bz) => {
    if (onBorder(ax, az, bx, bz, city.X0, city.Z0, X1, Z1)) return;
    const l = Math.hypot(bx - ax, bz - az);
    if (l < 0.05) return;
    const mx = (ax + bx) / 2, mz = (az + bz) / 2, ox = (bz - az) / l * 0.4, oz = -(bx - ax) / l * 0.4;
    // under a deck the wall stops at the underside so it never pokes through the road
    const top = inPolys(t.layers[5], mx + ox, mz + oz) || inPolys(t.layers[5], mx - ox, mz - oz) ? UNDER_Y : WALK_Y;
    m.wall(ax, az, bx, bz, RIVER_BOTTOM, top, 0, l, 0, top - RIVER_BOTTOM, 168, 154, 134, S.stone);
    m.wall(bx, bz, ax, az, RIVER_BOTTOM, top, 0, l, 0, top - RIVER_BOTTOM, 168, 154, 134, S.stone);
    col.wall(ax, az, bx, bz, RIVER_BOTTOM, top);
  });
  // bridge deck sides and parapets
  for (const line of t.rails) {
    let acc = 1.2;
    pieces(line, 30, (ax, az, bx, bz) => {
      if (onBorder(ax, az, bx, bz, city.X0, city.Z0, X1, Z1)) return;
      const l = Math.hypot(bx - ax, bz - az);
      if (l < 0.05) return;
      const ux = (bx - ax) / l, uz = (bz - az) / l;
      for (const [y0, y1, c] of [[UNDER_Y, 0.42, [150, 96, 74]], [1.0, 1.12, [96, 62, 52]]]) {
        m.wall(ax, az, bx, bz, y0, y1, 0, 0, 0, 0, c[0], c[1], c[2], S.metal);
        m.wall(bx, bz, ax, az, y0, y1, 0, 0, 0, 0, c[0], c[1], c[2], S.metal);
        const w = 0.09, nx = uz * w, nz = -ux * w;
        m.tri([ax - nx, y1, az - nz], [bx - nx, y1, bz - nz], [bx + nx, y1, bz + nz], c[0], c[1], c[2], S.metal);
        m.tri([ax - nx, y1, az - nz], [bx + nx, y1, bz + nz], [ax + nx, y1, az + nz], c[0], c[1], c[2], S.metal);
      }
      for (; acc < l; acc += 2.4) m.box(ax + ux * acc, az + uz * acc, 0.42, 1.0, 0.07, 0.07, ux, uz, 96, 62, 52, S.metal, null, false);
      acc -= l;
      col.wall(ax, az, bx, bz, UNDER_Y, 1.12);
    });
  }
  return { mesh: m.arrays(), col: col.build() };
}

// ---------------------------------------------------------------- road markings and L rails
export function prepareRoads(city) {
  const { graph, NX, NZ, TILE, X0, Z0 } = city;
  const { nx, nz, edges, sig } = graph;
  const deg = new Uint8Array(nx.length), halfW = new Float32Array(nx.length);
  const at = Array.from({ length: nx.length }, () => []);
  edges.forEach((e, i) => {
    for (const [node, end] of [[e.a, 0], [e.b, 1]]) {
      deg[node]++;
      halfW[node] = Math.max(halfW[node], e.w / 2);
      at[node].push([i, end]);
    }
  });
  const tileOf = (x, z) => Math.min(NZ - 1, Math.max(0, Math.floor((z - Z0) / TILE))) * NX + Math.min(NX - 1, Math.max(0, Math.floor((x - X0) / TILE)));
  const edgeTiles = Array.from({ length: NX * NZ }, () => []);
  edges.forEach((e, i) => {
    const k = e.pts.length >> 2;
    edgeTiles[tileOf(e.pts[k * 2], e.pts[k * 2 + 1])].push(i);
  });
  const lTiles = Array.from({ length: NX * NZ }, () => []);
  for (const line of city.lLines) pieces(line, 24, (ax, az, bx, bz) => lTiles[tileOf((ax + bx) / 2, (az + bz) / 2)].push(ax, az, bx, bz));
  // widest road crossing this edge's direction at a node: how far the markings must stop short
  const trim = (e, end) => {
    const node = end ? e.b : e.a;
    if (deg[node] < 3) return 0;
    const [dx, dz] = endDir(e, end);
    let w = 0;
    for (const [i] of at[node]) {
      const o = edges[i];
      if (o === e) continue;
      const [ox, oz] = endDir(o, o.a === node ? 0 : 1);
      const cross = Math.abs(dx * oz - dz * ox);
      if (cross > 0.45) w = Math.max(w, o.w / 2 / Math.max(0.7, cross));
    }
    return w ? w + 0.8 : 1;
  };
  return { deg, halfW, edgeTiles, lTiles, trim, tileOf, sig };
}
// unit direction pointing away from the node at the given end
function endDir(e, end) {
  const p = e.pts, n = p.length;
  const dx = end ? p[n - 4] - p[n - 2] : p[2] - p[0], dz = end ? p[n - 3] - p[n - 1] : p[3] - p[1];
  const l = Math.hypot(dx, dz) || 1;
  return [dx / l, dz / l];
}
function sample(pts, s) {
  let i = 0;
  for (; i < pts.length - 4; i += 2) {
    const l = Math.hypot(pts[i + 2] - pts[i], pts[i + 3] - pts[i + 1]);
    if (s <= l) break;
    s -= l;
  }
  const dx = pts[i + 2] - pts[i], dz = pts[i + 3] - pts[i + 1], l = Math.hypot(dx, dz) || 1;
  return [pts[i] + dx / l * s, pts[i + 1] + dz / l * s, dx / l, dz / l];
}
const WHITE = [225, 225, 218], YELLOW = [222, 170, 40];
export function meshMarks(city, roads, ti) {
  const m = new Mesh();
  const quad = (ax, az, bx, bz, off, half, y, c) => {
    const dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz);
    if (l < 0.05) return;
    const px = -dz / l, pz = dx / l; // right of travel
    const a0 = [ax + px * (off - half), y, az + pz * (off - half)], a1 = [ax + px * (off + half), y, az + pz * (off + half)];
    const b0 = [bx + px * (off - half), y, bz + pz * (off - half)], b1 = [bx + px * (off + half), y, bz + pz * (off + half)];
    m.tri(a0, b0, b1, c[0], c[1], c[2], S.paint);
    m.tri(a0, b1, a1, c[0], c[1], c[2], S.paint);
  };
  // strip between arc lengths s0..s1 of a polyline
  const strip = (pts, s0, s1, off, half, c) => {
    let s = 0;
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const ax = pts[i], az = pts[i + 1], dx = pts[i + 2] - ax, dz = pts[i + 3] - az, l = Math.hypot(dx, dz);
      const a = Math.max(s0, s), b = Math.min(s1, s + l);
      if (b > a && l > 0) quad(ax + dx * (a - s) / l, az + dz * (a - s) / l, ax + dx * (b - s) / l, az + dz * (b - s) / l, off, half, 0.012, c);
      s += l;
    }
  };
  for (const i of roads.edgeTiles[ti]) {
    const e = city.graph.edges[i];
    const sigA = roads.sig[e.a] && e.cls > 0, sigB = roads.sig[e.b] && e.cls > 0;
    const t0 = roads.trim(e, 0), t1 = roads.trim(e, 1);
    const s0 = t0 + (sigA ? 5.2 : 0), s1 = e.len - t1 - (sigB ? 5.2 : 0);
    if (s1 - s0 > 1) {
      if (e.cls <= 6) {
        if (!e.oneway) {
          strip(e.pts, s0, s1, -0.14, 0.06, YELLOW);
          strip(e.pts, s0, s1, 0.14, 0.06, YELLOW);
          const lanes = Math.floor(e.w / 2 / 3.1);
          for (let k = 1; k < lanes; k++) for (const side of [-1, 1]) for (let s = s0; s < s1; s += 9) strip(e.pts, s, Math.min(s1, s + 3), side * k * e.w / 2 / lanes, 0.06, WHITE);
        } else {
          const lanes = Math.max(1, Math.round(e.w / 3.4));
          for (let k = 1; k < lanes; k++) for (let s = s0; s < s1; s += 9) strip(e.pts, s, Math.min(s1, s + 3), -e.w / 2 + k * e.w / lanes, 0.06, WHITE);
          if (e.cls <= 1) for (const side of [-1, 1]) strip(e.pts, s0, s1, side * (e.w / 2 - 0.4), 0.07, side < 0 ? YELLOW : WHITE);
        }
      }
    }
    // zebra crossing and stop line at signalled ends
    for (const [on, end, t] of [[sigA, 0, t0], [sigB, 1, t1]]) {
      if (!on || e.len < t + 7 || e.w < 6) continue;
      const s = end ? e.len - t - 3 : t + 0.2;
      for (let o = -e.w / 2 + 0.7; o < e.w / 2 - 0.5; o += 1.2) strip(e.pts, s, s + 2.8, o, 0.3, WHITE);
      // stop line for traffic arriving at this end (right-hand traffic)
      if (end === 0 && e.oneway) continue;
      const line = end ? e.len - t - 4.4 : t + 4.4;
      const [x, z, dx, dz] = sample(e.pts, line);
      const half = e.oneway ? e.w / 2 - 0.3 : e.w / 4 - 0.2;
      const off = e.oneway ? 0 : (end ? 1 : -1) * e.w / 4;
      const px = -dz, pz = dx;
      quad(x + px * (off - half), z + pz * (off - half), x + px * (off + half), z + pz * (off + half), 0, 0.22, 0.012, WHITE);
    }
  }
  // L rails: two steel strips per track on top of the deck
  const L = roads.lTiles[ti];
  for (let i = 0; i < L.length; i += 4) {
    const ax = L[i], az = L[i + 1], bx = L[i + 2], bz = L[i + 3];
    const l = Math.hypot(bx - ax, bz - az);
    if (l < 0.1) continue;
    const ux = (bx - ax) / l, uz = (bz - az) / l;
    for (const off of [-0.72, 0.72]) {
      const px = -uz * off, pz = ux * off;
      quad(ax, az, bx, bz, off, 0.05, 6.76, [168, 164, 158]);
      m.wall(ax + px, az + pz, bx + px, bz + pz, 6.6, 6.76, 0, 0, 0, 0, 92, 72, 58, S.metal);
      m.wall(bx + px, bz + pz, ax + px, az + pz, 6.6, 6.76, 0, 0, 0, 0, 92, 72, 58, S.metal);
    }
    for (let s = 0.4; s < l; s += 1.2) quad(ax + ux * s, az + uz * s, ax + ux * (s + 0.3), az + uz * (s + 0.3), 0, 1.1, 6.64, [62, 44, 32]);
  }
  return m.arrays();
}

// ---------------------------------------------------------------- street lamps and trees
export function placeProps(t, city, roads) {
  const trees = [];
  const rnd = rand(t.tx * 83492791 ^ t.tz * 2971215073);
  for (let i = 0; i < t.trees.length; i += 2) trees.push(t.trees[i], t.trees[i + 1], 0.75 + rnd() * 0.55, rnd());
  const lamps = [];
  const ti = t.tz * city.NX + t.tx;
  const road = t.layers[0], walk = [...t.layers[1], ...t.layers[2]];
  for (const i of roads.edgeTiles[ti]) {
    const e = city.graph.edges[i];
    if (e.cls === 0 && e.oneway) continue;
    let side = i & 1 ? 1 : -1;
    for (let s = roads.trim(e, 0) + 8; s < e.len - roads.trim(e, 1) - 4; s += 28, side = -side) {
      const [x, z, dx, dz] = sample(e.pts, s);
      const off = e.w / 2 + 0.7, px = -dz * side, pz = dx * side;
      const lx = x + px * off, lz = z + pz * off;
      // lamps stand on pavement, never on another road
      if (lx < t.x0 || lx >= t.x1 || lz < t.z0 || lz >= t.z1) continue;
      if (inPolys(road, lx, lz) || !inPolys(walk, lx, lz)) continue;
      lamps.push(lx, lz, Math.atan2(px, pz)); // arm points back to the road
    }
  }
  return { trees: new Float32Array(trees), lamps: new Float32Array(lamps) };
}

// ---------------------------------------------------------------- far ring
export function meshFar(city) {
  const m = new Mesh(), col = { wall() {}, tri() {} };
  const { X0, Z0, NX, NZ, TILE } = city;
  const X1 = X0 + NX * TILE, Z1 = Z0 + NZ * TILE;
  const rnd = rand(9);
  for (const p of city.farLand) {
    const { coords, holes } = concat(p);
    m.flat(coords, holes, -0.03, 1, 128, 134, 108, S.walk, null);
    for (const r of p) {
      const n = r.length / 2;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, ax = r[i * 2], az = r[i * 2 + 1], bx = r[j * 2], bz = r[j * 2 + 1];
        const inner = (x, z) => x >= X0 - 1 && x <= X1 + 1 && z >= Z0 - 1 && z <= Z1 + 1;
        if (inner(ax, az) && inner(bx, bz)) continue;
        m.wall(ax, az, bx, bz, -6, -0.03, 0, 0, 0, 0, 150, 140, 122, S.stone);
        m.wall(bx, bz, ax, az, -6, -0.03, 0, 0, 0, 0, 150, 140, 122, S.stone);
      }
    }
  }
  for (const b of city.farBuildings) {
    // far rings come with unspecified winding
    if (ringArea(b.ring) < 0) {
      const r = b.ring, o = new Float32Array(r.length);
      for (let i = 0; i < r.length; i += 2) { o[i] = r[r.length - 2 - i]; o[i + 1] = r[r.length - 1 - i]; }
      b.ring = o;
    }
    building(m, col, b, rnd, false);
  }
  return m.arrays();
}

// ---------------------------------------------------------------- signal heads
export function signalPosts(city, roads) {
  const { nx, nz, sig, edges } = city.graph;
  const posts = [];
  const dirs = new Map();
  edges.forEach((e) => {
    for (const [node, end] of [[e.a, 0], [e.b, 1]]) if (sig[node] && !dirs.has(node)) dirs.set(node, endDir(e, end));
  });
  for (const [node, [dx, dz]] of dirs) {
    const w = roads.halfW[node] + 0.9;
    // rotate the first arm into the quadrant nearest the axes
    let a = Math.atan2(dz, dx);
    a -= Math.round(a / (Math.PI / 2)) * Math.PI / 2;
    const c = Math.cos(a), s = Math.sin(a);
    for (const k of [1, -1]) posts.push(nx[node] + (c - s) * w * k, nz[node] + (s + c) * w * k, -a, node);
  }
  return new Float32Array(posts);
}

// ---------------------------------------------------------------- worker entry
export function tileOrder(city, x, z) {
  const d = (t) => Math.hypot(Math.max(t.x0 - x, 0, x - t.x1), Math.max(t.z0 - z, 0, z - t.z1)) + Math.hypot((t.x0 + t.x1) / 2 - x, (t.z0 + t.z1) / 2 - z) * 0.01;
  return city.tiles.slice().sort((a, b) => d(a) - d(b));
}

async function fetchCity(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`city.bin: HTTP ${res.status}`);
  const total = +res.headers.get('content-length') || 0;
  const reader = res.body.getReader(), chunks = [];
  let loaded = 0, last = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); loaded += value.length;
    if (performance.now() - last > 60) { last = performance.now(); self.postMessage({ type: 'progress', loaded, total }); }
  }
  self.postMessage({ type: 'progress', loaded, total: loaded });
  let blob = new Blob(chunks);
  const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
  // some servers send the file with Content-Encoding: gzip, then it arrives already unpacked
  if (head[0] === 0x1f && head[1] === 0x8b) blob = await new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).blob();
  return { buffer: await blob.arrayBuffer(), bytes: loaded };
}

const buffers = (o, list = []) => {
  for (const k in o) {
    const v = o[k];
    if (ArrayBuffer.isView(v)) list.push(v.buffer);
    else if (v && typeof v === 'object') buffers(v, list);
  }
  return list;
};

async function run({ url, x, z }) {
  const t0 = performance.now();
  const { buffer, bytes } = await fetchCity(url);
  const t1 = performance.now();
  const city = decode(buffer);
  const roads = prepareRoads(city);
  const posts = signalPosts(city, roads);
  const t2 = performance.now();
  const { nx, nz, sig, edges, out } = city.graph;
  self.postMessage({
    type: 'meta', graph: { nx, nz, sig, edges, out }, loop: city.loop, lLines: city.lLines, posts,
    grid: { NX: city.NX, NZ: city.NZ, TILE: city.TILE, X0: city.X0, Z0: city.Z0 },
    timing: { fetch: t1 - t0, decode: t2 - t1, bytes },
  });
  const order = tileOrder(city, x, z);
  let sent = 0;
  for (const t of order) {
    const { mesh, col } = meshTile(t, city);
    const marks = meshMarks(city, roads, t.tz * city.NX + t.tx);
    const props = placeProps(t, city, roads);
    const msg = { type: 'tile', tx: t.tx, tz: t.tz, x0: t.x0, z0: t.z0, x1: t.x1, z1: t.z1, mesh, marks, col, props };
    self.postMessage(msg, buffers(msg));
    if (++sent === 4) {
      const far = meshFar(city);
      self.postMessage({ type: 'far', mesh: far }, buffers(far));
    }
    await new Promise((r) => setTimeout(r, 0));
  }
  self.postMessage({ type: 'done', mesh: performance.now() - t2 });
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = (e) => run(e.data).catch((err) => self.postMessage({ type: 'error', message: String(err && err.stack || err) }));
}
