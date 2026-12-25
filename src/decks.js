// Raised roads (PLAN.md "Phase 5: road levels"): everything is built from the graph edges that carry heights (edge.lv),
// into the tile's own mesh and collision. Runs in the worker; pure, importable from Node.
// A tile draws the pieces whose middle lies in it, so neighbours agree without seeing each other.
import { S, inRing } from './city.worker.js';
import { heightAt } from './regions.js';

const THICK = 0.9, PARAPET = 0.85, CAP = 0.25; // deck, parapet, its width
const SHOULDER = 0.35; // past the carriageway, as much as the map takes away from the ground under a deck
const LIFT = 0.008; // the deck's asphalt over ground asphalt at a ramp's foot
const SAME = 2.2; // heights closer than this are one level: the roads join
const BLEND = 4; // m in which a joining road eases back to its own height
const WALLED = 2.5; // a ramp lower than this stands on a wall, not on air
const STEP = 6, OPEN = 18, PIER_GAP = 26, CELL = 32, REACH = 20;
const ASPHALT = [90, 85, 80], CONCRETE = [170, 166, 157], SOFFIT = [128, 124, 118];

// which of two roads that run into each other keeps its height (and the paint, as in meshMarks)
const beats = (a, b) => (a.cls !== b.cls ? a.cls < b.cls : a.w !== b.w ? a.w > b.w : a.len !== b.len ? a.len > b.len
  : a.pts[0] !== b.pts[0] ? a.pts[0] < b.pts[0] : a.pts[1] < b.pts[1]);

const models = new WeakMap();
/** The road levels round one tile, or null where every road is on the ground. */
export function deckModel(city) {
  let m = models.get(city);
  if (m !== undefined) return m;
  const edges = city.graph.edges;
  if (!edges.some((e) => e?.lv)) { models.set(city, null); return null; }
  const grid = new Map(), ends = new Map();
  for (const e of edges) {
    if (!e) continue;
    const p = e.pts;
    for (let k = 0, s0 = 0; k + 3 < p.length; k += 2) {
      const l = Math.hypot(p[k + 2] - p[k], p[k + 3] - p[k + 1]);
      if (l < 0.02) continue;
      const g = { e, s0, ax: p[k], az: p[k + 1], tx: (p[k + 2] - p[k]) / l, tz: (p[k + 3] - p[k + 1]) / l, l };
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
  // the height the surface of road e is drawn at, at a point of its own ribbon s metres along it: where it runs into a
  // road that beats it, that road's height, easing back to its own beside it
  const surface = (e, s, x, z) => {
    const own = heightAt(e, s);
    let best = null, by = 0, bd = 0;
    for (const g of near(x, z)) {
      const o = g.e;
      if (o === e || !beats(o, e)) continue;
      const { d, y } = at(g, x, z), reach = o.w / 2 + SHOULDER + BLEND;
      if (d >= reach || Math.abs(y - own) >= SAME || (!o.lv && own >= 0.6)) continue;
      const inside = d - o.w / 2 - SHOULDER;
      if (!best || (o !== best ? beats(o, best) && inside < BLEND : d < bd)) { best = o; by = y; bd = d; }
    }
    if (!best) return own;
    const t = Math.max(0, Math.min(1, (bd - best.w / 2 - SHOULDER) / BLEND));
    return by + (own - by) * t;
  };
  // is (x, z) at height y on the carriageway of a road other than e, so that nothing may be stood up there?
  const covered = (e, x, z, y) => near(x, z).some((g) => {
    const o = g.e;
    if (o === e || (!o.lv && y >= 1)) return false;
    const h = at(g, x, z);
    return h.d < o.w / 2 - 0.15 && Math.abs(h.y - y) < SAME;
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
  models.set(city, m = { edges, ends, near, surface, covered, passes, blocks });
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
  const [dx, dz] = away(e, end);
  let best = -0.7, found = null;
  for (const o of m.ends.get(end ? e.b : e.a)) {
    if (o.e === e) continue;
    const [ox, oz] = away(o.e, o.end), dot = dx * ox + dz * oz;
    if (dot < best) { best = dot; found = [ox, oz]; }
  }
  return found;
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
  // short where another road runs alongside (a gore bends the surface), long on the open deck
  const busy = (s) => {
    let i = 0;
    while (i < n - 2 && s > cum[i + 1]) i++;
    const u = (s - cum[i]) / (cum[i + 1] - cum[i] || 1), x = p[i * 2] + (p[i * 2 + 2] - p[i * 2]) * u, z = p[i * 2 + 1] + (p[i * 2 + 3] - p[i * 2 + 1]) * u;
    const [tx, tz] = dir(i);
    return m.near(x, z).some((g) => {
      if (g.e === e || Math.abs(tx * g.tx + tz * g.tz) < 0.25) return false;
      const v = (x - g.ax) * g.tx + (z - g.az) * g.tz;
      if (v < 0.5 || v > g.l - 0.5) return false;
      const side = Math.abs((x - g.ax) * g.tz - (z - g.az) * g.tx);
      return side > 0.6 && side < (e.w + g.e.w) / 2 + BLEND && Math.abs(heightAt(g.e, g.s0 + v) - heightAt(e, s)) < SAME;
    });
  };
  const stations = [0];
  for (const s of marks) {
    const last = stations[stations.length - 1];
    if (s - last < 0.4) continue;
    const step = busy((last + s) / 2) || busy(last + 1) || busy(s - 1) ? STEP : OPEN, k = Math.ceil((s - last) / step);
    for (let i = 1; i <= k; i++) stations.push(last + (s - last) * i / k);
  }
  stations[stations.length - 1] = len;
  let i = 0;
  return stations.map((s, k) => {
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
    return { s, x, z, rx, rz };
  });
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
export function meshDecks(m, col, t, city, simple) {
  const D = deckModel(city);
  if (!D) return;
  const own = (x, z) => x >= t.x0 && x < t.x1 && z >= t.z0 && z < t.z1;
  const ballast = t.layers[4];
  // the parts [t0, t1] of a side from P to Q that are not on another carriageway
  const open = (e, P, Q, a, b, side) => {
    const dx = Q[0] - P[0], dz = Q[2] - P[2], len = Math.hypot(dx, dz), mx = (P[0] + Q[0]) / 2, mz = (P[2] + Q[2]) / 2;
    const alone = !D.near(mx, mz).some((g) => {
      if (g.e === e) return false;
      const u = Math.max(0, Math.min(g.l, (mx - g.ax) * g.tx + (mz - g.az) * g.tz));
      return Math.hypot(mx - g.ax - g.tx * u, mz - g.az - g.tz * u) < g.e.w / 2 + len / 2;
    });
    if (alone) return WHOLE;
    const n = Math.max(1, Math.ceil(len / 1.5)), out = [];
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n, x = P[0] + dx * t - (a.rx + b.rx) / 2 * 0.1 * side, z = P[2] + dz * t - (a.rz + b.rz) / 2 * 0.1 * side;
      if (D.covered(e, x, z, P[1] + (Q[1] - P[1]) * t)) continue;
      const last = out[out.length - 1];
      if (last && last[1] === i / n) last[1] = (i + 1) / n; else out.push([i / n, (i + 1) / n]);
    }
    return out;
  };
  const nodes = new Map(); // raised nodes where a road turns off or ends: -> [half width]
  for (const e of D.edges) {
    if (!e?.lv) continue;
    const hw = e.w / 2 + SHOULDER, S0 = sections(D, e);
    let prev = null;
    const row = (c) => {
      // left, middle, right of the ribbon, each at the height it is drawn
      const out = [-1, 0, 1].map((k) => {
        const x = c.x + c.rx * hw * k, z = c.z + c.rz * hw * k;
        return [x, D.surface(e, c.s, x, z), z];
      });
      return { c, p: out };
    };
    for (let i = 0; i + 1 < S0.length; i++) {
      const a = S0[i], b = S0[i + 1];
      if (!own((a.x + b.x) / 2, (a.z + b.z) / 2)) { prev = null; continue; }
      if (Math.max(heightAt(e, a.s), heightAt(e, b.s)) <= 0.02) { prev = null; continue; }
      const A = prev?.c === a ? prev : row(a), B = prev = row(b);
      // the asphalt, two strips so that a gore can twist
      const flat = [A, B].every((r) => Math.abs(r.p[1][1] - (r.p[0][1] + r.p[2][1]) / 2) < 0.02);
      for (let k = 0; k < (flat ? 1 : 2); k++) {
        const q = (flat ? [A.p[0], B.p[0], B.p[2], A.p[2]] : [A.p[k], B.p[k], B.p[k + 1], A.p[k + 1]]).map(([x, y, z]) => [x, y + LIFT, z]);
        for (const [u, v, w] of [[q[0], q[1], q[2]], [q[0], q[2], q[3]]]) {
          m.tri(u, v, w, ...ASPHALT, S.asphalt);
          const up = (v[2] - u[2]) * (w[0] - u[0]) - (v[0] - u[0]) * (w[2] - u[2]) >= 0;
          col.tri(...u, ...(up ? v : w), ...(up ? w : v));
        }
      }
      const high = Math.max(A.p[0][1], A.p[2][1], B.p[0][1], B.p[2][1]);
      if (high <= 0.15) continue;
      const wall = high < WALLED && !D.passes(e, (a.x + b.x) / 2, (a.z + b.z) / 2, high, hw);
      for (const [k, side] of [[0, -1], [2, 1]]) {
        const P = A.p[k], Q = B.p[k];
        const nx = (a.rx + b.rx) * side, nz = (a.rz + b.rz) * side;
        for (const [t0, t1] of open(e, P, Q, a, b, side)) {
          const mix = (u, v, t) => u + (v - u) * t;
          const at = (t) => [mix(P[0], Q[0], t), mix(P[1], Q[1], t), mix(P[2], Q[2], t)];
          const p = at(t0), q = at(t1), top = Math.max(p[1], q[1]);
          const foot = (y) => (wall ? 0 : y - THICK);
          const p1 = p[1] + up(p[1]), q1 = q[1] + up(q[1]);
          quad(m, [p[0], foot(p[1]), p[2]], [q[0], foot(q[1]), q[2]], [q[0], q1, q[2]], [p[0], p1, p[2]], nx, 0, nz, CONCRETE, S.plain);
          if (!simple && top > 0.6) {
            // a sloped inner face meets the outer one at the top, like a concrete barrier
            const pi = [p[0] - mix(a.rx, b.rx, t0) * CAP * side, p[2] - mix(a.rz, b.rz, t0) * CAP * side];
            const qi = [q[0] - mix(a.rx, b.rx, t1) * CAP * side, q[2] - mix(a.rz, b.rz, t1) * CAP * side];
            quad(m, [pi[0], p[1], pi[1]], [qi[0], q[1], qi[1]], [q[0], q1, q[2]], [p[0], p1, p[2]], -nx, 1, -nz, CONCRETE, S.plain);
          }
          if (top > 0.3) col.wall(p[0], p[2], q[0], q[2], wall ? 0 : Math.min(p[1], q[1]) - THICK, top + up(top));
        }
      }
      if (!wall && !simple) {
        const under = [A.p[0], B.p[0], B.p[2], A.p[2]].map(([x, y, z]) => [x, y - THICK, z]);
        quad(m, ...under, 0, -1, 0, SOFFIT, S.under);
        const [u, v, w, x] = under;
        for (const [p, q, r] of [[u, v, w], [u, w, x]]) {
          const up = (q[2] - p[2]) * (r[0] - p[0]) - (q[0] - p[0]) * (r[2] - p[2]) >= 0;
          col.tri(...p, ...(up ? r : q), ...(up ? q : r)); // facing down: stops rays, never stood on
        }
      }
    }
    // where the road turns sharply or ends at a raised node, a round end closes the gap
    for (const [node, end] of [[e.a, 0], [e.b, 1]]) {
      if (city.graph.ny[node] > 0.15 && D.ends.get(node).length > 1 && !partner(D, e, end)) {
        const q = end ? e.pts.length - 2 : 0, had = nodes.get(node);
        if (own(e.pts[q], e.pts[q + 1])) nodes.set(node, { x: e.pts[q], z: e.pts[q + 1], r: Math.min(hw, had?.r ?? hw) });
      }
    }
    if (!simple) piers(m, col, D, t, city, e, own, ballast);
  }
  for (const [node, { x, z, r }] of nodes) {
    const y = city.graph.ny[node] + LIFT - 0.001;
    for (let k = 0; k < 12; k++) {
      const a = k * Math.PI / 6, b = (k + 1) * Math.PI / 6;
      m.tri([x, y, z], [x + Math.cos(a) * r, y, z + Math.sin(a) * r], [x + Math.cos(b) * r, y, z + Math.sin(b) * r], ...ASPHALT, S.asphalt);
    }
  }
}

// no parapet at the foot of a ramp; full height from 1.1 m
const up = (y) => PARAPET * Math.max(0, Math.min(1, (y - 0.6) / 0.5));
const WHOLE = [[0, 1]];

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
        if (y <= 0.5 || x < t.x0 || x >= t.x1 || z < t.z0 || z >= t.z1 || D.covered(e, x, z, y)) continue;
        out.push(x, z, Math.atan2(-dz / l, dx / l), y);
      }
      s0 += l;
    }
  }
  return out;
}
