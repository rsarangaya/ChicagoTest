// CTA elevated trains on the real lines from cta.js: shared-track block reservation, stations, doors,
// walk-in cars, rider collision (floorAt / velAt / carry / push), countdowns and announcements.
import { Color, Vector3, InstancedBufferAttribute, MeshLambertMaterial } from 'three/webgpu';
import * as cta from './cta.js';
import { boxes, instanced } from './bus.js';
import { putMatrix, yawOf, addInteract } from './traffic.js';

export const FLOOR = 7.6, ROOF = FLOOR + 2.55;
export const CARS_PER = 4, CAR = 14.6, COUPLE = 0.5, LEN = CARS_PER * CAR + (CARS_PER - 1) * COUPLE;
export const DOOR_V = 3.6, DOOR_W = 1.5, HALF_W = 1.42, HALF_L = CAR / 2;
const DS = 3, NODE_R = 2.8, PINCH_R = 3.7, DWELL = 12, PER_LINE = 3, MAX_TRAINS = 16, HEADWAY = 100;
const MARGIN = Math.ceil((LEN + 14) / DS);
const ACC = 1.0, BRAKE = 1.0;

const hex = c => typeof c === 'string' ? parseInt(c.replace('#', ''), 16) : c;

/** Precomputes geometry, speed limits and conflict nodes for every line. */
export function buildLines(LINES, STATIONS) {
  const lines = LINES.map(src => {
    const p = src.pts, n = p.length >> 1;
    const cum = new Float32Array(n);
    for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(p[i * 2] - p[i * 2 - 2], p[i * 2 + 1] - p[i * 2 - 1]);
    const L = { name: src.name, color: hex(src.color), closed: !!src.closed, pts: p, cum, len: cum[n - 1], stops: [] };
    L.m = Math.max(1, Math.floor(L.len / DS) + 1);
    L.x = new Float32Array(L.m); L.z = new Float32Array(L.m);
    const q = { x: 0, z: 0 };
    for (let k = 0; k < L.m; k++) { pointAt(L, k * DS, q); L.x[k] = q.x; L.z[k] = q.z; }
    return L;
  });
  // speed limits from curvature, then a backwards braking pass
  for (const L of lines) {
    const v = L.vmax = new Float32Array(L.m);
    const head = k => { const a = Math.max(0, k - 1), b = Math.min(L.m - 1, k + 1); return Math.atan2(L.z[b] - L.z[a], L.x[b] - L.x[a]); };
    for (let k = 0; k < L.m; k++) {
      let d = head(Math.min(L.m - 1, k + 2)) - head(Math.max(0, k - 2));
      d = Math.abs(Math.atan2(Math.sin(d), Math.cos(d)));
      v[k] = Math.max(5, Math.min(17, Math.sqrt(0.9 * 4 * DS / Math.max(d, 0.01))));
    }
    for (let k = L.m - 2; k >= 0; k--) v[k] = Math.min(v[k], Math.sqrt(v[k + 1] ** 2 + 2 * BRAKE * DS));
  }
  // conflict nodes shared by all lines
  const grid = new Map(), nx = [], nz = [];
  const around = (x, z, r, fn) => {
    for (let i = Math.floor((x - r) / 4); i <= Math.floor((x + r) / 4); i++)
      for (let j = Math.floor((z - r) / 4); j <= Math.floor((z + r) / 4); j++) {
        const l = grid.get(i * 100000 + j);
        if (l) for (const id of l) if ((nx[id] - x) ** 2 + (nz[id] - z) ** 2 < r * r) fn(id);
      }
  };
  for (const L of lines) for (let k = 0; k < L.m; k++) {
    let found = false;
    around(L.x[k], L.z[k], 2, () => { found = true; });
    if (!found) {
      const key = Math.floor(L.x[k] / 4) * 100000 + Math.floor(L.z[k] / 4);
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(nx.length); nx.push(L.x[k]); nz.push(L.z[k]);
    }
  }
  // Where opposite tracks curve closer than the overhanging car bodies need, the two directions exclude each other.
  const fine = lines.map(L => {
    const a = [], q = { x: 0, z: 0 }, q2 = { x: 0, z: 0 };
    for (let k = 0; k < L.m; k++) {
      pointAt(L, k * DS - 1.5, q); pointAt(L, k * DS + 1.5, q2);
      const l = Math.hypot(q2.x - q.x, q2.z - q.z) || 1;
      a.push((q2.x - q.x) / l, (q2.z - q.z) / l);
    }
    return a;
  });
  const pinch = lines.map((L, li) => {
    const out = new Uint8Array(L.m);
    for (let k = 0; k < L.m; k++) {
      if (L.vmax[k] > 12) continue;
      for (let mi = 0; mi < lines.length && !out[k]; mi++) {
        const M = lines[mi];
        for (let j = 0; j < M.m; j++) {
          if (Math.abs(M.x[j] - L.x[k]) > PINCH_R || Math.abs(M.z[j] - L.z[k]) > PINCH_R) continue;
          if (Math.hypot(M.x[j] - L.x[k], M.z[j] - L.z[k]) < PINCH_R && fine[li][k * 2] * fine[mi][j * 2] + fine[li][k * 2 + 1] * fine[mi][j * 2 + 1] < -0.5) { out[k] = 1; break; }
        }
      }
    }
    return out;
  });
  const users = nx.map(() => []);
  for (let li = 0; li < lines.length; li++) {
    const L = lines[li];
    L.start = new Int32Array(L.m + 1);
    const items = [];
    for (let k = 0; k < L.m; k++) {
      L.start[k] = items.length;
      around(L.x[k], L.z[k], pinch[li][k] ? PINCH_R : NODE_R, id => { items.push(id); users[id].push(li, k); });
    }
    L.start[L.m] = items.length;
    L.items = Int32Array.from(items);
  }
  // junction samples: merges, splits and crossings
  const q = { x: 0, z: 0 }, q2 = { x: 0, z: 0 };
  for (let li = 0; li < lines.length; li++) {
    const L = lines[li];
    L.junc = pinch[li].slice();
    for (let k = 0; k < L.m; k++) {
      for (let i = L.start[k]; i < L.start[k + 1] && !L.junc[k]; i++) {
        const u = users[L.items[i]];
        for (let j = 0; j < u.length; j += 2) {
          const M = lines[u[j]], mk = u[j + 1];
          if (M === L && Math.abs(mk - k) < 12) continue;
          const s = k * DS, t = mk * DS;
          if (Math.hypot(M.x[mk] - L.x[k], M.z[mk] - L.z[k]) > PINCH_R) continue;
          let differs = false;
          for (const off of [-22, 22]) {
            if (!L.closed && (s + off < 0 || s + off > L.len)) continue;
            if (!M.closed && (t + off < 0 || t + off > M.len)) continue;
            pointAt(L, s + off, q); pointAt(M, t + off, q2);
            if (Math.hypot(q.x - q2.x, q.z - q2.z) > 5) differs = true;
          }
          if (differs) { L.junc[k] = 1; break; }
        }
      }
    }
  }
  // stations
  for (let li = 0; li < lines.length; li++) {
    const L = lines[li];
    for (const st of LINES[li].stops) {
      const station = typeof st.station === 'number' ? STATIONS[st.station] : STATIONS.find(s => s.name === st.station) ?? st.station;
      if (!station) continue;
      pointAt(L, st.s, q);
      let plat = null, best = 12;
      for (const p of station.platforms ?? []) {
        // distance from the track point to the platform's centre line
        const dx = q.x - p.x, dz = q.z - p.z, t = Math.max(-p.len / 2, Math.min(p.len / 2, dx * p.dirx + dz * p.dirz));
        const d = Math.hypot(dx - p.dirx * t, dz - p.dirz * t);
        if (d < best) { best = d; plat = p; }
      }
      let s = st.s, side = 1;
      if (plat) {
        let bd = Infinity;
        for (let o = -60; o <= 60; o += 1) {
          pointAt(L, st.s + o, q);
          const d = (q.x - plat.x) ** 2 + (q.z - plat.z) ** 2;
          if (d < bd) { bd = d; s = st.s + o; }
        }
        pointAt(L, s - 2, q); pointAt(L, s + 2, q2);
        const hx = q2.x - q.x, hz = q2.z - q.z;
        pointAt(L, s, q);
        side = -(plat.x - q.x) * hz + (plat.z - q.z) * hx >= 0 ? 1 : -1; // right of travel = (-hz, hx)
      }
      L.stops.push({ s, head: s + LEN / 2, name: station.name, station, platform: plat, side });
    }
    L.stops.sort((a, b) => a.s - b.s);
  }
  return { lines, nodes: nx.length };
}

export function pointAt(L, s, out) {
  const p = L.pts, cum = L.cum, n = cum.length;
  if (L.closed) { s %= L.len; if (s < 0) s += L.len; }
  let lo = 0;
  if (s >= L.len) lo = n - 2;
  else if (s > 0) { let hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; } }
  const t = (s - cum[lo]) / (cum[lo + 1] - cum[lo] || 1); // outside the line this extrapolates the end segment
  out.x = p[lo * 2] + (p[lo * 2 + 2] - p[lo * 2]) * t;
  out.z = p[lo * 2 + 1] + (p[lo * 2 + 3] - p[lo * 2 + 1]) * t;
  return out;
}

export class Train {
  constructor(game) {
    this.game = game;
    const data = game.ctaData ?? cta;
    const built = buildLines(data.LINES, data.STATIONS);
    this.lines = built.lines;
    this.stations = data.STATIONS;
    this.owner = new Int16Array(built.nodes).fill(-1);
    this.refs = new Uint16Array(built.nodes);
    this.trains = [];
    for (let id = 0; id < MAX_TRAINS; id++) {
      const cars = [];
      for (let i = 0; i < CARS_PER; i++) cars.push({ x: 0, z: 0, hx: 0, hz: 1, px: 0, pz: 0, phx: 0, phz: 1 });
      this.trains.push({ id, active: false, line: null, li: 0, s: 0, v: 0, rel: 0, res: 0, next: 0, dwell: 0, atStop: null, open: 0, side: 1, stopped: 0, cars, said: 0 });
    }
    this.timers = this.lines.map((L, i) => i * 11);
    this.stats = { removed: 0, spawned: 0, served: this.lines.map(L => new Uint16Array(L.stops.length)), maxStall: 0 };
    this.lastDt = 1 / 60;
    this.nx = 0; this.nz = 0;
    this.riding = null; this.nearDist = 1e9; this.nearSpeed = 0;
    this._vel = { x: 0, y: 0, z: 0, yawRate: 0 };
    this._q = { x: 0, z: 0 }; this._q2 = { x: 0, z: 0 }; this._v = new Vector3();
    this._hintT = 0; this._hintText = null;
    this._meshes();
    this.warming = true;
    for (let t = 0; t < 900; t += 0.5) this._simulate(0.5);
    this.warming = false;
    for (const t of this.trains) if (t.active) { this._pose(t); this._pose(t); }
    addInteract(game, p => this._board(p));
  }

  // ---------- meshes ----------
  _meshes() {
    const silver = 0xcbd0d5, trim = 0x8e959c, dark = 0x26282c, seat = 0x2f5b8f, pole = 0xe2b33a, floor = 0x4a4744;
    const b = [];
    b.push([0, -0.07, 0, 2.84, 0.14, CAR, floor], [0, -0.3, 0, 2.6, 0.32, CAR - 0.4, dark]);
    for (const z of [-4.6, 4.6]) {
      b.push([0, -0.66, z, 2.2, 0.4, 2.6, dark]);
      for (const x of [-0.75, 0.75]) for (const dz of [-0.85, 0.85]) b.push([x, -0.72, z + dz, 0.14, 0.56, 0.56, 0x55585e]);
    }
    b.push([0, 2.47, 0, 2.84, 0.16, CAR, silver], [0, 2.6, -2.4, 1.7, 0.12, 4, trim], [0, 2.6, 3.4, 1.7, 0.12, 2.4, trim]);
    const e = DOOR_V + DOOR_W / 2, m = DOOR_V - DOOR_W / 2;
    for (const x of [-HALF_W + 0.05, HALF_W - 0.05]) {
      for (const [a, c] of [[-HALF_L, -e], [-m, m], [e, HALF_L]]) {
        const mid = (a + c) / 2, l = c - a, n = Math.max(1, Math.round(l / 1.45));
        b.push([x, 0.45, mid, 0.08, 0.9, l, silver], [x * 1.012, 0.72, mid, 0.08, 0.09, l, 0x3a6ea8], [x, 2.17, mid, 0.08, 0.44, l, silver]);
        for (let i = 0; i <= n; i++) b.push([x, 1.42, a + 0.06 + i * (l - 0.12) / n, 0.09, 1.08, 0.12, trim]);
      }
      for (const z of [-DOOR_V, DOOR_V]) b.push([x, 2.27, z, 0.08, 0.24, DOOR_W, silver]);
    }
    for (const z of [-HALF_L + 0.05, HALF_L - 0.05]) {
      b.push([0, 0.5, z, 2.84, 1.0, 0.08, silver], [0, 2.2, z, 2.84, 0.4, 0.08, silver]);
      for (const x of [-1.33, -0.45, 0.45, 1.33]) b.push([x, 1.5, z, 0.18, 1.0, 0.08, trim]);
    }
    for (const x of [-1, 1]) {
      // benches along the walls, in the middle and at the ends
      for (const [z, l] of [[0, 4.4], [-5.9, 2.2], [5.9, 2.2]]) b.push([x * 1.06, 0.42, z, 0.5, 0.1, l, seat], [x * 1.28, 0.75, z, 0.08, 0.56, l, seat], [x * 1.1, 0.19, z, 0.3, 0.36, l - 0.2, dark]);
      for (const z of [-2.55, 2.55, -4.65, 4.65]) b.push([x * 0.74, 1.2, z, 0.06, 2.4, 0.06, pole]);
    }
    b.push([0, 1.2, 0, 0.07, 2.4, 0.07, pole]);
    const n = MAX_TRAINS * CARS_PER, scene = this.game.scene;
    this.body = instanced(scene, boxes(b), n);
    this.door = instanced(scene, boxes([
      [0, 0.45, 0, 0.06, 0.9, DOOR_W / 2, 0xb4bbc2], [0, 1.95, 0, 0.06, 0.4, DOOR_W / 2, 0xb4bbc2],
      [0, 1.3, -DOOR_W / 4 + 0.05, 0.065, 0.9, 0.09, 0x5d646b], [0, 1.3, DOOR_W / 4 - 0.05, 0.065, 0.9, 0.09, 0x5d646b],
    ]), n * 8);
    // line-colour signs: destination boards on the ends and a band above the windows
    const sg = [];
    for (const z of [-HALF_L, HALF_L]) sg.push([0, 2.19, z, 1.5, 0.3, 0.05, 0xffffff], [0, 0.62, z, 2.86, 0.16, 0.04, 0xffffff]);
    for (const x of [-HALF_W - 0.002, HALF_W + 0.002]) sg.push([x, 2.33, 0, 0.02, 0.14, CAR - 0.3, 0xffffff], [x, 1.98, 0, 0.03, 0.2, 1.8, 0xffffff]);
    this.sign = instanced(scene, boxes(sg), n, new MeshLambertMaterial({ vertexColors: true, emissive: 0x111111 }));
    this.sign.instanceColor = new InstancedBufferAttribute(new Float32Array(n * 3).fill(1), 3);
  }

  // ---------- reservations ----------
  _free(t, k) {
    const L = t.line;
    for (let i = L.start[k], e = L.start[k + 1]; i < e; i++) { const o = this.owner[L.items[i]]; if (o >= 0 && o !== t.id) return false; }
    return true;
  }
  _take(t, k) {
    const L = t.line;
    for (let i = L.start[k], e = L.start[k + 1]; i < e; i++) { const n = L.items[i]; this.owner[n] = t.id; this.refs[n]++; }
  }
  _drop(t, k) {
    const L = t.line;
    for (let i = L.start[k], e = L.start[k + 1]; i < e; i++) { const n = L.items[i]; if (--this.refs[n] === 0) this.owner[n] = -1; }
  }
  /** Sample index -> index into the line's arrays, or -1 off the map. */
  _k(L, k) { return L.closed ? ((k % L.m) + L.m) % L.m : k >= 0 && k < L.m ? k : -1; }

  /** Extends the reserved track [rel, res) past `want` metres; junctions are taken whole or not at all. */
  _extend(t, want) {
    const L = t.line;
    while (t.res * DS < want) {
      const from = t.res;
      let end = from;
      for (let k = from; k <= end && k - from < L.m; k++) { const i = this._k(L, k); if (i >= 0 && L.junc[i]) end = Math.max(end, k + MARGIN); }
      for (let k = from; k <= end; k++) { const i = this._k(L, k); if (i >= 0 && !this._free(t, i)) return false; }
      for (let k = from; k <= end; k++) { const i = this._k(L, k); if (i >= 0) this._take(t, i); }
      t.res = end + 1;
    }
    return true;
  }
  _releaseTo(t, s) {
    const upto = Math.min(t.res, Math.floor(s / DS));
    for (; t.rel < upto; t.rel++) { const i = this._k(t.line, t.rel); if (i >= 0) this._drop(t, i); }
  }

  _spawn(li) {
    const t = this.trains.find(t => !t.active);
    if (!t) return false;
    const L = this.lines[li];
    t.line = L; t.li = li; t.s = L.closed ? LEN : 0; t.v = L.closed ? 0 : 9;
    t.rel = t.res = Math.floor((t.s - LEN) / DS) - 2;
    if (!this._extend(t, t.s + 70)) { this._releaseTo(t, t.res * DS); return false; }
    t.active = true; t.dwell = 0; t.open = 0; t.atStop = null; t.stopped = 0; t.next = 0; t.said = 0;
    while (t.next < L.stops.length && L.stops[t.next].head < t.s) t.next++;
    this._color = this._color || new Color();
    this._color.setHex(L.color);
    for (let i = 0; i < CARS_PER; i++) this.sign.instanceColor.setXYZ(t.id * CARS_PER + i, this._color.r, this._color.g, this._color.b);
    this.sign.instanceColor.needsUpdate = true;
    if (!this.warming) { this._pose(t); this._pose(t); }
    this.stats.spawned++;
    return true;
  }

  _remove(t) {
    this._releaseTo(t, t.res * DS);
    t.active = false;
    const a = t.id * CARS_PER * 16;
    this.body.instanceMatrix.array.fill(0, a, a + CARS_PER * 16);
    this.sign.instanceMatrix.array.fill(0, a, a + CARS_PER * 16);
    this.door.instanceMatrix.array.fill(0, a * 8, (a + CARS_PER * 16) * 8);
    if (this.riding?.train === t) this.riding = null;
  }

  _simulate(dt) {
    let live = 0;
    for (const t of this.trains) if (t.active) live++;
    for (let li = 0; li < this.lines.length; li++) {
      this.timers[li] -= dt;
      if (this.timers[li] > 0 || live >= MAX_TRAINS) continue;
      let n = 0;
      for (const t of this.trains) if (t.active && t.li === li) n++;
      if (n < PER_LINE && this._spawn(li)) { this.timers[li] = HEADWAY; live++; }
      else this.timers[li] = 5;
    }
    for (const t of this.trains) if (t.active) this._run(t, dt);
  }

  _run(t, dt) {
    const L = t.line;
    let stop = null;
    if (L.stops.length) {
      if (t.next >= L.stops.length && L.closed) t.next = 0;
      stop = t.next < L.stops.length ? L.stops[t.next] : null;
    }
    // wait with doors open, then leave
    if (t.atStop) {
      t.dwell += dt;
      t.open = t.dwell < DWELL - 1.5 ? Math.min(1, t.open + dt * 1.6) : Math.max(0, t.open - dt * 1.6);
      t.stopped = 0;
      if (t.dwell < DWELL) return;
      t.atStop = null; t.open = 0; t.said = 0; t.next++;
      return;
    }
    let toStop = Infinity;
    if (stop) {
      toStop = stop.head - t.s;
      if (L.closed && toStop < -40) toStop += L.len;
    }
    this._extend(t, t.s + Math.min(t.v * t.v / (2 * BRAKE) + 45, 220));
    const auth = (!L.closed && t.res * DS > L.len) ? Infinity : t.res * DS - 8 - t.s;
    const k = this._k(L, Math.floor(t.s / DS));
    let vmax = k >= 0 ? L.vmax[k] : 13;
    for (let o = 4; o * DS < LEN; o += 4) { const j = this._k(L, Math.floor(t.s / DS) - o); if (j >= 0 && L.vmax[j] < vmax) vmax = L.vmax[j] + 1; }
    const room = Math.max(0, Math.min(toStop, auth));
    const target = Math.min(vmax, Math.sqrt(2 * BRAKE * 0.85 * room));
    const dv = target - t.v;
    t.v += Math.max(-2.2 * dt, Math.min(ACC * dt, dv));
    if (t.v < 0.15 && room < 0.4) t.v = 0;
    else if (t.v < 0.6 && room > 0.2) t.v = Math.min(0.6, t.v + ACC * dt);
    const step = Math.min(t.v * dt, room);
    t.s += step;
    if (stop && toStop - step < 0.35 && t.v < 1.5) {
      t.v = 0; t.atStop = stop; t.dwell = 0; t.side = stop.side;
      this.stats.served[t.li][t.next]++;
      return;
    }
    if (t.v < 0.05) {
      t.stopped += dt;
      if (t.stopped > this.stats.maxStall) this.stats.maxStall = t.stopped;
      if (t.stopped > 150) { this.stats.removed++; this._remove(t); return; }
    } else t.stopped = 0;
    this._releaseTo(t, t.s - LEN - 6);
    if (L.closed) {
      if (t.s - LEN > L.len) { t.s -= L.len; t.rel -= L.m; t.res -= L.m; }
    } else if (t.s - LEN > L.len) this._remove(t);
  }

  // ---------- pose and rendering ----------
  _pose(t) {
    const L = t.line, a = this._q, b = this._q2;
    for (let i = 0; i < CARS_PER; i++) {
      const c = t.cars[i], mid = t.s - HALF_L - i * (CAR + COUPLE);
      c.px = c.x; c.pz = c.z; c.phx = c.hx; c.phz = c.hz;
      pointAt(L, mid + 4.6, a); pointAt(L, mid - 4.6, b);
      const hx = a.x - b.x, hz = a.z - b.z, l = Math.hypot(hx, hz) || 1;
      c.hx = hx / l; c.hz = hz / l;
      c.x = (a.x + b.x) / 2; c.z = (a.z + b.z) / 2;
      c.on = L.closed || (mid > -HALF_L && mid < L.len + HALF_L);
    }
  }

  /** World point of car-space (u right, v forward). */
  local(c, u, v, y, out) { return out.set(c.x + c.hx * v - c.hz * u, y, c.z + c.hz * v + c.hx * u); }

  _draw(t) {
    const bm = this.body.instanceMatrix.array, sm = this.sign.instanceMatrix.array, dm = this.door.instanceMatrix.array;
    for (let i = 0; i < CARS_PER; i++) {
      const c = t.cars[i], id = t.id * CARS_PER + i, sc = c.on ? 1 : 0;
      putMatrix(bm, id, c.x, FLOOR, c.z, c.hx, c.hz, sc);
      putMatrix(sm, id, c.x, FLOOR, c.z, c.hx, c.hz, sc);
      for (let k = 0; k < 8; k++) {
        const side = k & 4 ? 1 : -1, door = k & 2 ? DOOR_V : -DOOR_V, leaf = k & 1 ? 1 : -1;
        const open = side === t.side ? t.open : 0;
        const v = this.local(c, side * (HALF_W + 0.005 + open * 0.03), door + leaf * (DOOR_W / 4 + open * DOOR_W * 0.48), FLOOR, this._v);
        putMatrix(dm, id * 8 + k, v.x, v.y, v.z, c.hx, c.hz, sc);
      }
    }
  }

  update(dt) {
    if (!(dt > 0)) return;
    this.lastDt = dt;
    this._simulate(dt);
    const P = this.game.player, pos = P?.pos;
    let near = 1e9, speed = 0;
    for (const t of this.trains) {
      if (!t.active) continue;
      this._pose(t);
      this._draw(t);
      if (pos) for (const c of t.cars) {
        const d = Math.hypot(c.x - pos.x, c.z - pos.z, FLOOR - pos.y);
        if (c.on && d < near) { near = d; speed = t.v; }
      }
    }
    if (P) this._carry(P);
    this.nearDist = near; this.nearSpeed = speed;
    this.body.instanceMatrix.needsUpdate = true;
    this.sign.instanceMatrix.needsUpdate = true;
    this.door.instanceMatrix.needsUpdate = true;
    if (pos) this._passenger(dt, P);
  }

  // ---------- rider queries ----------
  /** Car under/around (x,z); previous=true tests last frame's pose. Sets this._u, this._vl. */
  _find(x, z, maxU, maxV, previous) {
    for (let j = 0; j < this.trains.length; j++) {
      const t = this.trains[j];
      if (!t.active) continue;
      for (let i = 0; i < CARS_PER; i++) {
        const c = t.cars[i];
        const dx = x - (previous ? c.px : c.x), dz = z - (previous ? c.pz : c.z);
        if (dx > 9 || dx < -9 || dz > 9 || dz < -9 || !c.on) continue;
        const hx = previous ? c.phx : c.hx, hz = previous ? c.phz : c.hz;
        const v = dx * hx + dz * hz, u = -dx * hz + dz * hx;
        if (v > maxV || v < -maxV || u > maxU || u < -maxU) continue;
        this._u = u; this._vl = v; this._t = t; this._c = c;
        return c;
      }
    }
    return null;
  }
  _inDoor(t, u, v, shrink) {
    return t.open > 0.6 && u * t.side > 0 && Math.abs(Math.abs(v) - DOOR_V) < DOOR_W / 2 - shrink;
  }

  floorAt(x, z, yMax) {
    if (yMax < FLOOR - 0.01 || !this._find(x, z, HALF_W + 0.6, HALF_L + 0.26, false)) return -Infinity;
    const u = this._u;
    if (Math.abs(u) > HALF_W) return this._inDoor(this._t, u, this._vl, 0) && yMax < ROOF ? FLOOR : -Infinity;
    return ROOF <= yMax ? ROOF : FLOOR;
  }

  /** Where the point (x,z) of a car was one frame ago -> velocity. Returns null away from a train. */
  velAt(x, z, y) {
    if ((y !== undefined && y < FLOOR - 0.6) || !this._find(x, z, HALF_W + 0.1, HALF_L + 0.3, false)) return null;
    const c = this._c, v = this._vl, u = this._u, o = this._vel;
    o.x = (x - (c.px + c.phx * v - c.phz * u)) / this.lastDt;
    o.z = (z - (c.pz + c.phz * v + c.phx * u)) / this.lastDt;
    o.y = 0;
    return o;
  }

  /** Called right after the trains move: carries a riding player with the car it was standing on. */
  _carry(P) {
    const pos = P.pos;
    if (!P.riding || !P.carry || pos.y < FLOOR - 0.6) return;
    if (!this._find(pos.x, pos.z, HALF_W + 0.6, HALF_L + 0.5, true)) return;
    const c = this._c, v = this._vl, u = this._u;
    const dyaw = ((yawOf(c.hx, c.hz) - yawOf(c.phx, c.phz) + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
    P.carry(c.x + c.hx * v - c.hz * u - pos.x, c.z + c.hz * v + c.hx * u - pos.z, dyaw);
  }

  /** Keeps a body of radius r inside / outside the car walls, like col.push. */
  push(p, r, y0, y1) {
    if (y1 <= FLOOR + 0.02 || y0 >= ROOF - 0.05 || !this._find(p.x, p.z, HALF_W + r, HALF_L + r, false)) return false;
    const c = this._c, t = this._t;
    let u = this._u, v = this._vl;
    const inside = Math.abs(u) < HALF_W && Math.abs(v) < HALF_L;
    const door = this._inDoor(t, u, v, Math.min(r, 0.45) * 0.6);
    if (inside) {
      const mu = HALF_W - 0.1 - r, mv = HALF_L - 0.1 - r;
      if (!door) u = Math.max(-mu, Math.min(mu, u));
      v = Math.max(-mv, Math.min(mv, v));
    } else {
      if (door) return false;
      const pu = HALF_W + r - Math.abs(u), pv = HALF_L + r - Math.abs(v);
      if (pu < pv) u = Math.sign(u || 1) * (HALF_W + r); else v = Math.sign(v || 1) * (HALF_L + r);
    }
    if (u === this._u && v === this._vl) return false;
    const x = c.x + c.hx * v - c.hz * u, z = c.z + c.hz * v + c.hx * u;
    const l = Math.hypot(x - p.x, z - p.z) || 1;
    this.nx = (x - p.x) / l; this.nz = (z - p.z) / l;
    p.x = x; p.z = z;
    return true;
  }

  // ---------- passengers: countdowns, announcements, F to board ----------
  _hint(text) { const h = this.game.hud; if (h?.hint) h.hint(text); else h?.prompt?.(text); }

  _passenger(dt, P) {
    const pos = P.pos, hud = this.game.hud, audio = this.game.audio;
    const aboard = P.mode === 'foot' && pos.y > FLOOR - 0.5 && this._find(pos.x, pos.z, HALF_W, HALF_L, false);
    if (aboard) {
      const t = this._t;
      if (!this.riding || this.riding.train !== t) {
        this.riding = { train: t };
        hud?.toast?.(`${t.line.name} Line`);
        t.said = 0;
      }
      const stop = t.atStop ?? t.line.stops[t.next];
      if (stop) {
        const side = stop.side > 0 ? 'right' : 'left';
        if (t.atStop && t.said < 3) { t.said = 3; hud?.toast?.(`This is ${stop.name}. Doors open on the ${side}.`); audio?.chime?.('door'); }
        else if (!t.atStop && t.said < 1 && t.v > 3) { t.said = 1; hud?.toast?.(`Next stop: ${stop.name}`); audio?.chime?.('cta'); }
        else if (!t.atStop && t.said === 1 && stop.head - t.s < 90) { t.said = 2; hud?.toast?.(`Arriving at ${stop.name}, doors on the ${side}`); audio?.chime?.('cta'); }
        this._hint(`${t.line.name} Line  -  ${t.atStop ? stop.name : 'next: ' + stop.name}`);
      }
      return;
    }
    this.riding = null;
    if (P.mode !== 'foot' || Math.abs(pos.y - FLOOR) > 1.3) return;
    if (this._openDoor(pos)) { this._hint(`F  board ${this._t.line.name} Line`); return; }
    this._hintT -= dt;
    if (this._hintT <= 0) { this._hintT = 0.5; this._hintText = this._countdown(pos); }
    if (this._hintText) this._hint(this._hintText);
  }

  /** An open door within reach of pos; sets this._t, this._c and this._vl (door offset). */
  _openDoor(pos) {
    if (Math.abs(pos.y - FLOOR) > 1.3) return false;
    for (const t of this.trains) {
      if (!t.active || t.open < 0.8) continue;
      for (const c of t.cars) for (let k = -1; k <= 1; k += 2) {
        const d = this.local(c, t.side * (HALF_W + 0.8), k * DOOR_V, FLOOR, this._v);
        if (Math.hypot(d.x - pos.x, d.z - pos.z) > 2.2) continue;
        this._t = t; this._c = c; this._vl = k * DOOR_V;
        return true;
      }
    }
    return false;
  }

  _board(player) {
    const pos = player.pos;
    if (this.riding || !this._openDoor(pos)) return false;
    this.local(this._c, this._t.side * 0.35, this._vl, FLOOR, this._v);
    if (player.teleport) player.teleport(this._v.x, this._v.z, FLOOR); else pos.copy(this._v);
    this.game.audio?.chime?.('door');
    return true;
  }

  /** Seconds until the next train of line li reaches stop index si (estimate). */
  eta(li, si) {
    const L = this.lines[li], stop = L.stops[si];
    let best = Infinity;
    for (const t of this.trains) {
      if (!t.active || t.li !== li) continue;
      if (t.atStop === stop) return 0;
      let d = stop.head - t.s, stops = si - t.next;
      if (d < 0) { if (!L.closed) continue; d += L.len; stops += L.stops.length; }
      const s = d / 10 + Math.max(0, stops) * (DWELL + 6) - (t.atStop ? t.dwell : 0);
      if (s < best) best = s;
    }
    if (best === Infinity) best = Math.max(0, this.timers[li]) + stop.head / 10 + si * (DWELL + 6);
    return best;
  }

  _countdown(pos) {
    let out = null, station = null;
    for (let li = 0; li < this.lines.length; li++) {
      const stops = this.lines[li].stops;
      for (let si = 0; si < stops.length; si++) {
        const p = stops[si].platform;
        if (!p) continue;
        const dx = pos.x - p.x, dz = pos.z - p.z;
        if (Math.abs(dx * p.dirx + dz * p.dirz) > p.len / 2 + 3 || Math.abs(-dx * p.dirz + dz * p.dirx) > 4.5) continue;
        const s = Math.max(0, this.eta(li, si));
        const when = s < 5 ? 'now' : s < 60 ? 'due' : `${Math.round(s / 60)} min`;
        station = stops[si].name;
        out = `${out ? out + '   |   ' : ''}${this.lines[li].name} ${when}`;
      }
    }
    return out && `${station}:  ${out}`;
  }
}
