// Movement tests against a tiny mock world: node tools/test_move.mjs
import * as THREE from 'three/webgpu';
import { Player, RUN, SPRINT, WATER_Y } from '../src/player.js';
import { Vehicles, CAR_TYPES } from '../src/vehicles.js';
import { CAR_KINDS, carGeometry, fleetGeometry } from '../src/body.js';
import { CameraRig } from '../src/camera.js';
import { capture, restore, validate } from '../src/save.js';
import { City, raisedSegments } from '../src/city.js';
import { Hud } from '../src/hud.js';
import { Missions } from '../src/missions.js';

let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? '  ' + info : ''}`); if (!ok) failed++; };

// flat ground at 0, water where x > 200, boxes {x0,x1,z0,z1,y0,y1}
class Mock {
  constructor(boxes = []) { this.boxes = boxes; this.nx = 0; this.nz = 0; }
  floor(x, z, yMax) {
    let f = x > 200 ? -Infinity : 0;
    if (f > yMax) f = -Infinity;
    for (const b of this.boxes) if (x >= b.x0 && x <= b.x1 && z >= b.z0 && z <= b.z1 && b.y1 <= yMax && b.y1 > f) f = b.y1;
    return f;
  }
  push(p, r, y0, y1) {
    let hit = false;
    for (const b of this.boxes) {
      if (y0 >= b.y1 || y1 <= b.y0) continue;
      const cx = Math.max(b.x0, Math.min(b.x1, p.x)), cz = Math.max(b.z0, Math.min(b.z1, p.z));
      let dx = p.x - cx, dz = p.z - cz;
      const d = Math.hypot(dx, dz);
      if (d >= r) continue;
      if (d > 1e-9) { dx /= d; dz /= d; p.x = cx + dx * r; p.z = cz + dz * r; }
      else {
        const l = p.x - b.x0, rr = b.x1 - p.x, n = p.z - b.z0, s = b.z1 - p.z, m = Math.min(l, rr, n, s);
        dx = dz = 0;
        if (m === l) { p.x = b.x0 - r; dx = -1; } else if (m === rr) { p.x = b.x1 + r; dx = 1; }
        else if (m === n) { p.z = b.z0 - r; dz = -1; } else { p.z = b.z1 + r; dz = 1; }
      }
      this.nx = dx; this.nz = dz; hit = true;
    }
    return hit;
  }
  ray(ox, oy, oz, dx, dy, dz, max) {
    for (let d = 0; d <= max; d += 0.05) {
      const x = ox + dx * d, y = oy + dy * d, z = oz + dz * d;
      for (const b of this.boxes) if (x > b.x0 && x < b.x1 && z > b.z0 && z < b.z1 && y > b.y0 && y < b.y1) return d;
    }
    return max;
  }
}

function makeInput() {
  const held = new Set(), hits = new Set();
  return {
    moveX: 0, moveY: 0, mx: 0, my: 0, wheel: 0, held, hits,
    down: (c) => held.has(c), hit: (c) => hits.has(c),
    press(c) { held.add(c); hits.add(c); }, release(c) { held.delete(c); },
    endFrame() { hits.clear(); this.mx = this.my = 0; },
  };
}

function world(boxes) {
  const game = { scene: new THREE.Scene(), col: new Mock(boxes), input: makeInput(), camera: new THREE.PerspectiveCamera() };
  game.player = new Player(game);
  game.cam = new CameraRig(game);
  game.cam.pitch = 0;
  game.vehicles = new Vehicles(game);
  game.vehicles.auto = false;
  game.player.teleport(0, 0);
  return game;
}

// script(t, game) is called once per frame before the update
function run(game, fps, secs, script, after) {
  const dt = 1 / fps, n = Math.round(secs * fps);
  for (let i = 0; i < n; i++) {
    script?.(i * dt, game, i, fps);
    game.player.update(dt);
    game.vehicles.update(dt);
    game.train?.update(dt);
    game.cam.update(dt);
    game.input.endFrame();
    after?.((i + 1) * dt, game);
  }
}
const at = (i, fps, t) => i === Math.round(t * fps);
const hs = (p) => Math.hypot(p.v.x, p.v.z);

/* ---- speed, stop, jump */
{
  const g = world([]), p = g.player;
  let reach = null, sprint = null;
  run(g, 240, 2, () => { g.input.moveY = 1; }, (t) => {
    if (reach === null && hs(p) >= RUN * 0.95) reach = t;
    if (sprint === null && hs(p) >= SPRINT * 0.99) sprint = t;
  });
  check('reaches run speed', reach < 0.14, `95% in ${reach.toFixed(3)} s`);
  check('sprint ramp', sprint > 0.9 && sprint < 1.4, `${SPRINT} m/s at ${sprint.toFixed(2)} s`);
  let stop = null;
  const z0 = p.p.z;
  run(g, 240, 0.6, () => { g.input.moveY = 0; }, (t) => { if (stop === null && hs(p) < 0.35) stop = t; });
  check('stops quickly', stop < 0.13, `${stop.toFixed(3)} s, ${Math.abs(p.p.z - z0).toFixed(2)} m`);
  let apex = 0;
  run(g, 240, 1, (t, g2, i) => { if (i === 0) g.input.press('Space'); }, () => { apex = Math.max(apex, p.p.y); });
  check('jump apex', Math.abs(apex - 1.5) < 0.06, `${apex.toFixed(3)} m`);
  check('landed', p.grounded && p.p.y === 0 && p.state === 'ground');
}

/* ---- the same at every frame rate */
function compare(name, secs, script, setup, measure) {
  const out = [];
  for (const fps of [30, 60, 144, 240]) {
    const g = world([]);
    setup?.(g);
    run(g, fps, secs, script);
    out.push(measure ? measure(g) : [g.player.p.x, g.player.p.z]);
  }
  const ref = out[3], len = Math.hypot(ref[0], ref[1]);
  const worst = Math.max(...out.map((o) => Math.hypot(o[0] - ref[0], o[1] - ref[1])));
  check(`framerate independent: ${name}`, worst <= Math.max(0.02 * len, 0.05), `dist ${len.toFixed(2)} m, worst diff ${(worst * 100).toFixed(1)} cm`);
  return len;
}
compare('run + stop', 2, (t, g) => { g.input.moveY = t < 1.5 ? 1 : 0; });
compare('dash', 1, (t, g, i, fps) => { g.input.moveY = 1; if (at(i, fps, 0.5)) g.input.press('ShiftLeft'); });
compare('slide jump', 2.5, (t, g, i, fps) => {
  g.input.moveY = 1;
  if (at(i, fps, 0.5)) g.input.press('ShiftLeft');
  if (at(i, fps, 0.6)) g.input.press('KeyC');
  if (at(i, fps, 1.0)) g.input.press('Space');
  if (at(i, fps, 1.1)) g.input.release('KeyC');
});
compare('turn', 2, (t, g) => { g.input.moveY = t < 1 ? 1 : 0; g.input.moveX = t < 0.7 ? 0 : 1; });
const car = (g, kind = 'sedan') => { const v = g.vehicles.spawn('car', 0, 0, 0, undefined, kind); g.vehicles.enter(v); return v; };
const carPos = (g) => [g.vehicles.list[0].p.x, g.vehicles.list[0].p.z];
compare('car launch', 4, (t, g) => { g.input.moveY = 1; }, car, carPos);
compare('car turn + handbrake', 5, (t, g) => {
  g.input.moveY = 1; g.input.moveX = t > 1.999 && t < 3.999 ? 1 : 0;
  if (t > 2.499 && t < 2.999) g.input.held.add('Space'); else g.input.held.delete('Space');
}, car, carPos);

/* ---- horn and analogue controls */
{
  const g = world([]); let horns = 0;
  g.audio = { honk: () => horns++ };
  car(g); run(g, 60, 0.3, (t, g2, i) => { if (at(i, 60, 0.1)) g.input.press('KeyH'); });
  check('H sounds the horn in a car', horns === 1, `${horns}`);
  const half = (x) => { const w = world([]), v = car(w); run(w, 60, 2, () => { w.input.moveY = x; }); return v.vel.length(); };
  const a = half(0.4), b = half(1);
  check('a half pulled trigger gives less than a full one', a < b * 0.6 && a > 2, `${a.toFixed(1)} and ${b.toFixed(1)} m/s`);
}

/* ---- cruise control */
{
  const mph = 2.237;
  // up a 5% ramp that starts 150 m ahead, or flat
  const road = (grade) => { const g = world([]); const at = (z) => Math.max(0, -z - 150) * grade; g.col = { floor: (x, z, y) => (at(z) <= y ? at(z) : -Infinity), push: () => false, ray: (a, b, c, d, e, f, max) => max }; return g; };
  const press = (g, key) => { g.input.press(key); run(g, 60, 0.1, null); g.input.release?.(key); };
  const setup = (grade = 0, speed = 15, kind) => { const g = road(grade), v = car(g, kind); v.vel.set(0, 0, -speed); v.prev.copy(v.p); press(g, 'KeyC'); return { g, v }; };
  const sp = (v) => v.vel.length() * mph;
  for (const [name, grade, limit] of [['on the flat', 0, 1], ['up a 5% ramp', 0.05, 2]]) {
    let worst = 0;
    for (const kind of Object.keys(CAR_TYPES)) {
      const { g, v } = setup(grade, 15, kind), want = v.cruise * mph;
      run(g, 60, 20, () => { worst = Math.max(worst, Math.abs(sp(v) - want)); });
      if (!v.cruise) worst = 99;
    }
    check(`cruise holds the speed ${name} without the gas`, worst <= limit, `worst ${worst.toFixed(2)} mph off`);
  }
  {
    const { g, v } = setup();
    const before = v.cruise;
    run(g, 60, 1.5, () => { g.input.moveY = 1; });
    g.input.moveY = 0;
    run(g, 60, 0.1, null);
    const held = v.cruise;
    run(g, 60, 5, () => { g.input.moveX = 0.3; });
    check('the gas raises the held speed, and steering keeps it', held > before + 5 && v.cruise === held && Math.abs(sp(v) - held * mph) < 3, `${(before * mph).toFixed(0)} to ${(held * mph).toFixed(0)} mph, then ${sp(v).toFixed(1)}`);
  }
  {
    const off = (how) => { const { g, v } = setup(); const was = v.cruise > 0; how(g, v); run(g, 60, 0.2, null); return was && !v.cruise; };
    const ways = {
      'C again': (g) => press(g, 'KeyC'),
      'S': (g) => run(g, 60, 0.1, () => { g.input.moveY = -1; }),
      'Space': (g) => { g.input.held.add('Space'); run(g, 60, 0.1, null); g.input.held.delete('Space'); },
      'a hard hit': (g, v) => g.vehicles._impact(v, 0, 1, 0, -2, 0.25),
      'a sudden loss of speed': (g, v) => v.vel.multiplyScalar(0.5),
      'R': (g) => press(g, 'KeyR'),
      'leaving the car': (g) => press(g, 'KeyF'),
      'a mission': (g) => { g.missions = { active: 1 }; },
    };
    const failed = Object.entries(ways).filter(([, how]) => !off(how)).map(([n]) => n);
    check('cruise ends on C, S, Space, a hit, R, getting out and a mission', !failed.length, failed.join(', '));
  }
  {
    const slow = setup(0, 3).v;
    const g = road(0), v = g.vehicles.spawn('car', 0, 0, 0);
    g.input.held.add('KeyC'); g.vehicles.enter(v); v.vel.set(0, 0, -15); run(g, 60, 0.3, null);
    const { g: g2, v: v2 } = setup();
    g2.vehicles.abandon(); g2.vehicles.enter(v2);
    check('no cruise when slow, when C is held getting in, or in a car got back into', !slow.cruise && !v.cruise && !v2.cruise);
  }
}

/* ---- crashes between cars: both give way by weight, and nobody is stuck */
{
  const hit = (mine, other) => {
    const g = world([]), v = car(g, mine);
    const b = g.vehicles.spawn('car', 0.5, -12, 0, undefined, other);
    v.vel.set(0, 0, -15);
    let top = 0;
    run(g, 60, 0.7, (i, t) => { top = Math.max(top, b.vel.length()); });
    const moved = -12 - b.p.z;
    run(g, 60, 5, null);
    return { moved, top, rest: b.vel.length(), gap: Math.hypot(v.p.x - b.p.x, v.p.z - b.p.z), finite: Number.isFinite(v.p.x + v.p.z + b.p.x) };
  };
  const heavy = hit('suv', 'compact'), light = hit('compact', 'suv');
  check('a heavy car pushes a light one further than the other way round', heavy.top > light.top + 2 && light.top > 2, `${heavy.top.toFixed(1)} and ${light.top.toFixed(1)} m/s`);
  check('after a crash the pushed car comes to rest, clear of yours', heavy.rest < 0.3 && light.rest < 0.3 && heavy.gap > 2 && heavy.finite && light.finite, `${heavy.gap.toFixed(1)} m apart`);
}

/* ---- car numbers, per type */
{
  const wrapZ = (v) => { if (v.p.z < -1500) v.p.z += 3000, v.prev.z += 3000; };
  const wrapXZ = (v) => { wrapZ(v); if (v.p.z > 1500) v.p.z -= 3000, v.prev.z -= 3000; if (v.p.x > 150) v.p.x -= 1500, v.prev.x -= 1500; if (v.p.x < -1500) v.p.x += 1500, v.prev.x += 1500; };
  const n = {};
  for (const kind of Object.keys(CAR_TYPES)) {
    const o = n[kind] = {};
    const g = world([]), v = car(g, kind);
    run(g, 60, 40, () => { g.input.moveY = 1; wrapZ(v); }, (t) => { if (!o.t100 && v.speed >= 27.78) o.t100 = t; });
    o.top = v.speed * 3.6;
    const g2 = world([]), b = car(g2, kind);
    let on = false, last = 0;
    o.brake = 0;
    run(g2, 120, 16, () => { wrapZ(b); if (!on && b.speed >= 27.78) { on = true; last = b.p.z; } g2.input.moveY = on ? -1 : 1; },
      () => { if (on && b.vel.z < -0.3) { if (Math.abs(b.p.z - last) < 100) o.brake += Math.abs(b.p.z - last); last = b.p.z; } });
    // corner: full lock held at several speeds; the most it turns the path, as the speed for a bend of 50 m
    let most = 0;
    for (const target of [15, 20, 25, 30, 40]) {
      const g3 = world([]), c = car(g3, kind);
      g3.player.teleport(-700, 0); c.p.set(-700, 0, 0); c.prev.copy(c.p);
      run(g3, 60, 8, () => { g3.input.moveY = c.speed < target ? 1 : 0; wrapXZ(c); });
      let a = 0, k = 0;
      run(g3, 60, 5, () => { g3.input.moveX = 1; g3.input.moveY = c.speed < target ? 1 : 0; wrapXZ(c); }, (t) => { if (t > 2) { a += Math.abs(c.yawRate) * c.speed; k++; } });
      most = Math.max(most, a / k);
    }
    o.corner = Math.sqrt(most * 50) * 3.6;
    // a drift held and ended straight
    const g4 = world([]), d = car(g4, kind);
    const slip = () => Math.abs(Math.atan2(d.vel.x * Math.cos(d.yaw) - d.vel.z * Math.sin(d.yaw), -d.vel.x * Math.sin(d.yaw) - d.vel.z * Math.cos(d.yaw)));
    run(g4, 60, 4, () => { g4.input.moveY = 1; });
    run(g4, 60, 0.6, () => { g4.input.moveX = 1; g4.input.held.add('Space'); });
    let lo = 9, hi = 0;
    run(g4, 60, 5, () => { g4.input.held.delete('Space'); }, () => { lo = Math.min(lo, slip()); hi = Math.max(hi, slip()); });
    run(g4, 60, 1.5, () => { g4.input.moveX = 0; });
    o.drift = lo > 0.25 && hi < 1.2 && slip() < 0.05;
    console.log(`     ${kind.padEnd(8)} 0-100 ${o.t100?.toFixed(2)} s, braking from 100 ${o.brake.toFixed(1)} m, top ${o.top.toFixed(0)} km/h, round a 50 m bend ${o.corner.toFixed(0)} km/h, drift held 5 s ${o.drift ? 'yes' : 'NO'}`);
  }
  const all = Object.values(n);
  // what the owner asked for: quick and sharp for every type, with clear steps between them
  const WANT = { compact: [5.9, 31, 105], sedan: [5.0, 28.6, 107], suv: [6.1, 32.6, 97], taxi: [5.5, 31, 103], sports: [3.7, 25.6, 118] };
  check('each type is as quick, stops as short and turns as hard as asked', Object.entries(WANT).every(([k, [a, b, c]]) => n[k].t100 <= a && n[k].brake <= b && n[k].corner >= c));
  check('car 0-100', all.every((o) => o.t100 > 3 && o.t100 < 8), `${Math.min(...all.map((o) => o.t100)).toFixed(1)}-${Math.max(...all.map((o) => o.t100)).toFixed(1)} s`);
  check('car braking', all.every((o) => o.brake > 20 && o.brake < 36));
  check('car top speed', all.every((o) => o.top > 155 && o.top < 235) && n.sports.top > n.sedan.top && n.sedan.top > n.compact.top);
  check('car corner speed', all.every((o) => o.corner > 80) && n.sports.corner > n.sedan.corner && n.sedan.corner > n.suv.corner);
  check('every car type holds a drift and ends it straight', all.every((o) => o.drift));
  const shapes = CAR_KINDS.map((k, kind) => { const geo = carGeometry({ kind }); geo.computeBoundingBox(); return { geo, box: geo.boundingBox }; });
  const count = shapes[0].geo.attributes.position.count;
  check('the five shapes match vertex for vertex and differ in size', shapes.every((o) => o.geo.attributes.position.count === count) && CAR_KINDS.every((k, i) => {
    const b2 = shapes[i].box;
    return Math.abs(b2.max.z - b2.min.z - k.length) < 0.25 && Math.abs(b2.max.y - k.height) < 0.08 && b2.min.y > -0.01;
  }), shapes.map((o) => `${(o.box.max.z - o.box.min.z).toFixed(2)}x${o.box.max.y.toFixed(2)}`).join(' '));
  check('the fleet draws from one geometry', fleetGeometry().attributes.position.count === count && !fleetGeometry().attributes.part);
}
{
  // grass and sand: slower away, longer to stop, wider round a bend
  const out = [];
  for (const surf of [1, 2, 3]) {
    const g = world([]), floor = g.col.floor.bind(g.col);
    g.col.floor = (x, z, y) => { g.col.surf = surf; return floor(x, z, y); };
    const v = car(g), o = {};
    run(g, 60, 6, () => { g.input.moveY = 1; });
    o.speed = v.speed;
    v.vel.set(0, 0, -20); let z = v.p.z;
    run(g, 120, 4, () => { g.input.moveY = -1; }, () => { if (v.vel.z < -0.3) o.stop = z - v.p.z; });
    out.push(o);
  }
  const [road, grass, sand] = out;
  check('grass and sand slow a car and lengthen its stop', grass.speed < road.speed - 3 && sand.speed < grass.speed - 3 && sand.speed > 8 && grass.stop > road.stop * 1.1 && sand.stop > road.stop * 1.1,
    out.map((o) => `${(o.speed * 3.6).toFixed(0)} km/h after 6 s, ${o.stop.toFixed(0)} m to stop from 72`).join(' | '));
}
{
  // a car taken from traffic keeps its type
  const g = world([]);
  g.traffic = { takeNearest: () => ({ x: 2, z: 0, yaw: 0, color: 0xf2c230, kind: 4 }) };
  g.player.teleport(0, 0);
  run(g, 60, 0.1, (t, g2, i) => { if (i === 0) g.input.press('KeyF'); });
  const taken = g.vehicles.current;
  check('a taken cab drives as a taxi', taken?.kind === 4 && taken.merged.geometry === g.vehicles._carShape(4).full);
  const saved = capture(g);
  check('a save keeps the kind, and one from before kinds loads a sedan', saved.vehicle?.kind === 4 && validate(saved).vehicle.kind === 4 && validate({ ...saved, vehicle: { ...saved.vehicle, kind: undefined } }).vehicle.kind === 0);
}
{
  // six gears, the revs falling on each change, and the lamps
  const g = world([]), v = car(g);
  let gear = 0, falls = 0, peak = 0;
  run(g, 60, 20, () => { g.input.moveY = 1; if (v.p.z < -1500) v.p.z += 3000, v.prev.z += 3000; }, () => {
    if (v.gear === gear + 1) { gear = v.gear; peak = v.rpm; } else if (peak && v.rpm < peak - 0.15) { falls++; peak = 0; }
  });
  check('car changes up through the gears', gear === 5 && falls >= 4, `gear ${gear + 1}, revs fell ${falls} times`);
  run(g, 60, 0.5, () => { g.input.moveY = -1; });
  const braking = v.lamps;
  run(g, 60, 12, () => { g.input.moveY = -1; if (v.p.z < -1500) v.p.z += 3000, v.prev.z += 3000; });
  const back = v.lamps, down = v.gear;
  run(g, 60, 6, () => { g.input.moveY = 0; });
  check('brake and reversing lamps', braking === 1 && back === 2 && v.lamps === 0 && down === 0, `${braking} ${back} ${v.lamps}`);
}
{
  // handbrake drift then recovery
  const g = world([]), v = car(g);
  let maxSlip = 0;
  const slip = () => Math.abs(Math.atan2(v.vel.x * Math.cos(v.yaw) - v.vel.z * Math.sin(v.yaw), -v.vel.x * Math.sin(v.yaw) - v.vel.z * Math.cos(v.yaw)));
  run(g, 60, 3.5, () => { g.input.moveY = 1; });
  run(g, 60, 0.7, () => { g.input.moveX = 1; g.input.held.add('Space'); }, () => { maxSlip = Math.max(maxSlip, slip()); });
  let held = 0;
  run(g, 60, 1.5, () => { g.input.held.delete('Space'); g.input.moveX = 0.6; }, () => { held = slip(); });
  run(g, 60, 1.5, () => { g.input.moveX = 0; });
  check('car drifts and recovers', maxSlip > 0.35 && maxSlip < 1.3 && slip() < 0.05, `slip max ${(maxSlip * 57.3).toFixed(0)} deg, after 1.5 s throttle ${(held * 57.3).toFixed(0)} deg, end ${(slip() * 57.3).toFixed(1)} deg`);
}
{
  // a drift held for 5 s on throttle and steering, then ended straight
  const g = world([]), v = car(g);
  const slip = () => Math.abs(Math.atan2(v.vel.x * Math.cos(v.yaw) - v.vel.z * Math.sin(v.yaw), -v.vel.x * Math.sin(v.yaw) - v.vel.z * Math.cos(v.yaw)));
  run(g, 60, 4, () => { g.input.moveY = 1; });
  run(g, 60, 0.6, () => { g.input.moveX = 1; g.input.held.add('Space'); });
  let lo = 9, hi = 0, slow = 99;
  run(g, 60, 5, () => { g.input.held.delete('Space'); }, () => { lo = Math.min(lo, slip()); hi = Math.max(hi, slip()); slow = Math.min(slow, v.speed); });
  run(g, 60, 1.5, () => { g.input.moveX = 0; });
  check('a drift holds 5 s and ends straight', lo > 0.25 && hi < 1.2 && slow > 9 && slip() < 0.05 && !v.drift, `slip ${(lo * 57.3).toFixed(0)}-${(hi * 57.3).toFixed(0)} deg, ${(slow * 3.6).toFixed(0)} km/h or more, end ${(slip() * 57.3).toFixed(1)} deg`);
}
{
  const g = world([{ x0: -20, x1: 20, z0: -31, z1: -30, y0: 0, y1: 10 }]), v = car(g);
  let minZ = 0;
  run(g, 30, 4, () => { g.input.moveY = 1; }, () => { minZ = Math.min(minZ, v.p.z); });
  check('car stops at a wall', minZ > -30 + 0.9 && minZ > -28.5, `nose at ${(minZ - 2.35).toFixed(2)}`);
  run(g, 60, 2, () => { g.input.moveY = -1; });
  check('car reverses away (no sticking)', v.p.z > -24, `z ${v.p.z.toFixed(1)}`);
}
{
  // into the river: sinks and the player ends up swimming
  const g = world([]), p = g.player;
  p.teleport(190, 0);
  const v = g.vehicles.spawn('car', 190, 0, -Math.PI / 2);
  g.vehicles.enter(v);
  run(g, 60, 4, () => { g.input.moveY = p.mode === 'car' ? 1 : 0; });
  check('car sinks and ejects swimmer', p.mode === 'foot' && p.state === 'swim' && Math.abs(p.p.y - (WATER_Y - 1.25)) < 0.2, `y ${p.p.y.toFixed(2)}`);
}

/* ---- boat and helicopter */
{
  const g = world([]);
  const b = g.vehicles.spawn('boat', 260, 0, -Math.PI / 2);
  g.player.teleport(260, 0);
  g.vehicles.enter(b);
  run(g, 60, 6, () => { g.input.moveY = 1; });
  check('boat speed', b.speed > 14 && b.speed < 24, `${b.speed.toFixed(1)} m/s`);
  run(g, 60, 12, () => { g.input.moveX = 0.4; });
  check('boat stays on water', b.p.x > 200 && b.p.y === WATER_Y, `x ${b.p.x.toFixed(0)}`);
  g.vehicles.exit();
  check('leaving boat in open water swims', g.player.state === 'swim');
}
{
  const g = world([{ x0: -6, x1: 6, z0: -46, z1: -34, y0: 0, y1: 8 }]);
  const h = g.vehicles.spawn('heli', 0, 0, 0);
  g.vehicles.enter(h);
  run(g, 60, 1.6, () => { g.input.held.add('Space'); });
  const up = h.p.y;
  g.input.held.delete('Space');
  run(g, 60, 1, null);
  check('heli climbs and hovers', up > 8 && Math.abs(h.vel.y) < 1.5, `alt ${h.p.y.toFixed(1)} m`);
  h.p.set(0, 14, -40); h.prev.copy(h.p); h.vel.set(0, 0, 0);
  run(g, 60, 4, () => { g.input.held.add('KeyC'); });
  check('heli lands on a roof', h.grounded && h.p.y === 8, `y ${h.p.y}`);
  g.vehicles.exit();
  check('heli exit onto the roof', g.player.p.y === 8 || g.player.p.y === 0, `y ${g.player.p.y}`);
}

/* ---- walls, corners, ledges, stairs, water */
{
  const g = world([{ x0: -5, x1: 5, z0: -4.05, z1: -4, y0: 0, y1: 10 }]), p = g.player;
  let minZ = 0;
  run(g, 30, 1.5, (t, g2, i, fps) => { g.input.moveY = 1; if (i % 10 === 3) g.input.press('ShiftLeft'); }, () => { minZ = Math.min(minZ, p.p.z); });
  check('no tunnelling through a thin wall', minZ > -4, `closest ${minZ.toFixed(3)}`);
}
{
  const g = world([{ x0: -10, x1: 10, z0: -5, z1: -4, y0: 0, y1: 10 }, { x0: 3, x1: 4, z0: -5, z1: 10, y0: 0, y1: 10 }]), p = g.player;
  for (const fps of [30, 60, 144]) {
    p.teleport(0, 0);
    let jitter = 0, lx = 0, lz = 0, camJ = 0, cx = 0, cz = 0;
    run(g, fps, 3, () => { g.input.moveY = 1; g.input.moveX = 0.8; }, (t) => {
      if (t > 1.5) { jitter = Math.max(jitter, Math.hypot(p.pos.x - lx, p.pos.z - lz)); camJ = Math.max(camJ, Math.hypot(g.camera.position.x - cx, g.camera.position.z - cz)); }
      lx = p.pos.x; lz = p.pos.z; cx = g.camera.position.x; cz = g.camera.position.z;
    });
    check(`corner has no jitter at ${fps} Hz`, jitter < 1e-4 && camJ < 1e-3, `player ${jitter.toExponential(1)} cam ${camJ.toExponential(1)}`);
  }
}
{
  const boxes = [];
  for (let i = 0; i < 6; i++) boxes.push({ x0: -2, x1: 2, z0: -3 - (i + 1) * 0.6, z1: -3 - i * 0.6, y0: 0, y1: (i + 1) * 0.4 });
  boxes.push({ x0: -2, x1: 2, z0: -12, z1: -6.6, y0: 0, y1: 2.4 });
  const g = world(boxes), p = g.player;
  run(g, 60, 1.1, () => { g.input.moveY = 1; });
  check('walks up 0.4 m steps', p.p.y > 2.3, `y ${p.p.y.toFixed(2)} z ${p.p.z.toFixed(2)}`);
}
{
  const g = world([{ x0: -3, x1: 3, z0: -8, z1: -3, y0: 0, y1: 2.3 }]), p = g.player;
  p.teleport(0, -2.2);
  run(g, 60, 1.2, (t, g2, i) => { g.input.moveY = t < 0.6 ? 1 : 0; if (i === 2) g.input.press('Space'); });
  check('mantles a 2.3 m ledge', p.p.y === 2.3 && p.grounded, `y ${p.p.y.toFixed(2)} state ${p.state}`);
}
{
  const g = world([{ x0: -3, x1: 3, z0: -8, z1: -3, y0: 0, y1: 6 }]), p = g.player;
  p.teleport(0, -1);
  let maxY = 0, maxZ = -9;
  run(g, 60, 1.4, (t, g2, i) => { g.input.moveY = t < 0.6 ? 1 : 0; if (i === 4 || i === 24) g.input.press('Space'); }, () => { maxY = Math.max(maxY, p.p.y); maxZ = Math.max(maxZ, p.p.z); });
  check('wall jump', maxY > 2 && p.p.z > -2, `height ${maxY.toFixed(2)} m, pushed to z ${p.p.z.toFixed(2)}`);
}
{
  const g = world([]), p = g.player;
  run(g, 60, 3, (t, g2, i) => { g.input.moveY = 1; if (i % 25 === 0) g.input.press('ShiftLeft'); });
  check('dash limited by stamina', p.stamina < 1 && p.stamina >= 0, `stamina ${p.stamina.toFixed(2)}`);
}
{
  const g = world([{ x0: 190, x1: 200, z0: -5, z1: 5, y0: -8, y1: 0 }]), p = g.player;
  p.teleport(195, 0);
  g.cam.yaw = -Math.PI / 2; // face +x
  run(g, 60, 2.5, () => { g.input.moveY = 1; });
  check('runs off the bank and swims', p.state === 'swim', `x ${p.p.x.toFixed(1)} y ${p.p.y.toFixed(2)}`);
  g.cam.yaw = Math.PI / 2;
  run(g, 60, 6, (t, g2, i) => { g.input.moveY = t < 4.5 && p.state === 'swim' ? 1 : 0; if (p.state === 'swim' && i % 20 === 0) g.input.press('Space'); });
  check('Space at the river wall climbs out', p.state === 'ground' && p.p.y === 0, `x ${p.p.x.toFixed(1)} y ${p.p.y.toFixed(2)} ${p.state}`);
}

/* ---- riding a train through a curve */
// one 16 x 3 m car with floor at y 7.6 and roof at 11, moving along a circle of radius 60; local z is forward(-)
class MockTrain {
  constructor(game, speed) { this.game = game; this.speed = speed; this.r = 60; this.a = 0; this.v = { x: 0, z: 0, yawRate: 0 }; this.pose(); }
  pose() { this.x = -this.r + Math.cos(this.a) * this.r; this.z = -Math.sin(this.a) * this.r; this.yaw = this.a; }
  local(x, z) {
    const dx = x - this.x, dz = z - this.z, c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    return [dx * c - dz * s, dx * s + dz * c];
  }
  world(lx, lz) { const c = Math.cos(this.yaw), s = Math.sin(this.yaw); return [this.x + lx * c + lz * s, this.z - lx * s + lz * c]; }
  floorAt(x, z, yMax) {
    const [lx, lz] = this.local(x, z);
    if (Math.abs(lx) > 1.5 || Math.abs(lz) > 8) return -Infinity;
    return yMax >= 11 ? 11 : yMax >= 7.6 ? 7.6 : -Infinity;
  }
  velAt(x, z) {
    const [lx, lz] = this.local(x, z);
    if (Math.abs(lx) > 1.6 || Math.abs(lz) > 8.1) return null;
    const w = this.speed / this.r;
    this.v.x = w * (z - 0); this.v.z = -w * (x + this.r); this.v.yawRate = w;
    return this.v;
  }
  push(p, r, y0, y1) {
    if (y0 >= 11 || y1 <= 7.6) return false;
    const [lx, lz] = this.local(p.x, p.z);
    if (Math.abs(lx) > 1.5 || Math.abs(lz) > 8) return false;
    const cx = Math.max(-1.5 + r, Math.min(1.5 - r, lx)), cz = Math.max(-8 + r, Math.min(8 - r, lz));
    if (cx === lx && cz === lz) return false;
    [p.x, p.z] = this.world(cx, cz);
    return true;
  }
  update(dt) {
    const pl = this.game.player, ride = pl.riding, [lx, lz] = this.local(pl.pos.x, pl.pos.z), yaw = this.yaw;
    this.a += this.speed / this.r * dt; this.pose();
    if (!ride) return;
    const [x, z] = this.world(lx, lz);
    pl.carry(x - pl.pos.x, z - pl.pos.z, this.yaw - yaw);
  }
}
for (const fps of [30, 60, 144]) {
  const g = world([]), p = g.player;
  g.train = new MockTrain(g, 18);
  p.teleport(0, 0, 7.6);
  run(g, fps, 0.3, null);
  const l0 = g.train.local(p.pos.x, p.pos.z);
  let worst = 0, camWorst = 0, c0 = null;
  const rel = () => { const l = g.train.local(p.pos.x, p.pos.z); return Math.hypot(l[0] - l0[0], l[1] - l0[1]); };
  run(g, fps, 4, null, (t) => {
    worst = Math.max(worst, rel());
    const c = g.train.local(g.camera.position.x, g.camera.position.z);
    if (t > 1) { c0 ??= c; camWorst = Math.max(camWorst, Math.hypot(c[0] - c0[0], c[1] - c0[1])); }
  });
  check(`rides a curve standing still at ${fps} Hz`, worst < 0.02 && camWorst < 0.02 && p.riding && p.p.y === 7.6, `drift ${(worst * 1000).toFixed(2)} mm, cam ${(camWorst * 1000).toFixed(2)} mm, interior cam ${g.cam.mode === 'interior'}`);
  run(g, fps, 1.2, (t, g2, i) => { if (i === 0) g.input.press('Space'); });
  check(`jumps inside the moving car at ${fps} Hz`, rel() < 0.05 && p.riding && p.grounded, `lands ${(rel() * 100).toFixed(1)} cm away`);
  g.cam.yaw = g.train.yaw;
  run(g, fps, 0.5, () => { g.input.moveY = 1; g.cam.yaw = g.train.yaw; });
  const moved = g.train.local(p.pos.x, p.pos.z);
  check(`walks inside the moving car at ${fps} Hz`, p.riding && l0[1] - moved[1] > 2 && Math.abs(moved[0] - l0[0]) < 0.15, `${(l0[1] - moved[1]).toFixed(2)} m forward, ${(moved[0] - l0[0]).toFixed(2)} side`);
  g.input.moveY = 0;
}
{
  const g = world([]), p = g.player;
  g.train = new MockTrain(g, 18);
  p.teleport(0, 0, 11);
  run(g, 60, 0.3, null);
  check('rides the roof', p.riding && p.p.y === 11 && g.cam.mode !== 'interior');
  g.cam.yaw = g.train.yaw - Math.PI / 2;
  let speed = 0;
  run(g, 60, 2.5, () => { g.input.moveY = p.riding ? 1 : 0; if (p.riding) g.cam.yaw = g.train.yaw - Math.PI / 2; }, () => { if (!p.riding && !p.grounded) speed = Math.max(speed, Math.hypot(p.vel.x, p.vel.z)); });
  check('leaving a moving train keeps momentum', speed > 17 && !p.riding, `${speed.toFixed(1)} m/s in the air`);
}

/* ---- seats and interaction */
{
  const g = world([]), p = g.player;
  const seat = { pos: new THREE.Vector3(5, 0.5, 5), yaw: 0 };
  p.sit(seat);
  run(g, 60, 1, () => { seat.pos.x += 8 / 60; seat.yaw += 0.2 / 60; });
  check('sit follows the seat', p.pos.distanceTo(seat.pos) < 0.2 && p.sitting === seat);
  p.stand(seat.pos.x + 2, 0, seat.pos.z);
  run(g, 60, 0.5, null);
  check('stand', !p.sitting && p.state === 'ground');
  p.teleport(0, 0);
  const v = g.vehicles.spawn('car', 2, 0, 0);
  let asked = 0;
  g.interact = () => { asked++; return true; };
  run(g, 60, 0.1, (t, g2, i) => { if (i === 0) g.input.press('KeyF'); });
  check('game.interact takes F first', asked === 1 && p.mode === 'foot');
  g.interact = () => false;
  run(g, 60, 0.1, (t, g2, i) => { if (i === 0) g.input.press('KeyF'); });
  check('F enters the car', p.mode === 'car' && v.occupied);
  run(g, 60, 0.1, (t, g2, i) => { if (i === 0) g.input.press('KeyF'); });
  check('F exits beside it', p.mode === 'foot' && Math.abs(p.p.x - 0.45) < 0.2, `x ${p.p.x.toFixed(2)}`);
}
{
  // exit next to walls on both sides
  const g = world([{ x0: -3, x1: -1.1, z0: -9, z1: 9, y0: 0, y1: 5 }, { x0: 1.1, x1: 3, z0: -9, z1: 9, y0: 0, y1: 5 }]), p = g.player;
  const v = g.vehicles.spawn('car', 0, 0, 0);
  g.vehicles.enter(v);
  g.vehicles.exit();
  const q = p.p.clone();
  check('exit never lands in a wall', !g.col.push(q, 0.34, p.p.y + 0.45, p.p.y + 1.7), `at ${p.p.x.toFixed(2)}, ${p.p.y.toFixed(2)}, ${p.p.z.toFixed(2)}`);
}
/* ---- the streamed city */
// Mock of WORLD's side: index of 2048 m regions, ready(x, z), prefetch(x, z), a road graph near (cx, cz)
function mockCity(game, { regions = [[0, 0]], ready = () => true } = {}) {
  const xs = regions.map((r) => r[0]), zs = regions.map((r) => r[1]);
  const bounds = { x0: Math.min(...xs) * 2048, z0: Math.min(...zs) * 2048, x1: (Math.max(...xs) + 1) * 2048, z1: (Math.max(...zs) + 1) * 2048 };
  const city = { bounds, index: { regions: regions.map(([x, z]) => [x, z, 1]) }, ready, prefetched: [], prefetch(x, z) { this.prefetched.push([x, z]); return Promise.resolve(); } };
  game.city = city;
  return city;
}
{
  const g = world([]), p = g.player;
  g.col = new Mock(); g.col.floor = (x, z, yMax) => (yMax >= 0 ? 0 : -Infinity);
  mockCity(g);
  const toasts = [];
  g.hud = { toast: (t) => toasts.push(t), prompt() {} };
  p.teleport(1900, 500);
  g.cam.yaw = -Math.PI / 2;
  let maxStep = 0, last = 0;
  run(g, 60, 30, () => { g.input.moveY = 1; }, () => { const s = hs(p); maxStep = Math.max(maxStep, last - s); last = s; });
  check('soft edge of the city on foot', p.p.x < 2048 - 9 && p.p.x > 2025 && maxStep < 4 && toasts.length >= 1, `x ${p.p.x.toFixed(2)}, biggest speed drop per frame ${maxStep.toFixed(2)}`);
  g.cam.yaw = Math.PI / 2;
  run(g, 60, 1, () => { g.input.moveY = 1; });
  check('walks straight back from the edge', p.p.x < 2033 && hs(p) > 6, `x ${p.p.x.toFixed(1)}`);
  p.teleport(1500, 500);
  const v = g.vehicles.spawn('car', 1500, 500, -Math.PI / 2);
  g.vehicles.enter(v);
  let worst = 0; last = 0;
  run(g, 60, 25, () => { g.input.moveY = 1; }, () => { worst = Math.max(worst, last - v.speed); last = v.speed; });
  check('soft edge of the city by car', v.p.x < 2048 - 9 && v.p.x > 2000 && worst < 1.2, `x ${v.p.x.toFixed(1)}, biggest slowdown ${(worst * 60).toFixed(0)} m/s2`);
}
for (const mode of ['foot', 'car', 'heli']) {
  const g = world([]), p = g.player;
  let limit = 300;
  mockCity(g, { regions: [[0, 0], [1, 0]], ready: (x) => x < limit });
  g.col.floor = (x, z, yMax) => (x < limit && yMax >= 0 ? 0 : -Infinity); // unloaded ground has no floor at all
  p.teleport(200, 0);
  g.cam.yaw = -Math.PI / 2;
  let v = null;
  if (mode !== 'foot') { v = g.vehicles.spawn(mode, 200, 0, -Math.PI / 2); g.vehicles.enter(v); }
  let minY = 0, maxX = 0;
  const q = () => (v ? v.p : p.p);
  if (mode === 'heli') run(g, 60, 1.5, () => { g.input.held.add('Space'); });
  g.input.held.clear();
  run(g, 60, 12, () => { g.input.moveY = 1; }, () => { minY = Math.min(minY, q().y); maxX = Math.max(maxX, q().x); });
  const waited = maxX < limit && minY > -0.01;
  limit = 1e9;
  run(g, 60, 3, () => { g.input.moveY = 1; });
  check(`waits for the map, then goes on (${mode})`, waited && q().x > 310, `held at ${maxX.toFixed(1)}, lowest ${minY.toFixed(2)}, then ${q().x.toFixed(0)}`);
}
{
  const g = world([]), p = g.player;
  let ok = false;
  mockCity(g, { ready: () => ok });
  p.teleport(100, 100, 5);
  run(g, 60, 1, () => { g.input.moveY = 1; });
  check('never falls where nothing is loaded', p.p.y === 5 && p.p.x === 100 && p.p.z === 100);
}

/* ---- the same far from the origin */
{
  const rel = (ox, oz) => {
    const g = world([{ x0: ox - 10, x1: ox + 10, z0: oz - 9, z1: oz - 8, y0: 0, y1: 1 }]), p = g.player;
    g.col.floor = ((f) => (x, z, y) => (y >= 0 ? Math.max(0, ...g.col.boxes.filter((b) => x >= b.x0 && x <= b.x1 && z >= b.z0 && z <= b.z1 && b.y1 <= y).map((b) => b.y1)) : -Infinity))();
    mockCity(g, { regions: [[Math.floor(ox / 2048), Math.floor(oz / 2048)]] });
    p.teleport(ox, oz);
    const out = [];
    run(g, 144, 2.5, (t, g2, i, fps) => { g.input.moveY = 1; g.input.moveX = t > 1 ? 0.4 : 0; if (at(i, fps, 0.7)) g.input.press('Space'); if (at(i, fps, 1.8)) g.input.press('ShiftLeft'); },
      () => { const c = g.camera.position; out.push(p.pos.x - ox, p.pos.y, p.pos.z - oz, c.x - ox, c.y, c.z - oz); });
    return { out, g };
  };
  const a = rel(100, 100), b = rel(-18000, 14000);
  let worst = 0;
  for (let i = 0; i < a.out.length; i++) worst = Math.max(worst, Math.abs(a.out[i] - b.out[i]));
  check('movement and camera identical at -18000, 14000', worst < 1e-6, `worst ${worst.toExponential(1)} m`);
  const m = b.g.player.mesh.skeleton;
  b.g.player.root.updateMatrixWorld(true);
  m.update();
  let big = 0;
  for (let i = 0; i < m.bones.length; i++) for (let k = 12; k < 15; k++) big = Math.max(big, Math.abs(m.boneMatrices[i * 16 + k]));
  const im = b.g.player.puffs.instanceMatrix.array;
  let dust = 0;
  for (let i = 0; i < 32; i++) if (im[i * 16]) for (let k = 12; k < 15; k++) dust = Math.max(dust, Math.abs(im[i * 16 + k]));
  check('skinning and dust stay in small numbers far away', big < 3 && dust < 30, `bone ${big.toFixed(2)}, dust ${dust.toFixed(1)}`);
}

/* ---- vehicles around the city */
{
  const g = world([]), p = g.player, V = g.vehicles;
  mockCity(g, { regions: [[0, 0], [1, 0], [2, 0], [-1, 0], [0, -1], [-1, -1]] });
  const edges = [];
  for (let x = -600; x < 4000; x += 60) edges.push({ a: 0, b: 1, cls: 5, w: 12, pts: Float32Array.of(x, 40, x + 50, 40), len: 50 });
  g.city.graph = { edges };
  g.col.floor = (x, z, y) => (y >= 0 ? 0 : -Infinity);
  V.auto = true;
  p.teleport(0, 0);
  run(g, 30, 8, null);
  const near = () => V.list.filter((v) => v.type === 'car' && Math.abs(v.pos.x - p.pos.x) < 260).length;
  const first = near();
  const mine = V.list.find((v) => v.type === 'car');
  V.enter(mine); V.exit();
  const left = mine.pos.clone();
  p.teleport(1200, 0);
  run(g, 30, 8, null);
  check('parked cars follow the player', first >= 4 && near() >= 4 && V.list.length <= 30, `${first} then ${near()}, list ${V.list.length}`);
  check('the car you used stays where you left it', V.list.includes(mine) && mine.pos.distanceTo(left) < 0.1);
  p.teleport(3600, 0);
  run(g, 30, 8, null);
  check('until you are kilometres away', !V.list.includes(mine) || mine.anchor !== null || mine.pos.distanceTo(left) > 1, `pool ${V.free.car.length}`);
  const made = V.free.car.length + V.list.filter((v) => v.type === 'car').length;
  for (const x of [0, 1500, 3000, 0]) { p.teleport(x, 0); run(g, 30, 6, null); }
  const after = V.free.car.length + V.list.filter((v) => v.type === 'car').length;
  check('car meshes are pooled', after <= made + 2, `${made} -> ${after} objects`);
}
{
  const g = world([]), p = g.player, V = g.vehicles;
  mockCity(g);
  // a river 40 m wide, east of x = 230
  g.col.floor = (x, z, y) => (y >= 0 && !(x > 230 && x < 270) ? 0 : -Infinity);
  V.auto = true;
  p.teleport(215, 20);
  run(g, 30, 10, null);
  const boats = V.list.filter((v) => v.type === 'boat'), helis = V.list.filter((v) => v.type === 'heli');
  check('boats and a helicopter appear at their places', boats.length === 2 && boats.every((b) => b.pos.x > 230 && b.pos.x < 270) && helis.length >= 1, `${boats.length} boats at ${boats.map((b) => b.pos.x.toFixed(0) + ',' + b.pos.y + ',' + b.pos.z.toFixed(0)).join(' ')}, ${helis.length} helicopters`);
}

/* ---- fast travel */
{
  const g = world([]), p = g.player;
  let loaded = false;
  mockCity(g, { regions: [[0, 0], [-9, 6]], ready: (x) => x > -1000 || loaded });
  // road at 0, pavement at 0.12 east of x = -18000
  g.col.floor = (x, z, y) => { const h = x > -18000 + 6 ? 0.12 : 0; return y >= h ? h : -Infinity; };
  const fades = [];
  g.hud = { fade: (a) => fades.push(a), toast() {}, prompt() {} };
  const v = g.vehicles.spawn('car', 0, 0, 0);
  g.vehicles.enter(v);
  let result = null;
  p.travel(-18000, 14000).then((r) => { result = r; });
  await null; await null; // the mock prefetch resolves in a microtask
  run(g, 60, 1.5, () => { g.input.moveY = 1; });
  const waiting = p.traveling && p.mode === 'car';
  loaded = true;
  run(g, 60, 0.5, null);
  await Promise.resolve();
  check('travel waits for the map, fades, lands on pavement', waiting && result === true && p.mode === 'foot' && Math.abs(p.p.x + 18000 - 6) < 8 && p.p.y === 0.12 && !v.occupied && fades.join() === '1,0' && g.city.prefetched.length === 1,
    `at ${p.p.x.toFixed(1)}, ${p.p.y}, ${p.p.z.toFixed(1)}`);
  check('camera follows the travel at once', g.camera.position.distanceTo(p.pos) < 7);
  check('no travel outside the city', (await p.travel(50000, 0)) === false);
}

/* ---- ceiling, stairs, bridge, key guard */
{
  const g = world([{ x0: -3, x1: 3, z0: -3, z1: 3, y0: 2.3, y1: 2.6 }]), p = g.player;
  let head = 0;
  run(g, 60, 1.2, (t, g2, i) => { if (i === 2) g.input.press('Space'); }, () => { head = Math.max(head, p.p.y + 1.75); });
  check('head stops at an overhang', head <= 2.301 && p.grounded && Math.hypot(p.p.x, p.p.z) < 0.01, `head ${head.toFixed(2)}, ${Math.hypot(p.p.x, p.p.z).toFixed(2)} m sideways`);
}
// the L stairs as tools/stations.py builds them: 20 thin treads of 0.42 m
const stairs = () => {
  const b = [];
  for (let i = 0; i < 20; i++) {
    const h = Math.round((0.12 + 7.48 * (i + 1) / 20) * 10) / 10;
    b.push({ x0: -1, x1: 1, z0: -3 - (i + 1) * 0.42, z1: -3 - i * 0.42, y0: h > 1.3 ? h - 0.5 : 0, y1: h });
  }
  b.push({ x0: -1, x1: 1, z0: -20, z1: -11.4, y0: 6.2, y1: 7.6 });
  return b;
};
for (const fps of [30, 60, 144]) {
  const g = world(stairs()), p = g.player;
  let slow = 99, mantled = false, t0 = null;
  run(g, fps, 2.2, (t, g2, i) => { g.input.moveY = 1; if ([0.3, 0.75, 1.15].some((s) => at(i, fps, s))) g.input.press('Space'); }, (t) => {
    if (p.state === 'mantle') mantled = true;
    if (t > 0.3 && p.p.z > -11.4) slow = Math.min(slow, hs(p));
    if (t0 === null && p.p.y > 7.5) t0 = t;
  });
  check(`jumps up L stairs cleanly at ${fps} Hz`, !mantled && slow > 6 && t0 !== null && t0 < 1.8, `top in ${t0?.toFixed(2)} s, slowest ${slow.toFixed(1)} m/s`);
}
{
  // boat under a bridge: deck 40 m wide over a river between walls at x = 200 and 224
  const g = world([{ x0: 180, x1: 244, z0: -20, z1: 20, y0: -0.9, y1: 0 }, { x0: 199.8, x1: 200, z0: -80, z1: 80, y0: -8, y1: -1 }, { x0: 224, x1: 224.2, z0: -80, z1: 80, y0: -8, y1: -1 }]);
  g.col.floor = (x, z, y) => (y >= 0 && (x < 200 || x > 224 || Math.abs(z) <= 20) ? 0 : -Infinity);
  const b = g.vehicles.spawn('boat', 204, 0, 0);
  g.vehicles.enter(b);
  g.vehicles.exit();
  check('leaving a boat under a bridge lands on the bank', g.player.p.x < 200 && g.player.p.y === 0 && g.player.state !== 'swim', `x ${g.player.p.x.toFixed(1)} y ${g.player.p.y}`);
}
{
  const handlers = {}, locked = [];
  globalThis.window = globalThis;
  globalThis.addEventListener = (n, f) => { handlers[n] = f; };
  globalThis.document = { addEventListener: (n, f) => { handlers[n] = f; }, fullscreenElement: {}, pointerLockElement: null };
  Object.defineProperty(globalThis, 'navigator', { value: { keyboard: { lock: (...keys) => { locked.push(keys.length); return Promise.resolve(); }, unlock() {} } }, configurable: true });
  const { Input } = await import('../src/input.js');
  const game = { paused: true, running: false };
  new Input(game);
  const ask = () => { let asked = false; handlers.beforeunload({ preventDefault: () => { asked = true; } }); return asked; };
  const idle = ask();
  game.paused = false; game.running = true;
  handlers.fullscreenchange();
  await null;
  // keyboard.lock() with no list: every key, Escape included
  check('Ctrl+W guard', !idle && ask() && locked.join() === '0');
}
/* ---- clipping (the full audit on the real regions is tools/audit_clip.mjs) */
{
  const wall = { x0: -20, x1: 20, z0: -6, z1: -5, y0: 0, y1: 20 };
  const g = world([wall]), p = g.player, c = g.camera;
  const bone = () => p.bones[11].matrixWorld.elements[14];
  p.teleport(0, 0);
  run(g, 60, 0.3, null);
  const still = bone();
  run(g, 60, 0.4, () => { g.input.moveY = 1; });
  check('the hero\'s limbs really move', Math.abs(bone() - still) > 0.05, `foot ${still.toFixed(2)} -> ${bone().toFixed(2)}`);

  // slide into the wall: no drawn foot may end up behind its face (z = -5)
  p.teleport(0, 0); g.cam.yaw = 0;
  let deepest = 0;
  const v = new THREE.Vector3(), count = p.mesh.geometry.attributes.position.count;
  run(g, 60, 1.6, (t, g2, i) => { g.input.moveY = 1; if (i === 35) g.input.press('KeyC'); }, () => {
    p.root.updateMatrixWorld(true); p.mesh.skeleton.update();
    for (let k = 0; k < count; k += 7) deepest = Math.max(deepest, -5 - p.mesh.getVertexPosition(k, v).applyMatrix4(p.mesh.matrixWorld).z);
  });
  check('sliding legs stay out of the wall', deepest < 0.12, `${deepest.toFixed(2)} m`);

  // the camera beside and against the wall, turning fast
  let cut = 0, hidden = 0;
  p.teleport(0, -4.6);
  run(g, 60, 3, (t) => { g.cam.yaw = t * 6; g.cam.pitch = -0.2; }, () => {
    c.updateMatrixWorld(true);
    const hh = c.near * Math.tan(c.fov * Math.PI / 360), hw = hh * c.aspect;
    for (let k = 0; k < 4; k++) if (v.set(k & 1 ? hw : -hw, k & 2 ? hh : -hh, -c.near).applyMatrix4(c.matrixWorld).z < -5) cut++;
    if (p.mesh.material.opacity < 1) hidden++;
  });
  check('the near plane stays out of walls while turning', cut === 0, `${cut} corners behind`);
  check('a camera pushed close fades the hero', hidden > 0, `${hidden} frames`);

  // a helicopter flown at full speed into a wall or a pitched roof stops with its blades outside, and stays steady
  g.input.held.clear();
  const V = g.vehicles, heli = V.spawn('heli', 0, 40, 0);
  p.teleport(0, 40);
  V.enter(heli);
  run(g, 60, 8, (t) => { g.input.moveY = t > 1 ? 1 : 0; if (t < 0.6) g.input.held.add('Space'); else g.input.held.delete('Space'); });
  const z = heli.p.z;
  run(g, 60, 1, () => { g.input.moveY = 1; });
  check('rotor keeps off walls at full speed', heli.p.z - 4.7 > -5.05 && heli.p.z < 2, `middle at z ${heli.p.z.toFixed(2)}`);
  check('and does not jitter against it', Math.abs(heli.p.z - z) < 0.05);
  run(g, 60, 1.5, () => { g.input.moveY = -1; });
  check('and can back away', heli.p.z > z + 3, `z ${heli.p.z.toFixed(2)}`);
  g.input.moveY = 0;
}
{
  // kerbside parking: clear of both ends of the road and inside the kerbs
  const g = world([]), V = g.vehicles;
  mockCity(g, { regions: [[0, 0], [-1, 0], [0, -1], [-1, -1]] });
  g.city.graph = { edges: [{ a: 0, b: 1, cls: 4, w: 13.2, oneway: true, len: 60, pts: Float32Array.of(20, 30, 80, 30) }, { a: 2, b: 3, cls: 4, w: 9, len: 60, pts: Float32Array.of(20, -30, 80, -30) }] };
  g.col.floor = (x, z, y) => (y >= 0 ? 0 : -Infinity);
  g.player.teleport(0, 0);
  for (let i = 0; i < 4; i++) V._parkCars();
  const cars = V.list.filter((v) => v.type === 'car');
  const ok = cars.every((v) => v.pos.x > 20 + 12 && v.pos.x < 80 - 12 && Math.abs(v.pos.z - 30) + 0.93 < 6.6);
  check('cars park mid-block at the kerb, and not where they would block a lane', cars.length === 1 && ok, cars.map((v) => `${v.pos.x.toFixed(1)},${v.pos.z.toFixed(1)}`).join(' '));
}

/* ---- the camera turns both ways, however you are travelling */
{
  const g = world([]), P = g.player, cam = g.cam;
  const turns = () => {
    let ok = true;
    for (const [mx, my] of [[50, 0], [-50, 0], [0, 50], [0, -50]]) {
      cam.pitch = -0.1;
      for (let i = 0; i < 40; i++) {
        const y0 = cam.yaw, p0 = cam.pitch;
        g.input.mx = mx; g.input.my = my; cam.update(1 / 60);
        const dy = Math.atan2(Math.sin(cam.yaw - y0), Math.cos(cam.yaw - y0));
        if (mx && !(dy * mx < 0)) ok = false;            // every step, all the way round: no yaw limit
        if (my && i < 5 && !((cam.pitch - p0) * my < 0)) ok = false;
      }
    }
    g.input.mx = g.input.my = 0;
    return ok;
  };
  check('camera: both ways on foot', turns());
  for (const type of ['car', 'heli', 'boat']) {
    const v = g.vehicles.spawn(type, 30, 30, 0);
    P.mode = type; P.vehicle = v;
    check(`camera: both ways in the ${type}`, turns());
    P.mode = 'foot'; P.vehicle = null;
  }
  P.sit({ pos: new THREE.Vector3(0, 0, 0), yaw: 1, interior: true });
  check('camera: both ways seated', turns());
}
/* ---- sitting down and getting up (player.seats) */
for (const fps of [30, 144]) {
  const g = world([{ x0: -2, x1: 2, z0: -0.6, z1: -0.4, y0: 0, y1: 0.9 }]), P = g.player, inp = g.input; // a bench back at z -0.5
  let said = null;
  g.hud = { text: null, hintText: null, hint(t) { this.hintText = t; }, prompt(t) { this.text = t; } };
  P.seats.add((pos, out) => Math.hypot(pos.x, pos.z) < 1.4 && (Object.assign(out, { x: 0, y: 0, z: 0, yaw: Math.PI, car: null }), true));
  const step = (n, fn) => run(g, fps, n / fps, fn, () => { g.hud.hintText = null; g.cam.update(1 / fps); said = g.hud.hintText ?? said; });
  P.teleport(0, 0.9);
  step(fps);
  check('seat offered', said === 'E  Sit', `${said}`);
  g.hud.text = 'F  drive'; step(2);
  check('under what else is on offer', said === 'F  drive\nE  Sit');
  g.hud.text = null;
  inp.press('KeyE');
  const from = P.pos.clone();
  step(1);
  check('E sits', P.sitting === P.ownSeat && P.state === 'sit' && P.pos.z === 0);
  check('the body glides there', P.root.position.distanceTo(from) < 0.5, `${P.root.position.z.toFixed(2)}`);
  step(fps);
  check('and arrives, facing out of the seat', P.root.position.length() < 0.02 && Math.abs(Math.abs(P.yaw) - Math.PI) < 0.01);
  g.input.mx = 40; const y0 = g.cam.yaw; step(5); g.input.mx = 0;
  check('free to look round', g.cam.yaw !== y0 && P.sitting);
  inp.press('KeyE'); step(1);
  check('E gets up, beside the seat and clear of its back', !P.sitting && P.pos.z > 0.4 && P.state === 'ground', `z ${P.pos.z.toFixed(2)}`);
  step(fps);
  inp.press('KeyE'); step(3);
  inp.moveY = 1; step(2);
  check('moving gets up', !P.sitting);
  inp.moveY = 0;
  P.teleport(0, 0.9); step(fps);
  inp.moveY = 1; inp.press('KeyE'); step(10);
  check('a key still held from walking up does not undo it', !!P.sitting);
  inp.moveY = 0; step(2); inp.moveY = -1; step(2); inp.moveY = 0;
  check('pressed afresh it does', !P.sitting);
}
/* ---- road levels (PLAN phase 5): a raised road along -z over the street; s = -z */
// 5 % up from s 20, a deck at 5.9 m, 5 % on to a crest at 7.9 m, 9 % down to the ground; earth under the low ends
const PROFILE = [[20, 0], [138, 5.9], [238, 5.9], [278, 7.9], [278 + 7.9 / 0.09, 0]];
function deckY(s) {
  for (let i = 1; i < PROFILE.length; i++) {
    const [s0, y0] = PROFILE[i - 1], [s1, y1] = PROFILE[i];
    if (s >= s0 && s <= s1) return y0 + (y1 - y0) * (s - s0) / (s1 - s0);
  }
  return 0;
}
const under = (y) => y < 2.5 ? 0 : y - 0.9; // the lowest solid point of the structure
class Levels extends Mock {
  floor(x, z, yMax) {
    const y = Math.abs(x) <= 6.1 ? deckY(-z) : 0;
    return y > 0 && y <= yMax ? y : yMax >= 0 ? 0 : -Infinity;
  }
  push(p, r, y0, y1) {
    const y = deckY(-p.z);
    if (!(y > 0.05) || y1 <= under(y) || y0 >= y + 0.85) return false;
    for (const x of [-6, 6]) {
      const d = p.x - x, keep = r + 0.1;
      if (Math.abs(d) < keep) { p.x = x + Math.sign(d || -x) * keep; this.nx = Math.sign(d || -x); this.nz = 0; return true; }
    }
    return false;
  }
  ray(ox, oy, oz, dx, dy, dz, max) {
    for (let d = 0; d <= max; d += 0.04) {
      const x = ox + dx * d, y = oy + dy * d, top = deckY(-(oz + dz * d)), a = Math.abs(x);
      if (top > 0.05 && ((a <= 6.1 && y < top && y > under(top)) || (Math.abs(a - 6) < 0.1 && y >= top && y < top + 0.85))) return d;
    }
    return max;
  }
}
const levels = () => { const g = world([]); g.col = new Levels(); return g; };
// a car at s going forward (-z) at the given speed
const carAt = (g, x, s, yaw, speed, y = deckY(s)) => {
  const v = g.vehicles.spawn('car', x, -s, yaw, undefined, 'sedan');
  for (const p of [v.p, v.prev, v.pos]) p.set(x, y, -s);
  v.vel.set(-Math.sin(yaw) * speed, 0, -Math.cos(yaw) * speed);
  g.player.teleport(x, -s, y);
  g.vehicles.enter(v);
  g.cam.snap(yaw);
  return v;
};
for (const speed of [8, 25, 53]) {
  for (const [name, from, to, yaw] of [['forward', -30, 400, 0], ['back', 400, -30, Math.PI]]) {
    const g = levels(), v = carAt(g, 0, from, yaw, speed);
    let off = 0, air = 0, vis = 0, tilt = 0, camStep = 0, camKink = 0, ly = g.camera.position.y, ld = 0, n = 0;
    run(g, 60, speed < 10 ? 60 : 40, () => { g.input.moveY = v.speed < speed ? 1 : 0; }, () => {
      if ((-v.p.z - to) * (to - from) > 0) return;
      off = Math.max(off, Math.abs(v.p.y - deckY(-v.p.z)));
      if (!v.grounded) air++;
      vis = Math.max(vis, Math.abs(v.visY));
      const s = -v.pos.z, slope = (deckY(s + 1.4) - deckY(s - 1.4)) / 2.8 * (yaw ? -1 : 1);
      if (n > 5) tilt = Math.max(tilt, Math.abs(v.pitch - Math.atan(slope)));
      const d = g.camera.position.y - ly;
      if (n > 20) { camStep = Math.max(camStep, Math.abs(d)); camKink = Math.max(camKink, Math.abs(d - ld)); }
      ld = d; ly = g.camera.position.y; n++;
    });
    check(`car keeps to the slopes, ${name} at ${speed} m/s`, off < 0.07 && !air && vis < 0.01 && tilt < 0.05 && (-v.p.z - to) * (to - from) > 0,
      `off ${(off * 100).toFixed(1)} cm, airborne ${air}, visual offset ${(vis * 100).toFixed(1)} cm, pitch error ${(tilt * 57.3).toFixed(1)} deg, camera ${(camStep * 100).toFixed(1)} cm a frame (change ${(camKink * 100).toFixed(1)})`);
  }
}
{
  // across the street under the deck: stays down, camera stays under it and comes and goes without a jump
  const g = levels(), v = carAt(g, -40, 188, -Math.PI / 2, 12, 0);
  let top = 0, camTop = 0, jump = 0, near = 99, last = null;
  g.cam.pitch = -0.45;
  run(g, 60, 7, () => { g.input.moveY = v.speed < 12 ? 1 : 0; }, (t) => {
    top = Math.max(top, v.p.y);
    const c = g.camera.position, d = c.distanceTo(v.pos);
    if (Math.abs(c.x) < 6) camTop = Math.max(camTop, c.y);
    if (last !== null && t > 0.5) jump = Math.max(jump, Math.abs(d - last));
    last = d; near = Math.min(near, d);
  });
  check('under a deck: no snapping up', top === 0 && v.p.x > 20, `highest ${top}, x ${v.p.x.toFixed(0)}`);
  check('the camera stays under it and does not jump', camTop < 5 && jump < 0.25 && near > 4, `highest ${camTop.toFixed(2)} m, ${(jump * 100).toFixed(0)} cm a frame, nearest ${near.toFixed(1)} m`);
}
{
  // looking down more steeply the camera would be above the deck: it comes down under it, smoothly
  const g = levels(), v = carAt(g, -40, 188, -Math.PI / 2, 12, 0);
  let camTop = 0, open = 0, step = 0, near = 99, ly = null;
  g.cam.pitch = -0.75;
  run(g, 60, 8, () => { g.input.moveY = v.speed < 12 ? 1 : 0; g.cam.pitch = -0.75; g.cam.idle = 0; }, (t) => {
    const c = g.camera.position;
    if (Math.abs(c.x) < 6) camTop = Math.max(camTop, c.y);
    if (c.x < -25 && t > 0.5) open = Math.max(open, c.y);
    if (ly !== null && t > 0.5) step = Math.max(step, Math.abs(c.y - ly));
    ly = c.y; near = Math.min(near, c.distanceTo(v.pos));
  });
  check('the camera comes down to pass under a deck', open > 5.5 && camTop < 5 && step < 0.25 && near > 4 && g.cam.drop < 0.5,
    `${open.toFixed(1)} m in the open, ${camTop.toFixed(2)} m under, ${(step * 100).toFixed(0)} cm a frame, nearest ${near.toFixed(1)} m`);
  const g2 = world([{ x0: -5, x1: 5, z0: 3, z1: 12, y0: 0, y1: 4 }]);
  g2.cam.pitch = -0.7;
  run(g2, 60, 1.5, null);
  check('a low building behind does not pull the camera down into it', g2.cam.drop === 0, `drop ${g2.cam.drop.toFixed(2)}`);
}
{
  const g = levels(), v = carAt(g, 0, 170, -0.7, 30);
  let far = 0, low = 99;
  run(g, 60, 3, () => { g.input.moveY = 1; }, () => { far = Math.max(far, Math.abs(v.p.x)); low = Math.min(low, v.p.y - deckY(-v.p.z)); });
  check('a parapet stops a car', far < 6 - 0.9 && low > -0.02, `x at most ${far.toFixed(2)}`);
}
{
  // getting out keeps the level, and what is on another level is not offered
  const g = levels(), v = carAt(g, 2, 80, 0, 0);
  run(g, 60, 0.5, null);
  g.vehicles.exit();
  run(g, 60, 0.5, null);
  const p = g.player.p;
  check('leaving a car on a ramp stays on the ramp', Math.abs(p.y - deckY(-p.z)) < 0.01 && p.y > 2, `y ${p.y.toFixed(2)}`);
  const g2 = levels(), w = carAt(g2, 0, 188, 0, 0);
  g2.vehicles.exit();
  check('a car overhead is not offered from the street', g2.vehicles.nearest(new THREE.Vector3(w.p.x, 0, w.p.z), 2.6) === null && g2.vehicles.nearest(w.p, 2.6) === w);
}
{
  // reset, fast travel and saves keep the level
  const g = levels(), city = mockCity(g);
  const lv = Float32Array.from(PROFILE.flatMap(([s, y]) => [s, y]));
  city.graph = { edges: [{ pts: [-40, -188, 40, -188], w: 10, lv: null }, { pts: [0, 0, 0, -400], w: 10, lv }] };
  const v = carAt(g, 3, 190, 0, 0);
  g.input.press('KeyR'); run(g, 60, 0.3, null);
  check('reset on the deck stays on the deck road', v.p.y === 5.9 && Math.abs(v.p.x) < 0.01, `x ${v.p.x.toFixed(1)} y ${v.p.y}`);
  for (const q of [v.p, v.prev, v.pos]) q.set(3, 0, -185);
  g.input.press('KeyR'); run(g, 60, 0.3, null);
  check('reset on the street stays on the street', v.p.y === 0 && v.p.z === -188, `z ${v.p.z.toFixed(1)} y ${v.p.y}`);
  for (const [label, drive] of [['in a car', true], ['on foot', false]]) {
    const g3 = levels(); mockCity(g3); g3.spawn = { x: 100, z: 0, yaw: 0 };
    const w = carAt(g3, 0, 200, 0, 0);
    if (!drive) g3.vehicles.exit();
    run(g3, 60, 0.5, null);
    const data = capture(g3);
    await restore(g3, data);
    run(g3, 60, 0.5, null);
    const car = g3.vehicles.current ?? g3.vehicles.lastUsed;
    check(`a save ${label} on the deck loads on the deck`, data.y === 5.9 && g3.player.pos.y === 5.9 && car?.p.y === 5.9 && !!w, `saved ${data.y}, now ${g3.player.pos.y}, car ${car?.p.y}`);
  }
  const g4 = levels(); mockCity(g4);
  g4.player.teleport(0, -188, 5.9);
  run(g4, 60, 0.2, null);
  g4.input.press('Space'); run(g4, 60, 0.2, null);
  const air = capture(g4);
  check('saved in mid jump on a deck: still up there', g4.player.p.y > 6.5 && air.y === 5.9, `at ${g4.player.p.y.toFixed(2)}, saved ${air.y}`);
  run(g4, 60, 1.5, null);
  const trip = g4.player.travel(30, 100);
  await null; await null;
  run(g4, 60, 1, null);
  check('fast travel from a deck lands on the ground', await trip && g4.player.p.y === 0 && g4.player.p.z > 0, `y ${g4.player.p.y}`);
}
for (const speed of ['run', 'dash and slide']) {
  for (const [name, from, yaw] of [['up 5 %', 40, 0], ['down 9 %', 290, 0], ['up 9 %', 355, Math.PI]]) {
    const g = levels(), p = g.player;
    p.teleport(0, -from, deckY(from));
    g.cam.yaw = yaw;
    let off = 0, air = 0, bob = 0, kink = 0, ly = null, ld = 0, n = 0;
    run(g, 60, 3, (t, g2, i) => {
      g.input.moveY = 1;
      if (speed !== 'run' && at(i, 60, 1)) g.input.press('ShiftLeft');
      if (speed !== 'run' && at(i, 60, 1.1)) g.input.press('KeyC');
    }, () => {
      off = Math.max(off, Math.abs(p.p.y - deckY(-p.p.z)));
      if (!p.grounded) air++;
      bob = Math.max(bob, Math.abs(p.stepOff));
      const d = ly === null ? 0 : g.camera.position.y - ly;
      if (n++ > 30) kink = Math.max(kink, Math.abs(d - ld));
      ld = d; ly = g.camera.position.y;
    });
    check(`${speed} ${name}: smooth`, off < 0.02 && !air && bob < 0.02 && kink < 0.03, `off ${(off * 100).toFixed(1)} cm, airborne ${air}, offset ${(bob * 100).toFixed(1)} cm, camera change ${(kink * 100).toFixed(1)} cm a frame`);
  }
}
{
  const g = levels(), p = g.player;
  p.teleport(0, -60, deckY(60));
  run(g, 60, 1.5, (t, g2, i) => { g.input.moveY = 1; if (i === 10) g.input.press('Space'); });
  check('a jump on a ramp lands on it', p.grounded && Math.abs(p.p.y - deckY(-p.p.z)) < 0.01, `y ${p.p.y.toFixed(2)}`);
  g.input.moveY = 0; g.input.held.clear();
  p.teleport(0, -188, 5.9); g.cam.snap(0); g.cam.pitch = 0.9;
  run(g, 60, 1.5, null);
  check('looking up on a deck, the camera stays above it', g.camera.position.y > 5.9 + 0.2, `y ${g.camera.position.y.toFixed(2)}`);
  p.teleport(0, -188, 0); g.cam.snap(Math.PI / 2); g.cam.pitch = -1.1;
  run(g, 60, 1.5, null);
  check('looking down under a deck, the camera stays below it', g.camera.position.y < 5 && p.p.y === 0, `y ${g.camera.position.y.toFixed(2)}`);
}
{
  const g = levels(), h = g.vehicles.spawn('heli', 0, -188, 0);
  for (const q of [h.p, h.prev, h.pos]) q.set(0, 0, -188);
  g.vehicles.enter(h);
  let top = 0;
  run(g, 60, 3, () => { g.input.held.add('Space'); }, () => { top = Math.max(top, h.p.y); });
  check('a helicopter cannot climb through a deck', top < 5 - 2, `highest ${top.toFixed(2)}`);
  g.input.held.clear();
  h.p.set(0, 20, -188); h.prev.copy(h.p); h.vel.set(0, 0, 0); h.grounded = false;
  run(g, 60, 5, () => { g.input.held.add('KeyC'); });
  check('and lands on top of one', h.grounded && h.p.y === 5.9, `y ${h.p.y.toFixed(2)}`);
}
{
  // street names by level, discovery on decks, and missions on raised roads
  const street = { pts: Float32Array.from([-100, 0, 100, 0]), w: 10, lv: null };
  const road = { name: 'Expressway', pts: Float32Array.from([-100, 1, 100, 1]), w: 10, lv: Float32Array.from([0, 5.9, 200, 5.9]) };
  const streets = { x0: -128, z0: -128, cell: 256, nx: 1, nz: 1, start: [0, 2], items: [0, 1], segs: Float32Array.from([-100, 0, 100, 0, 5, 0, -100, 1, 100, 1, 5, 1]) };
  const region = { streets, names: ['Street', 'Expressway'], raised: raisedSegments(streets, [0], [road]) };
  const name = (z, y) => City.prototype.streetAt.call({ regions: new Map([['0_0', region]]) }, 0, z, y);
  check('the street name is that of the level you are on', name(1, 0) === 'Street' && name(0, 5.9) === 'Expressway' && name(1, undefined) === 'Expressway', `${name(1, 0)}, ${name(0, 5.9)}`);
  check('with no road on your level, the near one', name(1, 30) === 'Expressway' && street.lv === null);
  const there = (y, mode, grounded) => Hud.prototype._there({ pos: { y }, mode, vehicle: { grounded } });
  check('places are found from a deck, not from a helicopter in the air', there(12.1, 'car') && there(0.1, 'foot') && !there(10, 'heli', false) && !there(30, 'foot') && there(5.9, 'heli', true));
  const g = levels(), city = mockCity(g);
  city.ready = () => true;
  city.graph = { nx: Float32Array.from([0, 0, 40]), nz: Float32Array.from([-188, -200, -188]), ny: Float32Array.from([5.9, 5.9, 0]), out: [[0], [1], [2]],
    edges: [{ a: 0, b: 1, cls: 3 }, { a: 2, b: 2, cls: 3 }] };
  city.graph.out = [[0], [1], [2]];
  city.graph.edges = [{ a: 0, b: 1, cls: 3, w: 10 }, { a: 2, b: 2, cls: 3, w: 10 }];
  const missions = new Missions(g);
  missions.active = 1;
  const p = { t: 'car', x: 1, z: -189 };
  missions._snap(p);
  check('a car point on a raised road takes its height', Math.abs(p.y - 5.9) < 0.01 && Math.abs(missions._height(p) - 8.9) < 0.01, `y ${p.y}`);
  const low = { t: 'car', x: 38, z: -188 };
  missions._snap(low);
  check('one on the ground stays there', low.y === 0 && missions._height(low) === 3);
  const v = missions._board('car', p, { x: 0, z: -300 }, false);
  check('its car is put on the deck', Math.abs(v.p.y - 5.9) < 0.01, `y ${v.p.y}`);
  missions._board('car', p, { x: 0, z: -300 }, false);
  check('and again when the mission is restarted', Math.abs(v.p.y - 5.9) < 0.01, `y ${v.p.y}`);
}
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
