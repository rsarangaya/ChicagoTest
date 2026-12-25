// Places the businesses of tools/places.json on the map and writes what the game loads: public/city/p_<rx>_<rz>.json.
// Run it after every build of the city (outlines, roads, ground and stations all matter):
//   node tools/bake_shops.mjs
import { readFileSync, writeFileSync, existsSync, readdirSync, unlinkSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { context, regionFromData, regionsFor, regionKey } from '../src/regions.js';
import { unpackCity, prepareRoads } from '../src/city.worker.js';
import { BOX, QUAD, LOT } from '../src/shopsite.js';
import { placeShops, TALLY } from './shops_place.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const city = join(resolve(arg('public', join(root, 'public'))), 'city'); // --public <dir>: another build of the map
const places = JSON.parse(readFileSync(join(root, 'tools/places.json')));

const cache = new Map();
async function region(rx, rz) {
  const key = regionKey(rx, rz);
  let r = cache.get(key);
  if (r === undefined) {
    const file = join(city, `r_${key}.json`);
    r = null;
    if (existsSync(file)) { const d = JSON.parse(readFileSync(file)); r = regionFromData(await unpackCity(d), d[1], rx, rz); }
  } else cache.delete(key);
  cache.set(key, r);
  if (cache.size > 24) cache.delete(cache.keys().next().value);
  return r;
}

const cm = (v) => Math.round(v * 100), angle = (ux, uz) => Math.round(Math.atan2(uz, ux) * 1e6);

function encode(made, x0, z0, colour) {
  const X = (x) => cm(x - x0), Z = (z) => cm(z - z0);
  const out = { l: made.labels, s: [], b: [], r: [], p: [], q: [] };
  const it = made.items;
  for (let o = 0; o < it.length; o += 8) out.s.push(X(it[o]), cm(it[o + 1]), Z(it[o + 2]), Math.round(it[o + 3] * 1e6), cm(it[o + 4]), cm(it[o + 5]), cm(it[o + 6]), it[o + 7]);
  for (const b of made.added) out.b.push(...Array.from(b.ring, (v, i) => (i & 1 ? Z(v) : X(v))), colour([b.r, b.g, b.b]), cm(b.hi));
  for (const r of made.rects) {
    // +1: (vx, vz) is (-uz, ux), else its opposite
    out.r.push(X(r.x), Z(r.z), angle(r.ux, r.uz), r.vx * -r.uz + r.vz * r.ux > 0 ? 1 : -1, cm(r.W), cm(r.D), cm(r.front), 0);
  }
  for (let i = 0; i < made.points.length; i += 2) out.p.push(X(made.points[i]), Z(made.points[i + 1]));
  for (const q of made.site) {
    if (q.quad) {
      out.q.push(QUAD);
      for (const [x, z, y] of q.quad) out.q.push(X(x), Z(z), cm(y));
      out.q.push(colour(q.c), q.st);
    } else if (q.lot) {
      out.q.push(LOT, angle(q.along.ux, q.along.uz), ...q.lot.map((v, i) => (i & 1 ? Z(v) : X(v))));
    } else out.q.push(BOX, X(q.x), Z(q.z), cm(q.y0), cm(q.y1), cm(q.hx), cm(q.hz), angle(q.ux, q.uz), colour(q.c), q.st, (q.solid ? 1 : 0) | (q.bottom ? 2 : 0));
  }
  for (const k of Object.keys(out)) if (!out[k].length) delete out[k];
  return out;
}

TALLY.on = {};
let bytes = 0, gzipped = 0, files = 0, tiles = 0;
const t0 = Date.now();
for (const old of readdirSync(city)) if (/^p_-?\d+_-?\d+\.json$/.test(old)) unlinkSync(join(city, old));
for (const [key, list] of Object.entries(places)) {
  const [rx, rz] = key.split('_').map(Number);
  const own = new Set([...list.b.map((p) => `${p[1] >> 9},${p[2] >> 9}`), ...list.s.map((p) => `${p[0] >> 9},${p[1] >> 9}`)]);
  const colours = [], ids = new Map();
  const colour = (c) => {
    const k = c.join();
    if (!ids.has(k)) { ids.set(k, colours.length); colours.push(c); }
    return ids.get(k);
  };
  const T = {};
  for (const at of [...own].sort()) {
    const [i, j] = at.split(',').map(Number), tx = rx * 4 + i, tz = rz * 4 + j, near = new Map();
    for (const [a, b] of regionsFor(tx, tz)) { const r = await region(a, b); if (r) near.set(regionKey(a, b), r); }
    if (!near.has(key)) continue;
    const { city: grid } = context(near, tx, tz), t = grid.tiles[4];
    const made = placeShops(t, grid, prepareRoads(grid), list, rx * 2048, rz * 2048);
    if (made) { T[at] = encode(made, t.x0, t.z0, colour); tiles++; }
  }
  if (!Object.keys(T).length) continue;
  const text = JSON.stringify({ c: colours, T });
  writeFileSync(join(city, `p_${key}.json`), text);
  files++;
  bytes += text.length;
  gzipped += gzipSync(text, { level: 9 }).length;
}
console.log(JSON.stringify(TALLY.on));
console.log(`${files} regions, ${tiles} tiles, ${(bytes / 1e6).toFixed(2)} MB (${(gzipped / 1e6).toFixed(2)} MB gzipped), ${((Date.now() - t0) / 1000).toFixed(0)} s`);
