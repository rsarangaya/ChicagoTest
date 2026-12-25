// node tools/audit_city.mjs [out.json] [--every N] [--only rx,rz ...]
// Clipping audit of the static city over every region: the worker's own tile jobs, then geometry checks.
import { readFileSync, writeFileSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import * as W from '../src/city.worker.js';
import * as R from '../src/regions.js';
import { auditTile, laneSegments } from './audit_tile.mjs';

globalThis.fetch = async (url) => {
  const text = readFileSync(new URL(url), 'utf8');
  return { ok: true, status: 200, json: async () => JSON.parse(text) };
};
const open = () => R.openSource(new URL('../public/', import.meta.url).href);
const index = JSON.parse(readFileSync(new URL('../public/city/index.json', import.meta.url)));

if (isMainThread) {
  const args = process.argv.slice(2);
  const every = args.includes('--every') ? +args[args.indexOf('--every') + 1] : 1;
  const out = args[0] && !args[0].startsWith('--') ? args[0] : null;
  const only = args.flatMap((a, i) => args[i - 1] === '--only' ? [a] : []);
  const regions = index.regions.map(([rx, rz]) => [rx, rz]).filter(([rx, rz], i) => i % every === 0 && (!only.length || only.includes(`${rx},${rz}`)));
  const n = Math.max(1, Math.min(2, availableParallelism() - 1));
  const parts = Array.from({ length: n }, (_, k) => regions.filter((_, i) => i % n === k));
  const results = await Promise.all(parts.map((list) => new Promise((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url), { workerData: list });
    w.on('message', resolve);
    w.on('error', reject);
  })));
  const total = { regions: regions.length, tiles: 0, jobMs: 0, count: {}, worst: {} };
  for (const r of results) {
    total.tiles += r.tiles;
    total.jobMs += r.jobMs;
    for (const [k, v] of Object.entries(r.count)) total.count[k] = (total.count[k] || 0) + v;
    for (const [k, v] of Object.entries(r.worst)) total.worst[k] = (total.worst[k] || []).concat(v).sort((a, b) => b[0] - a[0]).slice(0, 5);
  }
  total.jobMs = +(total.jobMs / total.tiles).toFixed(1);
  if (out) writeFileSync(out, JSON.stringify(total, null, 1));
  console.log(`${total.regions} regions, ${total.tiles} tiles, mean tile job ${total.jobMs} ms`);
  for (const k of Object.keys(total.count).sort()) console.log(`${k.padEnd(34)} ${total.count[k]}`);
  // no building wall may cross a lane
  if (total.count['MAP building wall across a lane']) { console.log('FAIL: a building wall crosses a lane'); process.exitCode = 1; }
} else {
  const source = await open();
  const cache = new Map();
  const region = async (rx, rz) => {
    const k = R.regionKey(rx, rz);
    if (!cache.has(k)) {
      cache.set(k, await source.get(rx, rz));
      if (cache.size > 16) cache.delete(cache.keys().next().value);
    }
    return cache.get(k);
  };
  const stats = { tiles: 0, jobMs: 0, count: {}, worst: {} };
  for (const [rx, rz] of workerData) {
    for (let tz = rz * 4; tz < rz * 4 + 4; tz++) for (let tx = rx * 4; tx < rx * 4 + 4; tx++) {
      const near = new Map();
      for (const [x, z] of R.regionsFor(tx, tz)) { const r = await region(x, z); if (r) near.set(R.regionKey(x, z), r); }
      const src = near.get(R.regionKey(rx, rz))?.tiles.get(`${tx}_${tz}`);
      if (!src) continue;
      W.AUDIT.list = [];
      const t0 = performance.now();
      const out = R.tileJob(near, tx, tz, 0);
      stats.jobMs += performance.now() - t0;
      stats.tiles++;
      auditTile(src, out, W.AUDIT.list, stats, laneSegments([...near.values()].flatMap((r) => r.edges)));
    }
  }
  parentPort.postMessage(stats);
}
