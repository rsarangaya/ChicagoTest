// Clipping checks for one tile: the source tile, what tileJob made of it, and the worker's extras (AUDIT.list).
// Used by tools/audit_city.mjs (all regions) and tools/test_collision.mjs (a sample).
import { Collision } from '../src/collision.js';
import { STATIONS } from '../src/cta.js';

export const TREE_R = 1.9; // canopy radius at scale 1

const inRing = (r, x, z) => {
  let c = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    if ((r[i + 1] > z) !== (r[j + 1] > z) && x < (r[j] - r[i]) * (z - r[i + 1]) / (r[j + 1] - r[i + 1]) + r[i]) c = !c;
  }
  return c;
};
const inPolys = (polys, x, z) => polys.some((p) => p.reduce((c, r) => c !== inRing(r, x, z), false));
const ringDist = (r, x, z) => {
  let best = Infinity;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    const ax = r[j], az = r[j + 1], dx = r[i] - ax, dz = r[i + 1] - az, l2 = dx * dx + dz * dz;
    let t = l2 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return best;
};
// buildings by 32 m cell
function grid(buildings) {
  const g = new Map();
  for (const b of buildings) {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (let i = 0; i < b.ring.length; i += 2) {
      x0 = Math.min(x0, b.ring[i]); x1 = Math.max(x1, b.ring[i]); z0 = Math.min(z0, b.ring[i + 1]); z1 = Math.max(z1, b.ring[i + 1]);
    }
    b.box = [x0, z0, x1, z1];
    for (let cz = Math.floor((z0 - 3) / 32); cz <= Math.floor((z1 + 3) / 32); cz++) {
      for (let cx = Math.floor((x0 - 3) / 32); cx <= Math.floor((x1 + 3) / 32); cx++) {
        const k = `${cx},${cz}`;
        if (!g.has(k)) g.set(k, []);
        g.get(k).push(b);
      }
    }
  }
  return (x, z) => g.get(`${Math.floor(x / 32)},${Math.floor(z / 32)}`) || [];
}

// The lines cars drive along: a quarter of the width either side of a two-way street, the middle of a one-way one.
export function laneSegments(edges) {
  const out = [];
  for (const e of edges) {
    // half a metre short of each end: a road that stops at a wall (a garage door) does not cross it
    const p = Array.from(e.pts), n = p.length;
    for (const [i, j] of [[0, 2], [n - 2, n - 4]]) {
      const dx = p[j] - p[i], dz = p[j + 1] - p[i + 1], l = Math.hypot(dx, dz);
      if (l > 0.5) { p[i] += dx / l * 0.5; p[i + 1] += dz / l * 0.5; }
    }
    for (const off of e.oneway ? [0] : [-e.w / 4, e.w / 4]) {
      for (let i = 0; i + 3 < p.length; i += 2) {
        const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1], l = Math.hypot(dx, dz);
        if (!l) continue;
        const ox = -dz / l * off, oz = dx / l * off;
        out.push([p[i] + ox, p[i + 1] + oz, p[i + 2] + ox, p[i + 3] + oz]);
      }
    }
  }
  return out;
}
const crosses = (ax, az, bx, bz, [cx, cz, dx, dz]) => {
  const side = (px, pz, qx, qz, rx, rz) => Math.sign((qx - px) * (rz - pz) - (qz - pz) * (rx - px));
  return side(ax, az, bx, bz, cx, cz) * side(ax, az, bx, bz, dx, dz) < 0 && side(cx, cz, dx, dz, ax, az) * side(cx, cz, dx, dz, bx, bz) < 0;
};

export function auditTile(t, out, extras, stats, lanes = []) {
  const hit = (name, size = 1, x = 0, z = 0) => {
    stats.count[name] = (stats.count[name] || 0) + 1;
    const w = stats.worst[name] ||= [];
    if (w.length < 5 || size > w[w.length - 1][0]) {
      w.push([+size.toFixed(2), Math.round(x), Math.round(z)]);
      w.sort((a, b) => b[0] - a[0]);
      if (w.length > 5) w.pop();
    }
  };
  const total = (name, n) => { stats.count[name] = (stats.count[name] || 0) + n; };
  const near = grid(t.buildings);
  const road = t.layers[0];
  const solid = (b) => b.lo < 3 && b.hi > 1.5;
  const inBuilding = (x, z, y, skip) => near(x, z).find((b) => b !== skip && b.lo < y && b.hi > y && inRing(b.ring, x, z));
  const onRoad = (x, z) => inPolys(road, x, z);

  // ---- generated furniture
  const trees = out.trees, lamps = out.lamps, posts = out.posts;
  total('n trees', trees.length / 4); total('n lamps', lamps.length / 3); total('n signal posts', posts.length / 4);
  const col = new Collision();
  col.addTile(out.col);
  const solidAt = (x, z) => col.push({ x, z }, 0.3, 0.5, 1.7);
  const points = [];
  for (let i = 0; i < trees.length; i += 4) points.push([trees[i], trees[i + 1], 'tree']);
  for (let i = 0; i < lamps.length; i += 3) points.push([lamps[i], lamps[i + 1], 'lamp']);
  for (let i = 0; i < posts.length; i += 4) points.push([posts[i], posts[i + 1], 'signal']);
  const poles = extras.filter((e) => e.type === 'pole');
  for (const p of poles) points.push([p.x, p.z, 'pole']);
  const cells = new Map();
  for (const p of points) {
    const cx = Math.floor(p[0] / 4), cz = Math.floor(p[1] / 4);
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      for (const q of cells.get(`${cx + dx},${cz + dz}`) || []) {
        const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
        if (d < (p[2] === 'tree' && q[2] === 'tree' ? 1.6 : 0.8)) hit(`post overlap ${[p[2], q[2]].sort().join('/')}`, 1.6 - d, p[0], p[1]);
      }
    }
    const k = `${cx},${cz}`;
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k).push(p);
  }
  for (let i = 0; i < trees.length; i += 4) {
    const x = trees[i], z = trees[i + 1], R = TREE_R * trees[i + 2];
    if (inBuilding(x, z, 1)) { hit('tree trunk in building', 1, x, z); continue; }
    if (onRoad(x, z)) hit('tree trunk in road', 1, x, z);
    for (const b of near(x, z)) {
      if (!(b.hi > 2.5 && b.lo < 4)) continue;
      const d = inRing(b.ring, x, z) ? 0 : ringDist(b.ring, x, z);
      if (d < R * 0.75 - 0.03) { hit('tree canopy through facade', R - d, x, z); break; }
    }
    if (near(x, z).some((b) => b.lo >= 4 && b.lo < 7 && inRing(b.ring, x, z))) hit('tree through L deck', 1, x, z);
    if (!col.push({ x, z }, 0.4, 0.5, 1.7)) hit('tree trunk without collision', 1, x, z); // a thick trunk's walls are 0.38 from its middle
  }
  for (let i = 0; i < lamps.length; i += 3) {
    const x = lamps[i], z = lamps[i + 1], a = lamps[i + 2];
    const hx = x - Math.sin(a) * 1.45, hz = z - Math.cos(a) * 1.45; // the head: local -z
    if (inBuilding(x, z, 1)) hit('lamp in building', 1, x, z);
    else if (inBuilding(hx, hz, 6.25)) hit('lamp arm in building', 1, x, z);
    if (onRoad(x, z)) hit('lamp in road', 1, x, z);
    if (near(x, z).some((b) => b.lo >= 4 && b.lo < 6.5 && (inRing(b.ring, x, z) || inRing(b.ring, hx, hz)))) hit('lamp through L deck', 1, x, z);
    if (!solidAt(x, z)) hit('lamp post without collision', 1, x, z);
  }
  for (let i = 0; i < posts.length; i += 4) {
    const x = posts[i], z = posts[i + 1];
    if (inBuilding(x, z, 1)) hit('signal in building', 1, x, z);
    if (onRoad(x, z)) hit('signal in road', 1, x, z);
    if (!solidAt(x, z)) hit('signal post without collision', 1, x, z);
  }
  if (out.signs) {
    const s = out.signs.boxes;
    total('n sign boxes', s.length / 8);
    for (let o = 0; o < s.length; o += 8) if (inBuilding(s[o], s[o + 2], s[o + 1])) hit('street sign in building', 1, s[o], s[o + 2]);
  }
  // ---- everything that stands on the ground: not in a roadway or water, not in a building, not on a crossing
  const ground = [...t.layers.slice(0, 5), ...(t.lots ?? []).map((l) => [l[1]])].flat();
  const mine = (x, z) => x >= t.x0 && x < t.x1 && z >= t.z0 && z < t.z1;
  const onCrossing = (x, z) => (out.crossings || []).some((c) => {
    const d = (x - c.x) * c.dx + (z - c.z) * c.dz, lat = (z - c.z) * c.dx - (x - c.x) * c.dz;
    return d > c.D - 0.3 && d < c.D + 3.1 && lat > c.lo - 0.3 && lat < c.hi + 0.3;
  });
  // r: how far it reaches; wall: also test for a building there
  const stand = (kind, x, z, r = 0.1, wall = true) => {
    const around = [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]].map(([a, b]) => [x + a, z + b]);
    total(`n stand ${kind}`, 1);
    if (around.some(([a, b]) => onRoad(a, b))) hit(`stand ${kind}: in roadway`, 1, x, z);
    else if (mine(x, z) && !inPolys(ground, x, z) && !ground.some((p) => inPolys([p], x, z))) hit(`stand ${kind}: over water or no ground`, 1, x, z);
    if (wall && around.some(([a, b]) => inBuilding(a, b, 1))) hit(`stand ${kind}: in building`, 1, x, z);
    if (onCrossing(x, z)) hit(`stand ${kind}: on crossing`, 1, x, z);
  };
  for (let i = 0; i < trees.length; i += 4) stand('tree', trees[i], trees[i + 1], 0.2);
  for (let i = 0; i < lamps.length; i += 3) stand('lamp', lamps[i], lamps[i + 1], 0.12);
  for (let i = 0; i < posts.length; i += 4) stand('signal', posts[i], posts[i + 1], 0.12);
  for (const e of extras) if (e.type === 'pole' || e.type === 'stoop') stand(e.type, e.x, e.z, 0.13, false);
  if (out.signs) {
    const s = out.signs.boxes;
    // posts are the thin tall boxes that reach down to the pavement
    for (let o = 0; o < s.length; o += 8) if (s[o + 4] < 0.2 && s[o + 1] - s[o + 5] / 2 < 0.3) stand('sign post', s[o], s[o + 2], 0.07);
  }
  // road sign faces: each on a post, clear of walls
  const thin = out.signs ? out.signs.boxes : [];
  for (let i = 0; i < (out.road?.length || 0); i += 7) {
    const [x, y, z] = out.road.subarray(i, i + 3);
    total(`n road sign face ${out.road[i + 6]}`, 1);
    let held = false;
    for (let o = 0; o < thin.length && !held; o += 8) held = thin[o + 4] < 0.1 && Math.hypot(thin[o] - x, thin[o + 2] - z) < 0.1 && thin[o + 5] >= y;
    if (!held) hit('road sign floating', 1, x, z);
    if (inBuilding(x, z, y)) hit('road sign in building', 1, x, z);
  }
  {
    const things = [];
    for (let i = 0; i < trees.length; i += 4) things.push([trees[i], trees[i + 1], 0.2, 'tree']);
    for (let i = 0; i < lamps.length; i += 3) things.push([lamps[i], lamps[i + 1], 0.1, 'lamp']);
    for (let i = 0; i < posts.length; i += 4) things.push([posts[i], posts[i + 1], 0.1, 'signal']);
    for (let i = 0; i < (out.cans?.length || 0); i += 3) things.push([out.cans[i], out.cans[i + 1], 0.32, 'can']);
    for (let i = 0; i < (out.benches?.length || 0); i += 3) {
      const [x, z, a] = out.benches.subarray(i, i + 3);
      for (const k of [-0.6, 0, 0.6]) things.push([x + Math.cos(a) * k, z - Math.sin(a) * k, 0.28, 'bench']);
    }
    // a stop sign is a road sign face 0; the other posts are sign posts too
    const stops = [];
    for (let i = 0; i < (out.road?.length || 0); i += 7) if (out.road[i + 6] === 0) stops.push(out.road[i], out.road[i + 2]);
    const b = out.signs?.boxes ?? [];
    for (let o = 0; o < b.length; o += 8) {
      if (!(b[o + 4] < 0.2 && b[o + 1] - b[o + 5] / 2 < 0.3)) continue;
      let stop = false;
      for (let i = 0; i < stops.length && !stop; i += 2) stop = Math.hypot(stops[i] - b[o], stops[i + 1] - b[o + 2]) < 0.1;
      if (stop) total('n stop sign posts', 1);
      for (const [x, z, r, kind] of things) if (Math.hypot(x - b[o], z - b[o + 2]) < r + 0.04) hit(`overlap ${stop ? 'stop sign' : 'sign post'}/${kind}`, 1, x, z);
    }
  }
  for (let i = 0; i < (out.cans?.length || 0); i += 3) stand('trash can', out.cans[i], out.cans[i + 1], 0.32);
  for (let i = 0; i < (out.benches?.length || 0); i += 3) {
    const [x, z, a] = out.benches.subarray(i, i + 3);
    for (const k of [-0.8, 0.8]) stand('bench end', x + Math.cos(a) * k, z - Math.sin(a) * k, 0.25);
  }
  for (const st of STATIONS) {
    for (const f of st.stairs) if (mine(f.x, f.z)) stand('station stair foot', f.x, f.z, 0.5, false);
    if (st.entrance && mine(st.entrance.x, st.entrance.z)) stand('subway entrance', st.entrance.x, st.entrance.z, 0.8, false);
    for (const h of st.houses || []) {
      if (h.y0 > 1 || !mine(h.x, h.z)) continue;
      for (const [a, o] of [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 0]]) {
        stand('station house corner', h.x + h.nz * a * h.w * 0.48 + h.nx * o * h.d * 0.48, h.z - h.nx * a * h.w * 0.48 + h.nz * o * h.d * 0.48, 0.05, false);
      }
    }
  }

  for (const e of extras) {
    total(`n ${e.type}`, 1);
    const u = [e.ux, e.uz], v = [-e.uz, e.ux];
    let inOther = false, road_ = false;
    for (const [a, b] of e.type === 'pole' ? [[0, 0]] : [[0, 0], [0.9, 0.9], [-0.9, 0.9], [0.9, -0.9], [-0.9, -0.9]]) {
      const x = e.x + u[0] * a * e.hx + v[0] * b * e.hz, z = e.z + u[1] * a * e.hx + v[1] * b * e.hz;
      if (inBuilding(x, z, (e.y0 + e.y1) / 2, e.own)) inOther = true;
      if (e.y0 < 1 && onRoad(x, z)) road_ = true;
    }
    if (inOther) hit(`${e.type} inside another building`, 1, e.x, e.z);
    if (road_) hit(`${e.type} in road`, 1, e.x, e.z);
  }

  // ---- map data
  total('n buildings', t.buildings.length);
  // lane pieces by 32 m cell
  const laneCells = new Map();
  for (const s of lanes) {
    for (let cz = Math.floor(Math.min(s[1], s[3]) / 32); cz <= Math.floor(Math.max(s[1], s[3]) / 32); cz++) {
      for (let cx = Math.floor(Math.min(s[0], s[2]) / 32); cx <= Math.floor(Math.max(s[0], s[2]) / 32); cx++) {
        const k = `${cx},${cz}`;
        if (!laneCells.has(k)) laneCells.set(k, []);
        laneCells.get(k).push(s);
      }
    }
  }
  const wallAcrossLane = (b) => {
    const r = b.ring;
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      for (let cz = Math.floor(Math.min(r[i + 1], r[j + 1]) / 32); cz <= Math.floor(Math.max(r[i + 1], r[j + 1]) / 32); cz++) {
        for (let cx = Math.floor(Math.min(r[i], r[j]) / 32); cx <= Math.floor(Math.max(r[i], r[j]) / 32); cx++) {
          if ((laneCells.get(`${cx},${cz}`) || []).some((s) => crosses(r[j], r[j + 1], r[i], r[i + 1], s))) return [(r[i] + r[j]) / 2, (r[i + 1] + r[j + 1]) / 2];
        }
      }
    }
    return null;
  };
  const layers = t.layers;
  for (const b of t.buildings) {
    if (!solid(b) || b.ring.length < 6) continue;
    const n = b.ring.length / 2;
    let cx = 0, cz = 0;
    for (let i = 0; i < n; i++) { cx += b.ring[i * 2] / n; cz += b.ring[i * 2 + 1] / n; }
    const pts = [[cx, cz]];
    for (let i = 0; i < n; i++) pts.push([(b.ring[i * 2] * 0.85 + cx * 0.15), (b.ring[i * 2 + 1] * 0.85 + cz * 0.15)]);
    const inside = pts.filter(([x, z]) => inRing(b.ring, x, z));
    const area = (b.box[2] - b.box[0]) * (b.box[3] - b.box[1]);
    const inRoad = inside.filter(([x, z]) => onRoad(x, z)).length;
    const wall = wallAcrossLane(b);
    if (wall) hit('MAP building wall across a lane', area, ...wall);
    if (inRoad > inside.length * 0.4) hit('MAP building standing in road', area, cx, cz);
    else if (inRoad) hit('MAP building edge over road', area, cx, cz);
    if (inside.length && cx >= t.x0 && cx < t.x1 && cz >= t.z0 && cz < t.z1 && !inside.some(([x, z]) => layers.some((l) => inPolys(l, x, z)) || inPolys((t.lots || []).map((l) => l[1]), x, z))) hit('MAP building in water', area, cx, cz);
    for (const o of near(cx, cz)) {
      if (o === b || !solid(o) || !inRing(b.ring, cx, cz) || !inRing(o.ring, cx, cz)) continue;
      if (Math.min(b.hi, o.hi) - Math.max(b.lo, o.lo) < 0.3) continue;
      hit('MAP overlapping buildings', Math.min(area, (o.box[2] - o.box[0]) * (o.box[3] - o.box[1])), cx, cz);
      break;
    }
  }

  // ---- drawn triangles: coplanar pairs, and what collision says about them
  const { position: P, index: I, tint: T } = out.mesh;
  const vert = new Map(), walls = new Map(), flats = new Map();
  for (let k = 0; k < I.length; k += 3) {
    const a = I[k], b = I[k + 1], c = I[k + 2];
    const X = [P[a * 3] + out.ox, P[b * 3] + out.ox, P[c * 3] + out.ox], Y = [P[a * 3 + 1], P[b * 3 + 1], P[c * 3 + 1]];
    const Z = [P[a * 3 + 2] + out.oz, P[b * 3 + 2] + out.oz, P[c * 3 + 2] + out.oz];
    const ux = X[1] - X[0], uy = Y[1] - Y[0], uz = Z[1] - Z[0], vx = X[2] - X[0], vy = Y[2] - Y[0], vz = Z[2] - Z[0];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz);
    if (l < 1e-4) continue;
    const st = T[a * 4 + 3];
    const mx = (X[0] + X[1] + X[2]) / 3, mz = (Z[0] + Z[1] + Z[2]) / 3;
    if (ny / l > 0.999 && st === 6) { // flat roofs
      const h = Math.round(Y[0] * 100);
      if (!flats.has(h)) flats.set(h, []);
      flats.get(h).push([X, Z, mx, mz, l / 2]);
    }
    if (Math.abs(ny / l) > 0.05) continue;
    // one record per vertical triangle: its footprint segment and height span
    let i0 = 0, i1 = 1, d = -1;
    for (const [p, q] of [[0, 1], [1, 2], [0, 2]]) { const e = Math.hypot(X[p] - X[q], Z[p] - Z[q]); if (e > d) { d = e; i0 = p; i1 = q; } }
    const seg = { ax: X[i0], az: Z[i0], bx: X[i1], bz: Z[i1], y0: Math.min(...Y), y1: Math.max(...Y), len: d, st };
    const key = `${Math.round(X[0] * 100)},${Math.round(Y[0] * 100)},${Math.round(Z[0] * 100)},${Math.round(X[1] * 100)},${Math.round(Y[1] * 100)},${Math.round(Z[1] * 100)},${Math.round(X[2] * 100)},${Math.round(Y[2] * 100)},${Math.round(Z[2] * 100)}`;
    if (walls.has(key)) hit('z-fight duplicate wall triangles', d, mx, mz);
    walls.set(key, 1);
    for (let cz = Math.floor((Math.min(seg.az, seg.bz) - 0.3) / 8); cz <= Math.floor((Math.max(seg.az, seg.bz) + 0.3) / 8); cz++) {
      for (let cx = Math.floor((Math.min(seg.ax, seg.bx) - 0.3) / 8); cx <= Math.floor((Math.max(seg.ax, seg.bx) + 0.3) / 8); cx++) {
        const k2 = `${cx},${cz}`;
        if (!vert.has(k2)) vert.set(k2, []);
        vert.get(k2).push(seg);
      }
    }
    // walk-through: a drawn upright surface at body height with no wall behind it
    if (seg.y0 < 1.2 && seg.y1 > 0.9 && d > 0.12) {
      const q = { x: mx, z: mz };
      if (!col.push(q, 0.3, 0.6, 1.5)) hit('walk-through wall (drawn, no collision)', d, mx, mz);
    }
  }
  for (const list of flats.values()) {
    for (let i = 0; i < list.length; i++) {
      const [, , x, z, area] = list[i];
      if (area < 2) continue;
      for (let j = i + 1; j < list.length; j++) {
        const [X, Z] = list[j];
        const s = (a, b) => (X[b] - X[a]) * (z - Z[a]) - (Z[b] - Z[a]) * (x - X[a]);
        const p = s(0, 1), q = s(1, 2), r = s(2, 0);
        if ((p > 0.05 && q > 0.05 && r > 0.05) || (p < -0.05 && q < -0.05 && r < -0.05)) { hit('z-fight coplanar roofs', area, x, z); break; }
      }
    }
  }
  // invisible walls: collision at body height with nothing drawn there
  const C = out.col.walls;
  for (let o = 0; o < C.length; o += 6) {
    if (C[o + 4] > 1.2 || C[o + 5] < 0.9) continue;
    const len = Math.hypot(C[o + 2] - C[o], C[o + 3] - C[o + 1]);
    if (len < 0.45) continue; // posts and trunks: the instanced props draw them
    const x = (C[o] + C[o + 2]) / 2, z = (C[o + 1] + C[o + 3]) / 2;
    const drawn = (vert.get(`${Math.floor(x / 8)},${Math.floor(z / 8)}`) || []).some((s) => {
      const dx = s.bx - s.ax, dz = s.bz - s.az, l2 = dx * dx + dz * dz || 1;
      const u = Math.max(0, Math.min(1, ((x - s.ax) * dx + (z - s.az) * dz) / l2));
      return Math.hypot(x - s.ax - dx * u, z - s.az - dz * u) < 0.2 && s.y0 < 1.5 && s.y1 > 0.6;
    });
    if (!drawn) hit('invisible wall (collision, not drawn)', len, x, z);
  }
}
