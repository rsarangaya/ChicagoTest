// Third person chase camera. Mouse rotation is applied raw; only the pivot position is eased.
import * as THREE from 'three/webgpu';
import { WATER_Y } from './player.js';

// dist behind, pivot height above the focus, shoulder offset to the right, fov, pivot follow rate
const PROFILES = {
  foot: { dist: 4.2, height: 1.6, shoulder: 0.6, fov: 70, k: 24 },
  car: { dist: 6.6, height: 1.75, shoulder: 0, fov: 68, k: 16 },
  boat: { dist: 9.5, height: 2.3, shoulder: 0, fov: 70, k: 12 },
  heli: { dist: 14, height: 2.6, shoulder: 0, fov: 70, k: 10 },
  interior: { dist: 1.9, height: 1.62, shoulder: 0.32, fov: 76, k: 30 },
  ride: { dist: 9, height: 2.6, shoulder: 0, fov: 68, k: 14 },
};
const KEYS = ['dist', 'height', 'shoulder', 'fov', 'k'];
const wrap = (a) => a - Math.PI * 2 * Math.floor((a + Math.PI) / (Math.PI * 2));
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const damp = (k, dt) => 1 - Math.exp(-k * dt);
const OFFS = [0, 0, 0.24, 0, -0.24, 0, 0, 0.2, 0, -0.2];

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
    this.pivot = new THREE.Vector3();
    this.last = new THREE.Vector3();
    this.tmp = new THREE.Vector3();
    this.dist = PROFILES.foot.dist;
    this.idle = 0; this.kick = 0; this.speedFov = 0;
    this.landSeq = 0; this.dipT = 10; this.dipAmp = 0;
    this.ready = false;
    this.mode = 'foot';
  }

  /** 1 is the default; 0.2 to 3. Kept between visits. */
  setSensitivityScale(scale) {
    if (!(scale > 0)) return;
    this.sensScale = Math.max(0.2, Math.min(3, scale));
    this.sensitivity = BASE_SENSITIVITY * this.sensScale;
    try { globalThis.localStorage?.setItem('chicago.sensitivity', String(this.sensScale)); } catch { /* storage blocked */ }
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
    const f = player.focus;

    // which profile
    let mode = player.mode;
    let roofY = Infinity;
    if (mode === 'foot') {
      if (player.sitting) mode = player.sitting.interior ? 'interior' : 'ride';
      else if (player.riding && g.train?.floorAt) {
        const top = g.train.floorAt(f.x, f.z, f.y + 4.6);
        if (top > f.y + 1.8) { mode = 'interior'; roofY = top; }
      }
    }
    this.mode = mode;
    const want = PROFILES[mode] ?? PROFILES.foot, p = this.p;
    const a = this.ready ? damp(mode === 'interior' ? 9 : 5, dt) : 1;
    for (let i = 0; i < KEYS.length; i++) { const key = KEYS[i]; p[key] += (want[key] - p[key]) * a; }

    // look: no smoothing at all
    const mx = input?.mx ?? 0, my = input?.my ?? 0;
    this.yaw = wrap(this.yaw - mx * this.sensitivity);
    this.pitch = clamp(this.pitch - my * this.sensitivity * (this.invertY ? -1 : 1), -1.35, 1.2);

    // vehicles: swing back behind after a moment without the mouse
    const v = player.vehicle;
    this.idle = mx || my ? 0 : this.idle + dt;
    if (v && this.idle > 1.5 && v.speed > 2) {
      const r = clamp((this.idle - 1.5) * 2, 0, 1) * (mode === 'car' ? 3.2 : 2.2);
      this.yaw = wrap(this.yaw + wrap(v.yaw - this.yaw) * damp(r, dt));
      this.pitch += ((mode === 'heli' ? -0.28 : -0.17) - this.pitch) * damp(r * 0.6, dt);
    }

    // pivot follows the focus with lag that does not depend on the frame rate
    const tx = f.x, ty = f.y + p.height, tz = f.z, s = this.pivot, l = this.last;
    if (!this.ready || Math.abs(tx - s.x) + Math.abs(ty - s.y) + Math.abs(tz - s.z) > 20) {
      s.set(tx, ty, tz); l.set(tx, ty, tz); this.dist = p.dist; this.ready = true;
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
    const sp = v ? v.speed : player.speed;
    const wide = v ? clamp(sp * 0.26, 0, 14) : clamp((sp - 8) * 1.1, 0, 9);
    this.speedFov += (wide - this.speedFov) * damp(4, dt);

    const cp = Math.cos(this.pitch), sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    const fx = -sy * cp, fy = Math.sin(this.pitch), fz = -cy * cp;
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

    // boom: several offset rays, pull in at once, ease back out
    let allow = p.dist;
    if (col && !g.train?.under) {
      for (let i = 0; i < OFFS.length; i += 2) {
        const o = OFFS[i], oy = OFFS[i + 1];
        let dx = -fx * p.dist + rx * o, dy = -fy * p.dist + oy, dz = -fz * p.dist + rz * o;
        const len = Math.hypot(dx, dy, dz);
        dx /= len; dy /= len; dz /= len;
        const hit = col.ray(ax, ay, az, dx, dy, dz, len + 0.25);
        if (hit < len + 0.25) allow = Math.min(allow, Math.max(0.15, hit - 0.25));
      }
    }
    if (mode === 'interior' && g.train?.push) {
      const t = this.tmp;
      for (let d = 0.25; d <= allow; d += 0.2) {
        t.set(ax - fx * d, ay - fy * d, az - fz * d);
        if (g.train.push(t, 0.18, t.y - 0.1, t.y + 0.1)) { allow = d - 0.2; break; }
      }
    }
    this.dist = allow < this.dist ? allow : this.dist + (allow - this.dist) * damp(4.5, dt);

    let px = ax - fx * this.dist, py = ay - fy * this.dist, pz = az - fz * this.dist;
    if (roofY < Infinity) py = Math.min(py, roofY - 0.3);
    if (py < WATER_Y + 0.35 && !g.train?.under && !(col && col.floor(px, pz, py) > -Infinity)) py = WATER_Y + 0.35;
    cam.position.set(px, py, pz);
    cam.rotation.set(this.pitch, this.yaw, 0, 'YXZ');

    const fov = p.fov + this.speedFov + this.kick;
    // a close near plane only where walls are close, to keep depth precision elsewhere
    const near = mode === 'interior' || this.dist < 1.6 ? 0.14 : 0.35;
    if (Math.abs(cam.fov - fov) > 0.01 || cam.near !== near) { cam.fov = fov; cam.near = near; cam.updateProjectionMatrix(); }

    // hide the hero when the camera is pushed inside it
    if (player.root && (player.mode === 'foot')) player.root.visible = Math.hypot(px - f.x, py - f.y - 1.3, pz - f.z) > 0.55;
  }
}
