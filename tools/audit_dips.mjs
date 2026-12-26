// Sunk roads (tools/dips.py): along each, the floor is where the graph says, a car gets through in every lane, the roof
// leaves 4.3 m, and the roads over and beside it are whole and free of its walls. node tools/audit_dips.mjs
import fs from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { openSource, regionsFor, tileJob, heightAt, TILE } from '../src/regions.js';
import { Collision } from '../src/collision.js';
import { RAMPS } from '../src/portals.js';

globalThis.fetch = async (url) => {
  const p = fileURLToPath(url);
  return fs.existsSync(p) ? new Response(fs.readFileSync(p)) : new Response('', { status: 404 });
};
const source = await openSource(pathToFileURL(new URL('../public/', import.meta.url).pathname).href);
const index = JSON.parse(fs.readFileSync(new URL('../public/city/index.json', import.meta.url)));
const regions = new Map(), col = new Collision(), tiles = new Set();
const region = async (rx, rz) => {
  const k = `${rx}_${rz}`;
  if (!regions.has(k)) regions.set(k, await source.get(rx, rz));
  return regions.get(k);
};
const load = async (x, z) => {
  for (const dx of [-30, 30]) for (const dz of [-30, 30]) {
    const tx = Math.floor((x + dx) / TILE), tz = Math.floor((z + dz) / TILE), key = `${tx}_${tz}`;
    if (tiles.has(key)) continue;
    tiles.add(key);
    const near = new Map();
    for (const [rx, rz] of regionsFor(tx, tz)) if (source.has(rx, rz)) near.set(`${rx}_${rz}`, await region(rx, rz));
    col.addTile(tileJob(near, tx, tz, 0).col);
  }
};
function* along(e, step) {
  const p = e.pts;
  for (let k = 0, s0 = 0; k + 3 < p.length; k += 2) {
    const l = Math.hypot(p[k + 2] - p[k], p[k + 3] - p[k + 1]), tx = (p[k + 2] - p[k]) / l, tz = (p[k + 3] - p[k + 1]) / l;
    for (let u = 0; u < l; u += step) yield { x: p[k] + tx * u, z: p[k + 1] + tz * u, rx: -tz, rz: tx, s: s0 + u };
    s0 += l;
  }
}
const sunk = (e) => !!e.lv && e.lv.some((v, i) => i & 1 && v < -0.05);
let bad = 0, total = 0, roofed = 0, over = 0;
const fail = (what, x, z) => { if (bad++ < 25) console.log(' ', what, 'at', x.toFixed(1), z.toFixed(1)); };
const q = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } };
const edges = [];
for (const [rx, rz] of index.regions) for (const e of (await region(rx, rz)).edges) if (sunk(e)) edges.push(e);
for (const e of edges) {
  for (const a of along(e, 0.5)) {
    const y = heightAt(e, a.s);
    await load(a.x, a.z);
    total += 0.5;
    // at a closed mouth and behind the barrier at a ramp's top the way is shut on purpose
    if (RAMPS.some(([px, pz, , , , , sx, sz]) => Math.hypot(a.x - px, a.z - pz) < 1.6 || Math.hypot(a.x - sx, a.z - sz) < 4)) continue;
    for (const off of [-(e.w / 2 - 1.2), 0, e.w / 2 - 1.2]) {
      const x = a.x + a.rx * off, z = a.z + a.rz * off, f = col.floor(x, z, y + 0.6);
      if (Math.abs(f - y) > 0.25) fail(`floor ${f.toFixed(2)} for ${y.toFixed(2)}`, x, z);
      q.set(x, y, z);
      if (col.push(q, 1.0, y + 0.35, y + 2)) fail('wall in the lane', x, z);
      const up = col.ray(x, y + 0.3, z, 0, 1, 0, 30);
      if (up < 30) { if (off === 0) roofed += 0.5; if (up + 0.3 < 4.25) fail(`only ${(up + 0.3).toFixed(2)} m clear`, x, z); }
    }
  }
}
// every other road within reach of a sunk one
for (const [rx, rz] of index.regions) for (const o of (await region(rx, rz)).edges) {
  if (sunk(o) || !edges.some((e) => Math.hypot(o.pts[0] - e.pts[0], o.pts[1] - e.pts[1]) < 900)) continue;
  for (const a of along(o, 0.5)) {
    const near = edges.some((e) => { for (const b of along(e, 4)) if (Math.hypot(a.x - b.x, a.z - b.z) < (o.w + e.w) / 2 + 3 && heightAt(e, b.s) < -0.6) return true; return false; });
    if (!near || (o.lv && Math.abs(heightAt(o, a.s)) > 0.05)) continue;
    // the flat road ends at a ramp's top: parapets and barrier begin there
    if (RAMPS.some(([, , , , , , sx, sz]) => Math.hypot(a.x - sx, a.z - sz) < 6)) continue;
    await load(a.x, a.z);
    for (const off of [-(o.w / 2 - 1.2), 0, o.w / 2 - 1.2]) {
      const x = a.x + a.rx * off, z = a.z + a.rz * off, f = col.floor(x, z, 0.6);
      if (!(f > -0.1 && f < 0.25)) fail(`road beside or over: floor ${f.toFixed(2)}`, x, z);
      q.set(x, 0, z);
      if (col.push(q, 1.0, 0.35, 2)) fail('road beside or over: wall in the lane', x, z);
      over++;
    }
  }
}
console.log(`${edges.length} sunk edges, ${total.toFixed(0)} m, ${roofed.toFixed(0)} m roofed; ${over} points on other roads; ${bad} faults`);
process.exit(bad ? 1 : 0);
