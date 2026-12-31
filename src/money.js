// The player's cash and the turnstiles at the foot of every station stair. No files: the gates are two instanced
// boxes, and only those near the player are placed.
import { BoxGeometry, InstancedMesh, MeshStandardMaterial, Matrix4 } from 'three/webgpu';
import { STATIONS } from './cta.js';

export const START_MONEY = 20;
export const FARE = 2.5;
export const cash = (n) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
export function earn(game, n) { game.money = Math.round((game.money + n) * 100) / 100; }

const POSTS = 64, ARMS = 48, NEAR = 90;
const at = (lon, lat) => ({ x: (lon + 87.626) * 82873, z: (41.889 - lat) * 111080 });
export { at };

/** Every way up from (or down off) the street: its middle, the way in (ux, uz) and half its width. */
export function gateList() {
  const list = [], seen = new Set();
  const add = (x, y, z, ux, uz, half) => {
    const key = `${Math.round(x)},${Math.round(z)}`;
    if (!seen.has(key)) { seen.add(key); list.push({ x, y, z, ux, uz, half, out: false, frame: -9, swing: 0 }); }
  };
  for (const st of STATIONS) {
    if (st.underground) {
      // the stairwell painted on the pavement is entered towards -x (subway.js)
      const e = st.entrance ?? st.stairs[0];
      add(e.x + 1.9, 0.12, e.z, -1, 0, 1.15);
      continue;
    }
    for (const pl of st.platforms) for (const [fx, fz, tx, tz, w, y0] of pl.flights ?? []) {
      if (y0 > 0.6) continue; // between platforms: already paid
      const l = Math.hypot(tx - fx, tz - fz) || 1, ux = (tx - fx) / l, uz = (tz - fz) / l;
      add(fx - ux * 0.1, y0, fz - uz * 0.1, ux, uz, w / 2);
    }
  }
  return list;
}

export class Fares {
  constructor(game) {
    this.game = game;
    game.money ??= START_MONEY;
    this.gates = gateList();
    this.frame = 0; this.said = 0;
    this.listX = Infinity; this.listZ = Infinity; this.near = [];
    const steel = new MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.4, metalness: 0.6 });
    const red = new MeshStandardMaterial({ color: 0xc43d33, roughness: 0.5 });
    this.posts = new InstancedMesh(new BoxGeometry(0.14, 1.05, 0.55).translate(0, 0.525, 0), steel, POSTS);
    this.arms = new InstancedMesh(new BoxGeometry(1, 0.07, 0.07).translate(0.5, 0, 0), red, ARMS);
    for (const m of [this.posts, this.arms]) { m.frustumCulled = false; m.count = 0; game.scene?.add(m); }
    this._m = new Matrix4(); this._r = new Matrix4(); this._s = new Matrix4();
  }

  /** Instances for the gates around (x, z). */
  _place(x, z) {
    let posts = 0, arms = 0;
    const m = this._m;
    this.near.length = 0;
    for (const g of this.gates) {
      if (Math.abs(g.x - x) > NEAR || Math.abs(g.z - z) > NEAR) continue;
      this.near.push(g);
      const lanes = Math.max(1, Math.floor(g.half * 2 / 0.8)), lane = g.half * 2 / lanes;
      const nx = -g.uz, nz = g.ux; // across the gate
      for (let i = 0; i <= lanes && posts < POSTS; i++) {
        const c = -g.half + i * lane;
        m.makeBasis({ x: nx, y: 0, z: nz }, { x: 0, y: 1, z: 0 }, { x: g.ux, y: 0, z: g.uz });
        this.posts.setMatrixAt(posts++, m.setPosition(g.x + nx * c, g.y, g.z + nz * c));
      }
      for (let i = 0; i < lanes && arms < ARMS; i++) {
        const c = -g.half + i * lane + 0.07;
        // the arm lies across the lane and drops to let someone through
        m.makeBasis({ x: nx, y: 0, z: nz }, { x: 0, y: 1, z: 0 }, { x: g.ux, y: 0, z: g.uz });
        m.multiply(this._r.makeRotationZ(-1.35 * Math.min(1, g.swing * 3))).multiply(this._s.makeScale(lane - 0.14, 1, 1));
        this.arms.setMatrixAt(arms++, m.setPosition(g.x + nx * c, g.y + 0.9, g.z + nz * c));
      }
    }
    this.posts.count = posts; this.arms.count = arms;
    this.posts.instanceMatrix.needsUpdate = this.arms.instanceMatrix.needsUpdate = true;
  }

  update(dt) {
    const game = this.game, P = game.player, at = P?.focus ?? P?.pos;
    if (!at) return;
    this.frame++;
    this.said -= dt;
    let moved = Math.abs(at.x - this.listX) > 10 || Math.abs(at.z - this.listZ) > 10;
    for (const g of this.near) if (g.swing > 0) { g.swing = Math.max(0, g.swing - dt); moved = true; }
    if (moved) { this.listX = at.x; this.listZ = at.z; this._place(at.x, at.z); }
    if (P.mode !== 'foot' || P.riding || P.traveling) return;
    const p = P.pos;
    for (const g of this.near) {
      const dx = p.x - g.x, dz = p.z - g.z, a = dx * g.ux + dz * g.uz, c = dz * g.ux - dx * g.uz;
      if (Math.abs(c) > g.half + 0.3 || Math.abs(a) > 2.5 || p.y - g.y < -1 || p.y - g.y > 3.5) continue;
      // armed only by having stood on the street side: coming down the stair and out is free
      if (g.frame !== this.frame - 1) g.out = a < 0;
      g.frame = this.frame;
      if (a < -0.3) g.out = true;
      if (!g.out || a < 0) continue;
      if (game.money >= FARE) {
        earn(game, -FARE);
        g.out = false; g.swing = 1;
        game.hud?.toast?.(`Fare paid: ${cash(FARE)}`);
        game.audio?.chime?.('check');
      } else {
        P.teleport(p.x - g.ux * (a + 0.4), p.z - g.uz * (a + 0.4), p.y);
        if (this.said <= 0) {
          this.said = 3;
          game.hud?.toast?.(`The fare is ${cash(FARE)}. You have ${cash(game.money)}`);
          game.audio?.chime?.('fail');
        }
      }
    }
  }
}
