// Pavements along rails in the street's level: every stretch of walk line (either side of a road with pavements) that
// lies in a train's way away from a crossing (src/rails.js), and whether the pavement drawn there is itself on the
// track bed. The game keeps people off these stretches. node tools/audit_rails.mjs
import fs from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { openSource, regionsFor, tileJob, TILE, REGION } from '../src/regions.js';
import { Collision } from '../src/collision.js';
import { level } from '../src/traffic.js';
import { onRails } from '../src/rails.js';

globalThis.fetch = async (url) => {
  const p = fileURLToPath(url);
  return fs.existsSync(p) ? new Response(fs.readFileSync(p)) : new Response('', { status: 404 });
};
const source = await openSource(pathToFileURL(new URL('../public/', import.meta.url).pathname).href);
const index = JSON.parse(fs.readFileSync(new URL('../public/city/index.json', import.meta.url)));
const regions = new Map();
const region = async (rx, rz) => {
  const k = `${rx}_${rz}`;
  if (!regions.has(k)) regions.set(k, await source.get(rx, rz));
  return regions.get(k);
};

const found = []; // { pts: [[x, z]], road }
for (const [rx, rz] of index.regions) {
  for (const e of (await region(rx, rz)).edges) {
    if (e.cls === 0 || e.cls === 1 || e.len < 8) continue; // no pavements on motorways
    for (const side of [-1, 1]) {
      let run = null, i = 0, from = 0;
      for (let s = 0; s <= e.len; s += 0.5) {
        let l = Math.hypot(e.pts[i + 2] - e.pts[i], e.pts[i + 3] - e.pts[i + 1]);
        while (s - from > l && i + 4 < e.pts.length) { from += l; i += 2; l = Math.hypot(e.pts[i + 2] - e.pts[i], e.pts[i + 3] - e.pts[i + 1]); }
        const dx = (e.pts[i + 2] - e.pts[i]) / (l || 1), dz = (e.pts[i + 3] - e.pts[i + 1]) / (l || 1), off = side * (e.w / 2 + 1.8);
        const x = e.pts[i] + dx * (s - from) - dz * off, z = e.pts[i + 1] + dz * (s - from) + dx * off;
        if ((e.lv && level.at(e, s) > 0.6) || !onRails(x, z)) { run = null; continue; }
        if (!run) found.push(run = { pts: [], road: e.name ?? 'unnamed road' });
        run.pts.push([x, z]);
      }
    }
  }
}

// what is drawn under each: the pavement's height is 0.12, the road's 0
const tiles = new Map();
const floor = async (x, z) => {
  const tx = Math.floor(x / TILE), tz = Math.floor(z / TILE), key = `${tx}_${tz}`;
  if (!tiles.has(key)) {
    const near = new Map();
    for (const [rx, rz] of regionsFor(tx, tz)) if (source.has(rx, rz)) near.set(`${rx}_${rz}`, await region(rx, rz));
    const col = new Collision();
    col.addTile(tileJob(near, tx, tz, 0).col);
    tiles.set(key, col);
  }
  return tiles.get(key).floor(x, z, 0.6);
};
for (const f of found) {
  let paved = 0;
  for (const [x, z] of f.pts) { const y = await floor(x, z); if (y > 0.08 && y < 0.3) paved++; }
  f.paved = paved / f.pts.length;
  f.len = (f.pts.length - 1) * 0.5;
}

// stretches near one another are one place
const places = [];
for (const f of found.filter((f) => f.len >= 1).sort((a, b) => b.len - a.len)) {
  const [x, z] = f.pts[f.pts.length >> 1];
  let p = places.find((p) => Math.abs(x - p.x) < p.wx + 150 && Math.abs(z - p.z) < p.wz + 150);
  if (!p) places.push(p = { x, z, wx: 0, wz: 0, n: 0, len: 0, drawn: 0, roads: new Set(), x0: x, x1: x, z0: z, z1: z });
  for (const [px, pz] of f.pts) { p.x0 = Math.min(p.x0, px); p.x1 = Math.max(p.x1, px); p.z0 = Math.min(p.z0, pz); p.z1 = Math.max(p.z1, pz); }
  p.x = (p.x0 + p.x1) / 2; p.z = (p.z0 + p.z1) / 2; p.wx = (p.x1 - p.x0) / 2; p.wz = (p.z1 - p.z0) / 2;
  p.n++; p.len += f.len; p.drawn += f.len * f.paved; p.roads.add(f.road);
}
const long = found.filter((f) => f.len >= 1);
console.log(`${long.length} stretches of walk line in a train's way, ${long.reduce((a, f) => a + f.len, 0).toFixed(0)} m in all, ${long.reduce((a, f) => a + f.len * f.paved, 0).toFixed(0)} m of it drawn as pavement on the track bed; ${places.length} places:`);
for (const p of places.sort((a, b) => b.len - a.len)) {
  console.log(`  x ${p.x0.toFixed(0)}..${p.x1.toFixed(0)}, z ${p.z0.toFixed(0)}..${p.z1.toFixed(0)}: ${p.n} stretches, ${p.len.toFixed(0)} m (${p.drawn.toFixed(0)} m drawn pavement), by ${[...p.roads].slice(0, 4).join(', ')}`);
}
