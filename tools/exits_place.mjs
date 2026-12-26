// Where the green exit signs stand (tools/exits.json: gore, way of travel, side, the words). Two a ramp: one where the
// ramp has come away from the main road, one about 300 m before the gore. Each is a post on the outer shoulder on the
// exit's side with its boards reaching further out, never over a carriageway and never under or through a deck.
import { heightAt } from '../src/regions.js';
import { inRing } from '../src/city.worker.js';

export const BOARD = 6.1; // width of a board, as in regions.js
const AHEAD = 300;

export const toSeg = (x, z, ax, az, bx, bz) => {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1, u = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
  return { d: Math.hypot(x - ax - dx * u, z - az - dz * u), u: u * Math.sqrt(l2), tx: dx / Math.sqrt(l2), tz: dz / Math.sqrt(l2) };
};
// the nearest place on edge e: distance, metres along it, and its direction there
export function on(e, x, z) {
  let best = null;
  for (let k = 0, s0 = 0; k + 3 < e.pts.length; k += 2) {
    const p = e.pts, h = toSeg(x, z, p[k], p[k + 1], p[k + 2], p[k + 3]);
    if (!best || h.d < best.d) best = { d: h.d, s: s0 + h.u, tx: h.tx, tz: h.tz };
    s0 += Math.hypot(p[k + 2] - p[k], p[k + 3] - p[k + 1]);
  }
  return best;
}
// point and direction of edge e, s metres along it
export function at(e, s) {
  const p = e.pts;
  let k = 0;
  for (; k < p.length - 4; k += 2) {
    const l = Math.hypot(p[k + 2] - p[k], p[k + 3] - p[k + 1]);
    if (s <= l) break;
    s -= l;
  }
  const dx = p[k + 2] - p[k], dz = p[k + 3] - p[k + 1], l = Math.hypot(dx, dz) || 1;
  return { x: p[k] + dx / l * s, z: p[k + 1] + dz / l * s, tx: dx / l, tz: dz / l };
}

// may a sign stand here? (x, z) its post, (ox, oz) the way its boards reach, y the road's height
function free(city, x, z, ox, oz, y) {
  const E = city.graph.edges, wall = y >= 1.5, mid = wall ? 3.05 : 2.9; // as in regions.js
  const steps = [0];
  for (let i = 0; i <= 12; i++) steps.push(mid - BOARD / 2 + BOARD * i / 12);
  for (const k of steps) {
    // the post 0.6 m clear of every carriageway (on a deck: on the parapet), the boards' edges 0.3 m
    const px = x + ox * k, pz = z + oz * k, room = k ? 0.3 : wall ? 0.3 : 0.74;
    for (const e of E) {
      if (!e) continue;
      const h = on(e, px, pz);
      if (h.d >= e.w / 2 + 1) continue;
      const hy = heightAt(e, h.s);
      // a carriageway at this level, or a deck from just above the road to above the boards
      if (h.d < e.w / 2 + room && Math.abs(hy - y) < 2.5) return false;
      if (hy > y + 1 && hy - 0.9 < y + 7) return false;
    }
    for (const t of city.tiles) for (const b of t.buildings) if (b.hi > y + 1 && b.lo < y + 6 && inRing(b.ring, px, pz)) return false;
    for (const l of city.lLines) for (let i = 0; i + 3 < l.length; i += 2) if (toSeg(px, pz, l[i], l[i + 1], l[i + 2], l[i + 3]).d < 3) return false;
  }
  return true;
}

/**
 * The signs of one exit on the graph round it: [{x, z, tx, tz, y, lines}], (tx, tz) the way its drivers travel.
 * Fewer than two where there is no room.
 */
export function exitSigns(city, exit, cityAt = () => city) {
  const { edges, nx, nz } = city.graph, { x, z, dx, dz, side } = exit;
  let node = -1, nd = 6;
  for (let n = 0; n < nx.length; n++) {
    const d = Math.hypot(nx[n] - x, nz[n] - z);
    if (d < nd) { nd = d; node = n; }
  }
  if (node < 0) return [];
  // the arm leaving the gore towards the ramp's first node
  let ramp = null, rd = Infinity;
  for (const e of edges) {
    if (!e || e.a !== node) continue;
    const d = Math.hypot(nx[e.b] - exit.edge[0], nz[e.b] - exit.edge[1]);
    if (d < rd) { rd = d; ramp = e; }
  }
  if (!ramp) return [];
  const names = [...exit.street, ...exit.to, ...exit.route];
  const lines = [exit.route.join(' / '), [...exit.to, ...exit.street].join(' / ')].filter(Boolean);
  const out = [];
  // the post's spot beside road e at p, on the exit's side of travel
  const beside = (e, p, s, tx, tz) => {
    const y = heightAt(e, s), ox = -tz * side, oz = tx * side, off = e.w / 2 + (y >= 1.5 ? 0.35 : 0.8);
    if (y > 0.3 && y < 1.5) return null; // neither ground to stand on nor a full wall
    const q = { x: p.x + ox * off, z: p.z + oz * off, tx, tz, y, side };
    return free(cityAt(q.x, q.z), q.x, q.z, ox, oz, y) ? q : null; // a spot up the road may be in another tile
  };

  // at the gore: along the ramp (and what follows it) until its outer shoulder is clear of the main road
  for (let e = ramp, s = 6, gone = 0; gone < 160; s += 4, gone += 4) {
    if (s > e.len) {
      s -= e.len;
      e = edges.find((o) => o && o.a === e.b && o.oneway);
      if (!e) break;
    }
    const p = at(e, s), q = beside(e, p, s, p.tx, p.tz);
    if (q) { out.push({ ...q, lines: [names[0], 'EXIT ' + (side > 0 ? '↗' : '↖')].filter(Boolean) }); break; }
  }

  // ahead of it: back up the main road, always taking the arm that runs most nearly the same way
  let here = node, ux = dx, uz = dz, gone = 0;
  for (let steps = 0; steps < 60 && gone < AHEAD + 120; steps++) {
    let best = null, dot = 0.5;
    for (const e of edges) {
      if (!e || e === ramp || e.b !== here || !e.oneway) continue;
      const end = at(e, e.len - 0.5), d = end.tx * ux + end.tz * uz;
      if (d > dot) { dot = d; best = e; }
    }
    if (!best) break;
    let found = null;
    for (let back = 0; back < best.len; back += 10) {
      if (gone + back < AHEAD - 90) continue;
      const s = best.len - back, p = at(best, s), q = beside(best, p, s, p.tx, p.tz);
      if (q && (!found || Math.abs(gone + back - AHEAD) < found.off)) found = { ...q, off: Math.abs(gone + back - AHEAD) };
      if (found && gone + back > AHEAD) break;
    }
    if (found) { delete found.off; out.push({ ...found, lines }); break; }
    gone += best.len;
    const start = at(best, 0.5);
    ux = start.tx; uz = start.tz; here = best.a;
  }
  return out;
}
