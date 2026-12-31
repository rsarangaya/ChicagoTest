// Decodes and meshes the city. Also importable from Node (tools/test_collision.mjs):
// the pure functions are exported and the message handler only installs itself inside a worker.
import earcut from 'three/src/extras/lib/earcut.js';
import { ground, grown, parkTrees } from './parks.js';
import { stopSigns, armDir, ROAD, SPEEDS, ALL_WAY } from './stops.js';
import { openSource, tileJob, regionJob, regionsFor, farJob, regionKey, heightAt } from './regions.js';
import { meshDecks, deckModel } from './decks.js';
import { lanesPerWay } from './lanes.js';
import { meshDips } from './dips.js';
import { meshLower } from './lower.js';
import { meshTracks, setTracks } from './tracks.js';
import { DECK_Y, DECK_HOLES, outside } from './stationmore.js';

// Style ids, stored in tint.a. 0..5 are the building styles of build_map.py. Keep in sync with materials.js.
export const S = {
  plain: 0, roof: 6, asphalt: 7, walk: 8, grass: 9, sand: 10, ballast: 11,
  stone: 12, paint: 13, metal: 14, wood: 15, under: 16, house: 17, industrial: 18, lot: 19, track: 20, lit: 21,
};
// building style bytes 6 (house) and 7 (industrial) of the map data
const HOUSE = 6, INDUSTRIAL = 7;
const RESIDENTIAL = 5; // road class in the graph: 0 motorway .. 4 tertiary, 5 residential and below
const WALK_Y = 0.12, UNDER_Y = -0.9, RIVER_BOTTOM = -8;
const BAY = [3.0, 2.6, 1.6, 3.0, 4.0, 2.4, 2.7, 5.0];
const FLOOR = [3.6, 3.5, 3.9, 3.7, 3.4, 3.7, 3.0, 4.5];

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
    return { a, b, cls, oneway, w, pts, len, lv: null, lanes: 0 };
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
  // parking lots, appended after everything else (older files end here): per tile, each with the direction of its stall rows
  if (i < u.length) for (const t of tiles) t.lots = list(() => [n(), poly(0.1)]);
  // what the grass is, for the park trees (tools/parks.py), after the lots
  if (i < u.length) for (const t of tiles) t.zones = list(() => [n(), poly(0.1)]);
  // road heights (tools/levels.py), after the zones: per raised edge, (distance along, height) points in 0.1 m
  const ny = new Float32Array(nn);
  if (i < u.length) {
    const count = n();
    for (let j = 0; j < count; j++) {
      const e = edges[n()], m = n(), lv = new Float32Array(m * 2);
      for (let k = 0, s = 0; k < m; k++) { s += n(); lv[k * 2] = s * 0.1; lv[k * 2 + 1] = i16() * 0.1; }
      e.lv = lv;
      ny[e.a] = lv[1];
      ny[e.b] = lv[m * 2 - 1];
    }
  }
  // lanes each way (tools/lanes_bake.py), after the heights
  if (i < u.length) for (const e of edges) e.lanes = n();
  if (i !== u.length) throw new Error(`map file: read ${i} of ${u.length} words`);
  return { NX, NZ, TILE, X0, Z0, tiles, graph: { nx, nz, ny, sig, edges, out }, loop, lLines, farLand, farBuildings };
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
      if (floor) floor.tri(coords[a * 2], y, coords[a * 2 + 1], coords[c * 2], y, coords[c * 2 + 1], coords[d * 2], y, coords[d * 2 + 1], st === S.grass ? 2 : st === S.sand ? 3 : st === S.ballast ? 4 : 1);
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
  // positions come out relative to (ox, oz), so coordinates far from the origin stay precise on the GPU
  arrays(ox = 0, oz = 0) {
    const position = new Float32Array(this.p.length);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < this.p.length; i += 3) {
      const x = this.p[i] - ox, y = this.p[i + 1], z = this.p[i + 2] - oz;
      position[i] = x; position[i + 1] = y; position[i + 2] = z;
      if (x < lo[0]) lo[0] = x; if (x > hi[0]) hi[0] = x; if (y < lo[1]) lo[1] = y; if (y > hi[1]) hi[1] = y;
      if (z < lo[2]) lo[2] = z; if (z > hi[2]) hi[2] = z;
    }
    const sphere = this.count
      ? [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2]
      : [0, 0, 0, 0];
    return {
      position, normal: new Float32Array(this.n), uv: new Float32Array(this.uv), tint: new Uint8Array(this.t),
      index: this.count > 65535 ? new Uint32Array(this.ix) : new Uint16Array(this.ix), sphere,
    };
  }
}

// ---------------------------------------------------------------- collision data
const CELL = 16;
export class ColBuilder {
  constructor() { this.f = []; this.w = []; this.s = []; }
  // surf: what the ground is underfoot, 1 paved, 2 grass, 3 sand, 4 loose stone and dirt
  tri(ax, ay, az, bx, by, bz, cx, cy, cz, surf = 1) { this.f.push(ax, ay, az, bx, by, bz, cx, cy, cz); this.s.push(surf); }
  wall(x0, z0, x1, z1, y0, y1) { this.w.push(x0, z0, x1, z1, y0, y1); }
  // a trunk or post: a small square you cannot walk through (Collision.ray looks past walls this short, so the
  // sides of a thick trunk are made of two)
  post(x, z, half, y1, y0 = 0) {
    for (let n = half > 0.19 ? 2 : 1, k = 0, d = 2 * half / n; k < n; k++) {
      const a = k * d - half, b = a + d;
      this.wall(x + a, z - half, x + b, z - half, y0, y1); this.wall(x + half, z + a, x + half, z + b, y0, y1);
      this.wall(x - a, z + half, x - b, z + half, y0, y1); this.wall(x - half, z - a, x - half, z - b, y0, y1);
    }
  }
  // kind per floor triangle: its surface where walkable (facing up), 0 ceiling (ray only)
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
      kind[j] = ny > 0 ? this.s[j] : 0;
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
// an edge lying along a tile line is a cut, not a real kerb, shore or railing
const onGrid = (v) => Math.abs(v - Math.round(v / 256) * 256) < 0.15;
const onBorder = (ax, az, bx, bz) => (Math.abs(ax - bx) < 0.05 && onGrid(ax)) || (Math.abs(az - bz) < 0.05 && onGrid(az));

// ---------------------------------------------------------------- what stands around a tile
// point-in-polygons with the edges bucketed in 8 m strips, so thousands of tests stay cheap
export function insideOf(polys, from = -Infinity, to = Infinity) {
  const strips = new Map();
  polys.forEach((p, id) => {
    for (const r of p) for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      const z0 = Math.min(r[i + 1], r[j + 1]), z1 = Math.max(r[i + 1], r[j + 1]);
      if (z1 < from || z0 > to) continue; // only the strips that will be asked about
      for (let k = Math.floor(z0 / 8); k <= Math.floor(z1 / 8); k++) {
        let list = strips.get(k);
        if (!list) strips.set(k, list = []);
        list.push(id, r[i], r[i + 1], r[j], r[j + 1]);
      }
    }
  });
  return (x, z) => {
    const L = strips.get(Math.floor(z / 8));
    if (!L) return false;
    // polygons are listed one after another: parity per polygon
    let c = false, id = L[0];
    for (let o = 0; o < L.length; o += 5) {
      if (L[o] !== id) { if (c) return true; id = L[o]; }
      if ((L[o + 2] > z) !== (L[o + 4] > z) && x < (L[o + 3] - L[o + 1]) * (z - L[o + 2]) / (L[o + 4] - L[o + 2]) + L[o + 1]) c = !c;
    }
    return c;
  };
}
// the polygons that come within `by` of tile t
function nearPolys(polys, t, by) {
  return polys.filter(([r]) => {
    let a = false, b = false, c = false, d = false;
    for (let i = 0; i < r.length && !(a && b && c && d); i += 2) {
      a ||= r[i] > t.x0 - by; b ||= r[i] < t.x1 + by; c ||= r[i + 1] > t.z0 - by; d ||= r[i + 1] < t.z1 + by;
    }
    return a && b && c && d;
  });
}
// open parkland: grass with no building for some 20 m around (lawns and parkways between houses do not count)
const parks = new WeakMap();
export function parkland(t, city) {
  let park = parks.get(t);
  if (park) return park;
  const built = new Set(), cell = (x, z) => Math.floor(x / 24) * 65536 + Math.floor(z / 24);
  for (const o of city.tiles) for (const b of o.buildings) for (let i = 0; i < b.ring.length; i += 2) built.add(cell(b.ring[i], b.ring[i + 1]));
  const grass = insideOf(nearPolys(city.tiles.flatMap((o) => o.layers[2]), t, 80), t.z0 - 80, t.z1 + 80);
  park = (x, z) => {
    if (!grass(x, z)) return false;
    for (let dx = -24; dx <= 24; dx += 24) for (let dz = -24; dz <= 24; dz += 24) if (built.has(cell(x + dx, z + dz))) return false;
    return true;
  };
  parks.set(t, park);
  return park;
}
// how far from (x, z) along the unit vector (nx, nz) the outermost wall of the ring stands, or -Infinity
function wallAt(r, x, z, nx, nz) {
  let best = -Infinity;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    const ax = r[j] - x, az = r[j + 1] - z, bx = r[i] - x, bz = r[i + 1] - z;
    const sa = ax * -nz + az * nx, sb = bx * -nz + bz * nx;
    if ((sa > 0) === (sb > 0)) continue;
    const k = sa / (sa - sb);
    best = Math.max(best, (ax + (bx - ax) * k) * nx + (az + (bz - az) * k) * nz);
  }
  return best;
}
function ringDistance(r, x, z) {
  let best = Infinity;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    const ax = r[j], az = r[j + 1], dx = r[i] - ax, dz = r[i + 1] - az, l2 = dx * dx + dz * dz;
    let t = l2 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = x - ax - dx * t, ez = z - az - dz * t;
    best = Math.min(best, ex * ex + ez * ez);
  }
  return Math.sqrt(best);
}
const near = new WeakMap();
/** Buildings and roads on and just around tile t, so nothing generated is put into them. */
export function surroundings(t, city) {
  let s = near.get(t);
  if (s) return s;
  const x0 = (t.x0 ?? -Infinity) - 24, z0 = (t.z0 ?? -Infinity) - 24, x1 = (t.x1 ?? Infinity) + 24, z1 = (t.z1 ?? Infinity) + 24;
  const cells = new Map(), roads = [];
  const add = (b) => {
    let ax = Infinity, az = Infinity, bx = -Infinity, bz = -Infinity;
    for (let i = 0; i < b.ring.length; i += 2) {
      ax = Math.min(ax, b.ring[i]); bx = Math.max(bx, b.ring[i]); az = Math.min(az, b.ring[i + 1]); bz = Math.max(bz, b.ring[i + 1]);
    }
    if (ax > x1 || bx < x0 || az > z1 || bz < z0) return;
    for (let cz = Math.floor((az - 4) / 16); cz <= Math.floor((bz + 4) / 16); cz++) {
      for (let cx = Math.floor((ax - 4) / 16); cx <= Math.floor((bx + 4) / 16); cx++) {
        const k = cx * 65536 + cz;
        let list = cells.get(k);
        if (!list) cells.set(k, list = []);
        list.push(b);
      }
    }
  };
  for (const o of city.tiles) {
    if (o.x0 > x1 || o.x1 < x0 || o.z0 > z1 || o.z1 < z0) continue;
    roads.push(...o.layers[0]);
    for (const b of o.buildings) add(b);
  }
  const at = (x, z) => cells.get(Math.floor(x / 16) * 65536 + Math.floor(z / 16)) || [];
  s = {
    add, // a building made after the map: shopsite.js
    at, // the buildings of the 16 m cell round (x, z), for the tile and 24 m about it
    road: insideOf(roads, z0 - 24, z1 + 24),
    // a building other than own that fills (x, y, z)
    filled: (x, z, y, own) => at(x, z).some((b) => b !== own && b.lo < y && b.hi > y && inRing(b.ring, x, z)),
    // distance to the nearest facade between heights 2.5 and 4, up to 4 m; 0 inside
    clear: (x, z) => {
      let d = 4;
      for (const b of at(x, z)) {
        if (b.hi <= 1 || b.lo >= 4) continue;
        if (inRing(b.ring, x, z)) return 0;
        d = Math.min(d, ringDistance(b.ring, x, z));
      }
      return d;
    },
    // distance to the nearest building of any kind, the L's deck included, up to max (at most 7 m)
    reach: (x, z, max) => {
      let d = max;
      for (let k = 0; k < 4; k++) {
        for (const b of at(x + (k & 1 ? max : -max), z + (k & 2 ? max : -max))) {
          if (b.hi <= 1) continue;
          if (inRing(b.ring, x, z)) return 0;
          d = Math.min(d, ringDistance(b.ring, x, z));
        }
      }
      return d;
    },
    // under something that starts overhead (the L deck) within r
    deck: (x, z, r) => at(x, z).some((b) => b.lo >= 3.9 && b.lo < 7 && (inRing(b.ring, x, z) || ringDistance(b.ring, x, z) < r)),
  };
  near.set(t, s);
  return s;
}

// ---------------------------------------------------------------- buildings
// a store that stands by itself (tools/bake_shops.mjs): one tall storey of plain wall, a parapet and a band in the
// brand's colour under it; the glass round its entrance is part of the tile's shop shapes
function bigFront(m, col, b, rnd) {
  const { hi, r, g, ring, front } = b, bl = b.b, n = ring.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, ax = ring[i * 2], az = ring[i * 2 + 1], bx = ring[j * 2], bz = ring[j * 2 + 1];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 0.05) continue;
    m.wall(ax, az, bx, bz, 0, hi, 0, 0, 0, 0, r, g, bl, S.plain);
    col.wall(ax, az, bx, bz, 0, hi);
    m.wall(ax, az, bx, bz, hi, hi + 0.5, 0, 0, 0, 0, r * 0.88, g * 0.88, bl * 0.88, S.plain);
    const ix = -(bz - az) / len * 0.015, iz = (bx - ax) / len * 0.015;
    m.wall(bx + ix, bz + iz, ax + ix, az + iz, hi - 0.015, hi + 0.5, 0, 0, 0, 0, r * 0.7, g * 0.7, bl * 0.7, S.plain);
    if (len < 2) continue;
    // 5 cm proud of the wall, a little long at both ends to meet its neighbour
    const ux = (bx - ax) / len, uz = (bz - az) / len, ox = uz * 0.05, oz = -ux * 0.05;
    m.wall(ax + ox - ux * 0.05, az + oz - uz * 0.05, bx + ox + ux * 0.05, bz + oz + uz * 0.05, hi - 1, hi - 0.1, 0, 0, 0, 0, ...front, S.plain);
  }
  const grey = 110 + rnd() * 60;
  m.flat(ring, null, roofY(b), 1, grey, grey - 2, grey - 5, S.roof, col);
}

// what is left of a convex polygon [[x, z], ..] after the stair openings are taken out of it
const cutOut = (poly, holes) => holes.reduce((list, h) => list.flatMap((p) => outside(p, h)), [poly]);
// the openings in this block, if it is the track deck: none for any other
function deckHoles(b) {
  if (Math.abs(b.hi - DECK_Y) > 0.05 || b.lo < 4) return [];
  return DECK_HOLES.filter((h) => inRing(b.ring, h.x + h.dx * h.len / 2, h.z + h.dz * h.len / 2));
}
// its top, drawn and walked on alike, less the openings; and the cut edges of the deck down to its underside at lo
function openTop(m, col, ring, y, holes, r, g, b, lo) {
  for (const h of holes) {
    for (const side of [1, -1]) {
      for (let i = 0, n = Math.ceil(h.len); i < n; i++) {
        const at = (k) => [h.x + h.dx * h.len * k / n - h.dz * h.half * side, h.z + h.dz * h.len * k / n + h.dx * h.half * side];
        if (!inRing(ring, ...at(i + 0.5))) continue;
        const p = at(side > 0 ? i : i + 1), q = at(side > 0 ? i + 1 : i);
        m.wall(...p, ...q, lo, y, 0, 0, 0, 0, 0x5B, 0x46, 0x36, S.plain);
      }
    }
  }
  const idx = earcut(ring, null, 2);
  for (let j = 0; j < idx.length; j += 3) {
    for (const p of cutOut([0, 1, 2].map((i) => [ring[idx[j + i] * 2], ring[idx[j + i] * 2 + 1]]), holes)) {
      m.flat(p.flat(), null, y, 1, r, g, b, S.roof, col);
    }
  }
}

// Under the L: open steel, not a ceiling. Ties across the track with daylight between them, a heavier cross girder
// every sixth, a plate girder along each side. The whole underside still stops the camera and feet.
function openDeck(m, col, ring, y, holes) {
  const n = ring.length / 2;
  const idx = earcut(ring, null, 2);
  for (let j = 0; j < idx.length; j += 3) {
    for (const p of cutOut([0, 1, 2].map((i) => [ring[idx[j + i] * 2], ring[idx[j + i] * 2 + 1]]), holes)) {
      for (let i = 2; i < p.length; i++) col.tri(p[0][0], y, p[0][1], p[i - 1][0], y, p[i - 1][1], p[i][0], y, p[i][1]);
    }
  }
  const quad = (a, b, c, d, k) => {
    const up = a[1];
    for (const p of cutOut([a, b, c, d].map((v) => [v[0], v[2]]), holes)) {
      for (let i = 2; i < p.length; i++) m.tri([p[0][0], up, p[0][1]], [p[i - 1][0], up, p[i - 1][1]], [p[i][0], up, p[i][1]], 0x5B * k, 0x46 * k, 0x36 * k, S.under, -1);
    }
  };
  let longest = 0, ux = 1, uz = 0;   // the longest side runs with the track
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, dx = ring[j * 2] - ring[i * 2], dz = ring[j * 2 + 1] - ring[i * 2 + 1], l = Math.hypot(dx, dz);
    if (l > longest) { longest = l; ux = dx / l; uz = dz / l; }
    if (l < 1.5) continue;
    let nx = -dz / l * 0.3, nz = dx / l * 0.3;
    if (!inRing(ring, ring[i * 2] + dx / 2 + nx, ring[i * 2 + 1] + dz / 2 + nz)) { nx = -nx; nz = -nz; }
    const a = [ring[i * 2], y, ring[i * 2 + 1]], b = [ring[j * 2], y, ring[j * 2 + 1]];
    quad(a, b, [b[0] + nx, y, b[2] + nz], [a[0] + nx, y, a[2] + nz], 0.8);
  }
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) { const a = ring[i * 2] * ux + ring[i * 2 + 1] * uz; lo = Math.min(lo, a); hi = Math.max(hi, a); }
  // ties stand at fixed places along the world, so neighbouring pieces carry on from each other
  for (let k = Math.ceil(lo / 0.8); k * 0.8 < hi; k++) {
    const heavy = k % 6 === 0, a0 = k * 0.8, a1 = Math.min(hi, a0 + (heavy ? 0.5 : 0.28)), at = (a0 + a1) / 2, cuts = [];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const pa = ring[i * 2] * ux + ring[i * 2 + 1] * uz, pb = ring[j * 2] * ux + ring[j * 2 + 1] * uz;
      if ((pa <= at) === (pb <= at)) continue;
      const t = (at - pa) / (pb - pa);
      const x = ring[i * 2] + (ring[j * 2] - ring[i * 2]) * t, z = ring[i * 2 + 1] + (ring[j * 2 + 1] - ring[i * 2 + 1]) * t;
      cuts.push(z * ux - x * uz);
    }
    cuts.sort((p, q) => p - q);
    const P = (a, v) => [a * ux - v * uz, y + 0.01, a * uz + v * ux];
    for (let c = 0; c + 1 < cuts.length; c += 2) quad(P(a0, cuts[c]), P(a1, cuts[c]), P(a1, cuts[c + 1]), P(a0, cuts[c + 1]), heavy ? 0.75 : 1);
  }
}

function building(m, col, b, rnd, details) {
  const { lo, hi, apex, r, g, style, ring } = b;
  const bl = b.b, n = ring.length / 2;
  const h = hi - lo;
  if (h <= 0.05 && apex <= 0) return;
  if (b.front) return bigFront(m, col, b, rnd);
  const floors = Math.max(1, Math.round(h / FLOOR[style] || 1));
  const v0 = lo > 0.5 || b.ward ? 1 : 0; // ground-floor shop fronts only on the ground
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ax = ring[i * 2], az = ring[i * 2 + 1], bx = ring[j * 2], bz = ring[j * 2 + 1];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 0.05) continue;
    const bays = style === 0 || len < 1.6 ? 0 : Math.max(1, Math.round(len / BAY[style]));
    facade(b, ax, az, bx, bz, (px, pz, qx, qz, y0, y1, u, v) => {
      if (y1 > y0) m.wall(px, pz, qx, qz, y0, y1, bays * u, bays * v, v0 + floors * (y0 - lo) / h, v0 + floors * (y1 - lo) / h, r, g, bl, style);
      if (y1 - y0 > 0.3) col.wall(px, pz, qx, qz, y0, y1);
    });
  }
  if (lo > 0.3) {
    if (r === 0x5B && g === 0x46 && bl === 0x36) openDeck(m, col, ring, lo, deckHoles(b));
    else m.flat(ring, null, lo, -1, r * 0.85, g * 0.85, bl * 0.85, S.under, col);
  }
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
  // overlapping footprints must not share a roof plane (plain parts end at hi)
  rnd(); // keeps the seeded colours and roof boxes as they were
  const top = style === 0 ? hi : roofY(b);
  const holes = deckHoles(b);
  if (holes.length) openTop(m, col, ring, top, holes, rr, rg, rb, lo);
  else m.flat(ring, null, top, 1, rr, rg, rb, S.roof, col);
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
      // the inner face stands 15 mm inside: on the eave line it would share a plane with a neighbour's wall
      const ix = -(bz - az) / len * 0.015, iz = (bx - ax) / len * 0.015;
      m.wall(bx + ix, bz + iz, ax + ix, az + iz, top, hi + 0.7, 0, 0, 0, 0, r * 0.7, g * 0.7, bl * 0.7, S.plain);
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

// ---------------------------------------------------------------- houses and industry
// Oriented box of a footprint along its longest edge: centre, long axis (ux, uz), half length, half width, fill.
export function footprint(ring) {
  const n = ring.length / 2;
  let ux = 1, uz = 0, best = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, dx = ring[j * 2] - ring[i * 2], dz = ring[j * 2 + 1] - ring[i * 2 + 1], l = Math.hypot(dx, dz);
    if (l > best) { best = l; ux = dx / l; uz = dz / l; }
  }
  let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const a = ring[i * 2] * ux + ring[i * 2 + 1] * uz, b = -ring[i * 2] * uz + ring[i * 2 + 1] * ux;
    a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b);
  }
  const am = (a0 + a1) / 2, bm = (b0 + b1) / 2;
  const f = {
    cx: am * ux - bm * uz, cz: am * uz + bm * ux, ux, uz, hl: (a1 - a0) / 2, hw: (b1 - b0) / 2,
    area: Math.abs(ringArea(ring)),
  };
  if (f.hw > f.hl) { const t = f.hl; f.hl = f.hw; f.hw = t; f.ux = -uz; f.uz = ux; }
  f.fill = f.area / Math.max(1, f.hl * f.hw * 4);
  return f;
}

// unit vector from (x, z) towards the nearest street
function streetSide(city, x, z) {
  let best = 80 * 80, dx = 0, dz = 1;
  for (const e of city.graph.edges) {
    if (!e || e.cls < 2) continue;
    const p = e.pts;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const ax = p[i], az = p[i + 1], ex = p[i + 2] - ax, ez = p[i + 3] - az, l2 = ex * ex + ez * ez;
      let s = l2 > 0 ? ((x - ax) * ex + (z - az) * ez) / l2 : 0;
      s = s < 0 ? 0 : s > 1 ? 1 : s;
      const qx = ax + ex * s - x, qz = az + ez * s - z, d = qx * qx + qz * qz;
      if (d < best && d > 1) { best = d; const l = Math.sqrt(d); dx = qx / l; dz = qz / l; }
    }
  }
  return [dx, dz];
}

// a triangle facing away from the point inside
function face(m, a, b, c, inside, r, g, bl, st, col) {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  if (nx * (a[0] - inside[0]) + ny * (a[1] - inside[1]) + nz * (a[2] - inside[2]) < 0) { const s = b; b = c; c = s; nx = -nx; ny = -ny; nz = -nz; }
  const l = Math.hypot(nx, ny, nz) || 1;
  nx /= l; ny /= l; nz /= l;
  const k = m.vert(a[0], a[1], a[2], nx, ny, nz, a[0], a[2], r, g, bl, st);
  m.vert(b[0], b[1], b[2], nx, ny, nz, b[0], b[2], r, g, bl, st);
  m.vert(c[0], c[1], c[2], nx, ny, nz, c[0], c[2], r, g, bl, st);
  m.ix.push(k, k + 1, k + 2);
  col.tri(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
}

function walls(m, col, b, style, front = null) {
  const { lo, hi, ring } = b, n = ring.length / 2;
  const floors = Math.max(1, Math.round((hi - lo) / FLOOR[b.style]));
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ax = ring[i * 2], az = ring[i * 2 + 1], bx = ring[j * 2], bz = ring[j * 2 + 1];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 0.05) continue;
    const bays = len < 1.8 ? 0 : Math.max(1, Math.round(len / BAY[b.style]));
    const c = front?.(ax, az, bx, bz);
    m.wall(ax, az, bx, bz, lo, hi, 0, bays, 0, floors, c ? c[0] : b.r, c ? c[1] : b.g, c ? c[2] : b.b, style);
    if (hi - lo > 0.3) col.wall(ax, az, bx, bz, lo, hi);
  }
}

// only a footprint that is its box, all four corners and sides, gets the box's roof, eaves and all
export function boxy(ring, f) {
  if (f.fill < 0.97) return false;
  for (const a of [-f.hl, 0, f.hl]) {
    for (const s of [-f.hw, 0, f.hw]) if ((a || s) && ringDistance(ring, f.cx + f.ux * a - f.uz * s, f.cz + f.uz * a + f.ux * s) > 0.2) return false;
  }
  return true;
}
const SHINGLES = [[78, 72, 70], [106, 74, 58], [122, 66, 54], [72, 82, 76], [92, 88, 86]];
// pitched roof over the oriented box; hip = share of the half length the ridge is pulled in at each end
export function pitched(m, col, b, f, hip, rise, shingle) {
  const { ux, uz } = f, vx = -uz, vz = ux, eave = 0.25, y = b.hi;
  const at = (a, s, h) => [f.cx + ux * a + vx * s, h, f.cz + uz * a + vz * s];
  const L = f.hl + eave, W = f.hw + eave, R = L - hip * (f.hw + eave);
  // the eaves hang as far below the wall's top as brings the slope over the wall exactly onto it: no slit under the roof
  const drop = Math.min(0.35, eave * rise / Math.max(0.5, f.hw));
  const c0 = at(-L, -W, y - drop), c1 = at(L, -W, y - drop), c2 = at(L, W, y - drop), c3 = at(-L, W, y - drop);
  const r0 = at(-R, 0, y + rise), r1 = at(R, 0, y + rise), inside = [f.cx, y - 2, f.cz];
  const [r, g, bl] = shingle;
  face(m, c0, c1, r1, inside, r, g, bl, S.roof, col);
  face(m, c0, r1, r0, inside, r, g, bl, S.roof, col);
  face(m, c2, c3, r0, inside, r, g, bl, S.roof, col);
  face(m, c2, r0, r1, inside, r, g, bl, S.roof, col);
  if (hip > 0) {
    face(m, c1, c2, r1, inside, r, g, bl, S.roof, col);
    face(m, c3, c0, r0, inside, r, g, bl, S.roof, col);
  } else {
    // gable ends in the wall material
    for (const k of [-1, 1]) face(m, at(k * f.hl, -f.hw, y), at(k * f.hl, f.hw, y), at(k * f.hl, 0, y + rise), inside, b.r, b.g, b.b, S.plain, col);
  }
}

// The same roof over a footprint that is not its box: the lower of the box's slopes (two for a gable, four for a hip),
// cut out along the walls. It covers the footprint exactly once, has no face that can be seen from behind, and each
// wall runs up to meet it. False, and nothing drawn, for an outline that cannot be cut so (it crosses itself).
export function pitchedOver(m, col, b, f, hip, rise, shingle) {
  const { ux, uz } = f, { ring, hi } = b, n = ring.length / 2;
  // corners in the box's frame: a along the ridge, s across it
  const corners = [];
  for (let i = 0; i < n; i++) {
    const x = ring[i * 2] - f.cx, z = ring[i * 2 + 1] - f.cz;
    corners.push([x * ux + z * uz, -x * uz + z * ux]);
  }
  // each slope as its height over the eave: c + ka * a + ks * s
  const k = rise / f.hw, planes = [[rise, 0, k], [rise, 0, -k]];
  if (hip > 0) { const e = k / hip; planes.push([e * f.hl, e, 0], [e * f.hl, -e, 0]); }
  const height = (p, c) => c[0] + c[1] * p[0] + c[2] * p[1];
  const roof = (p) => Math.max(0, Math.min(...planes.map((c) => height(p, c))));
  const world = (p, h) => [f.cx + ux * p[0] - uz * p[1], hi + h, f.cz + uz * p[0] + ux * p[1]];
  const [r, g, bl] = shingle, below = [f.cx, hi - 1000, f.cz];
  // the part of the footprint on which one slope is the lowest
  const tris = [];
  let covered = 0;
  for (const mine of planes) {
    let part = corners;
    for (const other of planes) {
      if (other === mine || !part.length) continue;
      const d = [mine[0] - other[0], mine[1] - other[1], mine[2] - other[2]], next = [];
      for (let i = 0; i < part.length; i++) {
        const p = part[i], q = part[(i + 1) % part.length], u = height(p, d), v = height(q, d);
        if (u <= 0) next.push(p);
        if ((u < 0 && v > 0) || (u > 0 && v < 0)) next.push([p[0] + (q[0] - p[0]) * u / (u - v), p[1] + (q[1] - p[1]) * u / (u - v)]);
      }
      part = next;
    }
    if (part.length < 3) continue;
    const ix = earcut(part.flat(), null, 2);
    for (let i = 0; i < ix.length; i += 3) {
      const [p, q, t] = [part[ix[i]], part[ix[i + 1]], part[ix[i + 2]]];
      const twice = Math.abs((q[0] - p[0]) * (t[1] - p[1]) - (t[0] - p[0]) * (q[1] - p[1]));
      covered += twice / 2;
      if (twice >= 0.02) tris.push(world(p, height(p, mine)), world(q, height(q, mine)), world(t, height(t, mine)));
    }
  }
  if (Math.abs(covered - f.area) > 0.3 + 0.005 * f.area) return false;
  for (const [x, , z] of tris) if (!inRing(ring, x, z) && ringDistance(ring, x, z) > 0.1) return false;
  for (let i = 0; i < tris.length; i += 3) face(m, tris[i], tris[i + 1], tris[i + 2], below, r, g, bl, S.roof, col);
  // the walls above the eave, in the wall's own material
  for (let i = 0; i < n; i++) {
    const p = corners[i], q = corners[(i + 1) % n], j = (i + 1) % n;
    const dx = ring[j * 2] - ring[i * 2], dz = ring[j * 2 + 1] - ring[i * 2 + 1], len = Math.hypot(dx, dz);
    if (len < 0.05) continue;
    // where the lowest slope changes along this wall
    const cuts = [0, 1];
    for (let a = 0; a < planes.length; a++) for (let c = a + 1; c < planes.length; c++) {
      const d = [planes[a][0] - planes[c][0], planes[a][1] - planes[c][1], planes[a][2] - planes[c][2]], u = height(p, d), v = height(q, d);
      if ((u < 0 && v > 0) || (u > 0 && v < 0)) cuts.push(u / (u - v));
    }
    cuts.sort((a, c) => a - c);
    const inside = [ring[i * 2] + dx / 2 - dz / len, hi, ring[i * 2 + 1] + dz / 2 + dx / len];
    for (let c = 0; c + 1 < cuts.length; c++) {
      const [s, t] = [cuts[c], cuts[c + 1]].map((v) => [p[0] + (q[0] - p[0]) * v, p[1] + (q[1] - p[1]) * v]);
      const hs = roof(s), ht = roof(t);
      if (Math.hypot(t[0] - s[0], t[1] - s[1]) < 0.02) continue;
      if (hs > 0.02) face(m, world(s, 0), world(s, hs), world(t, ht), inside, b.r, b.g, b.b, S.plain, col);
      if (ht > 0.02) face(m, world(s, 0), world(t, ht), world(t, 0), inside, b.r, b.g, b.b, S.plain, col);
    }
  }
  return true;
}

// limestone cornice along every wall that faces the street (nx, nz): mitred where two of them meet, and
// left off where a neighbour stands against the wall. Returns whether any was drawn.
function cornice(m, b, nx, nz, around) {
  const r = b.ring, n = r.length / 2, y0 = b.hi - 0.15, y1 = b.hi + 0.55, E = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, ax = r[i * 2], az = r[i * 2 + 1], bx = r[j * 2], bz = r[j * 2 + 1];
    const l = Math.hypot(bx - ax, bz - az), ux = (bx - ax) / (l || 1), uz = (bz - az) / (l || 1);
    E.push({ ax, az, bx, bz, l, ux, uz, ox: uz, oz: -ux, front: l > 0.05 && uz * nx - ux * nz > 0.7, on: false });
  }
  const free = (e) => [0.15, 0.5, 0.85].every((k) => !around.filled(e.ax + e.ux * e.l * k + e.ox * 0.2, e.az + e.uz * e.l * k + e.oz * 0.2, y0 + 0.01, b));
  const long = (e) => e.front && e.l > 1;
  for (let i = 0; i < n; i++) {
    // short pieces count when they bridge two long ones
    const e = E[i];
    e.on = (long(e) || (e.front && e.l > 0.25 && long(E[(i + n - 1) % n]) && long(E[(i + 1) % n]))) && free(e);
  }
  if (!E.some((e) => e.on)) for (const e of E) e.on = e.front && e.l > 0.4 && free(e);
  const c = [196, 188, 172];
  let drawn = false;
  for (let i = 0; i < n; i++) {
    const e = E[i];
    if (!e.on) continue;
    drawn = true;
    const prev = E[(i + n - 1) % n], next = E[(i + 1) % n];
    // the point d out from the wall at one end of it, and whether another piece carries on there
    const corner = (o, at, d) => {
      const x = at ? e.bx : e.ax, z = at ? e.bz : e.az;
      if (o.on) {
        const k = d / (1 + e.ox * o.ox + e.oz * o.oz);
        return [x + (e.ox + o.ox) * k, z + (e.oz + o.oz) * k];
      }
      // a small return past a corner that turns away, none into a wall that comes forward
      const turn = at ? o.ux * e.ox + o.uz * e.oz : -(o.ux * e.ox + o.uz * e.oz);
      const over = turn < -0.3 ? (at ? 0.08 : -0.08) : 0;
      return [x + e.ox * d + e.ux * over, z + e.oz * d + e.uz * over];
    };
    const A = corner(prev, 0, 0.12), B = corner(next, 1, 0.12), C = corner(next, 1, -0.28), D = corner(prev, 0, -0.28);
    m.wall(A[0], A[1], B[0], B[1], y0, y1, 0, 0, 0, 0, c[0], c[1], c[2], S.plain);
    m.wall(C[0], C[1], D[0], D[1], y0, y1, 0, 0, 0, 0, c[0], c[1], c[2], S.plain);
    if (!next.on) m.wall(B[0], B[1], C[0], C[1], y0, y1, 0, 0, 0, 0, c[0], c[1], c[2], S.plain);
    if (!prev.on) m.wall(D[0], D[1], A[0], A[1], y0, y1, 0, 0, 0, 0, c[0], c[1], c[2], S.plain);
    m.tri([A[0], y1, A[1]], [B[0], y1, B[1]], [C[0], y1, C[1]], c[0], c[1], c[2], S.plain);
    m.tri([A[0], y1, A[1]], [C[0], y1, C[1]], [D[0], y1, D[1]], c[0], c[1], c[2], S.plain);
  }
  return drawn;
}

// Greystones: in the neighbourhoods of the 1890s to 1910s a flat house on a city lot may wear a limestone front with
// a canted bay, its sides staying brick. Where: [x0, z0, x1, z1]; so far the blocks round Wrigley Field.
const GREYSTONE_AREAS = [[-2900, -7200, -1900, -6000]];
const LIMESTONE = [[190, 184, 170], [178, 174, 164], [199, 190, 170]];
/** null, or the limestone of this house: chosen by lot width, height and the place it stands. */
export function greystone(b, f) {
  const h = b.hi - b.lo;
  if (Math.abs(b.apex) > 0.05 || b.lo > 0.5 || h < 6.5 || h > 12.5 || f.hw < 2.75 || f.hw > 4.75 || f.hl < f.hw * 1.3) return null;
  if (!GREYSTONE_AREAS.some(([x0, z0, x1, z1]) => f.cx > x0 && f.cx < x1 && f.cz > z0 && f.cz < z1)) return null;
  const pick = rand(seedOf(b) ^ 0x6a09e667)();
  return pick < 0.55 ? LIMESTONE[((pick / 0.55) * LIMESTONE.length) | 0] : null;
}

function house(m, col, b, rnd, simple, city, poles, t) {
  // a few outlines run the other way round, which would turn their walls inwards
  if (ringArea(b.ring) < 0) {
    for (let i = 0, j = b.ring.length - 2; i < j; i += 2, j -= 2) {
      for (const k of [0, 1]) { const v = b.ring[i + k]; b.ring[i + k] = b.ring[j + k]; b.ring[j + k] = v; }
    }
  }
  const f = footprint(b.ring), h = b.hi - b.lo;
  // the map's roof: apex > 0 gable, < 0 hip, 0 flat; hi is the eave and |apex| the rise
  const pitch = Math.abs(b.apex) > 0.05, hip = b.apex < 0, rise = Math.abs(b.apex);
  const garage = f.area < 70 && h <= 4.05; // no flag in the data: small and low
  if (garage && simple) return;
  // the side of the house that faces its street (asked early for a greystone's front)
  const stone = !simple && !garage && greystone(b, f);
  let facing = null;
  const frontage = () => {
    if (facing) return facing;
    const [sx, sz] = streetSide(city, f.cx, f.cz);
    // the side of the box that faces the street
    const along = sx * f.ux + sz * f.uz, across = -sx * f.uz + sz * f.ux, end = Math.abs(along) >= Math.abs(across);
    return (facing = { end, nx: end ? f.ux * Math.sign(along) : -f.uz * Math.sign(across), nz: end ? f.uz * Math.sign(along) : f.ux * Math.sign(across) });
  };
  const limestone = stone && frontage().end ? stone : null; // only a house with its narrow end to the street
  walls(m, col, b, garage ? S.plain : S.house, limestone && ((ax, az, bx, bz) => {
    const { nx, nz } = facing, l = Math.hypot(bx - ax, bz - az);
    const out = (bz - az) / l * nx - (bx - ax) / l * nz, ahead = ((ax + bx) / 2 - f.cx) * nx + ((az + bz) / 2 - f.cz) * nz;
    return out > 0.7 && ahead > f.hl - 1.5 ? limestone : null;
  }));
  const shingle = SHINGLES[(rnd() * SHINGLES.length) | 0];
  const steep = 1.4 * f.hw * (hip ? 0.8 : 1); // no slope over 55 degrees
  if (pitch && boxy(b.ring, f)) pitched(m, col, b, f, hip ? 0.8 : 0, Math.min(rise, steep), shingle);
  else if (!pitch || !pitchedOver(m, col, b, f, hip ? 0.8 : 0, Math.min(rise, steep), shingle)) m.flat(b.ring, null, roofY(b), 1, 92 + rnd() * 30, 88 + rnd() * 30, 86 + rnd() * 28, S.roof, col);
  if (simple || b.lo > 0.5) return;
  const around = surroundings(t, city);
  // true if the strip out to `reach` from the wall point (x, z) towards (dx, dz), `half` wide, is free
  const room = (x, z, dx, dz, reach, half, y) => {
    for (const out of [0.25, reach / 2, reach]) {
      for (const k of [-1, 0, 1]) {
        const qx = x + dx * out - dz * k * half, qz = z + dz * out + dx * k * half;
        if (around.filled(qx, qz, y, b) || around.road(qx, qz) || inRing(b.ring, qx, qz)) return false;
      }
    }
    return true;
  };
  const { end, nx, nz } = frontage();
  const width = end ? f.hw : f.hl, px = -nz, pz = nx;
  // the footprint is not its box: doors and porches go on a stretch of wall that is really there and straight
  const facade = (dir, side, half) => {
    let lo = Infinity, hi = -Infinity;
    // close samples: a notch cut into the outline can be narrower than the thing on it
    for (let i = 0, n = Math.ceil(half * 10); i <= n; i++) {
      const k = side + half * (2 * i / n - 1), d = wallAt(b.ring, f.cx + px * k, f.cz + pz * k, nx * dir, nz * dir);
      lo = Math.min(lo, d); hi = Math.max(hi, d);
    }
    return lo > 0 && hi - lo < 0.12 ? hi : null;
  };
  if (garage) {
    // overhead door on the alley side
    const w = Math.min(2.4, width - 0.3), depth = facade(-1, 0, w);
    if (depth === null) return;
    const [ax, az] = [f.cx - nx * (depth + 0.04) - px * w, f.cz - nz * (depth + 0.04) - pz * w];
    const [bx, bz] = [f.cx - nx * (depth + 0.04) + px * w, f.cz - nz * (depth + 0.04) + pz * w];
    m.wall(ax, az, bx, bz, 0.15, Math.min(2.4, b.hi - 0.3), 0, 0, 0, 0, 205, 200, 190, S.paint);
    m.wall(bx, bz, ax, az, 0.15, Math.min(2.4, b.hi - 0.3), 0, 0, 0, 0, 205, 200, 190, S.paint);
    return;
  }
  if (AUDIT.tally) { AUDIT.tally.houses++; if (!pitch) AUDIT.tally.flat++; }
  if (!pitch && cornice(m, b, nx, nz, around) && AUDIT.tally) AUDIT.tally.coping++;
  // stoop: steps up to the front door, off centre
  let side = (rnd() < 0.5 ? -1 : 1) * Math.max(0, width - 1.3) * 0.7;
  if (limestone) side = (side < 0 ? -1 : 1) * (width - 0.95); // the door to one side, the bay beside it
  let depth = facade(1, side, 0.8);
  if (depth === null) depth = facade(1, side = 0, 0.8);
  const door = depth !== null, back = facade(-1, 0, Math.min(2, width - 0.2));
  if (!door) depth = end ? f.hl : f.hw;
  const at = (out, along_) => [f.cx + nx * (depth + out) + px * along_, f.cz + nz * (depth + out) + pz * along_];
  const stoop = limestone ?? [168, 160, 148];
  const [wx, wz] = at(0, side);
  const open = door && room(wx, wz, nx, nz, 1.35, 0.8, 0.5);
  for (let k = 0; k < (open ? 3 : 0); k++) {
    const [cx, cz] = at((3 - k) * 0.42 - 0.2, side);
    AUDIT.list?.push({ type: 'stoop', own: b, x: cx, z: cz, hx: 0.8, hz: 0.22, ux: px, uz: pz, y0: 0, y1: 0.3 * (k + 1) });
    m.box(cx, cz, 0, 0.3 * (k + 1), 0.8, 0.22, px, pz, stoop[0], stoop[1], stoop[2], S.plain, col, false);
  }
  // a door on the wall from (x0, z0) to (x1, z1); without steps it starts at the pavement
  const doorway = (x0, z0, x1, z1, steps) => {
    const y0 = steps ? 0.9 : 0.12, y1 = steps ? 3.0 : Math.min(2.3, b.hi - 0.3);
    m.wall(x1, z1, x0, z0, y0, y1, 0, 0, 0, 0, 70, 46, 34, S.paint);
    m.wall(x0, z0, x1, z1, y0, y1, 0, 0, 0, 0, 70, 46, 34, S.paint);
    if (AUDIT.tally) { AUDIT.tally.doors++; if (steps) AUDIT.tally.stoops++; }
  };
  if (door) doorway(...at(0.04, side - 0.55), ...at(0.04, side + 0.55), open);
  else {
    // a stepped or slanted front: the door goes on the longest free wall that faces the street
    const r = b.ring, n = r.length / 2;
    let best = null;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, dx = r[j * 2] - r[i * 2], dz = r[j * 2 + 1] - r[i * 2 + 1], l = Math.hypot(dx, dz);
      if (l < 0.7) continue;
      const ox = dz / l, oz = -dx / l, x = r[i * 2] + dx / 2, z = r[i * 2 + 1] + dz / 2, facing = ox * nx + oz * nz;
      const score = l + (facing > 0.7 ? 1000 : facing > 0.1 ? 500 : 0);
      if ((!best || score > best.score) && !around.filled(x + ox * 0.2, z + oz * 0.2, 1, b)) best = { x, z, ox, oz, l, score };
    }
    if (best) {
      const { x, z, ox, oz, l } = best, ux = -oz, uz = ox, half = Math.min(0.55, l / 2 - 0.05), step = Math.min(0.8, l / 2);
      const steps = room(x, z, ox, oz, 1.35, step, 0.5);
      for (let k = 0; k < (steps ? 3 : 0); k++) {
        const out = (3 - k) * 0.42 - 0.2, cx = x + ox * out, cz = z + oz * out;
        AUDIT.list?.push({ type: 'stoop', own: b, x: cx, z: cz, hx: step, hz: 0.22, ux, uz, y0: 0, y1: 0.3 * (k + 1) });
        m.box(cx, cz, 0, 0.3 * (k + 1), step, 0.22, ux, uz, stoop[0], stoop[1], stoop[2], S.plain, col, false);
      }
      const wx0 = x + ox * 0.04, wz0 = z + oz * 0.04;
      doorway(wx0 - ux * half, wz0 - uz * half, wx0 + ux * half, wz0 + uz * half, steps);
    }
  }
  if (limestone && door && side) {
    const c = -Math.sign(side) * (width - 1.45), flat = facade(1, c, 1.3);
    const [ex, ez] = at(0, c);
    if (flat !== null && Math.abs(flat - depth) < 0.12 && room(ex, ez, nx, nz, 1.0, 1.35, 0.5)) {
      // wall foot to eave and a pale lid: eight triangles
      const floors = Math.max(1, Math.round(h / FLOOR[b.style])), [r, g, bl] = limestone;
      const pts = [[-1.3, 0], [-0.75, 0.7], [0.75, 0.7], [1.3, 0]].map(([v, o]) => at(o, c + v));
      for (let i = 0; i < 3; i++) {
        // wound as the house's own walls are: the face looks out
        let [ax, az] = pts[i], [bx, bz] = pts[i + 1];
        if ((bz - az) * nx - (bx - ax) * nz < 0) [ax, az, bx, bz] = [bx, bz, ax, az];
        m.wall(ax, az, bx, bz, b.lo, b.hi, 0, 1, 0, floors, r, g, bl, S.house);
        col.wall(ax, az, bx, bz, b.lo, b.hi);
      }
      const [p, q, u, v] = pts.map(([x, z]) => [x, b.hi, z]);
      m.tri(p, q, u, 196, 188, 172, S.plain);
      m.tri(p, u, v, 196, 188, 172, S.plain);
      const [cx, cz] = at(0.35, c);
      AUDIT.list?.push({ type: 'bay', own: b, x: cx, z: cz, hx: 1.3, hz: 0.35, ux: px, uz: pz, y0: 0, y1: b.hi });
      if (AUDIT.tally) AUDIT.tally.bays = (AUDIT.tally.bays || 0) + 1;
    }
  }
  if (h < 6.6 && rnd() < 0.5) {
    // bungalow porch roof on two posts
    const [cx, cz] = at(0.8, side * 0.4), w = Math.min(width - 0.2, 2.6);
    const [ex, ez] = at(0, side * 0.4);
    if (door && room(ex, ez, nx, nz, 1.7, w, 3.25)) {
      AUDIT.list?.push({ type: 'porch', own: b, x: cx, z: cz, hx: w, hz: 0.85, ux: px, uz: pz, y0: 3.15, y1: 3.35 });
      m.box(cx, cz, 3.15, 3.35, w, 0.85, px, pz, shingle[0], shingle[1], shingle[2], S.plain, col, true);
      for (const k of [-1, 1]) m.box(cx + px * k * (w - 0.15) + nx * 0.7, cz + pz * k * (w - 0.15) + nz * 0.7, 0, 3.15, 0.08, 0.08, px, pz, 214, 208, 196, S.wood, col, false);
    }
  } else if (!pitch && h > 6 && back !== null && room(f.cx - nx * back, f.cz - nz * back, -nx, -nz, 1.65, Math.min(2, width - 0.2), 3.02)) {
    // wooden back porches of a flat building
    const w = Math.min(2, width - 0.2);
    for (let y = 3; y < b.hi - 1; y += 3) {
      const cx = f.cx - nx * (back + 0.8), cz = f.cz - nz * (back + 0.8);
      AUDIT.list?.push({ type: 'back porch', own: b, x: cx, z: cz, hx: w, hz: 0.8, ux: px, uz: pz, y0: y, y1: y + 0.14 });
      m.box(cx, cz, y, y + 0.14, w, 0.8, px, pz, 122, 100, 76, S.wood, col, true);
      m.box(cx - nx * 0.75, cz - nz * 0.75, y + 0.9, y + 1.0, w, 0.05, px, pz, 122, 100, 76, S.wood, null, false);
      col.wall(cx - nx * 0.75 - px * w, cz - nz * 0.75 - pz * w, cx - nx * 0.75 + px * w, cz - nz * 0.75 + pz * w, y + 0.14, y + 1.0);
    }
    for (const k of [-1, 1]) m.box(f.cx - nx * (back + 1.5) + px * k * w, f.cz - nz * (back + 1.5) + pz * k * w, 0, b.hi - 1, 0.09, 0.09, px, pz, 110, 90, 68, S.wood, col, false);
  }
  // a wooden utility pole behind the house, one per stretch of alley
  const rear = (end ? f.hl : f.hw) + 2.6;
  const qx = f.cx - nx * rear + px * width, qz = f.cz - nz * rear + pz * width;
  if (poles.some(([x, z]) => Math.abs(x - qx) < 30 && Math.abs(z - qz) < 30)) return;
  if ([[0, 0], [0.2, 0], [-0.2, 0], [0, 0.2], [0, -0.2]].some(([x, z]) => around.road(qx + x, qz + z)) || [[0, 0], [0.3, 0], [-0.3, 0], [0, 0.3], [0, -0.3]].some(([x, z]) => around.filled(qx + x, qz + z, 2, null))) return;
  AUDIT.list?.push({ type: 'pole', own: null, x: qx, z: qz, hx: 0.13, hz: 0.13, ux: px, uz: pz, y0: 0, y1: 9.2 });
  m.box(qx, qz, 0, 9.2, 0.13, 0.13, px, pz, 96, 74, 54, S.wood, col, false);
  m.box(qx, qz, 8.6, 8.74, 0.9, 0.06, nx, nz, 96, 74, 54, S.wood, null, true);
  // wires to the previous pole down the same alley
  const last = poles.find(([x, z]) => Math.hypot(x - qx, z - qz) < 55 && Math.abs((x - qx) * nx + (z - qz) * nz) < 6);
  if (last) {
    const len = Math.hypot(last[0] - qx, last[1] - qz);
    for (const s of [-0.75, 0.75]) {
      m.box((qx + last[0]) / 2 + nx * s, (qz + last[1]) / 2 + nz * s, 8.74, 8.77, len / 2, 0.012, (last[0] - qx) / len, (last[1] - qz) / len, 40, 40, 42, S.metal, null, true);
    }
  }
  poles.push([qx, qz]);
}

function industrial(m, col, b, rnd, simple, city) {
  walls(m, col, b, S.industrial);
  const grey = 120 + rnd() * 60;
  m.flat(b.ring, null, roofY(b), 1, grey, grey - 2, grey - 6, S.roof, col);
  if (simple) return;
  const f = footprint(b.ring);
  if (f.area < 300) return;
  for (let k = 0; k < Math.min(4, 1 + f.area / 900); k++) {
    const a = (rnd() - 0.5) * f.hl, s = (rnd() - 0.5) * f.hw;
    const x = f.cx + f.ux * a - f.uz * s, z = f.cz + f.uz * a + f.ux * s;
    if (inRing(b.ring, x, z)) m.box(x, z, b.hi, b.hi + 1 + rnd(), 1.5 + rnd() * 2, 1 + rnd(), f.ux, f.uz, 150, 150, 148, S.plain, col, false);
  }
  // loading doors on the street front; a part that starts overhead has none, or they would hang under it
  if (b.lo > 0.5) return;
  const [sx, sz] = streetSide(city, f.cx, f.cz), n = b.ring.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, ax = b.ring[i * 2], az = b.ring[i * 2 + 1], ex = b.ring[j * 2] - ax, ez = b.ring[j * 2 + 1] - az;
    const len = Math.hypot(ex, ez);
    if (len < 9 || (ez * sx - ex * sz) / len < 0.7) continue;
    const ox = ez / len * 0.05, oz = -ex / len * 0.05;
    for (let d = 3; d + 4 < len; d += 9) {
      m.wall(ax + ex * d / len + ox, az + ez * d / len + oz, ax + ex * (d + 3.2) / len + ox, az + ez * (d + 3.2) / len + oz,
        0.15, Math.min(3.6, b.hi - 0.5), 0, 0, 0, 0, 92, 100, 106, S.paint);
    }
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
// where ground polygons overlap, a few millimetres decide which shows instead of the depth buffer's rounding
const LAYER_STYLE = [
  [0, S.asphalt, 90, 85, 80],
  [WALK_Y, S.walk, 184, 178, 168],
  [WALK_Y - 0.003, S.grass, 104, 142, 66],
  [WALK_Y - 0.006, S.sand, 214, 194, 148],
  [WALK_Y - 0.009, S.ballast, 112, 115, 118],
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

const NO_COL = { wall() {}, tri() {} };
/** tools/audit_city.mjs sets .list to collect what the worker itself adds around buildings. */
export const AUDIT = { list: null, tally: null, parapets: null, paint: null };
// the same building looks the same wherever and whenever it is meshed
const seedOf = (b) => Math.imul(Math.round(b.ring[0] * 10), 73856093) ^ Math.imul(Math.round(b.ring[1] * 10), 19349663) ^ Math.round(b.hi * 10);

// flat roofs sit just under the eave; where footprints overlap, each takes its own plane so they cannot flicker
const roofY = (b) => b.roof ?? b.hi - 0.015;
// a corner of ring a, drawn a little towards its middle (x, z), stands inside ring b
function reaches(a, x, z, b) {
  for (let i = 0; i < a.length; i += 2) if (inRing(b, a[i] + (x - a[i]) * 0.03, a[i + 1] + (z - a[i + 1]) * 0.03)) return true;
  return false;
}
function setRoofs(buildings) {
  const cells = new Map();
  for (const b of buildings) {
    const r = b.ring, n = r.length / 2;
    let x = 0, z = 0, x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (let i = 0; i < r.length; i += 2) {
      x += r[i] / n; z += r[i + 1] / n;
      x0 = Math.min(x0, r[i]); x1 = Math.max(x1, r[i]); z0 = Math.min(z0, r[i + 1]); z1 = Math.max(z1, r[i + 1]);
    }
    const near = [];
    for (let cz = Math.floor(z0 / 32); cz <= Math.floor(z1 / 32); cz++) {
      for (let cx = Math.floor(x0 / 32); cx <= Math.floor(x1 / 32); cx++) {
        const k = cx * 65536 + cz;
        let list = cells.get(k);
        if (!list) cells.set(k, list = []);
        for (const o of list) {
          if (Math.abs(o.top - b.hi) < 0.25 && (inRing(o.ring, x, z) || inRing(r, o.x, o.z)
            || (o.x0 < x1 && o.x1 > x0 && o.z0 < z1 && o.z1 > z0 && (reaches(r, x, z, o.ring) || reaches(o.ring, o.x, o.z, r))))) near.push(o.top);
        }
        list.push(b.entry ||= { ring: r, x, z, x0, z0, x1, z1, top: 0 });
      }
    }
    // the plain parts (style 0) keep the eave itself
    let top = b.style === 0 ? b.hi : b.hi - 0.015;
    if (b.style !== 0) while (near.some((v) => Math.abs(v - top) < 0.013)) top -= 0.014;
    b.entry.top = b.roof = top;
    b.entry = null;
  }
}

// Overlapping footprints often share a wall plane. Drawn there twice, the two skins fight for every pixel and flicker
// as the camera moves. So wherever walls coincide one keeps the plane and each other steps back into its own
// building, 12 mm per place in the queue: the taller keeps it, then the one that is not plain.
const STEP_IN = 0.012, SAME_PLANE = 0.004, PARAPET = 0.7;
// Only walls that could be shared are looked at, and what depends on one footprint or one tile alone is kept: a tile
// is a neighbour to eight others, and would otherwise be taken apart again for each of them.
const WALL_CELL = 32, TOUCH = 0.1;
const shapes = new WeakMap(), grids = new WeakMap();
function shapeOf(b) {
  let s = shapes.get(b);
  if (s) return s;
  const r = b.ring;
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < r.length; i += 2) {
    const x = r[i], z = r[i + 1];
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  shapes.set(b, s = { x0, z0, x1, z1, edges: null, chain: null, chains: 0 });
  return s;
}
// the walls of a footprint (ax, az, ux, uz, length each); straight runs of edges count as one wall, so they cannot
// step back unevenly
function wallsOf(b) {
  const s = shapeOf(b);
  if (s.edges) return s;
  const r = b.ring, n = r.length / 2, E = new Float64Array(n * 5), chain = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, dx = r[j * 2] - r[i * 2], dz = r[j * 2 + 1] - r[i * 2 + 1], l = Math.hypot(dx, dz);
    E[i * 5] = r[i * 2]; E[i * 5 + 1] = r[i * 2 + 1]; E[i * 5 + 2] = l ? dx / l : 0; E[i * 5 + 3] = l ? dz / l : 0; E[i * 5 + 4] = l;
  }
  const straight = (p, q) => E[p * 5 + 2] * E[q * 5 + 2] + E[p * 5 + 3] * E[q * 5 + 3] > 0.9999;
  let from = 0, chains = 0;
  while (from < n - 1 && straight((from + n - 1) % n, from)) from++;
  for (let k = 0; k < n; k++) {
    const i = (from + k) % n;
    if (!k || !straight((i + n - 1) % n, i)) chains++;
    chain[i] = chains - 1;
  }
  s.edges = E; s.chain = chain; s.chains = chains;
  return s;
}
// which buildings of one tile stand in which cell
function gridOf(list) {
  let g = grids.get(list);
  if (g !== undefined) return g;
  if (!list.length) { grids.set(list, null); return null; }
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const b of list) {
    const s = shapeOf(b);
    if (s.x0 < x0) x0 = s.x0; if (s.x1 > x1) x1 = s.x1; if (s.z0 < z0) z0 = s.z0; if (s.z1 > z1) z1 = s.z1;
  }
  const cols = Math.floor((x1 - x0) / WALL_CELL) + 1, rows = Math.floor((z1 - z0) / WALL_CELL) + 1;
  const start = new Uint32Array(cols * rows + 1);
  const each = (f) => {
    for (let i = 0; i < list.length; i++) {
      const s = shapeOf(list[i]);
      const ax = Math.floor((s.x0 - x0) / WALL_CELL), bx = Math.floor((s.x1 - x0) / WALL_CELL);
      const az = Math.floor((s.z0 - z0) / WALL_CELL), bz = Math.floor((s.z1 - z0) / WALL_CELL);
      for (let z = az; z <= bz; z++) for (let x = ax; x <= bx; x++) f(z * cols + x, i);
    }
  };
  each((c) => start[c + 1]++);
  for (let c = 0; c < cols * rows; c++) start[c + 1] += start[c];
  const items = new Uint32Array(start[cols * rows]), fill = start.slice(0, -1);
  each((c, i) => { items[fill[c]++] = i; });
  const box = new Float64Array(list.length * 4);
  for (let i = 0; i < list.length; i++) {
    const s = shapeOf(list[i]);
    box[i * 4] = s.x0; box[i * 4 + 1] = s.z0; box[i * 4 + 2] = s.x1; box[i * 4 + 3] = s.z1;
  }
  grids.set(list, g = { list, box, x0, z0, x1, z1, cols, rows, start, items });
  return g;
}
// a total order, the same from whichever tile it is asked
const wallOrder = (a, b) => (a.hi - b.hi) || ((a.style !== 0) - (b.style !== 0)) || (b.lo - a.lo)
  || (a.ring[0] - b.ring[0]) || (a.ring[1] - b.ring[1]) || (a.ring.length - b.ring.length) || (a.r - b.r) || (a.style - b.style);
/** Those in the grids that could share a wall of b and keep the plane before it, or null. */
function above(b, around) {
  const s = shapeOf(b), x0 = s.x0 - TOUCH, z0 = s.z0 - TOUCH, x1 = s.x1 + TOUCH, z1 = s.z1 + TOUCH;
  let out = null;
  for (let n = 0; n < around.length; n++) {
    const g = around[n];
    if (g.x0 > x1 || g.x1 < x0 || g.z0 > z1 || g.z1 < z0) continue;
    const { list, box } = g;
    const ax = Math.max(0, Math.floor((x0 - g.x0) / WALL_CELL)), bx = Math.min(g.cols - 1, Math.floor((x1 - g.x0) / WALL_CELL));
    const az = Math.max(0, Math.floor((z0 - g.z0) / WALL_CELL)), bz = Math.min(g.rows - 1, Math.floor((z1 - g.z0) / WALL_CELL));
    for (let z = az; z <= bz; z++) for (let x = ax; x <= bx; x++) {
      for (let k = g.start[z * g.cols + x], end = g.start[z * g.cols + x + 1]; k < end; k++) {
        const i = g.items[k], q = i * 4, ox0 = box[q], oz0 = box[q + 1];
        if (ox0 > x1 || box[q + 2] < x0 || oz0 > z1 || box[q + 3] < z0) continue;
        // a neighbour in several cells is taken in the first of them only
        if (ox0 > x0 ? Math.floor((ox0 - g.x0) / WALL_CELL) > x : x > ax) continue;
        if (oz0 > z0 ? Math.floor((oz0 - g.z0) / WALL_CELL) > z : z > az) continue;
        const o = list[i];
        if (o === b) continue;
        if (Math.min(b.hi, o.hi) + PARAPET - Math.max(b.lo, o.lo) < 0.05 || wallOrder(o, b) <= 0) continue;
        (out ||= []).push(o);
      }
    }
  }
  return out;
}

/**
 * The footprints to draw for `own`: the same objects, or copies with walls stepped back. lists: the buildings of
 * every tile around, own among them.
 */
function separate(own, lists) {
  const around = [];
  for (const list of lists) { const g = gridOf(list); if (g) around.push(g); }
  let ranks = null; // building -> place in the queue of each of its walls
  const rank = (b, over) => {
    let r = (ranks ||= new Map()).get(b);
    if (r) return r;
    const { edges: E, chain, chains } = wallsOf(b);
    ranks.set(b, r = new Uint8Array(chains));
    if (over === undefined) over = above(b, around);
    if (!over) return r;
    for (let i = 0; i < chain.length; i++) {
      const e = i * 5, ax = E[e], az = E[e + 1], ux = E[e + 2], uz = E[e + 3], l = E[e + 4], w = chain[i];
      if (l < 0.05) continue;
      const bx = ax + ux * l, bz = az + uz * l;
      for (let k = 0; k < over.length && r[w] < 5; k++) {
        const o = over[k], s = wallsOf(o);
        // most walls are nowhere near the neighbour
        if (Math.min(ax, bx) > s.x1 + TOUCH || Math.max(ax, bx) < s.x0 - TOUCH || Math.min(az, bz) > s.z1 + TOUCH || Math.max(az, bz) < s.z0 - TOUCH) continue;
        const F = s.edges, theirs = s.chain;
        for (let j = 0; j < theirs.length; j++) {
          const f = j * 5, dx = F[f] - ax, dz = F[f + 1] - az;
          if (Math.abs(dx * uz - dz * ux) > SAME_PLANE || ux * F[f + 2] + uz * F[f + 3] < 0.9999) continue;
          const along = dx * ux + dz * uz;
          if (F[f + 4] < 0.05 || Math.min(l, along + F[f + 4]) - Math.max(0, along) < 0.1) continue;
          const behind = Math.min(5, rank(o)[theirs[j]] + 1);
          if (behind > r[w]) r[w] = behind;
        }
      }
    }
    return r;
  };
  return own.map((b) => {
    const over = above(b, around);
    if (!over) return b;
    const r = rank(b, over);
    if (!r.some(Boolean)) return b;
    const { edges: E, chain } = wallsOf(b), n = chain.length, step = Array.from(r, (v) => v * STEP_IN);
    const ring = Float32Array.from(b.ring);
    for (let i = 0; i < n; i++) {
      // the corner between two walls moves to where their new planes cross
      const p = (i + n - 1) % n, dp = step[chain[p]], dq = step[chain[i]];
      if (!dp && !dq) continue;
      // inward normals
      const px = -E[p * 5 + 3], pz = E[p * 5 + 2], qx = -E[i * 5 + 3], qz = E[i * 5 + 2], det = px * qz - pz * qx;
      let x, z;
      if (Math.abs(det) < 0.1) { const d = Math.max(dp, dq); x = qx * d; z = qz * d; }
      else { x = (dp * qz - pz * dq) / det; z = (px * dq - dp * qx) / det; }
      const l = Math.hypot(x, z);
      if (l > 0.2) { x *= 0.2 / l; z *= 0.2 / l; }
      ring[i * 2] += x; ring[i * 2 + 1] += z;
    }
    return { ...b, ring };
  });
}

/** simple: shell only (no roof detail, kerbs, garages or collision). ox, oz: origin of the returned positions. */
// Buildings a real road runs through (the Old Post Office over Ida B. Wells Drive): a point on each. Over the
// carriageway and THROUGH_SIDE beyond it they are drawn, and solid, only from THROUGH_HIGH above the road.
// Also the Old Post Office over the Eisenhower, and W Randolph at the river.
const THROUGH = [[-545, 1476], [-2057.5, -542.5], [-1050, 1487], [-1206, 505]];
const THROUGH_HIGH = 5.5, THROUGH_SIDE = 1;

// what is left open for a road at height y: up to the room over it, and on a deck only from just under the deck
const span = (y) => ({ foot: y > 1.5 ? y - 1 : 0, top: y + THROUGH_HIGH });
// the pieces of road that run into building b, or null: {ax, az, tx, tz, l, half, top}
function openings(b, city) {
  const { ring } = b;
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < ring.length; i += 2) { x0 = Math.min(x0, ring[i]); x1 = Math.max(x1, ring[i]); z0 = Math.min(z0, ring[i + 1]); z1 = Math.max(z1, ring[i + 1]); }
  if (!THROUGH.some(([x, z]) => x > x0 - 3 && x < x1 + 3 && z > z0 - 3 && z < z1 + 3)) return null;
  const out = [];
  for (const e of city.graph.edges) {
    if (!e || e.cls > 6) continue;
    const p = e.pts, half = e.w / 2 + THROUGH_SIDE;
    for (let k = 0, s = 0; k + 3 < p.length; k += 2) {
      const l = Math.hypot(p[k + 2] - p[k], p[k + 3] - p[k + 1]);
      if (l > 0.1 && Math.min(p[k], p[k + 2]) < x1 + half && Math.max(p[k], p[k + 2]) > x0 - half && Math.min(p[k + 1], p[k + 3]) < z1 + half && Math.max(p[k + 1], p[k + 3]) > z0 - half) {
        const tx = (p[k + 2] - p[k]) / l, tz = (p[k + 3] - p[k + 1]) / l;
        let far = l;
        // a road that only ends in the building (the map drops what is under a roof) carries on to its other side
        if (k + 4 === p.length && inRing(ring, p[k + 2] + tx * 0.5, p[k + 3] + tz * 0.5) && city.graph.edges.every((o) => !o || o === e || (o.a !== e.b && o.b !== e.b))) {
          while (far < l + 150 && inRing(ring, p[k] + tx * far, p[k + 1] + tz * far)) far += 1;
        }
        out.push({ ax: p[k], az: p[k + 1], tx, tz, l: far, half, ...span(heightAt(e, s + l / 2)) });
      }
      s += l;
    }
  }
  return out.length ? out : null;
}
// is (x, z) within the corridor of a piece of road?
const inCut = (c, x, z) => {
  const u = (x - c.ax) * c.tx + (z - c.az) * c.tz;
  return u > -1 && u < c.l + 1 && Math.abs((x - c.ax) * c.tz - (z - c.az) * c.tx) < c.half - 0.01;
};
// the solid parts [from, to] of the facade of b at (x, z)
function solid(b, x, z) {
  let parts = [[b.lo, b.hi]];
  for (const c of b.cuts) {
    if (!inCut(c, x, z)) continue;
    parts = parts.flatMap(([u, v]) => [[u, Math.min(v, c.foot)], [Math.max(u, c.top), v]].filter(([p, q]) => q - p > 0.05));
  }
  return parts;
}
// a facade of b from a to b, in pieces: f(ax, az, bx, bz, from, to, share of the facade before and after)
function facade(b, ax, az, bx, bz, f) {
  if (!b.cuts) return f(ax, az, bx, bz, b.lo, b.hi, 0, 1);
  const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 0.5));
  const at = (i) => solid(b, ax + (bx - ax) * (i + 0.5) / n, az + (bz - az) * (i + 0.5) / n);
  for (let i = 0, from = 0, now = at(0); i < n; i++) {
    const next = i + 1 < n ? at(i + 1) : null;
    if (next && String(next) === String(now)) continue;
    const u = from / n, v = (i + 1) / n;
    for (const [y0, y1] of now) f(ax + (bx - ax) * u, az + (bz - az) * u, ax + (bx - ax) * v, az + (bz - az) * v, y0, y1, u, v);
    from = i + 1; now = next;
  }
}
// the plain walls and ceiling inside an opening
function lining(m, col, b) {
  const { ring, cuts } = b, c3 = [b.r * 0.8, b.g * 0.8, b.b * 0.8];
  for (const c of cuts) {
    const at = (u, v) => [c.ax + c.tx * u + c.tz * v, c.az + c.tz * u - c.tx * v], foot = Math.max(b.lo, c.foot), top = Math.min(c.top, b.hi);
    const n = Math.max(1, Math.ceil(c.l));
    for (let i = 0; i < n; i++) {
      const u0 = c.l * i / n, u1 = c.l * (i + 1) / n, um = (u0 + u1) / 2;
      for (const v of [-c.half, c.half]) {
        const [x, z] = at(um, v);
        if (!inRing(ring, x, z) || cuts.some((o) => o !== c && inCut(o, x, z)) || top - foot < 0.3) continue;
        const [px, pz] = at(u0, v), [qx, qz] = at(u1, v);
        m.wall(px, pz, qx, qz, foot, top, 0, 0, 0, 1, ...c3, S.plain);
        m.wall(qx, qz, px, pz, foot, top, 0, 0, 0, 1, ...c3, S.plain);
        col.wall(px, pz, qx, qz, foot, top);
      }
      if (c.top >= b.hi || !inRing(ring, ...at(um, 0))) continue;
      const [p, q, r, s] = [at(u0, -c.half), at(u1, -c.half), at(u1, c.half), at(u0, c.half)].map(([x, z]) => [x, c.top, z]);
      m.tri(p, q, r, ...c3, S.under, -1);
      m.tri(p, r, s, ...c3, S.under, -1);
    }
  }
}

// A mapped roof on its own (gas pumps, drive-through, shelter): a thin grey slab a few metres up. The map gives no
// posts, so it hung in the air.
const isCanopy = (b) => b.style === 0 && b.r === 0x8A && b.g === 0x8C && b.b === 0x8E && b.lo > 1.9 && b.lo < 8 && b.hi - b.lo <= 1.3;
export function canopyPosts(m, col, b, around) {
  const r = b.ring, n = r.length / 2;
  if (Math.abs(ringArea(r)) < 8) return 0;
  let cx = 0, cz = 0;
  for (let i = 0; i < n; i++) { cx += r[i * 2] / n; cz += r[i * 2 + 1] / n; }
  // the corners furthest out towards the four diagonals of the longest side
  const f = footprint(r), placed = [];
  for (const [a, c] of [[1, 1], [1, -1], [-1, -1], [-1, 1]]) {
    let best = -Infinity, x = 0, z = 0;
    for (let i = 0; i < n; i++) {
      const dx = r[i * 2] - f.cx, dz = r[i * 2 + 1] - f.cz, v = a * (dx * f.ux + dz * f.uz) + c * (-dx * f.uz + dz * f.ux);
      if (v > best) { best = v; x = r[i * 2]; z = r[i * 2 + 1]; }
    }
    const d = Math.hypot(cx - x, cz - z), k = Math.min(0.5, 0.45 / (d || 1));
    x += (cx - x) * k;
    z += (cz - z) * k;
    // none where something already holds this corner up, and none in a road
    if (!inRing(r, x, z) || placed.some(([px, pz]) => Math.hypot(px - x, pz - z) < 1.5)) continue;
    if (around.filled(x, z, b.lo - 0.2, b) || around.road(x, z)) continue;
    placed.push([x, z]);
    m.box(x, z, 0, b.lo, 0.11, 0.11, f.ux, f.uz, 120, 122, 126, S.metal, col, false);
  }
  return placed.length;
}

export function meshTile(t, city, { simple = false, ox = 0, oz = 0, furnish = null, bare = false } = {}) {
  const m = new Mesh(), col = simple ? NO_COL : new ColBuilder();
  const poles = [];
  setRoofs(t.buildings);
  const shaped = separate(t.buildings, city.tiles.map((o) => o.buildings));
  let around = null;
  for (let i = 0; i < shaped.length; i++) {
    const cuts = openings(shaped[i], city);
    if (cuts) { shaped[i] = { ...shaped[i], cuts }; lining(m, col, shaped[i]); }
    const b = shaped[i], seed = seedOf(t.buildings[i]); // colours and roof boxes come from the mapped footprint
    if (!b.front && (b.style === HOUSE || b.style === INDUSTRIAL)) {
      if (b.style === HOUSE) house(m, col, b, rand(seed), simple, city, poles, t);
      else industrial(m, col, b, rand(seed), simple, city);
    } else building(m, col, b, rand(seed), !simple);
    if (!simple && isCanopy(b)) canopyPosts(m, col, b, around ||= surroundings(t, city));
  }
  // ground
  for (let l = 0; l < 6; l++) {
    const [y, st, r, g, b] = LAYER_STYLE[l];
    for (const p of t.layers[l]) {
      const { coords, holes } = concat(p);
      m.flat(coords, holes, y, l === 5 ? -1 : 1, r, g, b, st, col);
    }
  }
  // parking lots: the texture coordinates run along the stall rows and across them
  for (const [bearing, p] of t.lots ?? []) {
    const { coords, holes } = concat(p), from = m.count, cos = Math.cos(bearing * Math.PI / 180), sin = Math.sin(bearing * Math.PI / 180);
    m.flat(coords, holes, WALK_Y - 0.012, 1, 94, 90, 86, S.lot, col);
    for (let k = from; k < m.count; k++) {
      const x = m.uv[k * 2], z = m.uv[k * 2 + 1];
      m.uv[k * 2] = x * cos + z * sin; m.uv[k * 2 + 1] = z * cos - x * sin;
    }
  }
  for (const q of t.site ?? []) siteShape(m, col, q); // forecourts, canopies, lots: shopsite.js
  // curbs: face from the road up to the pavement
  if (!simple) for (const p of t.layers[0]) for (const r of p) {
    const n = r.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, ax = r[i * 2], az = r[i * 2 + 1], bx = r[j * 2], bz = r[j * 2 + 1];
      if (onBorder(ax, az, bx, bz)) continue;
      m.wall(bx, bz, ax, az, 0, WALK_Y, 0, 0, 0, 0, 205, 200, 190, S.plain);
    }
  }
  // river walls, visible from both sides
  for (const line of t.shore) pieces(line, 6, (ax, az, bx, bz) => {
    if (onBorder(ax, az, bx, bz)) return;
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
  for (const line of simple ? [] : t.rails) {
    let acc = 1.2;
    pieces(line, 30, (ax, az, bx, bz) => {
      if (onBorder(ax, az, bx, bz)) return;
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
      // as thick as the top rail and posts are drawn
      for (const k of [-0.09, 0.09]) col.wall(ax + uz * k, az - ux * k, bx + uz * k, bz - ux * k, UNDER_Y, 1.12);
    });
  }
  meshDecks(m, col, t, city, simple, bare);
  meshDips(m, col, t, city, simple);
  if (!simple) meshLower(m, col, t);
  if (!simple) furnish?.(col, poles);
  return { mesh: m.arrays(ox, oz), col: simple ? null : col.build() };
}

function siteShape(m, col, q) {
  if (q.quad) {
    const [a, b, c, d] = q.quad.map(([x, z, y]) => [x, y, z]);
    for (const [u, v, w] of [[a, b, c], [a, c, d]]) {
      m.tri(u, v, w, ...q.c, q.st, 1);
      const up = (v[2] - u[2]) * (w[0] - u[0]) - (v[0] - u[0]) * (w[2] - u[2]) >= 0;
      col.tri(...u, ...(up ? v : w), ...(up ? w : v));
    }
  } else if (q.lot) {
    // stall rows run along the street
    const from = m.count;
    m.flat(q.lot, null, WALK_Y + 0.02, 1, 94, 90, 86, S.lot, col);
    for (let k = from; k < m.count; k++) {
      const x = m.uv[k * 2], z = m.uv[k * 2 + 1];
      m.uv[k * 2] = x * q.along.ux + z * q.along.uz; m.uv[k * 2 + 1] = z * q.along.ux - x * q.along.uz;
    }
  } else m.box(q.x, q.z, q.y0, q.y1, q.hx, q.hz, q.ux, q.uz, ...q.c, q.st, q.solid ? col : null, q.bottom);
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
    if (!e) return;
    const p = e.pts;
    for (let k = 0, s0 = 0; k + 3 < p.length; k += 2) {
      const l = Math.hypot(p[k + 2] - p[k], p[k + 3] - p[k + 1]);
      if (l < 0.05) continue;
      const s = { s0, i, ax: p[k], az: p[k + 1], tx: (p[k + 2] - p[k]) / l, tz: (p[k + 3] - p[k + 1]) / l, l };
      s0 += l;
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

// The buildings of a list by 16 m cell, built once: with 0.25 m to spare, for a point and the little ring round it
const byCell = new WeakMap();
function cellsOf(buildings, keep) {
  let cells = byCell.get(keep ?? buildings);
  if (cells) return cells;
  byCell.set(keep ?? buildings, cells = new Map());
  for (const b of buildings) {
    let ax = Infinity, az = Infinity, bx = -Infinity, bz = -Infinity;
    for (let i = 0; i < b.ring.length; i += 2) {
      ax = Math.min(ax, b.ring[i]); bx = Math.max(bx, b.ring[i]); az = Math.min(az, b.ring[i + 1]); bz = Math.max(bz, b.ring[i + 1]);
    }
    for (let cz = Math.floor((az - 0.25) / 16); cz <= Math.floor((bz + 0.25) / 16); cz++) {
      for (let cx = Math.floor((ax - 0.25) / 16); cx <= Math.floor((bx + 0.25) / 16); cx++) {
        const k = cx * 65536 + cz;
        let list = cells.get(k);
        if (!list) cells.set(k, list = []);
        list.push(b);
      }
    }
  }
  return cells;
}
const cellKey = (x, z) => Math.floor(x / 16) * 65536 + Math.floor(z / 16);

// Group signal nodes into real intersections and lay out crosswalks, stop lines and poles once per approach.
function intersections(city, at, tileOf, home) {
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
    // clear of walls: only asked for the tile being built and a margin round it, as nothing further out is drawn
    if (home && (x < home.x0 - MARGIN || x > home.x1 + MARGIN || z < home.z0 - MARGIN || z > home.z1 + MARGIN)) return true;
    // a large building can belong to the next tile over, so all of them round the home tile are in the index
    walls ??= cellsOf(city.tiles.flatMap((o) => o.buildings.filter((b) => b.lo < 3 && touches(b.ring))), {});
    return !FOOT.some(([dx, dz]) => walls.get(cellKey(x + dx, z + dz))?.some((b) => inRing(b.ring, x + dx, z + dz)));
  };
  const MARGIN = 40, FOOT = [[0, 0], [0.2, 0], [-0.2, 0], [0, 0.2], [0, -0.2]];
  let walls;
  const touches = (r) => {
    if (!home) return true;
    let ax = Infinity, az = Infinity, bx = -Infinity, bz = -Infinity;
    for (let i = 0; i < r.length; i += 2) { ax = Math.min(ax, r[i]); bx = Math.max(bx, r[i]); az = Math.min(az, r[i + 1]); bz = Math.max(bz, r[i + 1]); }
    return ax <= home.x1 + MARGIN + 1 && bx >= home.x0 - MARGIN - 1 && az <= home.z1 + MARGIN + 1 && bz >= home.z0 - MARGIN - 1;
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
      crossings.push({ along, up: city.graph.ny?.[c.nodes[0]] ?? 0, cx: c.cx, cz: c.cz, dx, dz, D, lo, hi, stops, ti: tileOf(...along(D, (lo + hi) / 2)) });
      if (inLo === Infinity) continue;
      // one pole, on the pavement at the corner to the right of arriving traffic
      let found = null;
      const up = (city.graph.ny?.[c.nodes[0]] ?? 0) > 0.3; // on a deck there is no pavement, only its edge
      if (up) {
        // the first spot on an edge that is in nobody's lane
        for (const [d, lat, side] of [[D + 1, hi + 0.15, -1], [D + 1, lo - 0.15, 1], [D + 4, hi + 0.15, -1], [D + 4, lo - 0.15, 1]]) {
          const p = along(d, lat);
          if (!deckModel(city).covered(null, ...p, city.graph.ny[c.nodes[0]], 0.1)) { found = p; found.side = side; break; }
        }
      }
      else for (const [start, dir] of [[lo - 0.7, -1], [hi + 0.7, 1]]) {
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

export function prepareRoads(city, home) {
  const { graph, NX, NZ, TILE, X0, Z0 } = city;
  const { nx, edges, sig } = graph;
  const deg = new Uint8Array(nx.length), halfW = new Float32Array(nx.length);
  const at = Array.from({ length: nx.length }, () => []);
  edges.forEach((e, i) => {
    if (!e) return; // free slot of the streamed graph
    for (const [node, end] of [[e.a, 0], [e.b, 1]]) {
      deg[node]++;
      halfW[node] = Math.max(halfW[node], e.w / 2);
      at[node].push([i, end]);
    }
  });
  const tileOf = (x, z) => Math.min(NZ - 1, Math.max(0, Math.floor((z - Z0) / TILE))) * NX + Math.min(NX - 1, Math.max(0, Math.floor((x - X0) / TILE)));
  const edgeTiles = Array.from({ length: NX * NZ }, () => []);
  edges.forEach((e, i) => {
    if (!e) return;
    const k = e.pts.length >> 2;
    edgeTiles[tileOf(e.pts[k * 2], e.pts[k * 2 + 1])].push(i);
  });
  const cross = intersections(city, at, tileOf, home);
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
  return { deg, halfW, edgeTiles, trim, tileOf, sig, near: segmentIndex(edges), ...cross };
}

const WHITE = [225, 225, 218], YELLOW = [222, 170, 40];
export function meshMarks(city, roads, ti, ox = 0, oz = 0) {
  const m = new Mesh();
  const { edges } = city.graph;
  const decks = deckModel(city);
  const quad = (ax, az, bx, bz, off, half, y, c, y1 = y) => {
    const dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz);
    if (l < 0.05) return;
    const px = -dz / l, pz = dx / l; // right of travel
    const a0 = [ax + px * (off - half), y, az + pz * (off - half)], a1 = [ax + px * (off + half), y, az + pz * (off + half)];
    const b0 = [bx + px * (off - half), y1, bz + pz * (off - half)], b1 = [bx + px * (off + half), y1, bz + pz * (off + half)];
    m.tri(a0, b0, b1, c[0], c[1], c[2], S.paint);
    m.tri(a0, b1, a1, c[0], c[1], c[2], S.paint);
  };
  // Where carriageways overlap, one road's lines are drawn: the main road's. A total order, the same in every tile.
  const beats = (a, b) => (a.cls !== b.cls ? a.cls < b.cls : a.w !== b.w ? a.w > b.w : a.len !== b.len ? a.len > b.len
    : a.pts[0] !== b.pts[0] ? a.pts[0] < b.pts[0] : a.pts[1] < b.pts[1]);
  // markings of one short piece of edge i
  const piece = (i, e, ax, az, bx, bz, dash, sa) => {
    const l = Math.hypot(bx - ax, bz - az);
    if (l < 0.1) return;
    const tx = (bx - ax) / l, tz = (bz - az) / l, rx = -tz, rz = tx;
    const mx = (ax + bx) / 2, mz = (az + bz) / 2, half = e.w / 2;
    let lo = -half, hi = half, gore = false;
    const near = [], crossing = [];
    for (const g of roads.near(mx, mz)) {
      if (g.i === i) continue;
      const o = edges[g.i], u = (mx - g.ax) * g.tx + (mz - g.az) * g.tz;
      const cos = tx * g.tx + tz * g.tz;
      // a road on another level is no part of this one
      if (decks && Math.abs(heightAt(o, g.s0 + Math.max(0, Math.min(g.l, u))) - heightAt(e, sa + l / 2)) > 2.2) continue;
      const wins = beats(o, e);
      // at street junctions neither road keeps its lines; on expressways the main road runs through
      if (Math.abs(cos) < 0.9) { if (wins || (e.cls > 1 && o.cls > 1)) crossing.push(g); continue; }
      near.push({ g, o, wins, same: cos > 0 || !(e.oneway && o.oneway) });
      if (!wins || u < 0.3 || u > g.l - 0.3) continue;
      // keep to the part outside the winner
      const d = (g.ax + g.tx * u - mx) * rx + (g.az + g.tz * u - mz) * rz;
      if (Math.abs(d) >= half + o.w / 2 - 0.3) continue;
      if (Math.abs(d) < Math.min(half, o.w / 2) * 0.9) return;
      if (d > 0) hi = Math.min(hi, d - o.w / 2);
      else if (d + o.w / 2 > lo) { lo = d + o.w / 2; gore = cos > 0 || !(e.oneway && o.oneway); }
    }
    // is (x, z) on the carriageway of a road in the list that passes the test?
    const inside = (x, z, test, margin) => near.some((n) => {
      if (!test(n)) return false;
      const u = (x - n.g.ax) * n.g.tx + (z - n.g.az) * n.g.tz;
      return u >= 0 && u <= n.g.l && Math.abs((x - n.g.ax) * n.g.tz - (z - n.g.az) * n.g.tx) < n.o.w / 2 + margin;
    });
    const winner = (n) => n.wins, sameWay = (n) => n.same;
    const paint = (off, w, c) => {
      const qx = mx + rx * off, qz = mz + rz * off;
      // nothing is painted inside another road that crosses here, or inside one that wins
      for (const g of crossing) {
        const u = (qx - g.ax) * g.tx + (qz - g.az) * g.tz;
        if (u < -1 || u > g.l + 1) continue;
        if (Math.abs((qx - g.ax) * g.tz - (qz - g.az) * g.tx) < edges[g.i].w / 2 + 0.8) return;
      }
      for (const k of [-0.45, 0, 0.45]) if (inside(qx + tx * l * k, qz + tz * l * k, winner, w + 0.02)) return;
      AUDIT.paint?.push(e, qx, qz, sa + l / 2);
      if (!e.lv) { quad(ax, az, bx, bz, off, w, 0.012, c); return; }
      const up = (x, z, s) => { const y = decks.surface(e, s, x + rx * off, z + rz * off); return y > 0.02 || y < -0.02 ? y + 0.018 : 0.018; };
      quad(ax, az, bx, bz, off, w, up(ax, az, sa), c, up(bx, bz, sa + l));
    };
    const W = hi - lo, mid = (hi + lo) / 2;
    if (W < 2.6) return;
    if (!e.oneway) {
      paint(mid - 0.14, 0.06, YELLOW);
      paint(mid + 0.14, 0.06, YELLOW);
      // the lanes the traffic drives in (lanes.js); expressways and the Outer Drive have more than it uses
      for (const side of [-1, 1]) { // +1: the right of the edge, going with its points
        const known = side > 0 ? e.lanes & 15 : e.lanes >> 4;
        const lanes = e.cls <= 1 && !known ? Math.floor(W / 2 / 3.1) : Math.min(lanesPerWay(e, side < 0), Math.max(1, Math.floor(W / 5)));
        if (dash) for (let k = 1; k < lanes; k++) paint(mid + side * k * W / 2 / lanes, 0.06, WHITE);
      }
    } else {
      const lanes = e.cls <= 1 && !(e.lanes & 15) ? Math.max(1, Math.round(W / 3.4)) : Math.min(lanesPerWay(e), Math.max(1, Math.floor(W / 2.5)));
      if (dash) for (let k = 1; k < lanes; k++) paint(lo + k * W / lanes, 0.06, WHITE);
      // yellow only on the left edge, and never where lanes going the same way lie beyond it
      const beyond = lo - 0.9, left = inside(mx + rx * beyond, mz + rz * beyond, sameWay, 0);
      if ((e.cls <= 1 || near.some((n) => !n.same)) && !gore && !left) paint(lo + 0.18, 0.06, YELLOW);
      else if (e.cls <= 1 && gore) paint(lo + 0.18, 0.07, WHITE);
      if (e.cls <= 1) paint(hi - 0.4, 0.07, WHITE);
    }
  };
  for (const i of roads.edgeTiles[ti]) {
    const e = edges[i];
    if (e.cls > 6 || (roads.owner[e.a] >= 0 && roads.owner[e.a] === roads.owner[e.b])) continue;
    // side streets (residential and below) carry no lane paint; downtown keeps it as it was
    if (e.cls >= RESIDENTIAL) {
      const k = (e.pts.length >> 2) << 1;
      if (Math.abs(e.pts[k]) > 1792 || Math.abs(e.pts[k + 1]) > 2560) continue;
    }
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
          piece(i, e, ax + dx * (a - s) / l, az + dz * (a - s) / l, ax + dx * (end - s) / l, az + dz * (end - s) / l, ((Math.floor(um / 3) % 3) + 3) % 3 === 0, a);
          a = end;
        }
      }
      s += l;
    }
  }
  // zebra crossings and stop lines, one set per approach of a real intersection
  for (const c of roads.crossings) {
    if (c.ti !== ti) continue;
    // on a raised junction the paint lies on the deck: the height of the road under each point, near the node's own
    const lay = (x0, z0, x1, z1, half, y) => {
      if (!decks || c.up < 0.05) return quad(x0, z0, x1, z1, 0, half, y, WHITE);
      const h = (x, z) => {
        let best = c.up, d = Infinity;
        for (const g of decks.near(x, z)) {
          const u = Math.max(0, Math.min(g.l, (x - g.ax) * g.tx + (z - g.az) * g.tz)), a = Math.hypot(x - g.ax - g.tx * u, z - g.az - g.tz * u) - g.e.w / 2;
          if (a >= d) continue;
          const v = decks.surface(g.e, g.s0 + u, x, z);
          if (Math.abs(v - c.up) < 2.2) { d = a; best = v; }
        }
        return best + y + 0.008;
      };
      quad(x0, z0, x1, z1, 0, half, h(x0, z0), WHITE, h(x1, z1));
    };
    for (let o = c.lo + 0.6; o < c.hi - 0.4; o += 1.2) {
      const [x0, z0] = c.along(c.D, o), [x1, z1] = c.along(c.D + 2.8, o);
      if (c.up > 0.3 || (roads.onRoad(x0, z0) && roads.onRoad(x1, z1))) lay(x0, z0, x1, z1, 0.3, 0.013);
    }
    for (let k = 0; k < c.stops.length; k += 2) {
      const [x0, z0] = c.along(c.D + 4.4, c.stops[k]), [x1, z1] = c.along(c.D + 4.4, c.stops[k + 1]);
      if (c.up > 0.3 || roads.onRoad((x0 + x1) / 2, (z0 + z1) / 2)) lay(x0, z0, x1, z1, 0.22, 0.013);
    }
  }
  // rails, ties and ballast along the tracks (tracks.js)
  meshTracks(m, city.tiles[ti], city.freight, roads.onRoad, city.xings, S.track);
  return m.arrays(ox, oz);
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
export function streetSigns(city, roads, names, ids, own = () => true) {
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
  const inBuilding = (x, z, y) => cellsOf(city.tiles[roads.tileOf(x, z)].buildings).get(cellKey(x, z))?.some((b) => b.lo < y && b.hi > y && inRing(b.ring, x, z)) ?? false;
  let base = 0; // the height of the junction being signed
  const push = (x, y, z, yaw, w, h, d, l) => boxes.push(x, y + base, z, yaw, w, h, d, l);
  const raised = (n) => (city.graph.ny?.[n] > 0.3 ? city.graph.ny[n] : 0);

  // a street-name blade of height h centred on (x, y, z), running along (ux, uz)
  const blade = (x, y, z, ux, uz, h, street, at, depth) => {
    const ns = Math.abs(street.dz) > Math.abs(street.dx);
    const wName = h * 4.4, wNum = h;
    // always read with the name to the left of the number from the south or the east
    if (ux < -0.5 || (Math.abs(ux) <= 0.5 && uz > 0)) { ux = -ux; uz = -uz; }
    const yaw = Math.atan2(-uz, ux);
    const a = -wNum / 2, b = wName / 2;
    // neither plate inside a wall or a pier: slide along the blade, or leave it out
    const o = [0, 0.4, -0.4, 0.8, -0.8].find((o) => [a, o ? 0 : a, b].every((k) => !inBuilding(x + ux * (k + o), z + uz * (k + o), y)));
    if (o === undefined) return;
    x += ux * o; z += uz * o;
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
    base = raised(roads.clusters[m.cluster].nodes[0]);
    const c = roads.clusters[m.cluster], list = streets[m.cluster];
    if (!own(c.cx, c.cz)) continue;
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
  roads.clusters.forEach((c, k) => own(c.cx, c.cz) && report.push({ x: c.cx, z: c.cz, signal: true, names: streets[k].map((s) => short[s.id]) }));

  // other corners of named streets get their own post
  base = 0;
  const done = roads.clusters.map((c) => [c.cx, c.cz, c.R + 25]);
  for (let n = 0; n < nx.length; n++) {
    if (roads.owner[n] >= 0 || roads.at[n].length < 3 || !own(nx[n], nz[n])) continue;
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
        if (raised(n) ? !deckModel(city).covered(null, x, z, raised(n)) : roads.onWalk(x, z)) { spot = [x, z]; break; }
      }
    }
    if (!spot) continue;
    done.push([nx[n], nz[n], 40]);
    base = raised(n);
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

// ---------------------------------------------------------------- road signs
const PARK_SPEED = 20;
/**
 * STOP, ONE WAY, DO NOT ENTER and SPEED LIMIT for one tile. cards: x, y, z, yaw, width, height, face
 * (stops.js ROAD); posts: x, z, height. A card's front looks back at the driver it is for, on the right of the road.
 * taken: flat x, z of posts that already stand.
 */
export function roadSigns(t, city, roads, names, ids, own, taken = []) {
  const { nx, nz, edges } = city.graph;
  const stops = stopSigns(city.graph);
  const cards = [], posts = [];
  // bucketed lookups: thousands of spots are tried
  const around = surroundings(t, city);
  const pavement = insideOf(nearPolys(city.tiles.flatMap((o) => [...o.layers[1], ...o.layers[2]]), t, 48), t.z0 - 48, t.z1 + 48);
  const FIVE = [[0, 0], [0.3, 0], [-0.3, 0], [0, 0.3], [0, -0.3]];
  const onRoad = (x, z) => FIVE.some(([a, b]) => around.road(x + a, z + b));
  // at the post's foot and up where the card hangs (a stair can rise over an open foot)
  const walled = (x, z) => FIVE.some(([a, b]) => {
    const px = x + a * 0.5, pz = z + b * 0.5;
    return around.at(px, pz).some((o) => ((o.lo < 1 && o.hi > 1) || (o.lo < 2.2 && o.hi > 2.2) || (o.lo < 2.7 && o.hi > 2.7)) && inRing(o.ring, px, pz));
  });
  const onWalk = (x, z) => FIVE.every(([a, b]) => !around.road(x + a, z + b) && pavement(x + a, z + b));
  const crossing = (x, z) => roads.crossings.some((c) => {
    const d = (x - c.cx) * c.dx + (z - c.cz) * c.dz, lat = (z - c.cz) * c.dx - (x - c.cx) * c.dz;
    return d > c.D - 0.5 && d < c.D + 3.3 && lat > c.lo - 1 && lat < c.hi + 1;
  });
  const near = (x, z, list, step, r) => {
    for (let i = 0; i < list.length; i += step) if (Math.abs(list[i] - x) < r && Math.abs(list[i + 1] - z) < r) return true;
    return false;
  };
  const clear = (x, z) => !near(x, z, taken, 2, 0.8) && !near(x, z, posts, 3, 0.8);
  const bases = []; // the height each post stands on
  const post = (x, z, h, base = 0) => { posts.push(x, z, h); bases.push(base); };
  // face a card towards traffic travelling (tx, tz), just in front of its post
  const card = (x, z, tx, tz, y, w, h, face) => cards.push(x - tx * 0.06, y, z - tz * 0.06, Math.atan2(-tx, -tz), w, h, face);
  const decks = deckModel(city);
  // a spot on the pavement right of an approach: s metres back from the node, along edge i; on a deck, on its edge
  const beside = (e, end, s0, away) => {
    for (const back of [0, 1.2, 2.4, 3.6, 5]) {
      const s = s0 + back;
      if (s > e.len - 1) break;
      const q = sample(e.pts, end ? e.len - s : s);
      // travel: towards the node (away: from it, the wrong way into a one-way street)
      const k = (end ? 1 : -1) * (away ? -1 : 1), tx = q[2] * k, tz = q[3] * k;
      const y = heightAt(e, end ? e.len - s : s), up = y > 0.3;
      for (const out of y < -0.3 ? [] : up ? [0.15] : [0.6, 1.2, 2.2]) { // none down in a dip
        const x = q[0] - tz * (e.w / 2 + out), z = q[1] + tx * (e.w / 2 + out);
        const ok = up ? !decks.covered(e, x, z, y, 0.1) : onWalk(x, z) && !walled(x, z) && !crossing(x, z) && !decks?.blocks(x, z, 3.2, 0);
        if (ok && clear(x, z)) return { x, z, tx, tz, base: up ? y : 0 };
      }
    }
    return null;
  };
  // the other carriageway of a divided road: same name, the other way, close by
  const divided = (i) => {
    const e = edges[i], m = sample(e.pts, e.len / 2);
    return edges.some((o, j) => {
      if (j === i || !o || !o.oneway || ids[j] !== ids[i] || (ids[i] < 0 && o.cls !== e.cls)) return false;
      const q = sample(o.pts, o.len / 2);
      if (q[2] * m[2] + q[3] * m[3] > -0.7) return false;
      const p = o.pts;
      for (let k = 0; k + 3 < p.length; k += 2) {
        const dx = p[k + 2] - p[k], dz = p[k + 3] - p[k + 1], l2 = dx * dx + dz * dz || 1;
        const u = Math.max(0, Math.min(1, ((m[0] - p[k]) * dx + (m[1] - p[k + 1]) * dz) / l2));
        if (Math.hypot(m[0] - p[k] - dx * u, m[1] - p[k + 1] - dz * u) < 40) return true;
      }
      return false;
    });
  };
  // how far back from a node the crossing roads reach, for an arm pointing (ux, uz)
  const setback = (n, i, ux, uz) => {
    let D = 2;
    for (const [j, end] of roads.at[n]) {
      if (j === i) continue;
      const [ex, ez] = armDir(edges[j], end), sin = Math.abs(ex * uz - ez * ux);
      if (sin > 0.4) D = Math.max(D, edges[j].w / 2 / Math.max(0.75, sin));
    }
    return D + 1.6;
  };

  for (let n = 0; n < nx.length; n++) {
    if (!own(nx[n], nz[n]) || roads.at[n].length < 3 ) continue;
    const arms = roads.at[n].map(([i, end]) => ({ i, end, e: edges[i], dir: armDir(edges[i], end) }));
    if (arms.some((a) => a.e.cls === 0)) continue;
    const internal = (a) => a.e.len < 18 && roads.at[a.end ? a.e.a : a.e.b].length >= 3;
    // one-way streets through here
    const ways = arms.filter((a) => a.e.oneway && !internal(a) && !divided(a.i)).map((a) => {
      const k = a.end ? -1 : 1; // direction of travel on it
      return { i: a.i, ux: a.dir[0] * k, uz: a.dir[1] * k };
    });
    for (const a of arms) {
      if (internal(a)) continue;
      const incoming = !a.e.oneway || a.end === 1;
      if (incoming) {
        const stop = stops.at(a.i * 2 + (a.end ? 0 : 1));
        // the one-way street this driver is about to meet
        const way = ways.find((w) => Math.abs(w.ux * a.dir[0] + w.uz * a.dir[1]) < 0.7);
        if (stop || way) {
          const p = beside(a.e, a.end, setback(n, a.i, a.dir[0], a.dir[1]), false);
          if (p) {
            post(p.x, p.z, way ? 3.15 : 2.6, p.base);
            if (stop) card(p.x, p.z, p.tx, p.tz, p.base + 2.4, 0.75, 0.75, ROAD.stop);
            if (stop === ALL_WAY) card(p.x, p.z, p.tx, p.tz, p.base + 1.9, 0.5, 0.2, ROAD.allWay);
            if (way) card(p.x, p.z, p.tx, p.tz, p.base + 3.0, 0.9, 0.3, way.ux * -p.tz + way.uz * p.tx > 0 ? ROAD.oneRight : ROAD.oneLeft);
          }
        }
      }
      // a one-way street arriving here: nobody may drive into it from this end
      if (a.e.oneway && a.end === 1 && a.e.cls > 0 && a.e.len >= 15 && !divided(a.i)) {
        const p = beside(a.e, a.end, setback(n, a.i, a.dir[0], a.dir[1]), true);
        if (!p) continue;
        post(p.x, p.z, 2.4, p.base);
        card(p.x, p.z, p.tx, p.tz, p.base + 2.2, 0.75, 0.75, ROAD.noEntry);
      }
    }
  }

  // speed limits where a road crosses every 400 m line of the grid (800 on expressways), both ways
  const park = parkland(t, city);
  edges.forEach((e, i) => {
    if (!e) return;
    let speed = [55, 35, 30, 30, 30, 0, 0, 0][e.cls];
    if (e.cls === 1 && /Lake Shore|DuSable/.test(names[ids[i]] || '')) speed = 45;
    const first = sample(e.pts, 0), last = sample(e.pts, e.len);
    const axis = Math.abs(last[0] - first[0]) > Math.abs(last[1] - first[1]) ? 0 : 1;
    const step = e.cls === 0 ? 800 : 400, p = e.pts;
    let s = 0;
    for (let k = 0; k + 3 < p.length; k += 2) {
      const l = Math.hypot(p[k + 2] - p[k], p[k + 3] - p[k + 1]);
      const c0 = p[k + axis], c1 = p[k + 2 + axis], line = Math.floor(Math.max(c0, c1) / step) * step;
      if (line > Math.min(c0, c1)) {
        const u = (line - c0) / (c1 - c0), x = p[k] + (p[k + 2] - p[k]) * u, z = p[k + 1] + (p[k + 3] - p[k + 1]) * u;
        if (own(x, z)) {
          const tx = (p[k + 2] - p[k]) / l, tz = (p[k + 3] - p[k + 1]) / l;
          const y = heightAt(e, s + l * u), deck = y > 0.3;
          let limit = speed;
          // a side street along a park (lawns are not deep enough to count)
          if (!limit && e.cls === 5 && e.len > 60) {
            const deep = (k) => [20, 45].every((g) => park(x - tz * k * (e.w / 2 + g), z + tx * k * (e.w / 2 + g)));
            if (deep(1) || deep(-1)) limit = PARK_SPEED;
          }
          if (limit && y > -0.3) for (const k2 of e.oneway ? [1] : [1, -1]) {
            const ax = tx * k2, az = tz * k2, off = e.w / 2 + (deck ? 0 : 0.8), sx = x - az * off, sz = z + ax * off;
            const ok = deck ? !deckModel(city).covered(e, sx, sz, y) : !walled(sx, sz) && (e.cls === 0 ? !onRoad(sx, sz) : onWalk(sx, sz) && !crossing(sx, sz));
            if (!ok || !clear(sx, sz)) continue;
            post(sx, sz, 2.6, deck ? y : 0);
            card(sx, sz, ax, az, (deck ? y : 0) + 2.35, 0.6, 0.75, ROAD.speed + SPEEDS.indexOf(limit));
          }
        }
      }
      s += l;
    }
  });
  // blue H signs on the ways to a hospital (baked, tools/shops_place.mjs)
  for (const s of t.hsigns ?? []) {
    if (!onWalk(s.x, s.z) || walled(s.x, s.z) || crossing(s.x, s.z) || !clear(s.x, s.z)) continue;
    post(s.x, s.z, 2.9);
    card(s.x, s.z, s.tx, s.tz, 2.55, 0.8, 0.8, ROAD.hospital);
  }
  return { cards: new Float32Array(cards), posts, bases };
}

// ---------------------------------------------------------------- street lamps and trees
const downtown = (x, z) => x > -1500 && x < 900 && z > -2000 && z < 2600;
/**
 * Lamps, trash cans, benches and trees of one tile. posts: [x, z] of things already standing (signals, utility
 * poles, signs); spots: flat x, z of station stairs and subway entrances. cans: x, z, kind (1 the downtown mesh
 * can); benches: x, z, yaw (the sitter looks along (-sin yaw, -cos yaw)). spots null: no cans or benches.
 */
export function placeProps(t, city, roads, posts = [], spots = []) {
  const trees = [];
  const own = (x, z) => x >= t.x0 && x < t.x1 && z >= t.z0 && z < t.z1;
  const seed = Math.imul(t.x0 | 0, 83492791) ^ Math.imul(t.z0 | 0, 2971215073);
  const rnd = rand(seed), rnd2 = rand(seed ^ 0x5bd1e995);
  const lamps = [];
  const ti = t.tz * city.NX + t.tx;
  const around = surroundings(t, city), walk = insideOf([...t.layers[1], ...t.layers[2]], t.z0 - 24, t.z1 + 24);
  // what already stands, by 4 m cell, so nothing shares a spot
  const taken = new Map();
  const occupy = (x, z, r) => {
    const k = Math.floor(x / 4) * 65536 + Math.floor(z / 4);
    let list = taken.get(k);
    if (!list) taken.set(k, list = []);
    list.push(x, z, r);
  };
  const vacant = (x, z, r) => {
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const L = taken.get((Math.floor(x / 4) + dx) * 65536 + Math.floor(z / 4) + dz);
      if (L) for (let i = 0; i < L.length; i += 3) if (Math.hypot(L[i] - x, L[i + 1] - z) < r + L[i + 2]) return false;
    }
    return true;
  };
  for (const [x, z] of posts) occupy(x, z, 0.4);
  const decks = deckModel(city), raised = (e, s) => !!e.lv && heightAt(e, s) > 0.3;
  // a tree shrinks until its crown clears the facades, or is left out
  const tree = (x, z, scale, spin) => {
    if ([[0, 0], [0.25, 0], [-0.25, 0], [0, 0.25], [0, -0.25]].some(([a, b]) => around.road(x + a, z + b)) || atCrossing(x, z) || !vacant(x, z, 0.8)) return;
    scale = Math.min(scale, around.clear(x, z) / (1.9 * 0.75));
    if (scale < 0.45 || around.deck(x, z, 1.9 * scale) || decks?.blocks(x, z, 5.5 * scale, 1.9 * scale)) return;
    trees.push(x, z, scale, spin);
    occupy(x, z, 0.8);
  };
  let houses = 0;
  for (const b of t.buildings) if (b.style === HOUSE) houses++;
  const free = (x, z) => x >= t.x0 && x < t.x1 && z >= t.z0 && z < t.z1 && !around.road(x, z) && walk(x, z);
  for (const i of roads.edgeTiles[ti]) {
    const e = city.graph.edges[i];
    if (e.cls === 0 && e.oneway) continue;
    const m = e.pts.length >> 2 << 1;
    let side = (Math.round(e.pts[m]) + Math.round(e.pts[m + 1])) & 1 ? 1 : -1;
    for (let s = roads.trim(e, 0, i) + 8; s < e.len - roads.trim(e, 1, i) - 4; s += 28, side = -side) {
      if (raised(e, s) || (e.lv && heightAt(e, s) < -0.3)) continue; // on a deck: its lamps are there (decks.js); in a dip: none
      const [x, z, dx, dz] = sample(e.pts, s);
      const off = e.w / 2 + 0.7, px = -dz * side, pz = dx * side;
      const lx = x + px * off, lz = z + pz * off;
      // lamps stand on pavement, never on another road, in a wall or through the L
      if (!free(lx, lz) || [[0.2, 0], [-0.2, 0], [0, 0.2], [0, -0.2]].some(([a, b]) => around.road(lx + a, lz + b) || around.filled(lx + a, lz + b, 1, null)) || !vacant(lx, lz, 0.4) || around.filled(lx, lz, 1, null) || around.filled(lx - px * 1.45, lz - pz * 1.45, 6.25, null)) continue;
      if (around.deck(lx, lz, 0.2) || around.deck(lx - px * 1.45, lz - pz * 1.45, 0.3)) continue;
      if (decks?.blocks(lx, lz, 6.4) || decks?.blocks(lx - px * 1.45, lz - pz * 1.45, 6.4)) continue;
      lamps.push(lx, lz, Math.atan2(px, pz)); // arm points back to the road
      occupy(lx, lz, 0.4);
    }
  }
  // trash cans and benches: on the pavement, clear of the kerb, walls, crossings and each other
  const cans = [], benches = [];
  const grass = insideOf(t.layers[2], t.z0 - 24, t.z1 + 24), park = spots && parkland(t, city);
  const atCrossing = (x, z) => roads.crossings.some((c) => {
    const d = (x - c.cx) * c.dx + (z - c.cz) * c.dz, lat = (z - c.cz) * c.dx - (x - c.cx) * c.dz;
    return d > c.D - 1 && d < c.D + 3.8 && lat > c.lo - 2.5 && lat < c.hi + 2.5;
  });
  const fits = (x, z, r) => free(x, z) && !decks?.blocks(x, z, 2.5) && !atCrossing(x, z) && vacant(x, z, r) && around.clear(x, z) > r + 0.1
    && [[r, 0], [-r, 0], [0, r], [0, -r]].every(([a, b]) => !around.road(x + a, z + b) && walk(x + a, z + b));
  const can = (x, z) => {
    if (!fits(x, z, 0.35)) return false;
    cans.push(x, z, downtown(x, z) ? 1 : 0);
    occupy(x, z, 0.35);
    return true;
  };
  // (fx, fz): where the sitter looks; room: clear pavement wanted in front
  const bench = (x, z, fx, fz, room = 1.2) => {
    const ax = -fz, az = fx;
    if (![-0.75, 0, 0.75].every((k) => fits(x + ax * k, z + az * k, 0.32))) return false;
    const qx = x + fx * room, qz = z + fz * room;
    if (room && (around.road(qx, qz) || around.filled(qx, qz, 1, null))) return false;
    benches.push(x, z, Math.atan2(-fx, -fz));
    for (const k of [-0.6, 0, 0.6]) occupy(x + ax * k, z + az * k, 0.4);
    return true;
  };
  const ring = (x, z, radii, place) => {
    for (const r of radii) for (let a = 0; a < 8; a++) if (place(x + Math.cos(a * 0.785) * r, z + Math.sin(a * 0.785) * r)) return;
  };
  for (const m of spots ? roads.mounts : []) if (own(m.x, m.z)) ring(m.x, m.z, [1.2, 1.8, 2.6], can);
  for (let i = 0; i < spots?.length; i += 2) if (own(spots[i], spots[i + 1])) ring(spots[i], spots[i + 1], [1.7, 2.6, 3.6], can);
  for (const i of spots ? roads.edgeTiles[ti] : []) {
    const e = city.graph.edges[i];
    if (e.cls === 0) continue;
    const busy = e.cls <= 4;
    let side = 1;
    for (let s = roads.trim(e, 0, i) + 3; s < e.len - roads.trim(e, 1, i) - 2; s += 9, side = -side) {
      if (raised(e, s)) continue;
      const [x, z, dx, dz] = sample(e.pts, s);
      const h = Math.abs(Math.imul(Math.round(x), 73856093) ^ Math.imul(Math.round(z), 19349663)) % 1000;
      const px = -dz * side, pz = dx * side, at = (off) => [x + px * off, z + pz * off];
      const dense = downtown(x, z), w = e.w / 2;
      if (grass(...at(w + 3)) && park(...at(w + 25))) {
        if (h < 200 && bench(...at(w + 2.4), px, pz, 1)) continue; // a park: looking into it
      } else if (busy && h < (dense ? 130 : 80) && bench(...at(w + 0.8), px, pz)) continue;
      if (busy && h >= 200 && h < (dense ? 440 : 330)) can(...at(w + 0.65));
      else if (!busy && s < roads.trim(e, 0, i) + 6 && h < (dense ? 700 : 250)) can(...at(w + 0.65));
    }
  }
  // inside the parks, away from the roads
  for (let cx = t.x0 + 20; spots && cx < t.x1; cx += 40) for (let cz = t.z0 + 20; cz < t.z1; cz += 40) {
    const x = cx + (rnd2() - 0.5) * 24, z = cz + (rnd2() - 0.5) * 24, a = rnd2() * 6.283;
    if (!park(x, z) || ![[9, 0], [-9, 0], [0, 9], [0, -9]].every(([p, q]) => grass(x + p, z + q))) continue;
    if (bench(x, z, Math.cos(a), Math.sin(a), 0) && rnd2() < 0.4) ring(x, z, [1.8], can);
  }
  // mapped trees in parks and cemeteries wait, to be full-grown with the rest (parks.js)
  const green = ground(t, park || parkland(t, city)), mapped = [];
  for (let i = 0; i < t.trees.length; i += 2) {
    const x = t.trees[i], z = t.trees[i + 1], scale = 0.75 + rnd() * 0.55, spin = rnd();
    if (grown(green, x, z)) mapped.push(x, z, scale, spin);
    else tree(x, z, scale, spin);
  }
  // parkway trees along residential streets
  if (houses >= 25) for (const i of roads.edgeTiles[ti]) {
    const e = city.graph.edges[i];
    if (e.cls < 4) continue;
    for (let s = roads.trim(e, 0, i) + 6; s < e.len - roads.trim(e, 1, i) - 4; s += 11) {
      if (raised(e, s)) continue;
      const [x, z, dx, dz] = sample(e.pts, s);
      for (const k of [-1, 1]) {
        const off = e.w / 2 + 1.3, tx = x - dz * k * off + dx * (rnd() - 0.5) * 3, tz = z + dx * k * off + dz * (rnd() - 0.5) * 3;
        if (rnd() < 0.75 && free(tx, tz)) tree(tx, tz, 0.8 + rnd() * 0.5, rnd());
      }
    }
  }
  // park trees: after everything else, so nothing generated crowds a street tree, a bench or a sign
  for (let i = 0; i < spots?.length; i += 2) occupy(spots[i], spots[i + 1], 2);
  const standing = posts.flat();
  for (let i = 0; i < lamps.length; i += 3) standing.push(lamps[i], lamps[i + 1]);
  parkTrees(t, green, {
    around, vacant, onBorder, mapped, posts: standing, small: tree,
    add: (x, z, scale, spin) => { trees.push(x, z, scale, spin); occupy(x, z, 0.8); },
  });
  return { trees: new Float32Array(trees), lamps: new Float32Array(lamps), cans: new Float32Array(cans), benches: new Float32Array(benches) };
}

// ---------------------------------------------------------------- far ring
export function meshFar(city, ox = 0, oz = 0) {
  const m = new Mesh();
  // home = tile of the building a vertex belongs to; the land never hides
  const home = [];
  const mark = (x, z) => { while (home.length < m.count * 2) home.push(x, z); };
  const rnd = rand(9);
  const LAND = -0.6; // under the streamed ground, above the water
  for (const p of city.farLand) {
    const { coords, holes } = concat(p);
    m.flat(coords, holes, LAND, 1, 128, 134, 108, S.walk, null);
    for (const r of p) {
      const n = r.length / 2;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, ax = r[i * 2], az = r[i * 2 + 1], bx = r[j * 2], bz = r[j * 2 + 1];
        m.wall(ax, az, bx, bz, -6, LAND, 0, 0, 0, 0, 150, 140, 122, S.stone);
        m.wall(bx, bz, ax, az, -6, LAND, 0, 0, 0, 0, 150, 140, 122, S.stone);
      }
    }
  }
  for (const p of city.parks || []) {
    const { coords, holes } = concat(p);
    m.flat(coords, holes, LAND + 0.05, 1, 104, 142, 66, S.grass, null);
  }
  // major roads and rail lines as flat strips
  for (const [list, y, colour, width] of [[city.roads || [], LAND + 0.1, [96, 92, 88], [28, 24, 18, 14]], [city.rails || [], LAND + 0.15, [116, 108, 100], [8, 8]]]) {
    for (const { cls, pts } of list) for (let i = 0; i + 3 < pts.length; i += 2) {
      const ax = pts[i], az = pts[i + 1], bx = pts[i + 2], bz = pts[i + 3], l = Math.hypot(bx - ax, bz - az);
      if (l < 1) continue;
      const w = (width[cls] || 14) / 2, px = -(bz - az) / l * w, pz = (bx - ax) / l * w;
      m.tri([ax - px, y, az - pz], [bx - px, y, bz - pz], [bx + px, y, bz + pz], ...colour, S.asphalt);
      m.tri([ax - px, y, az - pz], [bx + px, y, bz + pz], [ax + px, y, az + pz], ...colour, S.asphalt);
    }
  }
  mark(9999, 9999);
  // far rings come with unspecified winding
  const far = city.farBuildings.map((b) => {
    if (ringArea(b.ring) >= 0) return { ...b };
    const ring = new Float32Array(b.ring.length);
    for (let i = 0; i < ring.length; i += 2) { ring[i] = b.ring[ring.length - 2 - i]; ring[i + 1] = b.ring[ring.length - 1 - i]; }
    return { ...b, ring };
  });
  setRoofs(far);
  for (const b of separate(far, [far])) {
    const { ring } = b;
    building(m, NO_COL, b, rnd, false);
    let x = 0, z = 0;
    for (let i = 0; i < ring.length; i += 2) { x += ring[i]; z += ring[i + 1]; }
    mark(Math.floor(x * 2 / ring.length / 512), Math.floor(z * 2 / ring.length / 512));
  }
  return { ...m.arrays(ox, oz), home: new Float32Array(home) };
}

// ---------------------------------------------------------------- worker entry
/** A map file (the gzipped data as base64, then optional extras) to the raw bytes. Takes the text or the parsed array. */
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

const buffers = (o, list = []) => {
  for (const k in o) {
    const v = o[k];
    if (ArrayBuffer.isView(v)) list.push(v.buffer);
    else if (v && typeof v === 'object') buffers(v, list);
  }
  return list;
};

// The streaming worker: {type: 'init', base}, then {type: 'region'|'tile'|'far', ...} jobs, answered in order.
const CACHE = 24; // region files kept decoded
let source = null, spots = [], places = null; // places(rx, rz) -> Promise
const cache = new Map(); // key -> promise of a region, oldest first

function region(rx, rz) {
  const key = regionKey(rx, rz);
  let p = cache.get(key);
  if (p) cache.delete(key);
  else {
    p = source.get(rx, rz);
    p.catch(() => cache.delete(key));
  }
  cache.set(key, p);
  if (cache.size > CACHE) cache.delete(cache.keys().next().value);
  return p;
}

async function handle(msg) {
  const t0 = performance.now();
  if (msg.type === 'init') {
    spots = msg.spots ?? [];
    setTracks(msg.tracks?.lines, msg.tracks?.platforms);
    source = await openSource(msg.base);
    places = source.places;
    const has = [];
    for (let rz = Math.floor(source.bounds.z0 / 2048); rz * 2048 < source.bounds.z1; rz++) {
      for (let rx = Math.floor(source.bounds.x0 / 2048); rx * 2048 < source.bounds.x1; rx++) if (source.has(rx, rz)) has.push(regionKey(rx, rz));
    }
    self.postMessage({ type: 'index', bounds: source.bounds, regions: has, ms: performance.now() - t0 });
  } else if (msg.type === 'region') {
    const r = await region(msg.rx, msg.rz);
    const data = regionJob(r);
    const out = { type: 'region', key: regionKey(msg.rx, msg.rz), data };
    // the source keeps its own arrays; only the fresh copies move
    self.postMessage(out, buffers({ ...data, lLines: null }));
  } else if (msg.type === 'tile') {
    const wanted = regionsFor(msg.tx, msg.tz);
    const loaded = await Promise.all(wanted.map(([rx, rz]) => region(rx, rz)));
    const regions = new Map();
    loaded.forEach((r) => r && regions.set(regionKey(r.rx, r.rz), r));
    const t1 = performance.now();
    // not for the tiles the first frame waits for: those are asked for again
    const shops = msg.bare ? null : await places(msg.tx >> 2, msg.tz >> 2);
    const data = tileJob(regions, msg.tx, msg.tz, msg.lod, spots, msg.bare, msg.avoid, shops);
    self.postMessage({ type: 'tile', key: msg.key, data, ms: performance.now() - t1 }, buffers(data));
  } else if (msg.type === 'far') {
    const far = await source.far();
    const chunks = far ? farJob(far) : [];
    self.postMessage({ type: 'far', chunks }, buffers(chunks));
  }
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  let chain = Promise.resolve();
  self.onmessage = (e) => {
    const msg = e.data;
    if (!msg?.type) return; // hud.js runs its own jobs on the functions above
    chain = chain.then(() => handle(msg)).catch((err) => {
      self.postMessage({ type: 'error', job: msg, message: String(err && err.stack || err) });
    });
  };
}
