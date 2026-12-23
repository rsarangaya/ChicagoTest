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
  if (i !== u.length) throw new Error(`city.json: read ${i} of ${u.length} words`);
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
  [0, S.asphalt, 90, 85, 80],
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
// unit direction pointing away from the node at the given end
function endDir(e, end) {
  const p = e.pts, n = p.length;
  const dx = end ? p[n - 4] - p[n - 2] : p[2] - p[0], dz = end ? p[n - 3] - p[n - 1] : p[3] - p[1];
  const l = Math.hypot(dx, dz) || 1;
  return [dx / l, dz / l];
}
// point and unit tangent at arc length s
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

const HASH = 32;
function segmentIndex(edges) {
  const grid = new Map();
  edges.forEach((e, i) => {
    const p = e.pts;
    for (let k = 0; k + 3 < p.length; k += 2) {
      const l = Math.hypot(p[k + 2] - p[k], p[k + 3] - p[k + 1]);
      if (l < 0.05) continue;
      const s = { i, ax: p[k], az: p[k + 1], tx: (p[k + 2] - p[k]) / l, tz: (p[k + 3] - p[k + 1]) / l, l };
      const x0 = Math.floor((Math.min(p[k], p[k + 2]) - 18) / HASH), x1 = Math.floor((Math.max(p[k], p[k + 2]) + 18) / HASH);
      const z0 = Math.floor((Math.min(p[k + 1], p[k + 3]) - 18) / HASH), z1 = Math.floor((Math.max(p[k + 1], p[k + 3]) + 18) / HASH);
      for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
        const key = x * 4096 + z;
        let list = grid.get(key);
        if (!list) grid.set(key, list = []);
        list.push(s);
      }
    }
  });
  return (x, z) => grid.get(Math.floor(x / HASH) * 4096 + Math.floor(z / HASH)) || [];
}

// Group signal nodes into real intersections and lay out crosswalks, stop lines and poles once per approach.
function intersections(city, at, tileOf) {
  const { nx, nz, sig, edges } = city.graph;
  const ids = [];
  for (let i = 0; i < nx.length; i++) if (sig[i]) ids.push(i);
  const parent = ids.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    if (Math.hypot(nx[ids[i]] - nx[ids[j]], nz[ids[i]] - nz[ids[j]]) < 36) parent[find(i)] = find(j);
  }
  const groups = new Map();
  ids.forEach((n, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(n); });

  const offsets = new Float32Array(nx.length), owner = new Int32Array(nx.length).fill(-1);
  const clusters = [];
  for (const nodes of groups.values()) {
    let cx = 0, cz = 0;
    for (const n of nodes) { cx += nx[n] / nodes.length; cz += nz[n] / nodes.length; }
    let R = 0;
    for (const n of nodes) R = Math.max(R, Math.hypot(nx[n] - cx, nz[n] - cz));
    clusters.push({ cx, cz, R: R + 9, nodes });
  }
  clusters.forEach((c, k) => {
    for (let n = 0; n < nx.length; n++) if (owner[n] < 0 && Math.hypot(nx[n] - c.cx, nz[n] - c.cz) < c.R) owner[n] = k;
    const off = ((Math.round(c.cx / 150) + Math.round(c.cz / 150)) & 1) * 6;
    for (let n = 0; n < nx.length; n++) if (owner[n] === k) offsets[n] = off;
  });

  const trims = new Map(); // edge * 2 + end -> distance the markings stop short
  const crossings = [], posts = [], mounts = [];
  const tile = (x, z) => city.tiles[tileOf(x, z)];
  const onRoad = (x, z) => inPolys(tile(x, z).layers[0], x, z);
  const onWalk = (x, z) => {
    const t = tile(x, z);
    for (const [dx, dz] of [[0, 0], [0.3, 0], [-0.3, 0], [0, 0.3], [0, -0.3]]) {
      const px = x + dx, pz = z + dz;
      if (inPolys(t.layers[0], px, pz) || !(inPolys(t.layers[1], px, pz) || inPolys(t.layers[2], px, pz))) return false;
    }
    return !t.buildings.some((b) => b.lo < 3 && inRing(b.ring, x, z));
  };

  clusters.forEach((c, k) => {
    const members = [];
    for (let n = 0; n < nx.length; n++) if (owner[n] === k) members.push(n);
    const sides = [];
    for (const n of members) for (const [i, end] of at[n]) {
      const e = edges[i];
      if (owner[end ? e.a : e.b] === k || e.cls === 0) continue;
      let s = 0, q;
      for (;; s += 4) {
        q = sample(e.pts, end ? e.len - s : s);
        if (s >= e.len || Math.hypot(q[0] - c.cx, q[1] - c.cz) > c.R + 6) break;
      }
      const dx = end ? -q[2] : q[2], dz = end ? -q[3] : q[3];
      let side = sides.find((o) => o.dx * dx + o.dz * dz > 0.8);
      if (!side) sides.push(side = { dx, dz, arms: [] });
      side.arms.push({ i, end, n });
    }
    if (sides.length < 2) return;
    for (const side of sides) {
      const { dx, dz } = side, px = -dz, pz = dx;
      // clear of every road that crosses this approach
      let D = 4;
      for (const n of members) for (const [i, end] of at[n]) {
        const [ex, ez] = endDir(edges[i], end);
        const cos = Math.abs(ex * dx + ez * dz);
        if (cos < 0.8) D = Math.max(D, (nx[n] - c.cx) * dx + (nz[n] - c.cz) * dz + edges[i].w / 2 / Math.max(0.75, Math.sqrt(1 - cos * cos)));
      }
      D = Math.min(D + 1, 32);
      let lo = Infinity, hi = -Infinity, inLo = Infinity, inHi = -Infinity;
      const stops = [];
      for (const arm of side.arms) {
        const e = edges[arm.i];
        let s = 0, q = sample(e.pts, arm.end ? e.len : 0);
        while (s < e.len && (q[0] - c.cx) * dx + (q[1] - c.cz) * dz < D) { s += 1; q = sample(e.pts, arm.end ? e.len - s : s); }
        const short = Math.max(0, D - ((q[0] - c.cx) * dx + (q[1] - c.cz) * dz));
        const lat = (q[0] - c.cx) * px + (q[1] - c.cz) * pz, half = e.w / 2;
        lo = Math.min(lo, lat - half); hi = Math.max(hi, lat + half);
        const key = arm.i * 2 + arm.end;
        trims.set(key, Math.max(trims.get(key) || 0, s + short + 5.4));
        const incoming = !e.oneway || arm.end === 1;
        if (incoming) {
          const a = e.oneway ? lat - half + 0.3 : lat - half + 0.3, b = e.oneway ? lat + half - 0.3 : lat - 0.15;
          stops.push(a, b);
          inLo = Math.min(inLo, lat - half); inHi = Math.max(inHi, lat + half);
        }
      }
      const along = (d, lat) => [c.cx + dx * d + px * lat, c.cz + dz * d + pz * lat];
      crossings.push({ along, D, lo, hi, stops, ti: tileOf(...along(D, (lo + hi) / 2)) });
      if (inLo === Infinity) continue;
      // one pole, on the pavement at the corner to the right of arriving traffic
      let found = null;
      for (const [start, dir] of [[lo - 0.7, -1], [hi + 0.7, 1]]) {
        for (let o = 0; o <= 9 && !found; o += 0.5) for (const d of [D + 3.6, D + 1, D + 6]) {
          const [x, z] = along(d, start + dir * o);
          if (onWalk(x, z)) { found = [x, z]; found.side = -dir; break; }
        }
        if (found) break;
      }
      if (!found) continue;
      let near = false;
      for (let j = 0; j < posts.length; j += 4) if (Math.hypot(posts[j] - found[0], posts[j + 1] - found[1]) < 7) near = true;
      if (near) continue;
      let a = Math.atan2(dz, dx);
      a -= Math.round(a / (Math.PI / 2)) * Math.PI / 2;
      posts.push(found[0], found[1], -a, c.nodes[0]);
      mounts.push({ x: found[0], z: found[1], dx, dz, cluster: k, side: found.side });
    }
  });
  return { owner, offsets, trims, crossings, posts: new Float32Array(posts), onRoad, onWalk, clusters, mounts, at };
}

export function prepareRoads(city) {
  const { graph, NX, NZ, TILE, X0, Z0 } = city;
  const { nx, edges, sig } = graph;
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
  const cross = intersections(city, at, tileOf);
  // widest road crossing this edge's direction at a node: how far the markings must stop short
  const trim = (e, end, i) => {
    const t = cross.trims.get(i * 2 + end);
    if (t !== undefined) return t;
    const node = end ? e.b : e.a;
    if (deg[node] < 3) return 0;
    const [dx, dz] = endDir(e, end);
    let w = 0;
    for (const [j] of at[node]) {
      const o = edges[j];
      if (o === e) continue;
      const [ox, oz] = endDir(o, o.a === node ? 0 : 1);
      const c = Math.abs(dx * oz - dz * ox);
      if (c > 0.45) w = Math.max(w, o.w / 2 / Math.max(0.7, c));
    }
    return w ? w + 0.8 : 1;
  };
  return { deg, halfW, edgeTiles, lTiles, trim, tileOf, sig, near: segmentIndex(edges), ...cross };
}

const WHITE = [225, 225, 218], YELLOW = [222, 170, 40];
export function meshMarks(city, roads, ti) {
  const m = new Mesh();
  const { edges } = city.graph;
  const quad = (ax, az, bx, bz, off, half, y, c) => {
    const dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz);
    if (l < 0.05) return;
    const px = -dz / l, pz = dx / l; // right of travel
    const a0 = [ax + px * (off - half), y, az + pz * (off - half)], a1 = [ax + px * (off + half), y, az + pz * (off + half)];
    const b0 = [bx + px * (off - half), y, bz + pz * (off - half)], b1 = [bx + px * (off + half), y, bz + pz * (off + half)];
    m.tri(a0, b0, b1, c[0], c[1], c[2], S.paint);
    m.tri(a0, b1, a1, c[0], c[1], c[2], S.paint);
  };
  // which of two overlapping roads keeps its paint
  const beats = (j, i) => {
    const a = edges[j], b = edges[i];
    return a.cls !== b.cls ? a.cls < b.cls : a.w !== b.w ? a.w > b.w : j < i;
  };
  // markings of one short piece of edge i, centred on the part of the road that is its own
  const piece = (i, e, ax, az, bx, bz, dash) => {
    const l = Math.hypot(bx - ax, bz - az);
    if (l < 0.1) return;
    const tx = (bx - ax) / l, tz = (bz - az) / l, rx = -tz, rz = tx;
    const mx = (ax + bx) / 2, mz = (az + bz) / 2, half = e.w / 2;
    let lo = -half, hi = half, oppLo = false, oppHi = false;
    const crossing = [];
    for (const g of roads.near(mx, mz)) {
      if (g.i === i) continue;
      const o = edges[g.i], u = (mx - g.ax) * g.tx + (mz - g.az) * g.tz;
      const cos = tx * g.tx + tz * g.tz;
      if (Math.abs(cos) < 0.9) { crossing.push(g); continue; }
      if (u < 0.3 || u > g.l - 0.3) continue;
      const d = (g.ax + g.tx * u - mx) * rx + (g.az + g.tz * u - mz) * rz, sum = half + o.w / 2;
      if (Math.abs(d) >= sum - 0.3) continue;
      if (Math.abs(d) < Math.min(half, o.w / 2) * 0.9) { // the same stretch of road drawn twice
        if (beats(g.i, i)) return;
        continue;
      }
      const edge = d * half / sum, opposite = !!(e.oneway && o.oneway && cos < 0);
      if (d > 0 && edge < hi) { hi = edge; oppHi = opposite; }
      if (d < 0 && edge > lo) { lo = edge; oppLo = opposite; }
    }
    const paint = (off, w, c) => {
      const qx = mx + rx * off, qz = mz + rz * off;
      // nothing is painted inside another road that crosses here
      for (const g of crossing) {
        const u = (qx - g.ax) * g.tx + (qz - g.az) * g.tz;
        if (u < -1 || u > g.l + 1) continue;
        if (Math.abs((qx - g.ax) * g.tz - (qz - g.az) * g.tx) < edges[g.i].w / 2 + 0.8) return;
      }
      quad(ax, az, bx, bz, off, w, 0.012, c);
    };
    const W = hi - lo, mid = (hi + lo) / 2;
    if (W < 2.6) return;
    if (!e.oneway) {
      paint(mid - 0.14, 0.06, YELLOW);
      paint(mid + 0.14, 0.06, YELLOW);
      const lanes = Math.floor(W / 2 / 3.1);
      if (dash) for (let k = 1; k < lanes; k++) for (const side of [-1, 1]) paint(mid + side * k * W / 2 / lanes, 0.06, WHITE);
    } else {
      const lanes = Math.max(1, Math.round(W / 3.4));
      if (dash) for (let k = 1; k < lanes; k++) paint(lo + k * W / lanes, 0.06, WHITE);
      if (oppLo || e.cls <= 1) paint(lo + 0.18, 0.06, YELLOW);
      if (oppHi) paint(hi - 0.18, 0.06, YELLOW);
      else if (e.cls <= 1) paint(hi - 0.4, 0.07, WHITE);
    }
  };
  for (const i of roads.edgeTiles[ti]) {
    const e = edges[i];
    if (e.cls > 6 || (roads.owner[e.a] >= 0 && roads.owner[e.a] === roads.owner[e.b])) continue;
    const s0 = roads.trim(e, 0, i), s1 = e.len - roads.trim(e, 1, i);
    if (s1 - s0 <= 1.5) continue;
    let s = 0;
    for (let k = 0; k + 3 < e.pts.length; k += 2) {
      const ax = e.pts[k], az = e.pts[k + 1], dx = e.pts[k + 2] - ax, dz = e.pts[k + 3] - az, l = Math.hypot(dx, dz);
      let a = Math.max(s0, s);
      const b = Math.min(s1, s + l);
      if (b > a && l > 0) {
        // dashes follow world coordinates, so they line up across carriageways and edge joints
        const along = Math.abs(dx) > Math.abs(dz), u0 = along ? ax : az, du = (along ? dx : dz) / l;
        while (b - a > 0.05) {
          const u = u0 + du * (a - s);
          const next = du > 0 ? (Math.floor(u / 3 + 1e-4) + 1) * 3 : (Math.ceil(u / 3 - 1e-4) - 1) * 3;
          const end = Math.min(b, a + Math.max(0.05, (next - u) / du));
          const um = u0 + du * ((a + end) / 2 - s);
          piece(i, e, ax + dx * (a - s) / l, az + dz * (a - s) / l, ax + dx * (end - s) / l, az + dz * (end - s) / l, ((Math.floor(um / 3) % 3) + 3) % 3 === 0);
          a = end;
        }
      }
      s += l;
    }
  }
  // zebra crossings and stop lines, one set per approach of a real intersection
  for (const c of roads.crossings) {
    if (c.ti !== ti) continue;
    for (let o = c.lo + 0.6; o < c.hi - 0.4; o += 1.2) {
      const [x0, z0] = c.along(c.D, o), [x1, z1] = c.along(c.D + 2.8, o);
      if (roads.onRoad(x0, z0) && roads.onRoad(x1, z1)) quad(x0, z0, x1, z1, 0, 0.3, 0.013, WHITE);
    }
    for (let k = 0; k < c.stops.length; k += 2) {
      const [x0, z0] = c.along(c.D + 4.4, c.stops[k]), [x1, z1] = c.along(c.D + 4.4, c.stops[k + 1]);
      if (roads.onRoad((x0 + x1) / 2, (z0 + z1) / 2)) quad(x0, z0, x1, z1, 0, 0.22, 0.013, WHITE);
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

// ---------------------------------------------------------------- street signs
const ABBR = {
  North: 'N', South: 'S', East: 'E', West: 'W', Street: 'St', Avenue: 'Ave', Boulevard: 'Blvd', Drive: 'Dr', Place: 'Pl', Road: 'Rd',
  Court: 'Ct', Parkway: 'Pkwy', Terrace: 'Ter', Lane: 'Ln', Square: 'Sq', Highway: 'Hwy', Expressway: 'Expy', Saint: 'St',
};
/** "North Michigan Avenue" -> "N Michigan Ave" */
export function shortName(name) {
  return name.replace(/Jean Baptiste Point /, '').trim().split(/\s+/).map((w, i, words) => {
    // a direction is only a prefix: "West" in "West Street" stays
    if (/^(North|South|East|West)$/.test(w)) return i === 0 && words.length > 2 ? ABBR[w] : w;
    return ABBR[w] || w;
  }).join(' ');
}
const STATE_X = -141, MADISON_Z = 783; // fallback grid origin, refined from the map when the names are there
function gridOrigin(city, names, ids) {
  const { nx, nz, edges } = city.graph;
  const on = (re) => {
    const set = new Set();
    edges.forEach((e, i) => { if (ids[i] >= 0 && re.test(names[ids[i]])) { set.add(e.a); set.add(e.b); } });
    return set;
  };
  const state = on(/\bState (St|Street)$/), madison = on(/\bMadison (St|Street)$/);
  for (const n of state) if (madison.has(n)) return [nx[n], nz[n]];
  return [STATE_X, MADISON_Z];
}
// The number on a Chicago blade is the street's own place on the grid ("N Michigan Ave 100 E").
// Real values for downtown streets; negative is west or south. Downtown blocks are not evenly spaced.
const NS_STREETS = {
  State: 0, Wabash: 44, Rush: 65, Michigan: 100, Columbus: 300, Dearborn: -36, Clark: -100, LaSalle: -150, Wells: -200, Franklin: -300,
  Orleans: -340, Sedgwick: -400, Canal: -500, Clinton: -540, Jefferson: -600, Desplaines: -670, Halsted: -800,
};
const EW_STREETS = {
  Madison: 0, Washington: 100, Randolph: 150, Lake: 200, Kinzie: 400, Hubbard: 430, Illinois: 500, Grand: 530, Ohio: 600, Ontario: 628,
  Erie: 658, Huron: 700, Superior: 732, Chicago: 800, Pearson: 830, Chestnut: 860, Delaware: 900, Walton: 930, Oak: 1000, Division: 1200,
  North: 1600, Monroe: -100, Adams: -200, Jackson: -300, 'Van Buren': -400, Harrison: -600, Polk: -800, Taylor: -1000, Roosevelt: -1200,
};
/** name: the short street name; (x, z): a point on it; ns: it runs north-south. */
export function gridNumber(name, x, z, ns, origin) {
  const base = name.replace(/^[NSEW] /, '').replace(/ (St|Ave|Blvd|Dr|Rd|Pkwy|Pl|Ct)$/, '');
  let n = (ns ? NS_STREETS : EW_STREETS)[base];
  // streets off the table: metres from State or Madison, 800 to the mile
  const d = ns ? x - origin[0] : origin[1] - z;
  if (n === undefined) n = Math.round(d / 1609.34 * 8) * 100;
  const side = n || d;
  return `${Math.abs(n)}\n${ns ? (side < 0 ? 'W' : 'E') : (side < 0 ? 'S' : 'N')}`;
}

// Boxes for every blade, post and arm: x, y, z, yaw, width, height, depth, label.
export function streetSigns(city, roads, names, ids) {
  const { nx, nz, edges } = city.graph;
  const GREEN = '#00694e';
  const labels = [{ text: '', bg: '#3a3f44', w: 16, h: 16 }];
  const index = new Map();
  const label = (text, w) => {
    const key = w + text;
    let i = index.get(key);
    if (i === undefined) {
      i = labels.length;
      labels.push({ text, bg: GREEN, fg: '#ffffff', border: '#e8f2ee', size: 0.84, w, h: 80 });
      index.set(key, i);
    }
    return i;
  };
  const origin = gridOrigin(city, names, ids);
  const short = names.map(shortName);
  const boxes = [], report = [];
  const inBuilding = (x, z, y) => city.tiles[roads.tileOf(x, z)].buildings.some((b) => b.lo < y && b.hi > y && inRing(b.ring, x, z));
  const push = (x, y, z, yaw, w, h, d, l) => boxes.push(x, y, z, yaw, w, h, d, l);

  // a street-name blade of height h centred on (x, y, z), running along (ux, uz)
  const blade = (x, y, z, ux, uz, h, street, at, depth) => {
    if (inBuilding(x, z, y)) return;
    const ns = Math.abs(street.dz) > Math.abs(street.dx);
    const wName = h * 4.4, wNum = h;
    // always read with the name to the left of the number from the south or the east
    if (ux < -0.5 || (Math.abs(ux) <= 0.5 && uz > 0)) { ux = -ux; uz = -uz; }
    const yaw = Math.atan2(-uz, ux);
    const a = -wNum / 2, b = wName / 2;
    push(x + ux * a, y, z + uz * a, yaw, wName, h, depth, label(short[street.id], 352));
    push(x + ux * b, y, z + uz * b, yaw, wNum, h, depth, label(gridNumber(short[street.id], at[0], at[1], ns, origin), 80));
  };
  // keep a blade out of the walls: slide it along itself
  const clear = (x, z, y, ux, uz, half) => {
    for (const o of [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2]) {
      const cx = x + ux * o, cz = z + uz * o;
      if (!inBuilding(cx + ux * half, cz + uz * half, y) && !inBuilding(cx - ux * half, cz - uz * half, y)) return [cx, cz];
    }
    return [x, z];
  };
  // the named streets meeting at a set of nodes, most important first
  const streetsAt = (nodes) => {
    const found = new Map();
    for (const n of nodes) for (const [i, end] of roads.at[n]) {
      const e = edges[i], id = ids[i];
      if (id < 0 || e.cls === 0) continue;
      let [dx, dz] = endDir(e, end);
      let s = found.get(id);
      if (!s) found.set(id, s = { id, dx, dz, cls: e.cls, w: e.w, len: 0 });
      else if (s.dx * dx + s.dz * dz < 0) { s.dx -= dx; s.dz -= dz; } else { s.dx += dx; s.dz += dz; }
      s.cls = Math.min(s.cls, e.cls); s.w = Math.max(s.w, e.w); s.len += e.len;
    }
    const list = [...found.values()].sort((a, b) => a.cls - b.cls || b.len - a.len);
    for (const s of list) { const l = Math.hypot(s.dx, s.dz) || 1; s.dx /= l; s.dz /= l; }
    if (!list.length) return list;
    const second = list.find((s) => Math.abs(s.dx * list[0].dx + s.dz * list[0].dz) < 0.7);
    return second ? [list[0], second] : [list[0]];
  };

  // signalled intersections: blades under each signal head, one large blade on an arm for drivers
  const streets = roads.clusters.map((c, k) => {
    const members = [];
    for (let n = 0; n < nx.length; n++) if (roads.owner[n] === k) members.push(n);
    return streetsAt(members);
  });
  for (const m of roads.mounts) {
    const c = roads.clusters[m.cluster], list = streets[m.cluster];
    list.forEach((s, j) => {
      const y = 3.5 + j * 0.46;
      const [x, z] = clear(m.x, m.z, y, s.dx, s.dz, 1.2);
      blade(x, y, z, s.dx, s.dz, 0.42, s, [c.cx, c.cz], 0.23); // thicker than the pole
    });
    const cross = list.find((s) => Math.abs(s.dx * m.dx + s.dz * m.dz) < 0.7);
    if (!cross) continue;
    // arm over the road, unless the L runs overhead
    const px = -m.dz * m.side, pz = m.dx * m.side;
    let free = true;
    for (let o = 0; o <= 5; o += 1) if (inBuilding(m.x + px * o, m.z + pz * o, 5.8) || inBuilding(m.x + px * o, m.z + pz * o, 5.2)) free = false;
    if (!free) continue;
    push(m.x, 5.6, m.z, 0, 0.12, 0.5, 0.12, 0);
    push(m.x + px * 2.5, 5.82, m.z + pz * 2.5, Math.atan2(-pz, px), 5, 0.09, 0.09, 0);
    blade(m.x + px * 3, 5.42, m.z + pz * 3, px, pz, 0.6, cross, [c.cx, c.cz], 0.06);
  }
  roads.clusters.forEach((c, k) => report.push({ x: c.cx, z: c.cz, signal: true, names: streets[k].map((s) => short[s.id]) }));

  // other corners of named streets get their own post
  const done = roads.clusters.map((c) => [c.cx, c.cz, c.R + 25]);
  for (let n = 0; n < nx.length; n++) {
    if (roads.owner[n] >= 0 || roads.at[n].length < 3) continue;
    if (done.some(([x, z, r]) => Math.hypot(nx[n] - x, nz[n] - z) < r)) continue;
    const near = [];
    for (let m = 0; m < nx.length; m++) if (Math.hypot(nx[m] - nx[n], nz[m] - nz[n]) < 22) near.push(m);
    const list = streetsAt(near);
    if (list.length < 2) continue;
    const [a, b] = list;
    let spot = null;
    for (let t = 0.8; t <= 6 && !spot; t += 0.7) {
      for (const [sa, sb] of [[1, 1], [-1, -1], [1, -1], [-1, 1]]) {
        const x = nx[n] + a.dx * sa * (b.w / 2 + t) + b.dx * sb * (a.w / 2 + t);
        const z = nz[n] + a.dz * sa * (b.w / 2 + t) + b.dz * sb * (a.w / 2 + t);
        if (roads.onWalk(x, z)) { spot = [x, z]; break; }
      }
    }
    if (!spot) continue;
    done.push([nx[n], nz[n], 40]);
    push(spot[0], 1.75, spot[1], 0, 0.11, 3.5, 0.11, 0);
    list.forEach((s, j) => {
      const y = 3.05 + j * 0.4;
      const [x, z] = clear(spot[0], spot[1], y, s.dx, s.dz, 1);
      blade(x, y, z, s.dx, s.dz, 0.36, s, [nx[n], nz[n]], 0.14);
    });
    report.push({ x: nx[n], z: nz[n], signal: false, names: list.map((s) => short[s.id]) });
  }
  return { labels, boxes: new Float32Array(boxes), report, origin };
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
    for (let s = roads.trim(e, 0, i) + 8; s < e.len - roads.trim(e, 1, i) - 4; s += 28, side = -side) {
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

// ---------------------------------------------------------------- worker entry
export function tileOrder(city, x, z) {
  const d = (t) => Math.hypot(Math.max(t.x0 - x, 0, x - t.x1), Math.max(t.z0 - z, 0, z - t.z1)) + Math.hypot((t.x0 + t.x1) / 2 - x, (t.z0 + t.z1) / 2 - z) * 0.01;
  return city.tiles.slice().sort((a, b) => d(a) - d(b));
}

/** city.json (the gzipped map as base64, then optional street names) to the raw map bytes. Takes the text or the parsed array. */
export async function unpackCity(json) {
  const b64 = (typeof json === 'string' ? JSON.parse(json) : json)[0];
  let gz = Uint8Array.fromBase64?.(b64);
  if (!gz) {
    const bin = atob(b64);
    gz = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) gz[i] = bin.charCodeAt(i);
  }
  return new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

/** Downloads and unpacks the map inside a worker. */
export async function fetchCity(url, onProgress, init) {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`city.json: HTTP ${res.status}`);
  const total = +res.headers.get('content-length') || 0;
  const reader = res.body.getReader(), chunks = [];
  let loaded = 0, last = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); loaded += value.length;
    if (onProgress && performance.now() - last > 60) { last = performance.now(); onProgress(loaded, total); }
  }
  onProgress?.(loaded, loaded);
  const data = JSON.parse(await new Blob(chunks).text());
  return { buffer: await unpackCity(data), bytes: loaded, extra: data[1] || null };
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
  const { buffer, bytes, extra } = await fetchCity(url, (loaded, total) => self.postMessage({ type: 'progress', loaded, total }));
  const t1 = performance.now();
  const city = decode(buffer);
  const roads = prepareRoads(city);
  const { posts, offsets } = roads;
  const names = extra?.names || [], edgeName = Int16Array.from(extra?.edges || city.graph.edges.map(() => -1));
  const signs = names.length ? streetSigns(city, roads, names, edgeName) : null;
  const t2 = performance.now();
  const { nx, nz, sig, edges, out } = city.graph;
  self.postMessage({
    type: 'meta', graph: { nx, nz, sig, edges, out }, loop: city.loop, lLines: city.lLines, posts: posts.slice(), offsets: offsets.slice(), names: names.map(shortName), edgeName, signs,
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
