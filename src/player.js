// On-foot movement: a small state machine stepped at a fixed 1/120 s, plus the hero's procedural animation.
// States: ground, air, slide, dash, mantle, swim, knocked, sit, vehicle.
// Yaw/forward convention is the one in body.js (forward = -z at yaw 0).
//
// Moving platforms (CTA trains): the train calls player.carry(dx, dz, dyaw) right after it moves, when
// player.riding is true. train.floorAt / train.push are combined with col here, train.velAt is only used to
// keep momentum when the player leaves the train.
// The city streams: nothing moves onto ground that is not ready (city.ready), and the edge of the playable
// regions slows you down softly. Fast travel: player.travel(x, z) -> Promise<boolean>.
// Buses and benches: player.sit({pos, yaw, interior?}) / player.stand(x?, y?, z?). seat.pos is the floor under the seat.
import * as THREE from 'three/webgpu';
import { personGeometry, PIVOTS, PARENTS, PARTS as P } from './body.js';
import { skinnedModel, loadModels } from './people_body.js';

export const WATER_Y = -5;
const H = 1 / 120;
const R = 0.35, STEP = 0.45, AIR_STEP = 0.65, TALL = 1.75;
export const RUN = 7, SPRINT = 10.5, DASH_SPEED = 19, DASH_TIME = 0.22;
const G_UP = 24, G_DOWN = 30, JUMP_V = Math.sqrt(2 * G_UP * 1.5), AIRJUMP_V = 8.2;
const SWIM_Y = WATER_Y - 1.25;
const REGION = 2048, EDGE_PAD = 10;
const NB = PIVOTS.length, HIP = NB * 3, PITCH = HIP + 1, POSE = HIP + 2;

const wrap = (a) => a - Math.PI * 2 * Math.floor((a + Math.PI) / (Math.PI * 2));
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const ease = (t) => t * t * (3 - 2 * t);
const damp = (k, dt) => 1 - Math.exp(-k * dt);

/* ---------------------------------------------------------------- the streamed city */

let regionIndex = null, regionSet = null;
const key = (rx, rz) => (rx + 512) * 1024 + rz + 512;

// Playable: inside city.bounds and in a region that has data (city.js keeps their keys once the index is in).
export function playable(city, x, z) {
  if (city?.playable) return city.playable(x, z);
  const b = city?.bounds;
  if (b ? x < b.x0 || x > b.x1 || z < b.z0 || z > b.z1 : x < -1792 || x > 1792 || z < -2560 || z > 2560) return false;
  const index = city?._has ?? city?.index?.regions;
  if (!index) return true;
  if (index !== regionIndex) { // numbers instead of string keys, so asking does not allocate
    regionIndex = index;
    regionSet = new Set();
    for (const r of index) {
      if (typeof r === 'string') { const i = r.indexOf('_'); regionSet.add(key(+r.slice(0, i), +r.slice(i + 1))); }
      else regionSet.add(key(r[0], r[1]));
    }
  }
  return regionSet.has(key(Math.floor(x / REGION), Math.floor(z / REGION)));
}

export function groundReady(game, x, z) { return game.city?.ready ? !!game.city.ready(x, z) : true; }

// distance from (x, z) along the unit vector to where test() turns false, at most len
function reach(game, test, x, z, dx, dz, len) {
  let a = 0, b = len;
  for (let i = 0; i < 9; i++) {
    const m = (a + b) / 2;
    if (test(game, x + dx * m, z + dz * m)) a = m; else b = m;
  }
  return a;
}
const inCity = (game, x, z) => playable(game.city, x, z);

function limitAxis(game, x, z, v, alongX, rate) {
  const sign = v > 0 ? 1 : -1, len = Math.abs(v) / rate + EDGE_PAD + 2;
  const dx = alongX ? sign : 0, dz = alongX ? 0 : sign;
  if (inCity(game, x + dx * len, z + dz * len)) return v;
  const cap = Math.max(0, reach(game, inCity, x, z, dx, dz, len) - EDGE_PAD) * rate;
  return Math.abs(v) > cap ? sign * cap : v;
}

// Slows vel (x, z) before the city edge and before ground that has not arrived. Returns 1 at the city edge,
// 2 while waiting for the map, 0 otherwise. Does not allocate.
export function limitToWorld(game, pos, vel, rate = 1.5) {
  if (!game.city) return 0;
  let why = 0;
  const x = pos.x, z = pos.z;
  if (inCity(game, x, z)) { // somebody put outside may always walk back
    if (vel.x) { const n = limitAxis(game, x, z, vel.x, true, rate); if (n !== vel.x) { vel.x = n; why = 1; } }
    if (vel.z) { const n = limitAxis(game, x, z, vel.z, false, rate); if (n !== vel.z) { vel.z = n; why = 1; } }
    if (!inCity(game, x + vel.x * 0.05, z + vel.z * 0.05)) { vel.x = 0; vel.z = 0; why = 1; }
  }
  if (game.city.ready) {
    const s = Math.hypot(vel.x, vel.z);
    if (s > 0.01) {
      const dx = vel.x / s, dz = vel.z / s, len = s * 0.7 + 4;
      if (!groundReady(game, x + dx * len, z + dz * len)) {
        const cap = Math.max(0, reach(game, groundReady, x, z, dx, dz, len) - 1.5) * 1.5;
        if (s > cap) { vel.x *= cap / s; vel.z *= cap / s; why = 2; }
      }
    }
  }
  return why;
}

// places to get up to, tried in turn: [ahead of the seat, to its right]
const STAND_AT = [[0.65, 0], [0.65, 0.5], [0.65, -0.5], [0.95, 0], [0, 0.95], [0, -0.95], [0.95, 0.8], [0.95, -0.8], [-0.8, 0]];
const SIT = 'E  Sit';

// points of the drawn body that reach out: [bone, x, y, z from its joint, how thick the body is round it]
const LIMBS = [
  [P.foreArmL, 0, -0.4, 0, 0.11], [P.foreArmL, 0, 0, 0, 0.09], [P.foreArmR, 0, -0.4, 0, 0.11], [P.foreArmR, 0, 0, 0, 0.09],
  [P.upperArmL, 0, 0, 0, 0.11], [P.upperArmR, 0, 0, 0, 0.11], [P.head, 0, 0.14, 0, 0.16],
  [P.footL, 0, -0.05, -0.2, 0.1], [P.footL, 0, -0.05, 0.08, 0.1], [P.footR, 0, -0.05, -0.2, 0.1], [P.footR, 0, -0.05, 0.08, 0.1],
  [P.shinL, 0, 0, 0, 0.11], [P.shinR, 0, 0, 0, 0.11],
];

export class Player {
  constructor(game) {
    this.game = game;
    this.pos = new THREE.Vector3();   // feet, interpolated for rendering
    this.vel = new THREE.Vector3();   // world velocity
    this.focus = new THREE.Vector3();
    this.yaw = 0;
    this.mode = 'foot';
    this.vehicle = null;
    this.stamina = 3;
    this.state = 'air';
    this.sitting = null;
    // things with seats register here: provider(pos, out) fills { x, y, z, yaw, car } for the nearest free seat
    // within 1.4 m and returns true; y is the floor under the seat, car the train car it moves with, or null
    const providers = [];
    this.seats = { providers, add: (provider) => providers.push(provider) };
    this.seatFound = null; this.seatLook = 0; this.seatArmed = false;
    this.seatOut = { x: 0, y: 0, z: 0, yaw: 0, car: null };
    this.ownSeat = { pos: new THREE.Vector3(), yaw: 0, interior: false, bench: false, car: null, own: true, u: 0, v: 0, turn: 0, from: null };
    this.ease = new THREE.Vector3(); this.easeYaw = 0; // where the drawn body still is after sitting or standing
    this.spot = new THREE.Vector3(); this.probe = new THREE.Vector3();
    this.riding = false;              // standing in a train's frame of reference
    this.speed = 0;                   // horizontal speed relative to what you stand on
    this.landSeq = 0; this.landImpact = 0;

    this.p = new THREE.Vector3();     // simulation position
    this.prev = new THREE.Vector3();
    this.last = new THREE.Vector3();  // last value written to pos, to notice outside writes
    this.v = new THREE.Vector3();     // velocity relative to the platform
    this.q = new THREE.Vector3();     // scratch
    this.safe = new THREE.Vector3();
    this.platX = 0; this.platZ = 0;
    this.acc = 0;
    this.grounded = false;
    this.coyote = 0; this.buffer = 0; this.dashReq = false; this.slideReq = false;
    this.airJumps = 1; this.airDashes = 1;
    this.moveTime = 0; this.dashT = 0; this.dashX = 0; this.dashZ = -1; this.slideCd = 0;
    this.wallT = 0; this.wallX = 0; this.wallZ = 0; this.lastWallX = 0; this.lastWallZ = 0;
    this.stepOff = 0; this.knockT = 0; this.tuckT = 1; this.landT = 1;
    this.mT = 0; this.mDur = 0; this.mFrom = new THREE.Vector3(); this.mTo = new THREE.Vector3();
    this.wishX = 0; this.wishZ = 0;
    this.trip = null;                 // fast travel in progress
    this.edgeT = 0; this.waiting = false;

    this.phase = 0; this.time = 0; this.lean = 0; this.roll = 0; this.prevSpeed = 0; this.prevYaw = 0;
    this.cur = new Float32Array(POSE); this.tgt = new Float32Array(POSE); this.from = new Float32Array(POSE);
    this.poseId = ''; this.fade = 1; this.fadeDur = 0.12;

    this._buildMesh();
    this._buildPuffs();
  }

  _buildMesh() {
    const geo = personGeometry();
    const mat = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.75 });
    mat.alphaHash = true; // lets the camera dissolve the hero when it is pushed close (opacity 1 drops nothing)
    const mesh = new THREE.SkinnedMesh(geo, mat);
    const bones = PIVOTS.map(() => new THREE.Bone());
    bones.forEach((b, i) => {
      const par = PARENTS[i], p = PIVOTS[i], o = par < 0 ? [0, 0, 0] : PIVOTS[par];
      b.position.set(p[0] - o[0], p[1] - o[1], p[2] - o[2]);
      if (par >= 0) bones[par].add(b);
    });
    // The bones are not children of the mesh and the bind is detached, so the bone matrices stay small numbers.
    // World sized ones would cancel in 32 bit floats and make the character shimmer far from the origin.
    bones[0].updateMatrixWorld(true);
    mesh.bindMode = THREE.DetachedBindMode;
    mesh.bind(new THREE.Skeleton(bones), new THREE.Matrix4());
    mesh.castShadow = true; mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    this.bones = bones;
    this.mesh = mesh;
    this.root = new THREE.Group();
    this.root.add(mesh);
    this.game.scene?.add(this.root);
    // the downloaded model takes over from the built one once it is in
    if (this.game.scene && typeof window !== 'undefined') {
      loadModels().then((m) => { mesh.geometry.dispose(); mesh.geometry = skinnedModel(m.PLAYER); });
    }
  }

  _buildPuffs() {
    const n = 32;
    const mat = new THREE.MeshBasicNodeMaterial({ color: 0xfff2dc, transparent: true, opacity: 0.45, depthWrite: false });
    const im = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, n);
    im.frustumCulled = false;
    im.visible = false;
    this.puffs = im;
    this.puff = Array.from({ length: n }, () => ({ life: 0, max: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, sx: 0, sy: 0, sz: 0, yaw: 0 }));
    this.puffI = 0; this.streakT = 0;
    this.dummy = new THREE.Object3D();
    this.game.scene?.add(im);
  }

  // called by vehicles / the HUD when the edge of the city holds you back
  edge() {
    if (this.edgeT > 0) return;
    this.edgeT = 8;
    this.game.hud?.toast?.('This is the edge of the city');
  }

  emit(x, y, z, vx, vy, vz, sx, sy, sz, yaw, life) {
    const e = this.puff[this.puffI++ % this.puff.length];
    e.life = e.max = life; e.x = x; e.y = y; e.z = z; e.vx = vx; e.vy = vy; e.vz = vz; e.sx = sx; e.sy = sy; e.sz = sz; e.yaw = yaw;
  }

  dust(n, speed) {
    for (let i = 0; i < n; i++) {
      const a = i / n * Math.PI * 2 + this.time, s = 0.14;
      this.emit(this.p.x + Math.cos(a) * 0.2, this.p.y + 0.08, this.p.z + Math.sin(a) * 0.2,
        Math.cos(a) * speed, 0.6, Math.sin(a) * speed, s, s, s, a, 0.35);
    }
  }

  _updatePuffs(dt) {
    let any = false;
    const d = this.dummy, o = this.puffs.position;
    o.copy(this.p); // instance matrices stay small, the offset goes through the model matrix
    for (let i = 0; i < this.puff.length; i++) {
      const e = this.puff[i];
      e.life -= dt;
      if (e.life > 0) {
        any = true;
        e.x += e.vx * dt; e.y += e.vy * dt; e.z += e.vz * dt;
        const k = e.life / e.max;
        d.position.set(e.x - o.x, e.y - o.y, e.z - o.z); d.rotation.set(0, e.yaw, 0); d.scale.set(e.sx * k, e.sy * k, e.sz);
      } else d.scale.set(0, 0, 0);
      d.updateMatrix();
      this.puffs.setMatrixAt(i, d.matrix);
    }
    this.puffs.visible = any;
    if (any) this.puffs.instanceMatrix.needsUpdate = true;
  }

  /* ---------------------------------------------------------------- outside interface */

  teleport(x, z, y) {
    this.acc = 0;
    const col = this.game.col;
    if (y === undefined) {
      y = col?.floor(x, z, 2) ?? 0;
      if (y === -Infinity) y = col?.floor(x, z, 1e4) ?? -Infinity;
      if (y === -Infinity) y = 0;
    }
    this.sitting = null; this.riding = false;
    this.p.set(x, y, z); this.prev.copy(this.p); this.pos.copy(this.p); this.last.copy(this.p); this.focus.copy(this.p); this.safe.copy(this.p);
    this.v.set(0, 0, 0); this.vel.set(0, 0, 0);
    this.stepOff = 0; this.acc = 0; this.state = 'ground'; this.grounded = true; this.speed = 0;
    this.root.position.copy(this.p);
  }

  // A save being loaded: on foot at (x, z), with nothing carried over from before.
  reset(x, z, y, yaw) {
    if (this.trip) this._endTravel(false);
    this.mode = 'foot'; this.vehicle = null; this.root.visible = true;
    this.teleport(x, z, y);
    this.yaw = this.prevYaw = yaw;
    this.root.rotation.set(0, yaw, 0);
    this.stamina = 3; this.dashReq = this.slideReq = false;
    this.coyote = this.buffer = this.moveTime = this.dashT = this.slideCd = this.wallT = this.knockT = this.edgeT = 0;
    this.landT = this.tuckT = 1; this.waiting = false;
  }

  // Fast travel. Loads the destination, fades, lands on pavement. Resolves true when there.
  // hud.fade(1 | 0, seconds) is called if it exists; `traveling` can be read by anyone else.
  get traveling() { return !!this.trip; }

  travel(x, z) {
    if (this.trip || !playable(this.game.city, x, z)) return Promise.resolve(false);
    return new Promise((resolve) => {
      const trip = this.trip = { x, z, t: 0, loaded: false, resolve };
      this.game.hud?.fade?.(1, 0.25);
      try {
        const loading = this.game.city?.prefetch?.(x, z);
        if (loading?.then) loading.then(() => { trip.loaded = true; }, () => { trip.t = 1e3; });
        else trip.loaded = true;
      } catch { trip.t = 1e3; }
    });
  }

  _travelStep(dt) {
    const t = this.trip;
    t.t += dt;
    this.vel.set(0, 0, 0); this.v.set(0, 0, 0); this.speed = 0; this.acc = 0;
    if (t.t > 30) return this._endTravel(false);
    if (t.t < 0.3 || !t.loaded || !groundReady(this.game, t.x, t.z)) return;
    const spot = this._landingSpot(t.x, t.z);
    if (!spot) return this._endTravel(false);
    this.game.vehicles?.abandon?.(); // it stays where it was
    if (this.sitting) this.sitting = null;
    this.mode = 'foot'; this.vehicle = null; this.root.visible = true;
    this.teleport(spot.x, spot.z, spot.y);
    // look down the street, not into a shop window
    const road = this.game.vehicles?._roadSpot?.(spot.x, spot.z, spot.y);
    if (road) this.yaw = road.yaw;
    this.root.rotation.set(0, this.yaw, 0);
    this.game.cam?.snap?.(this.yaw);
    this._endTravel(true);
  }

  _endTravel(ok) {
    const t = this.trip;
    this.trip = null;
    this.game.hud?.fade?.(0, 0.35);
    if (!ok) this.game.hud?.toast?.('Could not travel there');
    t.resolve(ok);
  }

  // nearest open pavement, else any open ground
  _landingSpot(cx, cz) {
    const col = this.game.col, q = this.q;
    if (!col) return { x: cx, y: 0, z: cz };
    let other = null;
    for (let r = 0; r <= 160; r += 2) {
      const n = Math.max(1, Math.round(r * 2.5));
      for (let i = 0; i < n; i++) {
        const a = i / n * Math.PI * 2, x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
        const y = col.floor(x, z, 1.5);
        if (!(y > -0.5)) continue;
        q.set(x, y, z);
        if (col.push(q, 0.9, y + 0.45, y + 1.8) || col.ray(x, y + 0.3, z, 0, 1, 0, 700) < 700) continue;
        if (y > 0.05 && y < 0.3) return { x, y, z };
        other ??= { x, y, z };
      }
      if (other && r > 30) break;
    }
    return other;
  }

  hitBy(vx, vz) {
    if (this.mode !== 'foot' || this.state === 'knocked' || this.sitting || this.riding) return; // nor inside a train
    this.state = 'knocked'; this.knockT = 0; this.grounded = false;
    this.v.set(vx * 0.7, Math.min(7, 3 + Math.hypot(vx, vz) * 0.25), vz * 0.7);
  }

  // moving platform: shift (and turn) the player and camera with it
  carry(dx, dz, dyaw = 0) {
    this.p.x += dx; this.p.z += dz; this.prev.x += dx; this.prev.z += dz;
    this.pos.x += dx; this.pos.z += dz; this.last.x += dx; this.last.z += dz;
    this.focus.x += dx; this.focus.z += dz; this.root.position.x += dx; this.root.position.z += dz;
    this.mFrom.x += dx; this.mFrom.z += dz; this.mTo.x += dx; this.mTo.z += dz;
    if (dyaw) {
      const c = Math.cos(dyaw), s = Math.sin(dyaw), v = this.v;
      const x = v.x, z = v.z; v.x = x * c + z * s; v.z = -x * s + z * c;
      const dX = this.dashX, dZ = this.dashZ; this.dashX = dX * c + dZ * s; this.dashZ = -dX * s + dZ * c;
      this.yaw += dyaw; this.prevYaw += dyaw; this.root.rotation.y += dyaw;
    }
    this.game.cam?.carry(dx, dz, dyaw);
  }

  sit(seat) {
    this.sitting = seat; this.state = 'sit'; this.riding = false; this.mode = 'foot';
    this.v.set(0, 0, 0); this.vel.set(0, 0, 0); this.speed = 0; this.stepOff = 0;
    this.yaw = seat.yaw;
    this.p.copy(seat.pos); this.prev.copy(this.p); this.pos.copy(this.p); this.last.copy(this.p); this.focus.copy(this.p);
    this.root.position.copy(this.p); this.root.rotation.y = this.yaw;
  }

  // ---------- seats found through player.seats ----------

  /** The free seat in reach, or null: fills this.seatOut. */
  _findSeat() {
    const list = this.seats.providers;
    for (let i = 0; i < list.length; i++) if (list[i](this.pos, this.seatOut)) return this.seatOut;
    return null;
  }

  /** E beside a seat. */
  sitDown() {
    const at = this.mode === 'foot' && !this.sitting && this.grounded && this.state === 'ground' ? this._findSeat() : null;
    if (!at) return false;
    const s = this.ownSeat, c = at.car;
    const fx = this.pos.x, fy = this.pos.y, fz = this.pos.z, fyaw = this.yaw;
    s.car = c; s.interior = !!c; s.bench = !c;
    s.pos.set(at.x, at.y, at.z); s.yaw = at.yaw;
    if (c) { // remembered in the car's own frame, to move with it
      const dx = at.x - c.x, dz = at.z - c.z;
      s.v = dx * c.hx + dz * c.hz; s.u = -dx * c.hz + dz * c.hx;
      s.turn = wrap(at.yaw - Math.atan2(-c.hx, -c.hz));
    }
    this.sit(s);
    this.ease.set(fx - at.x, fy - at.y, fz - at.z);
    this.easeYaw = wrap(fyaw - at.yaw);
    this.root.position.set(fx, fy, fz); this.root.rotation.y = fyaw;
    this.seatFound = null; this.seatArmed = false;
    return true;
  }

  /** Where getting up from the current seat would put you: beside it, on the same floor, inside nothing. */
  standSpot(out = this.spot) {
    const s = this.sitting;
    if (!s) return out.copy(this.pos);
    const col = this.game.col, train = s.car ? this.game.train : null, q = this.probe;
    const fx = -Math.sin(s.yaw), fz = -Math.cos(s.yaw), y = s.pos.y;
    for (let i = 0; i < STAND_AT.length; i++) {
      const f = STAND_AT[i][0], r = STAND_AT[i][1];
      const x = s.pos.x + fx * f - fz * r, z = s.pos.z + fz * f + fx * r;
      const g = train ? train.floorAt(x, z, y + 0.5) : col ? col.floor(x, z, y + 0.4) : y;
      if (!(Math.abs(g - y) < 0.35)) continue;
      q.set(x, g, z);
      if (train ? train.push?.(q, R - 0.05, g + 0.45, g + TALL) : col?.push(q, R - 0.02, g + STEP, g + TALL)) continue;
      return out.set(x, g, z);
    }
    return out.set(s.pos.x + fx * 0.6, y, s.pos.z + fz * 0.6);
  }

  /** E, or a fresh movement, gets up from a seat you chose to sit in. */
  getUp() {
    const s = this.sitting;
    if (!s?.own) return false;
    const to = this.standSpot(), x = s.pos.x, y = s.pos.y, z = s.pos.z, yaw = s.yaw;
    this.sitting = null;
    this.teleport(to.x, to.z, to.y);
    this.yaw = yaw; this.state = 'ground'; this.grounded = true;
    this.ease.set(x - to.x, y - to.y, z - to.z);
    this.easeYaw = 0;
    this.root.position.set(x, y, z);
    return true;
  }

  // the body glides between where it was and where it now stands or sits
  _ease(dt) {
    const e = this.ease;
    if (e.x === 0 && e.y === 0 && e.z === 0 && this.easeYaw === 0) return;
    const k = Math.exp(-11 * dt);
    e.multiplyScalar(k); this.easeYaw *= k;
    if (e.lengthSq() < 1e-5 && Math.abs(this.easeYaw) < 0.01) { e.set(0, 0, 0); this.easeYaw = 0; }
  }

  _seatInput() {
    const input = this.game.input;
    if (!input) return;
    const moving = input.moveX !== 0 || input.moveY !== 0 || input.down('Space') || input.down('KeyC') || input.down('ShiftLeft');
    if (!moving) this.seatArmed = true; // a key still held from walking up does not get you straight up again
    // in the train view the walking keys leave the seat alone: E gets up
    const watching = !!this.sitting.car && this.game.cam?.trainView;
    if (input.hit('KeyE') || (moving && this.seatArmed && !watching)) this.getUp();
  }

  /** The "E  Sit" line, added under whatever else is being offered. Called after the other owners have spoken. */
  seatPrompt() {
    const hud = this.game.hud;
    if (!this.seatFound || this.sitting || this.mode !== 'foot' || !hud?.hint) return;
    const other = hud.hintText || hud.text;
    hud.hint(!other ? SIT : typeof other === 'string' ? `${other}\n${SIT}` : [...other, `\n${SIT}`]); // a list: with line chips (chip.js)
  }

  stand(x, y, z) {
    if (!this.sitting) return;
    const s = this.sitting;
    this.sitting = null;
    this.teleport(x ?? s.pos.x, z ?? s.pos.z, y ?? s.pos.y);
    this.state = 'air'; this.grounded = false;
  }

  // called again by the camera, after whatever owns the seat has moved
  syncSeat() {
    const s = this.sitting;
    if (!s) return;
    const c = s.car;
    if (c) {
      const x = c.x + c.hx * s.v - c.hz * s.u, z = c.z + c.hz * s.v + c.hx * s.u;
      // the car was taken off the line from under us: get up where we are
      if (Math.abs(x - s.pos.x) + Math.abs(z - s.pos.z) > 12) { s.car = null; this.getUp(); return; }
      s.pos.set(x, c.y + c.g * s.v, z);
      s.yaw = wrap(Math.atan2(-c.hx, -c.hz) + s.turn);
    }
    const dx = s.pos.x - this.p.x, dy = s.pos.y - this.p.y, dz = s.pos.z - this.p.z, dyaw = wrap(s.yaw - this.yaw);
    this.p.copy(s.pos); this.prev.copy(this.p); this.pos.copy(this.p); this.last.copy(this.p); this.focus.copy(this.p);
    this.yaw = s.yaw;
    this.root.position.copy(this.p).add(this.ease); this.root.rotation.y = this.yaw + this.easeYaw;
    if (dx || dz || dyaw || (c && dy)) this.game.cam?.carry(dx, dz, dyaw);
  }

  enterVehicle(v) {
    this.vehicle = v; this.mode = v.type; this.state = 'vehicle'; this.riding = false; this.sitting = null;
    this.puffs.visible = false;
  }

  leaveVehicle(x, y, z, vx = 0, vy = 0, vz = 0, yaw = this.yaw) {
    this.mode = 'foot'; this.vehicle = null;
    this.teleport(x, z, y);
    this.v.set(vx, vy, vz); this.vel.copy(this.v);
    this.yaw = yaw; this.state = 'air'; this.grounded = false;
    this.airJumps = 1; this.airDashes = 1;
    this.root.visible = true;
  }

  /* ---------------------------------------------------------------- update */

  update(dt) {
    this.time += dt;
    this.edgeT -= dt;
    if (this.trip) {
      this._travelStep(dt);
      this._animate(dt);
      this._updatePuffs(dt);
      return;
    }
    if (this.mode !== 'foot') {
      this.stamina = Math.min(3, this.stamina + dt / 2.2);
      this._animate(dt);
      this._updatePuffs(dt);
      return;
    }
    if (this.sitting) {
      this.stamina = Math.min(3, this.stamina + dt / 2.2);
      this.syncSeat();
      this._seatInput();
      this._ease(dt);
      this._animate(dt);
      this._updatePuffs(dt);
      return;
    }
    this._ease(dt);
    this._punch(dt);
    if ((this.seatLook -= dt) <= 0) {
      this.seatLook = 0.1;
      this.seatFound = this.grounded && this.state === 'ground' ? this._findSeat() : null;
    }
    if (this.game.input?.hit('KeyE') && this.sitDown()) { this._animate(dt); return; }

    // somebody wrote pos directly
    if (this.pos.distanceToSquared(this.last) > 1e-8) { this.p.copy(this.pos); this.prev.copy(this.pos); }

    const input = this.game.input;
    if (input) {
      if (input.hit('Space')) this.buffer = 0.12;
      if (input.hit('ShiftLeft') || input.hit('ShiftRight')) this.dashReq = true;
      if (input.hit('KeyC') || input.hit('ControlLeft')) this.slideReq = true;
      const yaw = this.game.cam?.yaw ?? 0, s = Math.sin(yaw), c = Math.cos(yaw);
      let x = c * input.moveX - s * input.moveY, z = -s * input.moveX - c * input.moveY;
      const l = Math.hypot(x, z);
      if (l > 1) { x /= l; z /= l; }
      this.wishX = x; this.wishZ = z;
    }

    this.acc += dt;
    while (this.acc >= H - 1e-9) {
      this.prev.copy(this.p);
      this._step(H);
      this.acc -= H;
    }
    const a = clamp(this.acc / H, 0, 1);
    this.pos.lerpVectors(this.prev, this.p, a);
    this.last.copy(this.pos);
    this.focus.set(this.pos.x, this.pos.y + this.stepOff, this.pos.z);
    this.vel.set(this.v.x + (this.riding ? this.platX : 0), this.v.y, this.v.z + (this.riding ? this.platZ : 0));
    this.speed = Math.hypot(this.v.x, this.v.z);
    this._animate(dt);
    this._updatePuffs(dt);
  }

  _floor(x, z, yMax) {
    const a = this.game.col?.floor(x, z, yMax) ?? 0;
    const b = this.game.train?.floorAt?.(x, z, yMax) ?? -Infinity;
    return b > a ? b : a;
  }

  // left click or Q: a jab at whoever is in front, the way the camera looks
  _punch(dt) {
    this.punchT = Math.max(0, (this.punchT ?? 0) - dt);
    const input = this.game.input;
    if (!input || this.punchT > 0 || this.state !== 'ground' || !(input.hit('Mouse0') || input.hit('KeyQ'))) return;
    const d = this.punchDir ??= new THREE.Vector3();
    this.game.camera?.getWorldDirection(d);
    const l = Math.hypot(d.x, d.z) || 1;
    this.yaw = Math.atan2(-d.x, -d.z);
    this.punchT = 0.4;
    const hit = this.game.people?.punch(this.pos.x, this.pos.y, this.pos.z, d.x / l, d.z / l);
    if (hit) this.yaw = Math.atan2(-(hit.x - this.pos.x), -(hit.z - this.pos.z));
    this.game.audio?.burst?.(hit ? 180 : 700, 1, 0.09, hit ? 0.4 : 0.08, 'lowpass');
  }

  _crouchHeld() { const i = this.game.input; return !!i && (i.down('KeyC') || i.down('ControlLeft')); }

  _step(h) {
    const v = this.v, p = this.p, input = this.game.input;
    this.buffer -= h; this.coyote -= h; this.wallT -= h; this.slideCd -= h;
    this.tuckT += h; this.landT += h;
    this.stamina = Math.min(3, this.stamina + h / 2.2);
    this.stepOff *= Math.exp(-16 * h);
    this.waiting = !groundReady(this.game, p.x, p.z);
    if (this.waiting) { v.set(0, 0, 0); return; } // the map has not arrived: hold, never fall
    let wx = this.wishX, wz = this.wishZ;
    const wish = Math.hypot(wx, wz);

    if (this.state === 'mantle') { this._mantleStep(h); return; }
    if (this.state === 'knocked') {
      this.knockT += h; wx = wz = 0;
      if (this.grounded) { const f = Math.exp(-5 * h); v.x *= f; v.z *= f; }
      v.y -= G_DOWN * h;
      this._move(h);
      if (this.knockT > 1.3 && this.grounded) this.state = 'ground';
      return;
    }
    if (this.state === 'swim') { this._swimStep(h, wx, wz, wish); return; }

    let speed = Math.hypot(v.x, v.z);

    // sprint builds up while you keep moving
    if (wish > 0.5 && (speed > 5 || !this.grounded)) this.moveTime += h;
    else if (wish < 0.1 || speed < 4) this.moveTime = 0;
    const run = RUN + (SPRINT - RUN) * clamp((this.moveTime - 0.6) / 0.5, 0, 1);

    if (this.dashReq) {
      this.dashReq = false;
      if (this.stamina >= 1 && this.state !== 'dash' && (this.grounded || this.airDashes > 0)) this._startDash(wish);
    }
    if (this.buffer > 0) this._tryJump(wish);
    if (this.state === 'mantle') return;

    if (this.grounded && this.state !== 'dash' && this.state !== 'slide' && this._crouchHeld() && Math.hypot(v.x, v.z) > 6 &&
      (this.slideReq || this.state === 'air')) this._startSlide();
    this.slideReq = false;
    speed = Math.hypot(v.x, v.z);

    if (this.state === 'dash') {
      this.dashT -= h;
      v.x = this.dashX * DASH_SPEED; v.z = this.dashZ * DASH_SPEED; v.y = 0;
      this.streakT -= h;
      if (this.streakT <= 0) {
        this.streakT = 0.025;
        const side = (Math.random() - 0.5) * 0.7;
        this.emit(p.x - this.dashZ * side, p.y + 0.3 + Math.random() * 1.2, p.z + this.dashX * side, 0, 0, 0,
          0.035, 0.035, 1.3, Math.atan2(this.dashX, this.dashZ), 0.22);
      }
      if (this._crouchHeld() && this.grounded && this.dashT < DASH_TIME * 0.5) this._startSlide();
      else if (this.dashT <= 0) {
        const cap = this.grounded ? (wish > 0.1 ? run : RUN * 0.6) : SPRINT + 0.5;
        v.x = this.dashX * cap; v.z = this.dashZ * cap;
        this.state = this.grounded ? 'ground' : 'air';
      }
    } else if (this.state === 'slide') {
      let s = Math.max(0, speed * Math.exp(-0.45 * h) - 2.2 * h);
      let dx = v.x / (speed || 1), dz = v.z / (speed || 1);
      if (wish > 0.1) {
        dx += wx * 1.6 * h; dz += wz * 1.6 * h;
        const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
      }
      v.x = dx * s; v.z = dz * s;
      if (!this.grounded) this.state = 'air';
      else if (!this._crouchHeld() || s < 5) this.state = 'ground';
    } else if (this.grounded) {
      const tx = wx * run, tz = wz * run;
      // above running speed (landing a dash jump) momentum bleeds off more gently
      const k = wish < 0.05 ? 36 : speed > run + 0.6 ? 9 : 28;
      const f = Math.exp(-k * h);
      v.x = tx + (v.x - tx) * f; v.z = tz + (v.z - tz) * f;
    } else {
      if (wish > 0.05) {
        v.x += wx * 38 * h; v.z += wz * 38 * h;
        const s = Math.hypot(v.x, v.z), cap = Math.max(speed, run * wish);
        if (s > cap) { v.x *= cap / s; v.z *= cap / s; }
      }
      const s = Math.hypot(v.x, v.z);
      if (s > SPRINT) {
        const n = SPRINT + (s - SPRINT) * Math.exp(-0.25 * h);
        v.x *= n / s; v.z *= n / s;
      }
    }

    // gravity (integrated exactly for the constant acceleration)
    let vy0 = v.y;
    if (this.state !== 'dash' && !this.grounded) v.y = Math.max(-55, v.y - (v.y > 0 ? G_UP : G_DOWN) * h);
    else if (this.grounded) { v.y = 0; vy0 = 0; }
    this._move(h, (vy0 + v.y) * 0.5);

    // airborne mantle: pushing into a ledge
    if (!this.grounded && this.state === 'air' && wish > 0.3 && this.wallT > 0.05 && (v.y < 3 || input?.down('Space')) &&
      -(wx * this.wallX + wz * this.wallZ) > 0.5 * wish) this._tryMantle(wx / wish, wz / wish, 0.55);

    // into the water
    if (p.y <= WATER_Y - 0.9 && !this.riding && !this.game.subway?.below && !(this._floor(p.x, p.z, p.y + 0.5) >= WATER_Y)) {
      this.state = 'swim'; this.grounded = false; this.riding = false;
      this.dust(10, 2.5);
      v.y *= 0.35;
    }
  }

  _startDash(wish) {
    let dx, dz;
    if (wish > 0.1) { dx = this.wishX / wish; dz = this.wishZ / wish; }
    else { dx = -Math.sin(this.yaw); dz = -Math.cos(this.yaw); }
    this.stamina -= 1;
    if (!this.grounded) this.airDashes--;
    this.state = 'dash'; this.dashT = DASH_TIME; this.dashX = dx; this.dashZ = dz; this.streakT = 0;
  }

  _startSlide() {
    const v = this.v, s = Math.hypot(v.x, v.z);
    this.state = 'slide';
    if (this.slideCd <= 0 && s < 12) {
      v.x *= 12 / (s || 1); v.z *= 12 / (s || 1);
      this.slideCd = 1.2;
    }
    this.dust(6, 1.5);
  }

  _tryJump(wish) {
    const v = this.v, p = this.p;
    const grounded = this.grounded || this.coyote > 0;
    const fx = wish > 0.2 ? this.wishX / wish : -Math.sin(this.yaw), fz = wish > 0.2 ? this.wishZ / wish : -Math.cos(this.yaw);
    // a ledge in front that is too high to step on: climb it
    if (this.state !== 'dash' && this._tryMantle(fx, fz, grounded ? 1.0 : 0.55)) { this.buffer = 0; return; }
    if (grounded) {
      v.y = JUMP_V;
    } else if (this.wallT > 0 && (this.wallX * this.lastWallX + this.wallZ * this.lastWallZ < 0.7)) {
      const into = v.x * this.wallX + v.z * this.wallZ;
      v.x += this.wallX * (8 - into); v.z += this.wallZ * (8 - into);
      v.y = JUMP_V;
      this.lastWallX = this.wallX; this.lastWallZ = this.wallZ;
      this.airJumps = 1; this.airDashes = 1;
      this.yaw = Math.atan2(-v.x, -v.z);
      this.dust(6, 1.5);
    } else {
      // about to land: keep the press buffered instead of spending the air jump
      if (v.y < 0 && this._floor(p.x, p.z, p.y) > p.y - 0.3) return;
      if (this.airJumps < 1 || this.stamina < 1) return;
      this.airJumps--; this.stamina -= 1;
      v.y = AIRJUMP_V;
      if (wish > 0.2) {
        const s = Math.max(Math.hypot(v.x, v.z), RUN);
        v.x = this.wishX / wish * s; v.z = this.wishZ / wish * s;
      }
      this.tuckT = 0;
      this.dust(6, 2);
    }
    this.buffer = 0; this.coyote = 0; this.grounded = false; this.state = 'air'; this.wallT = 0;
  }

  _tryMantle(dx, dz, reach) {
    const col = this.game.col, p = this.p, q = this.q;
    if (!col) return false;
    const x = p.x + dx * (R + reach * 0.6), z = p.z + dz * (R + reach * 0.6);
    const top = col.floor(x, z, p.y + 2.4);
    const rise = top - p.y;
    if (!(rise > (this.grounded ? 0.9 : 0.5) && rise <= 2.4)) return false;
    // a staircase is for running and jumping up, not climbing: there must be one sheer rise
    const far = Math.hypot(x - p.x, z - p.z);
    let last = p.y, sheer = false;
    for (let d = 0.2; !sheer && d < far + 0.2; d += 0.2) {
      const t = Math.min(d, far), y = col.floor(p.x + dx * t, p.z + dz * t, p.y + 2.4);
      if (y - last > 0.6) sheer = true;
      if (y > -Infinity) last = y;
    }
    if (!sheer) return false;
    if (col.ray(x, top + 0.1, z, 0, 1, 0, 1.6) < 1.6) return false;
    q.set(x, top, z);
    if (col.push(q, 0.25, top + 0.15, top + 1.7)) return false;
    // push() cannot tell that a point deep inside a building is inside, a ray through its wall can
    const len = Math.hypot(x - p.x, z - p.z);
    if (col.ray(p.x, top + 0.6, p.z, dx, 0, dz, len) < len - 0.02) return false;
    this._startMantle(x, top, z, 0.2 + rise * 0.11);
    this.yaw = Math.atan2(-dx, -dz);
    return true;
  }

  _startMantle(x, y, z, dur) {
    this.state = 'mantle'; this.grounded = false; this.mT = 0; this.mDur = dur;
    this.mFrom.copy(this.p); this.mTo.set(x, y, z);
    this.v.set(0, 0, 0);
  }

  _mantleStep(h) {
    this.mT += h;
    const t = clamp(this.mT / this.mDur, 0, 1), up = ease(clamp(t / 0.7, 0, 1)), fw = ease(clamp((t - 0.4) / 0.6, 0, 1));
    const a = this.mFrom, b = this.mTo;
    this.p.set(a.x + (b.x - a.x) * fw, a.y + (b.y - a.y) * up, a.z + (b.z - a.z) * fw);
    if (t >= 1) {
      this.state = 'ground'; this.grounded = true; this.airJumps = 1; this.airDashes = 1; this.lastWallX = this.lastWallZ = 0;
      const dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz) || 1;
      this.v.set(dx / l * 3, 0, dz / l * 3);
    }
  }

  _swimStep(h, wx, wz, wish) {
    const v = this.v, p = this.p, col = this.game.col, input = this.game.input;
    const top = input?.down('ShiftLeft') ? 5 : 3.5;
    this.dashReq = this.slideReq = false;
    const f = Math.exp(-4 * h);
    v.x = wx * top + (v.x - wx * top) * f; v.z = wz * top + (v.z - wz * top) * f;
    // buoyancy: critically damped toward the float height
    v.y += ((SWIM_Y - p.y) * 30 - v.y * 11) * h;
    p.y += v.y * h;
    if (limitToWorld(this.game, p, v) === 1) this.edge();
    p.x += v.x * h; p.z += v.z * h;
    this._collide(p.y + 0.2, p.y + 1.6);
    // shallow shore
    const ground = this._floor(p.x, p.z, p.y + 0.9);
    if (ground > SWIM_Y) { p.y = ground; this.state = 'ground'; this.grounded = true; v.y = 0; return; }

    if (this.buffer > 0 && col) {
      this.buffer = 0;
      // not from under a bridge
      if (col.floor(p.x, p.z, 0.8) >= WATER_Y || col.ray(p.x, p.y + 1.5, p.z, 0, 1, 0, 6) < 6) return;
      const base = wish > 0.2 ? Math.atan2(-wx, -wz) : this.yaw, q = this.q;
      for (let i = 0; i < 8; i++) {
        const a = base + (i & 1 ? 1 : -1) * Math.ceil(i / 2) * Math.PI / 4;
        for (let d = 0.7; d <= 1.6; d += 0.3) {
          const x = p.x - Math.sin(a) * d, z = p.z - Math.cos(a) * d;
          const y = col.floor(x, z, 0.8);
          if (!(y > WATER_Y + 0.5)) continue;
          q.set(x, y, z);
          if (col.push(q, 0.3, y + 0.15, y + 1.7)) continue;
          if (col.ray(p.x, y + 1.25, p.z, -Math.sin(a), 0, -Math.cos(a), d) < d) continue;
          this.yaw = a;
          this._startMantle(x, y, z, 0.75);
          return;
        }
      }
    }
  }

  // moves by v, resolves walls, then finds the ground
  _move(h, vy = this.v.y) {
    const p = this.p, v = this.v, train = this.game.train;
    const oldY = p.y;
    if (limitToWorld(this.game, p, v) === 1) this.edge();
    p.x += v.x * h;
    p.z += v.z * h;
    p.y += vy * h;
    const was = this.grounded;
    const tall = this.state === 'slide' ? 1.0 : TALL;
    // head against an overhang
    if (!was && p.y > oldY && this.game.col && !(this.riding && p.y < -0.3)) {
      const from = oldY + 0.9, len = p.y + tall - from;
      const hit = this.game.col.ray(p.x, from, p.z, 0, 1, 0, len);
      if (hit < len) { p.y = Math.max(oldY, from + hit - tall - 0.02); v.y = 0; }
    }
    // in the air a little more is stepped over, so jumping up a staircase carries you up it
    const step = was ? STEP : AIR_STEP;
    const vx = v.x, vz = v.z;
    if (this._collide(p.y + step, p.y + tall) && was && v.y <= 0) this._stairUp(vx, vz, tall);

    const yMax = Math.max(oldY, p.y) + step;
    const gc = this.game.col ? this.game.col.floor(p.x, p.z, yMax) : 0;
    const gt = train?.floorAt?.(p.x, p.z, yMax) ?? -Infinity;
    // a rider keeps to the car floor even where the street above, or the river bed, is higher
    const aboard = this.riding && gt > -Infinity && p.y - gt < 1.5;
    const g = aboard || gt > gc ? gt : gc;
    let onTrain = false;

    if (was && v.y <= 0 && g >= p.y - STEP && (g >= WATER_Y || g === gt || this.game.subway?.below)) {
      // follow the ground: steps up and small ledges down, hidden by the visual offset
      if (Math.abs(g - p.y) > 0.045) this.stepOff = clamp(this.stepOff + oldY - g, -0.5, 0.5);
      p.y = g; this.grounded = true;
    } else if (v.y <= 0 && g >= p.y && (g >= WATER_Y || g === gt || this.game.subway?.below)) {
      const impact = -v.y;
      p.y = g; v.y = 0; this.grounded = true;
      if (!was) {
        this.landImpact = impact; this.landSeq++; this.landT = 0;
        if (impact > 9) this.dust(8, 2);
        if (this.state === 'air') this.state = 'ground';
        if (this.state !== 'knocked' && this.state !== 'dash' && this._crouchHeld() && Math.hypot(v.x, v.z) > 6) this._startSlide();
      }
    } else {
      this.grounded = false;
      // rising into the next tread: ride up over it
      if (!was && v.y > 0 && g > p.y && g - oldY <= AIR_STEP) {
        this.stepOff = clamp(this.stepOff + p.y - g, -0.5, 0.5);
        p.y = g;
      }
      if (was && v.y <= 0) { this.coyote = 0.1; if (this.state === 'ground' || this.state === 'slide') this.state = 'air'; }
    }
    if (this.grounded) {
      onTrain = gt > -Infinity && (aboard || gt >= gc - 0.02);
      this.coyote = 0.1; this.airJumps = 1; this.airDashes = 1; this.lastWallX = this.lastWallZ = 0;
      if (this.state === 'air') this.state = 'ground';
      if (!onTrain && g >= -0.5) this.safe.copy(p);
    } else if (this.state === 'ground') this.state = 'air';

    // platform frame of reference
    if (train) {
      if (this.riding && !onTrain) {
        const tf = this.grounded ? -Infinity : train.floorAt?.(p.x, p.z, p.y + STEP) ?? -Infinity;
        if (!(tf > -Infinity && p.y - tf < 3.5)) {
          this.riding = false;
          v.x += this.platX; v.z += this.platZ;
        }
      }
      if (onTrain || this.riding) {
        const pv = train.velAt?.(p.x, p.z, p.y);
        if (onTrain) {
          this.platX = pv?.x ?? 0; this.platZ = pv?.z ?? 0;
          if (!this.riding) { this.riding = true; v.x -= this.platX; v.z -= this.platZ; }
        } else if (pv) { this.platX = pv.x; this.platZ = pv.z; }
      }
    } else this.riding = false;

    if (p.y < -30) {
      const s = this.safe;
      this.teleport(s.x, s.z, s.y);
    }
  }

  // Held back by the riser two treads up, the body being wider than a tread: onto the next tread, just ahead, if from
  // there nothing is in the way. (A wall, a fence or a kerb has no such tread in front of it.)
  _stairUp(vx, vz, tall) {
    const col = this.game.col, p = this.p, s = Math.hypot(vx, vz);
    if (!col || s < 0.3 || this.state === 'knocked') return;
    for (let d = 0.05; d < 0.31; d += 0.05) {
      const x = p.x + vx / s * d, z = p.z + vz / s * d, f = col.floor(x, z, p.y + STEP);
      if (!(f > p.y + 0.05)) continue;
      const q = this.q.set(x, f, z);
      // a handrail beside: slide along it, as long as that still gets somewhere
      if (col.push(q, R - 0.01, f + STEP, f + tall) &&
        !(((q.x - p.x) * vx + (q.z - p.z) * vz) / s > 0.03 && col.floor(q.x, q.z, p.y + STEP) >= f - 0.01)) continue;
      this.stepOff = clamp(this.stepOff + p.y - f, -0.5, 0.5);
      p.set(q.x, f, q.z);
      this.v.x = vx; this.v.z = vz;
      return;
    }
  }

  _collide(y0, y1) {
    let hitAny = false;
    const train = this.game.train, p = this.p, v = this.v;
    // below ground the car walls are the only walls: river walls and foundations do not reach into the subway
    const col = this.riding && p.y < -0.3 ? null : this.game.col;
    let ax = 0, az = 0;
    for (let i = 0; i < 4; i++) {
      const x = p.x, z = p.z;
      let hit = col ? col.push(p, R, y0, y1) : false;
      if (train?.push?.(p, R, y0, y1)) hit = true;
      if (!hit) break;
      hitAny = true;
      let nx = p.x - x, nz = p.z - z;
      const l = Math.hypot(nx, nz);
      if (l < 1e-6) break;
      nx /= l; nz /= l;
      const d = v.x * nx + v.z * nz;
      if (d < 0) { v.x -= nx * d; v.z -= nz * d; }
      // wedged between two walls: do not slide back into the first one
      if ((ax || az) && v.x * ax + v.z * az < -1e-6) { v.x = 0; v.z = 0; }
      ax = nx; az = nz;
      this.wallX = nx; this.wallZ = nz; this.wallT = 0.15;
      if (this.state === 'dash' && nx * this.dashX + nz * this.dashZ < -0.9) this.dashT = Math.min(this.dashT, 0.03);
    }
    return hitAny;
  }

  /* ---------------------------------------------------------------- animation */

  _set(bone, x, y = 0, z = 0) {
    const t = this.tgt, i = bone * 3;
    t[i] = x; t[i + 1] = y; t[i + 2] = z;
  }

  // two bone IK in the side plane: ankle target f metres ahead of the hip, `drop` metres below it
  _leg(left, f, drop, toe = 0) {
    const L1 = 0.42, L2 = 0.41;
    const d = clamp(Math.hypot(f, drop), 0.12, L1 + L2 - 0.002);
    const bend = Math.PI - Math.acos(clamp((L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2), -1, 1));
    const a = Math.atan2(f, drop) + Math.acos(clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1));
    this._set(left ? P.thighL : P.thighR, a, 0, left ? -0.02 : 0.02);
    this._set(left ? P.shinL : P.shinR, -bend);
    this._set(left ? P.footL : P.footR, bend - a + toe);
  }

  _arms(lx, lz, le, rx, rz, re) {
    this._set(P.upperArmL, lx, 0, -lz); this._set(P.foreArmL, le);
    this._set(P.upperArmR, rx, 0, rz); this._set(P.foreArmR, re);
  }

  _pose(dt) {
    const t = this.tgt, v = this.v, s = this.speed, time = this.time;
    t.fill(0);
    let id = this.state;
    if (this.mode !== 'foot' || this.sitting) id = 'sit';
    else if (id === 'air') id = this.tuckT < 0.38 ? 'tuck' : v.y > 1 ? 'jump' : 'fall';
    else if (id === 'ground' && !this.grounded) id = 'fall';

    switch (id) {
      case 'ground': {
        const w = clamp(s / 2.5, 0, 1);
        const cycle = 1.25 + 0.27 * s;
        this.phase = (this.phase + s * dt / cycle) % 1;
        const duty = clamp(0.64 / cycle, 0.17, 0.6), travel = duty * cycle;
        const breathe = Math.sin(time * 1.9);
        const hip = -0.004 - w * (0.052 + 0.024 * Math.cos(this.phase * Math.PI * 4 - duty * 6)) + breathe * 0.004 * (1 - w);
        t[HIP] = hip;
        for (let i = 0; i < 2; i++) {
          const ph = (this.phase + i * 0.5) % 1;
          let f, lift = 0, toe = 0;
          if (ph < duty) f = travel * (0.5 - ph / duty);
          else {
            const u = (ph - duty) / (1 - duty);
            f = travel * (ease(u) - 0.5) - Math.sin(u * Math.PI * 2) * 0.026 * Math.min(s, 9); // reach further in the air
            lift = Math.sin(Math.PI * Math.pow(u, 0.75)) * (0.07 + 0.03 * s);
            toe = -Math.sin(Math.PI * u) * 0.5;
          }
          const idleF = i ? -0.035 : 0.04;
          this._leg(i === 0, idleF * (1 - w) + f * w, 0.828 + hip - lift * w, toe * w);
        }
        const sw = Math.cos(this.phase * Math.PI * 2), amp = w * clamp(0.25 + s * 0.085, 0, 1.05);
        const el = 0.2 + 1.15 * clamp(s / 8, 0, 1);
        this._arms(-sw * amp - 0.05 * w, 0.09 + 0.02 * breathe * (1 - w), el + (-sw) * 0.25 * w,
          sw * amp - 0.05 * w, 0.09 + 0.02 * breathe * (1 - w), el + sw * 0.25 * w);
        this._set(P.hips, 0, sw * 0.12 * w, 0);
        this._set(P.chest, -w * (0.06 + 0.02 * s) - this.lean + breathe * 0.015, -sw * 0.24 * w, 0);
        this._set(P.head, w * (0.04 + 0.016 * s) + this.lean * 0.6, sw * 0.12 * w, 0);
        if (this.punchT > 0.15) { // the right arm straight out
          this._arms(-sw * amp, 0.12, el, 1.55, 0.05, 0.05);
          this._set(P.chest, -0.1, 0.35, 0);
        }
        break;
      }
      case 'jump':
        t[HIP] = 0;
        this._leg(true, 0.2, 0.55, -0.2); this._leg(false, -0.18, 0.74, -0.6);
        this._arms(1.1, 0.35, 0.9, -0.55, 0.3, 0.7);
        this._set(P.chest, -0.14); this._set(P.head, 0.08);
        break;
      case 'fall': {
        const f = Math.sin(time * 9) * 0.05;
        this._leg(true, 0.16, 0.72, -0.15); this._leg(false, -0.1, 0.78, -0.35);
        this._arms(0.35 + f, 1.0, 0.55, 0.2 - f, 1.05, 0.5);
        this._set(P.chest, -0.06); this._set(P.head, -0.1);
        break;
      }
      case 'tuck':
        t[HIP] = 0.08;
        this._leg(true, 0.34, 0.34, 0.2); this._leg(false, 0.24, 0.38, 0.1);
        this._arms(0.85, 0.25, 1.5, 0.85, 0.25, 1.5);
        this._set(P.chest, -0.55); this._set(P.head, 0.25);
        break;
      case 'dash':
        t[HIP] = -0.12; t[PITCH] = -0.3;
        this._leg(true, 0.3, 0.55, 0); this._leg(false, -0.46, 0.62, -0.7);
        this._arms(-1.15, 0.25, 0.3, -1.0, 0.35, 0.45);
        this._set(P.chest, -0.35); this._set(P.head, 0.45);
        break;
      case 'slide':
        t[HIP] = -0.62; t[PITCH] = 0.42;
        this._leg(true, 0.76, 0.12, 0.35); this._leg(false, 0.34, 0.22, 0.1);
        this._arms(-0.9, 0.5, 0.35, 0.55, 0.45, 0.9);
        this._set(P.chest, 0.12, -0.15, 0); this._set(P.head, -0.45);
        break;
      case 'mantle': {
        const u = clamp(this.mT / this.mDur, 0, 1);
        const reach = 2.7 - 2.4 * ease(u);
        this._arms(reach, 0.2, 0.3 + Math.sin(u * Math.PI) * 1.2, reach, 0.2, 0.3 + Math.sin(u * Math.PI) * 1.2);
        this._leg(true, 0.28, 0.72 - 0.3 * Math.sin(u * Math.PI)); this._leg(false, 0, 0.82);
        this._set(P.chest, -0.3 * Math.sin(u * Math.PI)); this._set(P.head, 0.15);
        break;
      }
      case 'swim': {
        const w = clamp(s / 2.5, 0, 1);
        this.phase = (this.phase + dt * (0.6 + 0.3 * w)) % 1;
        const a = this.phase * Math.PI * 2, kick = Math.sin(a * 3);
        t[HIP] = -0.03 + Math.sin(time * 2) * 0.03 + 0.28 * w;
        t[PITCH] = -1.3 * w;
        this._leg(true, 0.12 + kick * 0.22, 0.72 + 0.08 * (1 - w), -0.7);
        this._leg(false, 0.12 - kick * 0.22, 0.72 + 0.08 * (1 - w), -0.7);
        const scull = Math.sin(a * 2) * 0.3;
        this._arms(w * (1.5 + Math.sin(a) * 1.4) + (1 - w) * (0.7 + scull), 0.25 * w + (1 - w) * (0.9 + scull), 0.5 + (1 - w) * 0.6,
          w * (1.5 - Math.sin(a) * 1.4) + (1 - w) * (0.7 - scull), 0.25 * w + (1 - w) * (0.9 - scull), 0.5 + (1 - w) * 0.6);
        this._set(P.chest, 0.2 * w, Math.sin(a) * 0.2 * w, 0); this._set(P.head, 0.85 * w);
        break;
      }
      case 'knocked': {
        const k = this.knockT, down = k < 0.95 ? clamp(k / 0.35, 0, 1) : 1 - ease(clamp((k - 0.95) / 0.35, 0, 1));
        t[HIP] = -0.74 * down; t[PITCH] = 1.45 * down;
        this._leg(true, 0.3 * down, 0.8 - 0.2 * down); this._leg(false, 0.05, 0.83 - 0.1 * down);
        this._arms(0.6 * down, 1.3 * down + 0.1, 0.4, -0.3 * down, 1.1 * down + 0.1, 0.5);
        this._set(P.head, -0.2 * down);
        break;
      }
      case 'sit': {
        const drive = this.mode !== 'foot';
        t[HIP] = -0.4;
        this._leg(true, 0.4, 0.42); this._leg(false, 0.4, 0.42);
        this._arms(drive ? 0.7 : 0.25, 0.1, drive ? 0.75 : 0.85, drive ? 0.7 : 0.25, 0.1, drive ? 0.75 : 0.85);
        this._set(P.chest, 0.06 + Math.sin(time * 1.7) * 0.012); this._set(P.head, -0.04);
        break;
      }
    }
    return id;
  }

  // Legs in a slide and swinging arms reach past the collision circle: the drawn body gives way, not the movement.
  _keepLimbsOut(dt) {
    const col = this.game.col, o = this.limbOff ??= new THREE.Vector2(), q = this.limbTmp ??= new THREE.Vector3();
    let x = 0, z = 0;
    const at = this.limbAt ??= new THREE.Vector3();
    for (let i = 0; col && i < LIMBS.length; i++) {
      const l = LIMBS[i], m = l[4];
      q.set(l[1], l[2], l[3]).applyMatrix4(this.bones[l[0]].matrixWorld).multiply(this.mesh.scale).applyQuaternion(this.root.quaternion);
      const d = Math.hypot(q.x, q.z);
      if (d < 0.05 || d + m <= R - 0.1) continue; // well inside the circle that walls are kept out of
      const y = this.root.position.y + Math.max(0.06, q.y), dx = q.x / d, dz = q.z / d;
      // thin walls too: railings
      const hit = col.ray(this.pos.x, y, this.pos.z, dx, 0, dz, d + m, 0);
      let cx = 0, cz = 0;
      if (hit < d + m) {
        // out along the face of what is in the way, so that nothing slides the body along it or into another
        at.set(this.pos.x + dx * (hit - 0.005), y, this.pos.z + dz * (hit - 0.005));
        if (col.push(at, 0.02, y - 0.04, y + 0.04)) {
          const push = Math.min(0.75, (this.pos.x + dx * hit - this.pos.x - q.x) * col.nx + (this.pos.z + dz * hit - this.pos.z - q.z) * col.nz + m);
          if (push > 0) { cx = col.nx * push; cz = col.nz * push; }
        } else { // a slope or a ceiling: straight back
          const push = Math.min(0.75, d + m - hit);
          cx = -dx * push; cz = -dz * push;
        }
      } else { // nothing between: but the limb may run alongside one
        const ax = this.pos.x + q.x, az = this.pos.z + q.z;
        at.set(ax, y, az);
        if (col.push(at, m, y - 0.04, y + 0.04)) { cx = at.x - ax; cz = at.z - az; }
      }
      if (Math.abs(cx) > Math.abs(x)) x = cx;
      if (Math.abs(cz) > Math.abs(z)) z = cz;
    }
    const k = Math.exp(-12 * dt);
    // at once when a wall asks for more or from the other side, gently back
    o.x = Math.abs(x) > Math.abs(o.x) || x * o.x < 0 ? x : o.x * k + x * (1 - k);
    o.y = Math.abs(z) > Math.abs(o.y) || z * o.y < 0 ? z : o.y * k + z * (1 - k);
    // never so far that the body backs into what is behind it
    const len = o.length();
    if (col && len > 0.02) {
      const hit = col.ray(this.pos.x, this.pos.y + 1, this.pos.z, o.x / len, 0, o.y / len, len + 0.33, 0);
      if (hit < len + 0.33) o.multiplyScalar(Math.max(0, hit - 0.33) / len);
    }
    this.root.position.x += o.x; this.root.position.z += o.y;
  }

  _animate(dt) {
    if (dt <= 0) return;
    const v = this.v, s = this.speed, onFoot = this.mode === 'foot' && !this.sitting;

    if (onFoot) {
      if (this.state !== 'mantle' && this.state !== 'knocked') {
        let want = null;
        if (this.state === 'dash') want = Math.atan2(-this.dashX, -this.dashZ);
        else if (s > 0.8 && (this.wishX || this.wishZ || this.state === 'slide')) want = Math.atan2(-v.x, -v.z);
        if (want !== null) this.yaw = wrap(this.yaw + wrap(want - this.yaw) * damp(18, dt));
      }
      const turn = wrap(this.yaw - this.prevYaw) / dt;
      const acc = (s - this.prevSpeed) / dt;
      const g = this.grounded && this.state === 'ground';
      this.lean += (clamp(g ? acc * 0.006 : 0, -0.18, 0.22) - this.lean) * damp(9, dt);
      this.roll += (clamp(g || this.state === 'slide' ? turn * s * 0.0045 : 0, -0.25, 0.25) - this.roll) * damp(10, dt);
    } else { this.lean = 0; this.roll = 0; }
    this.prevYaw = this.yaw; this.prevSpeed = s;

    const id = this._pose(dt);
    if (id !== this.poseId) {
      this.from.set(this.cur);
      this.fade = this.poseId ? 0 : 1;
      this.fadeDur = this.sitting || this.poseId === 'sit' ? 0.35 : id === 'dash' || id === 'jump' ? 0.07 : id === 'ground' || id === 'sit' ? 0.11 : 0.15;
      this.poseId = id;
    }
    this.fade = Math.min(1, this.fade + dt / this.fadeDur);
    const k = ease(this.fade), cur = this.cur;
    for (let i = 0; i < POSE; i++) cur[i] = this.from[i] + (this.tgt[i] - this.from[i]) * k;

    // landing squash, additive: hips drop while the feet stay put
    let squash = 0;
    if (onFoot && this.landT < 0.5 && this.grounded) {
      const amp = clamp((this.landImpact - 4) / 22, 0, 0.34), u = this.landT / 0.07;
      squash = amp * u * Math.exp(1 - u);
    }
    const bones = this.bones;
    for (let i = 0; i < NB; i++) bones[i].rotation.set(cur[i * 3], cur[i * 3 + 1], cur[i * 3 + 2]);
    bones[0].position.y = PIVOTS[0][1] + cur[HIP] - squash;
    bones[0].rotation.x += cur[PITCH];
    if (squash > 0.001) {
      const bend = squash * 3.2;
      for (let i = 0; i < 2; i++) {
        bones[i ? P.thighR : P.thighL].rotation.x += bend * 0.9;
        bones[i ? P.shinR : P.shinL].rotation.x -= bend * 1.8;
        bones[i ? P.footR : P.footL].rotation.x += bend * 0.9;
      }
      bones[P.chest].rotation.x -= squash * 1.4;
      bones[P.upperArmL].rotation.z -= squash; bones[P.upperArmR].rotation.z += squash;
    }
    // just after a step up the body is still drawn low and rising: bend the knees so the feet stay on the step
    if (onFoot && this.grounded && this.stepOff < -0.03) {
      const t = Math.acos(1 - Math.min(0.5, -this.stepOff) / 0.83);
      for (let i = 0; i < 2; i++) {
        bones[i ? P.thighR : P.thighL].rotation.x += t;
        bones[i ? P.shinR : P.shinL].rotation.x -= t * 2;
        bones[i ? P.footR : P.footL].rotation.x += t;
      }
    }

    // the bones are outside the scene graph, so nothing else brings their matrices up to date
    bones[0].updateMatrixWorld(true);

    const dashing = onFoot && this.state === 'dash';
    const m = this.mesh.scale;
    m.z += ((dashing ? 1.14 : 1) - m.z) * damp(30, dt);
    m.y += ((dashing ? 0.96 : 1) - squash * 0.25 - m.y) * damp(30, dt);

    if (onFoot || this.sitting) {
      this.root.visible = true;
      this.root.position.set(this.pos.x + this.ease.x, this.pos.y + this.stepOff + this.ease.y, this.pos.z + this.ease.z);
      this.root.rotation.set(0, this.yaw + this.easeYaw, this.roll, 'YXZ');
      if (onFoot && this.state !== 'mantle') this._keepLimbsOut(dt);
    }
  }
}
