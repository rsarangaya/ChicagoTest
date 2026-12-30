// The businesses of one tile, as tools/bake_shops.mjs stored them in public/city/p_<rx>_<rz>.json:
// signs, the shapes of forecourts, canopies and lots, the buildings put up for them, and ground to leave free.
// Lengths are whole centimetres from the tile's corner, angles millionths of a radian.
import { cleared, clearedRing, unsigned } from './sites.js';
export const SIGN = 8, BUILDING = 10, RECT = 8;
const HUNG = 0.5; // m from a wall within which a sign hangs on it
export const LANE_KEEP = 2.4; // m to each side of a drive-through lane where no tree, bench or can is put
export const BOX = 0, QUAD = 1, LOT = 2;
// what is done to a mapped building (8 numbers: its first corner x, z, what, colour, height, 3 spare)
export const EDIT = 5, DROP = 0, FRONT = 1, WARD = 2;

/** The mapped buildings of a tile with the baked changes: canopies taken out, stores given a plain front,
 * hospitals without shop windows and, where they looked like flats or houses, with an office wall. */
export function editBuildings(buildings, edits) {
  const out = [];
  for (const b of buildings) {
    const e = edits.find((e) => Math.abs(e.x - b.ring[0]) < 0.02 && Math.abs(e.z - b.ring[1]) < 0.02);
    if (!e) out.push(b);
    else if (e.what === WARD) out.push({ ...b, style: WARD_STYLE(b.style), ward: true, apex: 0 });
    else if (e.what === FRONT) out.push({ ...b, hi: e.hi, apex: 0, front: e.colour });
  }
  return out;
}
const CM = 0.01, A = 1e-6;
export const TWO_LINES = 22; // a hospital's name longer than this (characters) is written on two lines
export const WARD_STYLE = (style) => (style === 1 || style === 6 || style === 7 ? 4 : style);

/**
 * file: a region's data or null. t: the tile. At lod 1 only what goes into the mesh is wanted: buildings and shapes.
 * Returns null, or {items, labels, keep, added, edits, site} for tileJob.
 */
export function decodeShops(file, t, lod) {
  // by the tile's corner: the t.tx that tileJob works with is local
  const tile = file?.T?.[`${((t.x0 / 512) % 4 + 4) % 4},${((t.z0 / 512) % 4 + 4) % 4}`];
  if (!tile) return null;
  const x0 = t.x0, z0 = t.z0, colour = file.c;
  const added = [];
  const b = tile.b ?? [];
  for (let o = 0; o < b.length; o += BUILDING) {
    const ring = new Float32Array(8), [r, g, bl] = colour[b[o + 8]];
    for (let i = 0; i < 8; i++) ring[i] = (i & 1 ? z0 : x0) + b[o + i] * CM;
    added.push({ lo: 0, hi: b[o + 9] * CM, apex: 0, r, g, b: bl, style: 1, ring });
  }
  // nothing of a business stays where a landmark has taken the ground (sites.js)
  const site = shapes(tile.q ?? [], x0, z0, colour).filter((q) => !cleared(...(q.quad ? q.quad[0] : q.lot ?? [q.x, q.z])));
  const edits = [], f = tile.f ?? [];
  for (let o = 0; o < f.length; o += EDIT) edits.push({ x: x0 + f[o] * CM, z: z0 + f[o + 1] * CM, what: f[o + 2], colour: colour[f[o + 3]], hi: f[o + 4] * CM });
  if (lod > 0) return { added, edits, site };
  // signs: none on a landmark's ground, and none left hanging where the building that carried it was replaced
  const gone = (t.buildings ?? []).filter((b) => clearedRing(b.ring));
  const hung = (x, z) => unsigned(x, z) || gone.some((b) => near(b.ring, x, z, HUNG));
  const s = (tile.s ?? []).slice();
  let kept = 0;
  for (let o = 0; o < s.length; o += SIGN) {
    if (hung(x0 + s[o] * CM, z0 + s[o + 2] * CM)) continue;
    for (let i = 0; i < SIGN; i++) s[kept + i] = s[o + i];
    kept += SIGN;
  }
  const items = new Float32Array(kept);
  for (let o = 0; o < kept; o += SIGN) {
    items[o] = x0 + s[o] * CM;
    items[o + 1] = s[o + 1] * CM;
    items[o + 2] = z0 + s[o + 2] * CM;
    items[o + 3] = s[o + 3] * A;
    for (let i = 4; i < 7; i++) items[o + i] = s[o + i] * CM;
    items[o + 7] = s[o + 7];
  }
  const keep = [], rects = tile.r ?? [];
  for (let o = 0; o < rects.length; o += RECT) {
    // x, z of the middle of the front edge, the way it runs, which side of that is back, width, depth, apron in front
    const x = x0 + rects[o] * CM, z = z0 + rects[o + 1] * CM, angle = rects[o + 2] * A, side = rects[o + 3];
    const ux = Math.cos(angle), uz = Math.sin(angle), W = rects[o + 4] * CM, D = rects[o + 5] * CM, front = rects[o + 6] * CM;
    for (let a = -W / 2; a <= W / 2 + 0.01; a += 1.1) {
      for (let back = -front; back <= D; back += 1.1) keep.push(x + ux * a - uz * side * back, z + uz * a + ux * side * back);
    }
  }
  const p = tile.p ?? [];
  for (let i = 0; i < p.length; i += 2) keep.push(x0 + p[i] * CM, z0 + p[i + 1] * CM);
  // drive-through lanes: the two stops, the lane's middle, and ground to leave free along it
  const drives = (tile.d ?? []).map(([label, ...c]) => {
    const at = Float32Array.from(c, (v, i) => (i & 1 ? z0 : x0) + v * CM);
    // copies, not views: each is handed from the worker with its own buffer
    return { brand: tile.l[label][0], board: at.slice(0, 2), window: at.slice(2, 4), path: at.slice(4) };
  }).filter((d) => !cleared(d.board[0], d.board[1]) && !cleared(d.window[0], d.window[1]));
  for (const { path } of drives) {
    for (let i = 0; i + 3 < path.length; i += 2) {
      const dx = path[i + 2] - path[i], dz = path[i + 3] - path[i + 1], l = Math.hypot(dx, dz);
      for (let k = 0, n = Math.ceil(l / 1.2); k < n; k++) {
        for (const w of [-LANE_KEEP, 0, LANE_KEEP]) keep.push(path[i] + dx * k / n - dz / l * w, path[i + 1] + dz * k / n + dx / l * w);
      }
    }
  }
  // blue H road signs: where the post stands and the way its drivers travel
  const hsigns = [], h = tile.h ?? [];
  for (let i = 0; i < h.length; i += 3) hsigns.push({ x: x0 + h[i] * CM, z: z0 + h[i + 1] * CM, tx: Math.cos(h[i + 2] * A), tz: Math.sin(h[i + 2] * A) });
  // green exit signs (tools/exits_place.mjs): where the post stands, the way its drivers travel, the road's height
  const exits = (tile.x ?? []).map(([x, z, a, y, side, ...lines]) => ({ side, x: x0 + x * CM, z: z0 + z * CM, tx: Math.cos(a * A), tz: Math.sin(a * A), y: y * CM, lines }));
  // the other expressway signs (tools/highway_place.mjs): posts and gantries, their rows of plates from the top
  const rows = (list) => list.map(([h, cells]) => [h * CM, cells.map(([w, st, text]) => [w * CM, st, text])]);
  const ways = (tile.w ?? []).map(([x, z, a, y, b, c]) => ({
    x: x0 + x * CM, z: z0 + z * CM, tx: Math.cos(a * A), tz: Math.sin(a * A), y: y * CM,
    ...(Array.isArray(c) ? { legs: b.map((v) => v * CM), panels: c.map(([off, r]) => [off * CM, rows(r)]) } : { rows: rows(b), shift: (c ?? 0) * CM }),
  }));
  return { items, labels: tile.l ?? [], keep, added, edits, site, hsigns, exits, ways, drives };
}

// is (x, z) within d of a side of the ring (flat x, z)?
function near(ring, x, z, d) {
  for (let i = 0; i < ring.length; i += 2) {
    const j = (i + 2) % ring.length, ax = ring[i], az = ring[i + 1], bx = ring[j] - ax, bz = ring[j + 1] - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * bx + (z - az) * bz) / (bx * bx + bz * bz || 1)));
    if (Math.hypot(x - ax - bx * t, z - az - bz * t) < d) return true;
  }
  return false;
}

function shapes(q, x0, z0, colour) {
  const site = [];
  for (let o = 0; o < q.length;) {
    const type = q[o++];
    if (type === BOX) {
      const [x, z, y0, y1, hx, hz, angle, c, st, flags] = q.slice(o, o += 10);
      site.push({ x: x0 + x * CM, z: z0 + z * CM, y0: y0 * CM, y1: y1 * CM, hx: hx * CM, hz: hz * CM, ux: Math.cos(angle * A), uz: Math.sin(angle * A), c: colour[c], st, solid: (flags & 1) > 0, bottom: (flags & 2) > 0 });
    } else if (type === QUAD) {
      const quad = [];
      for (let i = 0; i < 4; i++, o += 3) quad.push([x0 + q[o] * CM, z0 + q[o + 1] * CM, q[o + 2] * CM]);
      site.push({ quad, c: colour[q[o++]], st: q[o++] });
    } else {
      const angle = q[o++] * A, lot = [];
      for (let i = 0; i < 8; i++) lot.push((i & 1 ? z0 : x0) + q[o++] * CM);
      site.push({ lot, along: { ux: Math.cos(angle), uz: Math.sin(angle) } });
    }
  }
  return site;
}
