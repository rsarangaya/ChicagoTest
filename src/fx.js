// What the tyres leave behind: marks on the road (one ring of quads) and puffs of smoke or dust (one instanced
// mesh). Two draw calls at most, none while nothing is there, and nothing allocated after the start.
import * as THREE from 'three/webgpu';
import { CAR_SHAPES, CAR } from './body.js';

const MARKS = 600, PUFFS = 64, STEP = 0.5, WIDTH = 0.11;
// by surface under the car (collision.surf): smoke on paving, then grass, sand, loose stone
const SMOKE = 0xc9c9cc, DUST = [SMOKE, SMOKE, 0x8d8a66, 0xd8c493, 0x9b918a];

/** How much the tyres slide or spin, 0 to 1. */
export function skidOf(v) {
  if (!v.grounded || v.speed < 0.5 && Math.abs(v.throttle) < 0.5) return 0;
  const lat = Math.abs(v.vel.x * Math.cos(v.yaw) - v.vel.z * Math.sin(v.yaw));
  let k = (lat - 3) / 6;
  if (v.hand && v.speed > 4) k = Math.max(k, 0.7);
  if (v.braking && v.speed > 14) k = Math.max(k, 0.35);
  if (v.gear === 0 && v.throttle > 0.9 && v.speed > 0.3 && v.speed < 7) k = Math.max(k, 0.3); // pulling away
  return k < 0 ? 0 : k > 1 ? 1 : k;
}

export class CarFx {
  constructor(scene) {
    const pos = new Float32Array(MARKS * 4 * 3), index = new Uint16Array(MARKS * 6);
    for (let i = 0; i < MARKS; i++) index.set([0, 1, 2, 2, 1, 3].map((k) => i * 4 + k), i * 6);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(new THREE.BufferAttribute(index, 1));
    g.setDrawRange(0, 0);
    this.marks = new THREE.Mesh(g, new THREE.MeshBasicNodeMaterial({ color: 0x0c0d0f, transparent: true, opacity: 0.45, depthWrite: false, side: THREE.DoubleSide }));
    this.next = 0; this.used = 0;
    this.last = new Float32Array(2 * 6); this.has = [false, false]; // per rear wheel: the edge it left off at, and its middle

    this.puffs = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1),
      new THREE.MeshLambertNodeMaterial({ transparent: true, opacity: 0.3, depthWrite: false }), PUFFS);
    this.colour = new THREE.Color();
    for (let i = 0; i < PUFFS; i++) this.puffs.setColorAt(i, this.colour.setHex(SMOKE));
    this.puffs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.puffs.count = 0;
    this.p = new Float32Array(PUFFS * 8); // x y z, velocity x y z, age, size
    this.n = 0; this.owed = 0; this.seed = 1;
    for (const m of [this.marks, this.puffs]) { m.frustumCulled = false; m.visible = false; m.name = 'carfx'; scene?.add(m); }
  }

  _rand() { this.seed = (this.seed * 16807) % 2147483647; return this.seed / 2147483647; }

  // the car the player drives, once a frame (or null)
  update(dt, v) {
    let k = 0;
    if (v && v.type === 'car') {
      k = skidOf(v);
      const S = CAR_SHAPES[v.kind], fx = -Math.sin(v.yaw), fz = -Math.cos(v.yaw), rx = -fz, rz = fx;
      const loose = v.surf > 1, dust = loose && v.grounded && v.speed > 4 ? Math.min(1, v.speed / 25) : 0;
      const marking = !loose && k > 0.15;
      const z = S.axles[1], half = CAR.trackHalf * (v.kind === 1 ? 1.06 : 1);
      this.owed += dt * (dust ? 8 + dust * 22 : k > 0.25 ? 6 + k * 24 : 0);
      for (let w = 0; w < 2; w++) {
        const x = w ? half : -half;
        const px = v.pos.x - fx * z + rx * x, pz = v.pos.z - fz * z + rz * x;
        const py = v.pos.y - z * Math.tan(v.groundPitch) + x * Math.tan(v.groundRoll) + 0.03;
        if (marking) this._mark(w, px, py, pz, v.vel.x, v.vel.z, rx, rz); else this.has[w] = false;
        if (this.owed >= w + 1) this._puff(px, py, pz, v.vel.x, v.vel.z, DUST[v.surf] ?? SMOKE, loose ? 0.34 : 0.22);
      }
      if (this.owed >= 1) this.owed %= 1;
    } else this.has[0] = this.has[1] = false;
    this._drift(dt);
    return k;
  }

  _mark(w, x, y, z, vx, vz, rx, rz) {
    const l = this.last, o = w * 6, dx = x - l[o + 3], dz = z - l[o + 5], d = Math.hypot(dx, dz);
    if (this.has[w] && d < STEP) return;
    // across the way the wheel goes, not the way the car points: a sideways slide leaves a wide trail
    const speed = Math.hypot(vx, vz);
    const ax = speed > 1 ? -vz / speed * WIDTH : rx * WIDTH, az = speed > 1 ? vx / speed * WIDTH : rz * WIDTH;
    if (this.has[w] && d < 4) {
      const a = this.marks.geometry.attributes.position, p = a.array, i = this.next * 12;
      const side = (l[o] - l[o + 3]) * ax + (l[o + 2] - l[o + 5]) * az < 0 ? -1 : 1;
      p[i] = l[o]; p[i + 1] = l[o + 1]; p[i + 2] = l[o + 2];
      p[i + 3] = 2 * l[o + 3] - l[o]; p[i + 4] = l[o + 4] * 2 - l[o + 1]; p[i + 5] = 2 * l[o + 5] - l[o + 2];
      p[i + 6] = x + ax * side; p[i + 7] = y; p[i + 8] = z + az * side;
      p[i + 9] = x - ax * side; p[i + 10] = y; p[i + 11] = z - az * side;
      a.needsUpdate = true;
      this.next = (this.next + 1) % MARKS; this.used = Math.min(MARKS, this.used + 1);
      this.marks.geometry.setDrawRange(0, this.used * 6);
      this.marks.visible = true;
      l[o] = x + ax * side; l[o + 2] = z + az * side;
    } else { l[o] = x + ax; l[o + 2] = z + az; }
    l[o + 1] = y; l[o + 3] = x; l[o + 4] = y; l[o + 5] = z;
    this.has[w] = true;
  }

  _puff(x, y, z, vx, vz, colour, size) {
    const i = this.n < PUFFS ? this.n++ : (this.seed % PUFFS), p = this.p, o = i * 8;
    p[o] = x; p[o + 1] = y + 0.15; p[o + 2] = z;
    p[o + 3] = vx * 0.25 + this._rand() - 0.5; p[o + 4] = 0.6 + this._rand(); p[o + 5] = vz * 0.25 + this._rand() - 0.5;
    p[o + 6] = 0; p[o + 7] = size * (0.8 + this._rand() * 0.5);
    this.puffs.setColorAt(i, this.colour.setHex(colour));
    this.puffs.instanceColor.needsUpdate = true;
  }

  _drift(dt) {
    const p = this.p, m = this.puffs.instanceMatrix.array, c = this.puffs.instanceColor.array, drag = Math.exp(-2 * dt);
    let n = this.n;
    for (let i = 0; i < n; i++) {
      const o = i * 8;
      p[o + 6] += dt;
      if (p[o + 6] >= 0.9) { // gone: the last one takes its place
        n--;
        for (let j = 0; j < 8; j++) p[o + j] = p[n * 8 + j];
        for (let j = 0; j < 3; j++) c[i * 3 + j] = c[n * 3 + j];
        this.puffs.instanceColor.needsUpdate = true;
        i--; continue;
      }
      p[o + 3] *= drag; p[o + 5] *= drag;
      p[o] += p[o + 3] * dt; p[o + 1] += p[o + 4] * dt; p[o + 2] += p[o + 5] * dt;
      const age = p[o + 6] / 0.9, s = p[o + 7] * (0.4 + age * 1.7) * (1 - age * age);
      const at = i * 16;
      m[at] = s; m[at + 5] = s; m[at + 10] = s; m[at + 15] = 1;
      m[at + 12] = p[o]; m[at + 13] = p[o + 1]; m[at + 14] = p[o + 2];
    }
    this.n = this.puffs.count = n;
    this.puffs.visible = n > 0;
    if (n) this.puffs.instanceMatrix.needsUpdate = true;
  }
}
