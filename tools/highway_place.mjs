// Where each sign of tools/highway.json stands on the graph round it, and what is on it. A sign is a stack of rows of
// plates, [height, [[width, style, words], ...]], on a post beside the road or hung from a gantry across it. Posts stay
// out of every carriageway, nothing reaches into a deck, a building or the L, and no two signs share a spot.
// Styles: G green, W white, Y yellow, R red, K message board, I interstate shield, U US shield, N do not enter.
import { heightAt } from '../src/regions.js';
import { inRing } from '../src/city.worker.js';
import { on, at, toSeg } from './exits_place.mjs';

const CLEAR = 5.6; // m above the road: the underside of a gantry's plates (the law asks 5.2)
// From the edge of a carriageway to a post's middle and to a plate's edge, so that a car keeping right clips neither. A
// deck has no room past its parapet: there the post stands on top of that wall, behind where a car is stopped. Between
// the ground and a full wall (up a ramp's first metre and a half) there is neither, and no sign.
export const POST = 0.7, PLATE = 0.3, ON_WALL = 0.32, WALL_FROM = 1.5;

const shield = (n, size) => [size, n === '41' ? 'U' : 'I', n];
const shields = (rt, size) => rt.map((n) => shield(n, size));

/** The rows of a sign beside the road. */
export function rowsOf(s) {
  if (s.k === 'marker') return [[0.5, [[1.5, 'W', s.dir]]], [1.1, shields(s.rt, 1.1)]];
  if (s.k === 'name') return [[0.8, [[4.8, 'G', s.text]]]];
  if (s.k === 'speed') return [[0.45, [[1.5, 'W', 'SPEED LIMIT']]], [1.1, [[1.5, 'W', String(s.v)]]]];
  if (s.k === 'merge') return [[0.55, [[1.9, 'Y', 'MERGE ↖']]]];
  if (s.k === 'curve') return [[0.55, [[1.9, 'Y', s.right ? 'CURVE ↷' : 'CURVE ↶']]], [0.55, [[1.9, 'Y', `${s.v} MPH`]]]];
  if (s.k === 'express') return [[0.7, [[4.2, 'G', 'EXPRESS LANES']]]];
  if (s.k === 'wrong') return [[1.0, [[1.0, 'N', ' ']]], [0.5, [[1.9, 'R', 'WRONG WAY']]]];
  if (s.k === 'entrance') {
    const rows = [[0.45, [[1.5, 'G', s.dir]]], [0.9, shields(s.rt, 0.9)], [0.45, [[1.5, 'G', '↑']]]];
    if (s.text) rows.push([0.45, [[3.3, 'G', s.text]]]);
    return rows;
  }
  return [];
}

/** The panels of a gantry: [{rows, lanes}], left to right. */
function panelsOf(s, lanes) {
  if (s.k === 'board') return [{ lanes, rows: [[0.85, [[6, 'K', `${s.where}  ${s.mins} MIN`]]]] }];
  const out = lanes >= 4 ? 2 : 1;
  const panel = (t, n, exit) => {
    const rows = [];
    if (t.rt.length) rows.push([1.1, [...shields(t.rt, 1.1), [2.2, 'G', t.way]]]);
    if (t.text) rows.push([1.1, [[5, 'G', t.text]]]);
    rows.push([0.8, [[5, 'G', (exit ? (s.right ? '↘' : '↙') : '↓').repeat(1) + ('     ' + (exit ? (s.right ? '↘' : '↙') : '↓')).repeat(n - 1)]]]);
    return { lanes: n, rows };
  };
  const through = panel(s.through, Math.max(1, lanes - out), false), exit = panel(s.exit, out, true);
  return s.right ? [through, exit] : [exit, through];
}

// is anything in the way of a plate or post at (px, pz) reaching from lo to hi above a road at height y?
function open(city, px, pz, y, lo, hi, room) {
  for (const e of city.graph.edges) {
    if (!e) continue;
    const h = on(e, px, pz);
    if (h.d >= e.w / 2 + 1) continue;
    const hy = heightAt(e, h.s);
    // a carriageway at this level under what comes down to it, or a deck through the room the sign takes
    if (h.d < e.w / 2 + room && Math.abs(hy - y) < 2.5 && lo < 4.5) return false;
    if (hy > y + 1 && hy - 1.2 < y + hi) return false;
  }
  for (const t of city.tiles) for (const b of t.buildings) if (b.hi > y + 0.5 && b.lo < y + hi && inRing(b.ring, px, pz)) return false;
  for (const l of city.lLines) for (let i = 0; i + 3 < l.length; i += 2) if (toSeg(px, pz, l[i], l[i + 1], l[i + 2], l[i + 3]).d < 3) return false;
  return true;
}

// the edge the sign is for: the nearest road going its readers' way (a motorway drawn as two-way counts either way)
function edgeFor(city, s) {
  let best = null, bd = 9;
  for (const e of city.graph.edges) {
    if (!e || (!e.oneway && e.cls !== 0)) continue;
    const h = on(e, s.x, s.z), dot = h.tx * s.dx + h.tz * s.dz;
    if (h.d >= bd || (e.oneway ? dot : Math.abs(dot)) < 0.85) continue;
    bd = h.d; best = { e, s: h.s };
  }
  return best;
}
// the place d metres further along (or back, d < 0), keeping straight on
function step(city, e, s, d) {
  const E = city.graph.edges;
  for (let k = 0; k < 40; k++) {
    if (s + d >= 0 && s + d <= e.len) return { e, s: s + d };
    const fwd = d > 0, end = at(e, fwd ? e.len - 0.5 : 0.5);
    let next = null, dot = 0.6;
    for (const o of E) {
      if (!o || o === e || !o.oneway || (fwd ? o.a !== e.b : o.b !== e.a)) continue;
      const p = at(o, fwd ? 0.5 : o.len - 0.5), v = p.tx * end.tx + p.tz * end.tz;
      if (v > dot) { dot = v; next = o; }
    }
    if (!next) return null;
    d = fwd ? d - (e.len - s) : d + s;
    e = next;
    s = fwd ? 0 : next.len;
  }
  return null;
}
const SHIFTS = [0, 10, -10, 20, -20, 32, -32, 45, -45, 60, -60];

function post(city, s, p, y, w, taken) {
  const rows = rowsOf(s), width = Math.max(...rows.map((r) => r[1].reduce((a, c) => a + c[0], 0)));
  const height = 2.2 + rows.reduce((a, r) => a + r[0], 0), wall = y >= WALL_FROM;
  if (y > 0.3 && !wall) return null;
  for (const side of [1, -1]) {
    const ox = -p.tz * side, oz = p.tx * side, off = w / 2 + (wall ? ON_WALL : 0.8);
    // the plates' middle from the post's spot: on the ground the post is under it, on a wall under the plates' inner end
    const x = p.x + ox * off, z = p.z + oz * off, mid = wall ? width / 2 + 0.03 : width / 2 - 0.2;
    if (taken(x + ox * mid, z + oz * mid, p.tx, p.tz)) continue;
    let ok = true;
    const n = Math.ceil(width / 0.4);
    for (let i = 0; i <= n && ok; i++) { const k = mid - width / 2 + width * i / n; ok = open(city, x + ox * k, z + oz * k, y, 2, height, PLATE); }
    const stem = wall ? 0 : mid;
    ok &&= open(city, x + ox * stem, z + oz * stem, y, 0, height, wall ? 0.3 : POST);
    // shift: how far right of the post (to the left < 0) the plates' middle hangs
    if (ok) return { x: x + ox * stem, z: z + oz * stem, tx: p.tx, tz: p.tz, y, rows, shift: side * (mid - stem) };
  }
  return null;
}

function gantry(city, s, e, p, y, taken) {
  const rx = -p.tz, rz = p.tx;
  if (taken(p.x, p.z, p.tx, p.tz)) return null;
  // the whole one-way carriageway here: the edges side by side going the same way at this height
  let lo = -e.w / 2, hi = e.w / 2;
  for (let grown = true; grown;) {
    grown = false;
    for (const o of city.graph.edges) {
      if (!o || o === e || !o.oneway) continue;
      const h = on(o, p.x, p.z);
      if (h.d > 30 || h.tx * p.tx + h.tz * p.tz < 0.9 || Math.abs(heightAt(o, h.s) - y) > 1.5) continue;
      const q = at(o, h.s), off = (q.x - p.x) * rx + (q.z - p.z) * rz;
      if (off - o.w / 2 < hi + 1.5 && off + o.w / 2 > hi + 0.5) { hi = off + o.w / 2; grown = true; }
      if (off + o.w / 2 > lo - 1.5 && off - o.w / 2 < lo - 0.5) { lo = off - o.w / 2; grown = true; }
    }
  }
  const wall = y >= WALL_FROM, out = wall ? ON_WALL + 0.04 : 0.9, L = lo - out, R = hi + out; // legs 0.3 m thick
  if (y > 0.3 && !wall) return null;
  if (R - L > 40 || R - L < 6) return null;
  const lanes = Math.max(2, Math.round((hi - lo) / 3.6));
  const panels = panelsOf(s, lanes);
  // each panel over its own lanes, none wider than its share or reaching past a leg
  let used = 0;
  for (const panel of panels) {
    const share = (hi - lo) * panel.lanes / panels.reduce((a, c) => a + c.lanes, 0);
    const want = Math.max(...panel.rows.map((r) => r[1].reduce((a, c) => a + c[0], 0)));
    const k = Math.min(1, Math.max(4.2, share - 0.3) / want);
    for (const row of panel.rows) { row[0] *= k; for (const c of row[1]) c[0] *= k; }
    panel.w = want * k;
    panel.off = lo + used + share / 2;
    used += share;
  }
  for (let i = 0; i < panels.length; i++) {
    const q = panels[i], prev = panels[i - 1];
    q.off = Math.max(L + q.w / 2 + 0.2, Math.min(R - q.w / 2 - 0.2, q.off));
    if (prev && q.off - q.w / 2 < prev.off + prev.w / 2 + 0.2) q.off = prev.off + prev.w / 2 + q.w / 2 + 0.2;
  }
  const last = panels[panels.length - 1];
  if (last.off + last.w / 2 > R) return null;
  const top = CLEAR + Math.max(...panels.map((q) => q.rows.reduce((a, r) => a + r[0], 0)));
  for (const leg of [L, R]) if (!open(city, p.x + rx * leg, p.z + rz * leg, y, 0, top, wall ? 0.3 : POST + 0.07)) return null;
  for (let k = L + 0.8; k < R; k += 0.8) if (!open(city, p.x + rx * k, p.z + rz * k, y, CLEAR - 0.2, top + 0.2, 0)) return null;
  return { x: p.x, z: p.z, tx: p.tx, tz: p.tz, y, legs: [L, R], panels: panels.map((q) => [q.off, q.rows]) };
}

/**
 * The sign asked for by s, stood on the graph round it, or null where there is no room. taken(x, z, tx, tz) says
 * whether a sign facing that way already stands there.
 */
export function highwaySign(city, s, taken) {
  const big = s.k === 'guide' || s.k === 'board';
  const found = edgeFor(city, s.k === 'wrong' ? { ...s, dx: -s.dx, dz: -s.dz } : s);
  if (!found) return null;
  for (const d of SHIFTS) {
    // a wrong way sign faces against the road it stands on
    const far = found.s + d;
    const to = found.e.oneway ? step(city, found.e, found.s, s.k === 'wrong' ? -d : d)
      : far >= 0 && far <= found.e.len ? { e: found.e, s: far } : null;
    if (!to) continue;
    const p = at(to.e, to.s);
    // the way its readers travel: a wrong way sign faces against the road it stands on
    const rx = s.k === 'wrong' ? -s.dx : s.dx, rz = s.k === 'wrong' ? -s.dz : s.dz;
    if (!to.e.oneway && p.tx * rx + p.tz * rz < 0) { p.tx = -p.tx; p.tz = -p.tz; }
    if (big) {
      const r = gantry(city, s, to.e, p, heightAt(to.e, to.s), taken);
      if (r) return r;
      continue;
    }
    if (s.k === 'wrong') { p.tx = -p.tx; p.tz = -p.tz; }
    const r = post(city, s, p, heightAt(to.e, to.s), to.e.w, taken);
    if (r) return r;
  }
  return null;
}
