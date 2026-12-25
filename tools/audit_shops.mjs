// The baked businesses over every tile that has one: nothing of theirs in a roadway or on station ground.
// node tools/bake_shops.mjs && node tools/audit_shops.mjs [n]   (every n-th tile; about 3 minutes for all of them)
import fs from 'node:fs';
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const R = await import(root + '/src/regions.js'), C = await import(root + '/src/city.worker.js');
const { decodeShops } = await import(root + '/src/shopsite.js');
const { onCta } = await import(root + '/tools/shops_place.mjs');
const cache = new Map();
async function region(rx, rz) {
  const k = `${rx}_${rz}`;
  if (!cache.has(k)) {
    const f = `${root}/public/city/r_${k}.json`;
    if (!fs.existsSync(f)) cache.set(k, null);
    else { const d = JSON.parse(fs.readFileSync(f)); cache.set(k, R.regionFromData(await C.unpackCity(d), d[1], rx, rz)); }
    if (cache.size > 30) cache.delete(cache.keys().next().value);
  }
  return cache.get(k);
}
const step = +process.argv[2] || 1;
let cta = 0, siteRoad = 0, sites = 0, tiles = 0, inRoad = 0, checked = 0;
const idx = JSON.parse(fs.readFileSync(root + '/public/city/index.json'));
let k = 0;
for (const [rx, rz] of idx.regions) {
  const f = `${root}/public/city/p_${rx}_${rz}.json`;
  if (!fs.existsSync(f)) continue;
  const places = JSON.parse(fs.readFileSync(f));
  const own = Object.keys(places.T).map((k) => k.replace(',', '_'));
  for (const o of own) {
    if (k++ % step) continue;
    const [i, j] = o.split('_').map(Number), tx = rx * 4 + i, tz = rz * 4 + j;
    const regions = new Map();
    for (const [a, b] of R.regionsFor(tx, tz)) { const r = await region(a, b); if (r) regions.set(`${a}_${b}`, r); }
    if (!regions.has(`${rx}_${rz}`)) continue;
    const msg = R.tileJob(regions, tx, tz, 0, [], false, [], places);
    tiles++;
    // signs and posts in a road: test against the tile's own roadway
    const roads = [];
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      const rr = regions.get(`${Math.floor((tx + a) / 4)}_${Math.floor((tz + b) / 4)}`)?.tiles.get(`${tx + a}_${tz + b}`);
      if (rr) roads.push(...rr.layers[0]);
    }
    const road = C.insideOf(roads, (tz - 1) * 512, (tz + 2) * 512);
    for (const q of decodeShops(places, { x0: tx * 512, z0: tz * 512 }, 0)?.site ?? []) {
      if (q.quad) continue; // flat: forecourts and the driveways down the kerb
      const pts = [];
      if (q.lot) for (let i = 0; i < q.lot.length; i += 2) pts.push([q.lot[i], q.lot[i + 1]]);
      else for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) pts.push([q.x + q.ux * q.hx * a - q.uz * q.hz * b, q.z + q.uz * q.hx * a + q.ux * q.hz * b]);
      sites++;
      if (pts.some(([x, z]) => road(x, z))) siteRoad++;
      if (pts.some(([x, z]) => onCta(x, z))) cta++;
    }
    const it = msg.shops?.items ?? [];
    for (let q = 0; q < it.length; q += 8) { checked++; if (road(it[q], it[q + 2])) { inRoad++; console.log("in road", tx, tz, it[q].toFixed(2), it[q + 1].toFixed(2), it[q + 2].toFixed(2), it[q + 4].toFixed(2), JSON.stringify(msg.shops.labels[it[q + 7]])); } }
  }
}
console.log({ tiles, signs: checked, signsInRoad: inRoad, shapes: sites, shapesInRoad: siteRoad, shapesOnStations: cta });
if (inRoad || siteRoad || cta) process.exitCode = 1;
