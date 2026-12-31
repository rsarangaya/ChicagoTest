// Third person chase camera. Mouse rotation is applied raw; only the pivot position is eased.
import * as THREE from 'three/webgpu';
import { WATER_Y } from './player.js';
import { forProps } from './vehicles.js';
import { CAR_KINDS } from './body.js';
import { pointAt, FLOOR, HALF_L, HALF_W, LEN } from './train.js';

// dist behind, pivot height above the focus, shoulder offset to the right, fov, pivot follow rate
const PROFILES = {
  foot: { dist: 4.2, height: 1.6, shoulder: 0.6, fov: 70, k: 24 },
  aim: { dist: 2.3, height: 1.65, shoulder: 0.75, fov: 54, k: 30 }, // the right button, with a gun
  car: { dist: 6.6, height: 1.75, shoulder: 0, fov: 68, k: 16 },
  boat: { dist: 9.5, height: 2.3, shoulder: 0, fov: 70, k: 12 },
  heli: { dist: 14, height: 2.6, shoulder: 0, fov: 70, k: 10 },
  interior: { dist: 1.9, height: 1.62, shoulder: 0.32, fov: 76, k: 30 },
  ride: { dist: 9, height: 2.6, shoulder: 0, fov: 68, k: 14 },
  train: { dist: 19, height: 3.2, shoulder: 0, fov: 66, k: 30 }, // the car ridden in, seen from outside (V)
};
// the train view looks down on the ends, where its own cars are in the way, and may look up a little from the side
const END_PITCH = -0.23, SIDE_PITCH = 0.1, END_ARC = 20 * Math.PI / 180, SIDE_ARC = 45 * Math.PI / 180;
// in the train view: walking this long ends it, so does being out of the train this long; clear of a tunnel mouth this long brings it back
const WALK_END = 0.25, ASHORE = 0.4, CLEAR = 0.3;
const ROOF = 0.3, CELL = 2, ORIGIN = new THREE.Vector3(); // clear of station roofs, and the grid they are looked up in
const WALK = ['Space', 'ShiftLeft', 'ShiftRight', 'KeyC'];
const KEYS = ['dist', 'height', 'shoulder', 'fov', 'k'];
const cellKey = (x, z) => (x + 32768) * 65536 + z + 32768;
const wrap = (a) => a - Math.PI * 2 * Math.floor((a + Math.PI) / (Math.PI * 2));
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const damp = (k, dt) => 1 - Math.exp(-k * dt);
// boom rays end at these offsets (right, up): the centre and a little more than the corners of the near plane
const OFFS = [0, 0, 0.45, 0.27, -0.45, 0.27, 0.45, -0.27, -0.45, -0.27];
const NEAR = 0.35, CLOSE = 0.14;

const BASE_SENSITIVITY = 0.0022; // radians per pixel

export class CameraRig {
  constructor(game) {
    this.game = game;
    this.camera = game.camera;
    // model-view matrices computed on the CPU in doubles: no vertex jitter many kilometres from the origin
    if (game.renderer && 'highPrecision' in game.renderer) game.renderer.highPrecision = true;
    this.yaw = 0;
    this.pitch = -0.12;
    this.sensScale = 1;
    try {
      const store = globalThis.localStorage;
      const s = Number(store?.getItem('chicago.sensitivity')), old = Number(store?.getItem('mouseSensitivity'));
      if (s > 0) this.sensScale = s;
      if (old > 0) { // the earlier second setting, folded into the one scale
        this.sensScale *= old / BASE_SENSITIVITY;
        store.removeItem('mouseSensitivity');
        store.setItem('chicago.sensitivity', String(this.sensScale));
      }
    } catch { /* storage blocked */ }
    this.sensScale = Math.max(0.2, Math.min(3, this.sensScale));
    this.sensitivity = BASE_SENSITIVITY * this.sensScale;
    this.invertY = false;
    this.p = { ...PROFILES.foot };
    this.car = { ...PROFILES.car }; // the car profile, fitted to the car being driven
    this.pivot = new THREE.Vector3();
    this.last = new THREE.Vector3();
    this.tmp = new THREE.Vector3();
    this.dist = PROFILES.foot.dist;
    this.kick = 0; this.speedFov = 0;
    this.ridden = null; this.riddenNone = true; this.heading = 0; this.settle = false;
    this.landSeq = 0; this.dipT = 10; this.dipAmp = 0;
    this.ready = false;
    this.mode = 'foot';
    // the train view: on or not, the car it looks at, and the look to come back to
    this.trainView = false; this.trainSeen = false; this.tunnelView = false; this.armed = false; this.off = 9;
    this.held = 0; this.walled = false; this.soft = false; this.clear = 0; this.train3 = null; this.turned = 0;
    this.car3 = null; this.carAt = new THREE.Vector3(); this.backYaw = 0; this.backPitch = 0;
    this.q = { x: 0, y: 0, z: 0 };
    this.duck = 0; this.top = { hard: 0, ease: 0 }; this.roofs = new Map(); this.tri = new THREE.Triangle(); this.at = new THREE.Vector3(); this.nearest = new THREE.Vector3();
    this.lift = 0;       // height added to clear a car, or taken off to duck under a tree
    this.drop = 0;       // how far the boom is lowered to stay under a deck
    this.want = 0; this.short = 0; this.eye = new THREE.Vector3(); this.push = new THREE.Vector3();
    this.tree = (x, z, r, m, o, isTree) => { if (isTree) this._underTree(x, z, m, o); };
  }

  // the camera at this.eye ducks under a leaf crown it would be in
  _underTree(x, z, m, o) {
    const p = this.eye, s = Math.hypot(m[o], m[o + 2]), sy = m[o + 5], R = 1.75 * s + 0.3;
    const dx = p.x - x, dz = p.z - z, r2 = dx * dx + dz * dz;
    if (r2 >= R * R) return;
    const cy = m[o + 13] + 3.7 * sy, half = Math.sqrt(R * R - r2) * sy / s;
    if (p.y > cy - half - 0.1 && p.y < cy + half + 1) this.want = Math.min(this.want, cy - half - 0.15 - p.y);
  }

  // raise over a car or bus the camera would be in: (x, z) its middle, (hx, hz) its heading
  _overCar(x, z, hx, hz, half, top) {
    const p = this.eye, dx = p.x - x, dz = p.z - z;
    if (Math.abs(dx * hx + dz * hz) > half + 0.4 || Math.abs(dz * hx - dx * hz) > 1.5 || p.y > top + 0.3 || p.y < top - 2.5) return; // nor one on a deck overhead
    this.want = Math.max(this.want, top + 0.3 - p.y);
  }

  // what moves or grows: parked and passing cars, then trees
  _clear(g, player) {
    this.want = 0;
    const p = this.eye, list = g.vehicles?.list;
    for (let i = 0; list && i < list.length; i++) {
      const v = list[i];
      if (v === player.vehicle || v.type !== 'car' || Math.abs(v.pos.x - p.x) > 4 || Math.abs(v.pos.z - p.z) > 4) continue;
      this._overCar(v.pos.x, v.pos.z, -Math.sin(v.yaw), -Math.cos(v.yaw), 2.3, v.pos.y + 1.5);
    }
    const T = g.traffic, parked = T?.parked;
    for (let i = 0; parked && i < parked.n; i++) {
      const x = parked.pos[i * 4], z = parked.pos[i * 4 + 1];
      if (Math.abs(x - p.x) < 4 && Math.abs(z - p.z) < 4) this._overCar(x, z, parked.pos[i * 4 + 2], parked.pos[i * 4 + 3], CAR_KINDS[parked.kind?.[i] ?? 0].length / 2, (parked.y?.[i] ?? 0) + CAR_KINDS[parked.kind?.[i] ?? 0].height - 0.1);
    }
    for (let i = 0; T?.cars && i < T.total; i++) {
      const c = T.cars[i];
      if (c.active && Math.abs(c.x - p.x) < 8 && Math.abs(c.z - p.z) < 8) this._overCar(c.x, c.z, c.hx, c.hz, c.half, (c.y ?? 0) + (c.half > 3 ? 3.2 : 1.5));
    }
    if (this.want === 0 && !player.vehicle) forProps(g.city, p.x, p.z, 6, this.tree);   // 6: the widest park crown reaches 5.2 m
    return this.want;
  }

  /** 1 is the default; 0.2 to 3. Kept between visits. */
  setSensitivityScale(scale) {
    if (!(scale > 0)) return;
    this.sensScale = Math.max(0.2, Math.min(3, scale));
    this.sensitivity = BASE_SENSITIVITY * this.sensScale;
    try { globalThis.localStorage?.setItem('chicago.sensitivity', String(this.sensScale)); } catch { /* storage blocked */ }
  }

  // V while riding: the train from outside, or the hero inside. Once on it stays on until V, getting off, or
  // walking on purpose: a brief touch, E, F or a moment out of the car (doors, gangway, turn-back) do not end it.
  _trainKeys(dt) {
    const g = this.game, P = g.player, input = g.input, ride = g.train?.riding?.train;
    const aboard = P.mode === 'foot' && P.state !== 'knocked' && (!P.sitting || !!P.sitting.car) && !!ride;
    if (aboard && this.off > 5) g.hud?.toast?.('V  train view');
    this.off = aboard ? 0 : this.off + dt;
    // walking: not from a seat, where the keys do nothing, nor a stick leaning a little
    let walking = !!input && !P.sitting && Math.hypot(input.moveX, input.moveY) > 0.5;
    for (let i = 0; !P.sitting && i < WALK.length; i++) walking ||= !!input?.down?.(WALK[i]);
    if (aboard && (this.trainView || input?.hit?.('KeyV'))) {
      // the car the hero is in
      const cars = ride.cars;
      let car = P.sitting?.car, best = Infinity;
      for (let i = 0; !P.sitting && i < cars.length; i++) { const d = (cars[i].x - P.pos.x) ** 2 + (cars[i].z - P.pos.z) ** 2; if (d < best) { best = d; car = cars[i]; } }
      // turned back at the end of the line: the car now heads the other way, the look inside stays where it was
      if (this.trainView && car === this.car3 && car.turned !== this.turned) this.backYaw = wrap(this.backYaw + Math.PI);
      this.car3 = car; this.turned = car.turned; this.train3 = ride;
    }
    if (!this.trainView) {
      if (aboard && input?.hit?.('KeyV') && !g.hud?.full) {
        this.trainView = true; this.armed = false; this.held = 0; this.walled = this.soft = false;
        this.backYaw = wrap(this.yaw - this._behind()); this.backPitch = this.pitch; // the look inside, against the car
        this.yaw = this._behind(); this.pitch = -0.25;
      }
    } else {
      this.held = walking && this.armed ? this.held + dt : 0;
      const c = this.car3;
      const left = !aboard && (this.off > ASHORE || P.mode !== 'foot' || !this.train3.active || Math.hypot(c.x - P.pos.x, c.z - P.pos.z) > 40);
      if (left || input?.hit?.('KeyV') || this.held >= WALK_END) {
        this.trainView = false; this.ready = false;
        this.yaw = wrap(this._behind() + this.backYaw); this.pitch = this.backPitch;
      }
    }
    if (!walking) this.armed = true; // a key still held from getting here does not end it
  }

  // the yaw that looks the way the car is heading
  _behind() { return Math.atan2(-this.car3.hx, -this.car3.hz); }

  // how high the eye has to be over the trains about (this one's cars in a curve, the other track's): hard over a
  // car's own outline, eased in from beside it
  _carTop(x, y, z) {
    const trains = this.game.train.trains, out = this.top;
    out.hard = out.ease = -Infinity;
    for (let n = 0; n < trains.length; n++) {
      const t = trains[n];
      if (!t.active) continue;
      for (let i = 0; i < t.cars.length; i++) {
        const c = t.cars[i], along = (x - c.x) * c.hx + (z - c.z) * c.hz, side = Math.abs((z - c.z) * c.hx - (x - c.x) * c.hz);
        const over = clamp((HALF_W + 1.8 - side) / 1.2, 0, 1) * clamp((HALF_L + 1.8 - Math.abs(along)) / 1.2, 0, 1);
        if (!over) continue;
        const top = c.y + c.g * along + 3.1, under = c.y - 2; // a train on a deck below or above is not in the way
        if (y < under) continue;
        if (over === 1) out.hard = Math.max(out.hard, top);
        out.ease = Math.max(out.ease, under + (top - under) * over);
      }
    }
    return out;
  }

  _blocked(col, x, y, z, top, ax, ay, az) {
    if (y < top - 0.01 || this._roofNear(x, y, z)) return true;
    if (!col) return false;
    const floor = col.floor(x, z, y + 0.1);
    if (floor > -Infinity && y < floor + 0.4) return true;
    this.push.set(x, y, z);
    if (col.push(this.push, 0.16, y - 0.1, y + 0.1)) return true;
    const len = Math.hypot(x - ax, y - ay, z - az);
    return len > 1 && col.ray(ax, ay, az, (x - ax) / len, (y - ay) / len, (z - az) / len, len) < len - 0.05;
  }

  // is a roof or deck of a station within ROOF of the point? Each station mesh is put in a grid the first time it is near.
  _roofNear(x, y, z) {
    const meshes = this.game.scene?.userData?.roofs;
    if (!meshes) return false;
    for (let m = 0; m < meshes.length; m++) {
      const mesh = meshes[m], geo = mesh.geometry, off = mesh.parent?.isLOD ? mesh.parent.position : ORIGIN;
      if (!geo.boundingSphere) geo.computeBoundingSphere();
      const ball = geo.boundingSphere, p = this.at.set(x - off.x, y - off.y, z - off.z);
      if (p.distanceTo(ball.center) > ball.radius + ROOF) continue;
      let grid = this.roofs.get(mesh);
      if (!grid) this.roofs.set(mesh, (grid = this._roofGrid(geo)));
      const list = grid.get(cellKey(Math.floor(p.x / CELL), Math.floor(p.z / CELL)));
      if (!list) continue;
      const at = geo.attributes.position, tri = this.tri;
      for (let n = 0; n < list.length; n++) {
        const i = list[n];
        tri.a.fromBufferAttribute(at, i); tri.b.fromBufferAttribute(at, i + 1); tri.c.fromBufferAttribute(at, i + 2);
        if (tri.closestPointToPoint(p, this.nearest).distanceToSquared(p) < ROOF * ROOF) return true;
      }
    }
    return false;
  }

  // the wide, flattish triangles only: posts and rails passing by do not count
  _roofGrid(geo) {
    const grid = new Map(), at = geo.attributes.position, { a, b, c } = this.tri, up = new THREE.Vector3();
    for (let i = 0; i < at.count; i += 3) {
      a.fromBufferAttribute(at, i); b.fromBufferAttribute(at, i + 1); c.fromBufferAttribute(at, i + 2);
      if (this.tri.getArea() < 0.5 || Math.abs(this.tri.getNormal(up).y) < 0.5) continue;
      const x0 = Math.floor((Math.min(a.x, b.x, c.x) - ROOF) / CELL), x1 = Math.floor((Math.max(a.x, b.x, c.x) + ROOF) / CELL);
      const z0 = Math.floor((Math.min(a.z, b.z, c.z) - ROOF) / CELL), z1 = Math.floor((Math.max(a.z, b.z, c.z) + ROOF) / CELL);
      for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
        const key = cellKey(x, z), list = grid.get(key);
        if (list) list.push(i); else grid.set(key, [i]);
      }
    }
    return grid;
  }

  snap(yaw) { if (yaw !== undefined) this.yaw = yaw; this.ready = false; }

  // called by the player when a platform moves under it
  carry(dx, dz, dyaw = 0) {
    this.pivot.x += dx; this.pivot.z += dz; this.last.x += dx; this.last.z += dz;
    this.yaw += dyaw;
    const c = this.camera;
    if (c) { c.position.x += dx; c.position.z += dz; }
  }

  update(dt) {
    const g = this.game, player = g.player, input = g.input, cam = this.camera;
    if (!player || !cam || dt <= 0) return;
    player.syncSeat?.();
    player.seatPrompt?.(); // after the trains and vehicles have said theirs, before the HUD draws
    this._trainKeys(dt);
    let f = player.focus;

    // which profile
    let mode = player.mode;
    let roofY = Infinity;
    if (mode === 'foot') {
      if (player.sitting?.car) {
        mode = 'interior';
        const top = g.train?.floorAt?.(f.x, f.z, f.y + 4.6);
        if (top > f.y + 1.8) roofY = top;
      } else if (player.sitting) mode = player.sitting.bench ? 'foot' : player.sitting.interior ? 'interior' : 'ride';
      else if (player.riding && g.train?.floorAt) {
        const top = g.train.floorAt(f.x, f.z, f.y + 4.6);
        if (top > f.y + 1.8) { mode = 'interior'; roofY = top; }
      }
    }
    // from outside the train: unless it is passing into or out of a tunnel, where there is no room for that. The view
    // stays on meanwhile, inside, and draws out again by itself once it has been clear for a moment.
    let tunnel = false;
    if (this.trainView) {
      const t = this.train3, at = t.s - HALF_L;
      tunnel = !!g.train.under;
      if (!tunnel && !(pointAt(t.line, at, this.q).y >= 0 && pointAt(t.line, t.s - LEN - 15, this.q).y >= 0)) { this.walled = this.soft = true; this.clear = 0; }
      else if (this.walled && (tunnel || (this.clear += dt) > CLEAR)) this.walled = false;
      if (!this.walled) {
        mode = 'train'; roofY = Infinity;
        const c = this.car3;
        f = this.carAt.set(c.x, c.y, c.z);
      }
    }
    const seen = mode === 'train';
    // a cut, not a glide through the walls: but coming back by itself it draws out from close, softly
    if (seen !== this.trainSeen) { if (!(seen && this.soft)) this.ready = false; this.trainSeen = seen; }
    if (seen && this.tunnelView && !tunnel) this.dist = PROFILES.foot.dist; // out of the tunnel: the same
    this.tunnelView = seen && tunnel;
    this.mode = mode;
    let want = mode === 'foot' && player.aiming ? PROFILES.aim : PROFILES[mode] ?? PROFILES.foot;
    const p = this.p;
    if (mode === 'car' && player.vehicle) {
      // further back and higher for a long or tall car, closer and lower for a low one
      const k = CAR_KINDS[player.vehicle.kind] ?? CAR_KINDS[0];
      want = this.car;
      want.dist = PROFILES.car.dist + (k.length - 4.5) * 0.9;
      want.height = PROFILES.car.height + (k.height - 1.45) * 0.8;
    }
    if (player.gunUp) this.aimT = 0.3; else if (this.aimT > 0) this.aimT -= dt;
    const a = this.ready ? damp(this.aimT > 0 ? 16 : mode === 'interior' ? 9 : 5, dt) : 1; // in and out of the sights fast
    for (let i = 0; i < KEYS.length; i++) { const key = KEYS[i]; p[key] += (want[key] - p[key]) * a; }

    // look: no smoothing at all
    const mx = input?.mx ?? 0, my = input?.my ?? 0;
    const sens = this.sensitivity * (player.aiming ? 0.7 : 1); // finer while aiming
    this.yaw = wrap(this.yaw - mx * sens);
    this.pitch = clamp(this.pitch - my * sens * (this.invertY ? -1 : 1), -1.35, 1.2);

    // In a vehicle and in the train view the look turns with what is ridden and keeps the angle the mouse gave it:
    // it never comes back by itself. Only on getting in does it settle behind, until the mouse is moved.
    const v = player.vehicle;
    const ride = seen ? this.car3 : v;
    if (ride) {
      const to = seen ? this._behind() : v.yaw;
      if (ride !== this.ridden) {
        this.ridden = ride; this.heading = to;
        this.settle = !seen && this.riddenNone;
      }
      const turn = wrap(to - this.heading) * damp(8, dt);
      this.heading = wrap(this.heading + turn);
      this.yaw = wrap(this.yaw + turn);
      if (mx || my) this.settle = false;
      if (this.settle) {
        this.yaw = wrap(this.yaw + wrap(to - this.yaw) * damp(6, dt));
        this.pitch += ((mode === 'heli' ? -0.28 : -0.17) - this.pitch) * damp(4, dt);
        if (Math.abs(wrap(to - this.yaw)) < 0.02) this.settle = false;
      }
    } else this.ridden = null;
    this.riddenNone = !ride;
    if (seen) this.pitch = clamp(this.pitch, -1.2, SIDE_PITCH);

    // pivot follows the focus with lag that does not depend on the frame rate
    const tx = f.x, ty = f.y + p.height, tz = f.z, s = this.pivot, l = this.last;
    let snapped = false;
    if (seen || !this.ready || Math.abs(tx - s.x) + Math.abs(ty - s.y) + Math.abs(tz - s.z) > 20) { // the train: held fast, no lag
      const fresh = !this.ready;
      s.set(tx, ty, tz); l.set(tx, ty, tz); if (!seen || fresh) this.dist = p.dist; this.ready = true; snapped = fresh || !seen;
    } else {
      const k = p.k, ky = mode === 'foot' ? 16 : 10;
      const e = Math.exp(-k * dt), ey = Math.exp(-ky * dt);
      const ux = (tx - l.x) / (dt * k), uy = (ty - l.y) / (dt * ky), uz = (tz - l.z) / (dt * k);
      s.x = tx - ux + (s.x - l.x + ux) * e;
      s.y = ty - uy + (s.y - l.y + uy) * ey;
      s.z = tz - uz + (s.z - l.z + uz) * e;
      l.set(tx, ty, tz);
    }
    // never trail too far behind a fast fall
    s.y = clamp(s.y, ty - 1.2, ty + 1.2);

    if (player.landSeq !== this.landSeq) {
      this.landSeq = player.landSeq;
      this.dipAmp = clamp((player.landImpact - 5) * 0.012, 0, 0.3); this.dipT = 0;
    }
    this.dipT += dt;
    const u = this.dipT / 0.09;
    const dip = mode === 'foot' ? this.dipAmp * u * Math.exp(1 - u) : 0;

    this.kick += ((player.state === 'dash' ? 9 : 0) - this.kick) * damp(player.state === 'dash' ? 20 : 6, dt);
    const sp = v ? v.speed : seen ? this.train3.v : player.speed;
    const wide = v ? clamp(sp * 0.26, 0, 14) : seen ? clamp(sp * 0.5, 0, 12) : clamp((sp - 8) * 1.1, 0, 9);
    this.speedFov += (wide - this.speedFov) * damp(4, dt);

    // the look used: what the mouse asked for, held down behind and ahead of the train
    let pitch = this.pitch;
    if (seen) {
      let off = Math.abs(wrap(this.yaw - this._behind()));
      if (off > Math.PI / 2) off = Math.PI - off;
      const k = clamp((off - END_ARC) / (SIDE_ARC - END_ARC), 0, 1);
      pitch = Math.min(pitch, END_PITCH + (SIDE_PITCH - END_PITCH) * k * k * (3 - 2 * k));
    }
    const cp = Math.cos(pitch), sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    const fx = -sy * cp, fy = Math.sin(pitch), fz = -cy * cp;
    const rx = cy, rz = -sy;
    const col = g.col;

    // shoulder point, kept out of walls by casting from the head
    const headY = Math.max(ty - 0.1, f.y + 0.5);
    let ax = s.x + rx * p.shoulder, ay = s.y - dip, az = s.z + rz * p.shoulder;
    if (col) {
      let dx = ax - tx, dy = ay - headY, dz = az - tz;
      const len = Math.hypot(dx, dy, dz);
      if (len > 1e-3) {
        dx /= len; dy /= len; dz /= len;
        const hit = col.ray(tx, headY, tz, dx, dy, dz, len + 0.2);
        if (hit < len + 0.2) {
          const d = Math.max(0, hit - 0.2);
          ax = tx + dx * d; ay = headY + dy * d; az = tz + dz * d;
        }
      }
    }

    // Under a deck or an overpass the camera comes down below it instead of being pulled in: looked for over the
    // head and where the camera wants to be, so it is already coming down as the edge reaches it.
    let drop = 0;
    if (col && mode !== 'interior' && !g.train?.under) {
      const ex = ax - fx * p.dist, ey = ay - fy * p.dist, ez = az - fz * p.dist, up = ey - headY + 0.75; // room for the boom rays below the underside
      if (up > 0.75) {
        let over = col.ray(tx, headY, tz, 0, 1, 0, up);
        const back = col.ray(ex, headY, ez, 0, 1, 0, up);
        if (back < over) {
          // not the roof of a building behind: only what can be reached from the head without passing a wall
          const dx = ex - tx, dz = ez - tz, len = Math.hypot(dx, dz);
          if (len < 0.1 || col.ray(tx, headY, tz, dx / len, 0, dz / len, len) >= len) over = back;
        }
        if (over < up && over > 1) drop = up - over;
        if (seen) drop = Math.min(drop, Math.max(0, -fy * p.dist)); // not down into the roof
      }
    }
    this.drop += (drop - this.drop) * (snapped ? 1 : damp(drop > this.drop ? 7 : 3, dt));
    const low = this.drop / p.dist;

    // boom: several offset rays, pull in at once, ease back out
    let allow = p.dist;
    if (col && !g.train?.under) {
      for (let i = 0; i < OFFS.length; i += 2) {
        const o = OFFS[i], oy = OFFS[i + 1];
        let dx = -fx * p.dist + rx * o, dy = -fy * p.dist + oy - this.drop, dz = -fz * p.dist + rz * o;
        const len = Math.hypot(dx, dy, dz);
        dx /= len; dy /= len; dz /= len;
        const hit = col.ray(ax, ay, az, dx, dy, dz, len + 0.25);
        if (hit < len + 0.25) allow = Math.min(allow, Math.max(0.15, hit - 0.25));
      }
    }
    // train walls and the outside of the cars are not in the collision data: step along the boom
    if (g.train?.push && (mode === 'interior' || g.train.nearDist < 30)) {
      const t = this.tmp, inside = mode === 'interior', step = inside ? 0.2 : 0.35;
      for (let d = 0.25; d <= allow; d += step) {
        t.set(ax - fx * d, ay - (fy + low) * d, az - fz * d);
        if (g.train.push(t, inside ? 0.18 : 0.3, t.y - 0.1, t.y + 0.1)) { allow = Math.max(0.15, d - step); break; }
      }
    }
    this.dist = allow < this.dist ? allow : this.dist + (allow - this.dist) * damp(4.5, dt);

    let px = ax - fx * this.dist, py = ay - (fy + low) * this.dist, pz = az - fz * this.dist;
    if (roofY < Infinity) py = Math.min(py, roofY - 0.3);
    if (py < WATER_Y + 0.35 && !g.train?.under && !(col && col.floor(px, pz, py) > -Infinity)) py = WATER_Y + 0.35;

    // over cars and under leaves: quickly in, slowly back
    this.eye.set(px, py, pz);
    let lift = mode === 'interior' || g.train?.under || g.subway?.below ? 0 : this._clear(g, player);
    if (seen) lift = Math.max(0, lift); // ducking under leaves would mean into the train
    this.lift += (lift - this.lift) * (snapped ? 1 : damp(Math.abs(lift) > Math.abs(this.lift) ? 25 : 4, dt));
    py += this.lift;

    // a wall close by: nearer near plane (only there, to keep depth precision elsewhere) and a step away from it
    let near = mode === 'interior' || this.dist < 1.6 ? CLOSE : NEAR;
    if (col) {
      const q = this.push;
      q.set(px, py, pz);
      if (col.push(q, 0.62, py - 0.25, py + 0.25)) {
        near = CLOSE;
        q.set(px, py, pz);
        if (col.push(q, 0.3, py - 0.2, py + 0.2)) { px = q.x; pz = q.z; }
      }
      const floor = col.floor(px, pz, py + 0.25);
      if (floor > -Infinity && py < floor + 0.3) py = floor + 0.3;
      const up = col.ray(px, py, pz, 0, 1, 0, 0.3);
      if (up < 0.3) py -= 0.3 - up;
    }
    const fov = p.fov + this.speedFov + this.kick;
    // the hero stays in sight: a wall end or awning between head and camera pulls it in, like the boom
    if (col) {
      const dx = px - tx, dy = py - headY, dz = pz - tz, len = Math.hypot(dx, dy, dz);
      if (len > 0.3) {
        const hit = col.ray(tx, headY, tz, dx / len, dy / len, dz / len, len);
        // only for something wide: a post or an L column passing by must not yank the camera in
        if (hit < len && col.ray(tx + rx * 0.5, headY, tz + rz * 0.5, dx / len, dy / len, dz / len, len) < len &&
          col.ray(tx - rx * 0.5, headY, tz - rz * 0.5, dx / len, dy / len, dz / len, len) < len) {
          const k = Math.max(0.2, hit - 0.2) / len;
          px = tx + dx * k; py = headY + dy * k; pz = tz + dz * k;
        }
      }
    }
    // nothing may stand between the shoulder and the corners of the near plane
    if (col) {
      const hh = near * Math.tan(fov * Math.PI / 360) * 1.05, hw = hh * (cam.aspect || 1.78);
      const sp2 = Math.sin(pitch), nx = fx * near, ny = fy * near, nz = fz * near;
      for (let pass = 0; pass < 2; pass++) {
        let keep = 1;
        for (let i = 0; i < 4; i++) {
          const w = i & 1 ? hw : -hw, h = i & 2 ? hh : -hh;
          const dx = px + nx + rx * w + sy * sp2 * h - ax, dy = py + ny + cp * h - ay, dz = pz + nz + rz * w + cy * sp2 * h - az;
          const len = Math.hypot(dx, dy, dz);
          if (len < 1e-3) continue;
          const hit = col.ray(ax, ay, az, dx / len, dy / len, dz / len, len);
          if (hit < len) keep = Math.min(keep, Math.max(0, hit / len - 0.08));
        }
        if (keep === 1) break;
        px = ax + (px - ax) * keep; py = ay + (py - ay) * keep; pz = az + (pz - az) * keep;
        near = CLOSE;
      }
    }
    if (seen && !this.tunnelView) {
      // above the ground, the cars and the roofs: straight down under a roof if it can, else over; at once, and slowly back
      const top = this._carTop(px, py, pz);
      if (py < top.ease) py = top.ease;
      let duck = snapped ? 0 : this.duck * Math.exp(-3 * dt);
      if (this._blocked(col, px, py + duck, pz, top.hard, ax, ay, az)) {
        duck = this.duck;
        if (this._blocked(col, px, py + duck, pz, top.hard, ax, ay, az)) {
          duck = 0;
          let n = 0;
          while (n < 32 && this._blocked(col, px, py + duck, pz, top.hard, ax, ay, az)) { n++; duck = n <= 12 ? -0.15 * n : 0.15 * (n - 12); }
          if (this._blocked(col, px, py + duck, pz, top.hard, ax, ay, az)) {
            duck = 0; // no room above or below: in along the boom
            for (let d = Math.hypot(px - ax, py - ay, pz - az); d > 2 && this._roofNear(px, py, pz); d -= 0.15) {
              const k = (d - 0.15) / d;
              px = ax + (px - ax) * k; py = ay + (py - ay) * k; pz = az + (pz - az) * k;
            }
          }
        }
      }
      this.duck = duck; py += duck;
      if (col) {
        const floor = col.floor(px, pz, py + 0.1);
        if (floor > -Infinity && py < floor + 0.4) py = floor + 0.4;
        const q = this.push;
        q.set(px, py, pz);
        if (col.push(q, 0.2, py - 0.15, py + 0.15)) { px = q.x; pz = q.z; }
      }
    } else this.duck = 0;
    // underground: behind the last car, under the ceiling, where the tunnel is
    if (this.tunnelView) {
      const t = this.train3, q = pointAt(t.line, t.s - LEN - 8, this.q);
      px = q.x; py = q.y + 3.2; pz = q.z;
      const to = pointAt(t.line, t.s - LEN + 4, this.q);
      this.yaw = Math.atan2(px - to.x, pz - to.z);
      pitch = Math.atan2(to.y + 2.4 - py, Math.hypot(to.x - px, to.z - pz));
      near = CLOSE;
      if (cam.near !== near) { cam.near = near; cam.updateProjectionMatrix(); }
    }
    cam.position.set(px, py, pz);
    // a small shake: a knock, rough ground and great speed; turning the view only, so nothing is clipped by it
    this.shakeT = (this.shakeT ?? 0) + dt;
    const shake = mode === 'car' && v ? (v.jolt ?? 0) * 0.014 + (v.surf > 1 && v.grounded ? Math.min(v.speed, 30) * 0.00016 : 0) + Math.max(0, v.speed - 38) * 0.00004 : 0;
    cam.rotation.set(pitch + Math.atan(low) + shake * Math.sin(this.shakeT * 47), this.yaw + shake * 0.5 * Math.sin(this.shakeT * 31),
      shake * 0.6 * Math.sin(this.shakeT * 61), 'YXZ'); // still looking at the same spot

    if (Math.abs(cam.fov - fov) > 0.01 || cam.near !== near) { cam.fov = fov; cam.near = near; cam.updateProjectionMatrix(); }

    // pushed close, the hero dissolves instead of showing its inside
    if (player.root && player.mode === 'foot') {
      const at = player.pos ?? f, low = at.y + 0.25, high = at.y + 1.6;
      const d = Math.hypot(px - at.x, py - clamp(py, low, high), pz - at.z) - 0.22;
      const opacity = clamp((d - 0.3) / 0.45, 0, 1);
      if (player.mesh) player.mesh.material.opacity = opacity;
      player.root.visible = opacity > 0.05;
    }
  }
}
