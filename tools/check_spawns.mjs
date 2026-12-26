// Every place a boat or a helicopter waits, on the real map and landmarks: the game's own spot search, then the
// spot judged against what is DRAWN (roofs of landmarks have no collision), flown or sailed out, and walked to
// from a street.   node tools/check_spawns.mjs [--only='pad 7'] [--find]   (slow: a few minutes)
import fs from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import * as THREE from 'three/webgpu';
import { openSource, tileJob, context, regionsFor, TILE } from '../src/regions.js';
import { Collision } from '../src/collision.js';
import { stationRails } from '../src/city.js';
import { SITES, clearedRing } from '../src/sites.js';
import { Vehicles, HARBOURS, PADS, START_PAD, PAD_REACH } from '../src/vehicles.js';
import { WATER_Y } from '../src/player.js';
import { FIELDS } from '../src/airports_data.js';
import { Missions, MISSIONS } from '../src/missions.js';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}`))?.split('=')[1] ?? (process.argv.includes(`--${n}`) ? '' : undefined);
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  if (!String(url).startsWith('file:')) return realFetch(url);
  const path = fileURLToPath(url);
  return fs.existsSync(path) ? new Response(fs.readFileSync(path)) : new Response('', { status: 404 });
};
const source = await openSource(pathToFileURL(new URL('../public/', import.meta.url).pathname).href);

// ---------------------------------------------------------------- landmarks, as the worker makes them
// sites.worker.js itself, run here; its lettering goes to a canvas that draws nothing
const made = new Map();
const pen = new Proxy({}, { get: (o, k) => k in o ? o[k] : k === 'measureText' ? () => ({ width: 10, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }) : () => pen, set: (o, k, v) => { o[k] = v; return true; } });
globalThis.OffscreenCanvas = class { constructor(w, h) { this.width = w; this.height = h; } getContext() { return pen; } transferToImageBitmap() { return { width: this.width, height: this.height }; } };
let reply = null;
globalThis.self = { postMessage: (data) => reply?.(data), onmessage: null };
const booted = new Promise((resolve) => { reply = (data) => data === 'ready' && resolve(); });
await import('../src/sites.worker.js');
await booted;
async function site(s) {
  if (made.has(s.name)) return made.get(s.name);
  const out = await new Promise((resolve) => { reply = resolve; globalThis.self.onmessage({ data: s.name }); });
  made.set(s.name, out);
  return out;
}

// ---------------------------------------------------------------- the map round a point
const regions = new Map();
async function near(tx, tz) {
  const out = new Map();
  for (const [rx, rz] of regionsFor(tx, tz)) {
    if (!source.has(rx, rz)) continue;
    const k = `${rx}_${rz}`;
    if (!regions.has(k)) regions.set(k, await source.get(rx, rz));
    out.set(k, regions.get(k));
  }
  return out;
}
const jobs = new Map();
async function world(cx, cz, R = 700) {
  const col = new Collision(), buildings = [], trees = [], roads = [];
  for (let tx = Math.floor((cx - R) / TILE); tx <= Math.floor((cx + R) / TILE); tx++) {
    for (let tz = Math.floor((cz - R) / TILE); tz <= Math.floor((cz + R) / TILE); tz++) {
      if (!source.has(tx >> 2, tz >> 2)) continue;
      const key = `${tx}_${tz}`;
      if (!jobs.has(key)) {
        const n = await near(tx, tz);
        const data = tileJob(n, tx, tz, 0), city = context(n, tx, tz).city, own = city.tiles[4];
        const lanes = city.graph.edges.filter((e) => !e.lv).map((e) => e.pts);
        jobs.set(key, { col: data.col, rails: stationRails(tx * TILE, tz * TILE, (tx + 1) * TILE, (tz + 1) * TILE), trees: data.trees,
          buildings: own.buildings.filter((b) => !clearedRing(b.ring)), lanes });
      }
      const j = jobs.get(key);
      col.addTile(j.col);
      if (j.rails) col.addTile(j.rails);
      buildings.push(...j.buildings);
      trees.push(...j.trees);
      roads.push(...j.lanes);
    }
  }
  // drawn triangles of the landmarks, flat [ax ay az bx by bz cx cy cz] in the world
  const tris = [];
  const add = (a, ox, oy, oz, yaw = 0) => {
    const p = a.position, c = Math.cos(yaw), s = Math.sin(yaw);
    for (let i = 0; i < a.index.length; i += 3) {
      const t = [];
      for (let k = 0; k < 3; k++) { const o = a.index[i + k] * 3; t.push(ox + p[o] * c + p[o + 2] * s, oy + p[o + 1], oz - p[o] * s + p[o + 2] * c); }
      if (Math.max(t[1], t[4], t[7]) < 0.5) continue; // paint and paving
      if (Math.min(t[0], t[3], t[6]) > cx + R || Math.max(t[0], t[3], t[6]) < cx - R || Math.min(t[2], t[5], t[8]) > cz + R || Math.max(t[2], t[5], t[8]) < cz - R) continue;
      tris.push(t);
    }
  };
  for (const s of SITES) {
    if (Math.hypot(s.x - cx, s.z - cz) > 3600) continue;
    const m = await site(s);
    if (m.col.x1 > cx - R && m.col.x0 < cx + R && m.col.z1 > cz - R && m.col.z0 < cz + R) col.addTile(m.col);
    add(m.near, m.origin[0], 0, m.origin[1]);
    for (const h of m.herds ?? []) for (let i = 0; i < h.at.length; i += 5) add(h.data, h.at[i], h.at[i + 1], h.at[i + 2], h.at[i + 3]);
  }
  return { col, buildings, trees, roads, tris };
}

// ---------------------------------------------------------------- geometry
const segDist = (x, z, ax, az, bx, bz) => {
  const dx = bx - ax, dz = bz - az, l = dx * dx + dz * dz, t = l ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l)) : 0;
  return Math.hypot(x - ax - dx * t, z - az - dz * t);
};
function ringDist(r, x, z) {
  let inside = false, d = Infinity;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    if ((r[i + 1] > z) !== (r[j + 1] > z) && x < r[i] + (z - r[i + 1]) / (r[j + 1] - r[i + 1]) * (r[j] - r[i])) inside = !inside;
    d = Math.min(d, segDist(x, z, r[i], r[i + 1], r[j], r[j + 1]));
  }
  return inside ? 0 : d;
}
function triDist(t, x, z) {
  const side = (ax, az, bx, bz) => (bx - ax) * (z - az) - (bz - az) * (x - ax);
  const a = side(t[0], t[2], t[3], t[5]), b = side(t[3], t[5], t[6], t[8]), c = side(t[6], t[8], t[0], t[2]);
  if ((a >= 0 && b >= 0 && c >= 0) || (a <= 0 && b <= 0 && c <= 0)) if (a || b || c) return 0;
  return Math.min(segDist(x, z, t[0], t[2], t[3], t[5]), segDist(x, z, t[3], t[5], t[6], t[8]), segDist(x, z, t[6], t[8], t[0], t[2]));
}
// what is drawn above height `over` within r of (x, z)
function drawn(W, x, z, r, over) {
  for (const b of W.buildings) if (b.hi > over && ringDist(b.ring, x, z) < r) return `building ${b.hi} m high within ${r} m`;
  for (const t of W.tris) if (Math.max(t[1], t[4], t[7]) > over && triDist(t, x, z) < r) return `landmark at height ${Math.max(t[1], t[4], t[7]).toFixed(1)} within ${r} m`;
  return null;
}

// ---------------------------------------------------------------- the game
function vehicles(col) {
  const game = { scene: new THREE.Scene(), col, city: { ready: () => true, playable: () => true }, player: { pos: new THREE.Vector3(1e7, 0, 1e7) } };
  const V = new Vehicles(game);
  V.auto = false;
  return V;
}

// Is there a way from (x, z) to a street without jumping? Best first, towards the nearest one.
function walk(W, x, z, y) {
  let tx = x, tz = z, td = Infinity;
  for (const p of W.roads) for (let i = 0; i + 1 < p.length; i += 2) {
    const d = Math.hypot(p[i] - x, p[i + 1] - z);
    if (d < td) { td = d; tx = p[i]; tz = p[i + 1]; }
  }
  const col = W.col, S = 0.6, max = 600, bins = [[[0, 0, y]]], seen = new Set(['0,0']), p = { x: 0, z: 0 };
  let low = 0;
  for (let n = 0; n < 600000; n++) {
    while (low < bins.length && !bins[low]?.length) low++;
    if (low >= bins.length) break;
    const [i, j, fy] = bins[low].pop(), px = x + i * S, pz = z + j * S;
    if (fy < 0.6 && W.roads.some((r) => { for (let k = 0; k + 3 < r.length; k += 2) if (segDist(px, pz, r[k], r[k + 1], r[k + 2], r[k + 3]) < 3) return true; return false; })) return true;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const a = i + di, b = j + dj, k = `${a},${b}`;
      if (seen.has(k) || Math.abs(a * S) > max || Math.abs(b * S) > max) continue;
      const nx = x + a * S, nz = z + b * S, ny = col.floor(nx, nz, fy + 0.45);
      if (!(ny > fy - 1.2)) continue;
      p.x = nx; p.z = nz;
      if (col.push(p, 0.3, ny + 0.45, ny + 1.75)) continue;
      seen.add(k);
      const bin = Math.floor(Math.hypot(nx - tx, nz - tz) / 2);
      (bins[bin] ??= []).push([a, b, ny]);
      if (bin < low) low = bin;
    }
  }
  return false;
}

function checkHeli(W, V, spot) {
  const bad = [], { x, z } = spot, col = W.col, y = col.floor(x, z, 1);
  const what = drawn(W, x, z, 6, y + 0.5);
  if (what) bad.push(what);
  for (let i = 0; i < W.trees.length; i += 4) if (Math.hypot(W.trees[i] - x, W.trees[i + 1] - z) < 4.7 + 2 * W.trees[i + 2]) { bad.push('a tree in the rotor\'s reach'); break; }
  if (V._heliHits(x, y, z, spot.yaw, 0, 0)) bad.push('cuts something where it stands');
  // straight up, then away in the direction of the nose
  const v = V.spawn('heli', x, z, spot.yaw);
  let up = false, away = false;
  const keys = new Set(['Space']), input = { moveX: 0, moveY: 0, down: (c) => keys.has(c), hit: () => false };
  v.occupied = true;
  for (let i = 0; i < 120 * 6; i++) { v.prevYaw = v.pyaw; V._step(v, 1 / 120, input); }
  up = v.p.y > y + 30;
  keys.clear(); input.moveY = 1;
  for (let i = 0; i < 120 * 8; i++) { v.prevYaw = v.pyaw; V._step(v, 1 / 120, input); }
  away = Math.hypot(v.p.x - x, v.p.z - z) > 100;
  if (!up || !away) bad.push(`cannot fly out (height ${v.p.y.toFixed(0)}, ${Math.hypot(v.p.x - x, v.p.z - z).toFixed(0)} m away)`);
  V.release(v);
  if (!walk(W, x + 0.01, z + 3.2, col.floor(x, z + 3.2, y + 0.6)) && !walk(W, x + 1.9, z, col.floor(x + 1.9, z, y + 0.6))) bad.push('no way on foot from a street');
  return bad;
}

function checkBoat(W, V, spot) {
  const bad = [], { x, z, yaw } = spot, col = W.col;
  const what = drawn(W, x, z, 3, 0.5);
  if (what && !V._isWater(x, z)) bad.push(what);
  if (!V._boatFits(x, z, yaw)) bad.push('does not fit the water');
  // a way out: water wide enough to turn in, 150 m from the mooring
  const S = 3, seen = new Set(['0,0']), q = [[0, 0]], p = { x: 0, z: 0 };
  let far = 0;
  for (let h = 0; h < q.length && far < 150 && h < 20000; h++) {
    const [i, j] = q[h];
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const a = i + di, b = j + dj, k = `${a},${b}`, nx = x + a * S, nz = z + b * S;
      if (seen.has(k)) continue;
      seen.add(k);
      p.x = nx; p.z = nz;
      if (!V._isWater(nx, nz) || col.push(p, 1.5, -5, -3)) continue;
      far = Math.max(far, Math.hypot(a * S, b * S));
      q.push([a, b]);
    }
  }
  if (far < 150) bad.push(`shut in: the water ends ${far.toFixed(0)} m away`);
  // somewhere dry within reach of F (6.1 m from the middle of the boat) that a street leads to
  const banks = [];
  for (let r = 1.4; r <= 6; r += 0.4) for (let i = 0; i < 48; i++) {
    const a = i / 48 * Math.PI * 2, bx = x + Math.cos(a) * r, bz = z + Math.sin(a) * r, by = col.floor(bx, bz, 2.4);
    if (!(by > WATER_Y + 1) || by > 2.4) continue;
    p.x = bx; p.z = bz;
    if (!col.push(p, 0.35, by + 0.45, by + 1.75) && !banks.some((o) => Math.hypot(o[0] - bx, o[1] - bz) < 2)) banks.push([bx, bz, by]);
  }
  if (!banks.length) bad.push('no bank within reach');
  else if (!banks.some(([bx, bz, by]) => walk(W, bx, bz, by))) bad.push('the bank cannot be walked to from a street');
  return bad;
}

const anchors = [
  ...HARBOURS.map(([x, z], i) => ({ type: 'boat', x, z, name: `harbour ${i}`, max: 160, n: x === 200 && z === 20 ? 2 : 1 })),
  ...PADS.map(([x, z], i) => ({ type: 'heli', x, z, name: `pad ${i}`, max: PAD_REACH, n: 1 })),
  { type: 'heli', x: START_PAD[0], z: START_PAD[1], name: 'start pad', max: PAD_REACH, n: 1 },
];
const judge = async (a, R = 700) => {
  const W = await world(a.x, a.z, R), V = vehicles(W.col);
  const spots = [];
  // the boats or helicopter the game puts there, then a second choice (the player or a vehicle is on the first)
  for (let k = 0; k < a.n + 1; k++) {
    const spot = V._spiral({ type: a.type, x: a.x, z: a.z, r: 0, i: 0, max: a.max }, 1e6);
    if (!spot) break;
    spots.push(spot);
    V.spawn(a.type, spot.x, spot.z, spot.yaw);
  }
  for (const v of [...V.list]) V.release(v);
  const bad = spots.length < a.n ? [`only ${spots.length} places`] : [];
  spots.forEach((s, k) => {
    if (bad.length > 3) return;
    for (const why of (a.type === 'boat' ? checkBoat : checkHeli)(W, V, s)) bad.push(`place ${k + 1} (${s.x.toFixed(1)}, ${s.z.toFixed(1)}): ${why}`);
  });
  return { W, V, spots, bad };
};

// the nearest better place for a bad anchor: a pad wants 30 m clear of everything drawn, a harbour any good mooring
async function suggest(a) {
  const step = a.type === 'heli' ? 12 : 60, clear = +(arg('clear') || 30);
  const W = await world(a.x, a.z, 1300);
  for (let r = step; r <= 1200; r += step) {
    const n = Math.ceil(r * 6.283 / step);
    for (let i = 0; i < n; i++) {
      const x = Math.round(a.x + Math.cos(i / n * 6.283) * r), z = Math.round(a.z + Math.sin(i / n * 6.283) * r);
      const V = vehicles(W.col);
      if (a.type === 'heli') {
        if (Object.values(FIELDS).some((f) => ringDist(f.fence.flat(), x, z) === 0)) continue; // no way in through the fence
        const y = W.col.floor(x, z, 1);
        if (!(y > -0.5) || drawn(W, x, z, clear, y + 0.5) || W.col.push({ x, z }, clear * 0.66, y + 0.5, y + 3)) continue;
        if (W.roads.some((p) => { for (let k = 0; k + 3 < p.length; k += 2) if (segDist(x, z, p[k], p[k + 1], p[k + 2], p[k + 3]) < 12) return true; return false; })) continue;
        if (!V._trySpot('heli', x, z) || checkHeli(W, V, { x, z, yaw: 0 }).length) continue;
      } else {
        if (!V._trySpot('boat', x, z)) continue;
        if ((await judge({ ...a, x, z })).bad.length) continue;
      }
      return [x, z];
    }
  }
  return null;
}

let failed = 0;
const only = arg('only');
for (const a of anchors) {
  if (only !== undefined && a.name !== only) continue;
  const { spots, bad } = await judge(a);
  if (bad.length) failed++;
  console.log(`${bad.length ? 'FAIL' : 'ok  '} ${a.name} at ${a.x.toFixed(0)},${a.z.toFixed(0)}${spots[0] ? ` -> ${spots[0].x.toFixed(1)},${spots[0].z.toFixed(1)}` : ''}`);
  for (const b of bad) console.log(`       ${b}`);
  if (bad.length && arg('find') !== undefined) console.log(`       suggestion: ${await suggest(a)}`);
}
// the boats and helicopters the missions bring: placed by the mission code, with the player already aboard
for (const [id, type, from, to] of [['river', 'boat', (m) => m.vehicleAt, (m) => m.points[0]], ['sky', 'heli', (m) => m.start, (m) => m.points[0]],
  ['grand', 'boat', (m) => m.points[5], (m) => m.points[6]], ['grand', 'heli', (m) => m.points[8], (m) => m.points[10]]]) {
  const name = `mission ${id} ${type}`, i = MISSIONS.findIndex((m) => m.id === id);
  if (only !== undefined && name !== only) continue;
  const a = { ...from(MISSIONS[i]) }, W = await world(a.x, a.z), V = vehicles(W.col);
  const game = { scene: V.game.scene, col: W.col, city: V.game.city, player: V.game.player, vehicles: V };
  const M = new Missions(game);
  M.active = i;
  const v = M._board(type, a, to(MISSIONS[i]), false), at = { x: v.pos.x, z: v.pos.z, yaw: v.yaw };
  V.release(v);
  // nobody has to walk to these
  const bad = (type === 'boat' ? checkBoat : checkHeli)(W, V, at).filter((why) => !/bank|on foot/.test(why));
  if (bad.length) failed++;
  console.log(`${bad.length ? 'FAIL' : 'ok  '} ${name} at ${at.x.toFixed(1)},${at.z.toFixed(1)}`);
  for (const b of bad) console.log(`       ${b}`);
}
console.log(failed ? `${failed} places are wrong` : 'every boat and helicopter place is good');
process.exit(failed ? 1 : 0);
