// node tools/test_collision.mjs : collision queries on a synthetic tile and on the region files, and streaming
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { Collision } from '../src/collision.js';
import * as W from '../src/city.worker.js';

let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };
const near = (a, b, msg, eps = 1e-3) => ok(Math.abs(a - b) < eps, `${msg}: ${a} != ${b}`);

// ---- synthetic tile: flat ground 100 x 100, a 10 x 10 block 8 m tall at (20..30, 20..30), a thin railing at x = 50
{
  const b = new W.ColBuilder();
  b.tri(0, 0, 0, 0, 0, 100, 100, 0, 100); b.tri(0, 0, 0, 100, 0, 100, 100, 0, 0);
  const ring = [20, 20, 30, 20, 30, 30, 20, 30]; // same orientation as city.json
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    b.wall(ring[i * 2], ring[i * 2 + 1], ring[j * 2], ring[j * 2 + 1], 0, 8);
  }
  b.tri(20, 8, 20, 30, 8, 30, 30, 8, 20); b.tri(20, 8, 20, 20, 8, 30, 30, 8, 30);
  b.wall(50, 0, 50, 100, -0.9, 1.1);
  const col = new Collision();
  col.addTile(b.build());

  near(col.floor(5, 5, 10), 0, 'ground');
  near(col.floor(25, 25, 10), 8, 'roof');
  near(col.floor(25, 25, 3), 0, 'ground under roof when yMax is low');
  ok(col.floor(200, 5, 10) === -Infinity, 'outside is water');
  ok(col.floor(5, 5, -1) === -Infinity, 'nothing below ground');

  const p = { x: 19.8, z: 25 };
  ok(col.push(p, 0.4, 0.1, 1.8), 'hits wall');
  near(p.x, 19.6, 'pushed out of west face', 2e-3); near(col.nx, -1, 'normal x'); near(col.nz, 0, 'normal z');
  p.x = 19.8; p.z = 19.8;
  col.push(p, 0.4, 0.1, 1.8);
  ok(Math.hypot(p.x - 20, p.z - 20) >= 0.4 - 1e-3, 'corner resolved');
  p.x = 19.8; p.z = 25;
  ok(!col.push(p, 0.4, 8.5, 10), 'above the block');
  // walking into walls in steps smaller than r never tunnels, at any angle
  for (let a = 0; a < 64; a++) {
    const ang = a / 64 * Math.PI * 2;
    const q = { x: 25 - Math.cos(ang) * 12, z: 25 - Math.sin(ang) * 12 };
    for (let s = 0; s < 80; s++) {
      q.x += Math.cos(ang) * 0.38; q.z += Math.sin(ang) * 0.38;
      col.push(q, 0.4, 0.1, 1.8);
      ok(!(q.x > 20 && q.x < 30 && q.z > 20 && q.z < 30), `no tunnelling ${a}`);
    }
  }
  const rail = { x: 49.7, z: 40 };
  col.push(rail, 0.4, 0, 1.8); near(rail.x, 49.6, 'railing west side', 2e-3);
  rail.x = 50.3; col.push(rail, 0.4, 0, 1.8); near(rail.x, 50.4, 'railing east side', 2e-3);

  near(col.ray(5, 4, 25, 1, 0, 0, 100), 15, 'ray to wall');
  near(col.ray(25, 20, 25, 0, -1, 0, 100), 12, 'ray to roof');
  near(col.ray(5, 4, 5, 0, -1, 0, 100), 4, 'ray to ground');
  near(col.ray(5, 4, 5, 0, 1, 0, 100), 100, 'ray to sky');
  near(col.ray(5, 20, 25, 1, 0, 0, 100), 100, 'ray over the block');
  near(col.ray(-30, 4, 25, 1, 0, 0, 100), 50, 'ray starting outside the tile');
}

// ---- the real map: public/city, through the same jobs the worker runs
const R = await import('../src/regions.js');
const dir = new URL('../public/city/', import.meta.url);
// openSource() fetches; here the page is the public folder
globalThis.fetch = async (url) => {
  const u = new URL(url);
  if (!existsSync(u)) return { ok: false, status: 404 };
  const text = readFileSync(u, 'utf8');
  return { ok: true, status: 200, json: async () => JSON.parse(text) };
};
const source = await R.openSource(new URL('../public/', import.meta.url).href);
const cache = new Map();
const region = async (rx, rz) => {
  const k = R.regionKey(rx, rz);
  if (!cache.has(k)) cache.set(k, await source.get(rx, rz));
  return cache.get(k);
};
const tileJob = async (tx, tz, lod) => {
  const near = new Map();
  for (const [rx, rz] of R.regionsFor(tx, tz)) { const r = await region(rx, rz); if (r) near.set(R.regionKey(rx, rz), r); }
  return { near, out: R.tileJob(near, tx, tz, lod) };
};

const col = new Collision();
const tiles = new Map(); // "tx_tz" -> source tile, for the tiles whose collision is in
const need = async (x, z, reach) => {
  for (let tz = Math.floor((z - reach) / 512); tz * 512 <= z + reach; tz++) {
    for (let tx = Math.floor((x - reach) / 512); tx * 512 <= x + reach; tx++) {
      const key = `${tx}_${tz}`;
      if (tiles.has(key) || !source.has(tx >> 2, tz >> 2)) continue;
      const { near, out } = await tileJob(tx, tz, 0);
      for (const a of [...Object.values(out.mesh), ...Object.values(out.marks)]) if (a.BYTES_PER_ELEMENT === 4 && a instanceof Float32Array) ok(a.every(Number.isFinite), 'finite mesh');
      tiles.set(key, near.get(R.regionKey(tx >> 2, tz >> 2)).tiles.get(key) || { buildings: [] });
      col.addTile(out.col);
    }
  }
};
let t = performance.now();
await need(0, 500, 1500);
console.log(`downtown: ${tiles.size} tiles in ${((performance.now() - t) / 1000).toFixed(1)} s`);
ok(col.floor(120, 60, 2) >= 0, 'spawn has ground');

// random walkers on the streets must never end up inside a building
const inside = (x, z) => [...tiles.values()].some((tl) => tl.buildings.some((b) => b.lo < 0.5 && b.hi > 3 && b.ring.length > 8 && W.inRing(b.ring, x, z)));
let seed = 1;
const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
let walked = 0, bad = 0;
for (let n = 0; n < 60; n++) {
  const p = { x: -600 + rnd() * 1200, z: -100 + rnd() * 1200 };
  if (col.floor(p.x, p.z, 0.5) < 0 || inside(p.x, p.z)) continue;
  col.push(p, 0.4, 0.3, 1.9);
  let a = rnd() * 6.28;
  for (let s = 0; s < 150; s++) {
    if (rnd() < 0.04) a = rnd() * 6.28;
    p.x += Math.cos(a) * 0.35; p.z += Math.sin(a) * 0.35;
    col.push(p, 0.4, 0.3, 1.9);
  }
  walked++;
  if (inside(p.x, p.z)) bad++;
}
console.log(`walkers ${walked}, ended inside a footprint: ${bad}`);
ok(bad === 0, 'walkers stay out of buildings');
const q = { x: 0, z: 0 };
t = performance.now();
for (let i = 0; i < 20000; i++) { q.x = -800 + (i % 1600); q.z = 300 + (i % 700); col.floor(q.x, q.z, 3); col.push(q, 0.4, 0.3, 1.9); }
const fp = (performance.now() - t) / 20000 * 1000;
t = performance.now();
for (let i = 0; i < 2000; i++) col.ray(-800 + (i % 1600), 3, 300 + (i % 700), 0.8, -0.05, 0.598, 60);
console.log(`floor+push ${fp.toFixed(1)} us, ray(60 m) ${((performance.now() - t) / 2000 * 1000).toFixed(1)} us`);

// ---- station stairs climb to their platforms (flood fill with the player's 0.45 m step)
{
  const { STATIONS } = await import('../src/cta.js');
  const downtown = STATIONS.filter((s) => !s.gen && Math.abs(s.x) < 1800 && Math.abs(s.z) < 2600);   // the rest: test_cta, chk
  let total = 0, climbed = 0;
  const problems = [];
  for (const s of downtown) {
    await need(s.x, s.z, 160);
    for (const st of s.stairs) {
      total++;
      const seen = new Set(), queue = [[0, 0, col.floor(st.x, st.z, 1)]];
      let top = 0;
      while (queue.length && top < 7.55 && seen.size < 40000) {
        const [i, j, y] = queue.pop();
        for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const x = i + a, z = j + b, k = `${x},${z}`;
          if (seen.has(k) || Math.abs(x) > 200 || Math.abs(z) > 200) continue;
          const wx = st.x + x * 0.25, wz = st.z + z * 0.25;
          const ny = col.floor(wx, wz, y + 0.45);
          if (ny < y - 0.6 || ny < 0) continue;
          const p = { x: wx, z: wz };
          col.push(p, 0.2, ny + 0.5, ny + 1.8);
          if (Math.hypot(p.x - wx, p.z - wz) > 0.05) continue;
          seen.add(k);
          top = Math.max(top, ny);
          if (ny > 0.5) queue.push([x, z, ny]); else queue.unshift([x, z, ny]);
        }
      }
      if (top >= 7.55) climbed++; else problems.push(`${s.name} stair ${st.x},${st.z} reaches ${top.toFixed(2)}`);
    }
  }
  console.log(`stairs: ${climbed} / ${total} climb to platform height (${downtown.length} downtown stations)`);
  if (problems.length) console.log(problems.join('\n'));
  ok(climbed === total, 'downtown stairs');
}

// ---- clipping: the checks of tools/audit_city.mjs on a few tiles of each kind
{
  const { auditTile, laneSegments } = await import('./audit_tile.mjs');
  const stats = { count: {}, worst: {} };
  for (const [tx, tz] of [[-1, 1], [0, -2], [-17, 10], [-10, -12], [-8, 0], [14, 50]]) {
    const near = new Map();
    for (const [rx, rz] of R.regionsFor(tx, tz)) { const r = await region(rx, rz); if (r) near.set(R.regionKey(rx, rz), r); }
    const src = near.get(R.regionKey(tx >> 2, tz >> 2))?.tiles.get(`${tx}_${tz}`);
    if (!src) continue;
    W.AUDIT.list = [];
    const out = R.tileJob(near, tx, tz, 0);
    auditTile(src, out, W.AUDIT.list, stats, laneSegments([...near.values()].flatMap((r) => r.edges)));
    W.AUDIT.list = null;
  }
  const n = (k) => stats.count[k] || 0;
  ok(n('n trees') > 500 && n('n stoop') > 500, 'the sample has something to check');
  for (const k of ['walk-through wall (drawn, no collision)', 'invisible wall (collision, not drawn)', 'tree trunk in building', 'tree canopy through facade',
    'tree trunk without collision', 'lamp post without collision', 'signal post without collision', 'lamp in building', 'lamp through L deck', 'pole in road',
    'stoop in road', 'stoop inside another building', 'post overlap lamp/tree', 'post overlap tree/tree', 'MAP building wall across a lane']) ok(n(k) === 0, `clipping: ${k} ${n(k)}`);
  ok(n('z-fight coplanar roofs') <= 2, `clipping: coplanar roofs ${n('z-fight coplanar roofs')}`);
}

// ---- streaming: tiles and road graph come and go around a moving point (the worker's jobs run here, in step)
{
  const THREE = await import('three/webgpu');
  const { City } = await import('../src/city.js');
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
  const game = { scene, camera, col: new Collision(), time: 0 };
  const casters = new Set();
  const materials = { tree: null, lamp: null, signal: null, city: null, marks: null, farLayer: null, mask: { image: { data: new Uint8Array(128 * 128) } } };
  const city = new City(game, materials, { addCaster: (g) => { const c = { g }; casters.add(c); return c; }, removeCaster: (c) => casters.delete(c) });
  const jobs = [];
  city._worker = { postMessage: (m) => jobs.push(m) };
  let slowest = 0, slowestFrame = 0;
  const work = async () => {
    while (jobs.length) {
      const m = jobs.shift();
      if (m.type === 'region') city._receive({ type: 'region', key: R.regionKey(m.rx, m.rz), data: R.regionJob(await region(m.rx, m.rz)) });
      else if (m.type === 'tile') {
        const near = new Map();
        for (const [rx, rz] of R.regionsFor(m.tx, m.tz)) { const r = await region(rx, rz); if (r) near.set(R.regionKey(rx, rz), r); }
        const t0 = performance.now();
        const out = R.tileJob(near, m.tx, m.tz, m.lod);
        slowest = Math.max(slowest, performance.now() - t0);
        city._receive({ type: 'tile', key: m.key, data: out, ms: 0 });
      }
    }
  };
  const has = [];
  for (let rz = -9; rz < 16; rz++) for (let rx = -14; rx < 7; rx++) if (source.has(rx, rz)) has.push(R.regionKey(rx, rz));
  city._receive({ type: 'index', bounds: source.bounds, regions: has });
  const events = { add: 0, remove: 0 };
  city.on('region', (e) => { events[e.type]++; for (const id of e.edges) ok(city.graph.edges[id], 'edge readable in its event'); });
  const focus = new THREE.Vector3(140, 0, 40);
  const settle = async (n) => {
    for (let i = 0; i < n; i++) {
      city._nextPlan = 0;
      camera.position.copy(focus).setY(3);
      city.update(focus, 2);
      slowestFrame = Math.max(slowestFrame, city.stats.lastMs);
      await work();
    }
  };
  const graph = () => ({ edges: city.graph.edges.filter(Boolean).length, nodes: city._nodeKeys.size, tiles: city.tiles.size, col: game.col.tiles.length, meshes: scene.children.length, casters: casters.size });
  await settle(150);
  const before = graph();
  ok(city.ready(140, 40) && game.col.floor(140, 40, 2) >= 0, 'spawn is ready');
  ok(city.streetAt(-151, 700) === 'N State St', `street name: ${city.streetAt(-151, 700)}`);
  ok(city.playable(140, 40) && !city.playable(1e6, 0), 'playable');
  let missing = 0, steps = 0;
  const fly = async (x, z) => {
    for (;;) {
      const dx = x - focus.x, dz = z - focus.z, d = Math.hypot(dx, dz), step = Math.min(d, 35);
      if (d < 1) break;
      focus.x += dx / d * step; focus.z += dz / d * step; // 70 m/s with an update twice a second, 2 uploads a second
      city._time -= 500;
      await settle(1);
      steps++;
      if (!city.ready(focus.x, focus.z)) missing++;
    }
    for (const list of city.graph.out) for (const n of list) ok(city.graph.edges[n >> 1], 'no dangling edge');
  };
  await fly(-22700, -10100);
  const far = graph();
  await fly(140, 40);
  await fly(6630, 26100);
  const south = graph();
  await fly(140, 40);
  await settle(200);
  const after = graph();
  console.log(`streaming: ${steps} steps, ground missing ${missing}, slowest tile job ${slowest.toFixed(0)} ms, slowest update ${slowestFrame.toFixed(1)} ms, region events ${events.add}/${events.remove}`);
  console.log('  at start', JSON.stringify(before), "\n  at O'Hare", JSON.stringify(far), '\n  at Hegewisch', JSON.stringify(south), '\n  back', JSON.stringify(after));
  ok(missing === 0, 'ground under the whole flight');
  ok(after.tiles <= before.tiles + 24 && after.casters <= after.tiles && after.col <= before.col + 8, 'tiles are let go');
  ok(after.edges <= before.edges * 1.5 && city.graph.edges.length < 80000, 'graph is let go and slots are reused');
  for (const e of city.graph.edges) if (e) ok(city.graph.out[e.a].length && city.graph.nx[e.a] < 1e8, 'live edge, live nodes');

  // ---- props are filled even when every frame has an upload (slow machine, fast travel), on a clock of our own
  let clock = performance.now() + 1e6, refills = 0;
  performance.now = () => (clock += 0.4); // each look at it moves it on
  city._addTile = () => {};
  city._nextPlan = Infinity;
  const tile = [...city.tiles.values()].find((t) => t.benches?.length);
  const [bx, bz] = tile.benches, seat = {};
  focus.set(bx, 0.12, bz);
  camera.position.set(bx, 3, bz);
  const benches = city.props.find((p) => p.key === 'benches');
  const fillBenches = benches.fill;
  benches.fill = function (...a) { refills++; fillBenches.apply(this, a); };
  const frame = (ms) => {
    clock += ms;
    city._ready.push({ type: 'tile', key: 'none', data: { lod: 0 } });
    city._propsDirty = true; // something changed again
    city.update(focus, 2);
  };
  const empty = () => {
    for (const p of city.props) p.mesh.count = 0;
    for (const t of city.tiles.values()) if (t.props) for (const k in t.props) t.props[k].filled = false;
    city._refillAt = -Infinity;
  };
  const filled = () => ['benches', 'trees', 'lamps'].every((k) => city.props.find((p) => p.key === k).mesh.count > 0);
  for (const [ms, limit, what] of [[16, 260, '60 fps'], [250, 260, '4 fps']]) {
    frame(1000); // whatever was in hand is done with
    empty();
    const early = city.seatAt(focus, seat);
    const from = clock;
    let frames = 0;
    while (!filled() && frames < 100) { frame(ms); frames++; }
    ok(filled() && clock - from <= limit + 20, `props filled under constant uploads at ${what}: ${(clock - from).toFixed(0)} ms, ${frames} frames`);
    ok(!early && city.seatAt(focus, seat), `a bench is offered once it is drawn, not before (${what})`);
  }
  refills = 0;
  for (let i = 0; i < 180; i++) frame(16); // about 3 s
  ok(refills >= 8 && refills <= 14, `refills are spaced while tiles keep arriving: ${refills} in 3 s`);
  delete performance.now;
}

console.log(`ok, ${checks} checks`);
