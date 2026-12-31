// Every road of the region files with its heights, for tools/road_gaps.py: node tools/dump_roads.mjs out.json
import fs from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const { openSource } = await import(root + '/src/regions.js');
globalThis.fetch = async (url) => { const p = fileURLToPath(url); return fs.existsSync(p) ? new Response(fs.readFileSync(p)) : new Response('', { status: 404 }); };
const source = await openSource(pathToFileURL(root + '/public/').href);
const idx = JSON.parse(fs.readFileSync(root + '/public/city/index.json'));
const edges = [];
for (const [rx, rz] of idx.regions) {
  const r = await source.get(rx, rz);
  for (const e of r.edges) edges.push({ r: [rx, rz], cls: e.cls, w: e.w, o: e.oneway ? 1 : 0, lanes: e.lanes, p: Array.from(e.pts, (v) => Math.round(v * 10) / 10), lv: e.lv ? Array.from(e.lv, (v) => Math.round(v * 100) / 100) : null, name: e.name ?? '', ya: r.ny[e.a], yb: r.ny[e.b], link: e.link ? 1 : 0 });
}
fs.writeFileSync(process.argv[2], JSON.stringify({ regions: idx.regions, edges }));
console.log(edges.length, 'edges', Object.keys((await source.get(...idx.regions[0])).edges[0]));
