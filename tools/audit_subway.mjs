// The underground stations (src/subway.js): at every one the stairwell on the pavement can be walked into, the platform
// is whole where a rider is put down and along its length, and the stair up can be climbed. node tools/audit_subway.mjs
import fs from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { openSource, regionsFor, tileJob, TILE } from '../src/regions.js';
import { Collision } from '../src/collision.js';
import { Subway, SUBWAY, PLAT } from '../src/subway.js';

globalThis.fetch = async (url) => {
  const p = fileURLToPath(url);
  return fs.existsSync(p) ? new Response(fs.readFileSync(p)) : new Response('', { status: 404 });
};
const source = await openSource(pathToFileURL(new URL('../public/', import.meta.url).pathname).href);
const R = 0.35;
let bad = 0, points = 0;
for (const S of SUBWAY) {
  const col = new Collision(), e = S.entrance, near = new Map();
  const tx = Math.floor(e.x / TILE), tz = Math.floor(e.z / TILE);
  for (const [rx, rz] of regionsFor(tx, tz)) if (source.has(rx, rz)) near.set(`${rx}_${rz}`, await source.get(rx, rz));
  col.addTile(tileJob(near, tx, tz, 0).col);
  new Subway({ col })._build(S);
  const check = (what, x, z, y) => {
    points++;
    const f = col.floor(x, z, y + 0.45), p = { x, y, z };
    const why = !(Math.abs(f - y) < 0.3) ? `floor ${f.toFixed(2)} for ${y.toFixed(2)}` : col.push(p, R, f + 0.35, f + 1.75) ? 'a wall' : null;
    if (why && bad++ < 40) console.log(`  ${S.name}: ${what}, ${why} at ${x.toFixed(1)} ${z.toFixed(1)}`);
    return f;
  };
  for (let d = 3.6; d >= 0; d -= 0.3) check('into the stairwell', e.x + d, e.z, 0.12);
  const at = (o, side, y, what) => {
    const r = S.at(o);
    return check(what, (r.ax + r.bx) / 2 + r.nx * side, (r.az + r.bz) / 2 + r.nz * side, y);
  };
  at(25, 1.1, PLAT, 'where a rider is put down');
  for (let o = -43; o <= 31; o += 1) for (const side of [-1.2, 1.2]) at(o, side, PLAT, 'platform');
  let y = PLAT;
  for (let o = 31; y < -5.3 && o < 43; o += 0.25) { const f = at(o, 0, y, 'stair'); if (f > -Infinity) y = f; }
  if (y < -5.4) { bad++; console.log(`  ${S.name}: the stair stops at ${y.toFixed(2)}`); }
}
console.log(`${SUBWAY.length} stations, ${points} points, ${bad} faults`);
process.exit(bad ? 1 : 0);
