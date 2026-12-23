// Headless checks for the LIFE systems on the real map: node tools/test_life.mjs
import fs from 'node:fs';
import { Vector3, Scene, PerspectiveCamera } from 'three/webgpu';
import { decode, meshTile, unpackCity } from '../src/city.worker.js';
import { Collision } from '../src/collision.js';
import { City } from '../src/city.js';
import { Traffic, CARS } from '../src/traffic.js';
import { People } from '../src/people.js';
import { Missions } from '../src/missions.js';
import { Train, FLOOR, DOOR_V, HALF_W, CARS_PER } from '../src/train.js';

let failed = 0;
const check = (ok, label, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`); if (!ok) failed++; };

const map = decode(await unpackCity(fs.readFileSync(new URL('../public/city.json', import.meta.url), 'utf8')));
const col = new Collision();
for (const t of map.tiles) col.addTile(meshTile(t, map).col);

export function makeGame() {
  const game = { scene: new Scene(), camera: new PerspectiveCamera(), col, time: 0, dt: 0, paused: false, vehicles: { list: [] } };
  game.city = { graph: map.graph, loop: map.loop, _offset: null, game, signal: City.prototype.signal };
  game.player = { pos: new Vector3(120, 0.12, 60), vel: new Vector3(), yaw: 0, mode: 'foot', stamina: 3, hits: 0, hitBy() { this.hits++; } };
  game.player.focus = game.player.pos;
  game.camera.position.set(120, 4, 70);
  return game;
}

// ---------------------------------------------------------------- traffic
function traffic() {
  console.log('--- traffic, 5 minutes ---');
  const game = makeGame(), tr = new Traffic(game), dt = 1 / 30;
  game.city._offset = tr.roads.offsets;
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
    const t0 = performance.now();
    tr.update(dt);
    const el = performance.now() - t0;
    // stopping at signals: never past the painted line, never on an edge inside a junction
    if (f % 15 === 0) for (const c of tr.cars) {
      if (!c.active || c.knocked || c.v > 0.05) continue;
      const e = map.graph.edges[c.d >> 1], R = tr.roads;
      if (!c.conn && c.blocker === -1 && R.owner[e.a] >= 0 && R.owner[e.a] === R.owner[e.b]) inBox++;
      if (c.atLight) { const d = tr._toLine(c); atLine++; if (d < -1.6) ran++; }
    }
    // at rest inside a junction or on its crosswalks, over every signalled crossing
    if (f % 30 === 0 && f > 900) for (const c of tr.cars) {
      if (!c.active || c.knocked || c.v > 0.1 || c.waited < 3) continue;
      rest++;
      for (const s of tr.roads.crossings) {
        const o = s.along(0, 0);
        if (Math.abs(c.x - o[0]) > 40 || Math.abs(c.z - o[1]) > 40) continue;
        const u = s.along(1, 0), v = s.along(0, 1), d = (c.x - o[0]) * (u[0] - o[0]) + (c.z - o[1]) * (u[1] - o[1]), l = (c.x - o[0]) * (v[0] - o[0]) + (c.z - o[1]) * (v[1] - o[1]);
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
        const e = map.graph.edges[c.d >> 1], p = e.pts;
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
  const c = tr.cars.find(c => c.active && Math.hypot(c.x - game.player.pos.x, c.z - game.player.pos.z) < 80 && c.v > 5 && c.type === 0 && !c.conn && tr.path(c.d, c.lane).len - c.s > 40);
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
      maxLive = Math.max(maxLive, live.length); minLive = Math.min(minLive, live.length);
      // car bodies of different trains must never intersect
      for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) {
        for (const a of live[i].cars) for (const b of live[j].cars) {
          if (!a.on || !b.on || Math.hypot(a.x - b.x, a.z - b.z) > 16) continue;
          let hit = false;
          for (let u = -7; u <= 7; u += 1) for (const s2 of [-1.3, 0, 1.3]) {
            const x = a.x + a.hx * u - a.hz * s2, z = a.z + a.hz * u + a.hx * s2;
            const dx = x - b.x, dz = z - b.z;
            if (Math.abs(dx * b.hx + dz * b.hz) < 7.2 && Math.abs(-dx * b.hz + dz * b.hx) < 1.3) hit = true;
          }
          if (hit) { overlaps++; offenders.add(`${live[i].line.name}/${live[j].line.name} at ${a.x.toFixed(0)},${a.z.toFixed(0)} dot ${(a.hx * b.hx + a.hz * b.hz).toFixed(2)} dist ${Math.hypot(a.x - b.x, a.z - b.z).toFixed(1)} v ${live[i].v.toFixed(1)}/${live[j].v.toFixed(1)}`); }
        }
      }
      // doors against platforms
      for (const t of live) {
        if (!t.atStop || t.open < 0.9 || !t.atStop.platform) continue;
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
  const t = tr.trains.find(t => t.active && t.v > 6 && t.cars[1].on);
  if (t) {
    const c = t.cars[1], P = game.player;
    P.pos.set(c.x, FLOOR, c.z); P.riding = true;
    P.carry = (dx, dz) => { P.pos.x += dx; P.pos.z += dz; };
    let worst = 0;
    for (let f = 0; f < 600; f++) {
      tr.update(dt);
      if (!t.active) break;
      worst = Math.max(worst, Math.hypot(P.pos.x - c.x, P.pos.z - c.z));
    }
    check(worst < 0.6, 'rider is carried with the car', `max drift ${worst.toFixed(2)} m over 30 s`);
    check(tr.floorAt(c.x, c.z, FLOOR + 0.4) === FLOOR, 'floorAt inside a car');
    const p = new Vector3(c.x - c.hz * 1.3, FLOOR, c.z + c.hx * 1.3);
    t.open = 0;
    check(tr.push(p, 0.35, FLOOR + 0.45, FLOOR + 1.75), 'car walls push back');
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
  game.city._offset = game.traffic.roads.offsets;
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
  const M = game.missions, G = map.graph, problems = [];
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

traffic();
cta();
crowd();
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exitCode = failed ? 1 : 0;
