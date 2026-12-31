// Car, boat and helicopter: arcade physics stepped at 1/120 s, entering/exiting and parked vehicles.
import * as THREE from 'three/webgpu';
import { heightAt } from './regions.js';
import {
  CAR, CAR_KINDS, CAR_SHAPES, carGeometry, signalGeometry, wheelGeometry, boatGeometry, BOAT_SEAT, heliGeometry, rotorGeometry, tailRotorGeometry, HELI, paintMaterial,
} from './body.js';
import { WATER_Y, groundReady, limitToWorld, playable } from './player.js';
import { kindOf } from './traffic.js';
import { CarFx } from './fx.js';
import { DriveThru } from './drivethru.js';

const H = 1 / 120;
// Where boats are moored ([longitude, latitude] or world metres) and where helicopters wait (world metres).
// Every one is checked on the real map and landmarks by tools/check_spawns.mjs: run it after moving one, or after
// building near one.
const ll = (lon, lat) => [(lon + 87.626) * 82873, (41.889 - lat) * 111080];
export const HARBOURS = [
  [200, 20], [1300, 500], [999, 707], ll(-87.611, 41.856), ll(-87.606, 41.839), ll(-87.576, 41.789), ll(-87.578, 41.783),
  ll(-87.636, 41.930), ll(-87.637, 41.944), ll(-87.640, 41.963), ll(-87.527, 41.716),
  ll(-87.653, 41.910), [-3539, -3705], ll(-87.694, 41.954), [-679, 3057], ll(-87.650, 41.848), ll(-87.680, 41.840), [6957, 17927],
];
export const PADS = [
  [450, 700], [746, 2777], [-848, -3965], [-6301, -1900], [-7550, 533], [1077, 10442],
  [-10262, 10648], // Midway: outside the airfield's fence
  [-23030, -9766], // O'Hare: open apron by Terminals 2 and 3
  [6235, 20939], [-2415, -6608],
];
export const START_PAD = [190, 76];
export const PAD_REACH = 24; // m
const CARS_NEAR = 7, LIMIT = 30;
export const BLINK = 0.72; // s for one flash and its pause
// auto-cancel: turned this far the signal's way (rad) with the wheel let go of this long (s)
const TURNED = 0.6, CENTRED = 0.45;
const wrap = (a) => a - Math.PI * 2 * Math.floor((a + Math.PI) / (Math.PI * 2));
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const damp = (k, dt) => 1 - Math.exp(-k * dt);
const COLORS = [0xd8432f, 0x2f6fd8, 0xf2b632, 0x2fa37a, 0xe8e4da, 0x5b4a9e, 0x333842];

// How a car drives, one row per type. Accelerations in m/s2 (accel: the pull of first gear), speeds in m/s; front
// and rear are the axles' distances from the middle. grip is the most the tyres give sideways on dry asphalt,
// inertia the yaw inertia per kg (m2), loose how readily power steps the tail out, soft how far the body leans,
// note the engine's pitch.
export const CAR_TYPES = {
  compact: { mass: 1150, accel: 8.3, top: 46, brake: 13.3, grip: 21.2, front: 1.3, rear: 1.3, inertia: 1.8, loose: 0.4, soft: 1.1, note: 1.12 },
  sedan: { mass: 1450, accel: 9.1, top: 53, brake: 13.9, grip: 22, front: 1.4, rear: 1.4, inertia: 2.2, loose: 0.48, soft: 1, note: 1 },
  suv: { mass: 2100, accel: 7.9, top: 47, brake: 12.1, grip: 18.2, front: 1.45, rear: 1.45, inertia: 2.8, loose: 0.4, soft: 1.5, note: 0.84 },
  taxi: { mass: 1700, accel: 8.6, top: 49, brake: 13, grip: 20.4, front: 1.45, rear: 1.45, inertia: 2.5, loose: 0.48, soft: 1.2, note: 0.93 },
  sports: { mass: 1350, accel: 10.9, top: 64, brake: 15.5, grip: 25.5, front: 1.4, rear: 1.4, inertia: 2.2, loose: 0.55, soft: 0.6, note: 1.28 },
};
/** A car's number in CAR_KINDS, from a number or a name; with neither, yellow is a taxi and the rest are sedans. */
export function kindNumber(kind, color) {
  const k = typeof kind === 'string' ? CAR_KINDS.findIndex((c) => c.name === kind) : kind;
  return CAR_KINDS[k] ? k : color === 0xf2c230 ? 4 : 0;
}
const typeOf = (v) => CAR_TYPES[CAR_KINDS[v.kind]?.name] ?? CAR_TYPES.sedan;
// what the ground does to a car, by the surface number of collision.js: share of the grip, and drag in m/s2
const SURF_GRIP = [1, 1, 0.6, 0.48, 0.7], SURF_DRAG = [0, 0, 2.2, 3.8, 1.5];
// the automatic box, as shares of the top speed where each gear ends and of the first gear's pull
const GEAR_TOP = [0.18, 0.31, 0.45, 0.61, 0.78, 1], GEAR_PULL = [1, 0.84, 0.7, 0.58, 0.47, 0.39];
const SHIFT = 0.18; // s with little pull while it changes
const CRUISE_MIN = 5; // m/s: cruise control holds nothing slower
const curve = (x) => 1 - 0.35 * (x - 0.6) * (x - 0.6); // pull across one gear
const PEAK = 0.11; // slip angle at which a tyre gives its most, rad
// share of that most at slip angle a: rises quickly, then falls only a little, so a slide can be caught
function tyre(a) {
  const t = Math.abs(a) / PEAK, f = t < 1 ? t * (2 - t) : Math.max(0.82, 1 - (t - 1) * 0.1);
  return a < 0 ? -f : f;
}

// hull circles covering the drawn body: [offset forward of the middle, offset to the right, radius]
const HULL = {
  car: { c: [[1.42, 0, 0.93], [0, 0, 0.93], [-1.42, 0, 0.93], [1.82, 0.5, 0.5], [1.82, -0.5, 0.5], [-1.82, 0.5, 0.5], [-1.82, -0.5, 0.5],
    [0.71, 0.47, 0.52], [0.71, -0.47, 0.52], [-0.71, 0.47, 0.52], [-0.71, -0.47, 0.52]], y0: 0.45, y1: 1.3 },
  boat: { c: [[2.65, 0, 0.6], [1.9, 0, 0.95], [0.95, 0, 1.2], [0.1, 0, 1.2], [-0.75, 0, 1.2], [-1.55, 0, 1.2], [-2.15, 0, 1.12]], y0: 0, y1: 2 },
  heli: { c: [[0.4, 0, 1.7], [-3.4, 0, 1.7]], y0: 0.25, y1: 2.9 },
};
// the car's circles stretched to each shape
const CAR_HULLS = CAR_KINDS.map((k) => HULL.car.c.map(([o, side, r]) => {
  const w = k.width / CAR.width;
  return [o * k.length / CAR.length, side * w, r * w];
}));
const hullOf = (v) => (v.type === 'car' ? CAR_HULLS[v.kind] : HULL[v.type].c);
const ROTOR = 4.72; // blades, clear of walls while they turn

// The drawn helicopter as line segments in its own frame (x right, y up, nose toward -z): [from, to] tested against
// walls, roofs and decks. Sloped roofs are triangles with no wall to push off, so lines are what finds them.
function heliSegments() {
  const out = [];
  const add = (a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], l = Math.hypot(dx, dy, dz);
    out.push(a[0], a[1], a[2], dx / l, dy / l, dz / l, l);
  };
  const top = HELI.rotorY, rim = (i, r, n) => [Math.sin(i / n * Math.PI * 2) * r, top, Math.cos(i / n * Math.PI * 2) * r];
  for (let i = 0; i < 12; i++) { add([0, top, 0], rim(i, ROTOR, 12)); add(rim(i, ROTOR, 12), rim(i + 1, ROTOR, 12)); }
  for (let i = 0; i < 8; i++) add(rim(i, 2.4, 8), rim(i + 1, 2.4, 8));
  // short upright ticks across the disk: a flat roof at blade height runs alongside every line above
  for (const [r, n] of [[ROTOR, 12], [3.5, 8], [2.2, 8], [1, 4]]) {
    for (let i = 0; i < n; i++) { const a = rim(i + 0.5, r, n); add([a[0], top - 0.25, a[2]], [a[0], top + 0.2, a[2]]); }
  }
  for (const x of [-1, 1]) {
    add([x, 0.07, -1.7], [x, 0.07, 1.5]); add([x, 1.45, -1.2], [x, 1.45, 1]);
    add([x, 0.07, -1.5], [x, top + 0.2, -1.5]); add([x, 0.07, 1.3], [x, top + 0.2, 1.3]);
  }
  for (const z of [-1.5, 0, 1.5]) add([-1, 0.2, z], [1, 0.2, z]);
  add([0, 1.15, -2.3], [0, 1.8, 5.1]); add([0, 2.35, -1.2], [0, 2.6, 4.85]); add([0, 0.6, -1.9], [0, 0.6, 1.5]);
  add([0, 0.6, -2.25], [0, top + 0.2, -2.25]); add([0, 0.6, 4.85], [0, top + 0.2, 4.85]);
  const t = HELI.tailY;
  add([HELI.tailX, t - 0.65, HELI.tailZ], [HELI.tailX, t + 0.65, HELI.tailZ]); add([HELI.tailX, t, HELI.tailZ - 0.65], [HELI.tailX, t, HELI.tailZ + 0.65]);
  return Float32Array.from(out);
}
let SEG = null;
// what the skids rest on: (right, back) places under the hull
const SKIDS = [0, 0, -1, -1.5, 1, -1.5, -1, 1.4, 1, 1.4, -1, 0, 1, 0, 0, -2];
// displacement turned by these angles when straight on is blocked, so it slides along a slanting wall
const SLIDE = [0.6, -0.6, 1.2, -1.2];
const euler = new THREE.Euler(0, 0, 0, 'YXZ'), quat = new THREE.Quaternion(), from = new THREE.Vector3(), along = new THREE.Vector3();

// ---------------------------------------------------------------- trunks and posts the city draws but collision leaves out
const tileKeys = new Map();
function scan(m, x0, z0, x, z, reach, radius, fn) {
  for (let o = 0; m && o < m.length; o += 16) {
    const dx = m[o + 12] + x0 - x;
    if (dx > reach || dx < -reach) continue;
    const dz = m[o + 14] + z0 - z;
    if (dz > reach || dz < -reach) continue;
    fn(x + dx, z + dz, radius || 0.22 * Math.hypot(m[o], m[o + 2]), m, o, !radius);
  }
}
/** fn(x, z, radius, matrices, offset, isTree) for every tree, lamp post and signal near (x, z). No allocation. */
export function forProps(city, x, z, reach, fn) {
  if (!city?.tiles) return;
  for (let tx = Math.floor((x - reach) / 512); tx <= Math.floor((x + reach) / 512); tx++) {
    for (let tz = Math.floor((z - reach) / 512); tz <= Math.floor((z + reach) / 512); tz++) {
      const n = tx * 100003 + tz;
      let key = tileKeys.get(n);
      if (!key) tileKeys.set(n, key = `${tx}_${tz}`);
      const t = city.tiles.get(key), p = t?.props;
      if (!p) continue;
      scan(p.trees?.m, t.x0, t.z0, x, z, reach, 0, fn);
      scan(p.lamps?.m, t.x0, t.z0, x, z, reach, 0.13, fn);
      scan(p.signals?.m, t.x0, t.z0, x, z, reach, 0.12, fn);
    }
  }
}

class Vehicle {
  constructor(type, x, y, z, yaw, color) {
    this.type = type;
    this.color = color;
    this.pos = new THREE.Vector3(x, y, z);
    this.vel = new THREE.Vector3();
    this.yaw = yaw;
    this.speed = 0;
    this.occupied = false;
    this.p = this.pos.clone();
    this.prev = this.pos.clone();
    this.pyaw = yaw; this.prevYaw = yaw;
    this.yawRate = 0; this.steer = 0; this.throttle = 0; this.drift = false;
    this.kind = 0; // cars: the number in CAR_KINDS
    this.driftK = 0; this.driftDir = 0; this.calm = 0; this.lastIn = 0; this.flickT = 0; // drifting: how far, which way
    this.ax = 0; this.ay = 0; this.pitchV = 0; this.rollV = 0; // filtered accelerations (forward, right), the body's springs
    this.slipF = 0; this.slipR = 0; this.braking = false; this.reversing = false;
    this.gear = 0; this.shiftT = 0; this.rpm = 0.2; this.lamps = 0;
    this.surf = 1; this.hand = false; this.skid = 0;
    this.cruise = 0; this.cruiseI = 0; this.cruiseVf = 0; this.cruiseJob = null; // the speed held, m/s; 0 is off
    this.signal = 0; // turn signals: -1 left, 1 right, 2 hazard lights
    this.heave = 0; this.heaveV = 0; // the body settling after a drop
    this.jolt = 0; this.hitSeq = 0; this.hitSpeed = 0; this.hitCool = 0; // knocks, for the camera and the sound
    this.grounded = true; this.awake = false; this.sink = 0;
    this.visY = 0; this.pitch = 0; this.roll = 0; this.leanP = 0; this.leanR = 0; this.spin = 0; this.rotorSpeed = 0; this.rotorA = 0;
    this.groundPitch = 0; this.groundRoll = 0; this.bumpT = 0;
    this.home = { x, y, z, yaw };
    this.parked = false;
    this.transient = false; this.anchor = null;
    this.group = null; this.body = null; this.wheels = null; this.merged = null; this.rotor = null; this.tail = null;
  }

  get mass() { return this.type === 'car' ? typeOf(this).mass : this.type === 'boat' ? 2500 : 2000; } // kg
}

export class Vehicles {
  constructor(game) {
    this.game = game;
    this.list = [];
    this.acc = 0; this.time = 0;
    this.auto = true;          // place parked vehicles around the player
    this.anchors = null; this.search = null; this.searchT = 0; this.edgeI = 0;
    this.free = { car: [], boat: [], heli: [] };
    this.lastUsed = null;
    this.current = null;
    this.heightAt = heightAt; // road surface of a graph edge, metres along it
    this.promptText = null;
    this.tmp = new THREE.Vector3();
    this.side = new THREE.Vector3();
    this.mats = new Map();
    this.geo = null;
    this.blinkT = 0; this.blinkOn = false; this.turned = 0; this.centred = 0; this.lastYaw = 0;
    this.blinkers = null; // [left, right] lamp meshes, on the driven car
    this.driveThru = new DriveThru(game);
    this._buildWake();
  }

  _geometry() {
    this.geo ??= {
      cars: [], wheel: wheelGeometry(), boat: boatGeometry(),
      heli: heliGeometry(), rotor: rotorGeometry(), tail: tailRotorGeometry(),
    };
    return this.geo;
  }

  // the meshes of one car shape, made when first wanted
  _carShape(kind) {
    return this._geometry().cars[kind] ??= { full: carGeometry({ kind }), body: carGeometry({ kind, wheels: false }), lit: [] };
  }

  // gives a car the shape of its kind: body, lamps and wheels
  _shape(v) {
    const g = this._carShape(v.kind), S = CAR_SHAPES[v.kind], k = S.R / CAR.wheelR;
    v.merged.geometry = g.full; v.body.children[0].geometry = g.body; v.lamps = 0;
    for (let i = 0; i < 4; i++) {
      const w = v.wheels[i];
      w.position.set(CAR.trackHalf * CAR_KINDS[v.kind].width / CAR.width * (i & 1 ? 1 : -1), S.R, S.axles[i >> 1]);
      w.scale.set(1, k, k);
    }
  }

  _material(color) {
    const key = new THREE.Color(color).getHex();
    let m = this.mats.get(key);
    if (!m) this.mats.set(key, m = paintMaterial({ color: key }));
    return m;
  }

  _buildWake() {
    const n = 40;
    const geo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicNodeMaterial({ color: 0xeaf6ff, transparent: true, opacity: 0.4, depthWrite: false });
    this.wake = new THREE.InstancedMesh(geo, mat, n);
    this.wake.frustumCulled = false; this.wake.visible = false;
    this.foam = Array.from({ length: n }, () => ({ t: 9, x: 0, z: 0, yaw: 0, s: 0 }));
    this.foamI = 0; this.foamT = 0;
    this.dummy = new THREE.Object3D();
    this.game.scene?.add(this.wake);
  }

  spawn(type, x, z, yaw = 0, color = COLORS[this.list.length % COLORS.length], kind) {
    let y = type === 'boat' ? WATER_Y : this.game.col?.floor(x, z, 2) ?? 0;
    if (y === -Infinity) y = 0;
    let v = this.free[type].pop();
    if (v) this._reuse(v, x, y, z, yaw, color);
    else {
      v = new Vehicle(type, x, y, z, yaw, color);
      this._build(v);
    }
    if (type === 'car') { v.kind = kindNumber(kind, color); this._shape(v); }
    this.list.push(v);
    return v;
  }

  // meshes are kept and reused, so driving across the city does not churn GPU objects
  _reuse(v, x, y, z, yaw, color) {
    const { group, body, wheels, merged, rotor, tail } = v;
    if (v.type === 'car') this._lamps(v, 0);
    Object.assign(v, new Vehicle(v.type, x, y, z, yaw, color), { group, body, wheels, merged, rotor, tail });
    const mat = this._material(color);
    group.traverse((o) => { if (o.isMesh) o.material = mat; });
    body.rotation.set(0, 0, 0); body.position.y = 0;
    this._detailed(v, false);
    group.position.set(x, y, z); group.rotation.set(0, yaw, 0); group.visible = true;
    this.game.scene?.add(group);
  }

  release(v) {
    const i = this.list.indexOf(v);
    if (i < 0 || v === this.current) return;
    this.list.splice(i, 1);
    this.game.scene?.remove(v.group);
    if (this.lastUsed === v) this.lastUsed = null;
    this.free[v.type].push(v);
  }

  // leave the current vehicle where it is, without looking for an exit spot (fast travel)
  abandon() {
    const v = this.current;
    if (!v) return;
    this._signalsOff(v);
    v.occupied = false; v.throttle = 0; v.drift = false; v.steer = 0; v.cruise = 0;
    this.current = null;
  }

  _build(v) {
    const g = this._geometry(), mat = this._material(v.color);
    const group = new THREE.Group(), body = new THREE.Group();
    group.add(body);
    const mesh = (geo, parent) => {
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = true; m.receiveShadow = true;
      parent.add(m);
      return m;
    };
    if (v.type === 'car') {
      const shape = this._carShape(0); // _shape() then gives it its own
      v.merged = mesh(shape.full, group); // parked: a single draw
      mesh(shape.body, body);
      body.visible = false;
      v.wheels = [];
      for (let i = 0; i < 4; i++) {
        const w = mesh(g.wheel, group);
        w.rotation.order = 'YXZ';
        w.visible = false;
        v.wheels.push(w);
      }
    } else if (v.type === 'boat') mesh(g.boat, body);
    else {
      mesh(g.heli, body);
      v.rotor = mesh(g.rotor, body); v.rotor.position.y = HELI.rotorY;
      v.tail = mesh(g.tail, body); v.tail.position.set(HELI.tailX, HELI.tailY, HELI.tailZ);
    }
    group.rotation.order = 'YXZ';
    group.position.copy(v.pos); group.rotation.y = v.yaw;
    v.group = group; v.body = body;
    this.game.scene?.add(group);
  }

  _detailed(v, on) {
    if (v.type !== 'car') return;
    v.merged.visible = !on; v.body.visible = on;
    for (const w of v.wheels) w.visible = on;
  }

  nearest(pos, r = 6) {
    let best = null, bd = r;
    for (const v of this.list) {
      if (v.sink > 0 || Math.abs(v.pos.y - pos.y) > (v.type === 'boat' ? 7.5 : 3)) continue;
      let d = Math.hypot(v.pos.x - pos.x, v.pos.z - pos.z);
      if (v.type === 'car') {
        const fx = -Math.sin(v.yaw), fz = -Math.cos(v.yaw);
        const t = clamp((pos.x - v.pos.x) * fx + (pos.z - v.pos.z) * fz, -1.5, 1.5);
        d = Math.hypot(v.pos.x + fx * t - pos.x, v.pos.z + fz * t - pos.z);
      }
      // bigger things can be boarded from further away
      d -= v.type === 'boat' ? 3.5 : v.type === 'heli' ? 1.5 : 0;
      if (d < bd) { bd = d; best = v; }
    }
    return best;
  }

  enter(v) {
    const player = this.game.player;
    if (!player || !v || this.current) return false;
    this.current = v;
    this.lastUsed = v;
    v.occupied = true; v.awake = true; v.steer = 0; v.cruise = 0;
    v.p.copy(v.pos); v.prev.copy(v.pos); v.pyaw = v.prevYaw = v.yaw;
    v.driftK = v.driftDir = v.lastIn = v.flickT = v.gear = v.shiftT = 0;
    v.signal = 0;
    this._detailed(v, true);
    player.enterVehicle(v);
    player.root.visible = v.type === 'boat';
    return true;
  }

  // a free standing spot next to the vehicle, or null
  _exitSpot(v, lx, lz) {
    const col = this.game.col, q = this.side;
    const c = Math.cos(v.yaw), s = Math.sin(v.yaw);
    const x = v.p.x + lx * c + lz * s, z = v.p.z - lx * s + lz * c;
    if (!col) return q.set(x, v.p.y, z);
    const y = col.floor(x, z, v.p.y + 1.1);
    if (!(y > v.p.y - 1.6)) return null;
    q.set(x, y, z);
    if (col.push(q, 0.4, y + 0.45, y + 1.75)) return null;
    // nothing thin between the seat and the spot
    const dx = x - v.p.x, dz = z - v.p.z, d = Math.hypot(dx, dz), oy = Math.max(v.p.y, y) + 1;
    if (d > 0.1 && col.ray(v.p.x, oy, v.p.z, dx / d, 0, dz / d, d) < d - 0.05) return null;
    return q.set(x, y, z);
  }

  exit(forceSwim = false) {
    const v = this.current, player = this.game.player, col = this.game.col;
    if (!v || !player) return false;
    let spot = null, swim = forceSwim, inPlace = false;
    if (!swim) {
      if (v.type === 'boat') {
        // dry land within reach, unless we are under a bridge
        const under = col && col.ray(v.p.x, v.p.y + 1.6, v.p.z, 0, 1, 0, 8) < 8;
        if (col && !under) {
          for (let r = 2; r <= 7 && !spot; r += 0.8) {
            for (let i = 0; i < 16 && !spot; i++) {
              const a = i / 16 * Math.PI * 2, x = v.p.x + Math.cos(a) * r, z = v.p.z + Math.sin(a) * r;
              const y = col.floor(x, z, 1.2);
              if (!(y > WATER_Y + 1)) continue;
              this.side.set(x, y, z);
              if (!col.push(this.side, 0.45, y + 0.45, y + 1.75)) spot = this.side.set(x, y, z);
            }
          }
        }
        if (col && under) spot = this._bankSpot(v);
        swim = !spot;
      } else if (v.type === 'heli' && !v.grounded) inPlace = true;
      else {
        const side = v.type === 'heli' ? 1.9 : CAR_KINDS[v.kind].width / 2 + 0.62; // by the door
        spot = this._exitSpot(v, -side, -0.2) ?? this._exitSpot(v, side, -0.2) ?? this._exitSpot(v, 0, 3.2) ?? this._exitSpot(v, 0, -3.2);
        for (let r = 2.4; r <= 9 && !spot; r += 0.8) {
          for (let i = 0; i < 16 && !spot; i++) {
            const a = i / 16 * Math.PI * 2;
            spot = this._exitSpot(v, Math.cos(a) * r, Math.sin(a) * r);
          }
        }
        if (!spot) { spot = this.side.copy(v.p); spot.y += 1.5; } // on the roof, never in a wall
      }
    }
    const vx = v.vel.x * 0.6, vz = v.vel.z * 0.6;
    if (swim) {
      const c = Math.cos(v.yaw), s = Math.sin(v.yaw), side = v.type === 'boat' ? 1.7 : 0;
      this.tmp.set(v.p.x - c * side, WATER_Y - 1.2, v.p.z + s * side);
      col?.push(this.tmp, 0.4, -6, -3.5);
      player.leaveVehicle(this.tmp.x, WATER_Y - 1.2, this.tmp.z, 0, 0, 0, v.yaw);
      player.state = 'swim';
    } else if (inPlace) {
      player.leaveVehicle(v.p.x, v.p.y + 0.3, v.p.z, vx, v.vel.y, vz, v.yaw);
    } else {
      player.leaveVehicle(spot.x, spot.y, spot.z, Math.abs(v.speed) > 6 ? vx : 0, 0, Math.abs(v.speed) > 6 ? vz : 0, v.yaw);
    }
    this._signalsOff(v);
    v.occupied = false; v.throttle = 0; v.drift = false; v.steer = 0;
    this.current = null;
    return true;
  }

  // under a bridge the deck is everywhere overhead: the bank is what lies beyond the river wall
  _bankSpot(v) {
    const col = this.game.col, q = this.side;
    for (let r = 2; r <= 14; r += 0.8) {
      for (let i = 0; i < 24; i++) {
        const a = i / 24 * Math.PI * 2, dx = Math.cos(a), dz = Math.sin(a), x = v.p.x + dx * r, z = v.p.z + dz * r;
        if (col.ray(v.p.x, -3.8, v.p.z, dx, 0, dz, r) > r - 0.2) continue;
        const y = col.floor(x, z, 1.2);
        if (!(y > WATER_Y + 1)) continue;
        q.set(x, y, z);
        if (!col.push(q, 0.45, y + 0.45, y + 1.75)) return q.set(x, y, z);
      }
    }
    return null;
  }

  _prompt(text) {
    if (text === this.promptText) return;
    this.promptText = text;
    this.game.hud?.prompt(text);
  }

  _interact() {
    const g = this.game, player = g.player, input = g.input;
    if (this.current) {
      this._prompt(null);
      if (input?.hit('KeyF')) this.exit();
      else if (input?.hit('KeyR')) this.reset(this.current);
      else if (input?.hit('KeyH') && this.current.type === 'car') g.audio?.honk?.(this.current.pos.x, this.current.pos.z);
      else if (input?.hit('KeyC') && this.current.type === 'car' && !g.hud?.full) this._cruiseKey(this.current); // on the big map C centres it
      else if (this.current?.type === 'car' && !g.hud?.full) {
        if (input?.hit('KeyZ')) this._signal(this.current, -1);
        else if (input?.hit('KeyX')) this._signal(this.current, 1);
        else if (input?.hit('KeyG')) this._signal(this.current, 2);
      }
      return;
    }
    if (player.mode !== 'foot') return;
    const near = player.sitting ? null : this.nearest(player.pos, 2.6);
    this._prompt(near ? (near.type === 'car' ? 'F  drive' : near.type === 'boat' ? 'F  board boat' : 'F  fly') : null);
    if (!input?.hit('KeyF')) return;
    if (g.interact?.(player)) return;
    if (player.sitting || player.state === 'knocked' || player.state === 'mantle') return;
    if (near) { this.enter(near); return; }
    const t = g.traffic?.takeNearest?.(player.pos, 4);
    if (t) {
      const v = this.spawn('car', t.x, t.z, t.yaw, t.color, t.kind);
      v.transient = true;
      this.enter(v);
    }
  }

  // a signal's own key turns it off again
  _signal(v, which) {
    v.signal = v.signal === which ? 0 : which;
    this.blinkT = 0; this.blinkOn = false; this.turned = this.centred = 0; this.lastYaw = v.pyaw;
    if (!v.signal) { this._light(v, false); this.game.audio?.tone?.(1100, 0.02, 0.05, 0, 'square'); }
  }

  _signalsOff(v) {
    if (!v.signal) return;
    v.signal = 0;
    this._light(v, false);
  }

  _light(v, on) {
    this.blinkOn = on;
    if (on && v.type === 'car') {
      const g = this._carShape(v.kind);
      g.signals ??= [signalGeometry(v.kind, -1), signalGeometry(v.kind, 1)];
      this.blinkers ??= g.signals.map((geo) => new THREE.Mesh(geo, this._material(0xffffff)));
      for (let i = 0; i < 2; i++) {
        const m = this.blinkers[i];
        if (m.geometry !== g.signals[i]) m.geometry = g.signals[i];
        if (m.parent !== v.body) v.body.add(m);
      }
    }
    if (!this.blinkers) return;
    this.blinkers[0].visible = on && (v.signal === -1 || v.signal === 2);
    this.blinkers[1].visible = on && (v.signal === 1 || v.signal === 2);
  }

  // flashes and clicks, and puts a turn signal out once the turn is made
  _blink(v, dt) {
    if (!v.signal) return;
    if (v.signal !== 2) {
      // a right turn lowers the heading
      const d = -wrap(v.pyaw - this.lastYaw) * v.signal;
      this.lastYaw = v.pyaw;
      if (v.vel.x * -Math.sin(v.pyaw) + v.vel.z * -Math.cos(v.pyaw) > 1) this.turned = Math.max(-TURNED, this.turned + d);
      this.centred = Math.abs(v.steer) < 0.15 ? this.centred + dt : 0;
      if (this.turned >= TURNED && this.centred >= CENTRED) { this._signalsOff(v); return; }
    }
    const on = this.blinkT < BLINK / 2;
    this.blinkT = (this.blinkT + dt) % BLINK;
    if (on === this.blinkOn) return;
    this._light(v, on);
    this.game.audio?.tone?.(on ? 1700 : 1150, 0.022, 0.06, 0, 'square');
  }

  reset(v) {
    this._cruiseOff(v);
    const col = this.game.col;
    if (v.type === 'car') {
      const s = this._roadSpot(v.p.x, v.p.z, v.p.y);
      if (s) {
        const y = col?.floor(s.x, s.z, s.y + 1) ?? s.y;
        v.p.set(s.x, y > -Infinity ? y : s.y, s.z); v.pyaw = s.yaw;
      }
      else { v.p.set(v.home.x, v.home.y, v.home.z); v.pyaw = v.home.yaw; }
    } else if (v.type === 'boat') {
      const s = this._findWater(v.p.x, v.p.z, 200);
      if (s) { v.p.set(s.x, WATER_Y, s.z); v.pyaw = s.yaw; }
      else { v.p.set(v.home.x, v.home.y, v.home.z); v.pyaw = v.home.yaw; }
    } else v.p.y += 6;
    v.vel.set(0, 0, 0); v.yawRate = 0; v.sink = 0; v.ax = v.ay = v.driftK = 0; v.drift = false; v.grounded = v.type !== 'heli';
    v.crumbs = v.back = v.stall = 0;
    v.prev.copy(v.p); v.pos.copy(v.p); v.prevYaw = v.yaw = v.pyaw; v.visY = 0; v.awake = true;
  }

  /* ---------------------------------------------------------------- finding spots */

  // the nearest road; with y, the nearest on that level (another level only if there is none)
  _roadSpot(x, z, y) {
    const graph = this.game.city?.graph;
    if (!graph?.edges) return null;
    let best = null, bd = 1e9;
    for (const e of graph.edges) {
      if (!e) continue; // freed slot
      const p = e.pts;
      for (let i = 0, along = 0; i + 3 < p.length; i += 2) {
        const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1], l2 = dx * dx + dz * dz, l = Math.sqrt(l2), from = along;
        along += l;
        if (l2 < 1) continue;
        const t = clamp(((x - p[i]) * dx + (z - p[i + 1]) * dz) / l2, 0, 1);
        const qx = p[i] + dx * t, qz = p[i + 1] + dz * t;
        let d = (qx - x) ** 2 + (qz - z) ** 2;
        if (d >= bd) continue;
        const h = e.lv ? this.heightAt(e, from + t * l) : 0;
        if (y !== undefined && Math.abs(h - y) > 3) d += 1e8;
        if (d < bd) { bd = d; best = { x: qx, y: h, z: qz, yaw: Math.atan2(-dx, -dz) }; }
      }
    }
    return best;
  }

  // Nothing to stand on near the surface, and whatever is higher up is a bridge (it has an underside), not land.
  _isWater(x, z) {
    const col = this.game.col;
    if (!col || col.floor(x, z, -2) >= WATER_Y) return false;
    return !(col.floor(x, z, 1.5) > -Infinity) || col.ray(x, -3, z, 0, 1, 0, 2.6) < 2.6;
  }

  _boatFits(x, z, yaw) {
    const h = HULL.boat, q = this.tmp, fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    for (const [o, side, r] of h.c) {
      q.set(x + fx * o - fz * side, WATER_Y, z + fz * o + fx * side);
      if (!this._isWater(q.x, q.z) || this.game.col.push(q, r + 0.2, -5, -3)) return false;
    }
    return true;
  }

  // dry ground a person can stand on, within reach of F from a boat moored here
  _bankNear(x, z) {
    const col = this.game.col, q = this.tmp;
    for (let r = 1.6; r <= 5.6; r += 0.8) {
      for (let i = 0; i < 16; i++) {
        const a = i / 16 * Math.PI * 2;
        q.set(x + Math.cos(a) * r, 0, z + Math.sin(a) * r);
        const y = col.floor(q.x, q.z, 2.4);
        if (y > WATER_Y + 1 && !col.push(q, 0.35, y + 0.45, y + 1.75)) return true;
      }
    }
    return false;
  }

  // one candidate for a mooring or a pad; null if it will not do
  _trySpot(type, x, z) {
    const col = this.game.col, q = this.tmp;
    if (!groundReady(this.game, x, z) || !playable(this.game.city, x, z)) return null;
    for (let i = 0; i < this.list.length; i++) if (Math.hypot(this.list[i].pos.x - x, this.list[i].pos.z - z) < 10) return null;
    const me = this.game.player?.pos;
    if (me && Math.hypot(me.x - x, me.z - z) < 14) return null;
    if (type === 'boat') {
      if (!this._isWater(x, z)) return null;
      for (let j = 0; j < 8; j++) {
        const yaw = Math.PI / 2 - j * Math.PI / 8;
        if (this._boatFits(x, z, yaw)) return this._bankNear(x, z) ? { x, z, yaw } : null;
      }
      return null;
    }
    const y = col.floor(x, z, 1), radius = 4.5;
    if (!(y > -0.5)) return null;
    q.set(x, y, z);
    if (col.push(q, radius, y + 0.5, y + 3) || col.ray(x, y + 0.5, z, 0, 1, 0, 700) < 700) return null;
    for (let j = 0; j < 8; j++) {
      if (!(Math.abs(col.floor(x + Math.cos(j * 0.785) * radius, z + Math.sin(j * 0.785) * radius, y + 0.6) - y) < 0.3)) return null;
    }
    return { x, z, yaw: 0 };
  }

  // spiral outwards a bounded number of candidates per call; returns a spot, null (give up) or undefined (more to do)
  _spiral(s, budget) {
    while (budget-- > 0) {
      const n = Math.max(1, Math.round(s.r * 1.2 / 4) * 4);
      if (s.i >= n) { s.i = 0; s.r += 4; if (s.r > s.max) return null; continue; }
      const a = s.i++ / n * Math.PI * 2;
      const spot = this._trySpot(s.type, s.x + Math.cos(a) * s.r, s.z + Math.sin(a) * s.r);
      if (spot) return spot;
    }
    return undefined;
  }

  _findWater(cx, cz, max) {
    if (!this.game.col || !groundReady(this.game, cx, cz)) return null;
    return this._spiral({ type: 'boat', x: cx, z: cz, r: 0, i: 0, max }, 4000) ?? null;
  }

  _anchors() {
    const a = [];
    const add = (type, x, z, n) => a.push({ type, x, z, n, wait: 0 });
    for (const [x, z] of HARBOURS) add('boat', x, z, x === 200 && z === 20 ? 2 : 1);
    for (const [x, z] of PADS) add('heli', x, z, 1);
    add('heli', START_PAD[0], START_PAD[1], 1); // one near where the game starts
    return a;
  }

  _count(anchor) {
    let n = 0;
    for (let i = 0; i < this.list.length; i++) if (this.list[i].anchor === anchor) n++;
    return n;
  }

  // boats and helicopters at their anchors
  _moorings(dt) {
    const me = this.game.player.pos, s = this.search;
    if (s) {
      const spot = this._spiral(s, 40);
      if (spot === undefined) return;
      this.search = null;
      if (spot) {
        const v = this.spawn(s.type, spot.x, spot.z, spot.yaw, s.type === 'heli' ? 0xd8432f : COLORS[this.list.length % COLORS.length]);
        v.parked = v.transient = true; v.anchor = s.anchor;
      } else s.anchor.wait = this.time + 20;
      return;
    }
    this.searchT -= dt;
    if (this.searchT > 0) return;
    this.searchT = 0.5;
    for (let i = 0; i < this.anchors.length; i++) {
      const a = this.anchors[i];
      if (a.wait > this.time || Math.hypot(a.x - me.x, a.z - me.z) > 600 || !groundReady(this.game, a.x, a.z) || this._count(a) >= a.n) continue;
      // a pad is a place checked by tools/check_spawns.mjs: a helicopter does not go looking far from it (into a garage, say)
      this.search = { type: a.type, anchor: a, x: a.x, z: a.z, r: 0, i: 0, max: a.type === 'heli' ? PAD_REACH : 160 };
      return;
    }
  }

  // Cars parked along the side streets around the player, taken from whatever roads are loaded: mid-block, at the
  // kerb, and only where the street leaves the moving traffic its lane.
  _parkCars() {
    const edges = this.game.city?.graph?.edges, col = this.game.col, me = this.game.player.pos, traffic = this.game.traffic;
    if (!edges?.length || !col) return;
    let have = 0;
    for (let i = 0; i < this.list.length; i++) {
      const v = this.list[i];
      if (v.transient && v.type === 'car' && Math.hypot(v.pos.x - me.x, v.pos.z - me.z) < 260) have++;
    }
    if (have >= CARS_NEAR) return;
    for (let k = 0; k < 600; k++) {
      if (this.edgeI >= edges.length) { this.edgeI = 0; return; }
      const id = this.edgeI++, e = edges[id];
      // 10 m clear of both ends; residential streets wide enough for it are lined by traffic.js itself
      if (!e || e.lv || e.cls < 4 || (traffic?.parked && (e.cls === 5 || e.cls === 6) && e.w >= 8)) continue;
      const p = e.pts;
      if (Math.abs(p[0] - me.x) > 200 + (e.len ?? 400) || Math.abs(p[1] - me.z) > 200 + (e.len ?? 400)) continue;
      let len = 0;
      for (let i = 0; i + 3 < p.length; i += 2) len += Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]);
      if (!(len >= 25)) continue;
      let i = 0, s = len / 2;
      for (; i + 5 < p.length; i += 2) {
        const l = Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]);
        if (s <= l) break;
        s -= l;
      }
      const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1], l = Math.hypot(dx, dz);
      if (!(l > 0.5)) continue;
      const mx = p[i] + dx / l * s, mz = p[i + 1] + dz / l * s, d = Math.hypot(mx - me.x, mz - me.z);
      if (d > 200 || d < 9) continue;
      // the same streets have cars every time you come back
      if (((Math.imul(Math.round(mx), 73856093) ^ Math.imul(Math.round(mz), 19349663)) >>> 4) % 3 === 0 && d > 60) continue;
      const w = e.w || 9, off = w / 2 - 1.1;
      const lane = traffic?.laneOffset ? traffic.laneOffset(id * 2, traffic.lanes(id * 2) - 1) : e.oneway ? (w >= 9 ? w / 4 : 0) : w >= 13 ? w * 0.375 : w / 4;
      if (off - 0.93 < lane + 0.9) continue;
      if (this._park(mx - dz / l * off, mz + dx / l * off, Math.atan2(-dx, -dz), e)) return;
    }
  }

  // whether another road's surface reaches (x, z): a junction mouth
  _inOtherRoad(x, z, own) {
    const edges = this.game.city.graph.edges;
    for (let n = 0; n < edges.length; n++) {
      const e = edges[n];
      if (!e || e === own || e.lv) continue;
      const p = e.pts, far = (e.len ?? 500) + 20;
      if (Math.abs(p[0] - x) > far || Math.abs(p[1] - z) > far) continue;
      for (let i = 0; i + 3 < p.length; i += 2) {
        const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1], t = clamp(((x - p[i]) * dx + (z - p[i + 1]) * dz) / (dx * dx + dz * dz || 1), 0, 1);
        if (Math.hypot(x - p[i] - dx * t, z - p[i + 1] - dz * t) < e.w / 2 + 0.05) return true;
      }
    }
    return false;
  }

  _park(x, z, yaw, edge) {
    const col = this.game.col;
    if (!groundReady(this.game, x, z) || !playable(this.game.city, x, z)) return false;
    for (let i = 0; i < this.list.length; i++) if (Math.hypot(this.list[i].pos.x - x, this.list[i].pos.z - z) < 20) return false;
    const y = col.floor(x, z, 1);
    if (!(y > -0.5) || y > 0.05) return false;
    if (this.game.train?.crossings?.at(x, z, 4)) return false; // not beside the tracks
    if (this.game.city.shops?.mouth(x, z)) return false; // nor across a drive-through
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    // the same mix as the cars in traffic, and the same car at a place every time
    const kind = kindOf(((Math.imul(Math.round(x), 73856093) ^ Math.imul(Math.round(z), 19349663)) >>> 8 & 1023) / 1024, x, z);
    for (const [o, side, r] of CAR_HULLS[kind]) {
      this.tmp.set(x + fx * o - fz * side, y, z + fz * o + fx * side);
      if (col.push(this.tmp, r + 0.05, y + 0.5, y + 1.3)) return false;
    }
    // every corner on the roadway, none of them in a crossing road
    for (let k = 0; k < 6; k++) {
      const along = k < 2 ? 2.3 : k < 4 ? -2.3 : 0, side = k & 1 ? 0.97 : -0.97;
      const px = x + fx * along - fz * side, pz = z + fz * along + fx * side;
      if (col.floor(px, pz, 0.6) > 0.05 || (edge && this._inOtherRoad(px, pz, edge))) return false;
    }
    this.parkX = x; this.parkZ = z; this.parkFx = fx; this.parkFz = fz; this.parkHit = false;
    forProps(this.game.city, x, z, 3, this._parkProp ??= (px, pz, r, m, o) => {
      if (m && m[o + 13] > 3) return; // on a deck overhead
      const dx = px - this.parkX, dz = pz - this.parkZ;
      if (Math.abs(dx * this.parkFx + dz * this.parkFz) < 2.35 + r && Math.abs(dz * this.parkFx - dx * this.parkFz) < 1.05 + r) this.parkHit = true;
    });
    if (this.parkHit) return false;
    const color = kind === 4 ? 0xf2c230 : COLORS[(Math.abs(Math.round(x + z))) % COLORS.length];
    const v = this.spawn('car', x, z, yaw, color, kind);
    v.parked = v.transient = true;
    return true;
  }

  // vehicles far behind go back to the pool; the one you used last stays where you left it
  _recycle() {
    const me = this.game.player.pos;
    let far = null, fd = 0;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const v = this.list[i];
      if (!v.transient || v === this.current) continue;
      const d = Math.hypot(v.pos.x - me.x, v.pos.z - me.z);
      const keep = v === this.lastUsed ? 2500 : v.type === 'car' ? 320 : 900;
      if (d > keep) this.release(v);
      else if (v !== this.lastUsed && d > fd) { fd = d; far = v; }
    }
    if (this.list.length > LIMIT && far) this.release(far);
  }

  _stream(dt) {
    if (!this.anchors) this.anchors = this._anchors();
    this._recycle();
    this._moorings(dt);
    this._parkCars();
  }

  /* ---------------------------------------------------------------- physics */

  update(dt) {
    const g = this.game, player = g.player, input = g.input;
    this.time += dt;
    if (player && this.auto && !player.traveling) this._stream(dt);
    if (player && !player.traveling) this._interact();

    this.acc += dt;
    while (this.acc >= H - 1e-9) {
      for (let i = 0; i < this.list.length; i++) {
        const v = this.list[i];
        if (!v.awake) continue;
        v.prev.copy(v.p); v.prevYaw = v.pyaw;
        this._step(v, H, v === this.current && !player?.traveling ? input : null);
      }
      this.acc -= H;
    }
    const a = clamp(this.acc / H, 0, 1);
    for (let i = 0; i < this.list.length; i++) this._present(this.list[i], a, dt);
    this._updateWake(dt);

    const v = this.current;
    if (v && !player?.traveling) this._blink(v, dt);
    this.driveThru.update(player?.traveling ? null : v);
    this.fx ??= new CarFx(g.scene);
    const skid = this.fx.update(dt, v && !player?.traveling ? v : null);
    if (v) { v.skid = skid; v.jolt *= Math.exp(-7 * dt); v.hitCool -= dt; }
    if (v && player) {
      player.pos.copy(v.pos); player.vel.copy(v.vel); player.yaw = v.yaw; player.speed = v.speed;
      player.focus.set(v.pos.x, v.pos.y + v.visY, v.pos.z);
      // keep the walking simulation alongside, so anything reading it stays right
      player.p.copy(v.pos); player.prev.copy(v.pos); player.last.copy(v.pos);
      if (v.type === 'boat') {
        const s = Math.sin(v.yaw), c = Math.cos(v.yaw), o = BOAT_SEAT;
        const lx = 0.48, lz = o[2] + 0.1;
        player.root.position.set(v.pos.x + lx * c + lz * s, v.group.position.y + o[1], v.pos.z - lx * s + lz * c);
        player.root.rotation.set(v.pitch, v.yaw, v.roll, 'YXZ');
      }
      if (v.sink > 0 && v.p.y < WATER_Y - 0.5) this.exit(true);
    }
  }

  _present(v, a, dt) {
    if (v.awake) {
      v.pos.lerpVectors(v.prev, v.p, a);
      v.yaw = wrap(v.prevYaw + wrap(v.pyaw - v.prevYaw) * a);
      v.speed = Math.hypot(v.vel.x, v.vel.z);
    }
    const g = v.group;
    const cam = this.game.camera;
    if (cam && !v.occupied) {
      g.visible = (v.pos.x - cam.position.x) ** 2 + (v.pos.z - cam.position.z) ** 2 < 700 * 700;
      if (!g.visible) return;
    }
    v.visY *= Math.exp(-14 * dt);
    let y = v.pos.y + v.visY, pitch = 0, roll = 0;
    if (v.type === 'car') {
      const vf = v.vel.x * -Math.sin(v.yaw) + v.vel.z * -Math.cos(v.yaw);
      v.pitch += (v.groundPitch - v.pitch) * damp(v.grounded ? 16 + v.speed * 0.5 : 2, dt); // quicker at speed, where slopes change sooner
      v.roll += (v.groundRoll - v.roll) * damp(v.grounded ? 16 : 2, dt);
      pitch = v.pitch; roll = v.roll;
      if (v.occupied || v.awake) {
        v.body.rotation.set(v.leanP, 0, -v.leanR);
        v.body.position.y = v.heave;
        this._lamps(v, v.occupied ? (v.braking || (this.game.input?.down('Space') && v.speed > 0.5) ? 1 : 0) | (v.reversing ? 2 : 0) : 0);
        v.spin -= vf * dt / CAR_SHAPES[v.kind].R;
        for (let i = 0; i < 4; i++) {
          const w = v.wheels[i];
          w.rotation.set(v.spin % (Math.PI * 2), i < 2 ? -v.steer * 0.5 / (1 + Math.abs(vf) * 0.04) : 0, 0);
        }
      }
    } else if (v.type === 'boat') {
      const s = v.speed, t = this.time + v.home.x;
      if (v.sink <= 0) y += Math.sin(t * 1.7) * 0.06 + Math.min(s * 0.008, 0.16);
      v.pitch += (clamp(s * 0.012, 0, 0.13) * (s > 14 ? 14 / s : 1) - v.pitch) * damp(3, dt);
      v.roll += (clamp(v.yawRate * s * 0.012, -0.22, 0.22) - v.roll) * damp(4, dt);
      pitch = v.pitch + Math.sin(t * 1.3) * 0.012;
      roll = v.roll + Math.sin(t * 1.1) * 0.02;
    } else {
      const fx = -Math.sin(v.yaw), fz = -Math.cos(v.yaw);
      const vf = v.vel.x * fx + v.vel.z * fz, vr = v.vel.x * -fz + v.vel.z * fx;
      const air = v.grounded ? 0 : 1, pitch0 = v.pitch, roll0 = v.roll;
      v.pitch += (air * clamp(-vf * 0.004 - v.throttle * 0.17, -0.32, 0.3) - v.pitch) * damp(4, dt);
      v.roll += (air * clamp(-vr * 0.012 + v.yawRate * vf * 0.004, -0.35, 0.35) - v.roll) * damp(4, dt);
      // no tilting a blade or the tail into something: keep the last tilt that was clear
      const hits = v.occupied || v.awake ? this._heliHits(v.p.x, v.p.y, v.p.z, v.pyaw, v.pitch, v.roll, 99) : 0;
      if (hits && hits > this._heliHits(v.p.x, v.p.y, v.p.z, v.pyaw, pitch0, roll0, 99)) { v.pitch = pitch0; v.roll = roll0; }
      pitch = v.pitch; roll = v.roll;
      v.rotorSpeed += ((v.occupied ? 26 : v.grounded ? 0 : 20) - v.rotorSpeed) * damp(0.9, dt);
      v.rotorA = (v.rotorA + v.rotorSpeed * dt) % (Math.PI * 2);
      v.rotor.rotation.y = v.rotorA;
      v.tail.rotation.x = (v.rotorA * 3) % (Math.PI * 2);
    }
    g.position.set(v.pos.x, y, v.pos.z);
    g.rotation.set(pitch, v.yaw, roll);
  }

  _step(v, h, input) {
    // the map has not arrived under it: hold it exactly where it is
    if (!groundReady(this.game, v.p.x, v.p.z)) { v.vel.set(0, 0, 0); v.yawRate = 0; return; }
    if (limitToWorld(this.game, v.p, v.vel, 0.9) === 1 && v === this.current) this.game.player?.edge();
    if (v.type === 'car') this._car(v, h, input);
    else if (v.type === 'boat') this._boat(v, h, input);
    else this._heli(v, h, input);
    if (v.p.y < -30) this.reset(v);
    // go to sleep once nobody is in it and nothing moves
    if (!v.occupied && v.grounded && v.sink <= 0 && v.vel.x ** 2 + v.vel.z ** 2 < 0.02 && (v.type !== 'heli' || v.rotorSpeed < 1)) {
      if (v.type === 'car') { this._lamps(v, 0); v.rpm = 0.2; v.gear = 0; v.heave = v.heaveV = v.jolt = v.leanP = v.leanR = v.pitchV = v.rollV = v.ax = v.ay = v.driftK = 0; v.body.rotation.set(0, 0, 0); v.body.position.y = 0; }
      v.vel.set(0, 0, 0); v.awake = false; v.prev.copy(v.p); v.pos.copy(v.p); v.speed = 0; v.yawRate = 0;
      this._detailed(v, false);
    }
  }

  // Multi circle hull against walls, trunks and posts. Removes velocity into the wall with a little bounce.
  _hull(v, bounce, y0, y1) {
    const col = this.game.col, h = hullOf(v), q = this.tmp;
    for (let it = 0; it < 3; it++) {
      let any = false;
      for (let i = 0; i < h.length; i++) {
        const o = h[i][0], side = h[i][1], fx = -Math.sin(v.pyaw), fz = -Math.cos(v.pyaw);
        const rx = fx * o - fz * side, rz = fz * o + fx * side, cx = v.p.x + rx, cz = v.p.z + rz;
        q.set(cx, v.p.y, cz);
        const hit = col ? col.push(q, h[i][2], y0, y1) : false;
        if (!hit) continue;
        const dx = q.x - cx, dz = q.z - cz, l = Math.hypot(dx, dz);
        if (l < 1e-5) continue;
        any = true;
        v.p.x += dx; v.p.z += dz;
        this._impact(v, dx / l, dz / l, rx, rz, bounce);
      }
      if (!any) break;
    }
    if (v.type !== 'car') return;
    this.propV = v; this.propBounce = bounce;
    forProps(this.game.city, v.p.x, v.p.z, 3.2, this._propHit ??= (px, pz, r, m, o) => {
      if (m && Math.abs(m[o + 13] - this.propV.p.y) > 3) return; // on another level
      this._circle(this.propV, px, pz, r, this.propBounce);
    });
  }

  // a knock of this many m/s: the camera shakes and it is heard
  _knock(v, speed) {
    if (speed < 3) return;
    v.jolt = Math.max(v.jolt, Math.min(1, speed / 16));
    if (v.hitCool <= 0) { v.hitSeq++; v.hitSpeed = speed; v.hitCool = 0.35; }
  }

  // n = wall normal, (rx,rz) = contact relative to the middle
  _impact(v, nx, nz, rx, rz, bounce) {
    const vn = v.vel.x * nx + v.vel.z * nz;
    if (vn >= 0) return;
    this._knock(v, -vn);
    if (vn < -4) this._cruiseOff(v);
    const j = -vn * (vn < -4 ? 1 + bounce : 1);
    // how square it was: a scrape keeps its speed, a hit head on loses far more
    const square = Math.min(1, -vn / (Math.hypot(v.vel.x, v.vel.z) + 1e-6));
    v.vel.x += nx * j; v.vel.z += nz * j;
    const scrub = 1 - Math.min(0.3, -vn * 0.008 * (0.6 + square * square * 1.6));
    v.vel.x *= scrub; v.vel.z *= scrub;
    // an off centre hit swings the nose away, a long heavy car less than a short light one
    const turn = v.type === 'car' ? 2.2 / typeOf(v).inertia : 1;
    v.yawRate = clamp(v.yawRate + (rz * nx - rx * nz) * -vn * 0.045 * turn, -2.5, 2.5);
  }

  // another of the cars was hit: both give way by their weights
  _shove(v, b, nx, nz, over) {
    const ma = typeOf(v).mass, mb = typeOf(b).mass, share = mb / (ma + mb);
    v.p.x += nx * over * share; v.p.z += nz * over * share;
    b.p.x -= nx * over * (1 - share); b.p.z -= nz * over * (1 - share);
    const rel = (v.vel.x - b.vel.x) * nx + (v.vel.z - b.vel.z) * nz;
    if (rel < 0) {
      const j = -rel * 1.25; // a little of it comes back
      v.vel.x += nx * j * share; v.vel.z += nz * j * share;
      b.vel.x -= nx * j * (1 - share); b.vel.z -= nz * j * (1 - share);
      b.yawRate = clamp(b.yawRate - rel * 0.05 * (share - 0.2), -2, 2);
      this._knock(v, -rel);
      if (rel < -4) this._cruiseOff(v);
    }
    if (!b.awake) { b.awake = true; b.prev.copy(b.p); b.prevYaw = b.pyaw = b.yaw; this._detailed(b, true); }
  }

  // other vehicles (moving traffic pushes the driven car itself, in traffic.js)
  _others(v) {
    for (let i = 0; i < this.list.length; i++) {
      const b = this.list[i];
      if (b === v || Math.abs(b.p.y - v.p.y) > 2) continue;
      if (Math.abs(b.p.x - v.p.x) > 8 || Math.abs(b.p.z - v.p.z) > 8) continue;
      const bx = -Math.sin(b.pyaw), bz = -Math.cos(b.pyaw), bh = hullOf(b);
      for (let j = 0; j < bh.length; j++) {
        const ox = b.p.x + bx * bh[j][0] - bz * bh[j][1], oz = b.p.z + bz * bh[j][0] + bx * bh[j][1];
        if (v.type === 'car' && b.type === 'car') this._meet(v, b, ox, oz, bh[j][2]);
        else this._circle(v, ox, oz, bh[j][2]);
      }
    }
  }

  _meet(v, b, ox, oz, or) {
    const fx = -Math.sin(v.pyaw), fz = -Math.cos(v.pyaw), h = hullOf(v);
    for (let i = 0; i < h.length; i++) {
      const dx = v.p.x + fx * h[i][0] - fz * h[i][1] - ox, dz = v.p.z + fz * h[i][0] + fx * h[i][1] - oz;
      const d = Math.hypot(dx, dz), m = h[i][2] + or;
      if (d < m && d >= 1e-4) { this._shove(v, b, dx / d, dz / d, m - d); return; }
    }
  }

  // one round obstacle against every circle of the hull
  _circle(v, ox, oz, or, bounce = 0.25) {
    const fx = -Math.sin(v.pyaw), fz = -Math.cos(v.pyaw), h = hullOf(v);
    for (let i = 0; i < h.length; i++) {
      const rx = fx * h[i][0] - fz * h[i][1], rz = fz * h[i][0] + fx * h[i][1];
      const dx = v.p.x + rx - ox, dz = v.p.z + rz - oz, d = Math.hypot(dx, dz), m = h[i][2] + or;
      if (d >= m || d < 1e-4) continue;
      v.p.x += dx / d * (m - d); v.p.z += dz / d * (m - d);
      this._impact(v, dx / d, dz / d, rx, rz, bounce);
    }
  }

  // Nothing drawn may enter a wall or roof: a step that would is cut down to the parts of it that are free.
  // A helicopter already overlapping (left there, or pushed) may always leave: no more lines cut than before.
  _heliBlock(v, ox, oy, oz, yaw0) {
    const p = v.p, nx = p.x, ny = p.y, nz = p.z, yaw1 = v.pyaw, pitch = v.pitch, roll = v.roll;
    if (nx === ox && ny === oy && nz === oz && yaw1 === yaw0) return;
    if (!this._heliHits(nx, ny, nz, yaw1, pitch, roll)) return;
    const was = this._heliHits(ox, oy, oz, yaw0, pitch, roll, 99);
    const free = (x, y, z, yaw) => this._heliHits(x, y, z, yaw, pitch, roll, was) <= was;
    if (was && (free(nx, ny, nz, yaw1) || (ny > oy && free(ox, ny, oz, yaw0)))) {
      if (!free(nx, ny, nz, yaw1)) { p.x = ox; p.z = oz; v.pyaw = yaw0; }
      return;
    }
    let yaw = yaw1;
    if (yaw1 !== yaw0 && !free(ox, oy, oz, yaw1)) { yaw = v.pyaw = yaw0; v.yawRate = 0; }
    p.x = ox; p.y = oy; p.z = oz;
    if (ny !== oy) {
      if (free(ox, ny, oz, yaw)) p.y = ny;
      else v.vel.y = 0;
    }
    const dx = nx - ox, dz = nz - oz;
    const xOk = dx !== 0 && free(ox + dx, p.y, oz, yaw);
    if (xOk) p.x = ox + dx;
    const zOk = dz !== 0 && free(p.x, p.y, oz + dz, yaw);
    if (zOk) p.z = oz + dz;
    if (!xOk && !zOk && (dx || dz)) {
      for (let i = 0; i < SLIDE.length; i++) {
        const c = Math.cos(SLIDE[i]), s = Math.sin(SLIDE[i]), sx = (dx * c - dz * s) * c, sz = (dx * s + dz * c) * c;
        if (!free(ox + sx, p.y, oz + sz, yaw)) continue;
        p.x = ox + sx; p.z = oz + sz;
        break;
      }
      const l = Math.hypot(dx, dz), mx = p.x - ox, mz = p.z - oz;
      if (mx || mz) { v.vel.x *= Math.abs(mx) / l; v.vel.z *= Math.abs(mz) / l; }
      else this._impact(v, -dx / l, -dz / l, 0, 0, 0.2);
    } else {
      if (!xOk && dx) this._impact(v, -Math.sign(dx), 0, 0, 0, 0.2);
      if (!zOk && dz) this._impact(v, 0, -Math.sign(dz), 0, 0, 0.2);
    }
  }

  // Wedged under an eave or between a canopy and a wall with no free direction left: asking to climb or back out
  // flies the helicopter back the way it came, which is known to be open.
  _heliFree(v, ox, oy, oz, h, leaving) {
    const p = v.p, T = v.trail ??= new Float32Array(48);
    if (v.back > 0) {
      const i = (v.crumb + 15) % 16 * 3, dx = T[i] - ox, dy = T[i + 1] - oy, dz = T[i + 2] - oz, d = Math.hypot(dx, dy, dz);
      v.back--;
      const k = d > 1e-3 ? Math.min(1, 4 * h / d) : 0;
      p.x = ox + dx * k; p.y = oy + dy * k; p.z = oz + dz * k;
      v.vel.set(0, 0, 0); v.grounded = false;
      if (d < 0.1) { v.crumb = i / 3; if (--v.crumbs <= 0) v.back = 0; }
      return;
    }
    const moved = Math.hypot(p.x - ox, p.y - oy, p.z - oz);
    v.stall = leaving && moved < 0.02 * h ? (v.stall ?? 0) + 1 : 0;
    if (v.stall > 60 && v.crumbs > 0) { v.back = 180; v.stall = 0; }
    // a breadcrumb every 60 cm flown
    const j = ((v.crumb ?? 0) + 15) % 16 * 3;
    if (!v.crumbs || Math.hypot(p.x - T[j], p.y - T[j + 1], p.z - T[j + 2]) > 0.6) {
      const c = (v.crumb ?? 0) * 3;
      T[c] = p.x; T[c + 1] = p.y; T[c + 2] = p.z;
      v.crumb = (c / 3 + 1) % 16; v.crumbs = Math.min(16, (v.crumbs ?? 0) + 1);
    }
  }

  // how many of the helicopter's lines cut something in this pose; stops counting past `limit`
  _heliHits(x, y, z, yaw, pitch, roll, limit = 0) {
    const col = this.game.col;
    if (!col?.ray) return 0;
    const S = SEG ??= heliSegments();
    quat.setFromEuler(euler.set(pitch, yaw, roll));
    let n = 0;
    for (let i = 0; i < S.length && n <= limit; i += 7) {
      from.set(S[i], S[i + 1], S[i + 2]).applyQuaternion(quat);
      along.set(S[i + 3], S[i + 4], S[i + 5]).applyQuaternion(quat);
      if (col.ray(x + from.x, y + from.y, z + from.z, along.x, along.y, along.z, S[i + 6]) < S[i + 6]) n++;
    }
    return n;
  }

  // Two axles with their own slip angles (a bicycle model), stepped in world axes. The turn rate r and everything
  // sideways count positive to the right.
  _drive(v, h, input) {
    const T = typeOf(v), vel = v.vel;
    const throttle = input ? input.moveY : 0, steerIn = input ? input.moveX : 0;
    const hand = input ? input.down('Space') : false;
    v.hand = hand;
    v.throttle = throttle;
    if (v.cruise) {
      // S, the handbrake, a sudden loss of speed (something was hit), the water, a mission: all end it
      const now = vel.x * -Math.sin(v.pyaw) + vel.z * -Math.cos(v.pyaw);
      if (!input) v.cruise = 0;
      else if (throttle < 0 || hand || v.sink > 0 || v.cruiseVf - now > 2.5 || (this.game.missions?.active ?? null) !== v.cruiseJob) this._cruiseOff(v);
      v.cruiseVf = now;
    }
    v.steer += (steerIn - v.steer) * damp(steerIn * v.steer < 0 || !steerIn ? 14 : Math.max(4, Math.min(12, 130 / (Math.hypot(vel.x, vel.z) + 1))), h);
    // a flick: hard over one way, then hard over the other at once
    v.flickT -= h;
    let flick = false;
    if (Math.abs(steerIn) > 0.7) {
      if (v.lastIn * steerIn < 0 && v.flickT > 0) flick = true;
      v.lastIn = Math.sign(steerIn); v.flickT = 0.3;
    }
    if (!v.grounded || v.sink > 0) {
      v.yawRate *= Math.exp(-0.5 * h);
      v.braking = v.reversing = false;
      v.rpm += (0.2 + 0.7 * Math.abs(throttle) - v.rpm) * damp(5, h); // the wheels spin free
      v.ax -= v.ax * damp(8, h); v.ay -= v.ay * damp(8, h);
      this._lean(v, h, T);
      return;
    }

    const fx = -Math.sin(v.pyaw), fz = -Math.cos(v.pyaw), rx = -fz, rz = fx;
    const vf = vel.x * fx + vel.z * fz, vr = vel.x * rx + vel.z * rz;
    const speed = Math.hypot(vel.x, vel.z), ahead = vf < 0 ? -1 : 1;
    let r = -v.yawRate;
    // the angle between where it points and where it goes: positive when it goes right of its nose
    const beta = Math.atan2(vr, Math.max(Math.abs(vf), 1));

    // engine, brakes, drag
    let a = 0;
    v.braking = (throttle > 0 && vf < -0.5) || (throttle < 0 && vf > 0.5);
    v.reversing = throttle < 0 && !v.braking;
    if (v.braking) a = T.brake * throttle * (throttle > 0 ? 1.3 : 1);
    else if (throttle > 0) a = this._engine(v, vf, T) * throttle;
    else if (throttle < 0) a = vf > -12 ? 6 * throttle : 0;
    let held = false;
    if (v.cruise) {
      if (throttle > 0) { v.cruise = Math.max(CRUISE_MIN, vf); v.cruiseI = 0; } // the gas sets the new speed
      else {
        held = true;
        a = this._hold(v, h, vf, T, v.drift || Math.abs(beta) > 0.15);
        v.throttle = clamp(a / 8, 0, 1); // the engine is heard working
      }
    }
    this._gears(v, vf, T, h);
    // off the asphalt: the tyres bite less, and the ground holds the car back
    const grip = SURF_GRIP[v.surf] ?? 1;
    if (v.braking) a *= grip;
    let drag = !throttle && !held ? (input ? 1.6 + vf * vf * 0.001 : 6) : 0;
    if (hand) drag += 3.5;
    drag += (SURF_DRAG[v.surf] ?? 0) * Math.min(1, speed / 8); // a car can always pull away

    // drifting: started with the handbrake, a flick or a slide on the throttle, kept with the throttle
    if (speed > 9 && vf > 0 && Math.abs(steerIn) > 0.2 && (hand || flick || (Math.abs(beta) > 0.3 && throttle > 0.5))) {
      if (!v.drift || flick) v.driftDir = Math.sign(steerIn);
      v.drift = true; v.calm = 0;
    } else if (v.drift) {
      v.calm = Math.abs(beta) < 0.1 ? v.calm + h : 0;
      if (speed < 7 || vf < 0 || (!hand && throttle < 0.3) || v.calm > 0.15) v.drift = false;
    }
    v.driftK += ((v.drift ? 1 : 0) - v.driftK) * damp(v.drift ? 9 : 5, h);

    // the front wheels: less lock the faster it goes, and turned into a slide to help hold and catch it
    const L = T.front + T.rear;
    const lock = Math.min(0.58, L * Math.min(T.grip, 23) * 0.85 / (speed * speed + 1) + PEAK * 0.3);
    let d = v.steer * lock;
    if (speed > 6 && vf > 0 && Math.abs(beta) > 0.06) d = clamp(d + clamp(beta, -0.6, 0.6) * 0.7, -0.62, 0.62);

    // what each axle carries: braking loads the front, throttle the rear; cornering costs a little of both
    const wf = clamp(0.5 - v.ax * 0.009, 0.4, 0.6), wr = 1 - wf;
    const mu = T.grip * grip * (1 - Math.min(0.08, Math.abs(v.ay) * 0.004));
    let rear = 1.07;
    if (hand) rear *= 0.35;
    else if (throttle > 0.5 && speed > 4) rear *= 1 - T.loose * throttle * Math.abs(v.steer) * clamp((24 - speed) / 12, 0, 1);
    const u = Math.max(Math.abs(vf), 6);
    v.slipF = Math.atan((vr + r * T.front) / u) - d * ahead;
    v.slipR = Math.atan((vr - r * T.rear) / u);
    const Ff = -mu * 0.97 * wf * tyre(v.slipF), Fr = -mu * rear * wr * tyre(v.slipR);
    r += (T.front * Ff - T.rear * Fr) / T.inertia * h;
    r *= Math.exp(-(steerIn ? 0.4 : 10) * h);
    // never let the tail swing right round
    if (!hand && vf > 3 && Math.abs(beta) > 0.6) r += Math.sign(beta) * (Math.abs(beta) - 0.6) * 25 * h;

    // forces on the middle
    const along = a - Ff * Math.sin(d) * 0.35 * ahead, side = Ff + Fr;
    let ax = fx * along + rx * side, az = fz * along + rz * side;
    if (v.driftK > 0.001 && speed > 1) {
      // in a drift the path bends by how much you steer into it, and the nose holds an angle to the path
      const into = clamp(steerIn * v.driftDir, -1, 1), dir = v.driftDir, k = v.driftK;
      const bend = dir * mu * 0.75 * Math.max(0, 0.5 + 0.3 * into) * Math.min(1, Math.abs(beta) / 0.4 + Math.max(0, into));
      const push = Math.max(0, throttle) * this._engine(v, speed, T) * Math.max(0, 1 - (speed / (T.top * 0.6)) ** 2) * 0.7 - 1.2 - (hand ? 4 : 0);
      const ux = vel.x / speed, uz = vel.z / speed;
      ax += (ux * push - uz * bend - ax) * k; az += (uz * push + ux * bend - az) * k;
      // letting go of the wheel or counter-steering straightens it up
      const want = into > 0.1 ? -dir * (0.35 + 0.3 * into) : 0;
      const turn = (-uz * ax + ux * az) / speed; // how fast the path turns
      r += (turn + (beta - want) * 4 - r) * damp(12 * k, h);
    }
    vel.x += ax * h; vel.z += az * h;
    if (drag) {
      const now = Math.hypot(vel.x, vel.z);
      if (now > 0) { const keep = Math.max(0, now - drag * h) / now; vel.x *= keep; vel.z *= keep; }
    }

    // too slow for slip angles: the wheels simply roll where they point
    const roll = clamp((speed - 1.5) / 4, 0, 1);
    if (roll < 1) {
      const k = damp(30 * (1 - roll), h), f2 = vel.x * fx + vel.z * fz;
      const rk = f2 * Math.tan(d) / L, to = (rk * T.rear - (vel.x * rx + vel.z * rz)) * k;
      r += (rk - r) * k;
      vel.x += rx * to; vel.z += rz * to;
      if (!throttle && speed < 0.3) { const keep = Math.exp(-8 * h); vel.x *= keep; vel.z *= keep; }
    }
    v.yawRate = -r;
    v.ax += (clamp(along - ahead * drag, -18, 18) - v.ax) * damp(8, h);
    v.ay += (clamp(ax * rx + az * rz, -20, 20) - v.ay) * damp(8, h);
    this._lean(v, h, T);
  }

  _cruiseKey(v) {
    if (v.cruise) { this._cruiseOff(v); return; }
    const vf = v.vel.x * -Math.sin(v.pyaw) + v.vel.z * -Math.cos(v.pyaw);
    if (vf < CRUISE_MIN) { this.game.hud?.toast?.('Cruise control needs 11 mph'); return; }
    v.cruise = v.cruiseVf = vf; v.cruiseI = 0; v.cruiseJob = this.game.missions?.active ?? null;
    this.game.audio?.tone?.(1250, 0.05, 0.07);
  }

  _cruiseOff(v) {
    if (!v.cruise) return;
    v.cruise = 0;
    this.game.audio?.tone?.(850, 0.05, 0.07);
  }

  // the gas that holds the speed, m/s2; the air and rolling resistance are part of the engine's figure
  _hold(v, h, vf, T, sliding) {
    const err = v.cruise - vf, max = Math.max(0, this._engine(v, vf, T));
    if (sliding) return Math.min(0, err * 2); // a slide gets no extra push
    v.cruiseI = clamp(v.cruiseI + err * h * 2.5, -3, 3);
    return clamp(err * 3 + v.cruiseI, -4, max);
  }

  // pull of the gear it is in, less the air and rolling resistance that set the top speed
  _engine(v, vf, T) {
    const g = v.gear, x = clamp(vf / (GEAR_TOP[g] * T.top), 0, 1.05);
    const air = (T.accel * GEAR_PULL[5] * curve(1) - 0.3) / (T.top * T.top);
    return T.accel * GEAR_PULL[g] * curve(x) * (v.shiftT > 0 ? 0.3 : 1) - 0.3 - air * vf * vf;
  }

  _gears(v, vf, T, h) {
    v.shiftT = Math.max(0, v.shiftT - h);
    if (vf < 0.5) v.gear = 0;
    else if (v.shiftT <= 0 && v.gear < 5 && vf > GEAR_TOP[v.gear] * T.top) { v.gear++; v.shiftT = SHIFT; }
    else while (v.gear > 0 && vf < GEAR_TOP[v.gear - 1] * T.top * 0.86) v.gear--;
    let rpm = v.reversing ? Math.abs(vf) / 12 : Math.abs(vf) / (GEAR_TOP[v.gear] * T.top);
    // pulling away, the clutch lets the engine run ahead of the wheels
    if (v.gear === 0) rpm = Math.max(rpm, 0.55 * Math.abs(v.throttle));
    v.rpm += (clamp(0.2 + 0.8 * rpm, 0.2, 1) - v.rpm) * damp(14, h);
  }

  // the lit tail lamps are other shapes of the same body: nothing more to draw
  _lamps(v, mask) {
    if (mask === v.lamps) return;
    v.lamps = mask;
    const g = this._carShape(v.kind);
    v.body.children[0].geometry = mask ? (g.lit[mask] ??= carGeometry({ kind: v.kind, wheels: false, brake: !!(mask & 1), reverse: !!(mask & 2) })) : g.body;
  }

  // the body pitches and rolls on a damped spring
  _lean(v, h, T) {
    const pitch = clamp(v.ax * 0.0042, -0.06, 0.05) * T.soft, roll = clamp(-v.ay * 0.0046, -0.07, 0.07) * T.soft;
    v.heaveV += (-v.heave * 150 - v.heaveV * 13) * h; v.heave = clamp(v.heave + v.heaveV * h, -0.13, 0.08);
    v.pitchV += ((pitch - v.leanP) * 110 - v.pitchV * 12) * h; v.leanP += v.pitchV * h;
    v.rollV += ((roll - v.leanR) * 110 - v.rollV * 12) * h; v.leanR += v.rollV * h;
  }

  _car(v, h, input) {
    const col = this.game.col, p = v.p, vel = v.vel;
    this._drive(v, h, input);
    let fx, fz;
    v.pyaw = wrap(v.pyaw + v.yawRate * h);
    // without grip the velocity keeps its direction while the nose turns
    p.x += vel.x * h; p.z += vel.z * h;

    this._hull(v, 0.25, p.y + HULL.car.y0, p.y + HULL.car.y1);
    this._others(v);

    // floor under each end and side
    fx = -Math.sin(v.pyaw); fz = -Math.cos(v.pyaw);
    const top = p.y + 0.55;
    let f = col ? col.floor(p.x + fx * 1.4, p.z + fz * 1.4, top) : 0;
    let b = col ? col.floor(p.x - fx * 1.4, p.z - fz * 1.4, top) : 0;
    let l = col ? col.floor(p.x + fz * 0.8, p.z - fx * 0.8, top) : 0;
    let r = col ? col.floor(p.x - fz * 0.8, p.z + fx * 0.8, top) : 0;
    const c = col ? col.floor(p.x, p.z, top) : 0;
    v.surf = col?.surf ?? 1; // of what is under the middle
    const n = (f >= WATER_Y) + (b >= WATER_Y) + (l >= WATER_Y) + (r >= WATER_Y);
    let ground = -Infinity;
    if (n >= 2 || c >= WATER_Y) {
      const base = c >= WATER_Y ? c : Math.max(f, b, l, r);
      // a point out past the edge of a deck finds the street far below: it says nothing about this surface
      if (!(f >= base - 0.8)) f = base;
      if (!(b >= base - 0.8)) b = base;
      if (!(l >= base - 0.8)) l = base;
      if (!(r >= base - 0.8)) r = base;
      ground = Math.max((f + b) / 2, (l + r) / 2);
      if (c > ground) ground = c;
    }

    vel.y -= 24 * h;
    const ny = p.y + vel.y * h;
    // On the ground the car follows it, up or down, so a crest or the foot of a ramp throws nothing into the air;
    // only a real drop, further than any slope falls in one step, does.
    if (v.sink <= 0 && (ny <= ground + 0.02 || (v.grounded && p.y - ground < 0.3))) {
      if (v.grounded) {
        const rise = ground - p.y;
        // the body eases over kerbs; a slope changes too little in a step to count as one
        if (Math.abs(rise) > 0.055) v.visY = clamp(v.visY - rise, -0.3, 0.3);
        vel.y = clamp(rise / h, -6, 6); // what it leaves a ledge with
      } else {
        if (vel.y < -4) { // the body drops on its springs and the camera feels it
          v.heaveV = Math.max(-2.2, vel.y * 0.16);
          this._knock(v, -vel.y * 0.6);
        }
        vel.y = 0;
      }
      p.y = ground; v.grounded = true;
      v.groundPitch = Math.atan2(f - b, 2.8); v.groundRoll = Math.atan2(r - l, 1.6);
    } else {
      // leaving a ledge: a kerb's worth of speed is not a launch
      if (v.grounded && vel.y > 0 && p.y - ground < 1) vel.y = 0;
      p.y = ny; v.grounded = false;
      v.groundPitch = clamp(vel.y * 0.018, -0.35, 0.3); v.groundRoll = 0;
    }

    if (p.y < WATER_Y - 0.3 && !(ground > -Infinity)) {
      v.sink += h;
      vel.x *= Math.exp(-2.5 * h); vel.z *= Math.exp(-2.5 * h);
      vel.y = -1.3; v.grounded = false;
      v.groundPitch = -0.25;
      if (v.sink > 4) { // back to where it was parked
        v.sink = 0; v.ax = v.ay = v.driftK = 0; v.drift = false; v.grounded = true; vel.set(0, 0, 0); v.yawRate = 0;
        p.set(v.home.x, v.home.y, v.home.z); v.pyaw = v.home.yaw; v.prev.copy(p); v.prevYaw = v.pyaw;
        v.groundPitch = v.pitch = 0;
      }
    }
  }

  _boat(v, h, input) {
    const p = v.p, vel = v.vel;
    const throttle = input ? input.moveY : 0, steerIn = input ? input.moveX : 0;
    v.throttle = throttle;
    v.steer += (steerIn - v.steer) * damp(5, h);
    const fx = -Math.sin(v.pyaw), fz = -Math.cos(v.pyaw);
    let vf = vel.x * fx + vel.z * fz, vr = vel.x * -fz + vel.z * fx;
    if (throttle > 0) vf += 8 * throttle * Math.max(0, 1 - (vf / 24) ** 2) * h;
    else if (throttle < 0) vf += (vf > 0 ? 9 : vf > -5 ? 3.5 : 0) * throttle * h;
    vf *= Math.exp(-(throttle ? 0.08 : 0.45) * h);
    vr *= Math.exp(-1.7 * h);
    const rate = -v.steer * clamp(Math.abs(vf) / 7, 0.15, 1) * 1.25 * (vf < -0.5 ? -1 : 1);
    v.yawRate += (rate - v.yawRate) * damp(3, h);
    v.pyaw = wrap(v.pyaw + v.yawRate * h);
    vel.x = fx * vf - fz * vr; vel.z = fz * vf + fx * vr; vel.y = 0;
    p.y = WATER_Y;
    const ox = p.x, oz = p.z;
    p.x += vel.x * h; p.z += vel.z * h;
    this._hull(v, 0.3, -5, -3);
    this._others(v);
    // shores without walls: stay on the water
    const nfx = -Math.sin(v.pyaw), nfz = -Math.cos(v.pyaw), hull = HULL.boat.c;
    for (let i = 0; i < hull.length; i++) {
      const o = hull[i][0], cx = p.x + nfx * o, cz = p.z + nfz * o;
      if (this._isWater(cx, cz)) continue;
      const mx = p.x - ox, mz = p.z - oz;
      p.x = ox; p.z = oz;
      v.pyaw = v.prevYaw; v.yawRate = 0;
      const l = Math.hypot(mx, mz);
      vel.x *= -0.25; vel.z *= -0.25;
      // already touching land: nudge back toward the middle of the hull
      if (l < 1e-4 || !this._isWater(ox + nfx * o, oz + nfz * o)) {
        p.x -= nfx * o * h; p.z -= nfz * o * h;
      }
      break;
    }
  }

  _heli(v, h, input) {
    const col = this.game.col, p = v.p, vel = v.vel;
    let fwd = 0, turn = 0, strafe = 0, lift = 0;
    if (input) {
      fwd = input.moveY; turn = input.moveX;
      strafe = (input.down('KeyE') ? 1 : 0) - (input.down('KeyQ') ? 1 : 0);
      lift = (input.down('Space') ? 1 : 0) - (input.down('KeyC') || input.down('ControlLeft') ? 1 : 0);
    }
    v.throttle = fwd;
    v.yawRate += (-turn * 1.6 - v.yawRate) * damp(5, h);
    const yaw0 = v.pyaw;
    if (!v.grounded) v.pyaw = wrap(v.pyaw + v.yawRate * h);
    const fx = -Math.sin(v.pyaw), fz = -Math.cos(v.pyaw);
    let vf = vel.x * fx + vel.z * fz, vr = vel.x * -fz + vel.z * fx;
    if (!v.grounded) {
      const tf = fwd * (fwd > 0 ? 42 : 14), tr = strafe * 14;
      vf += (tf - vf) * damp(fwd ? 0.55 : 0.9, h);
      vr += (tr - vr) * damp(1.6, h);
    } else { vf *= Math.exp(-6 * h); vr *= Math.exp(-6 * h); }
    vel.x = fx * vf - fz * vr; vel.z = fz * vf + fx * vr;
    const ty = input ? lift * (lift > 0 ? 11 : 10) : -4;
    vel.y += (ty - vel.y) * damp(2.6, h);
    if (p.y > 320 && vel.y > 0) vel.y = 0;
    const ox = p.x, oy = p.y, oz = p.z;
    p.x += vel.x * h; p.z += vel.z * h;
    this._hull(v, 0.35, p.y + HULL.heli.y0, p.y + HULL.heli.y1); // posts and trunks, too short for the lines
    this._others(v);
    let ny = p.y + vel.y * h;
    let ground = -Infinity;
    const cs = Math.cos(v.pyaw), sn = Math.sin(v.pyaw);
    for (let i = 0; col && i < SKIDS.length; i += 2) {
      const x = SKIDS[i], z = SKIDS[i + 1];
      ground = Math.max(ground, col.floor(p.x + x * cs + z * sn, p.z - x * sn + z * cs, p.y + 0.6));
    }
    if (!col) ground = 0;
    // over water it hovers just above the surface
    if (!(ground >= WATER_Y)) ground = WATER_Y + 0.4;
    // (never pulled up while climbing: something a skid has found higher up may be under something else)
    if (ny <= ground && vel.y <= 0) {
      if (!v.grounded && vel.y < -6) v.visY = -0.2;
      ny = ground; vel.y = Math.max(0, vel.y);
      v.grounded = true;
    } else v.grounded = false;
    p.y = ny;
    this._heliBlock(v, ox, oy, oz, yaw0);
    this._heliFree(v, ox, oy, oz, h, lift > 0 || fwd < 0);
  }

  _updateWake(dt) {
    const v = this.current;
    this.foamT -= dt;
    if (v && v.type === 'boat' && v.speed > 3 && this.foamT <= 0) {
      this.foamT = 0.07;
      const f = this.foam[this.foamI++ % this.foam.length];
      f.t = 0; f.x = v.pos.x + Math.sin(v.yaw) * 3; f.z = v.pos.z + Math.cos(v.yaw) * 3; f.yaw = v.yaw; f.s = Math.min(1, v.speed / 15);
    }
    let any = false;
    for (let i = 0; i < this.foam.length; i++) if ((this.foam[i].t += dt) < 2.2) any = true;
    if (!any) { this.wake.visible = false; return; }
    this.wake.visible = true;
    const d = this.dummy, o = this.wake.position;
    if (v) o.set(v.pos.x, 0, v.pos.z);
    for (let i = 0; i < this.foam.length; i++) {
      const f = this.foam[i], k = f.t / 2.2;
      if (k < 1) {
        d.position.set(f.x - o.x, WATER_Y + 0.06, f.z - o.z); d.rotation.set(0, f.yaw, 0);
        d.scale.set((1.2 + k * 5) * f.s, 1, 1.3 * (1 - k));
      } else d.scale.set(0, 0, 0);
      d.updateMatrix();
      this.wake.setMatrixAt(i, d.matrix);
    }
    this.wake.instanceMatrix.needsUpdate = true;
  }
}
