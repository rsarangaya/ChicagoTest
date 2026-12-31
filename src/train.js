// CTA trains on the eight real lines from cta.js: shared-track block reservation, ramps and tunnels, stations,
// doors, turning back at the terminals, walk-in cars, rider collision (floorAt / velAt / carry / push),
// countdowns and announcements. Every train is simulated; only the nearest get meshes (and can be touched).
import { Vector3, BufferGeometry, BufferAttribute, Mesh, MeshBasicMaterial, DoubleSide } from 'three/webgpu';
import './subway.js'; // first: it eases the tracks apart and gives the underground stations their platforms
import * as cta from './cta.js';
import { boxes, instanced, signBoards, glazing, addTriangles, wheel } from './bus.js';
import { chip, ink as inkOn } from './chip.js';
import { yawOf, addInteract } from './traffic.js';
import { Crossings } from './crossings.js';
import { Voice, spoken } from './voice.js';

export const FLOOR = 7.6, ROOF = FLOOR + 2.55;
export const CARS_PER = 4, CAR = 14.6, COUPLE = 0.5, LEN = CARS_PER * CAR + (CARS_PER - 1) * COUPLE;
export const DOOR_V = 3.6, DOOR_W = 1.5, HALF_W = 1.42, HALF_L = CAR / 2;
const DS = 3, NODE_R = 2.8, PINCH_R = 3.7, DWELL = 8, LAYOVER = 20, SPACING = 3200, LOOP_SPACING = 4400,   // wider on the lines that share the Loop's junctions
   LEVEL = 4;
const SLOTS = 16, NEAR = 800, KEEP = 950;   // trains with meshes, and how close to get or keep them
const MARGIN = Math.ceil((LEN + 14) / DS);
// the L's own figures: 55 mph top speed, about 3 mph a second on and off the power
const ACC = 1.3, BRAKE = 1.3, VTOP = 25, VCURVE = 7, LATERAL = 1.3, VAVG = 16;   // m/s, m/s2; VAVG: for the arrival times

// Inside a car, in car space (u right, v forward). Benches run along both walls, a driver's cab closes the outer
// end of the first and last car, and the other ends are open doorways into the next car.
export const BENCHES = [[-2.2, 2.2], [-5.8, -4.8], [4.8, 5.8]];   // from, to (v)
export const BENCH_U = 0.81, BENCH_TOP = 1.05;                    // the bench's front edge and the top of its back
export const POLES = [-4.6, -2.55, 2.55, 4.6].flatMap(v => [[-0.74, v], [0.74, v]]);
const POLE_R = 0.035;
export const CAB_V = 5.87;                                        // the cab's bulkhead, this far from the car's middle
export const GANG_U = 0.5, GAP = 1.0;                             // half width of the end doorway; how far past a car's end it reaches
export const SEATS = [-1, 1].flatMap(u => [-5.3, -1.65, -0.55, 0.55, 1.65, 5.3].map(v => [u, v]));
export const STAND = [[-0.22, -2.9], [-0.22, -1], [0.22, 1], [0.22, 2.9]];
/** Whether the end of car i on the side of v opens into another car (the other two ends are cabs). */
export const innerEnd = (i, v) => v > 0 ? i > 0 : i < CARS_PER - 1;

// Destination signs. Loop lines read "Loop" on the way in and switch to their terminal half way round it.
const OUTBOUND = { Brown: 'Kimball', Purple: 'Howard', Orange: 'Midway', Pink: '54th/Cermak' };
const LOOP = new Set(['Clark/Lake', 'State/Lake', 'Washington/Wabash', 'Adams/Wabash', 'Harold Washington Library', 'LaSalle/Van Buren', 'Quincy', 'Washington/Wells']);
export const lineName = L => L.name === 'Purple' ? 'Purple Express' : `${L.name} Line`;

/** What a train of line L shows at distance s along it. */
export function destination(L, s) {
  return L.dest !== 'Loop' ? L.dest : s < L.switchS ? 'Loop' : OUTBOUND[L.name] ?? 'Loop';
}

const PANELS = 26; // lit panels and lettering per car


const hex = c => typeof c === 'string' ? parseInt(c.replace('#', ''), 16) : c;

/** putMatrix for a car that may stand on a ramp: its own heading, pitched by the grade. */
function putCar(a, i, x, y, z, c, sc) {
  const o = i * 16, n = Math.hypot(1, c.g), f = sc / n;
  a[o] = c.hz * sc; a[o + 1] = 0; a[o + 2] = -c.hx * sc; a[o + 3] = 0;
  a[o + 4] = -c.g * c.hx * f; a[o + 5] = f; a[o + 6] = -c.g * c.hz * f; a[o + 7] = 0;
  a[o + 8] = c.hx * f; a[o + 9] = c.g * f; a[o + 10] = c.hz * f; a[o + 11] = 0;
  a[o + 12] = x; a[o + 13] = y; a[o + 14] = z; a[o + 15] = 1;
}

/** Precomputes geometry, speed limits and conflict nodes for every line. */
export function buildLines(LINES, STATIONS) {
  const steps = lineSteps(LINES, STATIONS);
  for (let r = steps.next(); ; r = steps.next()) if (r.done) return r.value;
}

/** The same in slices of a few milliseconds each, so the game can keep drawing while the lines are built. */
function* lineSteps(LINES, STATIONS) {
  const lines = [];
  for (const src of LINES) {
    const p = src.pts, n = p.length >> 1;
    const cum = new Float32Array(n);
    for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(p[i * 2] - p[i * 2 - 2], p[i * 2 + 1] - p[i * 2 - 1]);
    const L = { name: src.name, color: hex(src.color), dest: src.dest ?? 'Loop', pts: p, rail: src.y ?? null, cum, len: cum[n - 1], stops: [], next: [] };
    L.m = Math.max(1, Math.floor(L.len / DS) + 1);
    L.x = new Float32Array(L.m); L.z = new Float32Array(L.m); L.y = new Float32Array(L.m);
    const q = { x: 0, y: 0, z: 0 };
    for (let k = 0; k < L.m; k++) { pointAt(L, k * DS, q); L.x[k] = q.x; L.z[k] = q.z; L.y[k] = q.y; }
    lines.push(L);
    yield;
  }
  // speed limits from curvature, then a backwards braking pass
  for (const L of lines) {
    const v = L.vmax = new Float32Array(L.m);
    const head = k => { const a = Math.max(0, k - 1), b = Math.min(L.m - 1, k + 1); return Math.atan2(L.z[b] - L.z[a], L.x[b] - L.x[a]); };
    for (let k = 0; k < L.m; k++) {
      let d = head(Math.min(L.m - 1, k + 2)) - head(Math.max(0, k - 2));
      d = Math.abs(Math.atan2(Math.sin(d), Math.cos(d)));
      v[k] = Math.max(VCURVE, Math.min(VTOP, Math.sqrt(LATERAL * 4 * DS / Math.max(d, 0.01))));
      if (k % 512 === 511) yield;
    }
    for (let k = L.m - 2; k >= 0; k--) v[k] = Math.min(v[k], Math.sqrt(v[k + 1] ** 2 + 2 * BRAKE * DS));
  }
  // conflict nodes shared by all lines; tracks on different levels never meet
  const grid = new Map(), nx = [], nz = [], ny = [];
  const cell = (i, j) => i * 100000 + j;
  const around = (x, z, y, r, fn) => {
    for (let i = Math.floor((x - r) / 4); i <= Math.floor((x + r) / 4); i++)
      for (let j = Math.floor((z - r) / 4); j <= Math.floor((z + r) / 4); j++) {
        const l = grid.get(cell(i, j));
        if (l) for (let n = 0; n < l.length; n++) { const id = l[n]; if ((nx[id] - x) ** 2 + (nz[id] - z) ** 2 < r * r && Math.abs(ny[id] - y) < LEVEL) fn(id); }
      }
  };
  for (const L of lines) for (let k = 0; k < L.m; k++) {
    if (k % 256 === 0) yield;
    let found = false;
    around(L.x[k], L.z[k], L.y[k], 2, () => { found = true; });
    if (!found) {
      const key = cell(Math.floor(L.x[k] / 4), Math.floor(L.z[k] / 4));
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(nx.length); nx.push(L.x[k]); nz.push(L.z[k]); ny.push(L.y[k]);
    }
  }
  const users = nx.map(() => []);
  // Where opposite tracks curve closer than the overhanging car bodies need, the two directions exclude each other.
  const slow = new Map();   // the samples on curves, by 8 m cell
  for (let li = 0; li < lines.length; li++, yield) {
    const L = lines[li];
    for (let k = 0; k < L.m; k++) {
      if (L.vmax[k] > 12) continue;
      const key = cell(Math.floor(L.x[k] / 8), Math.floor(L.z[k] / 8));
      if (!slow.has(key)) slow.set(key, []);
      slow.get(key).push(li, k);
    }
  }
  const pinch = lines.map(L => new Uint8Array(L.m));
  const dir = (L, k, out) => {
    const a = Math.max(0, k - 1), b = Math.min(L.m - 1, k + 1), l = Math.hypot(L.x[b] - L.x[a], L.z[b] - L.z[a]) || 1;
    out.x = (L.x[b] - L.x[a]) / l; out.z = (L.z[b] - L.z[a]) / l;
    return out;
  };
  const d1 = { x: 0, z: 0 }, d2 = { x: 0, z: 0 };
  for (const M of lines) {
    for (let j = 0; j < M.m; j++) {
      if (j % 256 === 0) yield;
      dir(M, j, d2);
      const ci = Math.floor(M.x[j] / 8), cj = Math.floor(M.z[j] / 8);
      for (let i = ci - 1; i <= ci + 1; i++) for (let c = cj - 1; c <= cj + 1; c++) {
        const l = slow.get(cell(i, c));
        if (!l) continue;
        for (let n = 0; n < l.length; n += 2) {
          const L = lines[l[n]], k = l[n + 1];
          if (pinch[l[n]][k] || Math.hypot(M.x[j] - L.x[k], M.z[j] - L.z[k]) >= PINCH_R || Math.abs(M.y[j] - L.y[k]) >= LEVEL) continue;
          dir(L, k, d1);
          if (d1.x * d2.x + d1.z * d2.z < -0.5) pinch[l[n]][k] = 1;
        }
      }
    }
  }
  for (let li = 0; li < lines.length; li++) {
    const L = lines[li];
    L.start = new Int32Array(L.m + 1);
    const items = [];
    let k = 0;
    const add = id => { items.push(id); users[id].push(li, k); };
    for (; k < L.m; k++) {
      if (k % 256 === 0) yield;
      L.start[k] = items.length;
      around(L.x[k], L.z[k], L.y[k], pinch[li][k] ? PINCH_R : NODE_R, add);
    }
    L.start[L.m] = items.length;
    L.items = Int32Array.from(items);
  }
  // junction samples: merges, splits and crossings
  const AHEAD = 7;   // samples, about 22 m
  for (let li = 0; li < lines.length; li++) {
    const L = lines[li];
    L.junc = pinch[li].slice();
    for (let k = 0; k < L.m; k++) {
      if (k % 256 === 0) yield;
      for (let i = L.start[k]; i < L.start[k + 1] && !L.junc[k]; i++) {
        const u = users[L.items[i]];
        for (let j = 0; j < u.length; j += 2) {
          const M = lines[u[j]], mk = u[j + 1];
          if (M === L && Math.abs(mk - k) < 12) continue;
          if (Math.hypot(M.x[mk] - L.x[k], M.z[mk] - L.z[k]) > PINCH_R) continue;
          let differs = false;
          for (let off = -AHEAD; off <= AHEAD; off += 2 * AHEAD) {
            const a = k + off, b = mk + off;
            if (a < 0 || a >= L.m || b < 0 || b >= M.m) continue;
            if (Math.hypot(L.x[a] - M.x[b], L.z[a] - M.z[b]) > 5) differs = true;
          }
          if (differs) { L.junc[k] = 1; break; }
        }
      }
    }
  }
  // stations
  const q = { x: 0, y: 0, z: 0 }, q2 = { x: 0, y: 0, z: 0 };
  for (let li = 0; li < lines.length; li++) {
    const L = lines[li];
    for (const st of LINES[li].stops) {
      const station = typeof st.station === 'number' ? STATIONS[st.station] : STATIONS.find(s => s.name === st.station) ?? st.station;
      if (!station) continue;
      pointAt(L, st.s, q);
      let plat = null, best = 12;
      for (const p of station.platforms ?? []) {
        if (Math.abs((p.floor ?? FLOOR) - q.y - 1) > 1.2) continue;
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
    const loop = L.stops.filter(s => LOOP.has(s.name));
    L.switchS = loop.length ? (loop[0].s + loop[loop.length - 1].s) / 2 : L.len / 2;
    clearPlatforms(L);
    yield;
  }
  // where a train goes on from the last stop: the lines of its colour that begin at that station
  for (const L of lines) {
    const end = L.stops[L.stops.length - 1];
    if (end) lines.forEach((M, i) => { if (M.name === L.name && M.stops[0]?.station === end.station) L.next.push(i); });
  }
  return { lines, nodes: nx.length };
}

/** How deep (metres) the point (x, z) is into platform pl; leaves the way out, towards the track, in `out`. */
export function intoPlatform(pl, x, z, out) {
  const q = pl.axis, n = q.length / 2 - 1;
  let best = Infinity, o = 0, at = 0, ox = 0, oz = 0;
  for (let k = 0; k < n; k++) {
    const x0 = q[k * 2], z0 = q[k * 2 + 1], dx = q[k * 2 + 2] - x0, dz = q[k * 2 + 3] - z0, d = Math.hypot(dx, dz) || 1;
    const t = Math.max(0, Math.min(1, ((x - x0) * dx + (z - z0) * dz) / (d * d))), far = Math.hypot(x - x0 - dx * t, z - z0 - dz * t);
    if (far < best) { best = far; at = (k + t) / n; ox = -dz / d * pl.side; oz = dx / d * pl.side; o = (x - x0) * ox + (z - z0) * oz; }
  }
  if (out) { out.x = -ox; out.z = -oz; }
  return at > 0.002 && at < 0.998 && best < 6 && o > PLATFORM_EDGE ? o - PLATFORM_EDGE : 0;
}
const PLATFORM_EDGE = 1.6; // platform edges are this far from the middle of the track

/** Pose of a car whose middle is at distance `mid`: it rides on its two trucks, eased clear of platforms on curves. */
export function carPose(L, mid, c, a = { x: 0, z: 0 }, b = { x: 0, z: 0 }) {
  pointAt(L, mid + 4.6, a); pointAt(L, mid - 4.6, b);
  const hx = a.x - b.x, hz = a.z - b.z, l = Math.hypot(hx, hz) || 1;
  c.hx = hx / l; c.hz = hz / l;
  c.x = (a.x + b.x) / 2; c.z = (a.z + b.z) / 2;
  c.y = (a.y + b.y) / 2 + 1; c.g = (a.y - b.y) / l;   // the floor stands 1 m over the rails
  if (L.ease) {
    const f = Math.max(0, Math.min(L.m - 1.001, (L.closed ? ((mid % L.len) + L.len) % L.len : mid) / DS)), k = f | 0, t = f - k;
    c.x += L.ease[k * 2] * (1 - t) + L.ease[k * 2 + 2] * t;
    c.z += L.ease[k * 2 + 1] * (1 - t) + L.ease[k * 2 + 3] * t;
  }
  return c;
}

/** Distance from (x, z) to the line a platform was drawn from. */
export function trackGap(pl, x, z) {
  const q = pl.axis;
  let best = Infinity;
  for (let k = 0; k + 3 < q.length; k += 2) {
    const dx = q[k + 2] - q[k], dz = q[k + 3] - q[k + 1], u = Math.max(0, Math.min(1, ((x - q[k]) * dx + (z - q[k + 1]) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(x - q[k] - dx * u, z - q[k + 1] - dz * u));
  }
  return best;
}

/** The long cars' ends swing wide on curves; where that would put them into a platform, note how far to hold them off. */
function clearPlatforms(L) {
  const need = new Float32Array(L.m * 2), c = {}, a = {}, b = {}, out = { x: 0, z: 0 };
  // only a car on a curve can reach a platform: is the track under a car at sample k bent?
  const bent = k => {
    const i = Math.max(0, k - 3), j = Math.min(L.m - 1, k + 3), dx = L.x[j] - L.x[i], dz = L.z[j] - L.z[i], d = Math.hypot(dx, dz) || 1;
    for (let n = i + 1; n < j; n++) if (Math.abs((L.x[n] - L.x[i]) * dz - (L.z[n] - L.z[i]) * dx) > 0.15 * d) return true;
    return false;
  };
  for (const { s: at, platform, side } of L.stops) {
    if (!platform) continue;
    // only the track the platform was drawn from: on an island's other side the way "out" would be the other way
    pointAt(L, at - LEN / 2, a);
    const off = trackGap(platform, a.x, a.z), shared = off > 0.1;
    if (off > 1) continue;
    for (let mid = at - 80; mid <= at + 80; mid += 1) {
      const k = Math.round((L.closed ? ((mid % L.len) + L.len) % L.len : mid) / DS);
      // or does it run beside the platform's line rather than on it, as where two routes share one island (Howard)?
      if (k < 0 || k >= L.m || !(bent(k) || (shared && trackGap(platform, L.x[k], L.z[k]) > 0.1))) continue;
      carPose(L, mid, c, a, b);
      const u = side * HALF_W; // the platform's side of the car: its two ends swing out, its middle cuts in
      for (let v = -HALF_L; v <= HALF_L + 0.01; v += HALF_L) {
        const deep = intoPlatform(platform, c.x + c.hx * v - c.hz * u, c.z + c.hz * v + c.hx * u, out);
        if (deep > 0 && deep + 0.03 > Math.hypot(need[k * 2], need[k * 2 + 1])) { need[k * 2] = out.x * (deep + 0.03); need[k * 2 + 1] = out.z * (deep + 0.03); }
      }
    }
  }
  // the most needed within two samples, so that it comes on and goes off gently and is all there when it counts
  const ease = new Float32Array(L.m * 2 + 2);
  for (let k = 0; k < L.m; k++) for (let j = Math.max(0, k - 2); j <= Math.min(L.m - 1, k + 2); j++) {
    if (Math.hypot(need[j * 2], need[j * 2 + 1]) > Math.hypot(ease[k * 2], ease[k * 2 + 1])) { ease[k * 2] = need[j * 2]; ease[k * 2 + 1] = need[j * 2 + 1]; }
  }
  L.ease = ease;
}

export function pointAt(L, s, out) {
  const p = L.pts, cum = L.cum, n = cum.length, y = L.rail;
  let lo = 0;
  if (s >= L.len) lo = n - 2;
  else if (s > 0) { let hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; } }
  const t = (s - cum[lo]) / (cum[lo + 1] - cum[lo] || 1); // outside the line this extrapolates the end segment
  out.x = p[lo * 2] + (p[lo * 2 + 2] - p[lo * 2]) * t;
  out.z = p[lo * 2 + 1] + (p[lo * 2 + 3] - p[lo * 2 + 1]) * t;
  out.y = y ? y[lo] + (y[lo + 1] - y[lo]) * Math.max(0, Math.min(1, t)) : FLOOR - 1;
  return out;
}

export class Train {
  /** defer: the game draws its first frame before the lines are built; begin() then builds them in slices. */
  constructor(game, { defer = false } = {}) {
    this.game = game;
    const data = this.data = game.ctaData ?? cta;
    this.lines = [];
    this.stations = data.STATIONS;
    this.owner = new Int16Array(0); this.refs = new Uint16Array(0);
    this.trains = [];
    this.slots = new Array(SLOTS).fill(null);
    this.stats = { removed: 0, yarded: 0, spawned: 0, turned: 0, served: [], maxStall: 0 };
    this.lastDt = 1 / 60;
    this.nx = 0; this.nz = 0;
    this.riding = null; this.under = false; this.nearDist = 1e9; this.nearSpeed = 0;
    this.voice = new Voice(game);
    this._vel = { x: 0, y: 0, z: 0, yawRate: 0 };
    this._q = { x: 0, y: 0, z: 0 }; this._q2 = { x: 0, y: 0, z: 0 }; this._v = new Vector3();
    this._hintT = 0; this._hintText = null; this._slotT = 0; this._want = [];
    this._meshes();
    this._tunnelMesh();
    addInteract(game, p => this._board(p));
    this.ready = false; this.warming = true;
    this._setup = this._steps(data);
    if (!defer) while (!this._setup.next().done);
  }

  *_steps(data) {
    const built = yield* lineSteps(data.LINES, data.STATIONS);
    this.owner = new Int16Array(built.nodes).fill(-1);
    this.refs = new Uint16Array(built.nodes);
    this.stats.served = built.lines.map(L => new Uint16Array(L.stops.length));
    this.lines = built.lines;
    yield* this._populate();
    for (let t = 0; t < 120; t += 0.5) { this._simulate(0.5); yield; }   // warm up
    this.warming = false; this.ready = true;
    this.crossings ??= new Crossings(this.game, this.lines, LEN);
    this._slotT = 0;
  }

  /** Builds the rest in the background, a few milliseconds at a time. */
  begin() {
    if (this.ready || this._begun) return;
    this._begun = true;
    let last = performance.now();
    const slice = () => {
      const t0 = performance.now(), budget = Math.max(6, Math.min(40, (t0 - last) * 0.15));   // more on a machine drawing slowly
      last = t0;
      while (performance.now() - t0 < budget) if (this._setup.next().done) return;
      setTimeout(slice, 12);
    };
    setTimeout(slice, 0);
  }

  /** Trains spread along every line, each with its own block of track. */
  *_populate() {
    for (let li = 0; li < this.lines.length; li++) {
      const L = this.lines[li];
      if (!L.stops.length) continue;
      const gap = L.stops.some(s => LOOP.has(s.name)) ? LOOP_SPACING : SPACING;
      // branches that share a trunk start half a headway apart, and a train whose spot is taken looks a little further on
      const twin = this.lines.findIndex(o => o.name === L.name && o.stops[0].station === L.stops[0].station);
      for (let s = L.stops[0].head + (li !== twin ? gap / 2 : 0), n = 0; s < L.len - 120; s += gap, n++) {
        const t = this._train();
        for (let on = 0; on < gap - 600 && s + on < L.len - 120; on += 300) {
          if (!this._place(t, li, s + on)) continue;
          t.dwell = t.atStop ? (n * 5) % DWELL : 0;
          break;
        }
        if (!t.active) this.trains.pop();
      }
      yield;
    }
  }
  _train() {
    const cars = [];
    for (let i = 0; i < CARS_PER; i++) cars.push({ x: 1e9, z: 1e9, y: FLOOR, g: 0, hx: 0, hz: 1, px: 1e9, pz: 1e9, phx: 0, phz: 1, on: false, turned: 0 });
    const t = { id: this.trains.length, slot: -1, active: false, line: null, li: 0, s: 0, v: 0, rel: 0, res: 0, next: 0, dwell: 0, atStop: null, open: 0, side: 1, stopped: 0, cars, said: 0, turns: 0, waits: 0, by: -1, check: 0, dest: '' };
    this.trains.push(t);
    return t;
  }
  /** Puts an idle train at distance s of line li, if that track is free. */
  _place(t, li, s) {
    const L = this.lines[li];
    t.line = L; t.li = li; t.s = s; t.v = 0;
    t.rel = t.res = Math.floor((s - LEN) / DS) - 2;
    if (!this._extend(t, s + 45)) { this._releaseTo(t, t.res * DS); return false; }
    t.active = true; t.dwell = 0; t.open = 0; t.atStop = null; t.stopped = 0; t.next = 0; t.said = 0;
    while (t.next < L.stops.length && L.stops[t.next].head < s - 0.5) t.next++;
    const at = L.stops[t.next];
    if (at && at.head - s < 0.5) { t.atStop = at; t.side = at.side; }
    t.dest = destination(L, s - LEN / 2);
    this.stats.spawned++;
    return true;
  }

  // ---------- meshes ----------
  _meshes() {
    const steel = 0xc3c9cf, shine = 0xe1e5e9, groove = 0x8b9299, black = 0x121316, dark = 0x26282c, seat = 0x2f5b8f, pole = 0xe2b33a, floor = 0x4a4744, roof = 0xaab0b6;
    const b = [], tris = [];
    const e = DOOR_V + DOOR_W / 2, m = DOOR_V - DOOR_W / 2;
    const walls = [[-HALF_L, -e, 2], [-m, m, 4], [e, HALF_L, 2]]; // from, to, windows
    // flat pieces on a side wall facing s (±1) or on an end facing end (±1): two triangles where a box would be twelve
    const quad = (list, a, b_, c, d, hex, flip) => flip ? list.push([a, c, b_, hex], [a, d, c, hex]) : list.push([a, b_, c, hex], [a, c, d, hex]);
    const plate = (list, s, x, y0, y1, z0, z1, hex) => quad(list, [x, y0, z0], [x, y1, z0], [x, y1, z1], [x, y0, z1], hex, s < 0);
    const face = (end, z, x0, x1, y0, y1, hex) => quad(tris, [x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z], hex, end < 0);
    const disc = (end, z, x, y, r, hex) => {
      for (let i = 0; i < 8; i++) {
        const a = i / 8 * Math.PI * 2, c = (i + 1) / 8 * Math.PI * 2;
        const p = [x + Math.cos(a) * r, y + Math.sin(a) * r, z], q = [x + Math.cos(c) * r, y + Math.sin(c) * r, z];
        tris.push(end > 0 ? [[x, y, z], p, q, hex] : [[x, y, z], q, p, hex]);
      }
    };
    /** Black rubber surround with rounded corners, around the opening z0..z1, y0..y1 of a side wall. */
    const rounded = (list, s, x, y0, y1, z0, z1, hex, t = 0.055, r = 0.14) => {
      plate(list, s, x, y0, y0 + t, z0, z1, hex); plate(list, s, x, y1 - t, y1, z0, z1, hex);
      plate(list, s, x, y0 + t, y1 - t, z0, z0 + t, hex); plate(list, s, x, y0 + t, y1 - t, z1 - t, z1, hex);
      for (const [z, y, dz, dy] of [[z0 + t, y0 + t, r, r], [z1 - t, y0 + t, -r, r], [z1 - t, y1 - t, -r, -r], [z0 + t, y1 - t, r, -r]]) {
        const a = [x, y, z], c = [x, y, z + dz], d = [x, y + dy, z];
        list.push((dz * dy < 0) === (s > 0) ? [a, c, d, hex] : [a, d, c, hex]);
      }
    };
    b.push([0, -0.07, 0, 2.84, 0.14, CAR, floor], [0, -0.27, 0, 2.7, 0.26, CAR - 0.3, dark]);
    for (const z of [-1.3, 1.5]) b.push([0, -0.55, z, 2.2, 0.34, 1.9, 0x34373c]); // equipment boxes
    for (const z of [-4.9, 4.9]) { // trucks
      for (const x of [-0.98, 0.98]) b.push([x, -0.62, z, 0.14, 0.2, 2.5, 0x3d4046]);
      b.push([0, -0.55, z, 1.9, 0.2, 0.5, 0x34373c]);
      for (const x of [-0.78, 0.78]) for (const dz of [-0.85, 0.85]) wheel(tris, x, -0.7, z + dz, 0.34, 0.14, 8, 0x4a4d52, 0x6f7479);
    }
    for (const s of [-1, 1]) {
      const x = s * (HALF_W - 0.04), out = s * (HALF_W + 0.006);
      for (const [a, c, count] of walls) {
        const mid = (a + c) / 2, l = c - a, pitch = l / count;
        b.push([x, 0.45, mid, 0.08, 0.9, l, steel], [x, 2.17, mid, 0.08, 0.46, l, steel]); // wall below and above the windows
        for (let k = 0; k < 5; k++) { // fluting
          plate(tris, s, out, 0.035 + k * 0.15, 0.09 + k * 0.15, a, c, shine);
          plate(tris, s, s * (HALF_W + 0.003), k * 0.15, 0.035 + k * 0.15, a, c, groove);
        }
        for (const y of [2.29, 2.35]) plate(tris, s, out, y, y + 0.025, a, c, groove); // fluting under the roof
        for (let i = 0; i <= count; i++) { // silver pillars: every window stands on its own
          const z = a + i * pitch, w = i && i < count ? 0.2 : 0.1;
          b.push([x, 1.42, z + (i === 0 ? w / 2 : i === count ? -w / 2 : 0), 0.08, 1.04, w, steel]);
        }
        for (let i = 0; i < count; i++) rounded(tris, s, out, 0.92, 1.92, a + i * pitch + 0.08, a + (i + 1) * pitch - 0.08, black);
      }
      for (const z of [-DOOR_V, DOOR_V]) b.push([x, 2.27, z, 0.08, 0.26, DOOR_W, steel], [s * (HALF_W - 0.02), 2.12, z, 0.08, 0.06, DOOR_W + 0.1, groove]);
      // roof shoulder, chamfered to read as rounded
      const profile = [[HALF_W, 2.38], [HALF_W - 0.06, 2.5], [HALF_W - 0.22, 2.57], [0, 2.61]];
      for (let k = 0; k + 1 < profile.length; k++) {
        const [x0, y0] = profile[k], [x1, y1] = profile[k + 1];
        quad(tris, [s * x0, y0, -HALF_L], [s * x1, y1, -HALF_L], [s * x1, y1, HALF_L], [s * x0, y0, HALF_L], k < 2 ? steel : roof, s < 0);
        for (const z of [-HALF_L, HALF_L]) { // end bonnets
          const o = [0, 2.38, z], c0 = [s * x0, y0, z], c1 = [s * x1, y1, z];
          tris.push((z > 0) === (s > 0) ? [o, c0, c1, steel] : [o, c1, c0, steel]);
        }
      }
      // benches along the walls, in the middle and at the ends
      for (const [from, to] of BENCHES) { const z = (from + to) / 2, l = to - from; b.push([s * 1.06, 0.42, z, 0.5, 0.1, l, seat], [s * 1.28, 0.75, z, 0.08, 0.56, l, seat], [s * 1.1, 0.19, z, 0.3, 0.36, l - 0.2, dark]); }
      b.push([s * 0.74, 2.06, 0, 0.035, 0.035, 9.2, pole]);   // overhead rail from pole to pole
    }
    for (const [u, v] of POLES) b.push([u, 1.185, v, 2 * POLE_R, 2.37, 2 * POLE_R, pole]);
    b.push([0, 2.4, 0, 2.76, 0.06, CAR - 0.1, 0xd9dcd8]);                        // ceiling
    for (const [z, l] of [[-3.6, 3.6], [3.9, 2.8]]) b.push([0, 2.67, z, 1.7, 0.13, l, 0x9aa0a6]); // AC units
    // car ends, stainless: black only around the windows, sign box, marker lamps, round lamps; the doorway is open
    // (the outer ends of a train get their door, chains and cab from the cab mesh below)
    const panes = [];
    for (const end of [-1, 1]) {
      const z = end * (HALF_L - 0.05), front = z + end * 0.056, over = z + end * 0.062, at = x => x * end;
      b.push([-0.96, 0.47, z, 0.92, 0.94, 0.1, steel], [0.96, 0.47, z, 0.92, 0.94, 0.1, steel], [0, 2.22, z, 2.84, 0.5, 0.1, steel]);
      for (const [x, w] of [[-1.32, 0.2], [-0.53, 0.06], [0.53, 0.06], [1.32, 0.2]]) b.push([x, x * x < 1 ? 0.985 : 1.45, z, w, x * x < 1 ? 1.97 : 1.04, 0.1, steel]);
      // the gangway to the next car: a tread plate and a rail either side
      b.push([0, -0.045, end * (HALF_L + 0.13), 1.1, 0.06, 0.27, 0x3d4046]);
      for (const x of [-0.56, 0.56]) for (const y of [0.6, 0.98]) b.push([x, y, end * (HALF_L + 0.13), 0.025, 0.025, 0.26, 0x3a3d42]);
      for (const x of [-0.905, 0.905]) { // the two cab windows, corners rounded off
        const x0 = x - 0.355, x1 = x + 0.355, y0 = 0.94, y1 = 1.97, t = 0.055, r = 0.13;
        face(end, front, x0, x1, y0, y0 + t, black); face(end, front, x0, x1, y1 - t, y1, black);
        face(end, front, x0, x0 + t, y0 + t, y1 - t, black); face(end, front, x1 - t, x1, y0 + t, y1 - t, black);
        for (const [cx, cy, dx, dy] of [[x0 + t, y0 + t, r, r], [x1 - t, y0 + t, -r, r], [x1 - t, y1 - t, -r, -r], [x0 + t, y1 - t, r, -r]]) {
          const p = [cx, cy, front], q = [cx + dx, cy, front], u = [cx, cy + dy, front];
          tris.push((dx * dy > 0) === (end > 0) ? [p, q, u, black] : [p, u, q, black]);
        }
      }
      face(end, front, -0.56, 0.56, 2.11, 2.43, black);                                          // destination box
      for (const s of [-1, 1]) {
        for (const [dx, hex] of [[0.78, 0x2f62c8], [0.96, 0xf0a020], [1.14, 0xc62b22]]) disc(end, front, s * dx, 2.24, 0.065, hex); // marker lamps
        for (const dx of [0.88, 1.14]) { disc(end, front, s * dx, 0.6, 0.12, groove); disc(end, over, s * dx, 0.6, 0.09, dx > 1 ? 0xb4251d : 0xd9dde0); }
      }
      b.push([0, -0.18, end * (HALF_L + 0.02), 2.5, 0.2, 0.12, dark], [0, -0.36, end * (HALF_L + 0.12), 0.34, 0.16, 0.26, 0x4b4f55]); // anticlimber, coupler
      panes.push([at(0.905), 1.45, z, 0.62, 0.95, 0.015, 0xffffff], [at(-0.905), 1.45, z, 0.62, 0.95, 0.015, 0xffffff]);
    }
    const n = SLOTS * CARS_PER, scene = this.game.scene;
    this.body = instanced(scene, addTriangles(boxes(b), tris), n);
    // one leaf of a double door: smooth steel with a rounded window
    const half = DOOR_W / 2, leaf = [[0, 0.47, 0, 0.06, 0.94, half, steel], [0, 2.21, 0, 0.06, 0.34, half, steel]], trim = [];
    for (const z of [-half / 2 + 0.06, half / 2 - 0.06]) leaf.push([0, 1.49, z, 0.06, 1.12, 0.12, steel]);
    for (const s of [-1, 1]) rounded(trim, s, s * 0.034, 0.92, 1.92, -half / 2 + 0.1, half / 2 - 0.1, black, 0.045, 0.1);
    for (const s of [-1, 1]) plate(trim, s, s * 0.033, 0.0, 2.38, -half / 2, -half / 2 + 0.015, groove);
    this.door = instanced(scene, addTriangles(boxes(leaf), trim), n * 8);
    this.panes = [glazing(scene, this.body, [
      ...[-HALF_W + 0.04, HALF_W - 0.04].flatMap(x => walls.map(([a, c]) => [x, 1.42, (a + c) / 2, 0.015, 1.0, c - a, 0xffffff])),
      ...panes,
    ]), glazing(scene, this.door, [[0, 1.42, 0, 0.02, 0.96, half - 0.24, 0xffffff]])];
    this._cabMeshes(scene);
    // lit signs, lamps and lettering: one draw call
    const labels = [], clear = 'rgba(0,0,0,0)', ink = '#0b0c0e';
    const made = new Map();   // one label per line colour and destination, for the side and the end signs
    this.labelOf = this.data.LINES.map(L => {   // the data, as the built lines come later
      const out = {};
      const dests = (L.dest ?? 'Loop') !== 'Loop' ? [L.dest] : ['Loop', OUTBOUND[L.name] ?? 'Loop'];
      for (const d of dests) {
        const key = `${L.color} ${d}`;
        if (!made.has(key)) {
          made.set(key, labels.length);
          labels.push({ text: d.toUpperCase(), bg: L.color, fg: inkOn(L.color), w: 512, h: 128, size: 0.68 });
        }
        out[d] = made.get(key);
      }
      return out;
    });
    this.extra = labels.length;
    for (const fg of ['#fff6da', '#ff2a1c', '#1b4a96', '#c41f30']) labels.push({ text: '\u25CF', fg, bg: clear, w: 96, h: 96 }); // head, tail, logo, ring
    labels.push({ text: 'cta', fg: '#ffffff', bg: clear, w: 96, h: 64 });
    for (let i = 0; i < n; i++) labels.push({ text: String(5001 + i), bg: clear, fg: '#111316', w: 128, h: 56 });
    for (let i = 0; i < SLOTS; i++) labels.push({ text: String(601 + i), bg: ink, fg: '#f2f4f6', w: 96, h: 56 }); // run numbers
    this.boards = signBoards(scene, labels, n * PANELS);
  }

  /** The outer end of a train: a shut end door with its chains, and behind a bulkhead the cab; the operator apart. */
  _cabMeshes(scene) {
    const steel = 0xc3c9cf, wall = 0xb4bac1, door = 0x8f969d, black = 0x121316, dark = 0x26282c, seat = 0x2f5b8f, groove = 0x8b9299, glass = 0x25333f, navy = 0x1b2744, skin = 0xa8744f;
    const b = [], tris = [], z = HALF_L - 0.05, front = z + 0.056, over = z + 0.062;
    const face = (x0, x1, y0, y1, hex, at = front) => tris.push([[x0, y0, at], [x1, y0, at], [x1, y1, at], hex], [[x0, y0, at], [x1, y1, at], [x0, y1, at], hex]);
    // the end door, with its window and chains
    b.push([0, 0.665, z, 1.0, 1.33, 0.09, steel], [0, 1.93, z, 1.0, 0.08, 0.09, steel], [-0.355, 1.61, z, 0.29, 0.56, 0.09, steel], [0.355, 1.61, z, 0.29, 0.56, 0.09, steel]);
    b.push([0, 1.61, z - 0.02, 0.42, 0.56, 0.015, glass], [0, 0.62, over - 0.02, 0.82, 0.02, 0.01, 0x44474c]);
    for (const x of [-0.41, 0.41]) face(x - 0.012, x + 0.012, 0.02, 1.93, groove);
    face(-0.21, 0.21, 1.3, 1.36, black); face(-0.21, 0.21, 1.86, 1.92, black);
    for (const x of [-0.18, 0.18]) face(x - 0.03, x + 0.03, 1.36, 1.86, black);
    for (const y of [1.16, 0.92]) for (const [x0, x1, y0, y1] of [[-0.5, 0, y, y - 0.2], [0, 0.5, y - 0.2, y]]) {
      tris.push([[x0, y0, over], [x1, y1, over], [x1, y1 + 0.028, over], 0x3a3d42], [[x0, y0, over], [x1, y1 + 0.028, over], [x0, y0 + 0.028, over], 0x3a3d42]);
    }
    // the bulkhead across the car: a door in the middle, windows either side of it and in it
    const bz = CAB_V + 0.03;
    for (const x of [-0.895, 0.895]) b.push([x, 0.6, bz, 0.87, 1.2, 0.06, wall]);
    b.push([0, 0.62, bz, 0.86, 1.24, 0.05, door], [0, 1.96, bz, 0.86, 0.14, 0.05, door], [0, 2.2, bz, 2.66, 0.34, 0.06, wall]);
    for (const x of [-1.3, -0.45, 0.45, 1.3]) b.push([x, 1.615, bz, 0.07, 0.83, 0.07, wall]);
    b.push([0.3, 1.05, CAB_V - 0.015, 0.04, 0.16, 0.05, dark]);
    // console, the operator's seat (right-hand side, which is -x here)
    b.push([-0.7, 0.4, 7.08, 0.9, 0.78, 0.16, 0x34373c], [-0.7, 0.85, 7.0, 1.1, 0.14, 0.3, dark], [-0.45, 0.98, 6.9, 0.05, 0.12, 0.05, 0xb4251d]);
    for (const [x, hex] of [[-0.95, 0x1d5c46], [-0.68, 0x8a5a12]]) b.push([x, 0.93, 6.98, 0.2, 0.02, 0.16, hex]);
    b.push([-0.85, 0.45, 6.35, 0.5, 0.1, 0.46, seat], [-0.85, 0.82, 6.09, 0.5, 0.66, 0.08, seat], [-0.85, 0.2, 6.35, 0.12, 0.4, 0.12, dark]);
    this.cab = instanced(scene, addTriangles(boxes(b), tris), SLOTS * 2, undefined, false);
    const o = [], X = -0.85;
    for (const x of [-0.11, 0.11]) o.push([X + x, 0.58, 6.5, 0.16, 0.15, 0.4, navy], [X + x, 0.3, 6.68, 0.13, 0.48, 0.13, navy], [X + x, 0.04, 6.73, 0.14, 0.08, 0.23, black]);
    o.push([X, 0.9, 6.3, 0.44, 0.6, 0.25, navy], [X, 0.93, 6.43, 0.34, 0.44, 0.02, 0xd8e23a], [X, 1.24, 6.31, 0.1, 0.1, 0.1, skin],
      [X, 1.4, 6.32, 0.23, 0.25, 0.24, skin], [X, 1.55, 6.32, 0.26, 0.08, 0.27, navy], [X, 1.52, 6.47, 0.24, 0.025, 0.1, black]);
    for (const x of [-0.27, 0.27]) o.push([X + x, 1.0, 6.34, 0.11, 0.38, 0.13, navy], [X + x, 0.94, 6.55, 0.1, 0.11, 0.36, navy], [X + x, 0.95, 6.77, 0.09, 0.08, 0.1, skin]);
    this.operator = instanced(scene, boxes(o), SLOTS, undefined, false);
    this._back = { hx: 0, hz: 0, g: 0 };
  }

  // ---------- reservations ----------
  _free(t, k) {
    const L = t.line;
    for (let i = L.start[k], e = L.start[k + 1]; i < e; i++) { const o = this.owner[L.items[i]]; if (o >= 0 && o !== t.id) { t.by = o; return false; } }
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
  /** Sample index -> index into the line's arrays, or -1 off the ends. */
  _k(L, k) { return k >= 0 && k < L.m ? k : -1; }

  /** Extends the reserved track [rel, res) past `want` metres; junctions are taken whole or not at all. */
  _extend(t, want) {
    const L = t.line;
    t.by = -1;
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

  _remove(t) {
    this._releaseTo(t, t.res * DS);
    t.active = false;
    this._unslot(t);
    if (this.riding?.train === t) { this.riding = null; this.voice.stop(); }
  }

  /** A full ring of junctions can leave trains all waiting on each other (the Loop): one out of sight goes to the yard. */
  _unlock(t) {
    const ring = [];
    let c = t;
    while (c && c.active && c.by >= 0 && c.stopped > 5 && !ring.includes(c)) { ring.push(c); c = this.trains[c.by]; }
    const from = ring.indexOf(c);
    if (from < 0) return;
    const free = ring.slice(from).filter(o => this.riding?.train !== o);
    const out = free.find(o => o.slot < 0) ?? (t.stopped > 60 ? free[0] : null);
    if (!out) return;
    this.stats.yarded++;
    this._remove(out); out.dwell = 45;
  }

  _simulate(dt) {
    for (const t of this.trains) {
      if (t.active) this._run(t, dt);
      else if (t.line && (t.dwell -= dt) <= 0) {   // one that was stuck comes back at the start of its line
        if (!this._place(t, t.li, t.line.stops[0].head)) t.dwell = 10;
      }
    }
  }

  _run(t, dt) {
    const L = t.line, stop = t.next < L.stops.length ? L.stops[t.next] : null;
    // wait at the station (doors open where there is a platform), then leave, or turn back at the terminal
    if (t.atStop) {
      t.dwell += dt;
      const last = t.next === L.stops.length - 1 && L.next.length, wait = last ? LAYOVER : t.atStop.platform ? DWELL : 8;
      t.open = t.atStop.platform && t.dwell < wait - 1.5 ? Math.min(1, t.open + dt * 1.6) : Math.max(0, t.open - dt * 1.6);
      t.stopped = 0;
      if (t.dwell < wait) return;
      if (last) { this._turnBack(t); return; }
      t.atStop = null; t.open = 0; t.said = 0; t.next++;
      return;
    }
    const toStop = stop ? stop.head - t.s : Infinity;
    // a level crossing is taken only with the line free beyond it: a train held up waits short of the street
    const cross = this.crossings?.ahead(t);
    this._extend(t, Math.max(t.s + Math.min(t.v * t.v / (2 * BRAKE) + 45, 220), cross ? cross.clear + 8 : 0));
    let auth = t.res * DS > L.len ? Infinity : t.res * DS - 8 - t.s;
    if (cross && auth < cross.clear - t.s) auth = Math.min(auth, cross.short - t.s);
    const k = this._k(L, Math.floor(t.s / DS));
    let vmax = k >= 0 ? L.vmax[k] : 13;
    for (let o = 4; o * DS < LEN; o += 4) { const j = this._k(L, Math.floor(t.s / DS) - o); if (j >= 0 && L.vmax[j] < vmax) vmax = L.vmax[j] + 1; }
    const room = Math.max(0, Math.min(toStop, auth, this.crossings?.room(t) ?? Infinity));
    const target = Math.min(vmax, Math.sqrt(2 * BRAKE * 0.85 * room));
    const dv = target - t.v;
    t.v += Math.max(-2.6 * dt, Math.min(ACC * dt, dv));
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
      if (t.stopped > 20 && t.by >= 0 && (t.check -= dt) <= 0) { t.check = 5; this._unlock(t); }
      if (t.stopped > 420 && this.riding?.train !== t) { this.stats.removed++; this._remove(t); t.dwell = 30; return; }
    } else t.stopped = 0;
    this._releaseTo(t, t.s - LEN - 6);
    if (t.s - LEN > L.len) { this._remove(t); t.dwell = 30; }
  }

  /** The train at the last stop takes over the line going back: it now leads with its other end. */
  _turnBack(t) {
    const from = t.line, li = from.next[(from.turnN ??= 0) % from.next.length], M = this.lines[li];
    const old = { li: t.li, s: t.s };
    this._releaseTo(t, t.res * DS);
    t.line = M; t.li = li; t.s = M.stops[0].head;
    t.rel = t.res = Math.floor((t.s - LEN) / DS) - 2;
    if (!this._extend(t, t.s + 45)) {   // its platform is taken: stay and try again
      this._releaseTo(t, t.res * DS);
      t.line = from; t.li = old.li; t.s = old.s;
      t.rel = t.res = Math.floor((t.s - LEN) / DS) - 2;
      this._extend(t, t.s);
      t.dwell -= 3;
      // two terminals' trains can want each other's track: an empty one goes to the yard and comes out when it is free
      if (this.riding?.train !== t && (t.slot < 0 || (t.waits += 3) > 45)) {
        this._remove(t);
        t.line = M; t.li = li; t.dwell = 0; t.waits = 0; from.turnN++;
      }
      return;
    }
    t.turns++; this.stats.turned++; t.waits = 0; from.turnN++;   // branches take turns
    t.atStop = M.stops[0]; t.side = t.atStop.side; t.next = 0; t.dwell = 0; t.open = 0; t.v = 0; t.said = 0; t.stopped = 0;
    t.dest = destination(M, t.s - LEN / 2);
    this.stats.served[li][0]++;
    // a rider stays where they stand in their car
    const P = this.game.player;
    let car = null, u = 0, v = 0;
    if (this.riding?.train === t && P?.carry && this._find(P.pos.x, P.pos.z, HALF_W + 0.3, HALF_L + GAP, false, P.pos.y) && this._t === t) { car = this._c; u = this._u; v = this._vl; }
    t.cars.reverse();
    for (const c of t.cars) c.turned++;   // its own forward and right are now the other way round
    this.game.people?.turned?.(t.cars);
    if (t.slot >= 0) { this._pose(t); this._pose(t); }
    const sat = this.game.player?.sitting, sc = sat?.car;
    if (sc && t.cars.includes(sc)) {   // a player in a seat keeps it, wherever the other track puts the car
      sat.u = -sat.u; sat.v = -sat.v; sat.turn += Math.PI;
      sat.pos.set(sc.x + sc.hx * sat.v - sc.hz * sat.u, sc.y + sc.g * sat.v, sc.z + sc.hz * sat.v + sc.hx * sat.u);
    }
    if (car) {
      const d = this.local(car, -u, -v, FLOOR, this._v);   // the car itself has not turned, only its heading
      P.carry(d.x - P.pos.x, d.z - P.pos.z);
      P.pos.y = d.y;
    }
    if (car || (sc && t.cars.includes(sc))) this.game.hud?.toast?.(['End of the line. This train now runs to ', chip(M.color, t.dest)]);
  }

  // ---------- pose and rendering ----------
  _pose(t) {
    const L = t.line, a = this._q, b = this._q2;
    for (let i = 0; i < CARS_PER; i++) {
      const c = t.cars[i], mid = t.s - HALF_L - i * (CAR + COUPLE);
      c.px = c.x; c.pz = c.z; c.phx = c.hx; c.phz = c.hz;
      carPose(L, mid, c, a, b);
      c.on = mid > -HALF_L && mid < L.len + HALF_L;
    }
  }

  /** World point of car-space (u right, v forward); y as if the car floor were at FLOOR. */
  local(c, u, v, y, out) { return out.set(c.x + c.hx * v - c.hz * u, c.y + c.g * v + y - FLOOR, c.z + c.hz * v + c.hx * u); }

  /** Gives meshes to the trains nearest (x, z), the ridden one first. */
  _assign(x, z) {
    const want = this._want, q = this._q;
    want.length = 0;
    for (const t of this.trains) {
      if (!t.active) continue;
      pointAt(t.line, t.s - LEN / 2, q);
      const d = this.riding?.train === t ? 0 : Math.hypot(q.x - x, q.z - z);
      if (d < (t.slot >= 0 ? KEEP : NEAR)) want.push({ t, d });
    }
    want.sort((a, b) => a.d - b.d);
    if (want.length > SLOTS) want.length = SLOTS;
    for (const t of this.slots) if (t && !want.some(w => w.t === t)) this._unslot(t);
    for (const { t } of want) {
      if (t.slot >= 0) continue;
      const k = this.slots.indexOf(null);
      this.slots[k] = t; t.slot = k;
      this._pose(t); this._pose(t);
    }
  }
  _unslot(t) {
    const k = t.slot;
    if (k < 0) return;
    this.slots[k] = null; t.slot = -1;
    for (const c of t.cars) { c.x = c.z = c.px = c.pz = 1e9; c.on = false; }
    const a = k * CARS_PER * 16;
    this.body.instanceMatrix.array.fill(0, a, a + CARS_PER * 16);
    this.door.instanceMatrix.array.fill(0, a * 8, (a + CARS_PER * 16) * 8);
    this.boards.hide(k * CARS_PER * PANELS, CARS_PER * PANELS);
    this.cab.instanceMatrix.array.fill(0, k * 32, k * 32 + 32);
    this.operator.instanceMatrix.array.fill(0, k * 16, k * 16 + 16);
  }

  // ---------- tunnel ----------
  // Underground there is nothing to see but the tunnel: a dark tube that follows the track round the ridden
  // train, with a lamp now and then. The rest of the world is not drawn meanwhile.
  _tunnelMesh() {
    const N = this.tunnelN = 44;
    const ring = [[-3.4, -1.0], [3.4, -1.0], [3.4, 3.4], [2.2, 4.3], [-2.2, 4.3], [-3.4, 3.4]];
    this.ring = ring;
    const R = ring.length, tris = N * R * 6 + 2 * R * 3;
    const geo = new BufferGeometry();
    const pos = new BufferAttribute(new Float32Array(tris * 3), 3), col = new BufferAttribute(new Float32Array(tris * 3), 3);
    geo.setAttribute('position', pos); geo.setAttribute('color', col);
    const m = this.tunnel = new Mesh(geo, new MeshBasicMaterial({ vertexColors: true, side: DoubleSide, fog: false }));
    m.frustumCulled = false; m.visible = false; m.userData.below = true;
    if (this.game.scene) setTimeout(() => this.game.scene.add(m), 1500);   // its shader is not worth holding the first frame for
    for (const o of [this.body, this.door, this.cab, this.operator, this.boards.mesh, ...this.panes]) o.userData.below = true;
    this._hidden = [];
  }
  _drawTunnel(t) {
    const N = this.tunnelN, ring = this.ring, R = ring.length, pos = this.tunnel.geometry.attributes.position, col = this.tunnel.geometry.attributes.color;
    const P = pos.array, C = col.array, L = t.line, a = this._q, b = this._q2, STEP = 6;
    // the rings stand at fixed distances along the line, so the lamps pass by
    const first = Math.floor((t.s - LEN - 90) / STEP);
    let o = 0;
    const cur = [], nxt = [];
    const make = (k, out) => {
      const s = k * STEP;
      pointAt(L, s - 1, a); pointAt(L, s + 1, b);
      const l = Math.hypot(b.x - a.x, b.z - a.z) || 1, rx = -(b.z - a.z) / l, rz = (b.x - a.x) / l;
      pointAt(L, s, a);
      for (let i = 0; i < R; i++) out[i] = [a.x + rx * ring[i][0], a.y + ring[i][1], a.z + rz * ring[i][0]];
    };
    const tri = (p, q, r, c) => { for (const v of [p, q, r]) { P[o] = v[0]; P[o + 1] = v[1]; P[o + 2] = v[2]; C[o] = c[0]; C[o + 1] = c[1]; C[o + 2] = c[2]; o += 3; } };
    make(first, cur);
    for (let n = 0; n < N; n++) {
      const k = first + n;
      make(k + 1, nxt);
      // in a station the station is what is round the train
      if (this.game.subway?.covers(cur[0][0] + (nxt[1][0] - cur[0][0]) / 2, cur[0][2] + (nxt[1][2] - cur[0][2]) / 2)) { for (let i = 0; i < R; i++) cur[i] = nxt[i]; continue; }
      for (let i = 0; i < R; i++) {
        const j = (i + 1) % R, lamp = (i === 1 || i === R - 1) && ((k % 3) + 3) % 3 === 0;
        const shade = i === 0 ? 0.006 : ((k & 1) ? 0.012 : 0.017) * (i === 3 ? 0.6 : 1);
        const c = [shade, shade, shade * 1.1];
        tri(cur[i], cur[j], nxt[j], c); tri(cur[i], nxt[j], nxt[i], c);
        if (lamp) {   // a small fitting on the wall
          const at = (f, g) => [0, 1, 2].map(x => cur[i][x] + (cur[j][x] - cur[i][x]) * f + (nxt[i][x] - cur[i][x]) * g);
          const e = (p) => [p[0] + (i === 1 ? -1 : 1) * 0.02, p[1], p[2] + (i === 1 ? -1 : 1) * 0.02];
          const f0 = i === 1 ? 0.7 : 0.26, f1 = f0 + 0.04, light = [1, 0.82, 0.45];
          tri(e(at(f0, 0.4)), e(at(f1, 0.4)), e(at(f1, 0.55)), light); tri(e(at(f0, 0.4)), e(at(f1, 0.55)), e(at(f0, 0.55)), light);
        } else o += 18;
      }
      for (let i = 0; i < R; i++) cur[i] = nxt[i];
    }
    // black ends
    for (const k of [first, first + N]) {
      make(k, cur);
      if (this.game.subway?.covers((cur[0][0] + cur[1][0]) / 2, (cur[0][2] + cur[1][2]) / 2)) continue;
      for (let i = 1; i < R - 1; i++) tri(cur[0], cur[i], cur[i + 1], [0, 0, 0]);
    }
    P.fill(0, o);
    pos.needsUpdate = true; col.needsUpdate = true;
  }
  /** While the player is below ground, only the train, the tunnel, the station and the people are drawn. */
  _below(on) {
    this.hid = on;
    const hidden = this._hidden;
    if (!on) { for (const o of hidden) o.visible = true; hidden.length = 0; return; }
    const P = this.game.player, people = this.game.people?.figures?.mesh;
    for (const child of this.game.scene.children) {
      const o = child.userData.source ?? child; // what cull.js draws follows the visibility of the mesh it stands for
      if (!o.visible || o.userData.below || o.isLight || o === P?.root || o === people || o.userData.person) continue;
      o.visible = false; hidden.push(o);
    }
  }

  _boards(t, c, i, o) {
    const b = this.boards, v = this._v;
    if (!c.on) return b.hide(o, PANELS);
    const l = this.labelOf[t.li][t.dest], x = this.extra, num = x + 5 + t.slot * CARS_PER + i;
    let k = o;
    const side = (sd, along, y, w, h, label, lift = 0) => {
      this.local(c, sd * (HALF_W + 0.022 + lift), along, FLOOR, v);
      b.label(k, label); b.place(k++, v.x, v.y + y, v.z, -c.hz * sd, c.hx * sd, w, h);
    };
    const end = (way, across, y, w, h, label, lift = 0) => {
      this.local(c, across, way * (HALF_L + 0.025 + lift), FLOOR, v);
      b.label(k, label); b.place(k++, v.x, v.y + y, v.z, c.hx * way, c.hz * way, w, h);
    };
    for (const sd of [-1, 1]) {
      side(sd, 0, 1.73, 1.44, 0.36, l);                      // destination sign in the windows
      side(sd, 6.55, 2.22, 0.55, 0.24, num);                 // car number high up behind the cab
      side(sd, 6.55, 0.6, 1.0, 1.0, x + 3);                  // round cta logo: ring, disc, letters
      side(sd, 6.55, 0.6, 0.86, 0.86, x + 2, 0.004);
      side(sd, 6.55, 0.6, 0.55, 0.36, x + 4, 0.008);
    }
    // the leading cab shows destination, run number and headlamps; the last one red tail lamps
    for (const way of [1, -1]) {
      const shown = i === (way > 0 ? 0 : CARS_PER - 1);
      if (!shown) { b.hide(k, 4); k += 4; }
      else {
        end(way, 0, 2.27, 1.12, 0.28, l);
        end(way, -way * 0.905, 1.83, 0.32, 0.18, x + 5 + SLOTS * CARS_PER + t.slot);
        for (const s of [-1, 1]) end(way, s * 0.88, 0.6, 0.36, 0.36, way > 0 ? x : x + 1, 0.012);
      }
      // the car number on each end door
      if (i === (way > 0 ? 0 : CARS_PER - 1)) end(way, 0, 0.74, 0.5, 0.2, num); else b.hide(k++);
    }
  }

  _draw(t) {
    const bm = this.body.instanceMatrix.array, dm = this.door.instanceMatrix.array;
    for (let i = 0; i < CARS_PER; i++) {
      const c = t.cars[i], id = t.slot * CARS_PER + i, sc = c.on ? 1 : 0;
      putCar(bm, id, c.x, c.y, c.z, c, sc);
      for (let k = 0; k < 8; k++) {
        const side = k & 4 ? 1 : -1, door = k & 2 ? DOOR_V : -DOOR_V, leaf = k & 1 ? 1 : -1;
        const open = side === t.side ? t.open : 0;
        const v = this.local(c, side * (HALF_W + 0.005 + open * 0.03), door + leaf * (DOOR_W / 4 + open * DOOR_W * 0.48), FLOOR, this._v);
        putCar(dm, id * 8 + k, v.x, v.y, v.z, c, sc);
      }
      this._boards(t, c, i, id * PANELS);
    }
    // a cab at each outer end, the operator in the leading one; after turning back that is the other end of the train
    const head = t.cars[0], tail = t.cars[CARS_PER - 1], cm = this.cab.instanceMatrix.array, back = this._back;
    putCar(cm, t.slot * 2, head.x, head.y, head.z, head, head.on ? 1 : 0);
    putCar(this.operator.instanceMatrix.array, t.slot, head.x, head.y, head.z, head, head.on ? 1 : 0);
    back.hx = -tail.hx; back.hz = -tail.hz; back.g = -tail.g;
    putCar(cm, t.slot * 2 + 1, tail.x, tail.y, tail.z, back, tail.on ? 1 : 0);
  }

  update(dt) {
    const seats = this.game.player?.seats;
    if (seats && !this._seats) { this._seats = (pos, out) => this.seatAt(pos, out); seats.add(this._seats); }
    if (!this.ready) return this.begin();
    if (!(dt > 0)) return;
    this.lastDt = dt;
    this._simulate(dt);
    const P = this.game.player, pos = P?.pos;
    for (const t of this.trains) if (t.active) t.dest = destination(t.line, t.atStop ? t.atStop.s : t.s - LEN / 2);
    if (pos && ((this._slotT -= dt) <= 0 || Math.hypot(pos.x - this._ax, pos.z - this._az) > 60)) {
      this._slotT = 0.3; this._ax = pos.x; this._az = pos.z;
      this._assign(pos.x, pos.z);
    }
    let near = 1e9, speed = 0;
    for (const t of this.slots) {
      if (!t) continue;
      this._pose(t);
      this._draw(t);
      if (pos) for (const c of t.cars) {
        const d = Math.hypot(c.x - pos.x, c.z - pos.z, c.y - pos.y);
        if (c.on && d < near) { near = d; speed = t.v; }
      }
    }
    if (P) this._carry(P);
    this.game.people?.follow?.();
    this.crossings.update(dt, this.trains);
    this.nearDist = near; this.nearSpeed = speed;
    this.body.instanceMatrix.needsUpdate = true;
    this.door.instanceMatrix.needsUpdate = true;
    this.cab.instanceMatrix.needsUpdate = true;
    this.operator.instanceMatrix.needsUpdate = true;
    this.boards.dirty();
    if (pos) this._passenger(dt, P);
    const t = this.riding?.train, rideBelow = !!t && t.cars[1].y < 0.5 && P.pos.y < 1.5;
    if (rideBelow) this._drawTunnel(t);
    this.under = rideBelow;
    this.tunnel.visible = rideBelow;
    const below = rideBelow || !!this.game.subway?.below;
    if (below || this.hid) this._below(below);
  }

  // ---------- rider queries ----------
  /** Car under/around (x,z), at height y if given; previous=true tests last frame's pose. Sets this._u, this._vl. */
  _find(x, z, maxU, maxV, previous, y) {
    let found = null;
    for (let j = 0; j < SLOTS; j++) {
      const t = this.slots[j];
      if (!t) continue;
      for (let i = 0; i < CARS_PER; i++) {
        const c = t.cars[i];
        const dx = x - (previous ? c.px : c.x), dz = z - (previous ? c.pz : c.z);
        if (dx > 9 || dx < -9 || dz > 9 || dz < -9 || !c.on) continue;
        const hx = previous ? c.phx : c.hx, hz = previous ? c.phz : c.hz;
        const v = dx * hx + dz * hz, u = -dx * hz + dz * hx;
        if (v > maxV || v < -maxV || u > maxU || u < -maxU) continue;
        if (y !== undefined && (y < c.y - 1.2 || y > c.y + 4.5)) continue;
        const inside = v <= HALF_L && v >= -HALF_L;
        if (found && !inside) continue;   // between two cars, the one the point is in counts
        this._u = u; this._vl = v; this._t = t; this._c = c; this._i = i; found = c;
        if (inside) return c;
      }
    }
    return found;
  }
  _inDoor(t, u, v, shrink) {
    return t.open > 0.6 && u * t.side > 0 && Math.abs(Math.abs(v) - DOOR_V) < DOOR_W / 2 - shrink;
  }

  /**
   * The way through from car to car: the line from one car's end wall through both doorways to the other's, which holds
   * however sharply the cars stand to one another. Returns the distance of (x, z) from it where it lies alongside (else
   * Infinity), leaving the nearest point in _gx, _gz and the floor there in _gy. `reach` is how far into a car it runs.
   */
  _gang(x, z, reach) {
    let best = Infinity;
    const at = HALF_L - reach;
    for (let j = 0; j < SLOTS; j++) {
      const t = this.slots[j];
      if (!t) continue;
      for (let i = 1; i < CARS_PER; i++) {
        const a = t.cars[i - 1], b = t.cars[i];
        if (Math.abs(x - b.x) > 16 || Math.abs(z - b.z) > 16 || !a.on || !b.on) continue;
        let x0 = a.x - a.hx * at, z0 = a.z - a.hz * at, d = Infinity, px = 0, pz = 0, py = 0, open = false;
        for (let k = 1; k < 4; k++) {   // to a's end, across to b's, and in
          const x1 = k === 1 ? a.x - a.hx * HALF_L : k === 2 ? b.x + b.hx * HALF_L : b.x + b.hx * at;
          const z1 = k === 1 ? a.z - a.hz * HALF_L : k === 2 ? b.z + b.hz * HALF_L : b.z + b.hz * at;
          const dx = x1 - x0, dz = z1 - z0, s = ((x - x0) * dx + (z - z0) * dz) / (dx * dx + dz * dz || 1);
          const q = s < 0 ? 0 : s > 1 ? 1 : s, far = Math.hypot(x - x0 - dx * q, z - z0 - dz * q);
          if (far < d) {
            d = far; px = x0 + dx * q; pz = z0 + dz * q; py = k === 1 ? a.y : k === 3 ? b.y : (a.y + b.y) / 2;
            open = (k === 1 && s < 0) || (k === 3 && s > 1);   // past an end of the way: the car's own business
          }
          x0 = x1; z0 = z1;
        }
        if (!open && d < best) { best = d; this._gx = px; this._gz = pz; this._gy = py; }
      }
    }
    return best;
  }

  floorAt(x, z, yMax) {
    let best = -Infinity;
    if (this._gang(x, z, 0.4) < 0.65 && yMax >= this._gy - 0.01) best = this._gy;
    for (let j = 0; j < SLOTS; j++) {
      const t = this.slots[j];
      if (!t) continue;
      for (let i = 0; i < CARS_PER; i++) {
        const c = t.cars[i], dx = x - c.x, dz = z - c.z;
        if (dx > 9 || dx < -9 || dz > 9 || dz < -9 || !c.on) continue;
        const v = dx * c.hx + dz * c.hz, u = -dx * c.hz + dz * c.hx;
        const reach = u < 0.65 && u > -0.65 && innerEnd(i, v) ? HALF_L + GAP : HALF_L + 0.26;   // the gangway
        if (v > reach || v < -reach || u > HALF_W + 0.6 || u < -HALF_W - 0.6) continue;
        const floor = c.y + c.g * v, roof = floor + ROOF - FLOOR;
        if (yMax < floor - 0.01) continue;
        let y = -Infinity;
        if (Math.abs(u) > HALF_W) { if (this._inDoor(t, u, v, 0) && yMax < roof) y = floor; }
        else y = roof <= yMax ? roof : floor;
        if (y > best) best = y;
      }
    }
    return best;
  }

  /** Where the point (x,z) of a car was one frame ago -> velocity. Returns null away from a train. */
  velAt(x, z, y) {
    if (!this._find(x, z, HALF_W + 0.1, HALF_L + GAP, false, y)) return null;
    const c = this._c, v = this._vl, u = this._u, o = this._vel;
    o.x = (x - (c.px + c.phx * v - c.phz * u)) / this.lastDt;
    o.z = (z - (c.pz + c.phz * v + c.phx * u)) / this.lastDt;
    o.y = 0;
    return o;
  }

  /** Called right after the trains move: carries a riding player with the car it was standing on. */
  _carry(P) {
    const pos = P.pos;
    if (!P.riding || !P.carry) return;
    if (!this._find(pos.x, pos.z, HALF_W + 0.6, HALF_L + GAP, true, pos.y)) return;
    const c = this._c, v = this._vl, u = this._u;
    const dyaw = ((yawOf(c.hx, c.hz) - yawOf(c.phx, c.phz) + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
    P.carry(c.x + c.hx * v - c.hz * u - pos.x, c.z + c.hz * v + c.hx * u - pos.z, dyaw);
  }

  /** Keeps a body of radius r inside / outside the car walls (and off the benches and poles), like col.push. */
  push(p, r, y0, y1) {
    const d = this._gang(p.x, p.z, 0.1 + r);
    if (d < 0.62 && y1 > this._gy + 0.02 && y0 < this._gy + ROOF - FLOOR - 0.05) {   // the end doorway: guided through
      const m = Math.max(0.08, GANG_U - r);
      if (d <= m) return false;
      const x = this._gx + (p.x - this._gx) * m / d, z = this._gz + (p.z - this._gz) * m / d;
      this.nx = (x - p.x) / (d - m); this.nz = (z - p.z) / (d - m);
      p.x = x; p.z = z;
      return true;
    }
    if (!this._find(p.x, p.z, HALF_W + r, HALF_L + r, false)) return false;
    const c = this._c, t = this._t, i = this._i, floor = c.y + c.g * this._vl;
    if (y1 <= floor + 0.02 || y0 >= floor + ROOF - FLOOR - 0.05) return false;
    let u = this._u, v = this._vl;
    const au = Math.abs(u), av = Math.abs(v), inner = innerEnd(i, v);
    if (au < HALF_W && av < HALF_L) {
      const door = this._inDoor(t, u, v, Math.min(r, 0.45) * 0.6);
      const mu = HALF_W - 0.1 - r, mv = (inner ? HALF_L - 0.1 : CAB_V) - r;
      if (!door) u = Math.max(-mu, Math.min(mu, u));
      v = Math.max(-mv, Math.min(mv, v));
      if (y0 < floor + BENCH_TOP) {   // benches: out the shorter way, into the aisle or past the end
        const edge = BENCH_U - r;
        for (const [from, to] of BENCHES) {
          const into = Math.abs(u) - edge, a = from - r, b = to + r;
          if (into <= 0 || v <= a || v >= b) continue;
          const end = v - a < b - v ? a : b;
          if (into <= Math.abs(v - end) || Math.abs(end) > (inner ? HALF_L - 0.1 : CAB_V) - r) u = Math.sign(u) * edge; else v = end;
        }
      }
      if (r >= 0.25) for (const [pu, pv] of POLES) {   // poles (the camera's thin probe passes them)
        const du = u - pu, dv = v - pv, d = Math.hypot(du, dv), min = POLE_R + r;
        if (d < min && d > 1e-6) { u = pu + du / d * min; v = pv + dv / d * min; }
      }
    } else {
      if (this._inDoor(t, u, v, Math.min(r, 0.45) * 0.6)) return false;
      const pu = HALF_W + r - au, pv = HALF_L + r - av;
      if (pu < pv) u = Math.sign(u || 1) * (HALF_W + r); else v = Math.sign(v || 1) * (HALF_L + r);
    }
    if (u === this._u && v === this._vl) return false;
    const x = c.x + c.hx * v - c.hz * u, z = c.z + c.hz * v + c.hx * u;
    const l = Math.hypot(x - p.x, z - p.z) || 1;
    this.nx = (x - p.x) / l; this.nz = (z - p.z) / l;
    p.x = x; p.z = z;
    return true;
  }

  /** The nearest free seat within 1.4 m of pos, for player.seats: fills out, or returns false. */
  seatAt(pos, out) {
    if (!this.ready || !this._find(pos.x, pos.z, HALF_W, HALF_L, false, pos.y)) return false;
    const c = this._c;
    if (Math.abs(pos.y - c.y) > 1.2) return false;
    let best = 1.4 * 1.4, found = false;
    for (let k = 0; k < SEATS.length; k++) {
      const u = SEATS[k][0], v = SEATS[k][1], x = c.x + c.hx * v - c.hz * u, z = c.z + c.hz * v + c.hx * u;
      const d = (x - pos.x) ** 2 + (z - pos.z) ** 2;
      if (d >= best || this.game.people?.seatTaken?.(c, k)) continue;
      best = d; found = true;
      out.x = x; out.y = c.y + c.g * v; out.z = z; out.yaw = yawOf(Math.sign(u) * c.hz, -Math.sign(u) * c.hx); out.car = c;
    }
    return found;
  }

  // ---------- passengers: countdowns, announcements, F to board ----------
  _hint(text) { const h = this.game.hud; if (h?.hint) h.hint(text); else h?.prompt?.(text); }

  /** " Transfer to Red and Purple Line trains at Belmont." where other lines call, else nothing. */
  _transfers(line, stop) {
    const here = stop.station, others = new Set();
    for (const L of this.lines) for (const s of L.stops) {
      const o = s.station;
      if (L.name === line.name || o.name !== here.name || Math.hypot(o.x - here.x, o.z - here.z) > 200) continue;
      others.add(L.name);
    }
    if (!others.size) return '';
    const names = [...others], last = names.pop();
    return ` Transfer to ${names.length ? `${names.join(', ')} and ${last}` : last} Line trains at ${spoken(here.name)}.`;
  }

  _passenger(dt, P) {
    const pos = P.pos, hud = this.game.hud, audio = this.game.audio;
    let t = P.mode === 'foot' && this._find(pos.x, pos.z, HALF_W, HALF_L + 0.3, false, pos.y) && pos.y > this._c.y - 0.7 ? this._t : null;
    // still aboard in a seat, though the train has just turned back under it, and in the way between two cars
    if (!t && P.mode === 'foot') {
      const car = P.sitting?.car;
      if (car) { for (const s of this.slots) if (s?.cars.includes(car)) t = s; }
      else if (this.riding && this._gang(pos.x, pos.z, 0.4) < 0.65 && Math.abs(pos.y - this._gy) < 1.6) t = this.riding.train;
    }
    if (t) {
      if (!this.riding || this.riding.train !== t) {
        this.riding = { train: t };
        hud?.trains?.(null);
        this._hintT = 0;
        hud?.toast?.([chip(t.line.color, t.dest)]);
        t.said = 0;
      }
      const r = this.riding, stop = t.atStop ?? t.line.stops[t.next], say = [];
      // on getting on, and whenever the train starts showing somewhere else
      if (r.dest !== t.dest || r.line !== t.line) {
        r.dest = t.dest; r.line = t.line;
        say.push(`This is ${t.line.name === 'Orange' ? 'an' : 'a'} ${lineName(t.line)} train to ${t.dest === 'Loop' ? 'the Loop' : spoken(t.dest)}.`);
      }
      if (t.atStop && t.open > 0.98) r.doors = t.atStop;
      else if (r.doors && (r.doors !== t.atStop || t.open < 0.95)) {
        if (r.doors === t.atStop) { say.push('Doors closing.'); audio?.chime?.('door'); }
        r.doors = null;
      }
      if (stop) {
        const side = stop.side > 0 ? 'right' : 'left', shut = !stop.platform;
        const doors = shut ? `${stop.name} isn't open yet, the doors stay shut.` : `Doors open on the ${side}.`;
        const to = chip(t.line.color, t.dest);
        if (t.atStop && t.said < 3) {
          t.said = 3; hud?.toast?.([`This is ${stop.name}. `, to, ` ${doors}`]); audio?.chime?.('door');
          say.push(`This is ${spoken(stop.name)}.${this._transfers(t.line, stop)}`);
        }
        else if (!t.atStop && t.said < 1 && t.v > 3) {
          t.said = 1; hud?.toast?.([to, `  Next stop: ${stop.name}`]); audio?.chime?.('cta');
          const name = spoken(stop.name);
          say.push(shut ? `${name} is next. It is not open yet.` : `${name} is next. Doors open on the ${side} at ${name}.${this._transfers(t.line, stop)}`);
        }
        else if (!t.atStop && t.said === 1 && stop.head - t.s < 90) { t.said = 2; hud?.toast?.(shut ? `Arriving at ${stop.name}, not open yet` : `Arriving at ${stop.name}, doors on the ${side}`); audio?.chime?.('cta'); }
        this._hint([to, `  ${t.atStop ? 'at ' : 'next: '}${stop.name}${shut ? ' (not open yet)' : ''}`]);
      }
      if (say.length) this.voice.say(say.join(' '));
      this.voice.update(dt);
      return;
    }
    if (this.riding) this.voice.stop(); // announcements are for those aboard
    this.riding = null;
    this._hintT -= dt;
    if (this._hintT <= 0) {
      this._hintT = 0.5;
      hud?.trains?.(P.mode === 'foot' ? this.arrivals(pos) : null);
      this._hintText = P.mode === 'foot' ? this._shut(pos) : null;
    }
    if (P.mode !== 'foot') return;
    if (this._openDoor(pos)) { this._hint(['F  board ', chip(this._t.line.color, this._t.dest)]); return; }
    if (this._hintText) this._hint(this._hintText);
  }

  /** An open door within reach of pos; sets this._t, this._c and this._vl (door offset). */
  _openDoor(pos) {
    for (const t of this.slots) {
      if (!t || t.open < 0.8) continue;
      for (const c of t.cars) for (let k = -1; k <= 1; k += 2) {
        const d = this.local(c, t.side * (HALF_W + 0.8), k * DOOR_V, FLOOR, this._v);
        if (Math.abs(d.y - pos.y) > 1.3 || Math.hypot(d.x - pos.x, d.z - pos.z) > 2.2) continue;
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
    if (player.teleport) player.teleport(this._v.x, this._v.z, this._v.y); else pos.copy(this._v);
    this.game.audio?.chime?.('door');
    return true;
  }

  /** Seconds until the next train reaches stop index si of line li, from where the trains are now; Infinity if none is coming. */
  eta(li, si) {
    const L = this.lines[li], stop = L.stops[si], run = stop.head / VAVG + si * (DWELL + 6);
    let best = Infinity;
    for (const t of this.trains) {
      if (t.line !== L) {   // one still on its way to the terminal this line starts from
        const from = t.line;
        if (!t.active || !from.next.includes(li)) continue;
        const end = from.stops[from.stops.length - 1];
        const s = Math.max(0, end.head - t.s) / VAVG + Math.max(0, from.stops.length - 1 - t.next) * (DWELL + 6) + LAYOVER - (t.atStop === end ? t.dwell : 0) + run;
        if (s < best) best = s;
        continue;
      }
      if (!t.active) { const s = t.dwell + run; if (s < best) best = s; continue; }   // waiting in the yard
      if (t.atStop === stop) return 0;
      const d = stop.head - t.s;
      if (d < 0) continue;
      const s = d / VAVG + Math.max(0, si - t.next) * (DWELL + 6) - (t.atStop ? t.dwell : 0);
      if (s < best) best = s;
    }
    return Math.max(0, best);
  }

  /**
   * For someone on a platform: the next trains on the track whose edge is nearest (on an island that changes as they
   * cross), as { station, rows: [{ line, color, dest, s }] } soonest first; null anywhere else.
   */
  arrivals(pos) {
    const found = [];
    let near = Infinity;
    for (let li = 0; li < this.lines.length; li++) {
      const L = this.lines[li];
      for (let si = 0; si < L.stops.length; si++) {
        const p = L.stops[si].platform;
        const up = p ? pos.y - (p.floor ?? FLOOR) : 0;
        if (!p || up < -0.6 || up > 2) continue;   // up on it (or jumping), not on the street below
        const dx = pos.x - p.x, dz = pos.z - p.z;
        if (Math.abs(dx * p.dirx + dz * p.dirz) > p.len / 2 + 3 || Math.abs(-dx * p.dirz + dz * p.dirx) > 4.5) continue;
        const gap = this._gap(L, L.stops[si], pos);
        found.push({ li, si, gap });
        if (gap < near) near = gap;
      }
    }
    if (!found.length || near > 6) return null;
    const rows = [];
    let station = '', ends = null;
    for (const { li, si, gap } of found) {
      if (gap > near + 1.2) continue;
      const L = this.lines[li];
      station = L.stops[si].name;
      if (si === L.stops.length - 1 && L.next.length) { ends = L; continue; }   // nobody boards where the line ends
      const s = this.eta(li, si);
      if (s === Infinity) continue;
      const line = lineName(L), dest = destination(L, L.stops[si].s), same = rows.find(r => r.line === line && r.dest === dest);
      if (!same) rows.push({ line, color: L.color, dest, s }); else if (s < same.s) same.s = s;
    }
    if (!rows.length && ends) rows.push({ line: lineName(ends), color: ends.color, dest: 'Trains end here', s: -1 });
    if (!rows.length) return null;
    rows.sort((a, b) => a.s - b.s);
    if (rows.length > 3) rows.length = 3;
    return { station, rows };
  }
  /** Distance from pos to a line's track beside one of its platforms. */
  _gap(L, stop, pos) {
    const a = this._q, b = this._q2;
    let best = Infinity;
    pointAt(L, stop.s - 60, a);
    for (let o = -50; o <= 60; o += 10, a.x = b.x, a.z = b.z) {
      pointAt(L, stop.s + o, b);
      const dx = b.x - a.x, dz = b.z - a.z, k = Math.max(0, Math.min(1, ((pos.x - a.x) * dx + (pos.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
      best = Math.min(best, Math.hypot(pos.x - a.x - dx * k, pos.z - a.z - dz * k));
    }
    return best;
  }

  _shut(pos) {
    for (const st of this.stations) {   // the street entrances of the stations still to come
      if (st.underground && !st.platforms.length && st.stairs?.some(e => Math.hypot(e.x - pos.x, e.z - pos.z) < 6)) return `${st.name}: this station isn't open yet`;
    }
    return null;
  }
}
