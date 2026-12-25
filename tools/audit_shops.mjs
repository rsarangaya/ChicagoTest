// The baked businesses over every tile that has one: nothing of theirs in a roadway or on station ground.
// node tools/bake_shops.mjs && node tools/audit_shops.mjs [n] [--where]   (every n-th tile; some minutes for all)
import fs from 'node:fs';
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const R = await import(root + '/src/regions.js'), C = await import(root + '/src/city.worker.js');
const { decodeShops } = await import(root + '/src/shopsite.js');
const { onCta } = await import(root + '/tools/shops_place.mjs');
const at = process.argv.indexOf('--public'); // another build of the map, as for bake_shops.mjs
const city = `${at < 0 ? `${root}/public` : process.argv[at + 1]}/city`;
const cache = new Map();
async function region(rx, rz) {
  const k = `${rx}_${rz}`;
  if (!cache.has(k)) {
    const f = `${city}/r_${k}.json`;
    if (!fs.existsSync(f)) cache.set(k, null);
    else { const d = JSON.parse(fs.readFileSync(f)); cache.set(k, R.regionFromData(await C.unpackCity(d), d[1], rx, rz)); }
    if (cache.size > 30) cache.delete(cache.keys().next().value);
  }
  return cache.get(k);
}
const step = +process.argv[2] || 1;
let cta = 0, siteRoad = 0, sites = 0, tiles = 0, inRoad = 0, checked = 0;
const idx = JSON.parse(fs.readFileSync(`${city}/index.json`));
let k = 0;
for (const [rx, rz] of idx.regions) {
  const f = `${city}/p_${rx}_${rz}.json`;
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
    const edges = R.context(regions, tx, tz).city.graph.edges.filter((e) => e && e.cls >= 2);
    const street = (x, z) => edges.some(({ pts: p, w }) => {
      for (let i = 0; i + 3 < p.length; i += 2) {
        const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1], l2 = dx * dx + dz * dz || 1;
        const s = Math.max(0, Math.min(1, ((x - p[i]) * dx + (z - p[i + 1]) * dz) / l2));
        if (Math.hypot(x - p[i] - dx * s, z - p[i + 1] - dz * s) < w / 2 - 0.3) return true;
      }
      return false;
    });
    for (const q of decodeShops(places, { x0: tx * 512, z0: tz * 512 }, 0)?.site ?? []) {
      if (q.quad) continue; // flat: forecourts and the driveways down the kerb
      const pts = [];
      if (q.lot) for (let i = 0; i < q.lot.length; i += 2) pts.push([q.lot[i], q.lot[i + 1]]);
      else for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) pts.push([q.x + q.ux * q.hx * a - q.uz * q.hz * b, q.z + q.uz * q.hx * a + q.ux * q.hz * b]);
      sites++;
      // a canopy overhead may cover a forecourt drive, not a street
      if (q.y0 >= 4 ? pts.some(([x, z]) => street(x, z)) : pts.some(([x, z]) => road(x, z))) { siteRoad++; if (process.argv.includes("--where")) console.log("shape", tx, tz, q.quad ? "quad" : q.lot ? "lot" : `box ${q.y0} ${q.y1} ${q.hx.toFixed(2)} ${q.hz.toFixed(2)}`, pts[0].map(Math.round).join()); }
      if (pts.some(([x, z]) => onCta(x, z))) cta++;
    }
    const it = msg.shops?.items ?? [];
    for (let q = 0; q < it.length; q += 8) { checked++; if ((it[q + 1] > 4.5 ? street : road)(it[q], it[q + 2])) { inRoad++; process.argv.includes("--where") && console.log("in road", tx, tz, it[q].toFixed(2), it[q + 1].toFixed(2), it[q + 2].toFixed(2), it[q + 4].toFixed(2), JSON.stringify(msg.shops.labels[it[q + 7]])); } }
  }
}
console.log({ tiles, signs: checked, signsInRoad: inRoad, shapes: sites, shapesInRoad: siteRoad, shapesOnStations: cta });
if (inRoad || siteRoad || cta) process.exitCode = 1;
