// Headless checks for the LIFE systems on the real map: node tools/test_life.mjs
// The world is streamed with the game's own graph stitching (City) and tile jobs (regions.js).
import { execFile } from 'node:child_process';
import { Npc } from '../src/npc.js';
import fs from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { Vector3, Scene, PerspectiveCamera } from 'three/webgpu';
import { openSource, regionJob, tileJob, regionsFor, REGION, TILE } from '../src/regions.js';
import { Collision } from '../src/collision.js';
import { City } from '../src/city.js';
import { Traffic, CARS, clock } from '../src/traffic.js';
import { People } from '../src/people.js';
import { Missions } from '../src/missions.js';
import { Train, FLOOR, DOOR_V, HALF_W, CARS_PER } from '../src/train.js';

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
        nx: new Float32Array(N).fill(1e9), nz: new Float32Array(N).fill(1e9), sig: new Uint8Array(N), offset: new Float32Array(N),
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
    this.col.addTile(d.col);
    c.tiles.set(key, t);
    c._emit('tile', c._tileEvent('add', t));
  }
}

// downtown, all of it, for the checks that are not about streaming
const source = await openSource(base, '');
const downtown = new Stream(source);
{
  const t0 = performance.now();
  for (let rz = -2; rz <= 1; rz++) for (let rx = -1; rx <= 0; rx++) if (source.has(rx, rz)) downtown.city._addRegion(`${rx}_${rz}`, regionJob(await downtown._data(rx, rz)));
  for (let tz = -5; tz <= 4; tz++) for (let tx = -4; tx <= 3; tx++) if (source.has(tx >> 2, tz >> 2)) await downtown.tile(tx, tz);
  console.log(`     downtown: ${downtown.city.regions.size} regions, ${downtown.city.tiles.size} tiles in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
}
const col = downtown.col;
const crossings = () => [...downtown.city.tiles.values()].flatMap(t => t.crossings);

export function makeGame(world = downtown) {
  const game = { scene: new Scene(), camera: new PerspectiveCamera(), col: world.col, city: world.city, time: 0, dt: 0, paused: false, vehicles: { list: [] } };
  world.city.game = game;
  world.city._listeners.region.clear(); world.city._listeners.tile.clear();
  game.player = { pos: new Vector3(120, 0.12, 60), vel: new Vector3(), yaw: 0, mode: 'foot', stamina: 3, hits: 0, hitBy() { this.hits++; } };
  game.player.focus = game.player.pos;
  game.camera.position.set(120, 4, 70);
  return game;
}

// ---------------------------------------------------------------- traffic
const SEED = process.env.TRAFFIC_SEED === undefined ? null : +process.env.TRAFFIC_SEED;
/**
 * A repeatable stand-in for the machine's speed: every look at the clock moves it on by the step drawn for that frame, so a
 * frame gets through anything from all of its queued work down to a single step of it.
 */
function schedule(seed, tr) {
  let r = (seed * 2654435761 + 977) % 2147483647 || 1, t = 0, step = 0, left = 0;
  const rand = () => (r = r * 48271 % 2147483647) / 2147483647;
  clock.now = () => (t += step);
  tr._rand = 1 + Math.floor(rand() * 2147483000);
  const STEPS = [0.001, 0.02, 0.1, 0.3, 0.75, 2]; // from a fast machine to one that only ever starts a job
  return { frame() { if (left-- <= 0) { step = STEPS[(rand() * STEPS.length) | 0]; left = (rand() * 90) | 0; } } };
}

/** Pairs of bodies inside one another where the camera can see them. Each pair of cars is counted once. */
function passing(tr, game, seen) {
  const cam = game.camera, look = cam.getWorldDirection(new Vector3()), live = [];
  for (let i = 0; i < tr.total; i++) {
    const c = tr.cars[i];
    if (!c.active || c.knocked) continue;
    const dx = c.x - cam.position.x, dz = c.z - cam.position.z, d = Math.hypot(dx, dz);
    if (d < 150 && dx * look.x + dz * look.z > 0.5 * d * Math.hypot(look.x, look.z)) live.push([c, i]);
  }
  let n = 0;
  for (let a = 0; a < live.length; a++) for (let b = a + 1; b < live.length; b++) {
    const [p, i] = live[a], [q, j] = live[b];
    if (Math.abs(p.x - q.x) > 14 || Math.abs(p.z - q.z) > 14 || !inside(p, q)) continue;
    const k = `${i}:${j}`;
    if (seen.has(k)) continue;
    seen.add(k); n++;
  }
  return n;
}
/** The two bodies (1.8 m wide) overlap by more than a mirror's width. */
function inside(a, b) {
  const la = a.half - 0.9, lb = b.half - 0.9;
  for (let s = -la; s <= la + 1e-6; s += la / 2) {
    const x = a.x + a.hx * s - b.x, z = a.z + a.hz * s - b.z;
    const t = Math.max(-lb, Math.min(lb, x * b.hx + z * b.hz));
    if (Math.hypot(x - b.hx * t, z - b.hz * t) < 1.5) return true;
  }
  return false;
}

function traffic() {
  console.log('--- traffic, 5 minutes ---');
  const game = makeGame(), tr = new Traffic(game), dt = 1 / 30, G = game.city.graph, paint = crossings();
  const slicing = SEED === null ? null : schedule(SEED, tr);
  let through = 0;
  const throughAt = new Set();
  let inBox = 0, ran = 0, atLine = 0, onPaint = 0, rest = 0;
  const spots = [[120, 60], [-450, 600], [-200, 1100]];
  game.player.pos.y = 30; // out of the road, so nothing waits for the player
  let speedSum = 0, speedN = 0, stoppedLong = 0, overlapFrames = 0, worstOverlap = 0, offLane = 0, bad = 0, total = 0, worst = 0, knockedOverlaps = 0;
  const times = [];
  const stuck = new Map();
  const frames = 5 * 60 * 30;
  for (let f = 0; f < frames; f++) {
    if (f % (100 * 30) === 0) { const s = spots[(f / 3000) | 0]; game.player.pos.set(s[0], 30, s[1]); game.camera.position.set(s[0], 40, s[1] + 20); game.camera.lookAt(s[0], 0, s[1] - 50); game.camera.updateMatrixWorld(); }
    game.time += dt;
    slicing?.frame();
    const t0 = performance.now();
    tr.update(dt);
    if (f % 6 === 0 && f > 90) through += passing(tr, game, throughAt);
    const el = performance.now() - t0;
    // stopping at signals: never past the painted line, never on an edge inside a junction
    if (f % 15 === 0) for (const c of tr.cars) {
      if (!c.active || c.knocked || c.v > 0.05) continue;
      const e = G.edges[c.d >> 1];
      if (!c.conn && c.blocker === -1 && G.owner[e.a] >= 0 && G.owner[e.a] === G.owner[e.b]) inBox++;
      if (c.atLight) { const d = tr._toLine(c); atLine++; if (d < -1.6) ran++; }
    }
    // at rest inside a junction or on its crosswalks, over every signalled crossing
    if (f % 30 === 0 && f > 900) for (const c of tr.cars) {
      if (!c.active || c.knocked || c.v > 0.1 || c.waited < 3) continue;
      rest++;
      for (const s of paint) {
        if (Math.abs(c.x - s.x) > 40 || Math.abs(c.z - s.z) > 40) continue;
        const d = (c.x - s.x) * s.dx + (c.z - s.z) * s.dz, l = (c.x - s.x) * -s.dz + (c.z - s.z) * s.dx;
        if (l > s.lo && l < s.hi && d > 0 && d < s.D + 2.8 + c.half - 0.6) { onPaint++; break; }
      }
    }
    if (f > 60) { times.push(el); total += el; worst = Math.max(worst, el); }
    if (f % 30) continue;
    const cars = tr.cars.filter(c => c.active);
    for (const c of cars) {
      if (![c.x, c.z, c.v, c.hx, c.hz].every(Number.isFinite)) bad++;
      if (f > 900) { speedSum += c.v; speedN++; }
      const k = c.waited > 45 ? 1 : 0; stoppedLong += k;
      if (!c.conn && !c.knocked) {
        const e = G.edges[c.d >> 1], p = e.pts;
        let d = 1e9;
        for (let i = 0; i + 2 < p.length; i += 2) {
          const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1], l2 = dx * dx + dz * dz || 1;
          const u = Math.max(0, Math.min(1, ((c.x - p[i]) * dx + (c.z - p[i + 1]) * dz) / l2));
          d = Math.min(d, Math.hypot(c.x - p[i] - dx * u, c.z - p[i + 1] - dz * u));
        }
        if (d > e.w / 2 + 0.6) offLane++;
      }
    }
    let ov = 0;
    for (let i = 0; i < cars.length; i++) for (let j = i + 1; j < cars.length; j++) {
      const a = cars[i], b = cars[j];
      if (Math.hypot(a.x - b.x, a.z - b.z) < 1.5) { ov++; const k = a.d * 1e6 + b.d; stuck.set(k, (stuck.get(k) || 0) + 1); }
    }
    if (ov) overlapFrames++;
    worstOverlap = Math.max(worstOverlap, ov);
  }
  const active = tr.cars.slice(0, CARS).filter(c => c.active).length;
  times.sort((a, b) => a - b);
  check(bad === 0, 'no NaN');
  check(through === 0, 'no car passes through another in view', `${through}${through ? ' at ' + [...throughAt].slice(0, 6) : ''}`);
  if (slicing) console.log('SEEDED ' + JSON.stringify({ seed: SEED, onPaint, rest, through, at: [...throughAt].slice(0, 6), flows: +(speedSum / speedN).toFixed(2) }));
  check(onPaint / rest < 0.005, 'junctions and crosswalks are kept clear', `${onPaint} of ${rest} standing (3 s+) samples inside`);
  check(atLine > 100 && ran / atLine < 0.02, 'cars stop at the painted line', `${ran} of ${atLine} waiting samples over it`);
  check(inBox < atLine * 0.02, 'no stopping inside a junction', `${inBox} samples`);
  check(active > 90, 'cars alive', `${active}/${CARS}, buses ${tr.buses.count} on ${tr.buses.routes.length} routes`);
  check(worstOverlap <= 6, 'no pile-ups', `samples with a pair closer than 1.5 m: ${overlapFrames}/${frames / 30}, worst ${worstOverlap} pairs, longest-lived pair ${Math.max(0, ...stuck.values())} s`);
  check(speedSum / speedN > 3.5, 'traffic flows', `mean speed ${(speedSum / speedN).toFixed(2)} m/s, car-seconds waiting over 45 s: ${stoppedLong}`);
  check(offLane / speedN < 0.01, 'cars stay in the road', `${offLane} of ${speedN} samples outside`);
  const mean = total / times.length;
  check(mean < 1.5, 'update time', `mean ${mean.toFixed(2)} ms, p99 ${times[(times.length * 0.99) | 0].toFixed(2)} ms, max ${worst.toFixed(1)} ms`);

  // a player standing in the road is stopped for, not run over
  // one with open road ahead, so that the player is what it stops for and not a queue
  const clear = c => [6, 12, 18, 24, 30].every(k => { const q = tr.ahead(c, k, { x: 0, z: 0 }); return tr.cars.every(o => o === c || !o.active || Math.hypot(o.x - q.x, o.z - q.z) > 6); });
  const c = tr.cars.find(c => c.active && Math.hypot(c.x - game.player.pos.x, c.z - game.player.pos.z) < 80 && c.v > 5 && c.type === 0 && !c.conn && tr.path(c.d, c.lane).len - c.s > 40 && clear(c));
  if (c) {
    const q = tr.ahead(c, 25, { x: 0, z: 0 });
    game.player.pos.set(q.x, 0.12, q.z);
    game.player.hits = 0;
    for (let f = 0; f < 240; f++) { game.time += dt; tr.update(dt); }
    check(game.player.hits === 0 && Math.hypot(c.x - q.x, c.z - q.z) < 15 && c.v < 1, 'cars brake for the player', `car at ${Math.hypot(c.x - q.x, c.z - q.z).toFixed(1)} m, speed ${c.v.toFixed(1)}`);
  }
  const near = tr.cars.find(c => c.active && c.type === 0);
  const got = tr.takeNearest({ x: near.x, y: 0, z: near.z }, 4);
  check(got && Number.isFinite(got.yaw), 'takeNearest');
}

/**
 * The same five minutes of traffic on a stand-in for a fast, slow and starved machine, different for every seed: the order
 * cars and queued work happen to fall in decides where junctions are tested. Each seed is its own process, two at a time.
 * TRAFFIC_SEED=n runs one of them by itself.
 */
async function apart(seeds = 20) {
  const run = env => new Promise(done => execFile(process.execPath, [fileURLToPath(import.meta.url)],
    { env: { ...process.env, ...env }, maxBuffer: 1 << 22 }, (err, out) => done({ seed: +env.TRAFFIC_SEED, name: env.STAND, ok: !err, out })));
  // the long ones first, then the seeds, never more than two processes at once
  const jobs = [...Object.keys(SPOTS).map(STAND => ({ STAND })), ...Array.from({ length: seeds }, (_, i) => ({ TRAFFIC_SEED: String(i + 1) }))];
  const done = [];
  await Promise.all([0, 1].map(async () => { while (jobs.length) done.push(await run(jobs.shift())); }));
  const line = (r, tag) => { const l = r.out.split('\n').find(l => l.startsWith(tag)); return l ? JSON.parse(l.slice(tag.length)) : null; };

  console.log('--- ten minutes standing still ---');
  for (const name of Object.keys(SPOTS)) {
    const r = line(done.find(d => d.name === name), 'STAND '), m = r?.mins;
    if (!m) { check(false, `standing at ${name}`, 'did not finish'); continue; }
    const mean = a => a.reduce((t, x) => t + x.speed, 0) / a.length, keeps = mean(m.slice(7)) / mean(m.slice(1, 4));
    const stopped = Math.max(...m.map(x => x.stopped)), longest = Math.max(...m.map(x => x.longest));
    check(keeps >= 0.85 && stopped < 0.45 && longest <= 90 && !r.through && !r.vanished, `traffic keeps moving at ${name}`,
      `speed ${m[0].speed.toFixed(1)} -> ${m[9].speed.toFixed(1)} m/s, last 3 min ${(keeps * 100).toFixed(0)}% of minutes 2-4, at most ${(stopped * 100).toFixed(0)}% stopped, longest wait ${longest.toFixed(0)} s, ${m[9].cars} cars, ${r.through} through each other, ${r.vanished} gone in view`);
  }

  console.log(`--- traffic under ${seeds} seeded slicing schedules ---`);
  const results = done.filter(d => !d.name).sort((a, b) => a.seed - b.seed);
  const read = r => line(r, 'SEEDED ');
  for (const r of results) if (!r.ok || !read(r)) console.log(`     seed ${r.seed}: ` + (r.out.split('\n').filter(l => l.startsWith('FAIL')).join('; ') || 'did not finish'));
  const got = results.map(read).filter(Boolean);
  const share = got.map(g => g.onPaint / g.rest), worst = Math.max(...share);
  check(results.every(r => r.ok) && got.length === seeds, 'every seeded run passes the traffic checks', `${results.filter(r => r.ok).length}/${seeds}; kept clear: worst ${(worst * 100).toFixed(2)}% of standing samples (limit 0.50%)`);
}

// ---------------------------------------------------------------- standing still
const SPOTS = { spawn: [141.9, 42], loop: [-149, 777], arterial: [-4277, -2366] }; // the last is Milwaukee and North

/**
 * Ten minutes of the game's life around a player who does not move: the streets must not silt up. One process per spot
 * (STAND=name), with the slicing clock stopped.
 */
async function standing(name) {
  let [x, z] = SPOTS[name];
  const world = new Stream(source);
  await world.move(x, z, 700, 1100);
  const game = makeGame(world), P = game.player, dt = 0.05;
  // on the nearest pavement clear of the carriageway: a player standing in the road rightly stops it
  const paved = (a, b) => { const y = world.col.floor(a, b, 2); return y > 0.08 && y < 0.3; };
  let at = [x, z];
  find: for (let r = 0; r < 60; r += 2) for (let k = 0; k < 24; k++) {
    const a = x + Math.cos(k / 24 * Math.PI * 2) * r, b = z + Math.sin(k / 24 * Math.PI * 2) * r;
    if (paved(a, b) && [[2, 0], [-2, 0], [0, 2], [0, -2]].every(([i, j]) => paved(a + i, b + j))) { at = [a, b]; break find; }
  }
  [x, z] = at;
  P.pos.set(x, 0.12, z);
  // parked cars jutting into the lanes about, as the game's kerbside ones can
  const list = [];
  game.vehicles = { list };
  game.camera.position.set(x, 4, z + 10); game.camera.lookAt(x, 1.5, z - 20); game.camera.updateMatrixWorld();
  game.traffic = new Traffic(game); game.people = new People(game); game.train = new Train(game); game.missions = new Missions(game);
  const tr = game.traffic, wait = new Float32Array(tr.total), mins = [], seen = new Set();
  let through = 0, vanished = 0;
  const look = game.camera.getWorldDirection(new Vector3());
  const inView = o => { const dx = o.x - game.camera.position.x, dz = o.z - game.camera.position.z, d = Math.hypot(dx, dz); return d < 150 && dx * look.x + dz * look.z > 0.5 * d; };
  const free = tr.free.bind(tr);
  tr.free = (c, i) => { if (c.active && i < CARS && inView(c)) vanished++; free(c, i); };
  function park() {
    for (let i = 0; i < 90 && list.length < 8; i++) {
      const c = tr.cars[i];
      if (!c.active || c.conn || Math.hypot(c.x - x, c.z - z) > 160 || Math.hypot(c.x - x, c.z - z) < 20) continue;
      const P = tr.path(c.d, c.lane), q = tr.sample(P, (P.len - P.t1 + P.t0) / 2, {});
      if (list.every(v => Math.hypot(v.pos.x - q.x, v.pos.z - q.z) > 30)) list.push({ pos: new Vector3(q.x - q.tz * 1.6, 0, q.z + q.tx * 1.6), yaw: Math.atan2(-q.tx, -q.tz) });
    }
  }
  for (let m = 1; m <= 10; m++) {
    let speed = 0, stopped = 0, n = 0, longest = 0;
    for (let f = 0; f < 60 / dt; f++) {
      game.time += dt;
      tr.update(dt); game.people.update(dt); game.train.update(dt); game.missions.update(dt);
      if (m === 1 && f === 200) park();
      if (f % 4 === 0 && (m > 1 || f > 100)) through += passing(tr, game, seen);
      for (let i = 0; i < tr.total; i++) {
        const c = tr.cars[i];
        wait[i] = c.active && c.v < 0.3 && !c.knocked && !(c.dwell > 0) ? wait[i] + dt : 0;
        longest = Math.max(longest, wait[i]);
        if (f % 20 || !c.active) continue;
        n++; speed += c.v; if (c.v < 0.3) stopped++;
      }
    }
    mins.push({ speed: speed / n, stopped: stopped / n, longest, cars: tr.cars.filter(c => c.active).length });
  }
  console.log('STAND ' + JSON.stringify({ name, mins, through, vanished, parked: list.length }));
}
// ---------------------------------------------------------------- CTA
function cta() {
  console.log('--- CTA, 10 minutes (after a 15 minute warm-up) ---');
  const game = makeGame(), t0 = performance.now(), tr = new Train(game);
  console.log(`     built in ${(performance.now() - t0).toFixed(0)} ms, ${tr.lines.length} line directions, ${tr.owner.length} track nodes`);
  const served0 = tr.stats.served.map(a => Uint16Array.from(a));
  let overlaps = 0, maxLive = 0, minLive = 99, doorBad = 0, doorN = 0, total = 0, frames = 0;
  const dt = 1 / 20, offenders = new Set(), v = new Vector3();
  const run = seconds => {
    for (let f = 0; f < seconds / dt; f++) {
      game.time += dt;
      const s = performance.now();
      tr.update(dt);
      total += performance.now() - s; frames++;
      if (f % 20) continue;
      const live = tr.trains.filter(t => t.active);
      for (const t of live) if (t.slot < 0) tr._pose(t);   // only trains with meshes are posed every frame
      maxLive = Math.max(maxLive, live.length); minLive = Math.min(minLive, live.length);
      // car bodies of different trains must never intersect
      for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) {
        for (const a of live[i].cars) for (const b of live[j].cars) {
          if (!a.on || !b.on || Math.abs(a.y - b.y) > 3 || Math.hypot(a.x - b.x, a.z - b.z) > 16) continue;
          let hit = false;
          for (let u = -7; u <= 7; u += 1) for (const s2 of [-1.3, 0, 1.3]) {
            const x = a.x + a.hx * u - a.hz * s2, z = a.z + a.hz * u + a.hx * s2;
            const dx = x - b.x, dz = z - b.z;
            if (Math.abs(dx * b.hx + dz * b.hz) < 7.2 && Math.abs(-dx * b.hz + dz * b.hx) < 1.3) hit = true;
          }
          if (hit) { overlaps++; offenders.add(`${live[i].line.name}/${live[j].line.name} at ${a.x.toFixed(0)},${a.z.toFixed(0)} dot ${(a.hx * b.hx + a.hz * b.hz).toFixed(2)} dist ${Math.hypot(a.x - b.x, a.z - b.z).toFixed(1)} v ${live[i].v.toFixed(1)}/${live[j].v.toFixed(1)}`); }
        }
      }
      // doors against the downtown platforms (tools/test_cta.mjs checks every station)
      for (const t of live) {
        if (!t.atStop || t.open < 0.9 || !t.atStop.platform || (t.atStop.platform.floor ?? FLOOR) !== FLOOR) continue;
        if (Math.abs(t.atStop.platform.x) > 700 || t.atStop.platform.z < -100 || t.atStop.platform.z > 1700) continue;   // collision loaded here
        const p = t.atStop.platform;
        for (const c of t.cars) for (const k of [-DOOR_V, DOOR_V]) {
          tr.local(c, t.side * (HALF_W + 0.5), k, FLOOR, v);
          const along = (v.x - p.x) * p.dirx + (v.z - p.z) * p.dirz, lat = Math.abs(-(v.x - p.x) * p.dirz + (v.z - p.z) * p.dirx);
          doorN++;
          if (Math.abs(along) > p.len / 2 || lat > 1.75 || col.floor(v.x, v.z, FLOOR + 0.3) < FLOOR - 0.15) { doorBad++; offenders.add(`door ${t.line.name} at ${t.atStop.name}: along ${along.toFixed(1)} lat ${lat.toFixed(1)} floor ${col.floor(v.x, v.z, FLOOR + 0.3).toFixed(2)}`); }
        }
      }
    }
  };
  run(600);
  check(overlaps === 0, 'no train overlaps', `${overlaps}`);
  check(tr.stats.removed === 0, 'no deadlock', `trains removed as stuck ${tr.stats.removed}, longest wait ${tr.stats.maxStall.toFixed(0)} s, live ${minLive}-${maxLive}`);
  check(doorN > 0 && doorBad / doorN < 0.02, 'doors open onto platforms', `${doorBad} of ${doorN} door samples off a platform`);
  console.log(`     mean update ${(total / frames).toFixed(3)} ms`);
  run(1200); // long run so every stop on every line is reached
  const missed = [];
  tr.lines.forEach((L, i) => L.stops.forEach((s, k) => { if (tr.stats.served[i][k] === served0[i][k]) missed.push(`${L.name}:${s.name}`); }));
  check(missed.length === 0, 'every stop served (30 min)', missed.join(', '));
  check(tr.stats.removed === 0 && overlaps === 0, 'still clean after 30 minutes', `removed ${tr.stats.removed}, overlaps ${overlaps}`);
  for (const o of [...offenders].slice(0, 12)) console.log('     ', o);

  // riding: stand in a car and be carried
  const t = tr.trains.find(t => t.active && t.slot >= 0 && t.v > 6 && t.cars[1].on);
  if (t) {
    const c = t.cars[1], P = game.player;
    P.pos.set(c.x, c.y, c.z); P.riding = true;
    P.carry = (dx, dz) => { P.pos.x += dx; P.pos.z += dz; };
    let worst = 0;
    for (let f = 0; f < 600; f++) {
      tr.update(dt);
      if (!t.active) break;
      worst = Math.max(worst, Math.hypot(P.pos.x - c.x, P.pos.z - c.z));
    }
    check(worst < 0.6, 'rider is carried with the car', `max drift ${worst.toFixed(2)} m over 30 s`);
    check(Math.abs(tr.floorAt(c.x, c.z, c.y + 0.4) - c.y) < 0.1, 'floorAt inside a car');
    const p = new Vector3(c.x - c.hz * 1.3, c.y, c.z + c.hx * 1.3);
    t.open = 0;
    check(tr.push(p, 0.35, c.y + 0.45, c.y + 1.75), 'car walls push back');
  }
}

// ---------------------------------------------------------------- crowd, named characters, missions
function crowd() {
  console.log('--- crowd and missions ---');
  const game = makeGame(), P = game.player, said = [];
  P.teleport = (x, z, y) => P.pos.set(x, y ?? Math.max(0, col.floor(x, z, 2)), z);
  P.sit = seat => { P.sitting = seat; }; P.stand = () => { P.sitting = null; };
  game.hud = { hint() {}, prompt() {}, toast: t => said.push(t), dialogue() {}, setMission() {}, setNav() {} };
  const veh = game.vehicles = {
    list: [], current: null,
    spawn(type, x, z, yaw) { const pos = new Vector3(x, type === 'boat' ? -5 : 0, z), v = { type, pos, p: pos, vel: new Vector3(), yaw }; this.list.push(v); return v; },
    enter(v) { this.current = v; P.vehicle = v; P.mode = v.type; },
    exit() { this.current = null; P.vehicle = null; P.mode = 'foot'; },
  };
  game.traffic = new Traffic(game);
  game.people = new People(game);
  game.train = new Train(game);
  game.missions = new Missions(game);
  const spots = [[120, 60], [-500, 355], [-12, 900]];
  let ms = 0, n = 0, bad = 0;
  const states = new Set();
  for (let f = 0; f < 3 * 60 * 30; f++) {
    if (f % 1800 === 0) { const s = spots[f / 1800]; P.teleport(s[0], s[1] + 25, 30); }
    game.time += 1 / 30;
    game.traffic.update(1 / 30);
    const t = performance.now();
    game.people.update(1 / 30);
    ms += performance.now() - t; n++;
    game.train.update(1 / 30);
    if (f % 30 === 0) for (const p of game.people.list) if (p.state) { states.add(p.state); if (![p.x, p.y, p.z, p.yaw, p.phase].every(Number.isFinite)) bad++; }
  }
  const live = game.people.list.filter(p => p.state).length;
  check(bad === 0 && live > 100, 'crowd is healthy', `${live} people, mean ${(ms / n).toFixed(2)} ms, states seen: ${[...states].sort().join(' ')}`);
  check(['walk', 'board', 'ride', 'pwait', 'leave'].every(s => states.has(s)), 'people wait for, board and leave trains');

  // walkers belong on the pavement; only signed crossings may be on the road
  let road = 0, walkers = 0, close = 0;
  for (const p of game.people.list) {
    if (p.state !== 'walk' || p.crossing) continue;
    walkers++;
    if (col.floor(p.x, p.z, 0.6) < 0.08) road++;
    if (game.people.list.filter(o => o !== p && o.state && Math.hypot(o.x - p.x, o.z - p.z) < 4).length > 5) close++;
  }
  check(road / walkers < 0.04, 'walkers stay off the road', `${road} of ${walkers} walkers on the carriageway`);
  check(close / walkers < 0.05, 'no crowd clumps', `${close} of ${walkers} walkers with more than 5 neighbours in 4 m`);
  // signalled crossings happen on the painted crosswalks
  let over = 0, off = 0;
  for (const p of game.people.list) {
    if (p.state !== 'cross' || p.leg !== 2) continue;
    const { a, b } = p.xw, dx = b[0] - a[0], dz = b[1] - a[1];
    over++;
    if (Math.abs((p.x - a[0]) * dz - (p.z - a[1]) * dx) / Math.hypot(dx, dz) > 1.5) off++;
  }
  check(game.people.walks.size > 20 && off === 0, 'pedestrians cross on the painted crosswalks', `${over} crossing now, ${off} off the paint`);
  const M = game.missions, G = game.city.graph, problems = [];
  for (const m of M.list) for (const p of [m.start, ...m.points]) {
    M._snap(p);
    if (p.t === 'boat' && col.floor(p.x, p.z, 1000) !== -Infinity) problems.push(`${m.id} boat point on land`);
    if (p.t === 'foot' && !(col.floor(p.x, p.z, 1.2) > 0.05)) problems.push(`${m.id} foot point not walkable`);
    if (p.t === 'car' && !G.nx.some((x, i) => x === p.x && G.nz[i] === p.z)) problems.push(`${m.id} car point off the road graph`);
  }
  check(problems.length === 0, 'checkpoints are valid on the real map', problems.join(', '));
  for (let i = 0; i < M.list.length; i++) {
    const m = M.list[i];
    veh.exit();
    M.start(i);
    let guard = 0;
    while (M.active !== null && guard++ < 200) {
      const p = m.points[M.index];
      if (P.mode !== p.t) { if (p.t === 'foot') veh.exit(); else veh.enter(veh.list.at(-1)); }
      const y = p.t === 'foot' ? M._height(p) - 0.9 : p.t === 'car' ? 0 : p.t === 'boat' ? -5 : p.y - 1;
      (P.vehicle ? P.vehicle.pos : P.pos).set(p.x, y, p.z);
      M.update(1);
    }
    check(M.lastResult?.id === m.id && !M.lastResult.failed, `mission "${m.title}" can be finished`, `par ${m.par} s`);
  }
  veh.exit();
  M.start(0);
  for (let t = 0; t < 1000 && M.state === 'run'; t++) M.update(1);
  check(M.state === 'failed', 'running out of time fails');
  M.restart();
  check(M.state === 'run' && M.index === 0, 'retry restarts');
  M.quit();
  const dee = game.people.npc.list[0];
  P.mode = 'foot'; P.teleport(dee.x + 1, dee.z, dee.y);
  game.people.npc.update(1 / 30);
  P.teleport(dee.x + 1, dee.z, dee.y);
  game.people.npc.update(1 / 30);
  check(game.interact(P) && game.people.npc.talking, 'F opens a named character dialogue');
  game.people.npc.choose(0);
  check(M.active === 0, 'the character hands out the mission');
}

// ---------------------------------------------------------------- streaming
async function streaming() {
  console.log('--- streaming: 10 minutes across the city, driving and flying ---');
  const full = !source.mock; // the whole city's region files, else downtown repeated
  const world = new Stream(full ? source : await openSource(base, 'repeat'));
  const route = [[120, 60], [120, 2400], [-2400, 2600], [-2400, 5200], [-9000, 5200], [-9000, -5000], [-2000, -7000], [120, 60]];
  const dt = 1 / 20, frames = 10 * 60 * 20, drive = 4 * 60 * 20; // drive the first four minutes, then fly
  await world.move(120, 60);
  const game = makeGame(world), P = game.player;
  game.traffic = new Traffic(game);
  game.people = new People(game);
  game.train = new Train(game);
  game.missions = new Missions(game);
  const tr = game.traffic, people = game.people, G = game.city.graph;

  // nothing may vanish in front of the camera, or appear on ground that is not in
  let seenGone = 0, seenPeople = 0, unready = 0, look = { x: 0, z: 1 }, streaming = false;
  const inView = o => { const dx = o.x - P.pos.x, dz = o.z - P.pos.z, d = Math.hypot(dx, dz); return d < 150 && dx * look.x + dz * look.z > 0.5 * d; };
  const free = tr.free.bind(tr);
  tr.free = (c, i) => { if (!streaming && c.active && i < CARS && inView(c)) seenGone++; free(c, i); };
  const place = tr.place.bind(tr);
  tr.place = (c, d, lane, s) => { place(c, d, lane, s); if (!c.line && !game.city.ready(c.x, c.z)) unready++; };
  const gone = people.remove.bind(people);
  people.remove = p => { if (!streaming && p.state && p.state !== 'ride' && p.state !== 'leave' && inView(p)) seenPeople++; gone(p); };

  game.npcs = new Npc(game);
  // every millisecond LIFE takes in a frame: the streaming event handlers as well as the updates
  let spent = 0, spans = [];
  // Linux counts the time a thread stood waiting for a core; that is the machine's doing, not the frame's
  let waited = 0;
  const queued = () => { try { return +fs.readFileSync('/proc/thread-self/schedstat', 'ascii').split(' ')[1] / 1e6; } catch { return 0; } };
  const timed = fn => (...args) => {
    const w = queued(), t = performance.now();
    try { return fn(...args); } finally { const u = performance.now(); spent += u - t; waited += queued() - w; spans.push(t, u); }
  };
  for (const set of [game.city._listeners.region, game.city._listeners.tile]) {
    const own = [...set];
    set.clear();
    for (const fn of own) set.add(timed(fn));
  }
  const gcs = [], watch = new PerformanceObserver(l => { for (const e of l.getEntries()) gcs.push(e.startTime, e.startTime + e.duration); });
  watch.observe({ entryTypes: ['gc'] });
  const frameCost = [];
  const step = timed(() => { tr.update(dt); people.update(dt); game.train.update(dt); game.npcs.update(dt); game.missions.update(dt); });
  const endFrame = warm => { if (warm) frameCost.push({ spent, waited, spans }); spent = 0; waited = 0; spans = []; };
  let busy = 0, cacheChecks = 0;

  let at = 1, x = 120, z = 60, bad = 0, stale = 0, overlaps = 0, worstOverlap = 0, stuck = 0, samples = 0, ms = 0, worst = 0, cars = 0, walkers = 0, parked = 0, driven = 0, built = false, slept = false;
  const regionsSeen = new Set(), peak = { paths: 0, cells: 0, kept: 0, nodes: 0, marks: 0, slots: 0 };
  for (let f = 0; f < frames; f++) {
    const flying = f >= drive, speed = flying ? 70 : 18;
    const [tx, tz] = route[at], d = Math.hypot(tx - x, tz - z);
    if (d < speed * dt) { at = (at + 1) % route.length; }
    else { look = { x: (tx - x) / d, z: (tz - z) / d }; x += look.x * speed * dt; z += look.z * speed * dt; }
    P.pos.set(x, flying ? 120 : 30, z); // out of the road, so nothing waits for the player
    game.camera.position.set(x - look.x * 10, P.pos.y + 6, z - look.z * 10);
    game.camera.lookAt(x + look.x * 40, P.pos.y, z + look.z * 40);
    game.camera.updateMatrixWorld();
    if (f % 10 === 0) { streaming = true; await world.move(x, z, 550, 1100, 2); streaming = false; }
    for (const key of game.city.regions.keys()) regionsSeen.add(key);
    game.time += dt;
    step();
    if (f > 200) ms += spans[spans.length - 1] - spans[spans.length - 2];
    endFrame(f > 200);
    if (!tr.jobs.idle) busy++;
    if (f % 40) continue;
    const live = tr.cars.filter(c => c.active);
    samples++;
    if (!flying) { driven++; cars += live.filter(c => !c.line).length; walkers += people.list.filter(p => p.state).length; parked += tr.parked.n; }
    if (tr.buses.routes.every(r => r.edges)) built = true;
    if (built && tr.buses.routes.some(r => !r.live)) slept = true;
    for (const c of live) {
      if (![c.x, c.z, c.v, c.hx, c.hz].every(Number.isFinite)) bad++;
      if (!G.edges[c.d >> 1] || (c.next >= 0 && !G.edges[c.next >> 1])) stale++;
      if (c.waited > 60 && !c.atLight && Math.hypot(c.x - x, c.z - z) < 200) stuck++;
    }
    let ov = 0;
    for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) if (Math.hypot(live[i].x - live[j].x, live[i].z - live[j].z) < 1.5) ov++;
    overlaps += ov; worstOverlap = Math.max(worstOverlap, ov);
    for (const p of people.list) {
      if (!p.state) continue;
      if (![p.x, p.y, p.z, p.yaw].every(Number.isFinite)) bad++;
      if (p.e >= 0 && (p.state === 'walk' || p.state === 'chat') && !G.edges[p.e]) stale++;
    }
    if (!tr.jobs.idle) continue; // what is only cached for a removed road is dropped by the queue
    cacheChecks++;
    for (const k of tr.paths.keys()) if (!G.edges[Math.floor(k / 4)]) stale++;
    for (const cell of tr.cells.values()) for (const i of cell.list) if (!G.edges[i]) stale++;
    for (const i of people.kept.keys()) if (!G.edges[i]) stale++;
    for (const r of tr.buses.routes) if (r.live && r.edges.some(e => !G.edges[e >> 1])) stale++;
    peak.paths = Math.max(peak.paths, tr.paths.size); peak.cells = Math.max(peak.cells, tr.cells.size); peak.kept = Math.max(peak.kept, people.kept.size);
    peak.nodes = Math.max(peak.nodes, tr.nodeAt.size); peak.marks = Math.max(peak.marks, tr.marks.size); peak.slots = Math.max(peak.slots, tr.parked.slots.size);
  }
  const live = G.edges.filter(Boolean).length, nodes = new Set(G.edges.filter(Boolean).flatMap(e => [e.a, e.b])).size;
  check(world.added > 8 && world.removed > 4, 'regions come and go', `${regionsSeen.size} visited, ${world.added} added, ${world.removed} removed, ${full ? 'real city' : 'downtown repeated'}`);
  check(bad === 0, 'no NaN');
  check(stale === 0 && cacheChecks > samples * 0.5, 'nothing refers to a removed edge', `${stale}; caches checked in ${cacheChecks} of ${samples} samples, queue busy in ${(busy / frames * 100).toFixed(1)}% of frames`);
  tr.jobs.flush();
  check(tr.nodeAt.size === nodes && tr.edgeCell.size <= live && people.kept.size <= live && tr.parked.slots.size <= live && tr.paths.size <= live * 4,
    'no leaks', `now ${live} edges: ${tr.paths.size} paths, ${people.kept.size} pavements, ${tr.parked.slots.size} kerbs, ${tr.nodeAt.size}/${nodes} nodes; peaks ${JSON.stringify(peak)}`);
  check(stuck < samples * 0.5, 'no stuck cars', `${stuck} car samples standing over a minute near the player, of ${samples} samples`);
  check(worstOverlap <= 6, 'no overlapping cars', `${overlaps} close pairs in ${samples} samples, worst ${worstOverlap}`);
  check(seenGone === 0, 'no car vanishes in view', `${seenGone}`);
  check(seenPeople <= 2, 'nobody vanishes in view', `${seenPeople}`);
  check(unready === 0, 'cars appear only on ready ground', `${unready}`);
  check(cars / driven > 40 && walkers / driven > 30, 'streets stay busy', `while driving: mean ${(cars / driven).toFixed(0)} cars, ${(walkers / driven).toFixed(0)} people, ${(parked / driven).toFixed(0)} parked`);
  check(built && slept, 'bus routes are built, then sleep when their streets unload');
  check(ms / (frames - 201) < 2, 'update time', `mean ${(ms / (frames - 201)).toFixed(2)} ms`);

  // back downtown in one jump: buses return to their routes, apart from one another
  streaming = true;
  P.pos.set(120, 30, 60);
  await world.move(120, 60);
  endFrame(true);
  for (let f = 0; f < 400; f++) { game.time += dt; step(); endFrame(true); }
  await new Promise(done => setTimeout(done, 50));
  watch.disconnect();
  // Frame cost with garbage collection pauses and waits for a core taken out. What is left can still be hit by a compile or
  // by the host under a virtual machine, so one frame in a thousand may be over (region events alone are far more frequent,
  // so a hand-over done in one go cannot hide there), and only a single one-off frame may reach that cost.
  const cost = frameCost.map(c => {
    let gc = 0;
    for (let i = 0; i < c.spans.length; i += 2) for (let j = 0; j < gcs.length; j += 2) gc += Math.max(0, Math.min(c.spans[i + 1], gcs[j + 1]) - Math.max(c.spans[i], gcs[j]));
    return Math.max(0, c.spent - c.waited - gc);
  }).sort((a, b) => a - b);
  const p999 = cost[Math.floor(cost.length * 0.999)];
  worst = cost[cost.length - 1];
  check(p999 < 3 && cost[cost.length - 2] < 8, 'frame time, region events included', `p99.9 ${p999.toFixed(1)} ms, worst ${worst.toFixed(1)} ms, ${cost.filter(v => v > 3).length} of ${cost.length} frames over 3 ms (waits for a core: ${frameCost.reduce((a, c) => a + c.waited, 0).toFixed(0)} ms in all)`);
  const buses = tr.buses.agents.filter(c => c.active);
  let together = 0;
  for (let i = 0; i < buses.length; i++) for (let j = i + 1; j < buses.length; j++) if (Math.hypot(buses[i].x - buses[j].x, buses[i].z - buses[j].z) < 12) together++;
  check(buses.length === tr.buses.count && together === 0, 'buses resume after being far away', `${buses.length}/${tr.buses.count} on the road, ${together} pairs on top of each other`);
}

// behaviour is tested with the time slicing's clock stopped (the same run on any machine); streaming() runs it for real
const real = clock.now;
clock.now = () => 0;
if (process.env.STAND) { clock.now = () => 0; await standing(process.env.STAND); process.exit(0); }
if (SEED !== null) { traffic(); process.exit(failed ? 1 : 0); }
traffic();
cta();
crowd();
clock.now = real;
await apart();
await streaming();
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exitCode = failed ? 1 : 0;
