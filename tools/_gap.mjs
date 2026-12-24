// The whole CTA, headless: node tools/test_cta.mjs [rides|sim]
// Every stop aligned with its platform, a ride along every line without leaving the car, no trains
// overlapping anywhere, and the time a frame takes.
import fs from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import * as THREE from 'three/webgpu';
import { openSource, tileJob, regionsFor, TILE } from '../src/regions.js';
import { Collision } from '../src/collision.js';
import { Player } from '../src/player.js';
import { Train, DOOR_V, HALF_W, HALF_L, FLOOR, LEN } from '../src/train.js';

let failed = 0;
const check = (ok, label, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`); if (!ok) failed++; };
const part = process.argv[2];

// the street everywhere at pavement height: what a rider must not be snagged on at ramps and portals
const col = { nx: 0, nz: 0, floor: (x, z, yMax) => yMax >= 0.12 ? 0.12 : -Infinity, push: () => false, ray: (a, b, c, d, e, f, max) => max };
function makeGame() {
  const game = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), col, time: 0, dt: 0,
    input: { moveX: 0, moveY: 0, mx: 0, my: 0, wheel: 0, down: () => false, hit: () => false, endFrame() {} } };
  game.player = new Player(game);
  game.player.teleport(120, 60);
  return game;
}
const name = (L) => `${L.name} to ${L.dest}${L.dest === 'Loop' ? ` from ${L.stops[0].name}` : ` from ${L.stops[0].name}`}`;

const game = makeGame(), v = new THREE.Vector3();
let t0 = performance.now();
const tr = game.train = new Train(game);
console.log(`     built in ${(performance.now() - t0).toFixed(0)} ms: ${tr.lines.length} lines, ${tr.trains.length} trains, ${tr.owner.length} track nodes`);

// ---------------------------------------------------------------- stops against platforms
// with the real collision of the map around every stop: each door must open over platform floor at the car's height
if (part !== 'rides') {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    if (!String(url).startsWith('file:')) return realFetch(url);
    const path = fileURLToPath(url);
    return fs.existsSync(path) ? new Response(fs.readFileSync(path)) : new Response('', { status: 404 });
  };
  const source = await openSource(pathToFileURL(new URL('../public/', import.meta.url).pathname).href);
  const regions = new Map(), loaded = new Set(), map = new Collision();
  const load = async (x, z) => {
    const tx = Math.floor(x / TILE), tz = Math.floor(z / TILE);
    if (loaded.has(`${tx}_${tz}`) || !source.has(tx >> 2, tz >> 2)) return;
    loaded.add(`${tx}_${tz}`);
    const near = new Map();
    for (const [rx, rz] of regionsFor(tx, tz)) {
      if (!source.has(rx, rz)) continue;
      const k = `${rx}_${rz}`;
      if (!regions.has(k)) regions.set(k, await source.get(rx, rz));
      near.set(k, regions.get(k));
    }
    map.addTile(tileJob(near, tx, tz, 0).col);
  };
  const probe = tr._train(); tr.trains.pop();
  const bad = [];
  let doors = 0, shut = 0, stops = 0;
  for (const L of tr.lines) {
    for (const s of L.stops) {
      stops++;
      if (!s.platform) { shut++; if (!s.station.underground) bad.push(`${L.name}:${s.name} no platform`); continue; }
      probe.line = L; probe.s = s.head; tr._pose(probe);
      let n = 0, first = '';
      for (const c of probe.cars) for (const k of [-DOOR_V, DOOR_V]) {
        tr.local(c, s.side * (HALF_W + 0.5), k, FLOOR, v);
        for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) await load(v.x + i * 140, v.z + j * 140);   // a platform belongs to one tile
        doors++;
        const floor = map.floor(v.x, v.z, v.y + 0.3);
        if (!(Math.abs(floor - v.y) <= 0.15)) {
          let near = null;
          for (const o of [0.25,0.5,0.8,1.2,2,3,5,8,-1,-3,-4.5,-6]) { const q = tr.local(c, s.side * (HALF_W + 0.5 + o), k, FLOOR, new THREE.Vector3()); await load(q.x, q.z); if (Math.abs(map.floor(q.x, q.z, q.y + 0.3) - q.y) <= 0.15) { near = o; break; } }
          const p = s.platform;
          console.log(`GAP ${L.name}>${L.dest} ${s.name} off ${near} side ${s.side} k ${k} plat ${p.x},${p.z} isl ${p.island} w ${p.w} s ${s.s.toFixed(0)}`);
          n++; first ||= `at ${v.x.toFixed(1)},${v.z.toFixed(1)}: floor ${floor.toFixed(2)}, car ${v.y.toFixed(2)}`; }
      }
      if (n) bad.push(`${L.name}:${s.name} ${n}/8 doors, ${first}`);
    }
    if (!L.next.length) bad.push(`${name(L)}: nowhere to go from the last stop`);
  }
  check(bad.length === 0, 'every stop aligned with its platform', `${stops} stops (${shut} underground), ${doors} doors, ${bad.length} stops with a door off`);
  for (const b of bad.slice(0, 40)) console.log('     ', b);
}

