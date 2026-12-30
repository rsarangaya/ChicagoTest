// node tools/audit_drivethru.mjs : every baked drive-through, loaded as the game loads it, is driven from the street
// through both stops and out again by the game's own car physics and ordering code. Run it after bake_shops.mjs.
import * as THREE from 'three/webgpu';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as R from '../src/regions.js';
import * as W from '../src/city.worker.js';
import { decodeShops } from '../src/shopsite.js';
import { Collision } from '../src/collision.js';
import { Vehicles, kindNumber } from '../src/vehicles.js';

const city = fileURLToPath(new URL('../public/city', import.meta.url));
const json = (name) => (existsSync(join(city, name)) ? JSON.parse(readFileSync(join(city, name))) : null);
const cache = new Map();
async function region(rx, rz) {
  const key = R.regionKey(rx, rz);
  if (!cache.has(key)) {
    const d = json(`r_${key}.json`);
    cache.set(key, d ? R.regionFromData(await W.unpackCity(d), d[1], rx, rz) : null);
    if (cache.size > 24) cache.delete(cache.keys().next().value);
  }
  return cache.get(key);
}
async function load(tx, tz) {
  const near = new Map();
  for (const [rx, rz] of R.regionsFor(tx, tz)) { const r = await region(rx, rz); if (r) near.set(R.regionKey(rx, rz), r); }
  if (!near.has(R.regionKey(tx >> 2, tz >> 2))) return null;
  return R.tileJob(near, tx, tz, 0, [], false, [], json(`p_${R.regionKey(tx >> 2, tz >> 2)}.json`));
}

const lanes = [];
let dataBytes = 0;
for (const file of readdirSync(city)) {
  const m = /^p_(-?\d+)_(-?\d+)\.json$/.exec(file);
  if (!m) continue;
  const data = json(file);
  for (const [at, tile] of Object.entries(data.T)) {
    if (!tile.d) continue;
    dataBytes += JSON.stringify(tile.d).length;
    const [i, j] = at.split(',').map(Number), tx = +m[1] * 4 + i, tz = +m[2] * 4 + j;
    for (const d of decodeShops(data, { x0: tx * 512, z0: tz * 512, buildings: [] }, 0).drives) lanes.push({ ...d, tx, tz });
  }
}

function drive(col, lane, kind) {
  const p = lane.path, n = p.length / 2;
  const held = new Set(), hits = new Set();
  const input = { moveX: 0, moveY: 0, down: (c) => held.has(c), hit: (c) => hits.has(c) };
  const said = [], player = { stamina: 0, mode: 'car', traveling: false };
  const game = { scene: new THREE.Scene(), col, input, player, hud: { hint: (t) => said.push(t), toast: (t) => said.push(t), prompt() {} } };
  const vehicles = new Vehicles(game);
  vehicles.auto = false;
  const v = vehicles.spawn('car', p[0], p[1], Math.atan2(-(p[2] - p[0]), -(p[3] - p[1])), undefined, kindNumber(kind));
  v.p.y = v.pos.y = Math.max(0, col.floor(p[0], p[1], 1)); v.prev.copy(v.p);
  v.occupied = v.awake = true;
  let knocks = 0, seg = 0, ordered = false, served = false, worst = 0;
  vehicles._impact = ((impact) => (...a) => { knocks++; return impact.apply(vehicles, a); })(vehicles._impact);
  game.city = { shops: { tiles: new Map([['t', { drives: [lane] }]]) } };
  const H = 1 / 60;
  let stop = 0; // 0 to the board, 1 to the window, 2 out
  for (let f = 0; f < 60 * 120; f++) {
    // the nearest point of the lane, never behind the one before
    let bd = Infinity, bs = seg, bt = 0;
    for (let i = seg; i < Math.min(n - 1, seg + 4); i++) {
      const ax = p[i * 2], az = p[i * 2 + 1], dx = p[i * 2 + 2] - ax, dz = p[i * 2 + 3] - az;
      const t = Math.max(0, Math.min(1, ((v.p.x - ax) * dx + (v.p.z - az) * dz) / (dx * dx + dz * dz || 1)));
      const d = Math.hypot(v.p.x - ax - dx * t, v.p.z - az - dz * t);
      if (d < bd) { bd = d; bs = i; bt = t; }
    }
    seg = bs; worst = Math.max(worst, bd);
    // a point 3 m further along
    let i = seg, t = bt, left = 3, x = 0, z = 0;
    for (; i < n - 1; i++, t = 0) {
      const ax = p[i * 2], az = p[i * 2 + 1], dx = p[i * 2 + 2] - ax, dz = p[i * 2 + 3] - az, l = Math.hypot(dx, dz), rest = l * (1 - t);
      if (rest >= left || i === n - 2) { const u = t + left / (l || 1); x = ax + dx * u; z = az + dz * u; break; }
      left -= rest;
    }
    const fx = -Math.sin(v.pyaw), fz = -Math.cos(v.pyaw), dx = x - v.p.x, dz = z - v.p.z;
    const angle = Math.atan2(dx * -fz + dz * fx, dx * fx + dz * fz);
    input.moveX = Math.max(-1, Math.min(1, angle * 2.5));
    const target = stop === 0 ? lane.board : stop === 1 ? lane.window : null;
    const away = target ? Math.hypot(target[0] - v.p.x, target[1] - v.p.z) : Infinity;
    const speed = v.vel.x * fx + v.vel.z * fz;
    const want = target && away < 1.6 ? 0 : Math.min(Math.abs(angle) > 0.35 ? 2.2 : 3.5, target ? 1 + away * 0.5 : 9);
    input.moveY = speed < want - 0.3 ? 0.6 : speed > want + 0.5 ? -0.6 : 0;
    if (want === 0) input.moveY = speed > 0.4 ? -1 : 0;
    hits.clear();
    if (stop === 0 && away < 2 && Math.abs(speed) < 1) hits.add('Digit1');
    v.prev.copy(v.p); v.prevYaw = v.pyaw;
    vehicles._step(v, H / 2, input); vehicles._step(v, H / 2, input);
    v.pos.copy(v.p); v.speed = Math.hypot(v.vel.x, v.vel.z);
    vehicles.driveThru.update(v);
    if (stop === 0 && vehicles.driveThru.order) { stop = 1; ordered = true; }
    if (stop === 1 && player.stamina === 3) { stop = 2; served = true; }
    const end = Math.hypot(p[n * 2 - 2] - v.p.x, p[n * 2 - 1] - v.p.z);
    if (stop === 2 && end < 1.8) return { ok: knocks === 0, ordered, served, knocks, worst, out: true, secs: f / 60 };
  }
  return { ok: false, ordered, served, knocks, worst, out: false, at: [v.p.x, v.p.z], seg };
}

let good = 0;
const bad = [], tiles = new Map();
for (const lane of lanes) {
  const col = new Collision(), meshes = [];
  // the tiles the lane's ends and middle reach into
  const need = new Set();
  for (let i = 0; i < lane.path.length; i += 2) for (const [dx, dz] of [[-4, -4], [4, -4], [-4, 4], [4, 4]]) need.add(`${Math.floor((lane.path[i] + dx) / 512)},${Math.floor((lane.path[i + 1] + dz) / 512)}`);
  for (const key of need) {
    const [tx, tz] = key.split(',').map(Number);
    if (!tiles.has(key)) tiles.set(key, (await load(tx, tz))?.col ?? null);
    if (tiles.get(key)) col.addTile(tiles.get(key));
  }
  const runs = ['sedan', 'suv'].map((kind) => ({ kind, ...drive(col, lane, kind) }));
  if (runs.every((r) => r.ok && r.ordered && r.served && r.out)) good++;
  else bad.push({ brand: lane.brand, at: [Math.round(lane.board[0]), Math.round(lane.board[1])], runs });
}
for (const b of bad) console.log(JSON.stringify(b));
console.log(`drive-throughs: ${lanes.length}, driven through by sedan and SUV without a knock, ordered and served: ${good}`);
console.log(`their data: ${(dataBytes / 1000).toFixed(1)} kB`);
if (process.argv.includes('--list')) for (const l of lanes) console.log(l.brand, Math.round(l.board[0]), Math.round(l.board[1]), Math.round(l.window[0]), Math.round(l.window[1]), Math.round(l.path[0]), Math.round(l.path[1]));
process.exit(good === lanes.length ? 0 : 1);
