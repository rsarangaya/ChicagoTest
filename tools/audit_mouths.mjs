// Closed road ends (tools/mouths.py): every mouth in a face has a building wall right behind it, every ramp's mouth has
// the ground above and behind it, and nothing drawn for them rises more than 1.2 m over an open roadway.
// node tools/audit_mouths.mjs
import fs from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { openSource, regionsFor, tileJob, TILE } from '../src/regions.js';
import { Collision } from '../src/collision.js';
import { meshDips } from '../src/dips.js';
import { PORTALS, RAMPS, RAISED } from '../src/portals.js';
import { midway, terminal1, terminals23, terminal5 } from '../src/airports.js';

globalThis.fetch = async (url) => {
  const p = fileURLToPath(url);
  return fs.existsSync(p) ? new Response(fs.readFileSync(p)) : new Response('', { status: 404 });
};
const source = await openSource(pathToFileURL(new URL('../public/', import.meta.url).pathname).href);
const col = new Collision(), tiles = new Set(), regions = new Map();
// a terminal stands in for the map's buildings (src/sites.js), so a mouth in its face has its wall from there
for (const build of [midway, terminal1, terminals23, terminal5]) {
  const job = build();
  let r;
  while (!(r = job.next()).done);
  col.addTile(r.value.col);
}
const load = async (x, z) => {
  for (const dx of [-30, 30]) for (const dz of [-30, 30]) {
    const tx = Math.floor((x + dx) / TILE), tz = Math.floor((z + dz) / TILE), key = `${tx}_${tz}`;
    if (tiles.has(key)) continue;
    tiles.add(key);
    const near = new Map();
    for (const [rx, rz] of regionsFor(tx, tz)) if (source.has(rx, rz)) {
      const k = `${rx}_${rz}`;
      if (!regions.has(k)) regions.set(k, await source.get(rx, rz));
      near.set(k, regions.get(k));
    }
    col.addTile(tileJob(near, tx, tz, 0).col);
  }
};
// what meshDips draws for the mouths of the tile round (x, z), without the trench walls
const drawn = (x, z) => {
  const ys = [], x0 = Math.floor(x / TILE) * TILE, z0 = Math.floor(z / TILE) * TILE;
  const m = {
    wall: (ax, az, bx, bz, y0, y1) => ys.push([(ax + bx) / 2, (az + bz) / 2, y1]),
    tri: (a, b, c) => ys.push([(a[0] + b[0] + c[0]) / 3, (a[2] + b[2] + c[2]) / 3, Math.max(a[1], b[1], c[1])]),
  };
  meshDips(m, { tri() {}, wall() {} }, { x0, z0, x1: x0 + TILE, z1: z0 + TILE }, { graph: { edges: [] } }, false);
  return ys;
};
let bad = 0;
const fail = (what, x, z) => { bad++; console.log(' ', what, 'at', x.toFixed(1), z.toFixed(1)); };
for (const [cx, cz, nx, nz, tx, tz, left, right, h] of PORTALS) {
  await load(cx, cz);
  for (const a of [-left + 0.3, (right - left) / 2, right - 0.3]) {
    const x = cx + tx * a, z = cz + tz * a;
    const d = col.ray(x + nx * 0.4, 1.5, z + nz * 0.4, -nx, 0, -nz, 6);
    if (!(d < 0.9)) fail(`no face behind the mouth (${d.toFixed(2)})`, x, z);
  }
  for (const [x, z, y] of drawn(cx, cz)) {
    const out = (x - cx) * nx + (z - cz) * nz, along = (x - cx) * tx + (z - cz) * tz;
    if (along > -left - 0.6 && along < right + 0.6 && y > 1.2 && out > 0.3 && out < 8) fail(`stands ${out.toFixed(2)} m out of the face, ${y.toFixed(1)} high`, x, z);
  }
}
for (const [px, pz, dx, dz, depth, w, sx, sz] of RAMPS) {
  await load(px, pz);
  for (const s of [-(w / 2 - 0.3), 0, w / 2 - 0.3]) {
    const x = px - dz * s + dx, z = pz + dx * s + dz;
    const f = col.floor(x, z, 0.6);
    if (!(f > -0.1 && f < 0.3)) fail(`no ground over the mouth (${f.toFixed(2)})`, x, z);
  }
  const low = col.floor(px - dx * 2, pz - dz * 2, 0.6);
  if (!(low < -depth + 0.6)) fail(`the ramp is not ${depth} m down (${low.toFixed(2)})`, px, pz);
  for (const [qx, qz] of [[px, pz], [sx, sz]]) for (const [x, z, y] of drawn(qx, qz))
    if (Math.hypot(x - qx, z - qz) < w / 2 + 2 && y > 1.2) fail(`${y.toFixed(2)} high over the street`, x, z);
}
for (const [px, pz, y, , , w] of RAISED) for (const [x, z, top] of drawn(px, pz))
  if (Math.hypot(x - px, z - pz) < w / 2 && top > y + 1.2) fail(`${(top - y).toFixed(2)} high over the deck`, x, z);
console.log(`${PORTALS.length} mouths in a face, ${RAMPS.length} ramps, ${RAISED.length} raised ends; ${bad} faults`);
process.exit(bad ? 1 : 0);
