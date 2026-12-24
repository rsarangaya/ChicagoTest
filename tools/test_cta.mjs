// The whole CTA, headless: node tools/test_cta.mjs [rides|sim]
// Every stop aligned with its platform, a ride along every line without leaving the car, no trains
// overlapping anywhere, and the time a frame takes.
import fs from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import * as THREE from 'three/webgpu';
import { openSource, tileJob, regionsFor, TILE } from '../src/regions.js';
import { Collision } from '../src/collision.js';
import { Player } from '../src/player.js';
import { STATIONS } from '../src/cta.js';
import { Train, DOOR_V, HALF_W, HALF_L, FLOOR, LEN, intoPlatform } from '../src/train.js';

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
        if (!(Math.abs(floor - v.y) <= 0.15)) { n++; first ||= `at ${v.x.toFixed(1)},${v.z.toFixed(1)}: floor ${floor.toFixed(2)}, car ${v.y.toFixed(2)}`; }
      }
      if (n > 0) bad.push(`${L.name}:${s.name} ${n}/8 doors, ${first}`);
    }
    if (!L.next.length) bad.push(`${name(L)}: nowhere to go from the last stop`);
  }
  check(bad.length === 0, 'every stop aligned with its platform', `${stops} stops (${shut} underground), ${doors} doors, ${bad.length} stops with a door off`);
  for (const b of bad.slice(0, 40)) console.log('     ', b);

  // ---- on foot from the street to every platform outside downtown (test_collision has downtown)
  const lost = [], boxed = [];
  let platforms = 0, stations = 0;
  for (const st of STATIONS) {
    if (!st.gen || st.underground || !st.platforms.length) continue;
    stations++;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) await load(st.x + i * 140, st.z + j * 140);
    const reached = new Set();   // platforms some flight of stairs leads to
    for (const foot of st.stairs) {
      if (reached.size === st.platforms.length) break;
      const seen = new Set(), queue = [[0, 0, map.floor(foot.x, foot.z, 0.6)]], here = [];
      let street = false;
      for (let head = 0; head < queue.length && queue.length < 90000; head++) {
        const [i, j, y] = queue[head];
        for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const x = i + a, z = j + b, k = (x + 600) * 1200 + z + 600;
          if (Math.abs(x) > 400 || Math.abs(z) > 400) continue;
          const wx = foot.x + x * 0.3, wz = foot.z + z * 0.3, ny = map.floor(wx, wz, y + 0.45);
          if (!(ny >= y - 0.6 && ny >= 0) || seen.has(k * 100 + Math.round(ny * 4))) continue;
          const p = { x: wx, z: wz };
          map.push(p, 0.2, ny + 0.5, ny + 1.8);
          if (Math.hypot(p.x - wx, p.z - wz) > 0.05) continue;
          seen.add(k * 100 + Math.round(ny * 4));
          if (ny < 0.5) { if (Math.hypot(x, z) * 0.3 > 14) street = true; if (Math.hypot(x, z) > 60) continue; }   // open street: far enough
          else if (Math.abs(ny - st.floor) < 0.1) st.platforms.forEach((pl, n) => { if (intoPlatform(pl, wx, wz) > 0.3) here.push(n); });
          queue.push([x, z, ny]);
        }
      }
      if (street) for (const n of here) reached.add(n);
      else boxed.push(`${st.name} (${st.lines}) at ${foot.x},${foot.z}`);   // no way out to the street from this one
    }
    platforms += st.platforms.length;
    for (let n = 0; n < st.platforms.length; n++) if (!reached.has(n)) lost.push(`${st.name} (${st.lines}) platform ${n + 1} of ${st.platforms.length} (${st.type}, ${st.stairs.length} stairs) not reachable`);
  }
  check(lost.length === 0, 'every platform reachable on foot from the street', `${stations} stations, ${platforms} platforms, ${lost.length} problems`);
  for (const b of lost.slice(0, 60)) console.log('     ', b);
  if (boxed.length) console.log(`     flights whose foot is boxed in by neighbouring buildings (another one serves): ${boxed.join('; ')}`);
}

// ---------------------------------------------------------------- overlaps and stalls
function overlaps(found) {
  const cells = new Map();
  let n = 0;
  for (const t of tr.trains) {
    if (!t.active) continue;
    if (t.slot < 0) tr._pose(t);
    for (const c of t.cars) {
      if (!c.on) continue;
      const i = Math.floor(c.x / 20), j = Math.floor(c.z / 20);
      for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++) {
        for (const [o, ot] of cells.get(a * 100000 + b) ?? []) {
          if (ot === t || Math.abs(o.y - c.y) > 3 || Math.hypot(o.x - c.x, o.z - c.z) > 16) continue;
          let hit = false;
          for (let u = -7; u <= 7; u += 1) for (const s2 of [-1.3, 0, 1.3]) {
            const dx = c.x + c.hx * u - c.hz * s2 - o.x, dz = c.z + c.hz * u + c.hx * s2 - o.z;
            if (Math.abs(dx * o.hx + dz * o.hz) < 7.2 && Math.abs(-dx * o.hz + dz * o.hx) < 1.3) hit = true;
          }
          if (hit) { n++; found.add(`${t.line.name}/${ot.line.name} at ${c.x.toFixed(0)},${c.z.toFixed(0)} dot ${(c.hx * o.hx + c.hz * o.hz).toFixed(2)}`); }
        }
      }
      const key = i * 100000 + j;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push([c, t]);
    }
  }
  return n;
}
if (part !== 'rides') {
  const P = game.player, found = new Set(), cost = [], dt = 1 / 20, served = tr.stats.served.map(a => Uint16Array.from(a));
  let hits = 0, loopMax = 0;
  P.pos.set(-440, 0.12, 370);   // under Clark/Lake, the busiest corner
  for (let f = 0; f < 75 * 60 / dt; f++) {
    game.time += dt;
    const s = performance.now();
    tr.update(dt);
    cost.push(performance.now() - s);
    if (f % 20) continue;
    hits += overlaps(found);
    loopMax = Math.max(loopMax, tr.slots.filter(Boolean).length);
  }
  check(hits === 0, 'no trains overlap, the Loop included', `${hits} samples in 75 minutes, up to ${loopMax} trains with meshes`);
  for (const o of [...found].slice(0, 12)) console.log('     ', o);
  check(tr.stats.removed === 0, 'no deadlock', `${tr.stats.removed} removed as stuck, longest wait ${tr.stats.maxStall.toFixed(0)} s, ${tr.stats.turned} turned back, ${tr.stats.yarded} sent to the yard to unlock a junction`);
  const missed = [];
  tr.lines.forEach((L, i) => L.stops.forEach((s, k) => { if (tr.stats.served[i][k] === served[i][k]) missed.push(`${L.name}:${s.name}`); }));
  check(missed.length === 0, 'every stop served', `${missed.length} missed ${missed.slice(0, 10).join(', ')}`);
  cost.sort((a, b) => a - b);
  const p999 = cost[Math.floor(cost.length * 0.999)];
  check(p999 < 3, 'frame time', `mean ${(cost.reduce((a, b) => a + b, 0) / cost.length).toFixed(3)} ms, p99.9 ${p999.toFixed(2)} ms, worst ${cost[cost.length - 1].toFixed(1)} ms`);
}

// ---------------------------------------------------------------- a ride along every line
if (part !== 'sim') {
  const P = game.player, dt = 1 / 20;
  P.teleport(120, 60);
  tr.lines.forEach((L, li) => {
    // a train of this line brought to its first stop, once the track there is free
    const t = tr.trains.find(t => t.li === li && t !== tr.riding?.train);
    let placed = false;
    tr.riding = null; P.riding = false;
    for (let n = 0; n < 2400 && !placed; n++) {
      tr._releaseTo(t, t.res * 3); tr._unslot(t); t.active = false;
      placed = tr._place(t, li, L.stops[0].head);
      if (!placed) { t.line = null; tr._simulate(0.5); t.line = L; }
    }
    if (!placed) { check(false, `ride ${name(L)}`, 'no train could be put at the first stop'); return; }
    tr._pose(t); tr._pose(t);
    const c = t.cars[1];
    tr.local(c, 0, 0, FLOOR, v);
    P.pos.copy(v); P.prev?.copy?.(v); P.v.set(0, 0, 0); P.state = 'ground'; P.grounded = true; P.riding = true;   // already aboard: at O'Hare the first stop is underground
    tr.update(0.4);   // gives the train its meshes, and so its floor, as the player's arrival would have
    P.state = 'ground'; P.riding = true;
    const turns = t.turns;
    let fail = null, worst = 0, low = 0, time = 0, after = 0, seen = 0, last = null, dark = 0;
    while (time < 7200 && !fail) {
      game.time += dt; time += dt;
      P.update(dt);
      tr.update(dt);
      const car = tr._find(P.pos.x, P.pos.z, HALF_W, HALF_L, false, P.pos.y);
      if (!car || tr._t !== t) fail = `left the train after ${time.toFixed(0)} s near ${t.line.stops[t.next]?.name} at ${P.pos.x.toFixed(0)},${P.pos.y.toFixed(1)},${P.pos.z.toFixed(0)} (train active ${t.active})`;
      else {
        const floor = car.y + car.g * tr._vl;
        worst = Math.max(worst, Math.abs(P.pos.y - floor)); low = Math.min(low, floor);
        if (tr.under) dark++;
      }
      if (t.atStop && t.atStop !== last && t.turns === turns) { seen++; last = t.atStop; }
      if (t.turns > turns && (after += dt) > 30) break;
    }
    if (!fail && t.turns === turns) fail = `never reached the end (at ${t.line.stops[t.next]?.name})`;
    check(!fail && worst < 0.6 && seen === L.stops.length, `ride ${name(L)}`, fail
      ?? `${seen}/${L.stops.length} stops, ${(time / 60).toFixed(0)} min, lowest floor ${low.toFixed(1)}, off the floor by ${worst.toFixed(2)} m at most${dark ? `, ${(dark * dt / 60).toFixed(1)} min in tunnel` : ''}`);
  });
}
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exitCode = failed ? 1 : 0;
