// Car, boat and helicopter: arcade physics stepped at 1/120 s, entering/exiting and parked vehicles.
import * as THREE from 'three/webgpu';
import {
  CAR, carGeometry, wheelGeometry, boatGeometry, BOAT_SEAT, heliGeometry, rotorGeometry, tailRotorGeometry, HELI, paintMaterial,
} from './body.js';
import { WATER_Y } from './player.js';

const H = 1 / 120;
const BX = 1782, BZ = 2550;
const wrap = (a) => a - Math.PI * 2 * Math.floor((a + Math.PI) / (Math.PI * 2));
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const damp = (k, dt) => 1 - Math.exp(-k * dt);
const COLORS = [0xd8432f, 0x2f6fd8, 0xf2b632, 0x2fa37a, 0xe8e4da, 0x5b4a9e, 0x333842];

// hull circles along the length: offsets from the middle (positive = forward) and radius
const HULL = {
  car: { off: [1.42, 0, -1.42], r: 0.93, y0: 0.45, y1: 1.3 },
  boat: { off: [2.0, 0.1, -1.8], r: 1.12, y0: 0, y1: 2 },
  heli: { off: [0.4, -3.4], r: 1.7, y0: 0.25, y1: 2.9 },
};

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
    this.yawRate = 0; this.steer = 0; this.grip = 9; this.throttle = 0; this.drift = false;
    this.grounded = true; this.awake = false; this.sink = 0;
    this.visY = 0; this.pitch = 0; this.roll = 0; this.leanP = 0; this.leanR = 0; this.spin = 0; this.rotorSpeed = 0; this.rotorA = 0;
    this.groundPitch = 0; this.groundRoll = 0; this.prevVf = 0; this.bumpT = 0;
    this.home = { x, y, z, yaw };
    this.parked = false;
    this.group = null; this.body = null; this.wheels = null; this.merged = null; this.rotor = null; this.tail = null;
  }
}

export class Vehicles {
  constructor(game) {
    this.game = game;
    this.list = [];
    this.acc = 0; this.time = 0;
    this.pending = null; this.pendingT = 0;
    this.current = null;
    this.promptText = null;
    this.tmp = new THREE.Vector3();
    this.side = new THREE.Vector3();
    this.mats = new Map();
    this.geo = null;
    this._buildWake();
  }

  _geometry() {
    this.geo ??= {
      carFull: carGeometry(), car: carGeometry({ wheels: false }), wheel: wheelGeometry(), boat: boatGeometry(),
      heli: heliGeometry(), rotor: rotorGeometry(), tail: tailRotorGeometry(),
    };
    return this.geo;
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

  spawn(type, x, z, yaw = 0, color = COLORS[this.list.length % COLORS.length]) {
    let y = type === 'boat' ? WATER_Y : this.game.col?.floor(x, z, 2) ?? 0;
    if (y === -Infinity) y = 0;
    const v = new Vehicle(type, x, y, z, yaw, color);
    this._build(v);
    this.list.push(v);
    return v;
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
      v.merged = mesh(g.carFull, group); // parked: a single draw
      mesh(g.car, body);
      body.visible = false;
      v.wheels = [];
      for (const z of [CAR.frontZ, CAR.rearZ]) for (const s of [-1, 1]) {
        const w = mesh(g.wheel, group);
        w.position.set(CAR.trackHalf * s, CAR.wheelR, z);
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
    v.occupied = true; v.awake = true; v.steer = 0;
    v.p.copy(v.pos); v.prev.copy(v.pos); v.pyaw = v.prevYaw = v.yaw;
    v.grip = 9;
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
        swim = !spot;
      } else if (v.type === 'heli' && !v.grounded) inPlace = true;
      else {
        const side = v.type === 'heli' ? 1.9 : 1.55;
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
    v.occupied = false; v.throttle = 0; v.drift = false; v.steer = 0;
    this.current = null;
    return true;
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
      const v = this.spawn('car', t.x, t.z, t.yaw, t.color);
      this._trim();
      this.enter(v);
    }
  }

  // drop old taken traffic cars
  _trim() {
    if (this.list.length <= 20) return;
    const i = this.list.findIndex((v) => !v.parked && !v.occupied);
    if (i >= 0) { this.game.scene?.remove(this.list[i].group); this.list.splice(i, 1); }
  }

  reset(v) {
    const col = this.game.col;
    if (v.type === 'car') {
      const s = this._roadSpot(v.p.x, v.p.z);
      if (s) { v.p.set(s.x, col?.floor(s.x, s.z, 1) ?? 0, s.z); v.pyaw = s.yaw; }
      else { v.p.set(v.home.x, v.home.y, v.home.z); v.pyaw = v.home.yaw; }
    } else if (v.type === 'boat') {
      const s = this._findWater(v.p.x, v.p.z, 200);
      if (s) { v.p.set(s.x, WATER_Y, s.z); v.pyaw = s.yaw; }
      else { v.p.set(v.home.x, v.home.y, v.home.z); v.pyaw = v.home.yaw; }
    } else v.p.y += 6;
    v.vel.set(0, 0, 0); v.yawRate = 0; v.sink = 0; v.grounded = v.type !== 'heli';
    v.prev.copy(v.p); v.pos.copy(v.p); v.prevYaw = v.yaw = v.pyaw; v.visY = 0; v.awake = true;
  }

  /* ---------------------------------------------------------------- finding spots */

  _roadSpot(x, z) {
    const graph = this.game.city?.graph;
    if (!graph?.edges) return null;
    let best = null, bd = 1e9;
    for (const e of graph.edges) {
      const p = e.pts;
      for (let i = 0; i + 3 < p.length; i += 2) {
        const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1], l2 = dx * dx + dz * dz;
        if (l2 < 1) continue;
        const t = clamp(((x - p[i]) * dx + (z - p[i + 1]) * dz) / l2, 0, 1);
        const qx = p[i] + dx * t, qz = p[i + 1] + dz * t, d = (qx - x) ** 2 + (qz - z) ** 2;
        if (d < bd) { bd = d; best = { x: qx, z: qz, yaw: Math.atan2(-dx, -dz) }; }
      }
    }
    return best;
  }

  _isWater(x, z) { const col = this.game.col; return !!col && !(col.floor(x, z, -2) >= WATER_Y); }

  // unloaded ground also has no floor, so require some land in sight
  _loaded(x, z) {
    const col = this.game.col;
    for (let r = 12; r <= 200; r *= 2) {
      for (let i = 0; i < 8; i++) if (col.floor(x + Math.cos(i * 0.785) * r, z + Math.sin(i * 0.785) * r, 2) > -Infinity) return true;
    }
    return false;
  }

  _boatFits(x, z, yaw) {
    const h = HULL.boat, q = this.tmp, fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    for (const o of h.off) {
      q.set(x + fx * o, WATER_Y, z + fz * o);
      if (!this._isWater(q.x, q.z) || this.game.col.push(q, h.r + 0.2, -5, -3)) return false;
    }
    return true;
  }

  _findWater(cx, cz, maxR) {
    if (!this.game.col || !this._loaded(cx, cz)) return null;
    for (let r = 0; r <= maxR; r += 4) {
      const n = Math.max(1, Math.round(r * 1.2 / 4) * 4);
      for (let i = 0; i < n; i++) {
        const a = i / n * Math.PI * 2, x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
        if (!this._isWater(x, z) || this.list.some((v) => v.type === 'boat' && Math.hypot(v.pos.x - x, v.pos.z - z) < 9)) continue;
        for (let j = 0; j < 8; j++) {
          const yaw = Math.PI / 2 - j * Math.PI / 8;
          if (this._boatFits(x, z, yaw)) return { x, z, yaw };
        }
      }
    }
    return null;
  }

  _findOpen(cx, cz, radius, maxR, minFrom, fx, fz) {
    const col = this.game.col, q = this.tmp;
    if (!col) return null;
    for (let r = 0; r <= maxR; r += 4) {
      const n = Math.max(1, Math.round(r * 1.2 / 4) * 4);
      for (let i = 0; i < n; i++) {
        const a = i / n * Math.PI * 2, x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
        if (Math.hypot(x - fx, z - fz) < minFrom) continue;
        const y = col.floor(x, z, 1);
        if (!(y > -0.5)) continue;
        q.set(x, y, z);
        if (col.push(q, radius, y + 0.5, y + 3) || col.ray(x, y + 0.5, z, 0, 1, 0, 30) < 30) continue;
        let flat = true;
        for (let j = 0; j < 8 && flat; j++) flat = Math.abs(col.floor(x + Math.cos(j * 0.785) * radius, z + Math.sin(j * 0.785) * radius, y + 0.6) - y) < 0.3;
        if (flat) return { x, y, z };
      }
    }
    return null;
  }

  _plan() {
    const s = this.game.player?.pos ?? { x: 0, z: 0 };
    const sx = s.x, sz = s.z;
    this.pending = [
      { kind: 'cars', x: sx, z: sz },
      { kind: 'heli', x: sx, z: sz, min: 14 },
      { kind: 'heli', x: 450, z: 700, min: 0 },
      { kind: 'boat', x: 200, z: 20 },
      { kind: 'boat', x: 200, z: 20 },
      { kind: 'boat', x: 1300, z: 500 },
    ];
  }

  _parkCars(cx, cz) {
    const graph = this.game.city?.graph, col = this.game.col;
    if (!col) return false;
    let n = 0;
    const park = (x, z, yaw) => {
      if (Math.hypot(x - cx, z - cz) < 9 || this.list.some((v) => Math.hypot(v.pos.x - x, v.pos.z - z) < 14)) return;
      const y = col.floor(x, z, 1);
      if (!(y > -0.5)) return;
      const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
      for (const o of HULL.car.off) {
        this.tmp.set(x + fx * o, y, z + fz * o);
        if (col.push(this.tmp, HULL.car.r, y + 0.5, y + 1.3)) return;
      }
      const v = this.spawn('car', x, z, yaw, COLORS[n % COLORS.length]);
      v.parked = true; n++;
    };
    if (graph?.edges) {
      for (const minCls of [4, 2]) {
        for (const e of graph.edges) {
          if (n >= 5) break;
          if (e.cls < minCls) continue;
          const p = e.pts, i = Math.max(0, ((p.length / 4) | 0) * 2 - 2);
          const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1], l = Math.hypot(dx, dz);
          if (!(l > 6)) continue;
          const mx = (p[i] + p[i + 2]) / 2, mz = (p[i + 1] + p[i + 3]) / 2;
          if (Math.hypot(mx - cx, mz - cz) > 170) continue;
          const off = Math.max(0, (e.w || 9) / 2 - 1.15);
          park(mx - dz / l * off, mz + dx / l * off, Math.atan2(-dx, -dz));
        }
        if (n >= 3) break;
      }
    } else {
      for (let i = 0; i < 12 && n < 3; i++) park(cx + Math.cos(i) * (14 + i * 3), cz + Math.sin(i) * (14 + i * 3), 0);
    }
    return n > 0;
  }

  _placeParked() {
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const s = this.pending[i];
      let done = false;
      if (s.kind === 'cars') done = this._parkCars(s.x, s.z);
      else if (s.kind === 'boat') {
        const w = this._findWater(s.x, s.z, 160);
        if (w) { this.spawn('boat', w.x, w.z, w.yaw).parked = true; done = true; }
      } else {
        const w = this._findOpen(s.x, s.z, 4.5, 140, s.min, s.x, s.z);
        if (w) { this.spawn('heli', w.x, w.z, 0, 0xd8432f).parked = true; done = true; }
      }
      if (done) { this.pending.splice(i, 1); break; } // one search per tick
    }
  }

  /* ---------------------------------------------------------------- physics */

  update(dt) {
    const g = this.game, player = g.player, input = g.input;
    this.time += dt;
    if (!this.pending && player) this._plan();
    this.pendingT -= dt;
    if (this.pending?.length && this.pendingT <= 0) {
      const before = this.pending.length;
      this._placeParked();
      this.pendingT = this.pending.length < before ? 0.05 : 1;
    }
    if (player) this._interact();

    this.acc += dt;
    while (this.acc >= H - 1e-9) {
      for (let i = 0; i < this.list.length; i++) {
        const v = this.list[i];
        if (!v.awake) continue;
        v.prev.copy(v.p); v.prevYaw = v.pyaw;
        this._step(v, H, v === this.current ? input : null);
      }
      this.acc -= H;
    }
    const a = clamp(this.acc / H, 0, 1);
    for (let i = 0; i < this.list.length; i++) this._present(this.list[i], a, dt);
    this._updateWake(dt);

    const v = this.current;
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
      const vr = v.vel.x * Math.cos(v.yaw) - v.vel.z * Math.sin(v.yaw);
      const acc = clamp((vf - v.prevVf) / Math.max(dt, 1e-3), -18, 18);
      v.prevVf = vf;
      v.leanP += (acc * 0.0032 - v.leanP) * damp(7, dt);
      v.leanR += (clamp(v.yawRate * vf * 0.0035 + vr * 0.004, -0.08, 0.08) - v.leanR) * damp(7, dt);
      v.pitch += (v.groundPitch - v.pitch) * damp(v.grounded ? 16 : 2, dt);
      v.roll += (v.groundRoll - v.roll) * damp(v.grounded ? 16 : 2, dt);
      pitch = v.pitch; roll = v.roll;
      if (v.occupied || v.awake) {
        v.body.rotation.set(v.leanP, 0, -v.leanR);
        v.spin -= vf * dt / CAR.wheelR;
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
      const air = v.grounded ? 0 : 1;
      v.pitch += (air * clamp(-vf * 0.004 - v.throttle * 0.17, -0.32, 0.3) - v.pitch) * damp(4, dt);
      v.roll += (air * clamp(-vr * 0.012 + v.yawRate * vf * 0.004, -0.35, 0.35) - v.roll) * damp(4, dt);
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
    if (v.type === 'car') this._car(v, h, input);
    else if (v.type === 'boat') this._boat(v, h, input);
    else this._heli(v, h, input);
    v.p.x = clamp(v.p.x, -BX, BX); v.p.z = clamp(v.p.z, -BZ, BZ);
    if (v.p.y < -30) this.reset(v);
    // go to sleep once nobody is in it and nothing moves
    if (!v.occupied && v.grounded && v.sink <= 0 && v.vel.x ** 2 + v.vel.z ** 2 < 0.02 && (v.type !== 'heli' || v.rotorSpeed < 1)) {
      v.vel.set(0, 0, 0); v.awake = false; v.prev.copy(v.p); v.pos.copy(v.p); v.speed = 0; v.yawRate = 0;
      this._detailed(v, false);
    }
  }

  // Multi circle hull against walls and other vehicles. Removes velocity into the wall with a little bounce.
  _hull(v, bounce, y0, y1) {
    const col = this.game.col, h = HULL[v.type], q = this.tmp;
    for (let it = 0; it < 2; it++) {
      let any = false;
      for (let i = 0; i < h.off.length; i++) {
        const o = h.off[i], fx = -Math.sin(v.pyaw), fz = -Math.cos(v.pyaw);
        const cx = v.p.x + fx * o, cz = v.p.z + fz * o;
        q.set(cx, v.p.y, cz);
        const hit = col ? col.push(q, h.r, y0, y1) : false;
        if (!hit) continue;
        const dx = q.x - cx, dz = q.z - cz, l = Math.hypot(dx, dz);
        if (l < 1e-5) continue;
        any = true;
        v.p.x += dx; v.p.z += dz;
        this._impact(v, dx / l, dz / l, fx * o, fz * o, bounce);
      }
      if (!any) break;
    }
  }

  // n = wall normal, (rx,rz) = contact relative to the middle
  _impact(v, nx, nz, rx, rz, bounce) {
    const vn = v.vel.x * nx + v.vel.z * nz;
    if (vn >= 0) return;
    const j = -vn * (vn < -4 ? 1 + bounce : 1);
    v.vel.x += nx * j; v.vel.z += nz * j;
    const scrub = 1 - Math.min(0.12, -vn * 0.008);
    v.vel.x *= scrub; v.vel.z *= scrub;
    // an off centre hit swings the nose away
    v.yawRate = clamp(v.yawRate + (rz * nx - rx * nz) * -vn * 0.045, -2.5, 2.5);
  }

  // other vehicles (moving traffic pushes the driven car itself, in traffic.js)
  _others(v) {
    for (let i = 0; i < this.list.length; i++) {
      const b = this.list[i];
      if (b === v || Math.abs(b.p.y - v.p.y) > 2) continue;
      if (Math.abs(b.p.x - v.p.x) > 8 || Math.abs(b.p.z - v.p.z) > 8) continue;
      const bx = -Math.sin(b.pyaw), bz = -Math.cos(b.pyaw), bh = HULL[b.type];
      for (let j = 0; j < bh.off.length; j++) this._circle(v, b.p.x + bx * bh.off[j], b.p.z + bz * bh.off[j], bh.r);
    }
  }

  _circle(v, ox, oz, or) {
    const fx = -Math.sin(v.pyaw), fz = -Math.cos(v.pyaw), h = HULL[v.type];
    for (let i = 0; i < h.off.length; i++) {
      const o = h.off[i], dx = v.p.x + fx * o - ox, dz = v.p.z + fz * o - oz, d = Math.hypot(dx, dz), m = h.r + or;
      if (d >= m || d < 1e-4) continue;
      v.p.x += dx / d * (m - d); v.p.z += dz / d * (m - d);
      this._impact(v, dx / d, dz / d, fx * o, fz * o, 0.25);
    }
  }

  _car(v, h, input) {
    const col = this.game.col, p = v.p, vel = v.vel;
    const throttle = input ? input.moveY : 0, steerIn = input ? input.moveX : 0;
    const hand = input ? input.down('Space') : false;
    v.throttle = throttle;
    v.steer += (steerIn - v.steer) * damp(steerIn * v.steer < 0 || !steerIn ? 14 : 9, h);

    let fx = -Math.sin(v.pyaw), fz = -Math.cos(v.pyaw);
    let vf = vel.x * fx + vel.z * fz, vr = vel.x * -fz + vel.z * fx;
    const speed = Math.hypot(vel.x, vel.z);

    if (v.grounded && v.sink <= 0) {
      // engine, brakes, drag
      let a = 0;
      if (throttle > 0) a = vf < -0.5 ? 16 : 6.35 * Math.max(0, 1 - (vf / 53) ** 2) * throttle;
      else if (throttle < 0) a = vf > 0.5 ? -15 * -throttle : vf > -12 ? 6 * throttle : 0;
      vf += a * h;
      if (!throttle) vf -= Math.sign(vf) * Math.min(Math.abs(vf), (input ? 1.6 + vf * vf * 0.001 : 6) * h);
      if (hand) vf -= Math.sign(vf) * Math.min(Math.abs(vf), 3.5 * h);

      // grip: drops at once with the handbrake, returns gradually, stays loose while you hold a drift on the throttle
      const slip = Math.atan2(Math.abs(vr), Math.abs(vf) + 0.5);
      v.drift = speed > 6 && slip > 0.16;
      const want = hand ? 1.3 : v.drift && throttle > 0 && steerIn ? 2.8 : 9;
      v.grip += (want - v.grip) * damp(want < v.grip ? 18 : 2.6, h);
      const kept = vr * Math.exp(-v.grip * h);
      // part of the lateral speed that grip removes comes back as forward speed
      vf += Math.sign(vf || 1) * (Math.abs(vr) - Math.abs(kept)) * 0.4 * clamp(throttle, 0, 1);
      vr = kept;

      // steering: tight at low speed, limited by lateral acceleration when fast
      const av = Math.abs(vf);
      const curve = Math.min(0.19, 21 / (av * av + 1));
      let rate = -v.steer * vf * curve * (hand ? 1.45 : 1);
      if (v.drift) {
        // do not let the tail swing right round
        const off = Math.atan2(-vr, Math.max(vf, 1));
        if (Math.abs(off) > 0.75) rate += Math.sign(off) * (Math.abs(off) - 0.75) * 5;
      }
      v.yawRate += (rate - v.yawRate) * damp(v.drift ? 6 : 11, h);
      vel.x = fx * vf - fz * vr; vel.z = fz * vf + fx * vr;
    } else {
      v.yawRate *= Math.exp(-0.5 * h);
    }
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
    const n = (f >= WATER_Y) + (b >= WATER_Y) + (l >= WATER_Y) + (r >= WATER_Y);
    let ground = -Infinity;
    if (n >= 2 || c >= WATER_Y) {
      const base = c >= WATER_Y ? c : Math.max(f, b, l, r);
      if (!(f >= WATER_Y)) f = base;
      if (!(b >= WATER_Y)) b = base;
      if (!(l >= WATER_Y)) l = base;
      if (!(r >= WATER_Y)) r = base;
      ground = Math.max((f + b) / 2, (l + r) / 2);
      if (c > ground) ground = c;
    }

    vel.y -= 24 * h;
    const ny = p.y + vel.y * h;
    if (v.sink <= 0 && ny <= ground + 0.02) {
      const was = v.grounded;
      if (was) {
        v.visY = clamp(v.visY + p.y - ground, -0.3, 0.3);
        // climbing speed carries over a crest
        vel.y = clamp((ground - p.y) / h, -2, 7);
      } else {
        if (vel.y < -7) v.visY = -Math.min(0.2, -vel.y * 0.01);
        vel.y = 0;
      }
      p.y = ground; v.grounded = true;
      v.groundPitch = Math.atan2(f - b, 2.8); v.groundRoll = Math.atan2(r - l, 1.6);
    } else if (v.grounded && v.sink <= 0 && p.y - ground < 0.3 && vel.y <= 0.5) {
      v.visY += p.y - ground; p.y = ground; vel.y = 0;
      v.groundPitch = Math.atan2(f - b, 2.8); v.groundRoll = Math.atan2(r - l, 1.6);
    } else {
      p.y = ny; v.grounded = false;
      v.groundPitch = clamp(vel.y * 0.018, -0.35, 0.3); v.groundRoll = 0;
    }

    if (p.y < WATER_Y - 0.3 && !(ground > -Infinity)) {
      v.sink += h;
      vel.x *= Math.exp(-2.5 * h); vel.z *= Math.exp(-2.5 * h);
      vel.y = -1.3; v.grounded = false;
      v.groundPitch = -0.25;
      if (v.sink > 4) { // back to where it was parked
        v.sink = 0; v.grounded = true; vel.set(0, 0, 0); v.yawRate = 0;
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
    const nfx = -Math.sin(v.pyaw), nfz = -Math.cos(v.pyaw), off = HULL.boat.off;
    for (let i = 0; i < off.length; i++) {
      const cx = p.x + nfx * off[i], cz = p.z + nfz * off[i];
      if (this._isWater(cx, cz)) continue;
      const mx = p.x - ox, mz = p.z - oz;
      p.x = ox; p.z = oz;
      v.pyaw = v.prevYaw; v.yawRate = 0;
      const l = Math.hypot(mx, mz);
      vel.x *= -0.25; vel.z *= -0.25;
      // already touching land: nudge back toward the middle of the hull
      if (l < 1e-4 || !this._isWater(ox + nfx * off[i], oz + nfz * off[i])) {
        p.x -= nfx * off[i] * h; p.z -= nfz * off[i] * h;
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
    p.x += vel.x * h; p.z += vel.z * h;
    this._hull(v, 0.35, p.y + HULL.heli.y0, p.y + HULL.heli.y1);
    this._others(v);
    let ny = p.y + vel.y * h;
    let ground = col ? col.floor(p.x, p.z, p.y + 0.6) : 0;
    // over water it hovers just above the surface
    if (!(ground >= WATER_Y)) ground = WATER_Y + 0.4;
    if (ny <= ground && (vel.y <= 0 || v.grounded)) {
      if (!v.grounded && vel.y < -6) v.visY = -0.2;
      ny = ground; vel.y = Math.max(0, vel.y);
      v.grounded = true;
    } else v.grounded = false;
    p.y = ny;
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
    const d = this.dummy;
    for (let i = 0; i < this.foam.length; i++) {
      const f = this.foam[i], k = f.t / 2.2;
      if (k < 1) {
        d.position.set(f.x, WATER_Y + 0.06, f.z); d.rotation.set(0, f.yaw, 0);
        d.scale.set((1.2 + k * 5) * f.s, 1, 1.3 * (1 - k));
      } else d.scale.set(0, 0, 0);
      d.updateMatrix();
      this.wake.setMatrixAt(i, d.matrix);
    }
    this.wake.instanceMatrix.needsUpdate = true;
  }
}
