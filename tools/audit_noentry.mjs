// Every DO NOT ENTER sign the game puts up must face drivers going the wrong way into a one-way street, never those
// who may drive in. Runs the game's own tile jobs: node tools/audit_noentry.mjs [--every N] [--root <tree>]
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const arg = (k, d) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const root = resolve(arg('--root', fileURLToPath(new URL('..', import.meta.url))));
const every = +arg('--every', 6);
const R = await import(pathToFileURL(`${root}/src/regions.js`));
const { ROAD } = await import(pathToFileURL(`${root}/src/stops.js`));
globalThis.fetch = async (url) => {
  const p = fileURLToPath(url);
  return existsSync(p) ? new Response(readFileSync(p)) : new Response('', { status: 404 });
};
const source = await R.openSource(pathToFileURL(`${root}/public/`).href);
const index = JSON.parse(readFileSync(`${root}/public/city/index.json`));
const cache = new Map();
const region = async (rx, rz) => {
  const k = R.regionKey(rx, rz);
  if (!cache.has(k)) {
    cache.set(k, await source.get(rx, rz));
    if (cache.size > 16) cache.delete(cache.keys().next().value);
  }
  return cache.get(k);
};

const count = { signs: 0, 'faces the wrong-way driver': 0, 'faces drivers who may enter': 0, 'no one-way street beside it': 0 };
for (const [rx, rz] of index.regions.filter((_, i) => i % every === 0)) {
  for (let tz = rz * 4; tz < rz * 4 + 4; tz++) for (let tx = rx * 4; tx < rx * 4 + 4; tx++) {
    const near = new Map();
    for (const [x, z] of R.regionsFor(tx, tz)) { const r = await region(x, z); if (r) near.set(R.regionKey(x, z), r); }
    if (!near.get(R.regionKey(rx, rz))?.tiles.get(`${tx}_${tz}`)) continue;
    const cards = R.tileJob(near, tx, tz, 0).road ?? [];
    const { city } = R.context(near, tx, tz);
    for (let o = 0; o < cards.length; o += 7) {
      if (cards[o + 6] !== ROAD.noEntry) continue;
      count.signs++;
      const x = cards[o], z = cards[o + 2], yaw = cards[o + 3], dx = -Math.sin(yaw), dz = -Math.cos(yaw);
      let best = null, bd = 4; // metres off the kerb
      for (const e of city.graph.edges) {
        if (!e?.oneway) continue;
        const p = e.pts;
        for (let k = 0; k + 3 < p.length; k += 2) {
          const ex = p[k + 2] - p[k], ez = p[k + 3] - p[k + 1], l = Math.hypot(ex, ez) || 1;
          const u = Math.max(0, Math.min(l, ((x - p[k]) * ex + (z - p[k + 1]) * ez) / l));
          const d = Math.hypot(x - p[k] - (ex / l) * u, z - p[k + 1] - (ez / l) * u) - e.w / 2;
          const dot = (dx * ex + dz * ez) / l;
          if (d < bd && Math.abs(dot) > 0.9) { bd = d; best = dot; }
        }
      }
      count[best === null ? 'no one-way street beside it' : best < 0 ? 'faces the wrong-way driver' : 'faces drivers who may enter']++;
    }
  }
}
console.log(`DO NOT ENTER signs, every ${every}th region:`, count);
