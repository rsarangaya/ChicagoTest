// The streamed city on the main thread: picks tiles by ring around the player, uploads what the worker sends
// a little per frame, keeps the road graph of the loaded regions, instanced props and traffic signals.
// Interfaces: PLAN.md "Phase 4 interfaces".
import { culled } from './cull.js';
import * as THREE from 'three/webgpu';
import { StreetSigns, stationSigns, RoadSigns } from './signs.js';
import './subway.js';
import { STATIONS, LINES } from './cta.js';
import { LIFTS, CROSSWALKS, crosswalk } from './stationmore.js';
import { ColBuilder } from './city.worker.js';
import { ShopSigns } from './shops.js';
import { FAR_MASK } from './materials.js';
import { Sites } from './sitesview.js';
import { heightAt } from './regions.js';
import { BENCH_X } from './bus.js';

const SIGNAL_CYCLE = 30; // s: 12 green, 3 yellow, then the other axis
const TILE = 512, REGION = 2048;
// rings, metres from the player to the nearest edge of a tile
const FULL = 700, FULL_KEEP = 950, SHELL = 1900, SHELL_KEEP = 2400;
const GRAPH = 1100, GRAPH_KEEP = 1900; // road graph regions
const LOOKAHEAD = [2.5, 5, 8]; // s of travel that is loaded ahead
const MARKS_RANGE = 600, TREE_RANGE = 800, LAMP_RANGE = 450, SIGNAL_RANGE = 900;
const PROP_CELL = 128;
const CAN_RANGE = 200, BENCH_RANGE = 260, SEAT_REACH = 1.4;
const BUDGET = 3; // ms of uploads per frame
// prop refills: kept off upload frames for at most this many frames or this long, and this far apart
const HOLD_FRAMES = 3, HOLD_MS = 150, REFILL_GAP = 240;
const IN_FLIGHT = 2;
const NODES = 32768, GONE = 1e9; // graph capacity; position of a free node

function geometry(a) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(a.position, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(a.normal, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(a.uv, 2));
  g.setAttribute('tint', new THREE.BufferAttribute(a.tint, 4, true));
  if (a.home) g.setAttribute('home', new THREE.BufferAttribute(a.home, 2));
  g.setIndex(new THREE.BufferAttribute(a.index, 1));
  const [x, y, z, r] = a.sphere;
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(x, y, z), r);
  return g;
}

// merge simple primitives into one vertex-coloured geometry
function assemble(parts, extra) {
  const pos = [], nor = [], col = [], lamp = [];
  const c = new THREE.Color();
  for (const [src, hex, tag] of parts) {
    const g = src.index ? src.toNonIndexed() : src;
    c.set(hex);
    pos.push(...g.attributes.position.array);
    nor.push(...g.attributes.normal.array);
    for (let i = 0; i < g.attributes.position.count; i++) {
      col.push(c.r, c.g, c.b);
      lamp.push(...(tag || [0, -1]));
    }
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  if (extra) out.setAttribute('lamp', new THREE.Float32BufferAttribute(lamp, 2));
  return out;
}

const boxAt = (w, h, d, x, y, z) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);

// downtown: the round dark steel can with upright slats; elsewhere a plain drum
function meshCanGeometry() {
  const steel = 0x262b2a, parts = [
    [new THREE.CylinderGeometry(0.24, 0.24, 0.86, 8, 1, true).translate(0, 0.5, 0), 0x121414],
    [new THREE.CylinderGeometry(0.33, 0.32, 0.09, 10, 1, true).translate(0, 0.17, 0), steel],
    [new THREE.CylinderGeometry(0.33, 0.33, 0.1, 10, 1, true).translate(0, 0.93, 0), steel],
    [new THREE.CylinderGeometry(0.14, 0.34, 0.12, 10).translate(0, 1.03, 0), 0x313736],
  ];
  for (let i = 0; i < 10; i++) parts.push([boxAt(0.075, 0.82, 0.03, 0, 0.51, 0.3).rotateY(i * Math.PI / 5), steel]);
  return assemble(parts);
}
function drumCanGeometry() {
  return assemble([
    [new THREE.CylinderGeometry(0.29, 0.26, 0.92, 9, 1, true).translate(0, 0.46, 0), 0x2f4b3c],
    [new THREE.CylinderGeometry(0.31, 0.31, 0.08, 9).translate(0, 0.96, 0), 0x22282a],
  ]);
}
// seats two, faces -z; the seat is 0.45 up
function benchGeometry() {
  const wood = 0x7a5a3c, iron = 0x23282a, parts = [];
  for (const z of [-0.14, 0.08]) parts.push([boxAt(1.8, 0.05, 0.19, 0, 0.43, z), wood]);
  for (const y of [0.66, 0.86]) parts.push([boxAt(1.8, 0.15, 0.04, 0, y, 0.22), wood]);
  for (const x of [-0.8, 0.8]) {
    parts.push([boxAt(0.07, 0.41, 0.46, x, 0.205, 0), iron]);
    parts.push([boxAt(0.07, 0.56, 0.05, x, 0.69, 0.245), iron]);
  }
  return assemble(parts);
}

function treeGeometry() {
  return assemble([
    [new THREE.CylinderGeometry(0.13, 0.22, 2.6, 5, 1, true).translate(0, 1.3, 0), 0x5a4332],
    [new THREE.IcosahedronGeometry(1.9, 0).scale(1, 0.95, 1).translate(0, 3.7, 0), 0x5d8a3a],
    [new THREE.OctahedronGeometry(1.35, 0).rotateY(0.6).translate(0.5, 5.0, 0.3), 0x719c42],
  ]);
}

function lampGeometry() {
  return assemble([
    [new THREE.CylinderGeometry(0.08, 0.13, 6.4, 5, 1, true).translate(0, 3.2, 0), 0x2d3236],
    [boxAt(0.09, 0.09, 1.5, 0, 6.35, -0.7), 0x2d3236],
    [boxAt(0.32, 0.16, 0.6, 0, 6.3, -1.45), 0x3a4044],
    [boxAt(0.24, 0.05, 0.45, 0, 6.2, -1.45), 0xfff0c8],
  ]);
}

function signalGeometry() {
  const parts = [
    [new THREE.CylinderGeometry(0.09, 0.12, 4.4, 6, 1, true).translate(0, 2.2, 0), 0x2a2e31],
    [boxAt(0.42, 1.16, 0.42, 0, 4.9, 0), 0x1c1f22],
  ];
  const colors = [0x27e06a, 0xffc22e, 0xff3528];
  for (let face = 0; face < 4; face++) {
    const axis = face & 1; // faces +-z serve north-south traffic
    for (let lamp = 0; lamp < 3; lamp++) {
      const g = new THREE.CircleGeometry(0.13, 8).translate(0, 4.56 + lamp * 0.34, 0.215).rotateY(face * Math.PI / 2);
      parts.push([g, colors[lamp], [axis, lamp]]);
    }
  }
  return assemble(parts, true);
}

const m4 = new THREE.Matrix4(), quat = new THREE.Quaternion(), pos = new THREE.Vector3(), scale = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0), color = new THREE.Color();
// instance matrices relative to (ox, oz): data has `stride` numbers per instance, place() fills pos / quat / scale
function matrices(data, stride, place) {
  const n = data.length / stride, out = new Float32Array(n * 16);
  for (let i = 0; i < n; i++) {
    place(i * stride);
    m4.compose(pos, quat, scale).toArray(out, i * 16);
  }
  return out;
}

function joined(a, b) {
  if (!b.length) return a;
  const out = new Float32Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

const boxDistance = (x, z, t) => {
  const dx = Math.max(t.x0 - x, 0, x - t.x1), dz = Math.max(t.z0 - z, 0, z - t.z1);
  return Math.sqrt(dx * dx + dz * dz);
};

/** One InstancedMesh per kind of prop, refilled from the tiles near the player. */
class Props {
  constructor(scene, geo, material, capacity, range, key, { colors = false, extra = null, shadow = true, cull = false } = {}) {
    this.cull = cull; // copy only the instances in range, not whole tiles
    const mesh = this.mesh = new THREE.InstancedMesh(geo, material, capacity);
    if (colors) {
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3).fill(1), 3);
    }
    if (extra) {
      this.extra = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1);
      geo.setAttribute(extra, this.extra);
    }
    mesh.matrixAutoUpdate = false;
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    mesh.castShadow = shadow;
    mesh.count = 0;
    mesh.visible = !cull; // the near-only kinds wait until there is one, so the first frame compiles nothing for them
    culled(scene, mesh); // drawn only where seen (src/cull.js); this one is what the tiles fill
    this.capacity = capacity;
    this.range = range;
    this.key = key;
  }

  fill(tiles, x, y, z, ox, oz) {
    const mesh = this.mesh, M = mesh.instanceMatrix.array;
    mesh.position.set(ox, 0, oz);
    mesh.updateMatrix();
    mesh.matrixWorldNeedsUpdate = true;
    let count = 0;
    for (const t of tiles) {
      const set = t.props?.[this.key];
      if (!set || Math.hypot(boxDistance(x, z, t), y) >= this.range) continue;
      set.filled = true; // on screen: its seats may be offered
      if (this.cull) {
        // relative to the player, with room for the cell they can cross before the next fill
        const reach = (this.range + PROP_CELL) ** 2, ex = t.x0 - x, ez = t.z0 - z;
        for (let i = 0; i < set.m.length && count < this.capacity; i += 16) {
          const ix = set.m[i + 12] + ex, iz = set.m[i + 14] + ez;
          if (ix * ix + iz * iz > reach) continue;
          for (let k = 0; k < 16; k++) M[count * 16 + k] = set.m[i + k]; // no view: nothing allocated per instance
          M[count * 16 + 12] += t.x0 - ox;
          M[count * 16 + 14] += t.z0 - oz;
          count++;
        }
        continue;
      }
      const n = Math.min(set.m.length / 16, this.capacity - count);
      M.set(n * 16 === set.m.length ? set.m : set.m.subarray(0, n * 16), count * 16);
      const dx = t.x0 - ox, dz = t.z0 - oz;
      for (let i = count; i < count + n; i++) { M[i * 16 + 12] += dx; M[i * 16 + 14] += dz; }
      if (set.c) mesh.instanceColor.array.set(set.c.subarray(0, n * 3), count * 3);
      if (set.e) this.extra.array.set(set.e.subarray(0, n), count);
      count += n;
    }
    mesh.count = count;
    if (this.cull) mesh.visible = count > 0;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    if (this.extra) this.extra.needsUpdate = true;
  }
}

// The railings of the stations (stair handrails, platform railings), which stations.js draws from the floor up but
// the map's station boxes have only as a top bar or not at all. One collision tile for those whose middle lies in the
// square, or null. Pieces stay shorter than Collision.ray looks at, so the camera does not catch on them.
const PLATFORM_Y = 7.6, PLATFORM_IN = 1.6, RAIL_PIECE = 0.38; // as stations.js
export function stationRails(x0, z0, x1, z1) {
  const b = new ColBuilder();
  let any = false;
  const run = (ax, az, bx, bz, ya, yb, high) => {
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / RAIL_PIECE));
    for (let i = 0; i < n; i++) {
      const u = i / n, v = (i + 1) / n, px = ax + (bx - ax) * u, pz = az + (bz - az) * u, qx = ax + (bx - ax) * v, qz = az + (bz - az) * v;
      const mx = (px + qx) / 2, mz = (pz + qz) / 2;
      if (mx < x0 || mx >= x1 || mz < z0 || mz >= z1) continue;
      const lo = ya + (yb - ya) * u, hi = ya + (yb - ya) * v;
      b.wall(px, pz, qx, qz, Math.min(lo, hi), Math.max(lo, hi) + high);
      any = true;
    }
  };
  for (const st of STATIONS) {
    const walk = CROSSWALKS[`${st.name}/${st.lines[0]}`];
    if (walk) {
      const mx = (walk.ax + walk.bx) / 2, mz = (walk.az + walk.bz) / 2;
      if (mx >= x0 && mx < x1 && mz >= z0 && mz < z1) {
        const [p, q, r, t] = crosswalk(walk).map(([x, z]) => [x, PLATFORM_Y, z]);
        b.tri(...p, ...q, ...r);
        b.tri(...p, ...r, ...t);
        any = true;
      }
    }
    if (st.x < x0 - 250 || st.x > x1 + 250 || st.z < z0 - 250 || st.z > z1 + 250) continue;
    for (const pl of st.platforms) {
      for (const [fx, fz, tx, tz, w, ya, yb] of pl.flights ?? []) {
        const l = Math.hypot(tx - fx, tz - fz);
        if (l < 0.1) continue;
        const nx = -(tz - fz) / l * (w / 2 - 0.04), nz = (tx - fx) / l * (w / 2 - 0.04);
        for (const k of [-1, 1]) run(fx + nx * k, fz + nz * k, tx + nx * k, tz + nz * k, ya, yb, 1.12);
      }
      const floor = pl.floor ?? PLATFORM_Y, o = PLATFORM_IN + pl.w - 0.07, half = pl.len / 2;
      // a metres along the platform from its middle, o from the track towards it: as stations.js frameOf
      const at = (a, out = o) => {
        const t = Math.max(0, Math.min(19.999, (a + half) / pl.len * 20)), i = Math.floor(t), f = t - i, q = pl.axis;
        const dx = q[i * 2 + 2] - q[i * 2], dz = q[i * 2 + 3] - q[i * 2 + 1], l = Math.hypot(dx, dz);
        return [q[i * 2] + dx * f - dz / l * out * pl.side, q[i * 2 + 1] + dz * f + dx / l * out * pl.side];
      };
      const lift = pl.island && LIFTS[`${st.name}/${st.lines[0]}`];
      if (lift) { // its four glazed sides, a finger out from what is drawn
        const h = lift.len / 2 + 0.05, w = lift.wide / 2 + 0.05;
        const c = [[-h, -w], [h, -w], [h, w], [-h, w]].map(([da, dv]) => at(lift.a + da, PLATFORM_IN + pl.w / 2 + dv));
        c.forEach(([x, z], i) => run(x, z, ...c[(i + 1) % 4], floor, floor, 2.7));
      }
      for (const [ax, az, bx, bz, y] of pl.guards ?? []) run(ax, az, bx, bz, y, y, 1.15);
      for (const [a0, a1] of pl.rails ?? []) {
        for (let a = a0; a < a1 - 0.01; a += 3) {
          const [ax, az] = at(a), [bx, bz] = at(Math.min(a1, a + 3));
          run(ax, az, bx, bz, floor, floor, 1.15);
        }
      }
    }
  }
  return any ? b.build() : null;
}

// The seats on the platforms' benches: two to a bench, the sitter facing the track. x, z, floor, yaw.
const PLATFORM_SEATS = [];
for (const st of STATIONS) for (const pl of st.platforms) pl.benches?.forEach((a, k) => {
  const o = pl.benchAt?.[k];
  if (o === undefined) return;
  const half = pl.len / 2, t = Math.max(0, Math.min(19.999, (a + half) / pl.len * 20)), i = Math.floor(t), q = pl.axis;
  const dx = q[i * 2 + 2] - q[i * 2], dz = q[i * 2 + 3] - q[i * 2 + 1], l = Math.hypot(dx, dz), ux = dx / l, uz = dz / l;
  const x = q[i * 2] + dx * (t - i) - uz * o * pl.side, z = q[i * 2 + 1] + dz * (t - i) + ux * o * pl.side;
  // the sitter looks along (-sin yaw, -cos yaw), here (uz, -ux) * side
  const yaw = Math.atan2(-uz * pl.side, ux * pl.side);
  for (const e of [-0.45, 0.45]) PLATFORM_SEATS.push(x + ux * e, z + uz * e, pl.floor ?? PLATFORM_Y, yaw);
});
/** player.seats provider: the nearest platform bench seat within 1.4 m of pos, or false. */
export function stationSeats(pos, out) {
  let best = SEAT_REACH;
  const s = PLATFORM_SEATS;
  for (let i = 0; i < s.length; i += 4) {
    const dx = s[i] - pos.x, dz = s[i + 1] - pos.z;
    if (dx > SEAT_REACH || dx < -SEAT_REACH || dz > SEAT_REACH || dz < -SEAT_REACH || Math.abs(s[i + 2] - pos.y) > 0.6) continue;
    const d = Math.hypot(dx, dz);
    if (d < best) { best = d; out.x = s[i]; out.y = s[i + 2]; out.z = s[i + 1]; out.yaw = s[i + 3]; out.car = null; }
  }
  return best < SEAT_REACH;
}

// which segments of a region's street index belong to a raised edge, and how far along it they start
export function raisedSegments(streets, ids, edges) {
  const byStart = new Map(); // x of a segment's first point -> [az, bx, bz, hit, ..]; numbers only, no strings to build
  for (const id of ids) {
    const e = edges[id], p = e.pts;
    if (!e.lv || !e.name) continue;
    for (let i = 0, along = 0; i + 3 < p.length; i += 2) {
      let list = byStart.get(p[i]);
      if (!list) byStart.set(p[i], list = []);
      list.push(p[i + 1], p[i + 2], p[i + 3], { edge: e, s: along });
      along += Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]);
    }
  }
  if (!streets || !byStart.size) return null;
  const out = new Map(), S = streets.segs;
  for (let o = 0; o < S.length; o += 6) {
    const list = byStart.get(S[o]);
    if (!list) continue;
    for (let i = 0; i < list.length; i += 4) {
      if (list[i] === S[o + 1] && list[i + 1] === S[o + 2] && list[i + 2] === S[o + 3]) { out.set(o / 6, list[i + 3]); break; }
    }
  }
  return out;
}

export class City {
  constructor(game, materials, farShadow) {
    this.game = game;
    this.materials = materials;
    this.farShadow = farShadow;
    this.bounds = { x0: -1792, z0: -2560, x1: 1792, z1: 2560 }; // until the index is in
    this.tiles = new Map(); // "tx_tz" -> tile on screen
    this.regions = new Map(); // "rx_rz" -> road graph piece
    this.graph = {
      nx: new Float32Array(NODES).fill(GONE), nz: new Float32Array(NODES).fill(GONE), ny: new Float32Array(NODES), sig: new Uint8Array(NODES),
      offset: new Float32Array(NODES), owner: new Int32Array(NODES).fill(-1), out: Array.from({ length: NODES }, () => []),
      edges: [], nodeGen: new Uint32Array(NODES), edgeGen: new Uint32Array(NODES * 2), version: 0,
    };
    this._nodeKeys = new Map(); // position -> node id
    this._nodeKey = new Float64Array(NODES);
    this._refs = new Uint8Array(NODES);
    this._freeNodes = [];
    this._nodeTop = 0;
    this._freeEdges = [];
    this.loop = null;
    this.lLines = [];
    this.onError = null;

    this._listeners = { region: new Set(), tile: new Set() };
    this._has = null; // set of region keys with data, once the index is in
    this._ready = []; // worker results waiting to be uploaded
    this._busy = new Map(); // job key -> job, at the worker
    this._failed = new Map(); // job key -> time to try again
    this._pins = [];
    this._farAsked = false;
    this._far = [];
    this._vel = new THREE.Vector3();
    this._last = null;
    this._nextPlan = 0;
    this._time = 0;
    this._propsSig = 0;
    this._propsDirty = true;
    this._dirtyAt = 0; // since when a refill has been waiting, and for how many frames
    this._held = 0;
    this._refillAt = -Infinity;
    this._stopTile = null; // bus stop furniture as a tile of props, made again when it changes
    this._stopsChanged = false;
    this._nearTiles = [];
    this.stats = { tiles: 0, full: 0, regions: 0, pending: 0, lastMs: 0, worstMs: 0, jobMs: 0, loaded: 0, unloaded: 0 };

    const scene = game.scene;
    this.props = [
      new Props(scene, treeGeometry(), materials.tree, 24000, TREE_RANGE, 'trees', { colors: true }),
      new Props(scene, lampGeometry(), materials.lamp, 6000, LAMP_RANGE, 'lamps'),
      new Props(scene, signalGeometry(), materials.signal, 3000, SIGNAL_RANGE, 'signals', { extra: 'offset' }),
      // street furniture, near only; the lamps' material, so no pipeline of its own
      new Props(scene, meshCanGeometry(), materials.lamp, 1024, CAN_RANGE, 'cans', { shadow: false, cull: true }),
      new Props(scene, drumCanGeometry(), materials.lamp, 1024, CAN_RANGE, 'drums', { shadow: false, cull: true }),
      new Props(scene, benchGeometry(), materials.lamp, 1024, BENCH_RANGE, 'benches', { shadow: false, cull: true }),
    ];
    this.roadSigns = new RoadSigns(scene);
    this.shops = new ShopSigns(scene);
    this._stops = new Map(); // bus stop -> its furniture
    this._seats = false;
    this.signs = new StreetSigns(scene);
    this._stations = stationSigns(scene);
    this.sites = new Sites(game, materials, farShadow);
  }

  // ---------------------------------------------------------------- worker
  /** base: page URL. */
  start(base) {
    const worker = this._worker = new Worker(new URL('./city.worker.js', import.meta.url), { type: 'module' });
    worker.onerror = (e) => this.onError?.(e.message || 'worker failed');
    worker.onmessage = (e) => this._receive(e.data);
    // station stairs and subway entrances get a trash can
    const spots = STATIONS.flatMap((s) => [...s.stairs, ...(s.entrance ? [s.entrance] : [])].flatMap((p) => [p.x, p.z]));
    // the rails are laid along the lines the trains run on (tracks.js)
    const platforms = STATIONS.flatMap((s) => s.platforms.map(({ x, z, dirx, dirz, len }) => ({ x, z, dirx, dirz, len })));
    worker.postMessage({ type: 'init', base, spots, tracks: { lines: LINES.map(({ pts, y }) => ({ pts, y })), platforms } });
  }

  _receive(msg) {
    if (msg.type === 'index') {
      this.bounds = msg.bounds;
      this._has = new Set(msg.regions);
      this._nextPlan = 0;
      if (this._focusPoint) this._plan(this._focusPoint);
    } else if (msg.type === 'region') {
      this._busy.delete(`r${msg.key}`);
      this._ready.push(msg);
    } else if (msg.type === 'tile') {
      this._busy.delete(`t${msg.key}`);
      this.stats.jobMs = Math.max(this.stats.jobMs, msg.ms);
      this._ready.push(msg);
    } else if (msg.type === 'far') {
      this._far.push(...msg.chunks);
    } else if (msg.type === 'error') {
      const job = msg.job;
      if (job.type === 'init') { this.onError?.(msg.message); return; }
      console.warn('streaming job failed', msg.message);
      this.lastError = String(msg.message).split('\n')[0].slice(0, 140); // shown if a save cannot load
      const key = job.type === 'region' ? `r${job.rx}_${job.rz}` : `t${job.key}`;
      this._busy.delete(key);
      this._failed.set(key, performance.now() + 5000);
    }
    this._send();
  }

  // ---------------------------------------------------------------- what to load
  _hasRegion(rx, rz) { return this._has.has(`${rx}_${rz}`); }

  // the points that pull tiles in: the player, where they are heading, and prefetch pins
  _foci(focus) {
    const out = [{ x: focus.x, z: focus.z, full: FULL, shell: SHELL, weight: 0 }];
    const v = this._vel;
    if (Math.hypot(v.x, v.z) > 12) {
      for (const s of LOOKAHEAD) out.push({ x: focus.x + v.x * s, z: focus.z + v.z * s, full: FULL * 0.75, shell: SHELL * 0.6, weight: 100 + s * 20 });
    }
    for (const p of this._pins) out.push({ x: p.x, z: p.z, full: p.radius, shell: p.radius, weight: -200 });
    return out;
  }

  _plan(focus) {
    if (!this._has) return;
    const foci = this._foci(focus);
    const dir = this.game.camera.getWorldDirection(pos);
    // tiles wanted: key -> { lod, priority }
    const want = this._want = new Map();
    for (const f of foci) {
      const r = f.shell;
      for (let tz = Math.floor((f.z - r) / TILE); tz * TILE <= f.z + r; tz++) {
        for (let tx = Math.floor((f.x - r) / TILE); tx * TILE <= f.x + r; tx++) {
          const x0 = tx * TILE, z0 = tz * TILE, x1 = x0 + TILE, z1 = z0 + TILE;
          const d = boxDistance(f.x, f.z, { x0, z0, x1, z1 });
          if (d > f.shell || !this._hasRegion(tx >> 2, tz >> 2)) continue;
          const lod = d <= f.full ? 0 : 1;
          const cx = x0 + TILE / 2 - focus.x, cz = z0 + TILE / 2 - focus.z, l = Math.hypot(cx, cz) || 1;
          const behind = (cx * dir.x + cz * dir.z) / l < 0 ? 250 : 0;
          const priority = d + Math.hypot(x0 + TILE / 2 - f.x, z0 + TILE / 2 - f.z) * 0.05 + f.weight + behind + lod * 600;
          const key = `${tx}_${tz}`, w = want.get(key);
          if (!w) want.set(key, { key, tx, tz, lod, priority });
          else { w.lod = Math.min(w.lod, lod); w.priority = Math.min(w.priority, priority); }
        }
      }
    }
    // drop or downgrade what is far behind
    for (const tile of this.tiles.values()) {
      if (want.get(tile.key)?.lod === 0) continue;
      let d = Infinity;
      for (const f of foci) d = Math.min(d, boxDistance(f.x, f.z, tile));
      if (d > SHELL_KEEP) this._drop(tile);
      else if (tile.lod === 0 && d <= FULL_KEEP) want.delete(tile.key); // keep the detail a little longer
      else if (tile.lod === 0 && !want.has(tile.key)) want.set(tile.key, { key: tile.key, tx: tile.tx, tz: tile.tz, lod: 1, priority: 3000 + d });
    }
    // road graph regions
    const regions = this._wantRegions = new Map();
    for (const f of foci) {
      const r = f.weight < 0 ? f.full : GRAPH;
      for (let rz = Math.floor((f.z - r) / REGION); rz * REGION <= f.z + r; rz++) {
        for (let rx = Math.floor((f.x - r) / REGION); rx * REGION <= f.x + r; rx++) {
          const d = boxDistance(f.x, f.z, { x0: rx * REGION, z0: rz * REGION, x1: (rx + 1) * REGION, z1: (rz + 1) * REGION });
          if (d > r || !this._hasRegion(rx, rz)) continue;
          regions.set(`${rx}_${rz}`, { rx, rz, priority: d * 0.5 + f.weight });
        }
      }
    }
    for (const region of this.regions.values()) {
      if (regions.has(region.key)) continue;
      let d = Infinity;
      for (const f of foci) d = Math.min(d, boxDistance(f.x, f.z, region));
      if (d > GRAPH_KEEP) this._removeRegion(region);
    }
  }

  _send() {
    if (!this._want) return;
    const now = performance.now(), drawn = typeof window === 'undefined' || !!window.__game?.stats;
    while (this._busy.size < IN_FLIGHT && this._ready.length < 3) {
      let best = null, bp = Infinity;
      for (const [key, r] of this._wantRegions) {
        const id = `r${key}`;
        if (this.regions.has(key) || this._busy.has(id) || this._failed.get(id) > now || r.priority >= bp) continue;
        if (this._ready.some((m) => m.type === 'region' && m.key === key)) continue;
        bp = r.priority; best = { id, msg: { type: 'region', rx: r.rx, rz: r.rz } };
      }
      for (const w of this._want.values()) {
        const id = `t${w.key}`;
        const have = this.tiles.get(w.key);
        // tiles meshed before the first frame get their furniture afterwards, behind anything still missing
        const again = have?.lod === w.lod && have.bare && drawn;
        const priority = w.priority + (again ? 1000 : 0);
        if (priority >= bp || (have?.lod === w.lod && !again) || this._busy.has(id) || this._failed.get(id) > now) continue;
        if (this._ready.some((m) => m.type === 'tile' && m.key === w.key)) continue;
        bp = priority; best = { id, msg: { type: 'tile', key: w.key, tx: w.tx, tz: w.tz, lod: w.lod, bare: !drawn, avoid: this._shelterSpots(w.tx, w.tz) } };
      }
      if (!best) {
        // the far layer comes once the surroundings are in
        if (!this._farAsked && (this.tiles.size > 3 || (this.tiles.size && !this._busy.size))) { this._farAsked = true; this._worker.postMessage({ type: 'far' }); }
        break;
      }
      this._busy.set(best.id, best.msg);
      this._worker.postMessage(best.msg);
    }
    if (!this._farAsked && this.tiles.size >= 6) { this._farAsked = true; this._worker.postMessage({ type: 'far' }); }
  }

  // ---------------------------------------------------------------- tiles
  _mesh(data, material, ox, oz, cast) {
    const mesh = new THREE.Mesh(geometry(data), material);
    mesh.position.set(ox, 0, oz);
    mesh.updateMatrix();
    mesh.matrixWorld.copy(mesh.matrix);
    mesh.matrixAutoUpdate = false;
    mesh.receiveShadow = true;
    mesh.castShadow = cast;
    this.game.scene.add(mesh);
    return mesh;
  }

  _mask(tx, tz, on) {
    const x = tx + FAR_MASK / 2, z = tz + FAR_MASK / 2;
    if (x < 0 || z < 0 || x >= FAR_MASK || z >= FAR_MASK) return;
    this.materials.mask.image.data[z * FAR_MASK + x] = on ? 255 : 0;
    this.materials.mask.needsUpdate = true;
  }

  _addTile(key, data) {
    const want = this._want?.get(key);
    const old = this.tiles.get(key);
    if (!want || (old?.lod === data.lod && !(old.bare && !data.bare))) return; // no longer needed
    const { tx, tz, ox, oz, lod } = data;
    const tile = {
      key, tx, tz, lod, x0: ox, z0: oz, x1: ox + TILE, z1: oz + TILE,
      mesh: null, marks: null, caster: null, col: null, props: null, crossings: null, bare: lod === 0 && data.bare,
    };
    if (data.mesh.index.length) {
      tile.mesh = this._mesh(data.mesh, this.materials.city, ox, oz, true);
      tile.caster = this.farShadow.addCaster(tile.mesh.geometry, tile.mesh.matrix);
    }
    if (old) this._drop(old, true);
    this.tiles.set(key, tile);
    this._mask(tx, tz, true);
    this.stats.loaded++;
    if (lod > 0) return;
    if (data.marks.index.length) tile.marks = this._mesh(data.marks, this.materials.marks, ox, oz, false);
    tile.col = data.col;
    this.game.col.addTile(data.col);
    tile.rails = stationRails(tile.x0, tile.z0, tile.x1, tile.z1);
    if (tile.rails) this.game.col.addTile(tile.rails);
    const t = data.trees, l = data.lamps, p = data.posts;
    const colors = new Float32Array(t.length / 4 * 3);
    for (let i = 0; i < t.length / 4; i++) {
      const v = t[i * 4 + 3];
      color.setRGB(0.85 + v * 0.45, 0.9 + ((v * 7) % 1) * 0.2, 0.8 + ((v * 13) % 1) * 0.3).toArray(colors, i * 3);
    }
    tile.props = {
      trees: {
        c: colors,
        m: matrices(t, 4, (o) => {
          const s = t[o + 2];
          pos.set(t[o] - ox, 0.12, t[o + 1] - oz);
          quat.setFromAxisAngle(UP, t[o + 3] * 6.283);
          const form = t[o + 3] * 3 | 0; // three shapes from one mesh: spreading, round, upright
          const w = s * [1, 0.9, 0.74][form], h = s * [0.84, 1, 1.22][form] * (0.92 + ((t[o + 3] * 31) % 1) * 0.16);
          scale.set(w, h, w);
        }),
      },
      // on the pavement, and on the decks (x, z, yaw, height)
      lamps: { m: joined(
        matrices(l, 3, (o) => { pos.set(l[o] - ox, 0.12, l[o + 1] - oz); quat.setFromAxisAngle(UP, l[o + 2]); scale.set(1, 1, 1); }),
        matrices(data.deckLamps, 4, (o) => { const d = data.deckLamps; pos.set(d[o] - ox, d[o + 3], d[o + 1] - oz); quat.setFromAxisAngle(UP, d[o + 2]); scale.set(1, 1, 1); })) },
      signals: {
        e: Float32Array.from({ length: p.length / 4 }, (_, i) => p[i * 4 + 3]),
        m: matrices(p, 4, (o) => { pos.set(p[o] - ox, data.postY[o / 4], p[o + 1] - oz); quat.setFromAxisAngle(UP, p[o + 2]); scale.set(1, 1, 1); }),
      },
    };
    if (data.signs) this.signs.add(key, data.signs);
    if (data.road.length) this.roadSigns.add(key, data.road);
    this.shops.add(key, data.shops);
    const cans = data.cans, b = data.benches;
    const canSet = (kind) => {
      const at = [];
      for (let i = 0; i < cans.length; i += 3) if (cans[i + 2] === kind) at.push(cans[i], cans[i + 1]);
      return { m: matrices(at, 2, (o) => { pos.set(at[o] - ox, 0.12, at[o + 1] - oz); quat.identity(); scale.set(1, 1, 1); }) };
    };
    Object.assign(tile.props, {
      cans: canSet(1),
      drums: canSet(0),
      benches: { m: matrices(b, 3, (o) => { pos.set(b[o] - ox, 0.12, b[o + 1] - oz); quat.setFromAxisAngle(UP, b[o + 2]); scale.set(1, 1, 1); }) },
    });
    tile.benches = b;
    tile.crossings = data.crossings;
    this._propsDirty = true;
    this._emit('tile', this._tileEvent('add', tile));
  }

  // remove a tile from the screen; replaced: a new version has taken its place
  _drop(tile, replaced) {
    if (tile.lod === 0) this._emit('tile', this._tileEvent('remove', tile));
    for (const mesh of [tile.mesh, tile.marks]) {
      if (!mesh) continue;
      this.game.scene.remove(mesh);
      // the renderer keeps a render object (and with it the mesh and its arrays) for every mesh it has drawn,
      // listed on the shared material; only this event on the mesh itself lets it go
      mesh.dispatchEvent({ type: 'dispose' });
      mesh.geometry.dispose();
    }
    if (tile.caster) this.farShadow.removeCaster(tile.caster);
    if (tile.col) this.game.col.removeTile(tile.col);
    if (tile.rails) this.game.col.removeTile(tile.rails);
    if (tile.lod === 0) { this.signs.remove(tile.key); this.roadSigns.remove(tile.key); this.shops.remove(tile.key); this._propsDirty = true; }
    if (!replaced) {
      this.tiles.delete(tile.key);
      this._mask(tile.tx, tile.tz, false);
      this.stats.unloaded++;
    }
  }

  _tileEvent(type, t) {
    return { type, key: t.key, tx: t.tx, tz: t.tz, x0: t.x0, z0: t.z0, x1: t.x1, z1: t.z1, crossings: t.crossings };
  }

  // ---------------------------------------------------------------- road graph
  _addRegion(key, d) {
    if (this.regions.has(key) || !this._wantRegions?.has(key)) return;
    const g = this.graph, n = d.nx.length;
    const ids = new Int32Array(n), created = [];
    for (let i = 0; i < n; i++) {
      // regions share the nodes on their border: same position, same node
      const k = (Math.round(d.nx[i] * 10) + 1e6) * 4e6 + Math.round(d.nz[i] * 10) + 1e6;
      let id = this._nodeKeys.get(k);
      if (id === undefined) {
        id = this._freeNodes.length ? this._freeNodes.pop() : this._nodeTop++;
        if (id >= NODES) { console.error('road graph is full'); this._nodeTop = NODES; return; }
        this._nodeKeys.set(k, id);
        this._nodeKey[id] = k;
        g.ny[id] = d.ny[i];
        g.nx[id] = d.nx[i]; g.nz[id] = d.nz[i]; g.sig[id] = d.sig[i]; g.offset[id] = d.offset[i]; g.owner[id] = d.owner[i];
        created.push(id);
      }
      if (d.ny[i] > g.ny[id]) g.ny[id] = d.ny[i];
      this._refs[id]++;
      ids[i] = id;
    }
    const count = d.edgeName.length, edges = new Int32Array(count);
    for (let k = 0; k < count; k++) {
      const id = this._freeEdges.length ? this._freeEdges.pop() : g.edges.length;
      const o = k * 6, I = d.info;
      const a = ids[I[o]], b = ids[I[o + 1]], oneway = I[o + 3];
      g.edges[id] = {
        a, b, cls: I[o + 2], oneway, w: I[o + 4], len: I[o + 5], lanes: d.lanes[k], pts: d.pts.subarray(d.start[k], d.start[k + 1]),
        name: d.edgeName[k] < 0 ? null : d.names[d.edgeName[k]], gen: g.edgeGen[id],
        lv: d.lvStart[k + 1] > d.lvStart[k] ? d.lv.subarray(d.lvStart[k], d.lvStart[k + 1]) : null,
      };
      g.out[a].push(id * 2);
      if (!oneway) g.out[b].push(id * 2 + 1);
      edges[k] = id;
    }
    const [rx, rz] = key.split('_').map(Number);
    const region = {
      key, rx, rz, x0: rx * REGION, z0: rz * REGION, x1: (rx + 1) * REGION, z1: (rz + 1) * REGION,
      ids, edges, streets: d.streets, names: d.names, lLines: d.lLines,
      raised: raisedSegments(d.streets, edges, g.edges),
    };
    this.regions.set(key, region);
    this.lLines.push(...d.lLines);
    g.version++;
    this._emit('region', this._regionEvent('add', region, Int32Array.from(created), edges));
  }

  _removeRegion(region) {
    const g = this.graph;
    const freed = Int32Array.from([...region.ids].filter((id) => this._refs[id] === 1));
    this._emit('region', this._regionEvent('remove', region, freed, region.edges)); // still readable
    for (const id of region.edges) {
      const e = g.edges[id];
      for (const [node, half] of [[e.a, id * 2], [e.b, id * 2 + 1]]) {
        const i = g.out[node].indexOf(half);
        if (i >= 0) g.out[node].splice(i, 1);
      }
      g.edges[id] = null;
      g.edgeGen[id]++;
      this._freeEdges.push(id);
    }
    for (const id of region.ids) {
      if (--this._refs[id]) continue;
      this._nodeKeys.delete(this._nodeKey[id]);
      g.nx[id] = g.nz[id] = GONE;
      g.ny[id] = 0;
      g.sig[id] = 0;
      g.owner[id] = -1;
      g.out[id].length = 0;
      g.nodeGen[id]++;
      this._freeNodes.push(id);
    }
    for (const l of region.lLines) {
      const i = this.lLines.indexOf(l);
      if (i >= 0) this.lLines.splice(i, 1);
    }
    this.regions.delete(region.key);
    g.version++;
  }

  _regionEvent(type, r, nodes, edges) {
    return { type, key: r.key, rx: r.rx, rz: r.rz, x0: r.x0, z0: r.z0, x1: r.x1, z1: r.z1, nodes, edges };
  }

  // ---------------------------------------------------------------- public
  on(type, fn) {
    this._listeners[type].add(fn);
    if (type === 'region') {
      const seen = new Set();
      for (const r of this.regions.values()) {
        const nodes = r.ids.filter((id) => !seen.has(id) && seen.add(id));
        this._call(fn, this._regionEvent('add', r, nodes, r.edges));
      }
    } else for (const t of this.tiles.values()) if (t.lod === 0) this._call(fn, this._tileEvent('add', t));
    return () => this._listeners[type].delete(fn);
  }

  _emit(type, event) { for (const fn of this._listeners[type]) this._call(fn, event); }

  _call(fn, event) {
    try { fn(event); } catch (err) { console.error(`city ${event.type} listener failed`, err); }
  }

  /** Inside the city: within bounds and in a region that has data. False until the map index is in. */
  playable(x, z) {
    const b = this.bounds;
    return !!this._has && x >= b.x0 && x <= b.x1 && z >= b.z0 && z <= b.z1 && this._hasRegion(Math.floor(x / REGION), Math.floor(z / REGION));
  }

  /** Collision for this spot is in (or there is nothing to load there). */
  ready(x, z) {
    if (!this._has) return false;
    const tx = Math.floor(x / TILE), tz = Math.floor(z / TILE);
    if (!this._hasRegion(tx >> 2, tz >> 2)) return true;
    return this.tiles.get(`${tx}_${tz}`)?.lod === 0;
  }

  /** Load around a spot; resolves when its ground and road graph are there. */
  prefetch(x, z, radius = 200) {
    return new Promise((resolve) => {
      this._pins.push({ x, z, radius, resolve, until: Infinity });
      this._nextPlan = 0;
    });
  }

  _checkPins(now) {
    for (let i = this._pins.length - 1; i >= 0; i--) {
      const p = this._pins[i];
      if (p.until < now) { this._pins.splice(i, 1); continue; }
      if (!p.resolve || !this._has) continue;
      let ok = true;
      const r = p.radius;
      for (let tz = Math.floor((p.z - r) / TILE); ok && tz * TILE <= p.z + r; tz++) {
        for (let tx = Math.floor((p.x - r) / TILE); ok && tx * TILE <= p.x + r; tx++) {
          if (!this._hasRegion(tx >> 2, tz >> 2)) continue;
          ok = this.tiles.get(`${tx}_${tz}`)?.lod === 0 && this.regions.has(`${tx >> 2}_${tz >> 2}`);
        }
      }
      if (!ok) continue;
      p.resolve();
      p.resolve = null;
      p.until = now + 15000; // time for the player to get there before it is let go
    }
  }

  // name of the nearest named road within about 20 m, or null
  // with a height y, a road on that level (within 3 m) is preferred to one above or below it
  streetAt(x, z, y) {
    let best = 120, name = null;
    for (const region of this.regions.values()) {
      const s = region.streets;
      if (!s) continue;
      const cx = Math.floor((x - s.x0) / s.cell), cz = Math.floor((z - s.z0) / s.cell);
      if (cx < 0 || cz < 0 || cx >= s.nx || cz >= s.nz) continue;
      const c = cz * s.nx + cx, S = s.segs;
      for (let i = s.start[c], end = s.start[c + 1]; i < end; i++) {
        const o = s.items[i] * 6;
        const ax = S[o], az = S[o + 1], dx = S[o + 2] - ax, dz = S[o + 3] - az;
        const l2 = dx * dx + dz * dz;
        let t = l2 > 0 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = x - ax - dx * t, ez = z - az - dz * t, far = Math.sqrt(ex * ex + ez * ez);
        // distance from the kerb, so a wide avenue beats the alley beside it
        let d = Math.max(0, far - S[o + 4]) + far * 0.02;
        if (!(d < 20)) continue;
        if (y !== undefined) {
          const up = region.raised?.get(s.items[i]);
          if (Math.abs((up ? heightAt(up.edge, up.s + t * Math.sqrt(l2)) : 0) - y) > 3) d += 100;
        }
        if (d < best) { best = d; name = region.names[S[o + 5]]; }
      }
    }
    return name;
  }

  // 0 green, 1 yellow, 2 red for traffic travelling along (dirx, dirz) into the node
  signal(node, dirx, dirz) {
    const axis = Math.abs(dirx) > Math.abs(dirz) ? 1 : 0;
    const t = (this.game.time + this.graph.offset[node] + axis * 15) % SIGNAL_CYCLE;
    return t < 12 ? 0 : t < 15 ? 1 : 2;
  }

  // ---------------------------------------------------------------- per frame
  /** focus: the point the world is loaded around. budget: ms of uploads this frame may take. */
  update(focus, budget = BUDGET) {
    const now = performance.now();
    const dt = Math.min(0.5, (now - this._time) / 1000);
    this._time = now;
    if (this._last && dt > 0) {
      const dx = focus.x - this._last.x, dz = focus.z - this._last.z;
      if (Math.hypot(dx, dz) > 150) this._vel.set(0, 0, 0); // a teleport, not travel
      else {
        const k = 1 - Math.exp(-dt * 3);
        this._vel.x += (dx / dt - this._vel.x) * k;
        this._vel.z += (dz / dt - this._vel.z) * k;
      }
    } else this._last = new THREE.Vector3();
    this._last.copy(focus);
    this._focusPoint = this._last;

    this._checkPins(now);
    if (now >= this._nextPlan && this._has) {
      this._nextPlan = now + 200;
      this._plan(focus);
    }
    // uploads: a little each frame
    let work = false;
    while (this._ready.length && (!work || performance.now() - now < budget)) {
      const msg = this._ready.shift();
      if (msg.type === 'region') this._addRegion(msg.key, msg.data);
      else this._addTile(msg.key, msg.data);
      work = true;
      // one full tile a frame while playing: the GPU pays for the upload too
      if (budget <= BUDGET && msg.data?.lod === 0) break;
    }
    if (!work && this._far.length) {
      const c = this._far.shift();
      if (c.mesh.index.length) this._mesh(c.mesh, this.materials.farLayer, c.ox, c.oz, false);
      work = true;
    }
    this._send();

    const p = this.game.camera.position;
    this._showDetail(p, !work, now);
    this.sites.update(focus, p);
    this.signs.update(p);
    this.roadSigns.update(p);
    this.shops.update(p);
    this._stations(p);
    this._busFurniture(focus);
    if (!this._seats && this.game.player?.seats) {
      this._seats = true;
      this.game.player.seats.add((at, out) => this.seatAt(at, out));
      this.game.player.seats.add(stationSeats);
    }

    const s = this.stats;
    s.tiles = this.tiles.size;
    s.regions = this.regions.size;
    s.pending = this._busy.size + this._ready.length;
    s.lastMs = performance.now() - now;
    if (s.lastMs > s.worstMs) s.worstMs = s.lastMs;
  }

  // flat x, z along the bus shelters and their signs (-1.7 to +2.55 m from where each stands) in tile (tx, tz)
  _shelterSpots(tx, tz) {
    const out = [];
    for (const r of this.game.traffic?.buses?.routes ?? []) {
      for (const s of r.stops ?? []) {
        const p = s.placed;
        if (!p || Math.floor(p.x / TILE) !== tx || Math.floor(p.z / TILE) !== tz) continue;
        for (const d of [-1.3, -0.4, 0.5, 1.4, 2.3]) out.push(p.x + s.hx * d, p.z + s.hz * d);
      }
    }
    return out;
  }

  // a trash can at every bus shelter and the seats of its bench, once it stands and its pavement is loaded
  _busFurniture(focus) {
    const routes = this.game.traffic?.buses?.routes;
    if (!routes?.length) return;
    const col = this.game.col;
    // one route a frame is plenty
    const r = routes[this._busTurn = ((this._busTurn ?? -1) + 1) % routes.length];
    for (let k = 0; k < (r.stops?.length || 0); k++) {
      const s = r.stops[k], p = s.placed; // where LIFE stood the shelter
      if (!p) continue;
      const key = `${Math.round(p.x)},${Math.round(p.z)}`;
      const near = Math.hypot(p.x - focus.x, p.z - focus.z) < BENCH_RANGE;
      const old = this._stops.get(key);
      if (!near) {
        if (old) { col.removeTile(old.col); this._stops.delete(key); this._propsDirty = this._stopsChanged = true; }
        continue;
      }
      if (old || !this.ready(p.x, p.z)) continue;
      // pavement, not roadway (y 0), with room, and clear of the shelter and its sign (-1.7 to +2.55 m)
      const free = (x, z) => Math.abs(col.floor(x, z, 0.5) - 0.12) < 0.02 && !col.push({ x, z }, 0.4, 0.3, 1.5);
      const at = (d) => ({ d, x: p.x + s.hx * d, z: p.z + s.hz * d });
      const can = [3.4, -2.6, 4.4, -3.4].map(at).find((q) => free(q.x, q.z));
      // the shelter's own bench, facing the road, which is to the left of travel
      const bx = p.x + s.hz * BENCH_X, bz = p.z - s.hx * BENCH_X, yaw = Math.atan2(-s.hz, s.hx);
      const solid = new ColBuilder();
      if (can) solid.post(can.x, can.z, 0.22, 1.1);
      for (const e of [-0.9, 0, 0.9]) solid.post(bx + s.hx * e, bz + s.hz * e, 0.18, p.y + 0.4);
      const set = { col: solid.build(), can, seat: Float32Array.of(bx, bz, yaw), y: p.y };
      col.addTile(set.col);
      this._stops.set(key, set);
      this._propsDirty = this._stopsChanged = true;
    }
  }

  // the stop furniture as one more "tile" for the props
  _stopProps(x, z) {
    const ox = Math.floor(x / TILE) * TILE, oz = Math.floor(z / TILE) * TILE;
    const made = this._stopTile, bin = x > -1500 && x < 900 && z > -2000 && z < 2600 ? 'cans' : 'drums';
    if (made && !this._stopsChanged && made.x0 === ox && made.z0 === oz && made.props[bin]) return made;
    this._stopsChanged = false;
    const cans = [];
    for (const s of this._stops.values()) if (s.can) cans.push(s.can.x, s.can.z);
    const place = (list, stride) => ({ m: matrices(list, stride, (o) => {
      pos.set(list[o] - ox, 0.12, list[o + 1] - oz);
      quat.identity();
      scale.set(1, 1, 1);
    }) });
    return this._stopTile = { x0: ox, z0: oz, x1: ox + TILE, z1: oz + TILE, lod: 0, props: { [bin]: place(cans, 2), benches: place([], 3) } };
  }

  /**
   * The nearest free bench seat within 1.4 m of pos (player.seats): out gets x, z, y (the ground under the
   * seat, as player.sit takes it), yaw and car = null. Returns false if there is none.
   */
  seatAt(pos, out) {
    let best = SEAT_REACH;
    const look = (b, y = 0.12) => {
      for (let i = 0; i < b.length; i += 3) {
        const dx = b[i] - pos.x, dz = b[i + 1] - pos.z;
        if (Math.abs(dx) > 3 || Math.abs(dz) > 3) continue;
        const c = Math.cos(b[i + 2]), s = Math.sin(b[i + 2]);
        for (const k of [-0.45, 0.45]) {
          const x = b[i] + c * k, z = b[i + 1] - s * k, d = Math.hypot(x - pos.x, z - pos.z);
          if (d < best && Math.abs(pos.y - y) < 1) { best = d; out.x = x; out.y = y; out.z = z; out.yaw = b[i + 2]; out.car = null; }
        }
      }
    };
    // only benches that have been drawn
    for (const t of this.tiles.values()) if (t.props?.benches.filled && boxDistance(pos.x, pos.z, t) < 3) look(t.benches);
    for (const s of this._stops.values()) look(s.seat, s.y);
    return best < SEAT_REACH;
  }

  // markings per tile; props are refilled when the set of tiles in range changes
  _showDetail(p, idle, now) {
    let sig = 0, full = 0;
    for (const t of this.tiles.values()) {
      if (t.lod !== 0) continue;
      full++;
      const d = Math.hypot(boxDistance(p.x, p.z, t), p.y);
      if (t.marks) t.marks.visible = d < MARKS_RANGE;
      const rings = (d < LAMP_RANGE) + (d < TREE_RANGE) + (d < SIGNAL_RANGE) + (d < CAN_RANGE) * 4 + (d < BENCH_RANGE) * 8;
      sig = (Math.imul(sig, 31) + Math.imul(t.tx, 73856093) + Math.imul(t.tz, 19349663) + rings) | 0;
    }
    this.stats.full = full;
    const cx = (Math.floor(p.x / PROP_CELL) + 0.5) * PROP_CELL, cz = (Math.floor(p.z / PROP_CELL) + 0.5) * PROP_CELL;
    sig = (Math.imul(sig, 31) + cx * 7 + cz * 13) | 0;
    if (sig !== this._propsSig) { this._propsSig = sig; this._propsDirty = true; }
    if (!this._propsDirty) return;
    if (!this._dirtyAt) this._dirtyAt = now;
    // rather not in the same frame as an upload, but not for long: tiles can arrive on every frame
    if (!idle && this.stats.loaded > 4 && ++this._held < HOLD_FRAMES && now - this._dirtyAt < HOLD_MS) return;
    if (now - this._refillAt < REFILL_GAP) return;
    this._propsDirty = false;
    this._dirtyAt = this._held = 0;
    this._refillAt = now;
    const near = this._nearTiles;
    near.length = 0;
    for (const t of this.tiles.values()) if (t.lod === 0) near.push(t);
    if (this._stops.size) near.push(this._stopProps(p.x, p.z));
    for (const props of this.props) props.fill(near, p.x, p.y, p.z, cx, cz);
    for (const s of this._stops.values()) s.drawn = true;
  }
}
