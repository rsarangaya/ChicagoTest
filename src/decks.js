// Raised roads (PLAN.md "Phase 5: road levels"): everything is built from the graph edges that carry heights (edge.lv),
// into the tile's own mesh and collision. Runs in the worker; pure, importable from Node.
// A tile draws the pieces whose middle lies in it, so neighbours agree without seeing each other.
import { S, inRing, AUDIT } from './city.worker.js';
import { LINES } from './cta.js';
import { heightAt } from './regions.js';

const INSET = 0.14, THICK = 0.9, PARAPET = 0.85, CAP = 0.25; // deck, parapet, its width
const SHOULDER = 0.35; // past the carriageway, as much as the map takes away from the ground under a deck
const LIFT = 0.008; // the deck's asphalt over ground asphalt at a ramp's foot
const SAME = 2.2; // heights closer than this are one level: the roads join
const WALLED = 2.5; // a ramp lower than this stands on a wall, not on air
const OPEN = 18, PIER_GAP = 26, CELL = 32, REACH = 20;
const CLEAR = 1.1, TAPER = 16;
const BLEND = 1.5, FADE = 8; // m: heights closer than BLEND are draped onto one another, over FADE m along
const STEP = 4; // m: the grain of the look-up of which pieces drape an edge
const AHEAD = 4.5; // m: how far past a road's end another road still makes a crossing of it
// The trains' tracks, so that no deck's side, parapet or wall stands where a car passes: cell -> segments with rail heights
const RAIL = 16;
let rails = null;
function trackAt(x, z, r = 1.55) {
  if (!rails) {
    rails = new Map();
    for (const L of LINES) for (let i = 0, k = 0; i + 3 < L.pts.length; i += 2, k++) {
      const s = [L.pts[i], L.pts[i + 1], L.pts[i + 2], L.pts[i + 3], L.y[k], L.y[k + 1]];
      for (let cx = Math.floor((Math.min(s[0], s[2]) - 2) / RAIL); cx <= Math.floor((Math.max(s[0], s[2]) + 2) / RAIL); cx++) {
        for (let cz = Math.floor((Math.min(s[1], s[3]) - 2) / RAIL); cz <= Math.floor((Math.max(s[1], s[3]) + 2) / RAIL); cz++) {
          const key = `${cx},${cz}`;
          if (!rails.has(key)) rails.set(key, []);
          rails.get(key).push(s);
        }
      }
    }
  }
  let found = null;
  for (const [ax, az, bx, bz, ay, by] of rails.get(`${Math.floor(x / RAIL)},${Math.floor(z / RAIL)}`) ?? []) {
    const dx = bx - ax, dz = bz - az, u = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    const y = ay + (by - ay) * u;
    if (y > -0.2 && Math.hypot(x - ax - dx * u, z - az - dz * u) < r && (found === null || y < found)) found = y;
  }
  return found;
}
// What is left of an upright piece from y0 to y1 at (x, z) when the train's space is taken out: [y0, y1], or null. A piece
// that reaches over the train keeps its part above it; any other keeps what is under the rails.
function clearOfTrains(x, z, y0, y1) {
  const r = trackAt(x, z);
  if (r === null || y1 <= r + 0.35 || y0 >= r + 3.65) return [y0, y1];
  if (y1 > r + 3.75) return [r + 3.7, y1];
  return r - 0.02 - y0 > 0.1 ? [y0, r - 0.02] : null;
}
const ASPHALT = [90, 85, 80], CONCRETE = [170, 166, 157], SOFFIT = [128, 124, 118];

const models = new WeakMap();
/** The road levels round one tile, or null where every road is on the ground. */
export function deckModel(city) {
  let m = models.get(city);
  if (m !== undefined) return m;
  const edges = city.graph.edges;
  if (!edges.some((e) => e?.lv)) { models.set(city, null); return null; }
  const grid = new Map(), ends = new Map();
  let segs = 0, stamp = 0;
  for (const e of edges) {
    if (!e) continue;
    const p = e.pts;
    for (let k = 0, s0 = 0; k + 3 < p.length; k += 2) {
      const l = Math.hypot(p[k + 2] - p[k], p[k + 3] - p[k + 1]);
      if (l < 0.02) continue;
      const g = { id: segs++, seen: 0, e, s0, ax: p[k], az: p[k + 1], tx: (p[k + 2] - p[k]) / l, tz: (p[k + 3] - p[k + 1]) / l, l };
      s0 += l;
      const x0 = Math.floor((Math.min(p[k], p[k + 2]) - REACH) / CELL), x1 = Math.floor((Math.max(p[k], p[k + 2]) + REACH) / CELL);
      const z0 = Math.floor((Math.min(p[k + 1], p[k + 3]) - REACH) / CELL), z1 = Math.floor((Math.max(p[k + 1], p[k + 3]) + REACH) / CELL);
      for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
        const key = x * 65536 + z;
        let list = grid.get(key);
        if (!list) grid.set(key, list = []);
        list.push(g);
      }
    }
    for (const [node, end] of [[e.a, 0], [e.b, 1]]) {
      let list = ends.get(node);
      if (!list) ends.set(node, list = []);
      list.push({ e, end });
    }
  }
  const near = (x, z) => grid.get(Math.floor(x / CELL) * 65536 + Math.floor(z / CELL)) ?? [];
  // distance from (x, z) to a segment, and the height of its road there
  const hit = { d: 0, y: 0 };
  const at = (g, x, z) => {
    const u = Math.max(0, Math.min(g.l, (x - g.ax) * g.tx + (z - g.az) * g.tz));
    hit.d = Math.hypot(x - g.ax - g.tx * u, z - g.az - g.tz * u);
    hit.y = heightAt(g.e, g.s0 + u);
    return hit;
  };
  // Where the roads of two heights less than BLEND apart lie over one another, both are draped: each counts by how
  // deep the point lies in it, so a shoulder takes the height of the lane it reaches into and overlapping lanes meet.
  // A road on the ground cannot move; the raised one comes down to it. The same height is drawn and driven on.
  const depth = (d, o) => Math.max(0, Math.min(1, (o.w / 2 + SHOULDER - d) / (SHOULDER + o.w / Math.max(1, Math.round(o.w / 3.6)))));
  // one pair of scratch lists: the heights that meet at a point, and how much each counts
  const gy = [], gw = [];
  const meet = (list, e, x, z, y, off) => {
    if (y < 0.02) return y;
    let count = 0;
    for (let i = 0; i < list.length; i++) {
      const g = list[i], u = (x - g.ax) * g.tx + (z - g.az) * g.tz, ew = g.e.w;
      if (u < -ew || u > g.l + ew) continue;
      const c = u < 0 ? 0 : u > g.l ? g.l : u, dx = x - g.ax - g.tx * c, dz = z - g.az - g.tz * c, reach = ew / 2 + SHOULDER;
      if (dx * dx + dz * dz >= reach * reach) continue;
      const h = heightAt(g.e, g.s0 + c), dy = Math.abs(h - y);
      if (dy >= BLEND) continue;
      const w = depth(Math.sqrt(dx * dx + dz * dz), g.e) * Math.min(1, (BLEND - dy) / 0.5);
      if (!count) { gy[0] = y; gw[0] = Math.max(0.15, depth(off, e)); count = 1; }
      // the pieces of one carriageway, and the two sides of a joint, count once
      let j = 0;
      while (j < count && Math.abs(gy[j] - h) >= 0.05) j++;
      if (j < count) gw[j] = Math.max(gw[j], w); else { gy[count] = h; gw[count++] = w; }
    }
    if (!count) return y;
    let sum = 0, n = 0, ground = 0;
    for (let j = 0; j < count; j++) {
      if (gy[j] < 0.02) ground = Math.max(ground, gw[j]);
      else { sum += gw[j] * gy[j]; n += gw[j]; }
    }
    return sum / n * (1 - ground);
  };
  // where on e is s, running straight on past its ends: into the scratch point
  const spot = { x: 0, z: 0, tx: 0, tz: 0 }, lengths = new Map();
  const along = (e, s) => {
    const p = e.pts;
    let lens = lengths.get(e);
    if (!lens) lengths.set(e, lens = Float64Array.from({ length: p.length / 2 - 1 }, (_, k) => Math.hypot(p[k * 2 + 2] - p[k * 2], p[k * 2 + 3] - p[k * 2 + 1])));
    let k = 0;
    while (k < lens.length - 1 && s > lens[k]) s -= lens[k++];
    const i = k * 2, l = lens[k], dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1];
    spot.tx = dx / (l || 1); spot.tz = dz / (l || 1);
    spot.x = p[i] + spot.tx * s; spot.z = p[i + 1] + spot.tz * s;
    return spot;
  };
  // Looked up once per edge: for every STEP m of it the pieces of other roads near enough to drape it there, or null
  // where none of them has a height that could change anything. Most of most edges has none.
  const looks = new Map();
  const look = (e) => {
    let found = looks.get(e);
    if (found !== undefined) return found;
    const omax = (Math.max(e.w, wider(m, e, 0), wider(m, e, 1)) / 2 + SHOULDER) * 1.55, rad = omax + STEP / 2 + 0.1;
    const buckets = Array(Math.ceil((e.len + 2 * FADE) / STEP) + 1).fill(null), list = [];
    let any = false;
    for (let b = 0; b < buckets.length; b++) {
      const t = b * STEP - FADE, { x, z, tx, tz } = along(e, t);
      const y0 = heightAt(e, t - STEP / 2), y1 = heightAt(e, t), y2 = heightAt(e, t + STEP / 2);
      if (y0 < 0.02 && y1 < 0.02 && y2 < 0.02) continue;
      list.length = 0;
      stamp++;
      let active = false;
      for (let cx = Math.floor((x - rad) / CELL); cx <= Math.floor((x + rad) / CELL); cx++) for (let cz = Math.floor((z - rad) / CELL); cz <= Math.floor((z + rad) / CELL); cz++) {
        for (const g of grid.get(cx * 65536 + cz) ?? []) {
          if (g.seen === stamp) continue;
          g.seen = stamp;
          if (g.e === e || g.e.cls > 6) continue;
          const c = Math.max(0, Math.min(g.l, (x - g.ax) * g.tx + (z - g.az) * g.tz));
          const reach = g.e.w / 2 + SHOULDER + rad;
          if ((x - g.ax - g.tx * c) ** 2 + (z - g.az - g.tz * c) ** 2 >= reach * reach) continue;
          let close = false;
          for (let k = -1; k <= 1; k++) for (let o = -1; o <= 1; o++) {
            const qx = x + tx * k * STEP / 2 - tz * o * omax, qz = z + tz * k * STEP / 2 + tx * o * omax;
            const dy = Math.abs(heightAt(g.e, g.s0 + Math.max(0, Math.min(g.l, (qx - g.ax) * g.tx + (qz - g.az) * g.tz))) - (k < 0 ? y0 : k ? y2 : y1));
            if (dy < BLEND + 1) close = true;
            if (dy > 0.001 && dy < BLEND + 0.6) active = true;
          }
          if (close) list.push(g);
        }
      }
      if (active) { buckets[b] = list.slice().sort((p, q) => p.id - q.id); any = true; }
    }
    if (any) buckets.seen = new Map();
    looks.set(e, found = any ? buckets : null);
    return found;
  };
  // how far the meeting moves the point o m beside e at s; kept, as the sections, the walls and the mesh ask again
  const delta = (buckets, e, s, o) => {
    const list = buckets[Math.round((s + FADE) / STEP)];
    if (!list) return 0;
    const key = Math.round(s * 256) * 65536 + Math.round(o * 256);
    let d = buckets.seen.get(key);
    if (d === undefined) {
      const q = along(e, s), v = heightAt(e, Math.max(0, Math.min(e.len, s)));
      buckets.seen.set(key, d = meet(list, e, q.x - q.tz * o, q.z + q.tx * o, v, Math.abs(o)) - v);
    }
    return d;
  };
  // the height road e is drawn and driven at, s metres along it at (x, z). The change is averaged over FADE m along
  const surface = (e, s, x, z) => {
    const y = heightAt(e, s);
    if (x === undefined || y < 0) return y; // sunk roads (dips.js) are not draped
    const buckets = look(e);
    if (!buckets) return y;
    let b = Math.max(0, Math.round((s + FADE / 2) / STEP));
    const last = Math.min(buckets.length - 1, Math.round((s + FADE * 1.5) / STEP));
    while (b <= last && !buckets[b]) b++;
    if (b > last) return y;
    const at = along(e, s), o = (z - at.z) * at.tx - (x - at.x) * at.tz;
    let sum = 0;
    for (let k = -2; k <= 2; k++) sum += delta(buckets, e, s + k * FADE / 4, o);
    return Math.max(0, y + sum / 5);
  };
  // is (x, z) at height y on the carriageway of a road other than e, so that nothing may be stood up there?
  const covered = (e, x, z, y, margin = -0.15) => near(x, z).some((g) => {
    const o = g.e;
    if (o === e || (!o.lv && y >= 1)) return false;
    const h = at(g, x, z);
    return h.d < o.w / 2 + margin && Math.abs(h.y - y) < SAME;
  });
  // would a pole of height h standing at (x, z) on road e at height y go up through a road above?
  const pierces = (e, x, z, y, h) => near(x, z).some((g) => {
    if (g.e === e) return false;
    const o = at(g, x, z);
    return o.d < g.e.w / 2 + SHOULDER && o.y > y + 1 && o.y - THICK < y + h;
  });
  // is (x, z) within r of the middle of a lane of a road other than e, at a height h with ok(h)? Where it is, a car of
  // that road would meet whatever is stood there
  const inLane = (e, x, z, r, ok, list = near(x, z)) => list.some((g) => {
    const o = g.e;
    if (o === e || o.cls > 6) return false;
    const u = (x - g.ax) * g.tx + (z - g.az) * g.tz;
    if (u < -r || u > g.l + r) return false;
    if (Math.abs((z - g.az) * g.tx - (x - g.ax) * g.tz) > o.w / 2 + r) return false; // no lane of it is that near
    const v = Math.max(0, Math.min(g.l, u)), lat = (z - g.az) * g.tx - (x - g.ax) * g.tz, n = Math.max(1, Math.round(o.w / 3.6));
    for (let j = 0; j < n; j++) {
      if (Math.hypot(u - v, lat - ((j + 0.5) * o.w / n - o.w / 2)) < r) return ok(heightAt(o, g.s0 + v));
    }
    return false;
  });
  // is a road passing under (x, z), lower than y?
  const passes = (e, x, z, y, room = 0) => near(x, z).some((g) => {
    if (g.e === e) return false;
    const h = at(g, x, z);
    return h.d < g.e.w / 2 + room && h.y < y - 1.5;
  });
  // is (x, z) within `room` of a deck whose underside is below `height`? (no tree or lamp there)
  const blocks = (x, z, height, room = 0.5) => near(x, z).some((g) => {
    if (!g.e.lv) return false;
    const h = at(g, x, z);
    return h.d < g.e.w / 2 + SHOULDER + room && h.y > 0.15 && h.y - THICK < height;
  });
  // Raised roads that stop in the air. Where another road's surface at the same height begins within AHEAD m, it is a
  // crossing: the gap is closed (stubs, with no parapet across them). Where none does, a barrier closes the end.
  const stubs = [], dead = [];
  for (const [node, arms] of ends) {
    const y = city.graph.ny[node], x = city.graph.nx[node], z = city.graph.nz[node];
    if (arms.length !== 1 || !(y > 0.6) || !arms[0].e.lv) continue;
    const e = arms[0].e, [ix, iz] = away(e, arms[0].end), dx = -ix, dz = -iz; // onwards, past the end
    // another carriageway takes over a step further back: it is no end
    if ([-0.6, 0, 0.6].some((k) => covered(e, x + ix * 1.5 - iz * k * e.w / 2, z + iz * 1.5 + ix * k * e.w / 2, y, 0.3))) continue;
    let gap = -1;
    for (let k = 0.25; k <= AHEAD && gap < 0; k += 0.25) {
      const px = x + dx * k, pz = z + dz * k;
      if (near(px, pz).some((g) => {
        if (g.e === e) return false;
        const h = at(g, px, pz);
        return h.d < g.e.w / 2 + SHOULDER && Math.abs(h.y - y) < 0.3;
      })) gap = k;
    }
    (gap < 0 ? dead : stubs).push({ e, x, z, y, dx, dz, hw: e.w / 2 + SHOULDER, len: gap + 0.6 });
  }
  // is (x, z) at height y on the way across a closed gap of a road other than e?
  const bridged = (e, x, z, y) => stubs.some((g) => {
    const u = (x - g.x) * g.dx + (z - g.z) * g.dz;
    return g.e !== e && u > -0.5 && u < g.len + 1 && Math.abs((x - g.x) * g.dz - (z - g.z) * g.dx) < g.hw + 0.2 && Math.abs(y - g.y) < 0.6;
  });
  models.set(city, m = { edges, ends, near, surface, look, covered, passes, pierces, blocks, inLane, stubs, dead, bridged });
  return m;
}

// the direction a road leaves a node in
function away(e, end) {
  const p = e.pts, n = p.length;
  const dx = end ? p[n - 4] - p[n - 2] : p[2] - p[0], dz = end ? p[n - 3] - p[n - 1] : p[3] - p[1];
  const l = Math.hypot(dx, dz) || 1;
  return [dx / l, dz / l];
}
// the road that carries straight on from this end of e, and the direction it leaves in
function partner(m, e, end) {
  const [dx, dz] = away(e, end), arms = m.ends.get(end ? e.b : e.a);
  let best = -0.7, found = null;
  if (arms.length > 2) return null; // a fork: square ends and a round fill, so that no sliver opens beside them
  for (const o of arms) {
    if (o.e === e) continue;
    const [ox, oz] = away(o.e, o.end), dot = dx * ox + dz * oz;
    if (dot < best) { best = dot; found = [ox, oz]; }
  }
  return found;
}

// the width of the widest road that carries on from this end of e, where that is wider than e
function wider(m, e, end) {
  const [dx, dz] = away(e, end);
  let w = e.w;
  for (const o of m.ends.get(end ? e.b : e.a)) {
    const [ox, oz] = away(o.e, o.end);
    if (o.e !== e && o.e.lv && dx * ox + dz * oz < -0.87) w = Math.max(w, o.e.w);
  }
  return w;
}

// cross sections along an edge: s, centre, and the mitred offset to the right for one metre of half width
function sections(m, e) {
  const p = e.pts, n = p.length / 2, cum = [0];
  for (let i = 1; i < n; i++) cum.push(cum[i - 1] + Math.hypot(p[i * 2] - p[i * 2 - 2], p[i * 2 + 1] - p[i * 2 - 1]));
  const len = cum[n - 1];
  const marks = [...cum];
  for (let i = 0; i < e.lv.length; i += 2) if (e.lv[i] > 0 && e.lv[i] < len) marks.push(e.lv[i]);
  marks.sort((a, b) => a - b);
  const dir = (i) => {
    const dx = p[i * 2 + 2] - p[i * 2], dz = p[i * 2 + 3] - p[i * 2 + 1], l = Math.hypot(dx, dz) || 1;
    return [dx / l, dz / l];
  };
  const stations = [0];
  for (const s of marks) {
    const last = stations[stations.length - 1];
    if (s - last < 0.4) continue;
    const k = Math.ceil((s - last) / OPEN);
    for (let i = 1; i <= k; i++) stations.push(last + (s - last) * i / k);
  }
  stations[stations.length - 1] = len;
  // coming out of a wider road the deck narrows over TAPER m, not in a step: its parapet would cross the outer lanes
  const taper = Math.min(TAPER, len / 2), ends = [wider(m, e, 0), wider(m, e, 1)].map((w) => (w / 2 + SHOULDER) / (e.w / 2 + SHOULDER) - 1);
  for (const s of [ends[0] > 0 ? taper : -1, ends[1] > 0 ? len - taper : -1]) if (s > 0 && stations.every((v) => Math.abs(v - s) > 0.4)) stations.push(s);
  // close together where the road is draped onto another
  const hw = e.w / 2 + SHOULDER, drapedAt = (s) => {
    let j = 0;
    while (j < n - 2 && s > cum[j + 1]) j++;
    const [tx, tz] = dir(j), x = p[j * 2] + tx * (s - cum[j]), z = p[j * 2 + 1] + tz * (s - cum[j]), y = heightAt(e, s);
    return [-1, -0.5, 0, 0.5, 1].some((k) => Math.abs(m.surface(e, s, x - tz * hw * k, z + tx * hw * k) - y) > 0.02);
  };
  let draped = false;
  if (m.look(e) && near2(m, e)) for (let s = 1; s < len; s += 2) {
    if (!drapedAt(s)) continue;
    draped = true;
    if (stations.every((v) => Math.abs(v - s) > 0.8)) stations.push(s);
  }
  stations.sort((a, b) => a - b);
  let i = 0;
  const rows = stations.map((s, k) => {
    while (i < n - 2 && s > cum[i + 1] + 1e-3) i++;
    const [tx, tz] = dir(i), x = p[i * 2] + tx * (s - cum[i]), z = p[i * 2 + 1] + tz * (s - cum[i]);
    // the direction on the other side of a vertex, or of the node in the road that carries straight on
    let other = null;
    if (Math.abs(s - cum[i + 1]) < 1e-3 && i < n - 2) other = dir(i + 1);
    else if (k === 0) { const q = partner(m, e, 0); if (q) other = [-q[0], -q[1]]; } else if (k === stations.length - 1) other = partner(m, e, 1);
    let rx = -tz, rz = tx;
    if (other) {
      const mx = -tz - other[1], mz = tx + other[0], l = Math.hypot(mx, mz);
      if (l > 0.5) {
        const k2 = 1 / Math.max(0.65, (mx * -tz + mz * tx) / l);
        rx = mx / l * k2; rz = mz / l * k2;
      }
    }
    const k3 = 1 + Math.max(ends[0] * Math.max(0, 1 - s / taper), ends[1] * Math.max(0, 1 - (len - s) / taper));
    return { s, x, z, rx: rx * k3, rz: rz * k3 };
  });
  rows.draped = draped;
  return rows;
}

// is there a road over or beside e, at another height less than BLEND from its own, anywhere along it?
function near2(m, e) {
  const p = e.pts;
  for (let k = 0, s0 = 0; k + 3 < p.length; k += 2) {
    const dx = p[k + 2] - p[k], dz = p[k + 3] - p[k + 1], l = Math.hypot(dx, dz);
    for (let u = 0; u <= l; u += 6) {
      const x = p[k] + dx / (l || 1) * u, z = p[k + 1] + dz / (l || 1) * u, y = heightAt(e, s0 + u);
      if (y < 0.02) continue;
      if (m.near(x, z).some((g) => {
        if (g.e === e) return false;
        const v = Math.max(0, Math.min(g.l, (x - g.ax) * g.tx + (z - g.az) * g.tz)), dy = Math.abs(heightAt(g.e, g.s0 + v) - y);
        return dy > 0.02 && dy < BLEND && Math.hypot(x - g.ax - g.tx * v, z - g.az - g.tz * v) < (g.e.w + e.w) / 2 + 4;
      })) return true;
    }
    s0 += l;
  }
  return false;
}

// does a road along p come into tile t? A tile draws only what lies in it
function reaches(p, t) {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < p.length; i += 2) {
    x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]);
    z0 = Math.min(z0, p[i + 1]); z1 = Math.max(z1, p[i + 1]);
  }
  return x1 >= t.x0 - 1 && x0 < t.x1 + 1 && z1 >= t.z0 - 1 && z0 < t.z1 + 1;
}

// a quad a, b, c, d (each [x, y, z]) seen from the side (nx, ny, nz) points to
function quad(m, a, b, c, d, nx, ny, nz, col, st) {
  const ux = c[0] - a[0], uy = c[1] - a[1], uz = c[2] - a[2], vx = d[0] - b[0], vy = d[1] - b[1], vz = d[2] - b[2];
  let x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
  if (x * nx + y * ny + z * nz < 0) { [b, d] = [d, b]; x = -x; y = -y; z = -z; }
  const l = Math.hypot(x, y, z) || 1;
  const k = m.count;
  for (const q of [a, b, c, d]) m.vert(q[0], q[1], q[2], x / l, y / l, z / l, q[0], q[2], col[0], col[1], col[2], st);
  m.ix.push(k, k + 1, k + 2, k, k + 2, k + 3);
}

/** The decks of tile t into mesh m and collision col. simple: a distant tile, a plain ribbon with sides. */
// bare: the first frame's tiles, without the drape; each is built again in full a moment later
export function meshDecks(m, col, t, city, simple, bare = false) {
  const model = deckModel(city);
  if (!model) return;
  const D = bare ? { ...model, surface: (e, s) => heightAt(e, s), look: () => null } : model;
  const own = (x, z) => x >= t.x0 && x < t.x1 && z >= t.z0 && z < t.z1;
  const ballast = t.layers[4];
  const nodes = new Map(); // raised nodes where a road turns off or ends: -> [half width]
  for (const e of D.edges) {
    if (!e?.lv || !reaches(e.pts, t)) continue;
    const hw = e.w / 2 + SHOULDER, S0 = sections(D, e);
    let runs = null; // made only if this tile draws some of the edge
    const across = S0.draped ? 2 * Math.ceil(hw / 1.2) : 2;
    const row = (c) => {
      // the ribbon from left to right, each point at the height it is drawn; p: left, middle, right
      const f = Array.from({ length: across + 1 }, (_, j) => {
        const k = j * 2 / across - 1, x = c.x + c.rx * hw * k, z = c.z + c.rz * hw * k;
        return [x, D.surface(e, c.s, x, z), z];
      });
      return { c, f, p: [f[0], f[across / 2], f[across]] };
    };
    const rows = thin(trim(S0.map(row)));
    for (let i = 0; i + 1 < rows.length; i++) {
      const A = rows[i], B = rows[i + 1], a = A.c, b = B.c;
      if (!own((a.x + b.x) / 2, (a.z + b.z) / 2)) continue;
      if (Math.max(heightAt(e, a.s), heightAt(e, b.s)) <= 0.02) continue;
      // the asphalt
      const strips = A.f.length - 1;
      for (let j = 0; j < strips; j++) {
        const q = [A.f[j], B.f[j], B.f[j + 1], A.f[j + 1]].map(([x, y, z]) => [x, y + LIFT, z]);
        for (const [u, v, w] of [[q[0], q[1], q[2]], [q[0], q[2], q[3]]]) {
          m.tri(u, v, w, ...ASPHALT, S.asphalt);
          const up = (v[2] - u[2]) * (w[0] - u[0]) - (v[0] - u[0]) * (w[2] - u[2]) >= 0;
          col.tri(...u, ...(up ? v : w), ...(up ? w : v));
        }
      }
      runs ??= [railRuns(D, e, S0, -1), null, railRuns(D, e, S0, 1)];
      const high = Math.max(A.p[0][1], A.p[2][1], B.p[0][1], B.p[2][1]);
      if (high <= 0.15) continue;
      const wall = high < WALLED && !D.passes(e, (a.x + b.x) / 2, (a.z + b.z) / 2, high, hw);
      for (const [k, side] of [[0, -1], [2, 1]]) {
        const P = A.p[k], Q = B.p[k];
        const nx = (a.rx + b.rx) * side, nz = (a.rz + b.rz) * side;
        const mix = (u, v, t) => u + (v - u) * t, span = b.s - a.s;
        const at = (t) => [mix(P[0], Q[0], t), mix(P[1], Q[1], t), mix(P[2], Q[2], t)];
        // the side of the deck wherever no asphalt goes on beyond it, and the parapet on its long runs
        for (const [s0, s1, rail] of runs[k]) {
          if (s1 <= a.s || s0 >= b.s) continue;
          const from = Math.max(0, (s0 - a.s) / span), to = Math.min(1, (s1 - a.s) / span);
          // where a track is near, in pieces of a metre or so, each cut clear of the train
          const ends = [at(from), at(to)], len = Math.hypot(ends[1][0] - ends[0][0], ends[1][2] - ends[0][2]);
          let bits = 1;
          for (let j = 0, n = Math.ceil(len / 2); j <= n; j++) {
            const c = at(from + (to - from) * j / (n || 1));
            if (trackAt(c[0], c[2], 3) !== null) { bits = Math.ceil(len) || 1; break; }
          }
          if (bits > 500 || !Number.isFinite(len)) throw new Error('bits ' + bits + ' len ' + len + ' ' + ends.join(' ') + ' from ' + from + ' to ' + to);
          for (let bit = 0; bit < bits; bit++) {
          const t0 = from + (to - from) * bit / bits, t1 = from + (to - from) * (bit + 1) / bits;
          const p = at(t0), q = at(t1);
          const foot = (y) => (wall ? 0 : y - THICK);
          const h0 = rail ? up(p[1]) : 0, h1 = rail ? up(q[1]) : 0;
          const p1 = p[1] + h0, q1 = q[1] + h1, top = Math.max(p1, q1);
          const mx = (p[0] + q[0]) / 2, mz = (p[2] + q[2]) / 2;
          const kept = clearOfTrains(mx, mz, Math.min(foot(p[1]), foot(q[1])), Math.max(p1, q1));
          if (!kept) continue;
          const cut = kept[0] !== Math.min(foot(p[1]), foot(q[1])) || kept[1] !== top;
          const within = (y) => (cut ? Math.max(kept[0], Math.min(kept[1], y)) : y);
          quad(m, [p[0], within(foot(p[1])), p[2]], [q[0], within(foot(q[1])), q[2]], [q[0], within(q1), q[2]], [p[0], within(p1), p[2]], nx, 0, nz, CONCRETE, S.plain);
          if (!cut && !simple && Math.max(h0, h1) > 0.05) {
            // a sloped inner face meets the outer one at the top, like a concrete barrier
            const pi = [p[0] - mix(a.rx, b.rx, t0) * CAP * side, p[2] - mix(a.rz, b.rz, t0) * CAP * side];
            const qi = [q[0] - mix(a.rx, b.rx, t1) * CAP * side, q[2] - mix(a.rz, b.rz, t1) * CAP * side];
            quad(m, [pi[0], p[1], pi[1]], [qi[0], q[1], qi[1]], [q[0], q1, q[2]], [p[0], p1, p[2]], -nx, 1, -nz, CONCRETE, S.plain);
            AUDIT.parapets?.push(p[0], p[2], q[0], q[2], p[1], q[1]);
          }
          // collision walls have one height range each: short pieces, so that a slope does not reach down or up
          if (top <= 0.3) continue;
          const n = Math.max(1, Math.ceil(Math.abs(q[1] - p[1]) / 0.3));
          for (let j = 0; j < n; j++) {
            const u = j / n, v = (j + 1) / n, y = mix(p[1], q[1], u), z = mix(p[1], q[1], v);
            // a parapet's inner face slopes in by CAP at its foot: the wall stands half way up that slope
            const iu = rail ? mix(a.rx, b.rx, mix(t0, t1, u)) * INSET * side : 0, ju = rail ? mix(a.rz, b.rz, mix(t0, t1, u)) * INSET * side : 0;
            const iv = rail ? mix(a.rx, b.rx, mix(t0, t1, v)) * INSET * side : 0, jv = rail ? mix(a.rz, b.rz, mix(t0, t1, v)) * INSET * side : 0;
            const hi = within(Math.max(mix(p1, q1, u), mix(p1, q1, v))), lo = (h) => within(h);
            if (rail && !cut) col.wall(mix(p[0], q[0], u), mix(p[2], q[2], u), mix(p[0], q[0], v), mix(p[2], q[2], v), Math.min(y, z) - THICK, hi); // the outer face
            col.wall(mix(p[0], q[0], u) - iu, mix(p[2], q[2], u) - ju, mix(p[0], q[0], v) - iv, mix(p[2], q[2], v) - jv, lo(wall ? 0 : Math.min(y, z) - THICK), hi);
          }
          }
        }
      }
      if (!wall && !simple) {
        for (let j = 0; j < strips; j++) {
          const under = [A.f[j], B.f[j], B.f[j + 1], A.f[j + 1]].map(([x, y, z]) => [x, y - THICK, z]);
          quad(m, ...under, 0, -1, 0, SOFFIT, S.under);
          const [u, v, w, x] = under;
          for (const [p, q, r] of [[u, v, w], [u, w, x]]) {
            const up = (q[2] - p[2]) * (r[0] - p[0]) - (q[0] - p[0]) * (r[2] - p[2]) >= 0;
            col.tri(...p, ...(up ? r : q), ...(up ? q : r)); // facing down: stops rays, never stood on
          }
        }
      }
    }
    // at a raised fork or sharp turn the square ends leave wedges open
    for (const [node, end] of [[e.a, 0], [e.b, 1]]) {
      if (city.graph.ny[node] > 0.15 && D.ends.get(node).length > 1 && !partner(D, e, end)) {
        const q = end ? e.pts.length - 2 : 0;
        if (own(e.pts[q], e.pts[q + 1])) nodes.set(node, [e.pts[q], e.pts[q + 1]]);
      }
    }
    if (!simple) piers(m, col, D, t, city, e, own, ballast);
  }
  if (!simple) for (const g of D.stubs) {
    if (!own(g.x, g.z)) continue;
    const { x, z, y, dx, dz, hw, len } = g, top = y + LIFT - 0.002;
    const q = [[x - dz * hw, top, z + dx * hw], [x + dz * hw, top, z - dx * hw], [x + dz * hw + dx * len, top, z - dx * hw + dz * len], [x - dz * hw + dx * len, top, z + dx * hw + dz * len]];
    for (const [u, v, w] of [[q[0], q[1], q[2]], [q[0], q[2], q[3]]]) {
      m.tri(u, v, w, ...ASPHALT, S.asphalt);
      const up = (v[2] - u[2]) * (w[0] - u[0]) - (v[0] - u[0]) * (w[2] - u[2]) >= 0;
      col.tri(...u, ...(up ? v : w), ...(up ? w : v));
    }
    for (const [a, b, side] of [[q[0], q[3], 1], [q[1], q[2], -1]]) {
      quad(m, [a[0], y - THICK, a[2]], [b[0], y - THICK, b[2]], [b[0], top, b[2]], [a[0], top, a[2]], -dz * side, 0, dx * side, CONCRETE, S.plain);
    }
  }
  if (!simple) for (const g of D.dead) {
    if (!own(g.x, g.z)) continue;
    const { x, z, y, dx, dz, hw } = g, a = [x + dz * hw, z - dx * hw], b = [x - dz * hw, z + dx * hw];
    for (const [nx, nz, o] of [[-dx, -dz, 0], [dx, dz, 0.25]]) {
      const P = [a[0] + dx * o, a[1] + dz * o], Q = [b[0] + dx * o, b[1] + dz * o];
      quad(m, [P[0], y - THICK, P[1]], [Q[0], y - THICK, Q[1]], [Q[0], y + PARAPET, Q[1]], [P[0], y + PARAPET, P[1]], nx, 0, nz, CONCRETE, S.plain);
    }
    quad(m, [a[0], y + PARAPET, a[1]], [b[0], y + PARAPET, b[1]], [b[0] + dx * 0.25, y + PARAPET, b[1] + dz * 0.25], [a[0] + dx * 0.25, y + PARAPET, a[1] + dz * 0.25], 0, 1, 0, CONCRETE, S.plain);
    col.wall(a[0], a[1], b[0], b[1], y - THICK, y + PARAPET);
    AUDIT.ends?.push(x, z, y);
  }
  // fanned from the node over the corners of every road's end, in order round it
  for (const [node, [x, z]] of nodes) {
    const y = city.graph.ny[node] + LIFT - 0.001, corners = [];
    for (const o of D.ends.get(node)) {
      const [dx, dz] = away(o.e, o.end), r = o.e.w / 2 + SHOULDER;
      for (const k of [-r, r]) corners.push([x - dz * k, y, z + dx * k]);
    }
    corners.sort((a, b) => Math.atan2(a[2] - z, a[0] - x) - Math.atan2(b[2] - z, b[0] - x));
    for (let k = 0; k < corners.length; k++) {
      const u = corners[k], v = corners[(k + 1) % corners.length];
      // nothing across an open side: only corners less than half a turn apart
      if ((u[0] - x) * (v[2] - z) - (u[2] - z) * (v[0] - x) <= 0.01) continue;
      m.tri([x, y, z], u, v, ...ASPHALT, S.asphalt);
      col.tri(x, y, z, ...v, ...u);
    }
  }
}

// no parapet at the foot of a ramp; full height from 1.1 m
const up = (y) => PARAPET * Math.max(0, Math.min(1, (y - 1) / 0.5));
const WHOLE = [[0, 1]];

// The sides of e as runs [s0, s1, parapet] along it. A side is left open where another road's asphalt goes on beyond
// it at about the same height; a parapet shorter than RAIL_MIN would be a loose piece in the road, so it is left out.
const RAIL_MIN = 4;
const PROBES = [[-0.5, -0.5], [-0.1, -0.5], [0, -0.1], [0.45, SHOULDER - 0.06]]; // [past the parapet line, past their carriageway]
function railRuns(D, e, rows, side) {
  const hw = e.w / 2 + SHOULDER, out = [];
  // on: how far past the other road's carriageway the point still counts as on it
  const taken = (list, x, z, y, h, on) => list.some((g) => {
    if (g.e === e) return false;
    const u = (x - g.ax) * g.tx + (z - g.az) * g.tz;
    if (u < -0.3 || u > g.l + 0.3 || Math.abs((x - g.ax) * g.tz - (z - g.az) * g.tx) > g.e.w / 2 + on) return false;
    const v = heightAt(g.e, g.s0 + u);
    return Math.abs(v - y) < SAME || Math.abs(v - h) < SAME;
  });
  let run = null, rail = null;
  for (let i = 0; i + 1 < rows.length; i++) {
    const a = rows[i], b = rows[i + 1], n = Math.max(1, Math.ceil((b.s - a.s) / 0.6));
    const free = (t) => {
      const s = a.s + (b.s - a.s) * t, rx = a.rx + (b.rx - a.rx) * t, rz = a.rz + (b.rz - a.rz) * t;
      const x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t;
      const y = D.surface(e, s, x + rx * hw * side, z + rz * hw * side);
      const h = heightAt(e, s);
      // the pieces near enough to matter to any of the questions below
      const px = x + rx * hw * side, pz = z + rz * hw * side, list = [];
      for (const g of D.near(px, pz)) {
        const c = Math.max(0, Math.min(g.l, (px - g.ax) * g.tx + (pz - g.az) * g.tz)), dx = px - g.ax - g.tx * c, dz = pz - g.az - g.tz * c, reach = g.e.w / 2 + 2.5;
        if (dx * dx + dz * dz < reach * reach) list.push(g);
      }
      // the parapet line itself in another carriageway, or asphalt going on beyond it. The road that carries on past a
      // fork at a slight angle touches the line without either, and the parapet must not break off there
      if (D.bridged(e, x + rx * hw * side, z + rz * hw * side, h)) return null;
      // no wall within CLEAR of the middle of another road's lane, where it would reach up into or down onto a car
      if (D.inLane(e, px, pz, CLEAR, (v) => h - v > -0.55 && h - v < WALLED, list)) return null;
      // on the inside of a sharp bend the line can fold back into the road it belongs to
      if (list.some((g) => {
        const u = (px - g.ax) * g.tx + (pz - g.az) * g.tz;
        return g.e === e && u > 0 && u < g.l && Math.abs((px - g.ax) * g.tz - (pz - g.az) * g.tx) < e.w / 2 - 0.1;
      })) return null;
      for (const [o, on] of PROBES) if (taken(list, x + rx * (hw + o) * side, z + rz * (hw + o) * side, y, h, on)) return null;
      return y;
    };
    let before = free(0);
    for (let k = 0; k < n; k++) {
      // a piece stands only if it is clear at both ends and in the middle
      const after = free((k + 1) / n), y = free((k + 0.5) / n);
      const open = before !== null && after !== null && y !== null;
      before = after;
      const s0 = a.s + (b.s - a.s) * k / n, s1 = a.s + (b.s - a.s) * (k + 1) / n;
      if (!open) { run = rail = null; continue; }
      if (run && run[1] === s0) run[1] = s1; else { out.push(run = [s0, s1, false]); rail = null; }
      if (up(y) > 0) {
        if (rail === null) rail = s0;
        if (s1 - rail >= RAIL_MIN) run[2] = true;
      } else rail = null;
    }
  }
  return out;
}

// Leave out every line along the ribbon that its neighbours give to within 8 mm, in all cross sections of the edge
// alike: a flat road is one strip again. (Strips that change from one section to the next would leave hairline cracks.)
function trim(rows) {
  const last = rows[0].f.length - 1, keep = [0];
  for (let j = 2; j <= last; j++) {
    const i = keep[keep.length - 1];
    const fits = rows.every(({ f }) => {
      for (let k = i + 1; k < j; k++) if (Math.abs(f[i][1] + (f[j][1] - f[i][1]) * (k - i) / (j - i) - f[k][1]) > 0.008) return false;
      return true;
    });
    if (!fits) keep.push(j - 1);
  }
  keep.push(last);
  if (keep.length <= last) for (const r of rows) r.f = keep.map((j) => r.f[j]);
  return rows;
}

// leave out every cross section that its neighbours give to within 2 cm, up to LONG m
const LONG = 40;
function thin(rows) {
  const out = [rows[0]];
  for (let i = 0, j; i < rows.length - 1; i = j) {
    const a = rows[i];
    for (j = i + 1; j + 1 < rows.length; j++) {
      const b = rows[j + 1], span = b.c.s - a.c.s;
      if (span > LONG) break;
      const fits = rows.slice(i + 1, j + 1).every((m) => {
        const t = (m.c.s - a.c.s) / span;
        return m.f.every((q, k) => q.every((v, n) => Math.abs(a.f[k][n] + (b.f[k][n] - a.f[k][n]) * t - v) < 0.02));
      });
      if (!fits) break;
    }
    out.push(rows[j]);
  }
  return out;
}

// one pier or a pair at most PIER_GAP apart, never in a road, on a track or through a lower deck
function piers(m, col, D, t, city, e, own, ballast) {
  if (e.len < 6) return;
  const n = Math.ceil(e.len / PIER_GAP), hw = e.w / 2 + SHOULDER, p = e.pts;
  const clear = (x, z, y) => !D.passes(e, x, z, y + 2, 1.1)
    && !ballast.some((poly) => poly.reduce((odd, ring) => odd !== inRing(ring, x, z), false))
    && !city.lLines.some((l) => {
      for (let i = 0; i + 3 < l.length; i += 2) {
        const dx = l[i + 2] - l[i], dz = l[i + 3] - l[i + 1], u = Math.max(0, Math.min(1, ((x - l[i]) * dx + (z - l[i + 1]) * dz) / (dx * dx + dz * dz || 1)));
        if (Math.hypot(x - l[i] - dx * u, z - l[i + 1] - dz * u) < 2.6) return true;
      }
      return false;
    });
  const point = (s) => {
    let i = 0;
    for (; i < p.length - 4; i += 2) {
      const l = Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]);
      if (s <= l) break;
      s -= l;
    }
    const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1], l = Math.hypot(dx, dz) || 1;
    return [p[i] + dx / l * s, p[i + 1] + dz / l * s, dx / l, dz / l];
  };
  for (let k = 0; k < n; k++) {
    for (const shift of [0, -4, 4, -8, 8]) {
      const s = Math.max(1, Math.min(e.len - 1, (k + 0.5) * e.len / n + shift));
      const [x, z, tx, tz] = point(s), y = heightAt(e, s);
      if (y < WALLED) continue;
      if (!own(x, z)) break;
      const stand = (off) => {
        const px = x - tz * off, pz = z + tx * off;
        if (!clear(px, pz, y)) return false;
        m.box(px, pz, 0, y - THICK, 0.6, 0.6, tx, tz, ...CONCRETE, S.plain, col, false);
        return true;
      };
      // one in the middle, else one under each side
      if (!stand(0) && !(hw > 3 && [stand(hw - 0.9), stand(0.9 - hw)].some(Boolean))) continue;
      m.box(x, z, y - THICK - 0.55, y - THICK - 0.01, 0.55, Math.max(1, hw - 0.5), tx, tz, ...SOFFIT, S.plain, null, true);
      break;
    }
  }
}

/** Lamps of the raised streets of tile t: x, z, yaw (the arm points to the road), height of the deck. */
export function deckLamps(t, city) {
  const D = deckModel(city), out = [];
  if (!D) return out;
  for (const e of D.edges) {
    if (!e?.lv || e.cls > 4) continue;
    const p = e.pts;
    for (let k = 0, s0 = 0; k + 3 < p.length; k += 2) {
      const dx = p[k + 2] - p[k], dz = p[k + 3] - p[k + 1], l = Math.hypot(dx, dz);
      for (let s = Math.ceil((s0 - 18) / 42) * 42 + 18; s < s0 + l; s += 42) {
        const u = (s - s0) / (l || 1), y = heightAt(e, s), off = e.w / 2 + 0.05;
        const x = p[k] + dx * u - dz / l * off, z = p[k + 1] + dz * u + dx / l * off;
        if (y <= 0.5 || x < t.x0 || x >= t.x1 || z < t.z0 || z >= t.z1 || D.covered(e, x, z, y, 0.1) || D.pierces(e, x, z, y, 6.4)) continue;
        out.push(x, z, Math.atan2(-dz / l, dx / l), y);
      }
      s0 += l;
    }
  }
  return out;
}
