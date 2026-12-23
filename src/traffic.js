// Street traffic. Cars (and the CTA buses that bus.js adds) drive the road graph: right-hand lanes, Bezier turns,
// signals, junction reservations and path look-ahead. No allocation per frame.
import { InstancedMesh, DynamicDrawUsage, InstancedBufferAttribute, Vector3, Color } from 'three/webgpu';
import * as body from './body.js';
import { Buses } from './bus.js';
import { prepareRoads } from './city.worker.js';

export const CARS = 140;
// body.js convention: forward is -Z at yaw 0, so forward = (-sin yaw, -cos yaw).
export const FORWARD = -1;
export const yawOf = (hx, hz) => Math.atan2(hx * FORWARD, hz * FORWARD);
export const headX = yaw => Math.sin(yaw) * FORWARD;
export const headZ = yaw => Math.cos(yaw) * FORWARD;

/** Writes a yaw-only transform straight into an instance matrix array. (hx,hz) = heading of the model's +Z axis. */
export function putMatrix(a, i, x, y, z, hx, hz, sc = 1, sy = sc) {
  const o = i * 16;
  a[o] = hz * sc; a[o + 1] = 0; a[o + 2] = -hx * sc; a[o + 3] = 0;
  a[o + 4] = 0; a[o + 5] = sy; a[o + 6] = 0; a[o + 7] = 0;
  a[o + 8] = hx * sc; a[o + 9] = 0; a[o + 10] = hz * sc; a[o + 11] = 0;
  a[o + 12] = x; a[o + 13] = y; a[o + 14] = z; a[o + 15] = 1;
}

/** Chains a handler onto game.interact, which vehicles.js calls when F is pressed on foot. */
export function addInteract(game, fn) {
  const prev = game.interact;
  game.interact = player => !!fn(player) || !!prev?.(player);
}

/** Fixed-size spatial hash rebuilt each frame. */
export class Hash {
  constructor(cell, max) { this.cell = cell; this.head = new Int32Array(4096).fill(-1); this.next = new Int32Array(max); this.used = new Int32Array(max); this.n = 0; }
  clear() { for (let i = 0; i < this.n; i++) this.head[this.used[i]] = -1; this.n = 0; }
  key(ix, iz) { return ((ix * 73856093) ^ (iz * 19349663)) & 4095; }
  add(id, x, z) {
    const k = this.key(Math.floor(x / this.cell), Math.floor(z / this.cell));
    this.next[id] = this.head[k]; this.head[k] = id; this.used[this.n++] = k;
  }
}

const LIMIT = [17, 15, 13, 12, 11, 9, 9, 6];
const PAINT = [0xc8382f, 0xe8e4da, 0x2b2e33, 0x3763a6, 0xb9bec4, 0x2f7a5a, 0xd9a32b, 0x7a2d3a, 0xf2c230, 0x59626e, 0xeae7df, 0x1d1f23];
const BEZ = 8;

function makeCar() {
  return {
    active: false, type: 0, knocked: false, half: 2.3, d: 0, lane: 0, s: 0, next: -1, nlane: 0, conn: 0, u: 0, clen: 1,
    p: new Float32Array(8), x: 0, z: 0, hx: 0, hz: 1, v: 0, a: 0, vx: 0, vz: 0, spin: 0, age: 0, pace: 1, color: 0,
    gap: 1e3, waited: 0, blocker: -1, hold: -1, turnV: 20, turnDot: 1, turnSide: 0, honkT: 0, dwell: 0,
    route: null, ri: 0, stops: null, atLight: 0,
  };
}

export class Traffic {
  constructor(game) {
    this.game = game;
    const g = this.graph = game.city.graph;
    this.paths = new Map();
    this._pt = { x: 0, z: 0, tx: 1, tz: 0 };
    this._pt2 = { x: 0, z: 0, tx: 1, tz: 0 };
    this._v = new Vector3(); this._push = new Vector3();
    this._color = new Color();
    this._rand = 12345;
    this._buildGraph(g);
    // The same intersection grouping and stop-line offsets the worker paints with. Only the pole placement needs
    // the tiles, so empty ones are enough here.
    const empty = { layers: [[], [], [], [], [], []], buildings: [] };
    this.roads = prepareRoads({ graph: g, NX: 7, NZ: 10, TILE: 512, X0: -1792, Z0: -2560, lLines: [], tiles: new Array(70).fill(empty) });
    this._seen = new Int32Array(16);
    this._depths();
    this.buses = new Buses(game, this);
    const nb = this.buses.count;
    this.cars = [];
    for (let i = 0; i < CARS + nb; i++) this.cars.push(makeCar());
    this.total = this.cars.length;
    this.hash = new Hash(12, this.total + 64);
    this.statics = [];
    for (let i = 0; i < 64; i++) this.statics.push({ x: 0, z: 0, hx: 0, hz: 1, half: 2.3, v: 0 });
    this.nStatic = 0;
    this.nodeCount = new Int16Array(g.nx.length);
    this.nodeIn = new Int32Array(g.nx.length);
    this.nodeDx = new Float32Array(g.nx.length);
    this.nodeDz = new Float32Array(g.nx.length);
    this.nodeLeft = new Uint8Array(g.nx.length);
    this.last = null;
    this.hitCool = 0;
    this.frame = 0;
    this._mesh();
    this.buses.attach(this.cars, CARS);
  }

  rand() { this._rand = (this._rand * 16807) % 2147483647; return (this._rand - 1) / 2147483646; }

  _mesh() {
    const geo = body.carGeometry();
    geo.deleteAttribute('part');
    this.tint = new InstancedBufferAttribute(new Float32Array(CARS * 3).fill(1), 3);
    geo.setAttribute('tint', this.tint);
    const m = this.mesh = new InstancedMesh(geo, body.paintMaterial({ instanced: true }), CARS);
    m.instanceMatrix.setUsage(DynamicDrawUsage);
    m.instanceMatrix.array.fill(0);
    m.frustumCulled = false; m.castShadow = true; m.receiveShadow = true;
    this.game.scene.add(m);
  }

  // ---------- graph ----------
  _buildGraph(g) {
    const E = g.edges.length, N = g.nx.length;
    const deg = this.deg = new Uint8Array(N), wmax = new Float32Array(N);
    for (const e of g.edges) for (const n of [e.a, e.b]) { deg[n]++; wmax[n] = Math.max(wmax[n], e.w); }
    this.trim = new Float32Array(N);
    for (let n = 0; n < N; n++) this.trim[n] = deg[n] < 2 ? 0 : deg[n] === 2 ? 1.5 : wmax[n] * 0.5 + 2;
    // prune directed edges that only lead to one-way dead ends
    const good = this.good = new Uint8Array(E * 2);
    for (let d = 0; d < E * 2; d++) good[d] = (d & 1) && g.edges[d >> 1].oneway ? 0 : 1;
    for (let changed = true; changed;) {
      changed = false;
      for (let d = 0; d < E * 2; d++) {
        if (!good[d]) continue;
        const n = this.endNode(d);
        let ok = false;
        for (const o of g.out[n]) if (good[o] && (o >> 1) !== (d >> 1)) { ok = true; break; }
        if (!ok && deg[n] === 1 && !g.edges[d >> 1].oneway) ok = true;
        if (!ok) { good[d] = 0; changed = true; }
      }
    }
    // spawn cells
    this.cells = new Map();
    for (let d = 0; d < E * 2; d++) {
      const e = g.edges[d >> 1];
      if (!good[d] || e.len < 14) continue;
      const p = e.pts, m = (p.length >> 2) << 1;
      const k = cellKey(p[m], p[m + 1]);
      let list = this.cells.get(k);
      if (!list) this.cells.set(k, list = []);
      const weight = Math.ceil(Math.min(e.len, 150) / 40) * (e.cls <= 3 ? 2 : 1);
      for (let i = 0; i < weight; i++) list.push(d);
    }
  }
  startNode(d) { const e = this.graph.edges[d >> 1]; return d & 1 ? e.b : e.a; }
  endNode(d) { const e = this.graph.edges[d >> 1]; return d & 1 ? e.a : e.b; }
  lanes(d) { const e = this.graph.edges[d >> 1]; return e.oneway ? (e.w >= 9 ? 2 : 1) : (e.w >= 13 ? 2 : 1); }
  laneOffset(d, lane) {
    const e = this.graph.edges[d >> 1], n = this.lanes(d);
    if (e.oneway) return n === 1 ? 0 : (lane ? 1 : -1) * e.w * 0.25;
    return n === 1 ? e.w * 0.25 : e.w * (lane ? 0.375 : 0.125);
  }

  /** Lane centre polyline of a directed edge (cached), mitred so offsets stay continuous at bends. */
  path(d, lane) {
    const key = d * 2 + lane;
    let r = this.paths.get(key);
    if (r) return r;
    const e = this.graph.edges[d >> 1], src = e.pts, n = src.length >> 1, rev = d & 1;
    const off = this.laneOffset(d, lane);
    const xy = new Float32Array(n * 2), cum = new Float32Array(n);
    const px = i => src[(rev ? n - 1 - i : i) * 2], pz = i => src[(rev ? n - 1 - i : i) * 2 + 1];
    for (let i = 0; i < n; i++) {
      let ax = 0, az = 0, bx = 0, bz = 0;
      if (i > 0) { ax = px(i) - px(i - 1); az = pz(i) - pz(i - 1); const l = Math.hypot(ax, az) || 1; ax /= l; az /= l; }
      if (i < n - 1) { bx = px(i + 1) - px(i); bz = pz(i + 1) - pz(i); const l = Math.hypot(bx, bz) || 1; bx /= l; bz /= l; }
      if (i === 0) { ax = bx; az = bz; }
      if (i === n - 1) { bx = ax; bz = az; }
      // right of (dx,dz) is (-dz,dx)
      let mx = -az - bz, mz = ax + bx;
      const k = off / Math.max(0.6, 1 + ax * bx + az * bz);
      xy[i * 2] = px(i) + mx * k; xy[i * 2 + 1] = pz(i) + mz * k;
      if (i) cum[i] = cum[i - 1] + Math.hypot(xy[i * 2] - xy[i * 2 - 2], xy[i * 2 + 1] - xy[i * 2 - 1]);
    }
    const len = cum[n - 1] || 0.1;
    r = {
      xy, cum, len,
      t0: Math.min(this.trim[this.startNode(d)], len * 0.42),
      t1: Math.min(this.trim[this.endNode(d)], len * 0.42),
    };
    this.paths.set(key, r);
    return r;
  }

  sample(p, s, out) {
    const cum = p.cum, n = cum.length;
    if (s < 0) s = 0; else if (s > p.len) s = p.len;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
    const ax = p.xy[lo * 2], az = p.xy[lo * 2 + 1], dx = p.xy[hi * 2] - ax, dz = p.xy[hi * 2 + 1] - az;
    const l = Math.hypot(dx, dz) || 1, t = Math.max(0, Math.min(1, (s - cum[lo]) / (cum[hi] - cum[lo] || 1)));
    out.x = ax + dx * t; out.z = az + dz * t; out.tx = dx / l; out.tz = dz / l;
    return out;
  }

  chooseNext(c) {
    const g = this.graph, d = c.d, n = this.endNode(d), list = g.out[n];
    if (c.route) { c.next = c.route[(c.ri + 1) % c.route.length]; }
    else {
      const t = this.sample(this.path(d, c.lane), 1e9, this._pt2), tx = t.tx, tz = t.tz;
      let total = 0, pick = -1, fallback = -1;
      for (let i = 0; i < list.length; i++) {
        const o = list[i];
        const e = g.edges[o >> 1];
        if ((o & 1) && e.oneway) continue;
        if ((o >> 1) === (d >> 1)) continue;
        fallback = o;
        if (!this.good[o]) continue;
        const u = this.sample(this.path(o, 0), Math.min(12, e.len * 0.5), this._pt2);
        const dot = tx * u.tx + tz * u.tz;
        if (dot < -0.75) continue;
        const w = (dot > 0.8 ? 5 : 1) * (e.cls <= 3 ? 2 : 1);
        total += w;
        if (this.rand() * total < w) pick = o;
      }
      if (pick < 0) pick = fallback;
      // U-turn only at a true dead end
      if (pick < 0 && this.deg[n] === 1 && !g.edges[d >> 1].oneway) pick = d ^ 1;
      c.next = pick;
    }
    if (c.next < 0) { c.turnV = 6; c.turnDot = 1; c.turnSide = 0; return; }
    const a = this.sample(this.path(d, c.lane), this.path(d, c.lane).len - this.path(d, c.lane).t1, this._pt2);
    const ax = a.tx, az = a.tz;
    const lanes = this.lanes(c.next);
    let b = this.path(c.next, 0);
    const u = this.sample(b, b.t0 + 2, this._pt2);
    c.turnDot = ax * u.tx + az * u.tz;
    c.turnSide = ax * u.tz - az * u.tx; // > 0 right
    c.nlane = lanes === 1 ? 0 : c.turnSide > 0.5 ? 1 : c.turnSide < -0.5 ? 0 : Math.min(c.lane, 1);
    if (c.route) c.nlane = lanes - 1;
    const angle = Math.acos(Math.max(-1, Math.min(1, c.turnDot)));
    const radius = (this.trim[n] * 1.6 + 2) / Math.max(0.05, angle);
    c.turnV = Math.max(3.5, Math.min(20, Math.sqrt(3 * radius)));
  }

  _connector(c) {
    const P = this.path(c.d, c.lane), Q = this.path(c.next, c.nlane), p = c.p;
    const a = this.sample(P, P.len - P.t1, this._pt), b = this.sample(Q, Q.t0, this._pt2);
    const chord = Math.hypot(b.x - a.x, b.z - a.z), k = Math.max(0.5, chord * 0.4);
    p[0] = a.x; p[1] = a.z; p[2] = a.x + a.tx * k; p[3] = a.z + a.tz * k;
    p[4] = b.x - b.tx * k; p[5] = b.z - b.tz * k; p[6] = b.x; p[7] = b.z;
    let len = 0, lx = a.x, lz = a.z;
    for (let i = 1; i <= BEZ; i++) {
      const q = this._bez(p, i / BEZ, this._pt);
      len += Math.hypot(q.x - lx, q.z - lz); lx = q.x; lz = q.z;
    }
    c.clen = Math.max(0.3, len);
  }
  _bez(p, t, out) {
    const m = 1 - t, a = m * m * m, b = 3 * m * m * t, c = 3 * m * t * t, d = t * t * t;
    out.x = a * p[0] + b * p[2] + c * p[4] + d * p[6];
    out.z = a * p[1] + b * p[3] + c * p[5] + d * p[7];
    const e = 3 * m * m, f = 6 * m * t, h = 3 * t * t;
    let tx = e * (p[2] - p[0]) + f * (p[4] - p[2]) + h * (p[6] - p[4]);
    let tz = e * (p[3] - p[1]) + f * (p[5] - p[3]) + h * (p[7] - p[5]);
    const l = Math.hypot(tx, tz) || 1;
    out.tx = tx / l; out.tz = tz / l;
    return out;
  }

  /** Point `dist` metres ahead of car c along its planned route. */
  ahead(c, dist, out) {
    if (c.conn) {
      if (dist <= c.clen - c.u) return this._bez(c.p, (c.u + dist) / c.clen, out);
      const Q = this.path(c.next, c.nlane);
      return this.sample(Q, Q.t0 + dist - (c.clen - c.u), out);
    }
    const P = this.path(c.d, c.lane), rest = P.len - P.t1 - c.s;
    if (dist <= rest || c.next < 0) return this.sample(P, c.s + dist, out);
    const Q = this.path(c.next, c.nlane), extra = dist - rest;
    const a = this.sample(P, P.len - P.t1, out), ax = a.x, az = a.z;
    const b = this.sample(Q, Q.t0, out), bx = b.x, bz = b.z, chord = Math.hypot(bx - ax, bz - az);
    if (extra < chord) { out.x = ax + (bx - ax) * extra / chord; out.z = az + (bz - az) * extra / chord; return out; }
    return this.sample(Q, Q.t0 + extra - chord, out);
  }

  // ---------- spawning ----------
  place(c, d, lane, s) {
    const P = this.path(d, lane);
    c.d = d; c.lane = lane; c.s = s; c.conn = 0; c.u = 0; c.knocked = false; c.v = 0; c.a = 0; c.hold = -1;
    c.gap = 1e3; c.waited = 0; c.blocker = -1; c.age = 0; c.honkT = 0; c.dwell = 0; c.spin = 0;
    const q = this.sample(P, s, this._pt);
    c.x = q.x; c.z = q.z; c.hx = q.tx; c.hz = q.tz;
    c.active = true;
    this.chooseNext(c);
  }

  free(c, i) {
    this._release(c);
    c.active = false;
    if (i < CARS) { this.mesh.instanceMatrix.array.fill(0, i * 16, i * 16 + 16); }
  }
  _release(c) { if (c.hold >= 0) { if (this.nodeCount[c.hold] > 0) this.nodeCount[c.hold]--; c.hold = -1; } }

  trySpawn(i, px, pz, fx, fz, anywhere) {
    const c = this.cars[i];
    const rx = px + (this.rand() - 0.5) * 520, rz = pz + (this.rand() - 0.5) * 520;
    const list = this.cells.get(cellKey(rx, rz));
    if (!list) return false;
    const d = list[(this.rand() * list.length) | 0];
    const lane = this.lanes(d) > 1 && this.rand() < 0.5 ? 1 : 0;
    const P = this.path(d, lane);
    const s = P.t0 + this.rand() * (P.len - P.t0 - P.t1);
    const q = this.sample(P, s, this._pt);
    const dx = q.x - px, dz = q.z - pz, dist = Math.hypot(dx, dz);
    if (dist > 300 || dist < (anywhere ? 25 : 45)) return false;
    if (!anywhere && dist < 220 && dx * fx + dz * fz > -dist * 0.25) return false;
    if (this._occupied(q.x, q.z, 10)) return false;
    c.pace = 0.88 + this.rand() * 0.27;
    this.place(c, d, lane, s);
    c.v = LIMIT[this.graph.edges[d >> 1].cls] * 0.6;
    const col = PAINT[(this.rand() * PAINT.length) | 0];
    c.color = col;
    this._color.setHex(col);
    this.tint.setXYZ(i, this._color.r, this._color.g, this._color.b);
    this.tint.needsUpdate = true;
    this.hash.add(i, c.x, c.z);
    return true;
  }
  _occupied(x, z, r) {
    const h = this.hash, cs = h.cell;
    for (let ix = Math.floor((x - r) / cs); ix <= Math.floor((x + r) / cs); ix++)
      for (let iz = Math.floor((z - r) / cs); iz <= Math.floor((z + r) / cs); iz++)
        for (let id = h.head[h.key(ix, iz)]; id >= 0; id = h.next[id]) {
          const o = this._ent(id);
          if ((o.x - x) ** 2 + (o.z - z) ** 2 < r * r) return true;
        }
    return false;
  }
  _ent(id) { return id < this.total ? this.cars[id] : this.statics[id - this.total]; }

  // ---------- look-ahead ----------
  /** Free distance along the planned path before something is in the way. Sets c.blocker (-2 = player). */
  _look(c, i, player) {
    const front = c.half + 0.3, range = Math.min(48, 7 + c.v * c.v / 6 + c.v * 0.5);
    const h = this.hash, cs = h.cell, pt = this._pt;
    const pl = player.on, px = player.x, pz = player.z, pr = player.r;
    for (let dist = front; dist <= front + range; dist += 2.2) {
      this.ahead(c, dist, pt);
      const x = pt.x, z = pt.z;
      if (pl && (x - px) ** 2 + (z - pz) ** 2 < pr * pr) { c.blocker = -2; return dist - front - 1.2; }
      const x0 = Math.floor((x - 7) / cs), x1 = Math.floor((x + 7) / cs), z0 = Math.floor((z - 7) / cs), z1 = Math.floor((z + 7) / cs);
      for (let ix = x0; ix <= x1; ix++) for (let iz = z0; iz <= z1; iz++) {
        for (let id = h.head[h.key(ix, iz)]; id >= 0; id = h.next[id]) {
          if (id === i) continue;
          const o = this._ent(id);
          const dx = x - o.x, dz = z - o.z;
          if (dx * dx + dz * dz > (o.half + 1.9) ** 2) continue;
          // distance from the sample to the other body's axis segment
          let t = dx * o.hx + dz * o.hz;
          const m = o.half - 1;
          t = t > m ? m : t < -m ? -m : t;
          const ex = dx - o.hx * t, ez = dz - o.hz * t;
          if (ex * ex + ez * ez > 1.9 * 1.9) continue;
          if ((o.x - c.x) * c.hx + (o.z - c.z) * c.hz < 0) continue; // behind me
          const dot = c.hx * o.hx + c.hz * o.hz;
          if (id < this.total) {
            if (dot < -0.5 && !o.knocked) continue;                 // oncoming, other lane
            if (dot < 0.5 && !o.knocked) {                          // crossing: break mutual waits
              if (o.blocker === i && i < id) continue;
              if (c.waited > 7) continue;
            }
          }
          c.blocker = id;
          return dist - front - 1.2;
        }
      }
    }
    c.blocker = -1;
    return 1e3;
  }

  _tryEnter(c, node, rest) {
    const P = this.path(c.d, c.lane), t = this.sample(P, P.len - P.t1, this._pt2);
    const tx = t.tx, tz = t.tz, left = c.turnSide < -0.4 ? 1 : 0;
    if (this.nodeCount[node] > 0 && c.waited < 6) {
      const same = this.nodeIn[node] === c.d;
      const dot = tx * this.nodeDx[node] + tz * this.nodeDz[node];
      if (!(same || dot > 0.85 || (dot < -0.8 && !left && !this.nodeLeft[node]))) return false;
    }
    // don't block the box: is there a stopped car just past the junction?
    if (c.next >= 0 && c.waited < 10) {
      const Q = this.path(c.next, c.nlane);
      for (let k = 1.5; k < 8; k += 3) {
        const q = this.sample(Q, Q.t0 + k, this._pt2), h = this.hash, cs = h.cell;
        for (let ix = Math.floor((q.x - 3) / cs); ix <= Math.floor((q.x + 3) / cs); ix++)
          for (let iz = Math.floor((q.z - 3) / cs); iz <= Math.floor((q.z + 3) / cs); iz++)
            for (let id = h.head[h.key(ix, iz)]; id >= 0; id = h.next[id]) {
              const o = this._ent(id);
              if (o !== c && o.v < 1 && (o.x - q.x) ** 2 + (o.z - q.z) ** 2 < 6) return false;
            }
      }
    }
    this._release(c);
    if (this.nodeCount[node]++ === 0) { this.nodeIn[node] = c.d; this.nodeDx[node] = tx; this.nodeDz[node] = tz; this.nodeLeft[node] = left; }
    else if (left) this.nodeLeft[node] = 1;
    c.hold = node;
    return true;
  }

  /** Per signalled approach (directed edge): metres from its stop line to the far side of the junction. */
  _depths() {
    const g = this.graph, R = this.roads, size = new Map(), at = [];
    for (const c of R.crossings) {
      const o = c.along(0, 0), k = `${Math.round(o[0])},${Math.round(o[1])}`;
      size.set(k, Math.max(size.get(k) ?? 0, c.D));
      at.push([o, k]);
    }
    this.depth = new Map();
    for (let d = 0; d < g.edges.length * 2; d++) {
      if (this.stopLine(d) < 0) continue;
      const n = this.endNode(d);
      let best = null, bd = Infinity;
      for (const [o, k] of at) { const q = (o[0] - g.nx[n]) ** 2 + (o[1] - g.nz[n]) ** 2; if (q < bd) { bd = q; best = k; } }
      this.depth.set(d, 2 * (size.get(best) ?? 8) + 8);
    }
  }

  /** Painted stop line of directed edge d: metres from its end node, or -1 if it has none. */
  stopLine(d) {
    const t = this.roads.trims.get((d >> 1) * 2 + (d & 1 ? 0 : 1));
    return t === undefined ? -1 : t - 1;
  }

  /** Metres from the front bumper to the next stop line on the route; sets this._appr to its edge. */
  _toLine(c) {
    const nose = c.half + 0.25;
    if (c.conn) {
      const T = this.stopLine(c.next);
      if (T < 0) return Infinity;
      const Q = this.path(c.next, c.nlane);
      this._appr = c.next; this._apprLane = c.nlane;
      return c.clen - c.u + Q.len - Q.t0 - T - nose;
    }
    const P = this.path(c.d, c.lane), T = this.stopLine(c.d);
    if (T >= 0) { this._appr = c.d; this._apprLane = c.lane; return P.len - c.s - T - nose; }
    if (c.next < 0) return Infinity;
    // a very short approach: its line lies back on the edge before it
    const T2 = this.stopLine(c.next);
    if (T2 < 0) return Infinity;
    const Q = this.path(c.next, c.nlane);
    if (T2 <= Q.len) return Infinity;
    this._appr = c.next; this._apprLane = c.nlane;
    return P.len - c.s + Q.len - T2 - nose;
  }

  /** Keep clear: is there room past the junction for this car, after those already on their way out? */
  _noRoom(c, line, depth) {
    const h = this.hash, cs = h.cell, pt = this._pt2, seen = this._seen;
    const need = c.half * 2 + 2, from = line + c.half;
    let n = 0, coming = 0;
    for (let k = from + 2; k < from + depth + 45; k += 3.5) {
      const q = this.ahead(c, k, pt), qx = q.x, qz = q.z, tx = q.tx ?? c.hx, tz = q.tz ?? c.hz;
      for (let ix = Math.floor((qx - 3) / cs); ix <= Math.floor((qx + 3) / cs); ix++)
        for (let iz = Math.floor((qz - 3) / cs); iz <= Math.floor((qz + 3) / cs); iz++)
          for (let id = h.head[h.key(ix, iz)]; id >= 0; id = h.next[id]) {
            const o = this._ent(id);
            if (o === c || o.hx * tx + o.hz * tz < 0.6 || (o.x - qx) ** 2 + (o.z - qz) ** 2 > 7) continue;
            let old = false;
            for (let j = 0; j < n; j++) if (seen[j] === id) old = true;
            if (old || n >= seen.length) continue;
            seen[n++] = id;
            // a standing car ends the free road; moving ones will take their share of it
            if (o.v < 1.5) return k - from - o.half - coming < depth + need;
            coming += o.half * 2 + 2;
          }
    }
    return false;
  }

  _drive(c, i, dt, player, near) {
    const g = this.graph;
    const e = g.edges[c.d >> 1];
    const P = this.path(c.d, c.lane);
    let target = c.route ? 10 : LIMIT[e.cls] * c.pace;

    // look-ahead is refreshed every other frame for distant cars
    if (near || ((this.frame + i) & 1) === 0) c.gap = this._look(c, i, player);
    else c.gap -= c.v * dt;
    let gap = c.gap;

    const rest = c.conn ? 0 : P.len - P.t1 - c.s;
    if (!c.conn) {
      if (c.turnV < target) target = Math.min(target, Math.sqrt(c.turnV * c.turnV + 4.4 * Math.max(0, rest)));
      const node = this.endNode(c.d);
      // unsignalled junctions take turns; signalled ones are ruled by their stop lines below
      if (this.deg[node] > 2 && this.roads.owner[node] < 0) {
        const reach = c.v * c.v / 6 + 5;
        const toLine = rest - c.half - 0.3;
        if (toLine < reach && c.hold !== node && !this._tryEnter(c, node, rest)) gap = Math.min(gap, Math.max(0, toLine));
      }
    } else target = Math.min(target, c.turnV);

    const line = this._toLine(c);
    c.atLight = 0;
    if (line > -1.5 && line < c.v * c.v / 6 + 8) {
      const d = this._appr, A = this.path(d, this._apprLane), t = this.sample(A, A.len - A.t1, this._pt2);
      const state = this.game.city.signal(this.endNode(d), t.tx, t.tz);
      if (state === 2 || (state === 1 && line > c.v * c.v / 9) || (c.waited < 40 && line < c.v * c.v / 8 + 4 && this._noRoom(c, line, this.depth.get(d)))) {
        gap = Math.min(gap, Math.max(0, line));
        c.atLight = 1;
      }
    }

    if (c.stops) gap = Math.min(gap, this.buses.stopGap(c, i, dt));

    if (gap < 1e3) target = Math.min(target, Math.sqrt(2 * 3.2 * Math.max(0, gap)));
    if (target < 0.4 && gap < 0.3) target = 0;
    let acc = (target - c.v) * 1.8;
    acc = acc > 2.4 ? 2.4 : acc < -7 ? -7 : acc;
    c.a += (acc - c.a) * Math.min(1, dt * 8);
    c.v = Math.max(0, c.v + c.a * dt);
    if (target === 0 && c.v < 0.3) c.v = 0;
    let step = c.v * dt;
    if (gap < step) { step = Math.max(0, gap); c.v = step / dt; }
    c.gap = c.gap < 1e3 ? c.gap : 1e3;

    if (c.v < 0.5) c.waited += dt; else c.waited = 0;

    if (c.conn) {
      c.u += step;
      if (c.u >= c.clen) {
        const extra = c.u - c.clen;
        c.d = c.next; c.lane = c.nlane; c.conn = 0;
        if (c.route) c.ri = (c.ri + 1) % c.route.length;
        c.s = this.path(c.d, c.lane).t0 + extra;
        this.chooseNext(c);
      }
    } else {
      c.s += step;
      if (c.s >= P.len - P.t1) {
        if (c.next < 0) { this.free(c, i); return; }
        this._connector(c);
        c.conn = 1; c.u = Math.min(c.clen * 0.99, c.s - (P.len - P.t1));
      }
      if (c.hold >= 0 && c.hold === this.startNode(c.d) && c.s > this.path(c.d, c.lane).t0 + c.half) this._release(c);
    }

    const q = c.conn ? this._bez(c.p, c.u / c.clen, this._pt) : this.sample(this.path(c.d, c.lane), c.s, this._pt);
    const k = Math.min(1, dt * 9);
    let hx = c.hx + (q.tx - c.hx) * k, hz = c.hz + (q.tz - c.hz) * k;
    const l = Math.hypot(hx, hz) || 1;
    hx /= l; hz /= l;
    c.vx = (q.x - c.x) / dt; c.vz = (q.z - c.z) / dt;
    c.x = q.x; c.z = q.z; c.hx = hx; c.hz = hz;

    if (c.blocker === -2 && c.v < 1) {
      c.honkT += dt;
      if (c.honkT > 1.6) { c.honkT = -3 - this.rand() * 4; this.game.audio?.honk?.(c.x, c.z); }
    } else if (c.honkT > 0) c.honkT = 0;
  }

  _knocked(c, dt) {
    const sp = Math.hypot(c.vx, c.vz);
    const ns = Math.max(0, sp - 7 * dt) * Math.exp(-0.8 * dt);
    const f = sp > 0.01 ? ns / sp : 0;
    c.vx *= f; c.vz *= f; c.v = ns;
    const p = this._push;
    p.set(c.x + c.vx * dt, 0, c.z + c.vz * dt);
    const col = this.game.col;
    if (col?.push(p, 1.3, 0.2, 1.4)) {
      const vn = c.vx * col.nx + c.vz * col.nz;
      if (vn < 0) { c.vx -= 1.4 * vn * col.nx; c.vz -= 1.4 * vn * col.nz; }
    }
    c.x = p.x; c.z = p.z;
    const a = c.spin * dt, cs = Math.cos(a), sn = Math.sin(a);
    const hx = c.hx * cs + c.hz * sn, hz = c.hz * cs - c.hx * sn;
    c.hx = hx; c.hz = hz;
    c.spin *= Math.exp(-2 * dt);
  }

  _knock(c, vx, vz, spin) {
    if (c.type === 1) return;
    this._release(c);
    c.knocked = true; c.vx = vx; c.vz = vz; c.spin = spin; c.age = 0;
  }

  /** Player on foot or in a car against one traffic body (two circles each). */
  _contact(c, player, dt) {
    const P = this.game.player;
    const veh = P.mode === 'car' ? P.vehicle : null;
    const m = c.half - 1.1;
    if (veh) {
      const vh = veh.yaw, ax = headX(vh), az = headZ(vh);
      for (let k = -1; k <= 1; k += 2) for (let j = -1; j <= 1; j += 2) {
        const x = c.x + c.hx * m * k, z = c.z + c.hz * m * k;
        const dx = veh.pos.x + ax * 1.2 * j - x, dz = veh.pos.z + az * 1.2 * j - z;
        const d = Math.hypot(dx, dz);
        if (d >= 2.1 || d < 1e-4 || Math.abs(veh.pos.y) > 2) continue;
        const at = veh.p ?? veh.pos; // vehicles.js simulates p and presents pos
        const nx = dx / d, nz = dz / d;
        const rel = (c.vx - veh.vel.x) * nx + (c.vz - veh.vel.z) * nz; // closing speed
        at.x += nx * (2.1 - d); at.z += nz * (2.1 - d);
        if (rel > 0) {
          const give = c.type === 1 ? 1.1 : 0.45;
          veh.vel.x += nx * rel * give; veh.vel.z += nz * rel * give;
          if (rel > 2.5 && c.type === 0) {
            this._knock(c, c.vx - nx * rel * 0.8, c.vz - nz * rel * 0.8, (this.rand() - 0.5) * rel * 0.35);
            this.game.audio?.crash?.(rel);
          }
        }
        return;
      }
    } else if (P.mode === 'foot' && P.pos.y < 1.8 && P.pos.y > -1) {
      let t = (P.pos.x - c.x) * c.hx + (P.pos.z - c.z) * c.hz;
      t = t > m ? m : t < -m ? -m : t;
      const x = c.x + c.hx * t, z = c.z + c.hz * t;
      const dx = P.pos.x - x, dz = P.pos.z - z, d = Math.hypot(dx, dz);
      if (d >= 1.45 || d < 1e-4) return;
      P.pos.x += dx / d * (1.45 - d); P.pos.z += dz / d * (1.45 - d);
      const speed = Math.hypot(c.vx, c.vz);
      if (speed > 5 && this.hitCool <= 0 && c.vx * dx + c.vz * dz > 0) {
        this.hitCool = 2;
        P.hitBy?.(c.vx, c.vz);
      }
    }
  }

  update(dt) {
    if (!(dt > 0)) return;
    const game = this.game, P = game.player, cam = game.camera;
    this.frame++;
    this.hitCool -= dt;
    const focus = P?.focus ?? P?.pos;
    if (!focus) return;
    const px = focus.x, pz = focus.z;
    let fx = 0, fz = 0;
    if (cam) { cam.getWorldDirection(this._v); const l = Math.hypot(this._v.x, this._v.z) || 1; fx = this._v.x / l; fz = this._v.z / l; }

    let fill = false;
    if (!this.last) { this.last = new Vector3(px, 0, pz); fill = true; }
    else if (Math.hypot(px - this.last.x, pz - this.last.z) > 120) {
      fill = true;
      for (let i = 0; i < CARS; i++) if (this.cars[i].active) this.free(this.cars[i], i);
    }
    this.last.set(px, 0, pz);

    // hash of everything solid on the road
    const h = this.hash;
    h.clear();
    for (let i = 0; i < this.total; i++) { const c = this.cars[i]; if (c.active) h.add(i, c.x, c.z); }
    this.nStatic = 0;
    const list = game.vehicles?.list;
    if (list) for (let i = 0; i < list.length && this.nStatic < 64; i++) {
      const v = list[i];
      if ((v === P.vehicle && P.mode !== 'foot') || v.pos.y > 2.5 || v.pos.y < -1.5) continue;
      const s = this.statics[this.nStatic];
      s.x = v.pos.x; s.z = v.pos.z; s.hx = headX(v.yaw); s.hz = headZ(v.yaw); s.v = 0; s.half = 2.3;
      h.add(this.total + this.nStatic++, s.x, s.z);
    }

    const pl = this._player || (this._player = { on: false, x: 0, z: 0, r: 2 });
    const onStreet = P.pos.y < 2 && P.pos.y > -1 && P.mode !== 'boat';
    pl.on = onStreet; pl.x = P.pos.x; pl.z = P.pos.z; pl.r = P.mode === 'car' ? 2.6 : 1.7;

    // spawn
    if (fill) {
      let tries = 6000;
      for (let i = 0; i < CARS && tries > 0; i++) if (!this.cars[i].active) while (tries-- > 0 && !this.trySpawn(i, px, pz, fx, fz, true));
    } else {
      let tries = 8;
      for (let i = 0; i < CARS && tries > 0; i++) if (!this.cars[i].active) while (tries-- > 0 && !this.trySpawn(i, px, pz, fx, fz, false));
    }

    for (let i = 0; i < this.total; i++) {
      const c = this.cars[i];
      if (!c.active) continue;
      const dx = c.x - px, dz = c.z - pz, dist2 = dx * dx + dz * dz;
      c.age += dt;
      if (i < CARS) {
        const behind = dx * fx + dz * fz < -0.3 * Math.sqrt(dist2);
        if (dist2 > 350 * 350 || (c.knocked && (dist2 > 220 * 220 || (c.age > 30 && behind && dist2 > 900)))
          || (c.waited > 30 && !c.atLight && behind && dist2 > 2500) || (c.waited > 60 && dist2 > 6400)) { this.free(c, i); continue; }
      }
      if (c.knocked) this._knocked(c, dt);
      else this._drive(c, i, dt, pl, dist2 < 8100);
      if (!c.active) continue;
      if (dist2 < 900 && P.mode !== 'boat') this._contact(c, P, dt);
      if (i < CARS) putMatrix(this.mesh.instanceMatrix.array, i, c.x, 0, c.z, c.hx * FORWARD, c.hz * FORWARD);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.buses.update(dt);
  }

  /** Removes the nearest car within r of pos and describes it, so vehicles.js can make it drivable. */
  takeNearest(pos, r) {
    if (pos.y > 2.5 || pos.y < -2) return null; // not from a platform above the street
    let best = -1, bd = r * r;
    for (let i = 0; i < CARS; i++) {
      const c = this.cars[i];
      if (!c.active) continue;
      const d = (c.x - pos.x) ** 2 + (c.z - pos.z) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    if (best < 0) return null;
    const c = this.cars[best];
    const res = { x: c.x, z: c.z, yaw: yawOf(c.hx, c.hz), color: c.color };
    if (!c.knocked) this.game.people?.driverOut?.(c.x, c.z, c.hx, c.hz);
    this.free(c, best);
    return res;
  }

  /** fn(x, z, radius, vx, vz) for every car circle within r of (x, z). */
  obstacles(x, z, r, fn) {
    for (let i = 0; i < this.total; i++) {
      const c = this.cars[i];
      if (!c.active || (c.x - x) ** 2 + (c.z - z) ** 2 > (r + 8) ** 2) continue;
      const m = c.half - 1.1;
      for (let k = -m; k <= m + 0.01; k += c.type ? m / 2 : m * 2) fn(c.x + c.hx * k, c.z + c.hz * k, 1.15, c.vx, c.vz);
    }
  }
}

function cellKey(x, z) { return (Math.floor(x / 128) + 512) * 4096 + Math.floor(z / 128) + 512; }
