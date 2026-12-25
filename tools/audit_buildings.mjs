// Buildings that would look unfinished. node tools/audit_buildings.mjs [--list kind]
// Works on the footprints and heights of the whole city (the same data the tiles are meshed from).
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import earcut from 'three/src/extras/lib/earcut.js';
import { openSource } from '../src/regions.js';
import { inRing, footprint } from '../src/city.worker.js';

const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  const u = new URL(url);
  if (u.protocol !== 'file:') return realFetch(url);
  return fs.existsSync(u) ? new Response(fs.readFileSync(u)) : new Response(null, { status: 404 });
};
const source = await openSource(pathToFileURL(new URL('../public/', import.meta.url).pathname).href);
const index = JSON.parse(fs.readFileSync(new URL('../public/city/index.json', import.meta.url)));
const all = [];
for (const [rx, rz] of index.regions) for (const t of (await source.get(rx, rz)).tiles.values()) for (const b of t.buildings) all.push(b);

const area = (r) => { let a = 0; for (let i = 0, n = r.length; i < n; i += 2) a += r[i] * r[(i + 3) % n] - r[(i + 2) % n] * r[i + 1]; return a / 2; };
const cells = new Map();
for (const b of all) {
  const r = b.ring;
  let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
  for (let i = 0; i < r.length; i += 2) { x0 = Math.min(x0, r[i]); x1 = Math.max(x1, r[i]); z0 = Math.min(z0, r[i + 1]); z1 = Math.max(z1, r[i + 1]); }
  Object.assign(b, { x0, z0, x1, z1 });
  for (let x = Math.floor(x0 / 32); x <= Math.floor(x1 / 32); x++) for (let z = Math.floor(z0 / 32); z <= Math.floor(z1 / 32); z++) {
    const k = x * 65536 + z;
    (cells.get(k) ?? cells.set(k, []).get(k)).push(b);
  }
}
const under = (x, z, y, self) => (cells.get(Math.floor(x / 32) * 65536 + Math.floor(z / 32)) ?? []).some((o) => o !== self && o.lo < y && o.hi >= y && inRing(o.ring, x, z));
const found = {};
const note = (kind, b) => (found[kind] ??= []).push(b);
for (const b of all) {
  const r = b.ring, n = r.length / 2, A = area(r);
  if (b.hi - b.lo <= 0.05 && b.apex <= 0) note('nothing drawn (no height)', b);
  if (A <= 0) note('ring turns the wrong way (walls face inwards)', b);
  const ix = earcut(r, null, 2);
  let cut = 0;
  for (let i = 0; i < ix.length; i += 3) cut += Math.abs((r[ix[i + 1] * 2] - r[ix[i] * 2]) * (r[ix[i + 2] * 2 + 1] - r[ix[i] * 2 + 1]) - (r[ix[i + 2] * 2] - r[ix[i] * 2]) * (r[ix[i + 1] * 2 + 1] - r[ix[i] * 2 + 1])) / 2;
  if (Math.abs(cut - Math.abs(A)) > Math.max(2, Math.abs(A) * 0.03)) note('roof does not fill the walls (outline crosses itself)', b);
  if (b.lo > 0.3) {
    // is anything under its corners and middle?
    let held = 0, m = 0, cx = 0, cz = 0;
    for (let i = 0; i < n; i++) { cx += r[i * 2] / n; cz += r[i * 2 + 1] / n; }
    for (let i = 0; i < n; i++) { m++; if (under(r[i * 2] * 0.97 + cx * 0.03, r[i * 2 + 1] * 0.97 + cz * 0.03, b.lo - 0.05, b)) held++; }
    m++; if (under(cx, cz, b.lo - 0.05, b)) held++;
    if (!held) note(b.r === 0x5B && b.g === 0x46 && b.b === 0x36 ? 'open deck (under the L), nothing below' : `part ${b.lo > 6 ? 'high ' : ''}in the air, nothing below`, b);
  }
  if (b.style === 6 && Math.abs(b.apex) > 0.05) {
    const f = footprint(r);
    if (f.fill > 0.6 && f.fill <= 0.93) note('house roof was its box, wider than the walls (now ends at the walls)', b);
  }
}
for (const [k, v] of Object.entries(found).sort()) console.log(v.length, k);
const i = process.argv.indexOf('--list');
if (i > 0) for (const b of (found[process.argv[i + 1]] ?? []).slice(0, 20)) console.log(Math.round((b.x0 + b.x1) / 2), Math.round((b.z0 + b.z1) / 2), 'lo', b.lo.toFixed(1), 'hi', b.hi.toFixed(1), 'style', b.style, 'area', Math.round(area(b.ring)), 'n', b.ring.length / 2);
// after the tiles' own repairs: canopies given posts, roofs that end at the walls
{
  const { context, regionsFor } = await import('../src/regions.js');
  const { canopyPosts, surroundings } = await import('../src/city.worker.js');
  const none = { box() {} }, out = { canopies: 0, posted: 0, held: 0 };
  const cache = new Map();
  const region = async (x, z) => {
    const k = `${x}_${z}`;
    if (!cache.has(k)) { cache.set(k, await source.get(x, z)); if (cache.size > 24) cache.delete(cache.keys().next().value); }
    return cache.get(k);
  };
  for (const [rx, rz] of index.regions) for (const t of (await region(rx, rz)).tiles.values()) {
    const slabs = t.buildings.filter((b) => b.style === 0 && b.r === 0x8A && b.g === 0x8C && b.b === 0x8E && b.lo > 1.9 && b.lo < 8 && b.hi - b.lo <= 1.3 && Math.abs(area(b.ring)) >= 8);
    if (!slabs.length) continue;
    const regions = new Map();
    for (const [x, z] of regionsFor(t.tx, t.tz)) { const r = await region(x, z); if (r) regions.set(`${x}_${z}`, r); }
    const { city } = context(regions, t.tx, t.tz), around = surroundings(city.tiles[4], city);
    for (const b of slabs) { out.canopies++; if (canopyPosts(none, none, b, around)) out.posted++; else out.held++; }
  }
  console.log(`free-standing roofs (canopies): ${out.canopies}, given posts ${out.posted}, left as they are (held by a wall, or over a road) ${out.held}`);
}
// what the tiles make of them: posts under canopies and the triangles of a spread of tiles (--mesh)
if (process.argv.includes('--mesh')) {
  const { tileJob, regionsFor } = await import('../src/regions.js');
  let tris = 0, tiles = 0, n = 0;
  for (const [rx, rz] of index.regions) for (const t of (await source.get(rx, rz)).tiles.values()) {
    if (n++ % 23) continue;
    const regions = new Map();
    for (const [x, z] of regionsFor(t.tx, t.tz)) { const r = await source.get(x, z); if (r) regions.set(`${x}_${z}`, r); }
    tris += tileJob(regions, t.tx, t.tz, 0).mesh.index.length / 3;
    tiles++;
  }
  console.log(`${tiles} tiles, ${tris} building and ground triangles`);
}
