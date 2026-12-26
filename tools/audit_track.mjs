// The space the trains ride in, along every line, against what the map draws: buildings, structure boxes, road decks
// and ground (tiles as the game meshes them, the track's own ribbons left out) and the landmarks of src/sites.js.
// Per line, metres of track where
//   inside   something drawn is within a car's half width + 0.15 m, from 0.35 m above the rails to 3.65 m
//   floating no deck, earth or ground is within 0.3 m under the rails
//   sunk     the rails are more than 0.5 m below ground outside a tunnel span with no roof or walls over the way down
// node tools/audit_track.mjs [--list] [--json=file]     (station fittings: tools/audit_stations.mjs)
// --json writes the floating samples for tools/trackbed.py
import fs from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { openSource, tileJob, regionsFor, TILE } from '../src/regions.js';
import { LINES } from '../src/cta.js';
import { S } from '../src/city.worker.js';
import { build as buildKimball } from '../src/kimball.js';

const LIST = process.argv.includes('--list');
const HALF = 1.5, LOWER = 1.45, LO = 0.35, HI = 3.65, STEP = 1, CELL = 4;

// samples every STEP m of every line; lines that share a stretch share its samples
const samples = new Map(), lines = [];
for (const L of LINES) {
  const p = L.pts, mine = [];
  let s = 0, next = 0;
  for (let i = 0; i + 3 < p.length; i += 2) {
    const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1], l = Math.hypot(dx, dz), k = i / 2;
    if (!l) continue;
    for (; next < s + l; next += STEP) {
      const t = (next - s) / l, x = p[i] + dx * t, z = p[i + 1] + dz * t, y = L.y[k] + (L.y[k + 1] - L.y[k]) * t;
      const tunnel = L.tunnel.some(([a, b]) => next >= a - 1 && next <= b + 1);
      const key = `${Math.round(x)},${Math.round(z)},${Math.round(y)},${tunnel | 0},${Math.abs(dx) > Math.abs(dz) | 0}`;
      let q = samples.get(key);
      if (!q) samples.set(key, q = { x, z, y, dx: dx / l, dz: dz / l, tunnel, inside: null, held: y <= 0.42 });
      mine.push(q);
    }
    s += l;
  }
  lines.push({ name: `${L.name} to ${L.dest}`, mine });
}

// ------------------------------------------------------------ the map's triangles near the track
const byTile = new Map(), near = new Set();
const cell = (x, z) => `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`;
for (const q of samples.values()) {
  if (q.tunnel) continue;
  const k = `${Math.floor(q.x / TILE)}_${Math.floor(q.z / TILE)}`;
  if (!byTile.has(k)) byTile.set(k, []);
  byTile.get(k).push(q);
  for (let dx = -CELL; dx <= CELL; dx += CELL) for (let dz = -CELL; dz <= CELL; dz += CELL) near.add(cell(q.x + dx, q.z + dz));
}

// does the segment a-b cross triangle t (nine numbers)?
function crosses(a, b, t) {
  const e1x = t[3] - t[0], e1y = t[4] - t[1], e1z = t[5] - t[2], e2x = t[6] - t[0], e2y = t[7] - t[1], e2z = t[8] - t[2];
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x, det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-9) return false;
  const tx = a[0] - t[0], ty = a[1] - t[1], tz = a[2] - t[2], u = (tx * px + ty * py + tz * pz) / det;
  if (u < -1e-6 || u > 1 + 1e-6) return false;
  const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x, v = (dx * qx + dy * qy + dz * qz) / det;
  if (v < -1e-6 || u + v > 1 + 1e-6) return false;
  const w = (e2x * qx + e2y * qy + e2z * qz) / det;
  return w >= 0 && w <= 1;
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  if (!String(url).startsWith('file:')) return realFetch(url);
  const path = fileURLToPath(url);
  return fs.existsSync(path) ? new Response(fs.readFileSync(path)) : new Response('', { status: 404 });
};
const source = await openSource(pathToFileURL(new URL('../public/', import.meta.url).pathname).href);
const regions = new Map();
const region = async (rx, rz) => {
  const k = `${rx}_${rz}`;
  if (!regions.has(k)) {
    regions.set(k, await source.get(rx, rz));
    if (regions.size > 24) regions.delete(regions.keys().next().value);
  }
  return regions.get(k);
};

let broken = 0; // triangles with a coordinate that is no number
const grid = new Map(); // cell -> triangles, filled tile by tile, never emptied: only what is near the track goes in
function take(position, tint, index, ox, oz) {
  for (let i = 0; i < index.length; i += 3) {
    if (tint && tint[index[i] * 4 + 3] === S.track) continue;
    const t = [];
    for (let j = 0; j < 3; j++) { const v = index[i + j] * 3; t.push(position[v] + ox, position[v + 1], position[v + 2] + oz); }
    if (!t.every(Number.isFinite)) { broken++; continue; }
    if (Math.max(t[1], t[4], t[7]) < -0.4) continue;
    if (tint) t.push(...tint.slice(index[i] * 4, index[i] * 4 + 4));
    const x0 = Math.floor(Math.min(t[0], t[3], t[6]) / CELL), x1 = Math.floor(Math.max(t[0], t[3], t[6]) / CELL);
    const z0 = Math.floor(Math.min(t[2], t[5], t[8]) / CELL), z1 = Math.floor(Math.max(t[2], t[5], t[8]) / CELL);
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
      const k = `${x},${z}`;
      if (!near.has(k)) continue;
      let list = grid.get(k);
      if (!list) grid.set(k, list = []);
      list.push(t);
    }
  }
}

{
  const job = buildKimball();
  let r;
  while (!(r = job.next()).done);
  const { near: m, origin } = r.value;
  take(m.position, m.tint, m.index, origin[0], origin[1]);
}

// every tile with track in it, and its neighbours (a long box belongs to the tile of its middle)
const want = new Set();
for (const k of byTile.keys()) {
  const [tx, tz] = k.split('_').map(Number);
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) want.add(`${tx + i}_${tz + j}`);
}
for (const k of [...want].sort()) {
  const [tx, tz] = k.split('_').map(Number);
  if (!source.has(tx >> 2, tz >> 2)) continue;
  const around = new Map();
  for (const [rx, rz] of regionsFor(tx, tz)) if (source.has(rx, rz)) around.set(`${rx}_${rz}`, await region(rx, rz));
  const job = tileJob(around, tx, tz, 0);
  take(job.mesh.position, job.mesh.tint, job.mesh.index, job.ox, job.oz);
}

// ------------------------------------------------------------ the checks
for (const q of samples.values()) {
  if (q.tunnel) continue;
  const rx = -q.dz, rz = q.dx;
  if (q.y < -0.2) q.held = true;
  const at = (o, up, along = 0) => [q.x + rx * o + q.dx * along, q.y + up, q.z + rz * o + q.dz * along];
  const hits = (a, b) => {
    for (const [x, z] of [[a[0], a[2]], [b[0], b[2]], [(a[0] + b[0]) / 2, (a[2] + b[2]) / 2]]) {
      for (const t of grid.get(cell(x, z)) ?? []) if (crosses(a, b, t)) return t;
    }
    return null;
  };
  let t = null;
  // up to platform height the car alone counts (1.42 m half width): platform edges are built 1.55 to 1.6 m out
  if (q.y < -0.5) {
    // the portal: its roof, or a wall to either side, at the ground's height
    const g = (o, y) => [q.x + rx * o, y, q.z + rz * o];
    q.open = !hits(g(0, 0.2), g(0, 9)) && !(hits(g(0, 1.5), g(5, 1.5)) && hits(g(0, 1.5), g(-5, 1.5)));
    continue;
  }
  if (q.y < -0.2) continue;
  for (const [h, w] of [[LO, LOWER], [1.05, LOWER], [1.3, HALF], [2.1, HALF], [2.9, HALF], [HI, HALF]]) if ((t = hits(at(-w, h), at(w, h)))) break;
  if (!t) for (const o of [-1.4, -0.7, 0, 0.7, 1.4]) {
    for (const h of [LO, 1.6, HI]) if ((t = hits(at(o, h, 0), at(o, h, STEP)))) break;
    if (t || (t = hits(at(o, LO), at(o, HI)))) break;
  }
  q.inside = t;
  if (!q.held) q.held = [-0.8, 0, 0.8].some((o) => hits(at(o, 0.06), at(o, -0.3)));
}

let bad = 0;
for (const L of lines) {
  const n = { inside: 0, floating: 0, sunk: 0 }, runs = [];
  let run = null;
  L.mine.forEach((q, i) => {
    const what = q.tunnel ? null : q.y < -0.2 ? (q.open ? 'sunk' : null) : q.inside ? 'inside' : !q.held ? 'floating' : null;
    if (what) n[what] += STEP;
    if (run && (what !== run.what)) { runs.push(run); run = null; }
    if (what) { run ??= { what, from: i, q }; run.to = i; }
  });
  if (run) runs.push(run);
  bad += n.inside + n.floating + n.sunk;
  console.log(`${L.name.padEnd(28)} inside ${String(n.inside).padStart(5)} m   floating ${String(n.floating).padStart(5)} m   sunk ${String(n.sunk).padStart(4)} m`);
  if (LIST) {
    for (const r of runs) {
      const t = r.q.inside, seen = t && r.what === 'inside' ? ` hit y ${Math.min(t[1], t[4], t[7]).toFixed(1)}..${Math.max(t[1], t[4], t[7]).toFixed(1)} style ${t[12]} rgb ${t.slice(9, 12).join(',')}` : '';
      console.log(`     ${r.what} ${r.from * STEP}-${r.to * STEP} at ${r.q.x.toFixed(0)},${r.q.z.toFixed(0)} rail ${r.q.y.toFixed(1)}${seen}`);
    }
  }
}
console.log(`${bad} m in all${broken ? `; ${broken} broken triangles` : ''}`);
const out = process.argv.find((a) => a.startsWith('--json='));
if (out) fs.writeFileSync(out.slice(7), JSON.stringify([...samples.values()].filter((q) => !q.tunnel && !q.held).map((q) => [q.x, q.z, q.y, q.dx, q.dz])));
