// Level crossings on the real map: many trains through every one with traffic and people about; nothing may ever be
// inside a train. node tools/test_crossings.mjs [sim minutes per crossing]
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { Vector3, Scene, PerspectiveCamera } from 'three/webgpu';
import { openSource, regionJob, tileJob, regionsFor, REGION, TILE } from '../src/regions.js';
import { Collision } from '../src/collision.js';
import { City } from '../src/city.js';
import { Traffic, CARS, clock } from '../src/traffic.js';
import { People } from '../src/people.js';
import { Train, HALF_W, HALF_L, CARS_PER } from '../src/train.js';
import { reference, REF_MS } from './reference.mjs';

let failed = 0;
const check = (ok, label, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`); if (!ok) failed++; };

// the sources fetch from the page; here the page is public/ on disk
const realFetch = globalThis.fetch;
globalThis.fetch = async url => {
  if (!String(url).startsWith('file:')) return realFetch(url);
  const path = fileURLToPath(url);
  return fs.existsSync(path) ? new Response(fs.readFileSync(path)) : new Response('', { status: 404 });
};
const base = pathToFileURL(new URL('../public/', import.meta.url).pathname).href;

/** The game's road graph and event plumbing without its renderer. */
class Stream {
  constructor(source) {
    this.source = source;
    this.col = new Collision();
    const c = this.city = Object.create(City.prototype), N = 32768;
    Object.assign(c, {
      tiles: new Map(), regions: new Map(), lLines: [], _nodeKeys: new Map(), _nodeKey: new Float64Array(N), _refs: new Uint8Array(N),
      _freeNodes: [], _nodeTop: 0, _freeEdges: [], _listeners: { region: new Set(), tile: new Set() }, _wantRegions: { has: () => true },
      _has: { has: k => source.has(...k.split('_').map(Number)) }, bounds: source.bounds,
      graph: {
        nx: new Float32Array(N).fill(1e9), nz: new Float32Array(N).fill(1e9), ny: new Float32Array(N), sig: new Uint8Array(N), offset: new Float32Array(N),
        owner: new Int32Array(N).fill(-1), out: Array.from({ length: N }, () => []), edges: [],
        nodeGen: new Uint32Array(N), edgeGen: new Uint32Array(N * 2), version: 0,
      },
    });
    this.data = new Map();
    this.added = this.removed = 0;
  }

  async _data(rx, rz) {
    const key = `${rx}_${rz}`;
    if (!this.data.has(key)) this.data.set(key, await this.source.get(rx, rz));
    return this.data.get(key);
  }

  /** Loads and unloads around (x, z) like the game does; `limit` new tiles at most. */
  async move(x, z, full = 550, graph = 1100, limit = 1e9) {
    const c = this.city, box = (x0, z0, size) => Math.hypot(Math.max(x0 - x, 0, x - x0 - size), Math.max(z0 - z, 0, z - z0 - size));
    for (let rz = Math.floor((z - graph) / REGION); rz * REGION <= z + graph; rz++) {
      for (let rx = Math.floor((x - graph) / REGION); rx * REGION <= x + graph; rx++) {
        const key = `${rx}_${rz}`;
        if (c.regions.has(key) || box(rx * REGION, rz * REGION, REGION) > graph || !this.source.has(rx, rz)) continue;
        c._addRegion(key, regionJob(await this._data(rx, rz)));
        this.added++;
      }
    }
    const want = [];
    for (let tz = Math.floor((z - full) / TILE); tz * TILE <= z + full; tz++) {
      for (let tx = Math.floor((x - full) / TILE); tx * TILE <= x + full; tx++) {
        const d = box(tx * TILE, tz * TILE, TILE);
        if (d <= full && !c.tiles.has(`${tx}_${tz}`) && this.source.has(tx >> 2, tz >> 2)) want.push([d, tx, tz]);
      }
    }
    want.sort((a, b) => a[0] - b[0]);
    for (const [, tx, tz] of want.slice(0, limit)) await this.tile(tx, tz);
    for (const t of [...c.tiles.values()]) {
      if (box(t.x0, t.z0, TILE) <= full + 300) continue;
      c._emit('tile', c._tileEvent('remove', t));
      this.col.removeTile(t.col);
      c.tiles.delete(t.key);
    }
    for (const r of [...c.regions.values()]) {
      if (box(r.x0, r.z0, REGION) <= graph + 800) continue;
      c._removeRegion(r);
      this.data.delete(r.key);
      this.removed++;
    }
  }

  async tile(tx, tz) {
    const c = this.city, near = new Map();
    for (const [rx, rz] of regionsFor(tx, tz)) if (this.source.has(rx, rz)) near.set(`${rx}_${rz}`, await this._data(rx, rz));
    const d = tileJob(near, tx, tz, 0), key = `${tx}_${tz}`;
    const t = { key, tx, tz, lod: 0, x0: tx * TILE, z0: tz * TILE, x1: (tx + 1) * TILE, z1: (tz + 1) * TILE, col: d.col, crossings: d.crossings };
    // where the trees, lamps and signal poles stand, as the game keeps it for drawing them
    const set = (a, stride) => { const m = new Float32Array(a.length / stride * 16); for (let i = 0; i < a.length / stride; i++) { m[i * 16 + 12] = a[i * stride] - t.x0; m[i * 16 + 13] = 0.12; m[i * 16 + 14] = a[i * stride + 1] - t.z0; m[i * 16] = stride === 4 && a === d.trees ? a[i * 4 + 2] : 1; } return { m }; };
    t.props = { trees: set(d.trees, 4), lamps: set(d.lamps, 3), signals: set(d.posts, 4) };
    this.col.addTile(d.col);
    c.tiles.set(key, t);
    c._emit('tile', c._tileEvent('add', t));
  }
}


const source = await openSource(base, '');
const MINUTES = +(process.argv[2] ?? 3), DT = 1 / 20;
let now = 0;
clock.now = () => now; // the same work in every run

function makeGame(world, x, z) {
  const game = { scene: new Scene(), camera: new PerspectiveCamera(), col: world.col, city: world.city, time: 0, dt: DT, paused: false, vehicles: { list: [] } };
  world.city.game = game;
  world.city._listeners.region.clear(); world.city._listeners.tile.clear();
  game.player = { pos: new Vector3(x, 0.12, z), vel: new Vector3(), yaw: 0, mode: 'foot', stamina: 3, hits: 0, hitBy() {} };
  game.player.focus = game.player.pos;
  game.camera.position.set(x, 30, z + 40);
  game.camera.lookAt(x, 0, z);
  return game;
}

// whether a body with its middle at (x, z), heading (hx, hz), is inside any car of any train
function inTrain(cars, x, y, z, hx, hz, half, wide) {
  for (let k = -2; k <= 2; k++) for (let j = -1; j <= 1; j++) {
    const px = x + hx * k * half / 2 - hz * j * wide, pz = z + hz * k * half / 2 + hx * j * wide;
    for (const c of cars) {
      const dx = px - c.x, dz = pz - c.z, v = dx * c.hx + dz * c.hz, u = -dx * c.hz + dz * c.hx;
      if (Math.abs(v) < HALF_L && Math.abs(u) < HALF_W && Math.abs(y - (c.y - 1)) < 2) return true;
    }
  }
  return false;
}

const world = new Stream(source);
// where the crossings are: the baked table, which must still be what the map and the lines give
const { default: XINGS } = await import('../src/xings.js');
const { LINES } = await import('../src/cta.js');
const found = XINGS.map((s) => ({ x: s.x, z: s.z, lines: s.entries.map((e) => LINES[e[0]].name), roads: s.roads.length }));
let baked = true;
try { execFileSync(process.execPath, [fileURLToPath(new URL('./bake_crossings.mjs', import.meta.url)), '--check']); } catch { baked = false; }
check(baked, 'the baked table is up to date', 'node tools/bake_crossings.mjs');
console.log(`     ${found.length} crossings: ${[...new Set(found.flatMap((f) => f.lines))].join(', ')}; without a road: ${found.filter((f) => !f.roads).length}`);
check(found.length >= 15, 'crossings found', `${found.length}`);
// the data has one mapped crossing on the Pink Line where the road graph has no street
check(found.filter((f) => !f.roads).length <= 1, 'crossings have their road and gates', found.filter((f) => !f.roads).map((f) => `none at ${f.x | 0},${f.z | 0}`).join());

const total = { passes: 0, cars: 0, people: 0, parked: 0, waited: 0, stuck: 0, held: 0, worstHeld: 0, shut: 0, frames: 0, ms: 0, crossed: 0 };
let train = null;
for (const site of found) {
  await world.move(site.x, site.z, 420, 1100);
  const game = makeGame(world, site.x + 45, site.z + 45);
  const traffic = game.traffic = new Traffic(game), people = game.people = new People(game);
  train = game.train = new Train(game);
  const X = train.crossings, on = new Map();
  let was = new Set(), seen = new Set();
  for (let f = 0; f < MINUTES * 60 / DT; f++) {
    now += DT * 1000; game.time += DT;
    traffic.update(DT); people.update(DT);
    const t0 = performance.now();
    train.update(DT);
    total.ms += performance.now() - t0; total.frames++;
    const near = X.sites.filter((s) => Math.hypot(s.x - site.x, s.z - site.z) < 150);
    const closed = new Set(near.filter((s) => s.closed));
    for (const s of closed) if (!was.has(s)) total.passes++;
    was = closed;
    for (const s of near) { s.run = s.closed ? (s.run ?? 0) + DT : 0; total.shut = Math.max(total.shut, s.run); }
    const cars = [];
    for (const t of train.trains) if (t.active && t.slot >= 0) for (const c of t.cars) if (c.on && Math.abs(c.x - site.x) < 200 && Math.abs(c.z - site.z) < 200) cars.push(c);
    if (!cars.length && !closed.size && f % 5) continue;
    for (let i = 0; i < traffic.total; i++) {
      const c = traffic.cars[i];
      if (!c.active || Math.hypot(c.x - game.player.pos.x, c.z - game.player.pos.z) > 250) { on.delete(i); seen.delete(i); continue; } // further off it is not drawn
      if (c.held && c.v < 0.5) total.waited++;
      const s = X.at(c.x, c.z);
      if (s) { seen.add(i); const n = (on.get(i) ?? 0) + DT; on.set(i, n); if (n > 40 && n - DT <= 40) total.stuck++; } else { on.delete(i); if (seen.delete(i)) total.crossed++; }
      if (cars.length && inTrain(cars, c.x, c.y, c.z, c.hx, c.hz, c.half, 0.9)) total.cars++;

    }
    if (cars.length) {
      for (const p of people.list) if (p.state && p.state !== 'ride' && p.state !== 'alight' && p.state !== 'board' && !p.plat && inTrain(cars, p.x, p.y, p.z, 0, 1, 0.3, 0.3)) total.people++;
      traffic.parked.near(site.x, site.z, 150, (c) => { if (inTrain(cars, c.x, c.y, c.z, c.hx, c.hz, c.half, 0.9)) total.parked++; });
    }
    for (const t of train.trains) if (t.active && X.room(t) < 0.5 && t.v < 0.1) { total.held++; t.heldFor = (t.heldFor ?? 0) + DT; total.worstHeld = Math.max(total.worstHeld, t.heldFor); } else t.heldFor = 0;
  }
}
console.log(`     ${total.passes} closings, ${total.crossed} cars over the tracks, ${(total.waited * DT / 60).toFixed(0)} car-minutes waiting at gates, train held ${(total.held * DT).toFixed(0)} s (longest ${total.worstHeld.toFixed(0)} s), train update ${(total.ms / total.frames).toFixed(3)} ms`);
check(total.passes >= found.length, 'trains passed', `${total.passes} closings`);
check(total.crossed >= 100, 'cars get over the tracks', `${total.crossed}`);
check(total.cars === 0, 'no car inside a train', `${total.cars} car samples`);
check(total.people === 0, 'nobody inside a train', `${total.people} samples`);
check(total.parked === 0, 'no parked car inside a train', `${total.parked} samples`);
check(total.stuck === 0, 'nobody left standing on the tracks', `${total.stuck} cars over 40 s`);
check(total.shut < 90, 'a crossing opens again', `longest closing ${total.shut.toFixed(0)} s`);
check(total.worstHeld < 60, 'no train held for long', `${total.worstHeld.toFixed(0)} s`);

// the pavement along the rails (W 21st Pl, beside the Pink Line): nobody is put there, walks there or meets a train
{
  const { onRails } = await import('../src/rails.js');
  await world.move(-10490, 4120, 420, 1100);
  const game = makeGame(world, -10490, 4150);
  const traffic = game.traffic = new Traffic(game), people = game.people = new People(game);
  train = game.train = new Train(game);
  let on = 0, hit = 0, seen = 0;
  for (let f = 0; f < 4 * 60 / DT; f++) {
    now += DT * 1000; game.time += DT;
    traffic.update(DT); people.update(DT); train.update(DT);
    const cars = [];
    for (const t of train.trains) if (t.active && t.slot >= 0) for (const c of t.cars) if (c.on && Math.abs(c.x + 10490) < 200 && Math.abs(c.z - 4120) < 100) cars.push(c);
    for (const p of people.list) {
      if (p.state !== 'walk' && p.state !== 'phone' && p.state !== 'chat' && p.state !== 'sit' && p.state !== 'cross') continue;
      if (Math.abs(p.x + 10490) < 130 && Math.abs(p.z - 4120) < 40) seen++;
      if (p.z > 4100 && p.z < 4140 && onRails(p.x, p.z)) on++;
      if (cars.length && inTrain(cars, p.x, p.y, p.z, 0, 1, 0.3, 0.3)) hit++;
    }
  }
  check(on === 0 && hit === 0 && seen > 0, 'nobody walks along the rails', `${on} samples on them, ${hit} inside a train, of ${seen} samples of people about`);
}

// what the crossings themselves add to a frame: every entry from outside timed, beside one and far from all. The machine's
// pace is taken as in test_life, by the reference work done after every frame (wall clock, as the entries are timed)
// SLOW=2 counts every entry's own time twice over, to show that the limit catches it
{
  const SLOW = +process.env.SLOW || 1;
  for (let i = 0; i < 300; i++) reference(); // compiled before it is timed
  for (const [name, x, z] of [['beside one', found[0].x, found[0].z], ['away from all', 0, 0]]) {
    await world.move(x, z, 420, 1100);
    const game = makeGame(world, x + 30, z + 30);
    const traffic = game.traffic = new Traffic(game), people = game.people = new People(game);
    train = game.train = new Train(game);
    train.update(DT);
    const X = train.crossings;
    let ms = 0, inner = 0, over = 0;
    for (const k of ['update', 'carGap', 'at', 'ahead', 'room', 'inside', 'onRail']) {
      const f = X[k].bind(X);
      X[k] = (...a) => {
        if (inner++) { const r = f(...a); inner--; return r; }
        const t0 = performance.now(), r = f(...a), t = performance.now() - t0;
        ms += t + Math.max(0, t - over) * (SLOW - 1); inner--; return r; // counted, not spun: a spin cannot be that short
      };
    }
    // what timing one call itself costs, to be taken off
    const probe = () => 0;
    let calls = 0;
    for (let i = 0; i < 2e5; i++) { const t0 = performance.now(), r = probe(i); over += performance.now() - t0 + r; }
    over /= 2e5;
    for (const k of ['update', 'carGap', 'at', 'ahead', 'room']) { const f = X[k]; X[k] = (...a) => { calls++; return f(...a); }; }
    const frames = 90 / DT;
    let ref = 0, sum = 0;
    for (let f = 0; f < frames; f++) {
      now += DT * 1000; game.time += DT; traffic.update(DT); people.update(DT); train.update(DT);
      const t0 = performance.now();
      sum += reference();
      ref += performance.now() - t0;
    }
    const pace = sum > 0 ? ref / frames / REF_MS : NaN, net = Math.max(0, ms - over * calls) / frames;
    check(net / pace < 0.05, `the crossings' own time, ${name}`, `${(net / pace).toFixed(3)} ms a frame at reference pace (${net.toFixed(3)} as run, pace ${pace.toFixed(2)}; ${(ms / frames).toFixed(3)} with the ${Math.round(calls / frames)} timer readings)`);
  }
}

// the player's own car on the tracks: with him in it the trains stop short; left there it is pushed off
for (const driven of [true, false]) {
  const site = found.find((f) => f.lines[0] === 'Pink' && f.roads);
  await world.move(site.x, site.z, 420, 1100);
  const game = makeGame(world, site.x + 30, site.z + 30);
  train = game.train = new Train(game);
  train.update(DT);
  const X = train.crossings, s = X.sites.find((s) => Math.hypot(s.x - site.x, s.z - site.z) < 40), e = s.entries[0];
  const v = { type: 'car', pos: new Vector3(s.x - s.tz * e.c, 0.1, s.z + s.tx * e.c), yaw: Math.atan2(s.tz, -s.tx) };
  game.vehicles.list.push(v);
  if (driven) { game.player.mode = 'car'; game.player.vehicle = v; game.player.pos.copy(v.pos); }
  const home = v.pos.clone();
  let hits = 0, stopped = 0, closings = 0, closed = false;
  for (let f = 0; f < 12 * 60 / DT; f++) {
    now += DT * 1000; game.time += DT;
    train.update(DT);
    if (s.closed && !closed) closings++;
    closed = s.closed;
    const cars = [];
    for (const t of train.trains) if (t.active && t.slot >= 0) for (const c of t.cars) if (c.on) cars.push(c);
    if (inTrain(cars, v.pos.x, v.pos.y, v.pos.z, -Math.sin(v.yaw), -Math.cos(v.yaw), 2.3, 0.9)) hits++;
    if (train.trains.some((t) => t.active && X.room(t) < 0.5 && t.v < 0.1)) stopped++;
    if (driven && stopped * DT > 60) break;
  }
  if (driven) check(hits === 0 && stopped > 0, "a train stops short of the player's car on the tracks", `${hits} samples inside, held ${(stopped * DT).toFixed(0)} s`);
  else check(hits === 0 && v.pos.distanceTo(home) > 1.5, 'a car left on the tracks is pushed off before the train is there', `${hits} samples inside, moved ${v.pos.distanceTo(home).toFixed(1)} m, ${closings} closings`);
}
// the player's car against a lowered arm: the arm gives way, the car is only slowed
{
  const site = found.find((f) => f.lines[0] === 'Pink' && f.roads);
  await world.move(site.x, site.z, 420, 1100);
  const game = makeGame(world, site.x + 30, site.z + 30);
  train = game.train = new Train(game);
  train.update(DT);
  const X = train.crossings, g = X.gates.find((g) => Math.hypot(g.s.x - site.x, g.s.z - site.z) < 40);
  const car = { type: 'car', pos: new Vector3(g.x + g.ax * 1.5, 0.1, g.z + g.az * 1.5), vel: new Vector3(10, 0, 0) };
  Object.assign(game.player, { mode: 'car', vehicle: car });
  g.s.arm = 1;
  X._hit();
  check(g.broken && car.vel.x > 7 && car.vel.x < 10, 'a lowered arm gives way to the car', `speed 10 -> ${car.vel.x.toFixed(1)}`);
}
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
