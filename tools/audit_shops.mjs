// The baked businesses over every tile that has one: nothing of theirs in a roadway or on station ground,
// and no wall sign without a wall behind it.
// node tools/bake_shops.mjs && node tools/audit_shops.mjs [n] [--where]   (every n-th tile; JOBS=n threads)
import fs from 'node:fs';
import { isMainThread } from 'node:worker_threads';
import { pool, serve } from './pool.mjs';
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const R = await import(root + '/src/regions.js'), C = await import(root + '/src/city.worker.js');
const { decodeShops, editBuildings } = await import(root + '/src/shopsite.js');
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
const where = process.argv.includes('--where');
// how close (x, z) must be to the outline: the sign stands 9 cm off its wall
function onRing(r, x, z) {
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    const dx = r[i] - r[j], dz = r[i + 1] - r[j + 1], l2 = dx * dx + dz * dz;
    const s = l2 ? Math.max(0, Math.min(1, ((x - r[j]) * dx + (z - r[j + 1]) * dz) / l2)) : 0;
    if (Math.hypot(x - r[j] - dx * s, z - r[j + 1] - dz * s) < 0.35) return true;
  }
  return false;
}
const idx = JSON.parse(fs.readFileSync(`${city}/index.json`));
const files = idx.regions.map(([rx, rz]) => [rx, rz, `${city}/p_${rx}_${rz}.json`]).filter(([, , f]) => fs.existsSync(f));
// every change to a mapped building, by the corner of the tile that owns it
const edits = new Map();
for (const [rx, rz, f] of files) {
  const places = JSON.parse(fs.readFileSync(f));
  for (const at of Object.keys(places.T)) {
    const [i, j] = at.split(',').map(Number), x0 = (rx * 4 + i) * 512, z0 = (rz * 4 + j) * 512;
    const list = decodeShops(places, { x0, z0 }, 1)?.edits;
    if (list?.length) edits.set(`${x0},${z0}`, list);
  }
}

async function check({ rx, rz, f, own }) {
  const places = JSON.parse(fs.readFileSync(f));
  const n = { tiles: 0, signs: 0, signsInRoad: 0, floating: 0, shapes: 0, shapesInRoad: 0, shapesOnStations: 0 };
  for (const o of own) {
    const [i, j] = o.split('_').map(Number), tx = rx * 4 + i, tz = rz * 4 + j;
    const regions = new Map();
    for (const [a, b] of R.regionsFor(tx, tz)) { const r = await region(a, b); if (r) regions.set(`${a}_${b}`, r); }
    if (!regions.has(`${rx}_${rz}`)) continue;
    const msg = R.tileJob(regions, tx, tz, 0, [], false, [], places);
    n.tiles++;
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
    const baked = decodeShops(places, { x0: tx * 512, z0: tz * 512 }, 0);
    for (const q of baked?.site ?? []) {
      if (q.quad) continue; // flat: forecourts and the driveways down the kerb
      const pts = [];
      if (q.lot) for (let i = 0; i < q.lot.length; i += 2) pts.push([q.lot[i], q.lot[i + 1]]);
      else for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) pts.push([q.x + q.ux * q.hx * a - q.uz * q.hz * b, q.z + q.uz * q.hx * a + q.ux * q.hz * b]);
      n.shapes++;
      // a canopy overhead may cover a forecourt drive, not a street
      if (q.y0 >= 4 ? pts.some(([x, z]) => street(x, z)) : pts.some(([x, z]) => road(x, z))) { n.shapesInRoad++; if (where) console.log("shape", tx, tz, q.quad ? "quad" : q.lot ? "lot" : `box ${q.y0} ${q.y1} ${q.hx.toFixed(2)} ${q.hz.toFixed(2)}`, pts[0].map(Math.round).join()); }
      if (pts.some(([x, z]) => onCta(x, z))) { n.shapesOnStations++; if (where) console.log("cta", tx, tz, q.quad ? "quad" : q.lot ? "lot" : `box ${q.y0} ${q.y1} ${q.hx.toFixed(2)} ${q.hz.toFixed(2)} s${q.solid}`, pts.find(([x, z]) => onCta(x, z)).map((v) => v.toFixed(1)).join(), JSON.stringify(pts.map((p) => onCta(...p)))); }
    }
    const it = msg.shops?.items ?? [];
    for (let q = 0; q < it.length; q += 8) { n.signs++; if ((it[q + 1] > 4.5 ? street : road)(it[q], it[q + 2])) { n.signsInRoad++; where && console.log("in road", tx, tz, it[q].toFixed(2), it[q + 1].toFixed(2), it[q + 2].toFixed(2), it[q + 4].toFixed(2), JSON.stringify(msg.shops.labels[it[q + 7]])); } }
    // a wall sign hangs on a wall (of the map as the bake changed it, or of a building put up for it) or on a canopy
    const grid = R.context(regions, tx, tz).city;
    const walls = [...grid.tiles.flatMap((t) => editBuildings(t.buildings, edits.get(`${t.x0},${t.z0}`) ?? [])), ...(baked?.added ?? [])];
    for (let q = 0; q < it.length; q += 8) {
      if (it[q + 6] > 0.2) continue;
      const x = it[q], y = it[q + 1], z = it[q + 2];
      const held = walls.some((b) => b.lo <= y && b.hi >= y - 0.3 && onRing(b.ring, x, z))
        || (baked?.site ?? []).some((s) => s.hx !== undefined && Math.hypot(s.x - x, s.z - z) < Math.hypot(s.hx, s.hz) + 0.5);
      if (!held) { n.floating++; where && console.log('floating', tx, tz, x.toFixed(2), y.toFixed(2), z.toFixed(2), JSON.stringify(msg.shops.labels[it[q + 7]])); }
    }
  }
  return n;
}

if (!isMainThread) serve(check);
else {
  const step = +process.argv[2] || 1;
  let k = 0;
  const jobs = files.map(([rx, rz, f]) => ({ rx, rz, f, own: Object.keys(JSON.parse(fs.readFileSync(f)).T).map((o) => o.replace(',', '_')).filter(() => !(k++ % step)) }));
  const threads = pool(new URL(import.meta.url));
  const total = {};
  for (const n of await threads.map(jobs)) for (const [key, v] of Object.entries(n)) total[key] = (total[key] ?? 0) + v;
  await threads.close();
  console.log(total);
  if (total.signsInRoad || total.floating || total.shapesInRoad || total.shapesOnStations) process.exitCode = 1;
}
