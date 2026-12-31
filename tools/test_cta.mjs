// The whole CTA, headless: node tools/test_cta.mjs [rides|sim]
// Every stop aligned with its platform, a ride along every line without leaving the car, no trains
// overlapping anywhere, and the time a frame takes.
import fs from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import * as THREE from 'three/webgpu';
import { openSource, tileJob, regionsFor, TILE } from '../src/regions.js';
import { Collision } from '../src/collision.js';
import { stationRails } from '../src/city.js';
import { Player } from '../src/player.js';
import { STATIONS } from '../src/cta.js';
import { addStations } from '../src/stations.js';
import { Train, DOOR_V, HALF_W, HALF_L, FLOOR, LEN, intoPlatform, BENCHES, BENCH_U, POLES, SEATS, STAND, CAB_V, GANG_U, CARS_PER } from '../src/train.js';
import { build as buildKimball } from '../src/kimball.js';
import { Subway, SUBWAY } from '../src/subway.js';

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
  // what a landmark module builds beside the map (src/sites.js) is solid too: Kimball's east platform
  { const job = buildKimball(); let r; while (!(r = job.next()).done); map.addTile(r.value.col); }
  // and the underground stations (src/subway.js)
  { const sub = new Subway({ col: map }); for (const S of SUBWAY) sub._build(S); }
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
    const rails = stationRails(tx * TILE, tz * TILE, (tx + 1) * TILE, (tz + 1) * TILE);
    if (rails) map.addTile(rails);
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
  // no walking off the side of a flight through its handrail: from the middle of every one, out to both sides
  {
    const through = [];
    let flights = 0;
    for (const st of STATIONS) for (const pl of st.platforms) for (const [fx, fz, tx, tz, w, y0, y1] of pl.flights ?? []) {
      const l = Math.hypot(tx - fx, tz - fz), nx = -(tz - fz) / l, nz = (tx - fx) / l, mx = (fx + tx) / 2, mz = (fz + tz) / 2, y = (y0 + y1) / 2;
      await load(mx, mz);
      flights++;
      for (const k of [-1, 1]) {
        const q = { x: mx, z: mz };
        for (let d = 0.1; d <= w / 2 + 0.4; d += 0.1) { q.x += nx * k * 0.1; q.z += nz * k * 0.1; map.push(q, 0.35, y + 0.45, y + 1.7); }
        if (Math.abs((q.x - mx) * nx + (q.z - mz) * nz) > w / 2 - 0.3) through.push(`${st.name} at ${mx.toFixed(0)},${mz.toFixed(0)}`);
      }
    }
    check(!through.length, 'stair handrails hold', `${flights} flights, ${through.length} sides open ${through.slice(0, 5).join('; ')}`);
  }
  check(lost.length === 0, 'every platform reachable on foot from the street', `${stations} stations, ${platforms} platforms, ${lost.length} problems`);
  for (const b of lost.slice(0, 60)) console.log('     ', b);
  if (boxed.length) console.log(`     flights whose foot is boxed in by neighbouring buildings (another one serves): ${boxed.join('; ')}`);

  // ---- no station geometry hangs in the air: each connected piece of what stations.js draws reaches the ground or
  // something solid of the map
  const floating = [];
  let pieces = 0;
  const scene = new THREE.Scene();
  addStations(scene);
  scene.updateMatrixWorld(true);
  const meshes = [];
  scene.traverse((o) => { if (o.isMesh) meshes.push(o); });
  for (const mesh of meshes) {
    // the triangles sampled into half-metre cells; cells that touch belong to one piece
    const cells = new Map(), p = mesh.geometry.attributes.position, a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), q = new THREE.Vector3();
    const key = (x, y, z) => ((x + 80000) * 160000 + (z + 80000)) * 256 + y + 64;
    for (let i = 0; i < p.count; i += 3) {
      a.fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld);
      b.fromBufferAttribute(p, i + 1).applyMatrix4(mesh.matrixWorld);
      c.fromBufferAttribute(p, i + 2).applyMatrix4(mesh.matrixWorld);
      const n = Math.max(1, Math.ceil(Math.max(a.distanceTo(b), a.distanceTo(c), b.distanceTo(c)) / 0.4));
      for (let j = 0; j <= n; j++) for (let k = 0; j + k <= n; k++) {
        q.copy(a).multiplyScalar(1 - (j + k) / n).addScaledVector(b, j / n).addScaledVector(c, k / n);
        const x = Math.floor(q.x * 2), y = Math.floor(q.y * 2), z = Math.floor(q.z * 2);
        cells.set(key(x, y, z), [x, y, z]);
      }
    }
    for (const [first, start] of cells) {
      const piece = [start];
      cells.delete(first);
      for (let head = 0; head < piece.length; head++) {
        const [x, y, z] = piece[head];
        for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
          const n = key(x + i, y + j, z + k), cell = cells.get(n);
          if (cell) { piece.push(cell); cells.delete(n); }
        }
      }
      pieces++;
      let held = false;
      for (let i = 0; i < piece.length && !held; i++) {
        const x = piece[i][0] / 2 + 0.25, y = piece[i][1] / 2 + 0.25, z = piece[i][2] / 2 + 0.25;
        if (y < 0.8) { held = true; break; }
        for (const dx of [-140, 0, 140]) for (const dz of [-140, 0, 140]) await load(x + dx, z + dz);   // long slabs belong to the tile of their middle
        const under = map.floor(x, z, y + 0.6);
        // (push, not a ray, to the sides: the camera's ray passes through posts)
        held = under >= y - 1 || map.push({ x, z }, 0.8, y - 0.25, y + 0.25) || map.ray(x, y, z, 0, 1, 0, 1) < 1;
      }
      if (!held) {
        const [x, y, z] = piece[0];
        const near = STATIONS.reduce((m, s) => (Math.hypot(s.x - x / 2, s.z - z / 2) < Math.hypot(m.x - x / 2, m.z - z / 2) ? s : m));
        const ext = [0, 1, 2].map((d) => `${Math.min(...piece.map((v) => v[d])) / 2}..${(Math.max(...piece.map((v) => v[d])) + 1) / 2}`);
        floating.push(`${near.name} (${near.lines}) at ${(x / 2).toFixed(1)},${(y / 2).toFixed(1)},${(z / 2).toFixed(1)}: ${piece.length} cells, ${ext.join(" ")}`);
      }
    }
  }
  check(floating.length === 0, 'no station geometry floats', `${pieces} connected pieces, ${floating.length} held by nothing`);
  for (const b of floating.slice(0, +(process.env.FLOATS ?? 40))) console.log('     ', b);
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
    // what a browser that can speak is asked to say on this ride
    const words = [];
    tr.voice.synth = { getVoices: () => [], speaking: false, pending: false, speak: (u) => words.push(u.text), cancel() {} };
    tr.voice.Utterance = class { constructor(text) { this.text = text; } };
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
    const all = words.join(' | '), count = (re) => words.filter((w) => re.test(w)).length;
    check(/^This is an? .+ train to /.test(words[0] ?? '') && count(/ is next\./) >= L.stops.length - 2 && count(/This is (?!an? )/) >= L.stops.length - 2 && count(/Doors closing\./) >= L.stops.filter((s) => s.platform).length - 2,
      `announcements ${name(L)}`, `${words.length} said; ${count(/Transfer to/)} with a transfer; first: ${words.slice(0, 3).join(' | ').slice(0, 170)}${all.includes('undefined') ? ' UNDEFINED' : ''}`);
  });
}

// ---------------------------------------------------------------- the voice itself
if (part !== 'sim') {
  const { Voice } = await import('../src/voice.js');
  const said = [];
  let cancels = 0, speaking = false;
  const synth = { getVoices: () => [{ name: 'Samantha', lang: 'en-US' }, { name: 'Daniel', lang: 'en-GB' }, { name: 'Microsoft David', lang: 'en-US' }], speak(u) { speaking = true; said.push(u); }, cancel() { speaking = false; cancels++; }, get speaking() { return speaking; } };
  class U { constructor(text) { this.text = text; } }
  const v = new Voice({ audio: { volume: 0.5 } }, synth, U);
  v.say('one'); v.say('two'); v.update(1);
  v.update(1);
  check(said.length === 1 && said[0].text === 'two' && said[0].voice.name === 'Microsoft David' && Math.abs(said[0].volume - 0.45) < 0.01, 'one announcement at a time, the newest, in a man\'s American voice');
  v.say('three');
  check(cancels === 1, 'a new one stops the old');
  v.stop(); v.update(1);
  check(said.length === 1, 'nothing is said after a stop');
  v.game.menu = { options: { voice: false } };
  v.say('four'); v.update(1);
  check(said.length === 1, 'nothing is said when turned off');
  const none = new Voice({}, null, null), broken = new Voice({}, { getVoices() { throw new Error('no'); }, speak() { throw new Error('no'); }, cancel() {} }, U);
  none.say('a'); none.update(1); none.stop(); broken.say('b'); broken.update(1); broken.stop();
  check(true, 'nothing breaks where speech is missing');
}

// ---------------------------------------------------------------- inside: nothing cuts, the whole train can be walked
if (part !== 'sim') {
  const R = 0.35, cuts = [];
  for (const [u, v] of POLES) {
    if (BENCHES.some(([a, b]) => Math.abs(u) > BENCH_U - 0.03 && v > a - 0.03 && v < b + 0.03)) cuts.push(`pole ${u},${v} in a bench`);
    if (STAND.some(([a, b]) => Math.hypot(a - u, b - v) < 0.3)) cuts.push(`pole ${u},${v} in a standing place`);
    if (Math.abs(Math.abs(v) - DOOR_V) < DOOR_V - 2.85) cuts.push(`pole ${u},${v} in a doorway`);
  }
  for (const [a, b] of BENCHES) if (Math.max(-a, b) > CAB_V - 0.05 || (a < DOOR_V + 0.75 && b > DOOR_V - 0.75)) cuts.push(`bench ${a}..${b} in the cab or a doorway`);
  for (const [, v] of SEATS) if (!BENCHES.some(([a, b]) => v - 0.25 > a - 0.06 && v + 0.25 < b + 0.06)) cuts.push(`seat at ${v} off its bench`);
  SEATS.forEach(([u, v], i) => SEATS.forEach(([x, z], j) => { if (i < j && Math.hypot(u - x, v - z) < 0.6) cuts.push(`seats ${i} and ${j} overlap`); }));
  STAND.forEach(([u, v], i) => STAND.forEach(([x, z], j) => { if (i < j && Math.hypot(u - x, v - z) < 0.6) cuts.push(`standing ${i} and ${j} overlap`); }));
  check(!cuts.length, 'benches, poles, seats and standing places clear one another', cuts.slice(0, 6).join('; '));

  const P = game.player, dt = 1 / 30, input = game.input, cam = game.cam = { yaw: 0, carry() {} };
  // every line that has tight curves: walk the train end to end and back while it runs, curves and all
  let trips = 0, fails = [], seats = 0, poleGap = 1e9, tight = 0;
  for (const li of [0, tr.lines.findIndex(L => L.name === 'Green'), tr.lines.findIndex(L => L.name === 'Orange')]) {
    const L = tr.lines[li], t = tr.trains.find(t => t.li === li);
    tr.riding = null; P.riding = false;
    let placed = false;
    // set off just short of the sharpest corner it has above ground
    let corner = 0;
    for (let k = 40; k < L.m - 100; k++) if (L.y[k] > -1 && (!corner || L.vmax[k] < L.vmax[corner])) corner = k;
    for (const o of tr.trains) if (o !== t && o.active) { tr._remove(o); o.dwell = 1e9; }   // nothing in its way
    if (t.active) tr._remove(t);
    placed = tr._place(t, li, corner * 3 - 5);
    if (!placed) { fails.push(`${L.name}: no train placed`); continue; }
    tr._pose(t); tr._pose(t);
    P.teleport(t.cars[0].x, t.cars[0].z, t.cars[0].y); tr._slotT = 0; tr.update(dt);
    tr.local(t.cars[0], 0, 4, FLOOR, v);
    P.teleport(v.x, v.z, v.y); P.riding = true;
    let goal = -1, time = 0;
    const way = [3, 0, 3];
    let leg = 0;
    while (leg < way.length && time < 240) {
      time += dt; game.time += dt;
      if (!tr._find(P.pos.x, P.pos.z, HALF_W + 0.1, HALF_L + 0.5, false, P.pos.y)) { fails.push(`${L.name}: out of the train after ${time.toFixed(0)} s, going to car ${way[leg]}`); break; }
      const c = tr._c, i = t.cars.indexOf(c), u = tr._u, w = tr._vl, goalCar = way[leg];
      // towards the next car (cars are numbered from the front, +v), holding the middle of the aisle
      const sign = goalCar < i ? 1 : goalCar > i ? -1 : w < 0 ? 1 : -1;
      const dx = c.hx * sign * 1 - c.hz * -u * 1.5, dz = c.hz * sign * 1 + c.hx * -u * 1.5;
      cam.yaw = Math.atan2(-dx, -dz); input.moveY = 1;
      if (i === goalCar && Math.abs(w) < 1) { leg++; trips++; }
      if (Math.abs(c.hx * t.cars[0].hx + c.hz * t.cars[0].hz) < 0.95) tight++;
      for (const [pu, pv] of POLES) poleGap = Math.min(poleGap, Math.hypot(u - pu, w - pv) - R);
      P.update(dt); tr.update(dt);
    }
    if (leg < way.length && !fails.some(f => f.startsWith(L.name))) { const c = tr._find(P.pos.x, P.pos.z, HALF_W + 0.5, HALF_L + 0.5, false, P.pos.y); fails.push(`${L.name}: stuck in car ${t.cars.indexOf(c)} at u ${tr._u.toFixed(2)} v ${tr._vl.toFixed(2)} going to ${way[leg]}`); }
    input.moveY = 0;
    // shoved at random round a car, against benches, poles, walls and the cab: never stuck, never out
    let r = 7;
    const rand = () => (r = r * 48271 % 2147483647) / 2147483647, p = new THREE.Vector3();
    t.open = 0;
    for (let k = 0; k < 4; k++) {
      const c = t.cars[k], mid = k === 0 ? 2 : -2;
      for (let n = 0; n < 60; n++) {
        tr.local(c, 0, mid + (rand() - 0.5) * 6, FLOOR, p);
        const a = rand() * Math.PI * 2;
        for (let f = 0; f < 90; f++) { p.x += Math.sin(a) * 0.07; p.z += Math.cos(a) * 0.07; for (let q = 0; q < 4 && tr.push(p, R, p.y + 0.45, p.y + 1.75); q++); }
        let found = tr._find(p.x, p.z, HALF_W, HALF_L + 0.6, false, p.y);
        if (!found) { fails.push(`${L.name}: shoved out of car ${k}`); n = 99; continue; }
        // and from there back into the aisle: along the aisle to the car's middle
        let ok = false;
        const trace = [];
        for (let f = 0; f < 400 && !ok; f++) {
          found = tr._find(p.x, p.z, HALF_W, HALF_L + 0.6, false, p.y);
          const u = tr._u, w = tr._vl, c2 = found, su = Math.abs(u) > 0.15 ? -Math.sign(u) : 0, sv = Math.abs(u) > 0.5 && f % 80 > 40 ? (f % 160 > 80 ? 1 : -1) : Math.sign((t.cars.indexOf(c2) === k ? 0 : c2 === t.cars[k - 1] ? -1 : 1) * 20 - w);
          p.x += (c2.hx * sv - c2.hz * su) * 0.05; p.z += (c2.hz * sv + c2.hx * su) * 0.05;
          for (let q = 0; q < 4 && tr.push(p, R, p.y + 0.45, p.y + 1.75); q++);
          if (process.env.DUMP && f % 20 === 0) trace.push(`${t.cars.indexOf(c2)}:${u.toFixed(2)},${w.toFixed(2)}>${tr._u.toFixed(2)},${tr._vl.toFixed(2)}`);
          ok = t.cars.indexOf(c2) === k && Math.abs(tr._u) < 0.2 && Math.abs(tr._vl) < 1.5;
        }
        if (!ok && process.env.DUMP) console.log(trace.join(' '));
        if (!ok) { fails.push(`${L.name}: trapped in car ${k} at u ${tr._u.toFixed(2)} v ${tr._vl.toFixed(2)}`); n = 99; }
      }
    }
    // the seats offered: within reach, inside the car, none that a rider has
    const c = t.cars[1], out = {};
    tr.local(c, 0, 0, FLOOR, v);
    P.pos.copy(v);
    if (!tr.seatAt(P.pos, out) || out.car !== c || Math.hypot(out.x - v.x, out.z - v.z) > 1.4) fails.push(`${L.name}: no seat offered from the aisle`);
    else {
      seats++;
      game.people = { seatTaken: () => true };
      if (tr.seatAt(P.pos, out)) fails.push(`${L.name}: a taken seat was offered`);
      game.people = null;
    }
    // sat down when the train turns back: still in that seat, facing the same way, though the car's "forward" has swapped
    P.pos.copy(v); P.state = 'ground'; P.grounded = true; P.mode = 'foot'; P.riding = false;
    if (!P.seatsAdded) { P.seats.add((at, o) => tr.seatAt(at, o)); P.seatsAdded = true; }
    if (!P.sitDown()) fails.push(`${L.name}: could not sit`);
    else {
      const car = P.sitting.car, u = P.sitting.u, w = P.sitting.v;
      t.s = t.line.stops[t.line.stops.length - 1].head; t.next = t.line.stops.length - 1; t.atStop = t.line.stops[t.next];
      t.res = t.rel = Math.floor((t.s - LEN) / 3) - 2; tr.riding = { train: t };
      tr._pose(t); tr._pose(t);
      P.sitting.car = null; P.syncSeat(); P.sitting.car = car;
      tr.local(car, u, w, FLOOR, v); P.sitting.pos.copy(v); P.syncSeat();   // carried to the end of the line
      const was = t.turns;
      tr._turnBack(t);
      P.syncSeat();
      tr.local(car, -u, -w, FLOOR, v);
      if (t.turns === was) fails.push(`${L.name}: did not turn back`);
      else if (P.sitting?.car !== car || Math.hypot(P.pos.x - v.x, P.pos.z - v.z) > 0.1) fails.push(`${L.name}: lost the seat on turning back`);
      P.sitting = null; P.state = 'ground'; tr.riding = null;
    }
  }
  check(!fails.length && trips === 9 && poleGap > -0.06, 'the whole train can be walked, moving and on curves, without falling out or getting stuck',
    `${trips}/9 end to end, ${tight} frames with cars at an angle, a pole never nearer than ${(poleGap * 100).toFixed(0)} cm from the body, ${seats} seat checks${fails.length ? '; ' + fails.slice(0, 4).join('; ') : ''}`);

  for (const o of tr.trains) if (!o.active) o.dwell = 0;   // bring the others back
  for (let f = 0; f < 600; f++) tr._simulate(0.5);

  // the platform board: on the side nearest each track, the trains of that track only
  const bad = [];
  let looks = 0, islands = 0;
  for (const st of tr.stations) {
    if (st.underground) continue;
    for (const pl of st.platforms) {
      const sides = [];
      for (const off of [-1.3, 1.3]) {
        const at = { x: pl.x - pl.dirz * off, y: pl.floor ?? FLOOR, z: pl.z + pl.dirx * off };
        const b = tr.arrivals(at);
        if (!b) continue;
        looks++;
        if (b.station !== st.name || b.rows.length > 3 || b.rows.some(r => !(r.s >= -1 && r.s < 7200))) bad.push(`${st.name}: ${JSON.stringify(b).slice(0, 120)}`);
        sides.push(b.rows.map(r => `${r.line} ${r.dest}`).sort().join('|'));
      }
      if (sides.length === 2 && sides[0] !== sides[1]) islands++;
      if (tr.arrivals({ x: pl.x, y: 0.12, z: pl.z })) bad.push(`${st.name}: a board at street level`);
    }
  }
  check(!bad.length && looks > 250 && islands > 30 && !tr.arrivals({ x: 120, y: 7.6, z: 60 }), 'the platform board shows the near track only, and nothing elsewhere',
    `${looks} looks, ${islands} platforms differ from side to side${bad.length ? '; ' + bad.slice(0, 3).join('; ') : ''}`);
}

// ---------------------------------------------------------------- stairs walked with the real step (tools/audit_stairs.mjs)
if (part !== 'sim' && part !== 'rides') {
  const { auditAll } = await import('./audit_stairs.mjs');
  const t = performance.now(), r = await auditAll({ quick: true });
  check(r.bad.length === 0, 'stairs walked up and down with the player', `${r.paths} stairs, ${r.runs} walks, ${r.bad.length} stopped somewhere, ${((performance.now() - t) / 1000).toFixed(1)} s ${r.bad.slice(0, 4).map((b) => `${b.name}: ${b.fails[0]}`).join('; ')}`);
}

// ---------------------------------------------------------------- the train seen from outside (V): camera.js
if (part !== 'sim') {
  const { CameraRig } = await import('../src/camera.js');
  const { pointAt } = await import('../src/train.js');
  // trains of its own, fresh: the rides above leave theirs where they stopped
  let game, tr;
  const fresh = () => { game = makeGame(); tr = game.train = new Train(game); };
  fresh();
  // a rig of its own on a game of its own: the keys and the mouse here, and whatever collision it is given
  const rig = (col_) => {
    const held = new Set(), hits = new Set();
    const g = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), col: col_, city: {}, vehicles: { list: [] }, train: tr,
      input: { moveX: 0, moveY: 0, mx: 0, my: 0, down: (k) => held.has(k), hit: (k) => hits.has(k), held, hits } };
    g.player = new Player(g);
    const cam = g.cam = new CameraRig(g);
    const player = game.player;
    game.player = g.player; tr.game.player = g.player; tr.riding = null;
    return { g, cam, done: () => { game.player = player; tr.riding = null; } };
  };
  const step = (r, dt) => { r.g.player.update(dt); tr.update(dt); r.cam.update(dt); r.g.input.hits.clear(); };
  // puts the rider in the second car of a train of line li at distance s
  const seat = (r, li, s) => {
    const t = tr.trains.find((t) => t.li === li);
    for (let n = 0; n < 2400; n++) {
      tr._releaseTo(t, t.res * 3); tr._unslot(t); t.active = false;
      if (tr._place(t, li, s)) break;
      t.line = null; tr._simulate(0.5); t.line = tr.lines[li];
    }
    tr._pose(t); tr._pose(t);
    const P = r.g.player;
    tr.local(t.cars[1], 0, 0, FLOOR, v);
    P.teleport(v.x, v.z, v.y); P.riding = true; P.state = 'ground'; P.grounded = true;
    tr.update(0.4); P.riding = true;
    step(r, 0.05);
    return t;
  };
  const ownCar = (t, p) => {
    for (const c of t.cars) {
      const u = -(p.x - c.x) * c.hz + (p.z - c.z) * c.hx, along = (p.x - c.x) * c.hx + (p.z - c.z) * c.hz;
      if (Math.abs(u) < HALF_W + 0.15 && Math.abs(along) < HALF_L + 0.15 && p.y - c.y - c.g * along > -0.3 && p.y - c.y - c.g * along < 2.75) return true;
    }
    return false;
  };
  const li0 = tr.lines.findIndex((L) => L.name === 'Brown');

  // on and off
  {
    const r = rig(col), t = seat(r, li0, tr.lines[li0].stops[3].head), { g, cam } = r, I = g.input;
    const press = (k) => { I.hits.add(k); step(r, 1 / 60); step(r, 1 / 60); };
    cam.yaw = 1; cam.pitch = -0.1;
    const inside = () => cam.mode === 'interior' && !cam.trainView;
    const out = [inside()];
    press('KeyV'); out.push(cam.mode === 'train' && g.camera.position.distanceTo(g.player.pos) > 8);
    press('KeyV'); out.push(inside() && Math.abs(cam.yaw - 1) < 0.05 && Math.abs(cam.pitch + 0.1) < 1e-6);
    press('KeyV'); I.moveY = 1; for (let n = 0; n < 30; n++) step(r, 1 / 60); I.moveY = 0; out.push(inside());
    press('KeyV'); g.player.teleport(120, 60); step(r, 0.5); step(r, 0.05); out.push(!cam.trainView && cam.mode === 'foot');
    press('KeyV'); out.push(!cam.trainView);
    check(out.every(Boolean), 'train view: V on and off with the look kept, ended by walking and leaving, and only aboard', out.map(Number).join(''));
    r.done();
  }

  // it stays on: each way it used to drop out by itself
  {
    const fresh_ = () => { const r = rig(col), t = seat(r, li0, tr.lines[li0].stops[3].head); return { r, t, g: r.g, cam: r.cam, I: r.g.input }; };
    const run = (r, secs, hz = 60) => { let on = true; for (let n = 0; n < secs * hz; n++) { step(r, 1 / hz); on &&= r.cam.trainView; } return on; };
    const view = (s) => { s.I.hits.add('KeyV'); step(s.r, 1 / 60); };
    let s = fresh_(); view(s);
    s.I.moveY = 1; let on = run(s.r, 0.18); s.I.moveY = 0; on &&= run(s.r, 0.3);
    s.I.held.add('Space'); on &&= run(s.r, 0.15); s.I.held.delete('Space');
    check(on, 'train view stays on through a brief touch of a walking key');
    s.I.moveX = 0.3; check(run(s.r, 2), 'train view stays on with a stick leaning a little'); s.I.moveX = 0;
    s.I.hits.add('KeyE'); s.I.hits.add('KeyF'); step(s.r, 1 / 60); s.g.player.getUp(); s.I.hits.add('KeyF'); check(run(s.r, 1), 'train view stays on when E or F is pressed');
    for (let n = 0; n < 5; n++) { step(s.r, 0.2); run(s.r, 0.1); }
    check(s.cam.trainView, 'train view stays on through frame hitches of 200 ms');
    s.g.player.hitBy(8, 0); check(s.g.player.state !== 'knocked' && run(s.r, 1), 'a car on the line does not knock a rider, or end the train view');
    s.r.done();

    s = fresh_(); s.I.moveY = 1; step(s.r, 1 / 60); view(s); on = run(s.r, 1); s.I.moveY = 0;
    check(on, 'train view stays on with W held from before V');
    s.r.done();

    s = fresh_();
    { const P = s.g.player, c = s.t.cars[1]; tr.local(c, 0, 0, FLOOR, v); P.sit({ car: c, u: 0, v: 0, turn: 0, yaw: 0, pos: v.clone() }); step(s.r, 0.05); }
    view(s); s.I.moveY = 1; s.I.held.add('Space'); on = run(s.r, 2); s.I.moveY = 0; s.I.held.delete('Space');
    check(on && !!s.g.player.sitting, 'train view stays on when walking keys are held in a seat, and they do nothing');
    s.r.done();

    // between two cars, out to the side of the doorway's middle
    s = fresh_(); view(s);
    { const P = s.g.player, c = s.t.cars[1], was = tr._find; tr.local(c, 0.45, -HALF_L - 0.4, FLOOR, v); P.teleport(v.x, v.z, v.y); P.riding = true; P.state = 'ground';
      tr._find = () => null; on = run(s.r, 1); tr._find = was; }
    check(on && !!tr.riding, 'the gangway counts as aboard: train view stays on');
    // out of every car for a few frames, as at a door
    { const was = tr._passenger; tr._passenger = function () { this.riding = null; }; on = run(s.r, 0.3); tr._passenger = was; on &&= run(s.r, 0.5); }
    check(on, 'train view stays on through a moment out of the car');
    s.r.done();

    // the end of the line: standing and sitting
    for (const sitting of [false, true]) {
      s = fresh_();
      const L = tr.lines[li0], t = seat(s.r, li0, L.stops[L.stops.length - 1].head), P = s.g.player, said = [];
      s.g.hud = { toast: (x) => said.push(String(Array.isArray(x) ? x[0] : x)), hint() {}, trains() {} };
      tr.game.hud = s.g.hud;
      if (sitting) { const c = t.cars[1]; tr.local(c, 0.9, 1, FLOOR, v); P.sit({ car: c, u: 0.9, v: 1, turn: 0, yaw: 0, pos: v.clone() }); }
      view(s);
      t.next = L.stops.length - 1; t.atStop = L.stops[t.next]; t.v = 0; t.dwell = 19.5;
      const turns = t.turns; on = true;
      for (let n = 0; n < 600 && t.turns === turns; n++) on &&= run(s.r, 0.1);
      on &&= run(s.r, 2);
      check(t.turns > turns && on && !!tr.riding && said.some((x) => x.startsWith('End of the line')), `train view stays on when the train turns back, ${sitting ? 'sitting' : 'standing'}, and says so`, `${t.turns - turns} turns, on ${on}`);
      s.r.done(); delete tr.game.hud;
    }

    // every tunnel mouth: it may come inside, and draws out again by itself
    {
      let li = -1, from = 0;
      for (let i = 0; i < tr.lines.length && li < 0; i++) for (let d = 400; d < tr.lines[i].len - 400; d += 10) {
        if (pointAt(tr.lines[i], d, v).y < -2 && pointAt(tr.lines[i], d - 250, v).y > 2) { li = i; from = d - 250; break; }
      }
      for (const [start, way] of [[from, 'into'], [-1, 'out of']]) {
        let a_ = start;
        if (a_ < 0) for (let d = from + 250; d < tr.lines[li].len - 10; d += 10) if (pointAt(tr.lines[li], d, v).y > 0) { a_ = d - 150; break; }
        const r = rig(null), t = seat(r, li, a_), { cam, g } = r;
        g.input.hits.add('KeyV'); step(r, 1 / 60);
        let on = true, back = 0, worst = 0, last = cam.mode, flips = 0;
        for (let n = 0; n < 60 * 60; n++) {
          step(r, 1 / 60); on &&= cam.trainView;
          if (cam.mode !== last) { flips++; if (cam.mode === 'train') { back++; if (!cam.tunnelView) worst = Math.max(worst, g.camera.position.distanceTo(cam.carAt)); } last = cam.mode; }
        }
        check(on && flips <= 2 && worst < 10, `train view ${way} a tunnel stays on, and returns softly`, `${tr.lines[li]?.name} at ${a_.toFixed(0)}: ${flips} changes, ${back} returns, ${worst.toFixed(1)} m at the first frame back`);
        r.done();
      }
    }
  }

  fresh();   // the trains those left about are cleared away

  // no jitter: the camera stands the same against the car from one frame to the next, curves and all
  for (const hz of [60, 144]) {
    const r = rig(col), t = seat(r, li0, tr.lines[li0].stops.find((x) => x.name === 'Armitage')?.head ?? tr.lines[li0].stops[5].head), { g, cam } = r;
    g.input.hits.add('KeyV'); step(r, 1 / hz);
    let last = null, jump = 0, moved = 0, frames = 0, quiet = 0;
    for (let n = 0; n < 90 * hz; n++) {
      step(r, 1 / hz);
      quiet = cam.mode === 'train' && !cam.tunnelView ? quiet + 1 : 0; // not while it draws out again after a dip below ground
      if (quiet < 2 * hz) { last = null; continue; }
      const d = g.camera.position.distanceTo(cam.carAt);
      if (last !== null) { jump = Math.max(jump, Math.abs(d - last)); frames++; }
      last = d; moved = Math.max(moved, t.v);
    }
    check(jump < 4 / hz && frames > 20 * hz && moved > 10, `train view at ${hz} Hz: the distance to the car changes smoothly`, `${(jump * 1000).toFixed(1)} mm a frame at most, up to ${moved.toFixed(0)} m/s`);
    r.done();
  }

  // from the side the eye comes down to the windows; going round, it lifts over the ends without a jump
  {
    const r = rig(col), t = seat(r, li0, tr.lines[li0].stops[3].head), { g, cam } = r;
    g.input.hits.add('KeyV'); step(r, 1 / 60);
    const look = (deg) => { cam.idle = 0; cam.yaw = cam._behind() + deg * Math.PI / 180; step(r, 1 / 60); return g.camera.position.y - cam.car3.y; };
    cam.pitch = 0.1; const side = look(90), end = look(0), front = look(180), kept = cam.pitch;
    cam.pitch = 0; let last = look(0), jump = 0;
    for (let a_ = 1; a_ <= 360; a_++) { const y = look(a_); jump = Math.max(jump, Math.abs(y - last)); last = y; }
    check(side > 0.9 && side < 1.6 && end > 6 && front > 6 && kept === 0.1 && jump < 0.4, 'train view: window height from the side, over the roofs at the ends, no jump going round',
      `side ${side.toFixed(1)} m over the floor, behind ${end.toFixed(1)}, ahead ${front.toFixed(1)}, ${jump.toFixed(2)} m a degree at most`);
    r.done();
  }

  // a full ride on three lines among the real walls, decks and roofs
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (!String(url).startsWith('file:')) return realFetch(url);
    const path = fileURLToPath(url);
    return fs.existsSync(path) ? new Response(fs.readFileSync(path)) : new Response('', { status: 404 });
  };
  const { addStations } = await import('../src/stations.js');
  const stations = new THREE.Scene(); addStations(stations); stations.updateMatrixWorld(true);
  // the wide flat triangles of the stations, checked here apart from the camera's own look-up
  const roofs = new Map();
  for (const mesh of stations.userData.roofs) {
    const at = mesh.geometry.attributes.position;
    for (let i = 0; i < at.count; i += 3) {
      const tri = new THREE.Triangle(...[0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(at, i + k).applyMatrix4(mesh.matrixWorld)));
      if (tri.getArea() < 0.5 || Math.abs(tri.getNormal(new THREE.Vector3()).y) < 0.5) continue;
      const xs = [tri.a.x, tri.b.x, tri.c.x], zs = [tri.a.z, tri.b.z, tri.c.z];
      for (let x = Math.floor((Math.min(...xs) - 0.3) / 8); x <= Math.floor((Math.max(...xs) + 0.3) / 8); x++)
        for (let z = Math.floor((Math.min(...zs) - 0.3) / 8); z <= Math.floor((Math.max(...zs) + 0.3) / 8); z++) {
          if (!roofs.has(`${x}_${z}`)) roofs.set(`${x}_${z}`, []);
          roofs.get(`${x}_${z}`).push(tri);
        }
    }
  }
  const nearest = new THREE.Vector3();
  const inRoof = (p) => (roofs.get(`${Math.floor(p.x / 8)}_${Math.floor(p.z / 8)}`) ?? []).some((t) => t.closestPointToPoint(p, nearest).distanceTo(p) < 0.25);
  // behind (with the mouse going round now and then) and held level at these angles to the car
  const VIEWS = [null, 60, 90, 270];
  const source = await openSource(pathToFileURL(new URL('../public/', import.meta.url).pathname).href);
  const regions = new Map();
  for (const name_ of (process.env.LINES ?? 'Red,Brown,Green').split(',')) {
    fresh();
    const li = tr.lines.findIndex((L) => L.name === name_), L = tr.lines[li];
    const map = new Collision(), tiles = new Map();
    for (let k = 0; k < L.m; k += 40) {
      for (const dx of [-1, 0, 1]) for (const dz of [-1, 0, 1]) {
        const tx = Math.floor(L.x[k] / TILE) + dx, tz = Math.floor(L.z[k] / TILE) + dz;
        for (const [rx, rz] of regionsFor(tx, tz)) if (source.has(rx, rz) && !regions.has(`${rx}_${rz}`)) regions.set(`${rx}_${rz}`, await source.get(rx, rz));
      }
    }
    // the tiles round a spot, built as the game would have them
    const around = (x, z) => {
      for (const dx of [-160, 0, 160]) for (const dz of [-160, 0, 160]) {
        const tx = Math.floor((x + dx) / TILE), tz = Math.floor((z + dz) / TILE), key = `${tx}_${tz}`;
        if (tiles.has(key) || !source.has(tx >> 2, tz >> 2)) continue;
        const near = new Map();
        for (const [rx, rz] of regionsFor(tx, tz)) if (regions.has(`${rx}_${rz}`)) near.set(`${rx}_${rz}`, regions.get(`${rx}_${rz}`));
        const tile = tileJob(near, tx, tz, 0).col;
        tiles.set(key, tile); map.addTile(tile);
        if (tiles.size > 12) { const [first, old] = tiles.entries().next().value; tiles.delete(first); map.removeTile(old); }
      }
    };
    const r = rig(col), { g, cam } = r, t = seat(r, li, L.stops[0].head);
    g.scene.userData.roofs = stations.userData.roofs;
    // a camera for each view, all on the same ride
    const views = VIEWS.map((deg, n) => {
      const game_ = n ? Object.assign(Object.create(g), { camera: new THREE.PerspectiveCamera() }) : g;
      return { deg, g: game_, cam: n ? new CameraRig(game_) : cam, outside: 0, tunnel: 0, inside: 0, short: 0, low: 99, bad: { train: 0, wall: 0, through: 0, roof: 0, ground: 0 }, where: '' };
    });
    g.input.hits.add('KeyV');
    g.player.update(0.05); tr.update(0.05); for (const w of views) w.cam.update(0.05); g.input.hits.clear();
    const turns = t.turns, q = new THREE.Vector3(), seen = new Set();
    let time = 0, cost = 0, frames = 0, far_ = 0;
    const flat = g.col;
    while (time < 7200 && t.turns === turns && cam.trainView) {
      game.time += 0.05; time += 0.05; if (t.atStop) seen.add(t.atStop.name); far_ = Math.max(far_, t.s);
      // the hero walks on the flat street, the camera among the real walls
      g.col = flat; g.player.update(0.05); tr.update(0.05);
      around(g.player.pos.x, g.player.pos.z);
      g.col = map;
      const k = Math.floor(time / 17) % 4;
      for (const w of views) {
        const c_ = w.cam;
        if (w.deg === null) {
          g.input.mx = time % 17 < 3 ? (k < 2 ? 18 : -22) : 0; g.input.my = time % 17 < 3 ? (k % 2 ? 6 : -6) : 0;
        } else {
          g.input.mx = g.input.my = 0; c_.idle = 0; c_.pitch = 0;
          if (c_.car3) c_.yaw = c_._behind() + w.deg * Math.PI / 180;
        }
        const t0 = performance.now();
        c_.update(0.05);
        cost += performance.now() - t0; frames++;
        if (c_.mode !== 'train') { w.inside++; continue; }
        if (c_.tunnelView) { w.tunnel++; continue; }
        w.outside++;
        const e = w.g.camera.position, px = c_.pivot.x, py = c_.pivot.y, pz = c_.pivot.z, d = Math.hypot(e.x - px, e.y - py, e.z - pz);
        if (d < 8) w.short++;
        const note = (kind) => { w.bad[kind]++; w.where ||= `${kind} near ${t.line.stops[t.next]?.name} at ${e.x.toFixed(0)},${e.y.toFixed(1)},${e.z.toFixed(0)}`; };
        // its own train and every other one about
        if (ownCar(t, e) || tr.trains.some((o) => o !== t && o.active && ownCar(o, e))) note('train');
        q.copy(e);
        if (map.push(q, 0.12, e.y - 0.1, e.y + 0.1)) note('wall');
        if (d > 1 && map.ray(px, py, pz, (e.x - px) / d, (e.y - py) / d, (e.z - pz) / d, d - 0.05) < d - 0.05) note('through');
        const floor = map.floor(e.x, e.z, e.y);
        if (floor > -Infinity) { w.low = Math.min(w.low, e.y - floor); if (e.y - floor < 0.39) note('ground'); }
        if (w.outside % 5 === 0 && inRoof(e)) note('roof');
      }
    }
    for (const w of views) {
      const b = w.bad;
      // from the side a pull-in can leave the roof check or a passing pillar a rare frame
      check(!b.train && !b.wall && !b.ground && b.through <= w.outside * 0.002 && b.roof <= w.outside / 5 * 0.002 && w.outside > 1000,
        `train view along the ${name_} Line, ${w.deg === null ? 'behind' : `${w.deg} degrees, level`}: never in a wall, a deck, a roof, the ground or a train`,
        `${seen.size}/${L.stops.length} stops, ${(far_ / 1000).toFixed(1)}/${(L.len / 1000).toFixed(1)} km, ${w.outside} frames outside, ${w.tunnel} in tunnel, ${w.inside} inside, within 8 m in ${(w.short / w.outside * 100).toFixed(1)}%; train ${b.train}, wall ${b.wall}, through ${b.through}, roof ${b.roof}, ground ${b.ground}, ${w.low.toFixed(2)} m over the ground at least ${w.where}`);
    }
    console.log(`     ${(cost / frames).toFixed(3)} ms a frame`);
    r.done();
  }
  globalThis.fetch = realFetch;
}

console.log(failed ? `${failed} FAILED` : 'all passed');
process.exitCode = failed ? 1 : 0;
