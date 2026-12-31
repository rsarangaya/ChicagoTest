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
import { Traffic, CARS, clock, level } from '../src/traffic.js';
import { CAR_KINDS } from '../src/body.js';
import { People } from '../src/people.js';
import { Fares, gateList, FARE } from '../src/money.js';
import { Combat, WEAPONS } from '../src/combat.js';
import { LINES, STATIONS } from '../src/cta.js';
import { Train, FLOOR, DOOR_V, HALF_W, HALF_L, CARS_PER, buildLines, carPose, intoPlatform, trackGap } from '../src/train.js';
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

// ---------------------------------------------------------------- timing
// Linux counts the time a thread stood waiting for a core; that is the machine's doing, not the frame's
const queued = () => { try { return +fs.readFileSync('/proc/thread-self/schedstat', 'ascii').split(' ')[1] / 1e6; } catch { return 0; } };

// ms a frame at that pace, about a fifth over what each takes, so that 40% slower fails; a seeded run does more queued work
// in some frames than the plain one, by the luck of its schedule, and has its own
const LIMIT_TRAFFIC = 0.6, LIMIT_SEEDED = 0.75, LIMIT_DRIVING = 0.54;
// SLOW=1.4 makes every timed piece take that much longer, to show that the limits catch it
const SLOW = +process.env.SLOW || 1;

/** Times pieces of frames; costs() gives each frame's milliseconds with waits for a core and garbage collection taken out. */
function meter() {
  let spent = 0, waited = 0, spans = [], refSum = 0;
  const frames = [], gcs = [], refs = [];
  const take = list => { for (const e of list) gcs.push(e.startTime, e.startTime + e.duration); };
  const watch = new PerformanceObserver(l => take(l.getEntries()));
  watch.observe({ entryTypes: ['gc'] });
  return {
    frames,
    timed: fn => (...args) => {
      const w = queued(), t = performance.now();
      try { return fn(...args); } finally {
        let u = performance.now();
        if (SLOW > 1) { const until = u + (u - t) * (SLOW - 1); while (u < until) u = performance.now(); }
        spent += u - t; waited += queued() - w; spans.push(t, u);
      }
    },
    endFrame(warm) {
      if (warm) {
        frames.push({ spent, waited, spans });
        const w = queued(), t = performance.now();
        refSum += reference() > 0 ? 0 : 1;
        const u = performance.now();
        refs.push({ t, u, waited: queued() - w });
      }
      spent = 0; waited = 0; spans = [];
    },
    /** How much slower than REF_MS this machine was while the frames ran (after costs()). */
    pace: () => refSum / refs.length / REF_MS,
    async costs() {
      await new Promise(done => setTimeout(done, 50)); // the collections are only reported once the loop turns
      take(watch.takeRecords());
      watch.disconnect();
      const collected = (a, b) => { let gc = 0; for (let j = 0; j < gcs.length; j += 2) gc += Math.max(0, Math.min(b, gcs[j + 1]) - Math.max(a, gcs[j])); return gc; };
      refSum = 0;
      for (const r of refs) refSum += Math.max(0, r.u - r.t - r.waited - collected(r.t, r.u));
      return frames.map(c => {
        let gc = 0;
        for (let i = 0; i < c.spans.length; i += 2) gc += collected(c.spans[i], c.spans[i + 1]);
        return Math.max(0, c.spent - c.waited - gc);
      });
    },
  };
}
const average = a => a.reduce((t, v) => t + v, 0) / a.length;

// ---------------------------------------------------------------- traffic
let SEED = null; // set for each seeded run of a worker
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
    if (Math.abs(p.x - q.x) > 14 || Math.abs(p.z - q.z) > 14 || Math.abs((p.y ?? 0) - (q.y ?? 0)) > 3 || !inside(p, q)) continue;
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

async function traffic() {
  console.log('--- traffic, 5 minutes ---');
  const game = makeGame(), tr = new Traffic(game), dt = 1 / 30, G = game.city.graph, paint = crossings();
  const slicing = SEED === null ? null : schedule(SEED, tr);
  let through = 0;
  const throughAt = new Set();
  let inBox = 0, ran = 0, atLine = 0, onPaint = 0, rest = 0;
  const spots = [[120, 60], [-450, 600], [-200, 1100]];
  game.player.pos.y = 30; // out of the road, so nothing waits for the player
  let speedSum = 0, speedN = 0, stoppedLong = 0, overlapFrames = 0, worstOverlap = 0, offLane = 0, bad = 0, knockedOverlaps = 0;
  const stuck = new Map(), wasConn = [];
  let signed = 0, ranSign = 0;
  const frames = 5 * 60 * 30, time = meter(), update = time.timed(dt => tr.update(dt));
  for (let f = 0; f < frames; f++) {
    if (f % (100 * 30) === 0) { const s = spots[(f / 3000) | 0]; game.player.pos.set(s[0], 30, s[1]); game.camera.position.set(s[0], 40, s[1] + 20); game.camera.lookAt(s[0], 0, s[1] - 50); game.camera.updateMatrixWorld(); }
    game.time += dt;
    slicing?.frame();
    update(dt);
    time.endFrame(f > 60);
    // stop signs: whoever turns off a signed approach has stood at it first
    for (let i = 0; i < tr.total; i++) {
      const c = tr.cars[i];
      if (c.active && c.conn && !wasConn[i] && tr.signs.at(c.d)) { signed++; if (c.passed !== c.d) ranSign++; }
      wasConn[i] = c.active && c.conn;
    }
    if (f % 6 === 0 && f > 90) through += passing(tr, game, throughAt);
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
      if (Math.hypot(a.x - b.x, a.z - b.z) < 1.5 && Math.abs((a.y ?? 0) - (b.y ?? 0)) < 3) { ov++; const k = a.d * 1e6 + b.d; stuck.set(k, (stuck.get(k) || 0) + 1); }
    }
    if (ov) overlapFrames++;
    worstOverlap = Math.max(worstOverlap, ov);
  }
  const active = tr.cars.slice(0, CARS).filter(c => c.active).length;
  const times = (await time.costs()).sort((a, b) => a - b);
  check(bad === 0, 'no NaN');
  check(through === 0, 'no car passes through another in view', `${through}${through ? ' at ' + [...throughAt].slice(0, 6) : ''}`);
  if (slicing) console.log('SEEDED ' + JSON.stringify({ seed: SEED, onPaint, rest, through, at: [...throughAt].slice(0, 6), flows: +(speedSum / speedN).toFixed(2) }));
  check(onPaint / rest < 0.005, 'junctions and crosswalks are kept clear', `${onPaint} of ${rest} standing (3 s+) samples inside`);
  check(atLine > 100 && ran / atLine < 0.02, 'cars stop at the painted line', `${ran} of ${atLine} waiting samples over it`);
  check(inBox < atLine * 0.02, 'no stopping inside a junction', `${inBox} samples`);
  // (30: a sample large enough to judge by. It was 50 while the fork at 181, 243 near the first spot had a third arm)
  check(signed > 30 && ranSign <= signed * 0.005, 'cars stop at stop signs', `${ranSign} of ${signed} went through without standing`);
  check(active > 90, 'cars alive', `${active}/${CARS}, buses ${tr.buses.count} on ${tr.buses.routes.length} routes`);
  check(worstOverlap <= 6, 'no pile-ups', `samples with a pair closer than 1.5 m: ${overlapFrames}/${frames / 30}, worst ${worstOverlap} pairs, longest-lived pair ${Math.max(0, ...stuck.values())} s`);
  check(speedSum / speedN > 3.5, 'traffic flows', `mean speed ${(speedSum / speedN).toFixed(2)} m/s, car-seconds waiting over 45 s: ${stoppedLong}`);
  check(offLane / speedN < 0.01, 'cars stay in the road', `${offLane} of ${speedN} samples outside`);
  const mean = average(times), pace = time.pace();
  const limit = slicing ? LIMIT_SEEDED : LIMIT_TRAFFIC;
  check(mean / pace < limit, 'update time', `mean ${(mean / pace).toFixed(2)} ms at reference pace (limit ${limit}; ${mean.toFixed(2)} ms as run, pace ${pace.toFixed(2)}), p99 ${times[(times.length * 0.99) | 0].toFixed(2)} ms, max ${times.at(-1).toFixed(1)} ms (waits and collections taken out)`);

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
  const got = tr.takeNearest({ x: near.x, y: near.y, z: near.z }, 4); // from its own level: it may be on a deck
  check(got && Number.isFinite(got.yaw), 'takeNearest');
}

/**
 * The same five minutes of traffic on a stand-in for a fast, slow and starved machine, different for every seed: the order
 * cars and queued work happen to fall in decides where junctions are tested. Each seed is its own process, two at a time.
 * TRAFFIC_SEED=n runs one of them by itself.
 */
const SCHEDULES = 6;
const SEEDS = 20, FIRST = 7; // the first worker takes the long standing runs and fewer of the seeds, so both end together
/** A second process that works through the standing spots and seeds it is given, loading the city only once. */
function worker(env) {
  return new Promise(done => execFile(process.execPath, [fileURLToPath(import.meta.url)],
    { env: { ...process.env, ...env }, maxBuffer: 1 << 24 }, (err, out) => done({ ok: !err, out })));
}
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i).join();

async function apart(workers) {
  const done = await Promise.all(workers), lines = done.flatMap(d => d.out.split('\n'));
  const all = tag => lines.filter(l => l.startsWith(tag)).map(l => JSON.parse(l.slice(tag.length)));
  const stood = all('STAND '), seeded = all('SEEDED ').sort((a, b) => a.seed - b.seed);
  if (done.some(d => !d.ok)) check(false, 'the test workers finish', done.filter(d => !d.ok).map(d => d.out.slice(-400)).join(' | '));

  console.log('--- ten minutes standing still ---');
  for (const name of Object.keys(SPOTS)) {
    // Spawn is judged over SCHEDULES schedules: one run's ratio swings by some 5 points with the luck of its draws
    const runs = stood.filter(r => r.name === name && r.mins).sort((p, q) => p.seed - q.seed), want = name === 'spawn' ? SCHEDULES : 1;
    if (runs.length !== want) { check(false, `standing at ${name}`, `${runs.length}/${want} runs finished`); continue; }
    const mean = a => a.reduce((t, x) => t + x.speed, 0) / a.length;
    const keeps = runs.map(r => mean(r.mins.slice(7)) / mean(r.mins.slice(1, 4))), over = keeps.reduce((t, k) => t + k, 0) / want;
    const all = fn => runs.flatMap(r => r.mins.map(fn)), stopped = Math.max(...all(x => x.stopped)), longest = Math.max(...all(x => x.longest));
    const through = runs.reduce((t, r) => t + r.through, 0), vanished = runs.reduce((t, r) => t + r.vanished, 0), m = runs[0].mins;
    check(over >= 0.85 && Math.min(...keeps) >= 0.75 && stopped < 0.45 && longest <= 90 && !through && !vanished, `traffic keeps moving at ${name}`,
      `speed ${m[0].speed.toFixed(1)} -> ${m[9].speed.toFixed(1)} m/s, last 3 min ${(over * 100).toFixed(0)}% of minutes 2-4${want > 1 ? ` over ${want} schedules (${keeps.map(k => (k * 100).toFixed(0)).join(', ')})` : ''}, at most ${(stopped * 100).toFixed(0)}% stopped, longest wait ${longest.toFixed(0)} s, ${m[9].cars} cars, ${through} through each other, ${vanished} gone in view`);
  }

  console.log('--- clipping, one look every five seconds at those three spots ---');
  const total = tally();
  for (const name of Object.keys(SPOTS)) for (const [k, v] of Object.entries(stood.find(r => r.name === name && !r.seed)?.clip ?? {})) total[k] += v;
  const few = (label, per, keys, limit) => {
    const n = keys.reduce((t, k) => t + total[k], 0);
    check(total[per] > 100 && n <= total[per] * limit / 1000, label, `${keys.map(k => `${k} ${total[k]}`).join(', ')} of ${total[per]} ${per} looks (limit ${limit} in 1000)`);
  };
  few('cars are not inside other vehicles, poles, walls or over kerbs', 'car', ['carCar', 'carPole', 'carWall', 'carKerb'], 4);
  few('people are not inside one another', 'person', ['personPerson'], 3);
  few('people are not inside walls, poles, vehicles, benches or the player', 'person', ['personWall', 'personPole', 'personCar', 'personBench', 'personPlayer'], 3);

  console.log(`--- traffic under ${SEEDS} seeded slicing schedules ---`);
  const bad = lines.filter(l => l.startsWith('FAIL'));
  for (const l of bad) console.log('     in a seeded run: ' + l);
  const worst = Math.max(...seeded.map(g => g.onPaint / g.rest));
  check(seeded.length === SEEDS && !bad.length, 'every seeded run passes the traffic checks', `${seeded.length}/${SEEDS} finished, ${bad.length} checks failed; kept clear: worst ${(worst * 100).toFixed(2)}% of standing samples (limit 0.50%)`);
}

// ---------------------------------------------------------------- clipping
/** Trees, lamps and signal poles within r of (x, z): [x, z, radius] each. */
function polesNear(world, x, z, r) {
  const out = [];
  for (const t of world.city.tiles.values()) for (const [kind, rad] of [['trees', 0.2], ['lamps', 0.12], ['signals', 0.12]]) {
    const m = t.props?.[kind]?.m;
    for (let i = 0; m && i < m.length; i += 16) {
      const px = m[i + 12] + t.x0, pz = m[i + 14] + t.z0;
      if (Math.hypot(px - x, pz - z) < r) out.push([px, pz, rad]);
    }
  }
  return out;
}
const halfWide = c => c.type === 1 ? 1.3 : 0.93 + (c.dw || 0);
/** Whether two vehicle bodies, seen from above, are inside one another by more than a few centimetres. */
function overlap(a, b) {
  // vehicles on different levels (more than 3 m apart, PLAN.md) are not inside one another
  if (Math.abs((a.y ?? 0) - (b.y ?? 0)) > 3) return false;
  const dx = b.x - a.x, dz = b.z - a.z;
  if (dx * dx + dz * dz > (a.half + b.half + 1) ** 2) return false;
  for (const [ux, uz] of [[a.hx, a.hz], [-a.hz, a.hx], [b.hx, b.hz], [-b.hz, b.hx]]) {
    const reach = c => c.half * Math.abs(c.hx * ux + c.hz * uz) + halfWide(c) * Math.abs(c.hz * ux - c.hx * uz);
    if (Math.abs(dx * ux + dz * uz) > reach(a) + reach(b) - 0.06) return false;
  }
  return true;
}
const inBody = (c, x, z, grow) => Math.abs((x - c.x) * c.hx + (z - c.z) * c.hz) < c.half + grow && Math.abs((z - c.z) * c.hx - (x - c.x) * c.hz) < halfWide(c) + grow;
const AROUND = [[1, 1], [1, -1], [-1, 1], [-1, -1], [0, 1], [0, -1], [1, 0], [-1, 0]];
const probe = new Vector3();

/** One look at everything near the player: how many bodies are inside something. */
function clipSample(game, poles, n) {
  const tr = game.traffic, col = game.col, P = game.player, cars = [];
  for (let i = 0; i < tr.total; i++) { const c = tr.cars[i]; if (c.active && !c.knocked) cars.push(c); }
  const bodies = [...cars];
  for (let i = 0; i < tr.nStatic; i++) bodies.push({ ...tr.statics[i], type: 0 });
  const park = tr.parked;
  for (let i = 0; i < park.n; i++) bodies.push({ x: park.pos[i * 4], z: park.pos[i * 4 + 1], hx: park.pos[i * 4 + 2], hz: park.pos[i * 4 + 3], half: CAR_KINDS[park.kind[i]].length / 2, dw: (CAR_KINDS[park.kind[i]].width - 1.86) / 2, type: 2 });
  const near = (c, r) => Math.hypot(c.x - P.pos.x, c.z - P.pos.z) < r;
  for (const c of cars) {
    if (!near(c, 150)) continue;
    const kind = c.type === 1 ? 'bus' : 'car';
    n[kind]++;
    const hit = bodies.find(o => o !== c && overlap(c, o));
    if (hit) { n[kind + 'Car']++; if (process.env.HITS) { const g = game.city.graph, e = g.edges[c.d >> 1]; console.log('HIT', kind, 'vs', hit.type, hit.d === undefined ? 'still' : 'agent', 'lat', ((hit.z - c.z) * c.hx - (hit.x - c.x) * c.hz).toFixed(2), 'lon', ((hit.x - c.x) * c.hx + (hit.z - c.z) * c.hz).toFixed(2), 'par', (c.hx * hit.hx + c.hz * hit.hz).toFixed(2), 'v', c.v.toFixed(1), (hit.v || 0).toFixed(1), 'conn', c.conn, hit.conn, 'w', e.w.toFixed(1), e.cls, e.oneway, 'd', c.d, c.next, hit.d, hit.next, 'lane', c.lane, hit.lane, 'x', c.x.toFixed(0), c.z.toFixed(0), 's', c.s.toFixed(0), e.len.toFixed(0)); } }
    if (c.y > -3 && poles.some(([x, z, r]) => Math.abs(x - c.x) < 8 && Math.abs(z - c.z) < 8 && inBody(c, x, z, r - 0.05))) n[kind + 'Pole']++;
    let wall = false, kerb = false;
    for (const [a, b] of AROUND) {
      const along = a * (c.half - 0.25), side = b * (halfWide(c) - 0.08), x = c.x + c.hx * along - c.hz * side, z = c.z + c.hz * along + c.hx * side;
      const at = c.y + (c.slope || 0) * along; // the road under this corner: cars on ramps and decks are judged there
      probe.set(x, at, z);
      if (!wall && col.push(probe, 0.05, at + 0.6, at + 1.4)) wall = true;
      const step = col.floor(x, z, at + 0.6) - at;
      if (step > 0.08 && step < 0.3) kerb = true;
    }
    if (wall) n[kind + 'Wall']++;
    if (kerb) n[kind + 'Kerb']++;
  }
  const folk = game.people.list.filter(p => p.state && p.state !== 'ride' && p.state !== 'knocked' && near(p, 110));
  const at = p => [p.x + (p.ox || 0), p.z + (p.oz || 0)];
  for (const p of folk) {
    const [x, z] = at(p), street = p.y < 2;
    n.person++;
    if (folk.some(o => o !== p && Math.abs(o.y - p.y) < 1 && Math.hypot(at(o)[0] - x, at(o)[1] - z) < 0.36)) n.personPerson++;
    probe.set(x, p.y, z);
    if (p.state !== 'sit' && col.push(probe, 0.16, p.y + 0.5, p.y + 1.5) && Math.hypot(probe.x - x, probe.z - z) > 0.03) n.personWall++;
    if (!street) continue;
    if (poles.some(([a, b, r]) => Math.hypot(a - x, b - z) < r + 0.17)) n.personPole++;
    if (bodies.some(c => Math.abs((c.y ?? 0) - p.y) < 3 && inBody(c, x, z, 0.1))) n.personCar++;
    if (folk.some(o => o !== p && o.state === 'sit' && inBody({ x: at(o)[0], z: at(o)[1], hx: Math.cos(o.yaw), hz: -Math.sin(o.yaw), half: 0.8, type: 3 }, x, z, -0.66))) n.personBench++;
    if (Math.hypot(P.pos.x - x, P.pos.z - z) < 0.45) n.personPlayer++;
  }
}

/** The parked instances about the player, each against the other parked things and the poles. */
function clipParked(game, poles, n) {
  const tr = game.traffic, park = tr.parked, list = [];
  for (let i = 0; i < park.n; i++) list.push({ x: park.pos[i * 4], z: park.pos[i * 4 + 1], hx: park.pos[i * 4 + 2], hz: park.pos[i * 4 + 3], half: CAR_KINDS[park.kind[i]].length / 2, dw: (CAR_KINDS[park.kind[i]].width - 1.86) / 2, type: 2 });
  const others = [...list];
  for (let i = 0; i < tr.nStatic; i++) others.push({ ...tr.statics[i], type: 0 });
  for (const c of list) {
    n.parked++;
    if (others.some(o => o !== c && overlap(c, o))) n.parkedCar++;
    if (poles.some(([x, z, r]) => inBody(c, x, z, r - 0.05))) n.parkedPole++;
  }
}
const tally = () => Object.fromEntries(['car', 'carCar', 'carPole', 'carWall', 'carKerb', 'bus', 'busCar', 'busPole', 'busWall', 'busKerb',
  'person', 'personPerson', 'personWall', 'personPole', 'personCar', 'personPlayer', 'personBench', 'parked', 'parkedCar', 'parkedPole'].map(k => [k, 0]));

// ---------------------------------------------------------------- fixed places
/** Named characters stand clear of walls, trees and poles; trains clear of platforms. */
function places() {
  console.log('--- people and trains against the city ---');
  const game = makeGame();
  game.traffic = new Traffic(game); game.people = new People(game);
  const poles = polesNear(downtown, 0, 0, 1e5), at = new Vector3(), bad = [];
  const poled = (x, z, r) => poles.some(([a, b, q]) => Math.hypot(a - x, b - z) < q + r);
  for (const n of game.people.npc.list) {
    for (const _ of game.people.npc._snap(n)) { /* run to the end */ }
    at.set(n.x, n.y, n.z);
    if (col.push(at, 0.5, n.y + 0.4, n.y + 1.7) || poled(n.x, n.z, 0.45)) bad.push(n.name);
  }
  check(!bad.length, 'characters are not inside anything', bad.join(', '));

  // a few minutes on a busy platform
  game.train = new Train(game);
  const st = STATIONS.find(s => s.name === 'Clark/Lake'), P = game.player;
  P.pos.set(st.x, 0.12, st.z); game.camera.position.set(st.x, 12, st.z + 30);
  let waiting = 0, edge = 0, close = 0;
  for (let f = 0; f < 2400; f++) {
    game.time += 0.05; game.train.update(0.05); game.people.update(0.05);
    if (f % 40 || f < 100) continue;
    const there = game.people.list.filter(p => p.state && p.plat);
    for (const p of there) {
      const x = p.x + p.ox, z = p.z + p.oz;
      waiting++;
      if (intoPlatform(p.plat, x, z) < 0.2) edge++;
      if (there.some(o => o !== p && Math.hypot(o.x + o.ox - x, o.z + o.oz - z) < 0.36)) close++;
    }
  }
  check(waiting > 100 && edge <= waiting * 0.01 && close <= waiting * 0.02, 'those waiting for a train stand back from the edge and apart', `${waiting} looks: ${edge} within 0.2 m of the edge, ${close} inside another`);

  const { lines } = buildLines(LINES, STATIONS), platforms = STATIONS.flatMap(st => st.platforms), car = {};
  let hits = 0, deepest = 0;
  const cuts = {}, stationOf = new Map(STATIONS.flatMap(s => s.platforms.map(p => [p, s.name])));
  // the only places a car may reach into a slab: Purple runs through Sheridan without stopping, so it is not eased
  // off the Red platform
  const EXCEPT = new Set(['Sheridan/Purple']);
  for (const L of lines) for (let mid = 0; mid < L.len; mid += 1) {
    carPose(L, mid, car);
    for (const pl of platforms) {
      if (Math.abs(pl.axis[20] - car.x) > pl.len || Math.abs(pl.axis[21] - car.z) > pl.len || Math.abs(car.y - (pl.floor ?? FLOOR)) > 3) continue;
      // an island's other track: its slab is cut back from every track by the map builder (envelope check there)
      if (trackGap(pl, car.x, car.z) > 1.3) continue;
      for (let v = -HALF_L; v <= HALF_L + 0.01; v += HALF_L / 6) for (let u = -HALF_W; u <= HALF_W; u += 2 * HALF_W) {
        const deep = intoPlatform(pl, car.x + car.hx * v - car.hz * u, car.z + car.hz * v + car.hx * u);
        if (deep > 0.05 && !EXCEPT.has(`${stationOf.get(pl)}/${L.name}`)) { hits++; deepest = Math.max(deepest, deep); (cuts[`${stationOf.get(pl)}/${L.name}`] ||= []).push(deep); }
      }
    }
  }
  check(!hits, 'no train cuts into a platform anywhere on the lines', `${hits} points, deepest ${deepest.toFixed(2)} m${Object.entries(cuts).map(([k, d]) => `; ${k} ${d.length}x ${Math.max(...d).toFixed(2)}`).join('')}`);
}

// ---------------------------------------------------------------- standing still
const SPOTS = { spawn: [141.9, 42], loop: [-149, 777], arterial: [-4277, -2366] }; // the last is Milwaukee and North

/**
 * Ten minutes of the game's life around a player who does not move: the streets must not silt up. One process per spot
 * (STAND=name), with the slicing clock stopped.
 */
async function standing(spec) {
  const [name, seed] = spec.split(':'); // spawn:3 is the spawn spot under another schedule of the traffic's chance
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
  game.traffic = new Traffic(game); game.people = new People(game); game.train = new Train(game);
  if (seed) game.traffic._rand = +seed;
  const tr = game.traffic, wait = new Float32Array(tr.total), mins = [], seen = new Set();
  let through = 0, vanished = 0;
  const look = game.camera.getWorldDirection(new Vector3());
  const inView = o => { const dx = o.x - game.camera.position.x, dz = o.z - game.camera.position.z, d = Math.hypot(dx, dz); return d < 150 && dx * look.x + dz * look.z > 0.5 * d; };
  const free = tr.free.bind(tr);
  tr.free = (c, i) => { if (c.active && i < CARS && inView(c)) vanished++; free(c, i); };
  const clipped = tally();
  let poles = null;
  function park() {
    for (let i = 0; i < 90 && list.length < 8; i++) {
      const c = tr.cars[i];
      if (!c.active || c.conn || Math.hypot(c.x - x, c.z - z) > 160 || Math.hypot(c.x - x, c.z - z) < 20) continue;
      const P = tr.path(c.d, c.lane), q = tr.sample(P, (P.len - P.t1 + P.t0) / 2, {});
      if (list.every(v => Math.hypot(v.pos.x - q.x, v.pos.z - q.z) > 30)) list.push({ pos: new Vector3(q.x - q.tz * 1.6, q.y, q.z + q.tx * 1.6), yaw: Math.atan2(-q.tx, -q.tz) });
    }
  }
  for (let m = 1; m <= 10; m++) {
    let speed = 0, stopped = 0, n = 0, longest = 0;
    for (let f = 0; f < 60 / dt; f++) {
      game.time += dt;
      tr.update(dt); game.people.update(dt); game.train.update(dt);
      if (m === 1 && f === 200) park();
      if (f % 100 === 50 && (m > 1 || f > 400)) clipSample(game, poles ??= polesNear(world, x, z, 200), clipped);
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
  clipParked(game, poles, clipped);
  console.log('STAND ' + JSON.stringify({ name, seed: +(seed ?? 0), mins, through, vanished, parked: list.length, clip: clipped }));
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
          if (Math.abs(along) > p.len / 2 || lat > 1.85 || col.floor(v.x, v.z, FLOOR + 0.3) < FLOOR - 0.15) { doorBad++; offenders.add(`door ${t.line.name} at ${t.atStop.name}: along ${along.toFixed(1)} lat ${lat.toFixed(1)} floor ${col.floor(v.x, v.z, FLOOR + 0.3).toFixed(2)}`); }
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

// ---------------------------------------------------------------- crowd, named characters, money
function crowd() {
  console.log('--- crowd and money ---');
  const game = makeGame(), P = game.player, said = [];
  P.teleport = (x, z, y) => P.pos.set(x, y ?? Math.max(0, col.floor(x, z, 2)), z);
  P.sit = seat => { P.sitting = seat; }; P.stand = () => { P.sitting = null; };
  game.hud = { hint() {}, prompt() {}, toast: t => said.push(t), dialogue() {} };
  const veh = game.vehicles = {
    list: [], current: null,
    spawn(type, x, z, yaw) { const pos = new Vector3(x, type === 'boat' ? -5 : 0, z), v = { type, pos, p: pos, vel: new Vector3(), yaw }; this.list.push(v); return v; },
    enter(v) { this.current = v; P.vehicle = v; P.mode = v.type; },
    exit() { this.current = null; P.vehicle = null; P.mode = 'foot'; },
  };
  game.traffic = new Traffic(game);
  game.people = new People(game);
  game.train = new Train(game);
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
  // punching: two hits kill, and the money is the player's
  game.money = 0;
  const folk = game.people, walker = folk.list.find(p => p.state === 'walk');
  const swing = () => folk.punch(walker.x - 0.6, walker.y, walker.z, 1, 0);
  for (const p of folk.list) if (p !== walker && p.state && Math.hypot(p.x - walker.x, p.z - walker.z) < 4) folk.remove(p);
  check(swing() === walker && walker.state === 'knocked' && game.money === 0, 'one punch knocks a walker down');
  swing();
  check(walker.state === 'dead' && game.money >= 5 && game.money <= 40, 'the second kills and pays', `$${game.money}`);
  const was = game.money;
  swing();
  check(game.money === was, 'the dead pay once');
  for (let i = 0; i < 25 * 30; i++) folk.update(1 / 30);
  check(walker.state !== 'dead', 'the body is taken away');
  // shooting: the first person in the line of fire, not through walls; a shot clears the pavement
  const fighter = () => folk.list.find(p => p.state === 'walk' && !p.plat);
  let aim = fighter();
  const combat = new Combat(game), from = new Vector3(), dir = new Vector3(1, 0, 0);
  for (const p of folk.list) if (p !== aim && p.state && Math.abs(p.z - aim.z) < 1) folk.remove(p);
  from.set(aim.x - 3, aim.y + 1.2, aim.z);
  const col_ = game.col, cars_ = game.traffic.cars;
  game.col = null; game.traffic.cars = null;
  const pistol = WEAPONS.find(w => w.id === 'pistol');
  check(folk.aimed(from, dir, 50)?.person === aim && !folk.aimed(from, dir, 2), 'a shot finds who is in line, as far as it can fly');
  const paid = game.money;
  const back = () => { aim.x = from.x + 3; aim.z = from.z; aim.state = 'walk'; };
  combat.shot(from, dir, 50, pistol.damage); back();
  combat.shot(from, dir, 50, pistol.damage); back();
  check(aim.hp > 0, 'two pistol shots to the body do not kill');
  combat.shot(from, dir, 50, pistol.damage);
  check(aim.state === 'dead' && game.money > paid, 'a third does, and pays');
  aim = fighter();
  for (const p of folk.list) if (p !== aim && p.state && Math.abs(p.z - aim.z) < 1) folk.remove(p);
  from.set(aim.x - 3, aim.y + 1.7, aim.z);
  check(folk.aimed(from, dir, 50)?.head, 'a high shot is a head shot');
  combat.shot(from, dir, 50, pistol.damage, pistol.head); back();
  combat.shot(from, dir, 50, pistol.damage, pistol.head);
  check(aim.state === 'dead', 'two to the head kill');
  // magazines: firing empties one, and it fills again after the reload
  const eyes = game.camera.getWorldDirection;
  game.camera.getWorldDirection = (v) => v.set(1, 0, 0);
  combat.select(2);
  for (let i = 0; i < pistol.mag; i++) combat._fire();
  check(combat.ammo[2] === 0 && combat.reloading > 0, 'the last round starts a reload');
  for (let i = 0; i < 60; i++) combat.update(1 / 30);
  check(combat.ammo[2] === pistol.mag && combat.reloading <= 0, 'and the magazine comes back full');
  game.camera.getWorldDirection = eyes;
  combat.select(0);
  game.col = col_; game.traffic.cars = cars_;
  aim = fighter();
  folk.panic(aim.x + 1, aim.z, 10);
  check(aim.state === 'run' && aim.vx < 0, 'gunfire sends people running');
  // the player: hurt, healed with time, and back at the start when out
  combat.hurt(30);
  check(game.health === 70, 'harm costs health');
  for (let i = 0; i < 12 * 30; i++) combat.update(1 / 30);
  check(game.health > 80, 'health comes back after a rest');
  const spawn_ = game.spawn;
  game.spawn = { x: aim.x, z: aim.z, yaw: 0 };
  combat.hurt(500);
  check(game.health === 0, 'and can run out');
  for (let i = 0; i < 4 * 30; i++) combat.update(1 / 30);
  check(game.health === 100 && Math.hypot(P.pos.x - aim.x, P.pos.z - aim.z) < 1, 'the player is back on their feet at the start');
  game.spawn = spawn_;
  // turnstiles: pay to go in, turned back without the fare, free to come out
  const gates = gateList(), fares = new Fares(game), g = gates.find(g => g.half > 0.9);
  const stand = a => { P.teleport(g.x + g.ux * a, g.z + g.uz * a, g.y); fares.update(1 / 30); return (P.pos.x - g.x) * g.ux + (P.pos.z - g.z) * g.uz; };
  P.mode = 'foot'; P.riding = false;
  game.money = 10; stand(-1); stand(-0.5); stand(0.2); stand(0.6);
  check(game.money === 10 - FARE, 'going in costs the fare, once', `$${game.money}`);
  stand(0.2); stand(-1);
  check(game.money === 10 - FARE, 'coming out is free');
  game.money = 1; stand(-1);
  check(stand(0.2) < -0.1 && game.money === 1, 'no fare, no way in');
  check(gates.length > 250, 'every station stair has a gate', `${gates.length} gates`);
  const dee = game.people.npc.list[0];
  P.mode = 'foot'; P.teleport(dee.x + 1, dee.z, dee.y);
  game.people.npc.update(1 / 30);
  P.teleport(dee.x + 1, dee.z, dee.y);
  game.people.npc.update(1 / 30);
  check(game.interact(P) && game.people.npc.talking, 'F opens a named character dialogue');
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
  const time = meter(), { timed, endFrame } = time;
  for (const set of [game.city._listeners.region, game.city._listeners.tile]) {
    const own = [...set];
    set.clear();
    for (const fn of own) set.add(timed(fn));
  }
  const step = timed(() => { tr.update(dt); people.update(dt); game.train.update(dt); game.npcs.update(dt); });
  let busy = 0, cacheChecks = 0;

  let at = 1, x = 120, z = 60, bad = 0, stale = 0, overlaps = 0, worstOverlap = 0, stuck = 0, samples = 0, worst = 0, cars = 0, walkers = 0, parked = 0, driven = 0, built = false, slept = false;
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
    for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) if (Math.hypot(live[i].x - live[j].x, live[i].z - live[j].z) < 1.5 && Math.abs((live[i].y ?? 0) - (live[j].y ?? 0)) < 3) ov++;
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

  // back downtown in one jump: buses return to their routes, apart from one another
  streaming = true;
  P.pos.set(120, 30, 60);
  await world.move(120, 60);
  endFrame(true);
  for (let f = 0; f < 400; f++) { game.time += dt; step(); endFrame(true); }
  // Frame cost with garbage collection pauses and waits for a core taken out. What is left can still be hit by a compile or
  // by the host under a virtual machine, so one frame in a thousand may be over (region events alone are far more frequent,
  // so a hand-over done in one go cannot hide there), and only a single one-off frame may reach that cost.
  const each = await time.costs(), driving = average(each.slice(0, frames - 201));
  const pace = time.pace();
  check(driving / pace < LIMIT_DRIVING, 'update time', `mean ${(driving / pace).toFixed(2)} ms at reference pace (limit ${LIMIT_DRIVING}; ${driving.toFixed(2)} ms as run, pace ${pace.toFixed(2)}), waits and collections taken out`);
  const cost = [...each].sort((a, b) => a - b);
  const p999 = cost[Math.floor(cost.length * 0.999)];
  worst = cost[cost.length - 1];
  check(p999 < 3 && cost[cost.length - 2] < 8, 'frame time, region events included', `p99.9 ${p999.toFixed(1)} ms, worst ${worst.toFixed(1)} ms, ${cost.filter(v => v > 3).length} of ${cost.length} frames over 3 ms (waits for a core: ${time.frames.reduce((a, c) => a + c.waited, 0).toFixed(0)} ms in all)`);
  const buses = tr.buses.agents.filter(c => c.active);
  let together = 0;
  for (let i = 0; i < buses.length; i++) for (let j = i + 1; j < buses.length; j++) if (Math.hypot(buses[i].x - buses[j].x, buses[i].z - buses[j].z) < 12) together++;
  check(buses.length === tr.buses.count && together === 0, 'buses resume after being far away', `${buses.length}/${tr.buses.count} on the road, ${together} pairs on top of each other`);
}

/**
 * Road levels. One car's road is lifted 8 m by standing in for heightAt, and something is put in its lane 25 m ahead: on
 * the street, up on a deck, or on the car's own level.
 */
function levels() {
  console.log('--- road levels ---');
  const flat = level.at;
  for (const [label, mine, theirs] of [
    ['on one level a car stops for what stands in its lane', 0, 0],
    ['a car on a deck drives over one standing on the street, and over a person', 8, 0],
    ['a car on the street drives under one standing on a deck, and under a person', 0, 8],
  ]) {
    level.at = flat;
    const game = makeGame(), tr = game.traffic = new Traffic(game), P = game.player;
    P.pos.set(120, 30, 60);
    for (let f = 0; f < 30 * 20; f++) { game.time += 1 / 30; tr.update(1 / 30); }
    const clear = c => [6, 12, 18, 24, 30, 36, 42].every(k => { const q = tr.ahead(c, k, { x: 0, z: 0 }); return tr.cars.every(o => o === c || !o.active || Math.abs((o.y ?? 0) - (c.y ?? 0)) > 3 || Math.hypot(o.x - q.x, o.z - q.z) > 8); });
    const c = tr.cars.find((c, i) => i < CARS && c.active && !c.conn && c.v > 4 && tr.lanes(c.d) === 1 && !tr.graph.edges[c.d >> 1].lv && tr.path(c.d, c.lane).len - c.s > 45
      && tr._toLine(c) > 60 && tr._toSign(c, tr.path(c.d, c.lane).len - c.s) < 0 && clear(c));
    if (!c) { check(false, label, 'no car with open road to try it on'); continue; }
    const own = tr.graph.edges[c.d >> 1], q = tr.ahead(c, 25, { x: 0, z: 0 }), from = c.odo;
    if (mine) level.at = e => e === own ? mine : 0;
    const before = game.vehicles;
    game.vehicles = { list: [{ pos: new Vector3(q.x, theirs, q.z), yaw: Math.atan2(c.hx, -c.hz) }] };
    P.hits = 0;
    P.focus = P.pos.clone();   // the world stays centred where it was while the person is put down in the road
    if (mine !== theirs) P.pos.set(q.x, theirs + 0.12, q.z);
    let high = 0, slowest = 99;
    for (let f = 0; f < 210 && c.active && c.odo - from < 40; f++) {
      game.time += 1 / 30; tr.update(1 / 30);
      high = Math.max(high, c.y);
      if (c.odo - from > 10) slowest = Math.min(slowest, c.v);
    }
    game.vehicles = before;
    const went = c.odo - from;
    check(mine !== theirs ? went >= 40 && slowest > 2 && !P.hits && Math.abs(high - mine) < 0.01 : went < 25 && c.v < 1, label,
      `went ${went.toFixed(0)} m, slowest ${slowest.toFixed(1)} m/s, height ${high.toFixed(1)}`);
  }
  level.at = flat;
}

/** Every stop of every bus route (the routes are all there are in the city): before and after it is stood properly. */
function busStops() {
  console.log('--- bus stops ---');
  const game = makeGame(), tr = game.traffic = new Traffic(game), buses = tr.buses;
  game.player.pos.y = 30;
  for (let f = 0; f < 30 * 60 && !buses.routes.every(r => r.live); f++) tr.update(1 / 30);
  const stops = buses.routes.flatMap(r => r.stops), before = {}, after = {};
  for (const s of stops) {
    game.player.pos.set(s.x, 30, s.z);
    for (let f = 0; f < 90 && buses.pending.includes(s); f++) tr.update(1 / 3);
  }
  let shown = 0, shared = 0;
  const bad = [];
  for (const s of stops) {
    const props = buses.propsNear(s.x, s.z, 40), was = buses.stopFault(s, s.x, s.z, props);
    if (was) before[was] = (before[was] ?? 0) + 1;
    if (s.placed) {
      shown++;
      const is = buses.stopFault(s, s.placed.x, s.placed.z, props);
      if (is) bad.push(`${is} at ${s.placed.x.toFixed(0)},${s.placed.z.toFixed(0)}`);
    } else if (buses.placed.some(o => Math.hypot(o.x - s.x, o.z - s.z) < 30)) shared++;
    else bad.push(`no shelter at ${s.x.toFixed(0)},${s.z.toFixed(0)}`);
    if (process.env.DUMP && was) console.log('     ', was, s.x.toFixed(1), s.z.toFixed(1), '->', s.placed ? `${s.placed.x.toFixed(1)},${s.placed.z.toFixed(1)}` : 'none', s.hx.toFixed(2), s.hz.toFixed(2));
  }
  const faults = o => Object.entries(o).map(([k, n]) => `${n} ${k}`).join(', ') || 'none';
  check(stops.length > 20 && !bad.length && !buses.pending.length, 'every bus stop stands on the pavement, clear of everything',
    `${stops.length} stops, ${shown} shelters (${shared} shared); faults at the plain spots: ${faults(before)}; after: ${bad.length}${bad.length ? ' ' + bad.slice(0, 5).join('; ') : ''}`);
  // a sign at every stop, naming its route and way; shelters and signs stand at the height of the ground under them
  const signed = stops.filter((s) => buses.flags.some((f) => Math.hypot(f.x - s.x, f.z - s.z) < 40 && f.lines.some(([n, d]) => n === s.route && d === s.line)));
  check(signed.length === stops.length, 'every bus stop has a sign with its route and way', `${signed.length}/${stops.length} stops, ${buses.flags.length} signs`);
  const off = buses.flags.filter((f) => Math.abs(f.y - game.col.floor(f.x, f.z, 0.6)) > 0.03);
  check(!off.length, 'signs stand on the ground', `${off.length} off, heights ${[...new Set(buses.flags.map((f) => f.y.toFixed(2)))].join(' ')}`);
}

// behaviour is tested with the time slicing's clock stopped (the same run on any machine); streaming() runs it for real
const real = clock.now;
clock.now = () => 0;
if (process.env.STAND || process.env.SEEDS) { // a worker
  for (const name of process.env.STAND?.split(',') ?? []) await standing(name);
  for (const seed of process.env.SEEDS?.split(',') ?? []) { SEED = +seed; clock.now = () => 0; await traffic(); }
  process.exit(0);
}
if (process.env.LEVELS) { levels(); process.exit(failed ? 1 : 0); }
// one worker runs beside the checks here, the others once they are done
const first = worker({ STAND: Object.keys(SPOTS).join(), SEEDS: range(1, FIRST) });
await traffic();
cta();
crowd();
places();
busStops();
levels();
const second = worker({ SEEDS: range(FIRST + 1, SEEDS) });
clock.now = real;
// the rest of spawn's schedules, two more processes now that nothing is being timed
const more = [[1, 2, 3], [4, 5]].map(seeds => worker({ STAND: seeds.map(n => `spawn:${n}`).join() }));
await apart([first, second, ...more]);
await streaming();
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exitCode = failed ? 1 : 0;
