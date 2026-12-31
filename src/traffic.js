// Street traffic. Cars (and the CTA buses that bus.js adds) drive the road graph: right-hand lanes, Bezier turns,
// signals, junction reservations and path look-ahead. No allocation per frame.
// The graph streams in and out by region (city.on), so everything indexed by node or edge id is kept in step here.
import { stopSigns } from './stops.js';
import { heightAt, under } from './regions.js';
import { InstancedMesh, DynamicDrawUsage, InstancedBufferAttribute, Vector3, Color } from 'three/webgpu';
import * as body from './body.js';
import { Buses, instanced } from './bus.js';
import { culled } from './cull.js';
import { parking, lanesPerWay } from './lanes.js';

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

/** Writes the transform of a road vehicle: as putMatrix, tipped by `slope` (rise per metre towards (hx,hz), the model's +Z). */
export function putSloped(a, i, x, y, z, hx, hz, slope) {
  putMatrix(a, i, x, y, z, hx, hz);
  if (!slope) return;
  const o = i * 16, k = 1 / Math.sqrt(1 + slope * slope);
  a[o + 4] = -hx * slope * k; a[o + 5] = k; a[o + 6] = -hz * slope * k;
  a[o + 8] = hx * k; a[o + 9] = slope * k; a[o + 10] = hz * k;
}

// The road surface s metres along an edge. Every height LIFE uses comes through here (tests stand in for it).
// the lower streets are quieter, and from above their cars are not seen: few of the city's cars may be down there then
const LOWER_SHARE = 0.3, LOWER_CAP = 14, DOWN = -2;
export const level = { at: heightAt };
/** Vehicles and people further apart in height than this are on different levels and ignore each other. */
export const APART = 3;

/** Chains a handler onto game.interact, which vehicles.js calls when F is pressed on foot. */
export function addInteract(game, fn) {
  const prev = game.interact;
  game.interact = player => !!fn(player) || !!prev?.(player);
}

/** The clock LIFE's time slicing goes by; tests of behaviour freeze it so that a run does not depend on the machine. */
export const clock = { now: () => performance.now() };

/**
 * LIFE work too big for one frame (graph repairs, route finding, searches for a spot): generators run in order,
 * a slice of `budget` ms per frame. Whatever they hold must stay safe to read while they wait.
 */
export class Jobs {
  constructor(budget = 0.8) { this.budget = budget; this.list = []; }
  add(job) { this.list.push(job); return job; }
  get idle() { return !this.list.length; }
  run(ms = this.budget) {
    const end = clock.now() + ms;
    while (this.list.length) {
      let done = true;
      try { done = this.list[0].next().done; } catch (err) { console.error('job failed', err); }
      if (done) this.list.shift();
      if (clock.now() >= end) return;
    }
  }
  flush() { this.run(Infinity); }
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
const PAINT = [0xc8382f, 0xe8e4da, 0x2b2e33, 0x3763a6, 0xb9bec4, 0x2f7a5a, 0x7a2d3a, 0x59626e, 0xeae7df, 0x1d1f23];
const TAXI_PAINT = 0xf2c230;                             // taxis only
const KINDS = body.CAR_KINDS;                            // sedan, suv, compact, sports, taxi
const MIX = [35, 35, 17, 5], SUV = 1, SPORTS = 3, TAXI = 4;
const LONGEST = Math.max(...KINDS.map(k => k.length)) / 2;

/** The car type that u in [0, 1) stands for at (x, z): taxis are 13% of the cars downtown and 4% far out, about 8% in all. */
export function kindOf(u, x, z) {
  const out = Math.max(0, Math.min(1, (Math.hypot(x + 150, z - 700) - 1200) / 3000));
  const taxi = 0.13 - 0.09 * out;
  if (u < taxi) return TAXI;
  let v = (u - taxi) / (1 - taxi) * (MIX[0] + MIX[1] + MIX[2] + MIX[3]);
  for (let k = 0; k < 3; k++) if ((v -= MIX[k]) < 0) return k;
  return SPORTS;
}
/** Sets the size of car c by its type; `dw` is how much wider than a sedan each side is, which the clearances allow for. */
function shape(c, kind) {
  c.kind = kind; c.half = KINDS[kind].length / 2; c.dw = (KINDS[kind].width - KINDS[0].width) / 2;
}
const BEZ = 8;
// by class: motorway, trunk, primary, secondary, tertiary, residential, unclassified, living_street (and alleys)
const BUSY = [1, 1, 1, 0.85, 0.55, 0.16, 0.12, 0.04];     // share of traffic a metre of lane attracts
const TURN = [2, 2, 2, 2, 1.3, 0.45, 0.35, 0.1];          // preference at a junction
const postKey = (x, z) => (Math.floor(x / 8) + 8192) * 16384 + Math.floor(z / 8) + 8192;
const SQUEEZE = 0.9;                                     // a parked car whose axis is at least this far off the path can be passed
const PER_SUPPLY = 1.4;                                   // cars per weighted 100 lane-metres within 300 m
const PARKED = 520, PARK_R = 240;

export const nodeKey = (x, z) => (Math.round(x * 10) + 4e6) * 1e7 + Math.round(z * 10) + 4e6;
/** True where the ground is loaded (or there is nothing to load). */
export const ready = (game, x, z) => game.city.ready?.(x, z) ?? true;
/** Residential streets have cars parked along both kerbs. */

function makeCar() {
  return {
    active: false, stuck: 0, type: 0, kind: 0, dw: 0, knocked: false, half: 2.3, d: 0, lane: 0, s: 0, next: -1, nlane: 0, conn: 0, u: 0, clen: 1,
    p: new Float32Array(10), x: 0, z: 0, hx: 0, hz: 1, v: 0, a: 0, vx: 0, vz: 0, spin: 0, age: 0, pace: 1, color: 0,
    y: 0, slope: 0, gap: 1e3, waited: 0, blocker: -1, turnV: 20, turnDot: 1, turnSide: 0, honkT: 0, dwell: 0,
    route: null, ri: 0, stops: null, atLight: 0, passed: -1, halt: 0, held: 0, holds: null, leaving: null, // (the last three: crossings.js)
    claim: [], odo: 0, claimAt: 0, claimLane: 0, why: 0, retry: 0, side: 0, sideTo: 0, keep: 0, again: 0, claimFrom: -1, claimTo: -1, // way through junctions that is this car's alone: x, z, odometer, height, ...
    plan: [],                                      // the roads chosen beyond this one
  };
}

export class Traffic {
  constructor(game) {
    this.game = game;
    const g = this.graph = game.city.graph;
    this.paths = new Map();
    this.jobs = game.jobs ??= new Jobs();
    this.E = [];                     // edge objects taken in, by id: an id is only trusted while the graph holds the same object
    this._pt = { x: 0, y: 0, z: 0, tx: 1, tz: 0 };
    this._pt2 = { x: 0, y: 0, z: 0, tx: 1, tz: 0 };
    this._v = new Vector3(); this._push = new Vector3();
    this._color = new Color();
    this._rand = 12345;
    const cap = g.nx.length;
    this.deg = new Uint8Array(cap);
    this.trim = new Float32Array(cap);
    this.good = new Uint8Array(1 << 15);
    this.cells = new Map();          // 128 m cell -> { list: edge ids, supply }
    this.edgeCell = new Map();       // edge id -> [cell key, supply]
    this.filling = 0;                // tries left to fill the streets at once (start, teleport)
    this.below = 0; this.above = true; // cars on the lower streets; the player is not down there
    this.nodeAt = new Map();         // position -> node id, so stored routes can be found again
    this.incident = Array.from({ length: cap }, () => []); // node -> edges (graph.out lists only the ways out)
    this.marks = new Map();          // 64 m cell -> painted crossings (from the loaded full-detail tiles)
    this.tileMarks = new Map();
    this.lines = new Map();          // directed edge -> painted stop line
    this.backs = new Map();          // lane of a directed edge -> how far short of its end to wait
    this.depth = new Map();
    this.version = 0;
    this.target = CARS;
    this._seen = new Int32Array(16);
    this._way = [];
    this.posts = new Map();          // 8 m cell -> [x, z, ...] of the elevated's columns that stand in the streets
    this.tilePosts = new Map();
    this.load = new Map();           // directed edge -> metres of it taken up by cars on it or turning into it
    this._first = { id: -1, way: [] };  // who has been kept waiting longest by others' ways, and the way it wants
    this._p = new Float32Array(10);
    this.signs = stopSigns(this.graph);   // the same rules the signs are put up by
    this.parked = new Parked(this);
    this.buses = new Buses(game, this);
    const nb = this.buses.count;
    this.cars = [];
    for (let i = 0; i < CARS + nb; i++) this.cars.push(makeCar());
    this.total = this.cars.length;
    this.hash = new Hash(12, this.total + 64);
    this.statics = [];
    for (let i = 0; i < 64; i++) this.statics.push({ x: 0, y: 0, z: 0, hx: 0, hz: 1, half: 2.3, dw: 0, kind: 0, v: 0 });
    this.nStatic = 0;
    this.last = null;
    this.fill = true;
    this.hitCool = 0;
    this.frame = 0;
    this._mesh();
    this.buses.attach(this.cars, CARS);
    game.city.on('region', ev => this._region(ev));
    game.city.on('tile', ev => this._tile(ev));
    this.jobs.flush(); // what is loaded at start is taken in at once
  }

  rand() { this._rand = (this._rand * 16807) % 2147483647; return (this._rand - 1) / 2147483646; }

  _mesh() {
    const geo = body.fleetGeometry();
    this.tint = new InstancedBufferAttribute(new Float32Array(CARS * 4).fill(1), 4); // paint, and the type in w
    geo.setAttribute('tint', this.tint);
    const m = this.mesh = new InstancedMesh(geo, body.fleetMaterial(), CARS);
    m.instanceMatrix.setUsage(DynamicDrawUsage);
    m.instanceMatrix.array.fill(0);
    m.frustumCulled = false; m.castShadow = true; m.receiveShadow = true;
    culled(this.game.scene, m);
  }

  // ---------- graph ----------
  /** Edge i has been taken in and is still the same road. */
  known(i) { const e = this.E[i]; return !!e && e === this.graph.edges[i]; }

  // The event itself only drops what would be dangerous to keep; the rest is queued. The arrays are copied now
  // because the graph forgets removed edges and nodes as soon as we return.
  _region(ev) {
    const g = this.graph, edges = new Int32Array(ev.edges), nodes = new Int32Array(ev.nodes);
    const objects = new Array(edges.length);
    for (let i = 0; i < edges.length; i++) objects[i] = g.edges[edges[i]];
    if (ev.type === 'add') { this.jobs.add(this._addJob(edges, objects, nodes)); return; }
    const gone = new Set(edges), freed = new Set(nodes);
    const keys = new Float64Array(nodes.length);
    for (let i = 0; i < nodes.length; i++) keys[i] = nodeKey(g.nx[nodes[i]], g.nz[nodes[i]]);
    this.buses.drop(gone);
    for (let i = 0; i < CARS; i++) {
      const c = this.cars[i];
      if (c.active && (gone.has(c.d >> 1) || (c.next >= 0 && gone.has(c.next >> 1)) || (c.claim.length && (gone.has(c.claimFrom >> 1) || gone.has(c.claimTo >> 1))))) this.free(c, i);
    }
    this.jobs.add(this._removeJob(edges, objects, nodes, keys));
  }

  *_addJob(edges, objects, nodes) {
    const g = this.graph, dirty = new Set();
    let k = 0;
    for (const n of nodes) {
      if (g.out[n].length) this.nodeAt.set(nodeKey(g.nx[n], g.nz[n]), n);
      if ((++k & 127) === 0) yield;
    }
    for (let j = 0; j < edges.length; j++) {
      const i = edges[j], e = objects[j];
      if (!e || g.edges[i] !== e) continue; // gone again already
      this._forget(i);
      this.E[i] = e;
      this.good[i * 2] = this.good[i * 2 + 1] = 0;
      dirty.add(e.a); dirty.add(e.b);
      this.nodeAt.set(nodeKey(g.nx[e.a], g.nz[e.a]), e.a); this.nodeAt.set(nodeKey(g.nx[e.b], g.nz[e.b]), e.b);
      this.incident[e.a].push(i); this.incident[e.b].push(i);
      if (e.len >= 14) {
        const p = e.pts, m = (p.length >> 2) << 1, key = cellKey(p[m], p[m + 1]);
        let cell = this.cells.get(key);
        if (!cell) this.cells.set(key, cell = { list: [], supply: 0 });
        const supply = Math.min(e.len, 400) * (e.oneway ? this.lanes(i * 2) : this.lanes(i * 2) + this.lanes(i * 2 + 1)) * BUSY[e.cls] / 100 * (under(e) ? LOWER_SHARE : 1);
        cell.list.push(i); cell.supply += supply;
        this.edgeCell.set(i, [key, supply]);
      }
      if ((j & 31) === 31) yield;
    }
    yield* this._repair(dirty);
    this.version++;
  }

  *_removeJob(edges, objects, nodes, keys) {
    const dirty = new Set();
    for (let j = 0; j < edges.length; j++) {
      const i = edges[j], e = objects[j];
      if (!e || this.E[i] !== e) continue; // never taken in
      this._forget(i);
      this.E[i] = null;
      this.good[i * 2] = this.good[i * 2 + 1] = 0;
      for (const n of [e.a, e.b]) {
        dirty.add(n);
        const list = this.incident[n], k = list.indexOf(i);
        if (k >= 0) list.splice(k, 1);
      }
      const at = this.edgeCell.get(i);
      if (at) {
        const cell = this.cells.get(at[0]);
        cell.list.splice(cell.list.indexOf(i), 1); cell.supply -= at[1];
        if (!cell.list.length) this.cells.delete(at[0]);
        this.edgeCell.delete(i);
      }
      if ((j & 31) === 31) yield;
    }
    for (let j = 0; j < nodes.length; j++) {
      const n = nodes[j];
      if (this.nodeAt.get(keys[j]) === n) this.nodeAt.delete(keys[j]);
      if ((j & 127) === 127) yield;
    }
    yield* this._repair(dirty);
    this.version++;
  }

  /** Drops everything cached for edge i. */
  _forget(i) {
    for (let k = i * 4; k < i * 4 + 4; k++) this.paths.delete(k);
    this.lines.delete(i * 2); this.lines.delete(i * 2 + 1);
    for (let k = i * 4; k < i * 4 + 4; k++) this.backs.delete(k);
    this.depth.delete(i * 2); this.depth.delete(i * 2 + 1);
    this.parked.drop(i);
    if (i * 2 + 2 > this.good.length) { const n = new Uint8Array(this.good.length * 2 + i * 2); n.set(this.good); this.good = n; }
  }

  /** Junction trims and dead-end pruning around the nodes that gained or lost edges. */
  *_repair(dirty) {
    const g = this.graph, back = [], check = [];
    let k = 0;
    for (const n of dirty) {
      const list = this.incident[n];
      let w = 0, count = 0;
      for (const i of list) if (this.known(i)) { w = Math.max(w, g.edges[i].w); count++; }
      const trim = count < 2 ? 0 : count === 2 ? 1.5 : w * 0.5 + 2;
      this.deg[n] = count;
      this.trim[n] = trim;
      for (const i of list) { this._forget(i); back.push(i * 2, i * 2 + 1); }
      if ((++k & 31) === 0) yield;
    }
    // the directed edges that end at node n
    const into = (n, to) => {
      for (const i of this.incident[n]) {
        if (!this.known(i)) continue;
        if (g.edges[i].b === n) to.push(i * 2);
        if (g.edges[i].a === n) to.push(i * 2 + 1);
      }
    };
    // revive everything that may have gained a way out, then prune what still has none
    while (back.length) {
      const d = back.pop();
      if (this.good[d] || !this.known(d >> 1) || ((d & 1) && g.edges[d >> 1].oneway) || this._shut(d >> 1)) continue;
      this.good[d] = 1; check.push(d);
      into(this.startNode(d), back);
      if ((++k & 63) === 0) yield;
    }
    for (const n of dirty) { into(n, check); if ((++k & 63) === 0) yield; }
    while (check.length) {
      const d = check.pop();
      if ((++k & 63) === 0) yield;
      if (!this.known(d >> 1) || !this.good[d] || this._leadsOn(d)) continue;
      this.good[d] = 0;
      into(this.startNode(d), check);
    }
  }
  /** A ramp down to a closed mouth (tools/mouths.py): no traffic goes into it. */
  _shut(i) {
    const e = this.graph.edges[i];
    if (!e.lv || (this.deg[e.a] !== 1 && this.deg[e.b] !== 1)) return false;
    for (let k = 1; k < e.lv.length; k += 2) if (e.lv[k] < -1) return true;
    return false;
  }
  _leadsOn(d) {
    const n = this.endNode(d), list = this.graph.out[n];
    for (let i = 0; i < list.length; i++) if ((list[i] >> 1) !== (d >> 1) && this.good[list[i]] && this.known(list[i] >> 1)) return true;
    return this.deg[n] === 1 && !this.graph.edges[d >> 1].oneway;
  }

  _tile(ev) {
    const old = this.tileMarks.get(ev.key);
    if (old) {
      for (const [k, c] of old) { const list = this.marks.get(k); list.splice(list.indexOf(c), 1); if (!list.length) this.marks.delete(k); }
      this.tileMarks.delete(ev.key);
    }
    if (ev.type === 'add') {
      const mine = [];
      for (const c of ev.crossings ?? []) {
        const k = markKey(c.x, c.z);
        let list = this.marks.get(k);
        if (!list) this.marks.set(k, list = []);
        list.push(c); mine.push([k, c]);
      }
      this.tileMarks.set(ev.key, mine);
    }
    this.lines.clear(); this.depth.clear();
    for (const [k, x] of this.tilePosts.get(ev.key) ?? []) {
      const list = this.posts.get(k), i = list?.indexOf(x) ?? -1;
      if (i >= 0) list.splice(i, 2);
      if (list && !list.length) this.posts.delete(k);
    }
    this.tilePosts.delete(ev.key);
    const col = ev.type === 'add' && this.game.city.tiles?.get(ev.key)?.col;
    if (col?.walls) this.jobs.add(this._postJob(ev.key, col.walls));
  }

  /** Columns are the small square things in the collision walls that rise from the ground. */
  *_postJob(tile, W) {
    const mine = [], seen = new Set();
    this.tilePosts.set(tile, mine);
    for (let i = 0; i < W.length; i += 6) {
      if ((i & 1023) === 0 && i) yield;
      if (this.tilePosts.get(tile) !== mine) return; // gone again meanwhile
      const dx = W[i + 2] - W[i], dz = W[i + 3] - W[i + 1], l = dx * dx + dz * dz;
      if (l < 0.16 || l > 0.81 || W[i + 4] > 0.3 || W[i + 5] < 3) continue;
      // the middle of the square this side belongs to (either way round)
      for (const s of [-0.5, 0.5]) {
        const x = (W[i] + W[i + 2]) / 2 - dz * s, z = (W[i + 1] + W[i + 3]) / 2 + dx * s;
        const id = Math.round(x * 5) * 1e7 + Math.round(z * 5);
        if (!seen.delete(id)) { seen.add(id); continue; } // taken once two sides agree on it
        const k = postKey(x, z);
        let list = this.posts.get(k);
        if (!list) this.posts.set(k, list = []);
        list.push(x, z); mine.push([k, x]);
      }
    }
  }

  /** Steer to one side of any column beside the path at (x, z), dist metres ahead of car c. */
  _passPosts(c, x, z, dist) {
    for (let ix = -1; ix <= 1; ix++) for (let iz = -1; iz <= 1; iz++) {
      const list = this.posts.get(postKey(x + ix * 1.5, z + iz * 1.5));
      if (!list) continue;
      for (let i = 0; i < list.length; i += 2) {
        const dx = list[i] - x, dz = list[i + 1] - z;
        if (Math.abs(dx * c.hx + dz * c.hz) > 1.2) continue;
        const right = dz * c.hx - dx * c.hz, gap = (c.type ? 1.3 : 0.93) + 0.4 - Math.abs(right);
        if (gap <= 0) continue;
        const room = (right > 0 ? -1 : 1) * Math.min(1, gap);
        if (Math.abs(room) > Math.abs(c.sideTo)) { c.sideTo = room; c.keep = dist + c.half; }
      }
    }
  }

  startNode(d) { const e = this.graph.edges[d >> 1]; return d & 1 ? e.b : e.a; }
  endNode(d) { const e = this.graph.edges[d >> 1]; return d & 1 ? e.a : e.b; }
  // the lanes traffic uses: of the painted ones the inner and the kerb lane, so turns never cross a lane between
  lanes(d) { return Math.min(2, lanesPerWay(this.graph.edges[d >> 1], d & 1)); }
  laneOffset(d, lane) {
    const e = this.graph.edges[d >> 1], n = lanesPerWay(e, d & 1), at = lane ? n - 1 : 0; // the painted lane driven in
    if (e.oneway) return (at + 0.5) * e.w / n - e.w / 2;
    if (parking(e)) return Math.min(1.35, Math.max(1, e.w / 2 - 2.98)); // inside the parked cars, whole body clear of them
    return (at + 0.5) * e.w / 2 / n;
  }

  /** Lane centre polyline of a directed edge (cached), mitred so offsets stay continuous at bends. */
  path(d, lane) {
    // keyed edge * 4 + direction * 2, one entry a lane (0 by the middle of the road, the last by the kerb)
    let of = this.paths.get(d * 2);
    if (!of) this.paths.set(d * 2, of = []);
    let r = of[lane];
    const e = this.graph.edges[d >> 1];
    if (r && r.e === e) return r;
    const src = e.pts, n = src.length >> 1, rev = d & 1;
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
      e, xy, cum, len, rev,
      t0: Math.min(this.trim[this.startNode(d)], len * 0.42),
      t1: Math.min(this.trim[this.endNode(d)], len * 0.42),
    };
    of[lane] = r;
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
    out.y = this.heightOn(p, s);
    return out;
  }

  /** Height of the road s metres along lane path p (the path is a little longer or shorter than the edge). */
  heightOn(p, s) {
    const f = s / p.len;
    return level.at(p.e, (p.rev ? 1 - f : f) * p.e.len);
  }

  /** True if a standing vehicle that is not traffic (the player's) lies across the line of that lane: not to be squeezed past. */
  _blocked(d, lane) {
    if (!this.nStatic) return false;
    const P = this.path(d, lane), xy = P.xy;
    for (let k = 0; k < this.nStatic; k++) {
      const o = this.statics[k];
      for (let i = 2; i < xy.length; i += 2) {
        const ax = xy[i - 2], az = xy[i - 1], dx = xy[i] - ax, dz = xy[i + 1] - az;
        const t = Math.max(0, Math.min(1, ((o.x - ax) * dx + (o.z - az) * dz) / (dx * dx + dz * dz || 1)));
        if ((o.x - ax - dx * t) ** 2 + (o.z - az - dz * t) ** 2 < SQUEEZE * SQUEEZE
          && Math.abs(o.y - this.heightOn(P, P.cum[i / 2 - 1] + (P.cum[i / 2] - P.cum[i / 2 - 1]) * t)) < APART) return true;
      }
    }
    return false;
  }

  /**
   * Over to the other lane of this road because a vehicle stands dead in this one. The car keeps where it is and works
   * across as it rolls (c.side). Not if the other lane is blocked too, or someone there is alongside or close.
   */
  _changeLane(c, i) {
    let lane = c.lane - 1; // the next lane to the left, else to the right
    if (lane < 0 || this._blocked(c.d, lane)) lane = c.lane + 1;
    if (lane >= this.lanes(c.d) || this._blocked(c.d, lane)) return false;
    const s = c.s * this.path(c.d, lane).len / this.path(c.d, c.lane).len;
    for (let j = 0; j < this.total; j++) {
      const o = this.cars[j];
      if (j === i || !o.active || (o.conn ? o.next : o.d) !== c.d || (o.conn ? o.nlane : o.lane) !== lane) continue;
      const gap = (o.conn ? 0 : o.s) - s;
      if (gap > -(c.half + o.half + 3 + o.v) && gap < c.half + o.half + 4) return false;
    }
    this._release(c);
    c.lane = lane; c.s = s;
    const q = this.sample(this.path(c.d, lane), s, this._pt2);
    c.side = (c.z - q.z) * q.tx - (c.x - q.x) * q.tz; c.sideTo = 0; c.keep = 0; c.moving = true;
    if (c.next >= 0) c.nlane = this._turn(c.d, lane, c.next, c.route);
    return true;
  }

  /** True if a standing vehicle lies across every lane of directed edge d. */
  _shutAcross(d) {
    for (let k = this.lanes(d) - 1; k >= 0; k--) if (!this._blocked(d, k)) return false;
    return true;
  }

  /** The way on from directed edge d, by chance weighted towards going straight on and staying on the big roads. */
  _pick(d, lane) {
    const g = this.graph, n = this.endNode(d), list = g.out[n];
    const t = this.sample(this.path(d, lane), 1e9, this._pt2), tx = t.tx, tz = t.tz;
    let total = 0, pick = -1, fallback = -1;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      const e = g.edges[o >> 1];
      if (((o & 1) && e.oneway) || e !== this.E[o >> 1]) continue;
      if ((o >> 1) === (d >> 1) || this._shut(o >> 1)) continue;
      fallback = o;
      if (!this.good[o]) continue;
      const u = this.sample(this.path(o, 0), Math.min(12, e.len * 0.5), this._pt2);
      const dot = tx * u.tx + tz * u.tz;
      if (dot < -0.75) continue;
      const full = (this.load.get(o) ?? 0) / Math.max(8, e.len);
      let w = (dot > 0.8 ? 5 : 1) * TURN[e.cls] / (1 + 12 * full * full); // and away from roads already full
      if (this._shutAcross(o)) w *= 0.02; // and ones stood across
      if (this.deg[this.endNode(o)] === 1) w *= 0.02; // nor much down a dead end, where turning round holds up the street
      total += w;
      if (this.rand() * total < w) pick = o;
    }
    if (pick < 0) pick = fallback;
    // U-turn only at a true dead end
    if (pick < 0 && this.deg[n] === 1 && !g.edges[d >> 1].oneway) pick = d ^ 1;
    return pick;
  }

  /** The lane taken on the road `next`; leaves the turn's angle in this._dot and this._side (> 0 right). */
  _turn(d, lane, next, route) {
    const P = this.path(d, lane), a = this.sample(P, P.len - P.t1, this._pt2), ax = a.tx, az = a.tz;
    const lanes = this.lanes(next), b = this.path(next, 0), u = this.sample(b, b.t0 + 2, this._pt2);
    this._dot = ax * u.tx + az * u.tz;
    const side = this._side = ax * u.tz - az * u.tx;
    if (route) return lanes - 1;
    const to = side > 0.5 ? lanes - 1 : side < -0.5 ? 0 : Math.min(lane, lanes - 1);
    if (lanes > 1 && this._blocked(next, to)) for (let k = 0; k < lanes; k++) if (!this._blocked(next, k)) return k;
    return to;
  }

  chooseNext(c) {
    const d = c.d, n = this.endNode(d);
    if (c.route) c.next = c.route[(c.ri + 1) % c.route.length];
    else {
      let next = c.plan.length ? c.plan[0] : -1; // chosen already, when the way through was claimed
      if (next < 0 || !this.known(next >> 1) || this.startNode(next) !== n || !this.good[next]) {
        c.plan.length = 0;
        next = this._pick(d, c.lane);
        if (next >= 0) c.plan.push(next);
      }
      c.next = next;
    }
    if (c.next < 0) { c.turnV = 6; c.turnDot = 1; c.turnSide = 0; return; }
    c.nlane = this._turn(d, c.lane, c.next, c.route);
    c.turnDot = this._dot; c.turnSide = this._side;
    const angle = Math.acos(Math.max(-1, Math.min(1, c.turnDot)));
    const radius = (this.trim[n] * 1.6 + 2) / Math.max(0.05, angle);
    c.turnV = Math.max(3.5, Math.min(20, Math.sqrt(3 * radius)));
  }

  _connector(c) { c.clen = this._bridge(c.d, c.lane, c.next, c.nlane, c.p); }

  /** The Bezier from the end of one road's lane to the start of the next, into p; returns its length. */
  _bridge(d, lane, next, nlane, p) {
    const P = this.path(d, lane), Q = this.path(next, nlane);
    const a = this.sample(P, P.len - P.t1, this._pt), b = this.sample(Q, Q.t0, this._pt2);
    const chord = Math.hypot(b.x - a.x, b.z - a.z), k = Math.max(0.5, chord * 0.4);
    p[0] = a.x; p[1] = a.z; p[2] = a.x + a.tx * k; p[3] = a.z + a.tz * k;
    p[4] = b.x - b.tx * k; p[5] = b.z - b.tz * k; p[6] = b.x; p[7] = b.z;
    p[8] = a.y; p[9] = b.y;
    let len = 0, lx = a.x, lz = a.z;
    for (let i = 1; i <= BEZ; i++) {
      const q = this._bez(p, i / BEZ, this._pt);
      len += Math.hypot(q.x - lx, q.z - lz); lx = q.x; lz = q.z;
    }
    return Math.max(0.3, len);
  }
  _bez(p, t, out) {
    const m = 1 - t, a = m * m * m, b = 3 * m * m * t, c = 3 * m * t * t, d = t * t * t;
    out.x = a * p[0] + b * p[2] + c * p[4] + d * p[6];
    out.z = a * p[1] + b * p[3] + c * p[5] + d * p[7];
    out.y = p[8] + (p[9] - p[8]) * t;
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
    const a = this.sample(P, P.len - P.t1, out), ax = a.x, ay = a.y, az = a.z;
    const b = this.sample(Q, Q.t0, out), bx = b.x, by = b.y, bz = b.z, chord = Math.hypot(bx - ax, bz - az);
    if (extra < chord) { const f = extra / chord; out.x = ax + (bx - ax) * f; out.y = ay + (by - ay) * f; out.z = az + (bz - az) * f; return out; }
    return this.sample(Q, Q.t0 + extra - chord, out);
  }

  // ---------- spawning ----------
  place(c, d, lane, s) {
    const P = this.path(d, lane);
    c.d = d; c.lane = lane; c.s = s; c.conn = 0; c.u = 0; c.knocked = false; c.v = 0; c.a = 0;
    c.passed = -1; c.halt = 0; c.holds = c.leaving = null;
    c.gap = 1e3; c.waited = 0; c.blocker = -1; c.side = c.sideTo = c.keep = 0; c.moving = false; c.age = 0; c.honkT = 0; c.dwell = 0; c.spin = 0;
    const q = this.sample(P, s, this._pt);
    c.x = q.x; c.y = q.y; c.z = q.z; c.hx = q.tx; c.hz = q.tz;
    c.slope = this._slope(P, s);
    c.active = true;
    this._release(c); c.odo = 0; c.plan.length = 0;
    this.chooseNext(c);
  }

  /** Rise per metre of the lane at s, over about a car's length. */
  _slope(P, s) {
    if (!P.e.lv) return 0;
    const a = Math.max(0, s - 1.5), b = Math.min(P.len, s + 1.5);
    return (this.heightOn(P, b) - this.heightOn(P, a)) / (b - a || 1);
  }

  free(c, i) {
    this._release(c);
    c.active = false;
    if (i < CARS) { this.mesh.instanceMatrix.array.fill(0, i * 16, i * 16 + 16); }
  }
  _release(c) { c.claim.length = 0; c.claimFrom = c.claimTo = -1; }

  trySpawn(i, px, pz, fx, fz, anywhere) {
    const c = this.cars[i];
    const rx = px + (this.rand() - 0.5) * 520, rz = pz + (this.rand() - 0.5) * 520;
    const cell = this.cells.get(cellKey(rx, rz));
    if (!cell) return false;
    const ei = cell.list[(this.rand() * cell.list.length) | 0], e = this.graph.edges[ei];
    if (!this.known(ei) || this.rand() * 150 > BUSY[e.cls] * Math.min(e.len, 150)) return false; // busy streets and long blocks first
    if (this.below >= LOWER_CAP && this.above && under(e)) return false;
    let d = ei * 2 + (this.rand() < 0.5 ? 1 : 0);
    if (!this.good[d]) d ^= 1;
    if (!this.good[d] || !this._standing(d)) return false;
    const lane = Math.floor(this.rand() * this.lanes(d));
    const P = this.path(d, lane);
    const s = P.t0 + this.rand() * (P.len - P.t0 - P.t1);
    const q = this.sample(P, s, this._pt);
    const dx = q.x - px, dz = q.z - pz, dist = Math.hypot(dx, dz);
    const T = this.stopLine(d); // not past the line: it could only wait there, on the crosswalk
    if (T >= 0 && s > P.len - T - LONGEST - 0.3) return false;
    if (dist > 300 || dist < (anywhere ? 25 : 45)) return false;
    if (!anywhere && dist < 220 && dx * fx + dz * fz > -dist * 0.25) return false;
    if (!ready(this.game, q.x, q.z) || this._occupied(q.x, q.y, q.z, 10) || this._claimed(q.x, q.y, q.z, 4)) return false;
    if (q.y < 2 && this.game.train?.crossings?.at(q.x, q.z, LONGEST)) return false; // nobody appears on the tracks
    c.pace = 0.88 + this.rand() * 0.27;
    this.place(c, d, lane, s);
    c.v = LIMIT[this.graph.edges[d >> 1].cls] * 0.6;
    if (q.y < DOWN) this.below++;
    const u = this.rand(), kind = kindOf(u, c.x, c.z);
    shape(c, kind);
    if (kind === SPORTS) c.pace *= 1.06;
    const col = c.color = kind === TAXI ? TAXI_PAINT : PAINT[((u * 997) % 1 * PAINT.length) | 0];
    this._color.setHex(col);
    this.tint.setXYZW(i, this._color.r, this._color.g, this._color.b, kind);
    this.tint.needsUpdate = true;
    this.hash.add(i, c.x, c.z);
    return true;
  }
  _occupied(x, y, z, r) {
    const h = this.hash, cs = h.cell;
    for (let ix = Math.floor((x - r) / cs); ix <= Math.floor((x + r) / cs); ix++)
      for (let iz = Math.floor((z - r) / cs); iz <= Math.floor((z + r) / cs); iz++)
        for (let id = h.head[h.key(ix, iz)]; id >= 0; id = h.next[id]) {
          const o = this._ent(id);
          if ((o.x - x) ** 2 + (o.z - z) ** 2 < r * r && Math.abs(o.y - y) < APART) return true;
        }
    return false;
  }
  /** True within r of any car's way through a junction. */
  _claimed(x, y, z, r) {
    for (let i = 0; i < this.total; i++) {
      const c = this.cars[i], a = c.claim;
      if (!c.active || !a.length || Math.abs(a[0] - x) > 90 || Math.abs(a[1] - z) > 90) continue;
      for (let j = 0; j < a.length; j += 4) if ((a[j] - x) ** 2 + (a[j + 1] - z) ** 2 < r * r && Math.abs(a[j + 3] - y) < APART) return true;
    }
    return false;
  }
  _ent(id) { return id < this.total ? this.cars[id] : this.statics[id - this.total]; }

  /** Up to `tries` attempts at making up the number of cars; returns how many are still wanted. */
  _spawn(tries, anywhere) {
    let live = 0;
    for (let i = 0; i < CARS; i++) if (this.cars[i].active) live++;
    const stop = clock.now() + 0.7; // a try that goes a long way round costs far more than most
    for (let i = 0; i < CARS && tries > 0 && live < this.target && clock.now() < stop; i++) {
      if (this.cars[i].active) continue;
      while (tries-- > 0 && clock.now() < stop) if (this.trySpawn(i, this._px, this._pz, this._fx, this._fz, anywhere)) { live++; break; }
    }
    return this.target - live;
  }
  *_fillJob() {
    while (this.filling > 0 && this._spawn(16, true) > 0) { this.filling = Math.max(0, this.filling - 16); yield; }
    this.filling = 0;
  }

  /** How many cars the streets around (x, z) should carry. */
  _density(x, z) {
    let sum = 0;
    const cx = Math.floor(x / 128), cz = Math.floor(z / 128);
    for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) {
      if (i * i + j * j > 6) continue;
      sum += this.cells.get(cellKey((cx + i) * 128, (cz + j) * 128))?.supply ?? 0;
    }
    return Math.min(CARS, Math.round(sum * PER_SUPPLY));
  }

  // ---------- look-ahead ----------
  /** Free distance along the planned path before something is in the way. Sets c.blocker (-2 = player). */
  _look(c, i, player) {
    const front = c.half + 0.3, range = Math.min(48, 7 + c.v * c.v / 6 + c.v * 0.5);
    const h = this.hash, cs = h.cell, pt = this._pt;
    const pl = player.on, px = player.x, py = player.y, pz = player.z, pr = player.r;
    c.sideTo = 0;
    for (let dist = front; dist <= front + range; dist += 2.2) {
      this.ahead(c, dist, pt);
      const x = pt.x, y = pt.y, z = pt.z;
      if (this.posts.size && dist < front + 14 && y < APART) this._passPosts(c, x, z, dist); // columns stand on the ground
      if (pl && Math.abs(y - py) < APART && (x - px) ** 2 + (z - pz) ** 2 < pr * pr) { c.blocker = -2; return dist - front - 1.2; }
      const x0 = Math.floor((x - 7) / cs), x1 = Math.floor((x + 7) / cs), z0 = Math.floor((z - 7) / cs), z1 = Math.floor((z + 7) / cs);
      for (let ix = x0; ix <= x1; ix++) for (let iz = z0; iz <= z1; iz++) {
        for (let id = h.head[h.key(ix, iz)]; id >= 0; id = h.next[id]) {
          if (id === i) continue;
          const o = this._ent(id);
          const dx = x - o.x, dz = z - o.z;
          if (dx * dx + dz * dz > (o.half + 1.9) ** 2 || Math.abs(o.y - y) >= APART) continue;
          // distance from the sample to the other body's axis segment
          let t = dx * o.hx + dz * o.hz;
          const m = o.half - 1;
          t = t > m ? m : t < -m ? -m : t;
          const ex = dx - o.hx * t, ez = dz - o.hz * t;
          const reach = (c.type && id >= this.total ? 2.27 : 1.9) + c.dw + o.dw; // a bus is wider, and parked cars do not move over
          if (ex * ex + ez * ez > reach * reach) continue;
          if ((o.x - c.x) * c.hx + (o.z - c.z) * c.hz < 0) continue; // behind me
          // a parked car that only juts into the lane is driven round, giving it room
          if (id >= this.total && ex * ex + ez * ez >= (SQUEEZE + c.dw + o.dw) ** 2) {
            const room = (ez * c.hx - ex * c.hz > 0 ? 1 : -1) * (reach + 0.15 - Math.hypot(ex, ez));
            if (dist < front + 14 && Math.abs(room) > Math.abs(c.sideTo)) { c.sideTo = room; c.keep = dist + c.half + o.half; } // until it is behind
            continue;
          }
          const dot = c.hx * o.hx + c.hz * o.hz;
          if (id < this.total && dot < -0.5 && !o.knocked) continue; // oncoming, other lane
          c.blocker = id;
          return dist - front - 1.2;
        }
      }
    }
    c.blocker = -1;
    return 1e3;
  }

  /**
   * How far short of the end of d a waiting car's nose has to stay to be out of the way of everyone crossing the junction
   * from its other roads. Without it a car waiting for one of them could be standing in the very way it waits for.
   */
  _setback(d, lane) {
    let of = this.backs.get(d * 2);
    if (!of) this.backs.set(d * 2, of = []);
    let v = of[lane];
    if (v !== undefined) return v;
    const g = this.graph, n = this.endNode(d), ways = [];
    for (const i of this.incident[n]) {
      if (!this.known(i) || i === d >> 1) continue;
      const e = g.edges[i];
      for (let from = i * 2; from <= i * 2 + 1; from++) {
        if (this.endNode(from) !== n || ((from & 1) && e.oneway)) continue;
        for (const o of g.out[n]) {
          if (o >> 1 === i || o >> 1 === d >> 1 || !this.known(o >> 1) || ((o & 1) && g.edges[o >> 1].oneway)) continue;
          for (let l = 0, last = this.lanes(from); l < last; l++) {
            const to = this._turn(from, l, o, false), len = this._bridge(from, l, o, to, this._p), Q = this.path(o, to);
            for (let j = 0, k = Math.ceil(len / 1.5); j <= k; j++) { const q = this._bez(this._p, j / k, this._pt2); ways.push(q.x, q.z); }
            for (let s = 1.5; s <= 4.5; s += 1.5) { const q = this.sample(Q, Q.t0 + s, this._pt2); ways.push(q.x, q.z); }
          }
        }
      }
    }
    const P = this.path(d, lane), most = Math.min(12, P.len - P.t1 - 5);
    for (v = 0; v < most; v++) {
      const q = this.sample(P, P.len - P.t1 - v, this._pt2);
      let clear = true;
      for (let k = 0; k < ways.length && clear; k += 2) clear = (ways[k] - q.x) ** 2 + (ways[k + 1] - q.z) ** 2 >= 2.4 * 2.4;
      if (clear) break;
    }
    of[lane] = v = Math.max(0, v);
    return v;
  }

  /** A road a car can wait on without any of it standing in a junction. */
  _standing(d) {
    const g = this.graph, a = this.startNode(d), b = this.endNode(d);
    if (g.owner[a] >= 0 && g.owner[a] === g.owner[b]) return false; // inside a signalled crossing
    const P = this.path(d, 0);
    return P.len - P.t0 - P.t1 >= 10;
  }

  /**
   * The way through the junction ahead, if no one else has any of it and nothing stands in it: from the end of this road,
   * over every turn and stub of road until one long enough to wait on, and a car's length into that. Two cars never hold
   * ways that come within a car's width of each other (bar one following the other), so neither can end up inside the
   * other, or each waiting for the other to move. Returns false if the car must wait.
   */
  _claim(c, i, rest) {
    const way = this._way, step = 1.6, plan = c.plan;
    let n = 0, d = c.d, lane = c.lane, at = c.odo + rest, length = 0, junction = !this._standing(c.d), hop = 0, first = -1;
    this._at = at;
    // the last metres of the approach too, where they pass close by other ways through (junctions at a slant)
    const A = this.path(d, lane), end = A.len - A.t1;
    for (let e = Math.min(this._setback(d, lane), rest); e > 0; e -= step) {
      const q = this.sample(A, end - e, this._pt2);
      way[n++] = q.x; way[n++] = q.z; way[n++] = at - e; way[n++] = q.y;
    }
    for (;;) {
      let next;
      if (c.route) next = c.route[(c.ri + 1 + hop) % c.route.length];
      else {
        if (hop >= plan.length || !this.known(plan[hop] >> 1) || this.startNode(plan[hop]) !== this.endNode(d)) {
          plan.length = hop;
          const o = this._pick(d, lane);
          if (o < 0) break;
          plan.push(o);
        }
        next = plan[hop];
      }
      if (this.deg[this.endNode(d)] > 2) junction = true;
      const nlane = this._turn(d, lane, next, c.route), len = this._bridge(d, lane, next, nlane, this._p);
      if (!hop) first = nlane;
      const k = Math.max(1, Math.ceil(len / step));
      for (let j = 0; j <= k; j++) {
        const q = this._bez(this._p, j / k, this._pt2);
        way[n++] = q.x; way[n++] = q.z; way[n++] = at + len * j / k; way[n++] = q.y;
      }
      at += len; length += len;
      d = next; lane = nlane; hop++;
      const Q = this.path(d, lane), stop = this._standing(d) || hop >= 8;
      const far = stop ? Math.min(c.half + 2, Q.len - Q.t0) : Q.len - Q.t0 - Q.t1;
      for (let e = step; e < far + step; e += step) {
        const q = this.sample(Q, Q.t0 + Math.min(e, far), this._pt2);
        way[n++] = q.x; way[n++] = q.z; way[n++] = at + Math.min(e, far); way[n++] = q.y;
      }
      at += far; length += far;
      if (stop) break;
      junction = true;
    }
    // no way is given to anyone who could not then get clear of it: a car stopped in a junction is what knots are made of
    if (junction && !this._fits(c, i, d, lane)) { c.why = 3; return false; }
    // nobody new sets out across the way of a car that has been kept waiting by crossing traffic, or it may wait for ever
    const F = this._first, f = F.id >= 0 ? this.cars[F.id] : null;
    if (f && (!f.active || f.atLight || f.claimFrom === f.d || f.waited < 6 || f.why !== 1)) F.id = -1; // (only while crossing traffic is what holds it)
    if (junction && F.id >= 0 && F.id !== i && !c.claim.length && c.waited < f.waited && this._cross(F.way, way, n)) { c.why = 4; return false; }
    this._held = false;
    if (junction && !this._free(c, i, n, length + 4)) {
      if (this._held && c.waited > 6 && (F.id < 0 || F.id === i || c.waited > this.cars[F.id].waited)) { F.id = i; F.way.length = 0; for (let m = 0; m < n; m++) F.way.push(way[m]); }
      c.why = this._held ? 1 : 2; // 1 another's way, 2 a body, 3 no room beyond, 4 giving way to the longest waiter
      return false;
    }
    c.why = 0;
    if (first >= 0 && !c.conn) c.nlane = first; // the lane asked for is the lane taken (something may have been parked since)
    if (F.id === i) F.id = -1;
    for (let m = 0; junction && m < n; m++) c.claim.push(way[m]);
    c.claimFrom = c.d; c.claimTo = d; c.claimLane = lane; c.claimAt = c.odo + rest;
    return true;
  }

  /** Room for car c to wait on road d, behind those already on it or on their way to it who have no way onward yet. */
  _fits(c, i, d, lane) {
    const P = this.path(d, lane);
    let taken = 0;
    for (let id = 0; id < this.total; id++) {
      const o = this.cars[id];
      if (id === i || !o.active || o.claimFrom === d) continue;
      if ((o.claimTo === d && o.claimLane === lane) || (o.d === d && o.lane === lane)) taken += o.half * 2 + 1.5;
    }
    return !taken || taken + c.half * 2 <= P.len - P.t0 - P.t1 - this._setback(d, lane);
  }

  _cross(a, way, n) {
    for (let j = 0; j < a.length; j += 4) for (let m = 0; m < n; m += 4) {
      if ((a[j] - way[m]) ** 2 + (a[j + 1] - way[m + 1]) ** 2 < 2.4 * 2.4 && Math.abs(a[j + 3] - way[m + 3]) < APART) return true;
    }
    return false;
  }

  /** Nothing of anyone's on the n numbers of way in this._way; this._held is set if it is another car's claim in the way. */
  _free(c, i, n, span) {
    const way = this._way;
    const x0 = way[0], z0 = way[1], at = this._at;
    for (let id = 0; id < this.total + this.nStatic; id++) {
      if (id === i) continue;
      const o = this._ent(id);
      if (id < this.total && !o.active) continue;
      // someone in the same lane ahead or behind: a queue, which looking ahead takes care of
      const queue = id < this.total && !o.knocked && o.d === c.d && o.lane === c.lane;
      const apart = 2.4 + c.dw + o.dw;
      if (id < this.total && o.claim.length) {
        const a = o.claim;
        if (Math.abs(a[0] - x0) < span + 60 && Math.abs(a[1] - z0) < span + 60) {
          const behind = o.odo - o.half;
          for (let j = 0; j < a.length; j += 4) {
            if (a[j + 2] < behind) continue;
            for (let m = 0; m < n; m += 4) {
              if ((a[j] - way[m]) ** 2 + (a[j + 1] - way[m + 1]) ** 2 >= apart * apart || Math.abs(a[j + 3] - way[m + 3]) >= APART) continue;
              // ground both reach the same way round, the one behind simply following; a way that loops back over it does not count
              if (queue && Math.abs((a[j + 2] - o.claimAt) - (way[m + 2] - at)) < 5) continue;
              this._held = true;
              return false;
            }
          }
        }
      }
      // standing in the way (or waiting just past it: keep clear)
      if (o.v > 1 || Math.abs(o.x - x0) > span + 8 || Math.abs(o.z - z0) > span + 8) continue;
      if ((o.x - c.x) * c.hx + (o.z - c.z) * c.hz < 0) continue;
      const half = o.half - 0.9;
      for (let m = 0; m < n; m += 4) {
        if (Math.abs(way[m + 3] - o.y) >= APART) continue;
        const dx = way[m] - o.x, dz = way[m + 1] - o.z;
        const t = Math.max(-half, Math.min(half, dx * o.hx + dz * o.hz));
        const r = (id < this.total ? 1.9 : SQUEEZE) + c.dw + o.dw; // parked cars are driven round
        if ((dx - o.hx * t) ** 2 + (dz - o.hz * t) ** 2 < r * r) return false;
      }
    }
    return true;
  }

  /** Painted stop line of directed edge d: metres from its end node, or -1 if it has none. */
  stopLine(d) {
    let v = this.lines.get(d);
    if (v === undefined) this.lines.set(d, v = this._findLine(d));
    return v;
  }

  _findLine(d) {
    const g = this.graph, e = g.edges[d >> 1], n = this.endNode(d);
    if (g.owner[n] < 0 || g.owner[this.startNode(d)] === g.owner[n] || e.cls === 0) return -1;
    const p = e.pts, last = (p.length >> 1) - 1, rev = d & 1;
    const px = i => p[(rev ? i : last - i) * 2], pz = i => p[(rev ? i : last - i) * 2 + 1]; // counted from the end node
    // which way this approach leaves the junction
    let ux = 0, uz = 0;
    for (let i = 1; i <= last; i++) { ux = px(i) - px(0); uz = pz(i) - pz(0); if (ux * ux + uz * uz > 100) break; }
    const ul = Math.hypot(ux, uz) || 1;
    let best = null, bd = 45 * 45;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      for (const c of this.marks.get(markKey(px(0) + i * 64, pz(0) + j * 64)) ?? []) {
        const q = (c.x - px(0)) ** 2 + (c.z - pz(0)) ** 2;
        if (q < bd && (c.dx * ux + c.dz * uz) / ul > 0.75) { bd = q; best = c; }
      }
    }
    // nothing painted here yet (the tile is not in full detail): stop clear of the junction
    if (!best) return this.deg[n] > 2 ? this.trim[n] + 3 : -1;
    this.depth.set(d, 2 * best.D + 8);
    const want = best.D + 4.4;
    let s = 0, a = (px(0) - best.x) * best.dx + (pz(0) - best.z) * best.dz;
    if (a >= want) return 0;
    for (let i = 1; i <= last; i++) {
      const b = (px(i) - best.x) * best.dx + (pz(i) - best.z) * best.dz, l = Math.hypot(px(i) - px(i - 1), pz(i) - pz(i - 1));
      if (b >= want) return s + l * (want - a) / (b - a);
      s += l; a = b;
    }
    return s + want - a; // a very short approach: the line lies back on the edge before it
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

  /**
   * The approach with a stop sign that the car is coming to (its own road, or the next one while it can still brake), or
   * -1; this._signAt is left at the metres from the front bumper to where it stands.
   */
  _toSign(c, rest) {
    const nose = c.half + 0.3;
    if (!c.conn && this.signs.at(c.d)) { this._signAt = rest - nose - this._setback(c.d, c.lane); return c.d; }
    if (c.next < 0 || !this.signs.at(c.next)) return -1;
    const Q = this.path(c.next, c.nlane);
    this._signAt = (c.conn ? c.clen - c.u : rest) + Q.len - Q.t0 - Q.t1 - nose - this._setback(c.next, c.nlane);
    return c.next;
  }

  /** Keep clear: is there room past the junction for this car, after those already on their way out? */
  _noRoom(c, line, depth) {
    const h = this.hash, cs = h.cell, pt = this._pt2, seen = this._seen;
    const need = c.half * 2 + 2, from = line + c.half;
    let n = 0, coming = 0;
    for (let k = from + 2; k < from + depth + 45; k += 3.5) {
      const q = this.ahead(c, k, pt), qx = q.x, qy = q.y, qz = q.z, tx = q.tx ?? c.hx, tz = q.tz ?? c.hz;
      for (let ix = Math.floor((qx - 3) / cs); ix <= Math.floor((qx + 3) / cs); ix++)
        for (let iz = Math.floor((qz - 3) / cs); iz <= Math.floor((qz + 3) / cs); iz++)
          for (let id = h.head[h.key(ix, iz)]; id >= 0; id = h.next[id]) {
            const o = this._ent(id);
            if (o === c || o.hx * tx + o.hz * tz < 0.6 || (o.x - qx) ** 2 + (o.z - qz) ** 2 > 7 || Math.abs(o.y - qy) >= APART) continue;
            if (id >= this.total && Math.abs((o.z - qz) * tx - (o.x - qx) * tz) >= SQUEEZE) continue;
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
    // held up by a vehicle parked dead in the lane, with room left to steer: take the other lane
    // after 20 s at a standstill, buses and cars too close to steer out pull round it as well
    c.stuck = c.blocker >= this.total && c.v < 0.3 ? c.stuck + dt : 0;
    if (!c.conn && c.blocker >= this.total && ((!c.route && c.gap > 5) || c.stuck > 20) && this._changeLane(c, i)) { c.gap = this._look(c, i, player); c.stuck = 0; }
    let gap = c.gap;

    const rest = c.conn ? 0 : P.len - P.t1 - c.s;
    if (!c.conn) {
      if (c.turnV < target) target = Math.min(target, Math.sqrt(c.turnV * c.turnV + 4.4 * Math.max(0, rest)));
    } else target = Math.min(target, c.turnV);

    const line = this._toLine(c);
    c.atLight = 0;
    if (line > -1.5 && line < c.v * c.v / 6 + 8) {
      const d = this._appr, A = this.path(d, this._apprLane), t = this.sample(A, A.len - A.t1, this._pt2);
      const state = this.game.city.signal(this.endNode(d), t.tx, t.tz);
      if (state === 2 || (state === 1 && line > c.v * c.v / 9) || (c.waited < 40 && line < c.v * c.v / 8 + 4 && this._noRoom(c, line, this.depth.get(d) ?? 24))) {
        gap = Math.min(gap, Math.max(0, line));
        c.atLight = 1;
        if (!c.conn && d === c.d && c.claimFrom === c.d) this._release(c); // waiting here after all
      }
    }

    // a stop sign: come to a stand at it, then take the junction in turn like any other
    const sign = this._toSign(c, rest);
    let halting = false;
    if (sign >= 0 && c.passed !== sign) {
      const d = this._signAt;
      gap = Math.min(gap, Math.max(0, d));
      halting = sign === c.d;
      if (halting && !c.conn && c.v < 0.25 && d < 1.5 && (c.halt += dt) > 0.7) { c.passed = sign; c.halt = 0; halting = false; }
    }

    // kept waiting by what is ahead: think again about which way to go
    if (c.waited < 1) c.retry = 5;
    else if (c.waited > c.retry && !c.route && !c.conn && c.why && c.claimFrom !== c.d) {
      c.retry = c.waited + 3;
      c.plan.length = 0;
      this.chooseNext(c);
    }

    // a junction is entered only once the way through it is free: asked for from the last road there is to wait on
    if (!c.conn && c.next >= 0 && !c.atLight && !halting && (c.claimTo < 0 || c.claimTo === c.d) && c.claimFrom !== c.d) {
      // wait at the painted line where there is one, else short of the junction
      const T = this.stopLine(c.d), nose = c.half + 0.3;
      let wait = rest - nose - this._setback(c.d, c.lane);
      if (T >= 0 && P.len - c.s - T - nose > -1.5) wait = Math.min(wait, P.len - c.s - T - nose);
      if (wait < c.v * c.v / 6 + 5 && (this.game.time < c.again || !this._claim(c, i, Math.max(0, rest)))) gap = Math.min(gap, Math.max(0, wait));
    } else if (!c.conn && c.claimFrom === c.d && c.waited > 3 && c.blocker >= 0 && c.gap < 0.5 && c.claim.length && (c.waited > 20 || rest - c.half - 0.3 - this._setback(c.d, c.lane) > -0.5)) {
      // given a way through but held up before reaching it (a queue): hand it back, or those it shuts out may be the queue.
      // Also after 20 s wherever it stands: two ways merging at a slant can leave each car in the other's (Cityfront Plaza)
      this._release(c);
      c.again = this.game.time + 2;
    }

    if (c.stops) gap = Math.min(gap, this.buses.stopGap(c, i, dt));
    c.held = 0;
    const X = this.game.train?.crossings;
    if (X?.live.length) gap = X.carGap(this, c, gap);
    // held short of the tracks: a way through the junction is not sat on meanwhile
    if (c.held && !c.conn && c.claimFrom === c.d) { this._release(c); c.again = this.game.time + 1; }

    if (gap < 1e3) target = Math.min(target, Math.sqrt(2 * (c.kind === SUV ? 2.9 : 3.2) * Math.max(0, gap))); // the heavier one eases off sooner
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
    c.odo += step;
    if (c.claim.length) { // give back what the tail has left
      let gone = 0;
      while (gone < c.claim.length && c.claim[gone + 2] < c.odo - c.half) gone += 4;
      if (gone) c.claim.splice(0, gone);
    }

    if (c.conn) {
      c.u += step;
      if (c.u >= c.clen) {
        const extra = c.u - c.clen;
        c.d = c.next; c.lane = c.nlane; c.conn = 0;
        c.passed = -1; c.halt = 0; c.holds = c.leaving = null;
        if (!c.route) c.plan.shift();
        if (c.route) c.ri = (c.ri + 1) % c.route.length;
        c.s = this.path(c.d, c.lane).t0 + extra;
        this.chooseNext(c);
      }
    } else {
      c.s += step;
      if (c.s >= P.len - P.t1) {
        if (c.next < 0) {
          // the road ends here (edge of what is loaded): wait until nobody is looking, or a way on appears
          if (this._unseen(c)) { this.free(c, i); return; }
          c.s = P.len - P.t1; c.v = 0; this.chooseNext(c);
          return;
        }
        this._connector(c);
        c.conn = 1; c.u = Math.min(c.clen * 0.99, c.s - (P.len - P.t1));
      }
    }

    const q = c.conn ? this._bez(c.p, c.u / c.clen, this._pt) : this.sample(this.path(c.d, c.lane), c.s, this._pt);
    const k = Math.min(1, dt * 9);
    let hx = c.hx + (q.tx - c.hx) * k, hz = c.hz + (q.tz - c.hz) * k;
    const l = Math.hypot(hx, hz) || 1;
    hx /= l; hz /= l;
    // across to pass a parked car, and back again once it is by: only ever while rolling forward
    if (c.keep > 0) c.keep -= step;
    const to = c.keep > 0 && Math.abs(c.sideTo) < Math.abs(c.side) ? c.side : c.sideTo;
    if (c.moving && Math.abs(c.side) < 0.3) c.moving = false;
    const more = to - c.side, most = step * (c.moving || Math.abs(to) > Math.abs(c.side) ? 0.3 : 0.12);
    c.side += more > most ? most : more < -most ? -most : more;
    const x = q.x - hz * c.side, z = q.z + hx * c.side;
    c.vx = (x - c.x) / dt; c.vz = (z - c.z) / dt;
    c.x = x; c.z = z; c.hx = hx; c.hz = hz;
    c.y = q.y;
    if (c.conn) c.slope = (c.p[9] - c.p[8]) / c.clen;
    else c.slope = this._slope(this.path(c.d, c.lane), c.s);

    if (c.blocker === -2 && c.v < 1) {
      c.honkT += dt;
      if (c.honkT > 1.6) { c.honkT = -3 - this.rand() * 4; this.game.audio?.honk?.(c.x, c.z); }
    } else if (c.honkT > 0) c.honkT = 0;
  }

  /** Far enough, or behind the camera, to remove without anyone seeing. */
  _unseen(c) {
    const dx = c.x - this._px, dz = c.z - this._pz, d2 = dx * dx + dz * dz;
    return d2 > 250 * 250 || (d2 > 50 * 50 && dx * this._fx + dz * this._fz < -0.3 * Math.sqrt(d2));
  }

  /** Well outside what the camera takes in, even on a very wide screen: 75 degrees or more off where it looks. */
  _offScreen(c) {
    const dx = c.x - this._px, dz = c.z - this._pz, d2 = dx * dx + dz * dz;
    return d2 > 250 * 250 || (d2 > 50 * 50 && dx * this._fx + dz * this._fz < 0.25 * Math.sqrt(d2));
  }

  _knocked(c, dt) {
    const sp = Math.hypot(c.vx, c.vz);
    const ns = Math.max(0, sp - 7 * dt) * Math.exp(-0.8 * dt);
    const f = sp > 0.01 ? ns / sp : 0;
    c.vx *= f; c.vz *= f; c.v = ns;
    const p = this._push;
    p.set(c.x + c.vx * dt, c.y, c.z + c.vz * dt);
    const col = this.game.col;
    if (col?.push(p, 1.3, c.y + 0.2, c.y + 1.4)) {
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
    if (c.type) return;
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
        const reach = 2.1 + c.dw;
        if (d >= reach || d < 1e-4 || Math.abs(veh.pos.y - c.y) > 2) continue;
        const at = veh.p ?? veh.pos; // vehicles.js simulates p and presents pos
        const nx = dx / d, nz = dz / d;
        const rel = (c.vx - veh.vel.x) * nx + (c.vz - veh.vel.z) * nz; // closing speed
        at.x += nx * (reach - d); at.z += nz * (reach - d);
        if (rel > 0) {
          const give = (c.type === 1 ? 1.1 : c.type === 2 ? 1 : 0.45) * 1450 / (veh.mass ?? 1450); // a heavier car is pushed less
          veh.vel.x += nx * rel * give; veh.vel.z += nz * rel * give;
          if (rel > 2.5 && c.type === 0) {
            this._knock(c, c.vx - nx * rel * 0.8, c.vz - nz * rel * 0.8, (this.rand() - 0.5) * rel * 0.35);
            this.game.audio?.crash?.(rel);
          }
        }
        return;
      }
    } else if (P.mode === 'foot' && P.pos.y - c.y < 1.8 && P.pos.y - c.y > -1) {
      let t = (P.pos.x - c.x) * c.hx + (P.pos.z - c.z) * c.hz;
      t = t > m ? m : t < -m ? -m : t;
      const x = c.x + c.hx * t, z = c.z + c.hz * t;
      const dx = P.pos.x - x, dz = P.pos.z - z, d = Math.hypot(dx, dz);
      const reach = 1.45 + c.dw;
      if (d >= reach || d < 1e-4) return;
      P.pos.x += dx / d * (reach - d); P.pos.z += dz / d * (reach - d);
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

    this._px = px; this._pz = pz; this._fx = fx; this._fz = fz;
    this.jobs.run();

    if (!this.last) this.last = new Vector3(px, 0, pz);
    else if (Math.hypot(px - this.last.x, pz - this.last.z) > 120) {
      this.fill = true; this.filling = 0;
      for (let i = 0; i < CARS; i++) if (this.cars[i].active) this.free(this.cars[i], i);
    }
    this.last.set(px, 0, pz);

    // hash of everything solid on the road
    const h = this.hash;
    h.clear();
    const load = this.load;
    load.clear();
    for (let i = 0; i < this.total; i++) {
      const c = this.cars[i];
      if (!c.active) continue;
      h.add(i, c.x, c.z);
      const d = c.conn ? c.next : c.d;
      load.set(d, (load.get(d) ?? 0) + c.half * 2 + 2);
    }
    this.nStatic = 0;
    const list = game.vehicles?.list;
    if (list) for (let i = 0; i < list.length && this.nStatic < 64; i++) {
      const v = list[i];
      if ((v === P.vehicle && P.mode !== 'foot') || v.type === 'boat') continue;
      const s = this.statics[this.nStatic];
      s.x = v.pos.x; s.y = v.pos.y; s.z = v.pos.z; s.hx = headX(v.yaw); s.hz = headZ(v.yaw); s.v = 0;
      shape(s, v.kind ?? 0);
      h.add(this.total + this.nStatic++, s.x, s.z);
    }

    const pl = this._player || (this._player = { on: false, x: 0, y: 0, z: 0, r: 2 });
    pl.on = P.pos.y > -1 && P.mode !== 'boat'; pl.x = P.pos.x; pl.y = P.pos.y; pl.z = P.pos.z; pl.r = P.mode === 'car' ? 2.6 : 1.7;

    // spawn, as many as the streets here carry
    if (this.fill || this.frame % 20 === 0) this.target = this._density(px, pz);
    if (this.fill && this.target > 0 && ready(game, px, pz)) {
      this.fill = false;
      this.filling = 6000;
      this.jobs.add(this._fillJob());
    }
    this.above = P.pos.y > DOWN;
    if (!this.filling) this._spawn(8, false);

    let below = 0;
    for (let i = 0; i < this.total; i++) {
      const c = this.cars[i];
      if (!c.active) continue;
      const dx = c.x - px, dz = c.z - pz, dist2 = dx * dx + dz * dz;
      c.age += dt;
      if (i < CARS) {
        const behind = dx * fx + dz * fz < -0.3 * Math.sqrt(dist2);
        if (dist2 > 480 * 480 || (dist2 > 350 * 350 && behind) || (c.knocked && behind && (dist2 > 220 * 220 || (c.age > 30 && dist2 > 900)))
          || (c.waited > 30 && !c.atLight && behind && dist2 > 2500)
          || (c.waited > 45 && this._offScreen(c))           // stuck for good: only ever where no one is looking
          || (dist2 > 150 * 150 && ((this.frame + i) & 31) === 0 && !ready(game, c.x, c.z))) { this.free(c, i); continue; }
        // more went down than are wanted: the ones no one is looking at go
        if (c.y < DOWN && ++below > LOWER_CAP && this.above && this._offScreen(c)) { this.free(c, i); continue; }
      }
      if (c.knocked) this._knocked(c, dt);
      else this._drive(c, i, dt, pl, dist2 < 8100);
      if (!c.active) continue;
      if (dist2 < 900 && P.mode !== 'boat') this._contact(c, P, dt);
      if (i < CARS) putSloped(this.mesh.instanceMatrix.array, i, c.x, c.y, c.z, c.hx * FORWARD, c.hz * FORWARD, c.slope * FORWARD);
    }
    this.below = below;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.buses.update(dt);
    this.parked.update(px, pz);
    if (P.mode !== 'boat') this.parked.near(px, pz, 30, c => this._contact(c, P, dt));
  }

  /** Removes the nearest car within r of pos and describes it, so vehicles.js can make it drivable. */
  takeNearest(pos, r) {
    if (pos.y < -5.5) return null; // from the subway; a dip's floor is at -4.9
    let best = -1, bd = r * r;
    for (let i = 0; i < CARS; i++) {
      const c = this.cars[i];
      if (!c.active || Math.abs(pos.y - c.y) > 2.5) continue; // not from a platform or a deck above or below
      const d = (c.x - pos.x) ** 2 + (c.z - pos.z) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    const kerb = Math.abs(pos.y) > 2.5 ? null : this.parked.take(pos.x, pos.z, Math.sqrt(bd)); // one at the kerb that is nearer
    if (kerb) return kerb;
    if (best < 0) return null;
    const c = this.cars[best];
    const res = { x: c.x, y: c.y, z: c.z, yaw: yawOf(c.hx, c.hz), color: c.color, kind: c.kind };
    if (!c.knocked && c.y < 1) this.game.people?.driverOut?.(c.x, c.z, c.hx, c.hz); // nobody gets out onto a ramp or a deck
    this.free(c, best);
    return res;
  }

  /** fn(x, z, radius, vx, vz, y) for every car circle within r of (x, z). */
  obstacles(x, z, r, fn) {
    for (let i = 0; i < this.total; i++) {
      const c = this.cars[i];
      if (!c.active || (c.x - x) ** 2 + (c.z - z) ** 2 > (r + 8) ** 2) continue;
      const m = c.half - 1.1;
      for (let k = -m; k <= m + 0.01; k += c.type ? m / 2 : m * 2) fn(c.x + c.hx * k, c.z + c.hz * k, 1.15 + c.dw, c.vx, c.vz, c.y);
    }
    this.parked.near(x, z, r + 3, c => { const m = c.half - 1.15; for (let k = -1; k <= 1; k += 2) fn(c.x + c.hx * m * k, c.z + c.hz * m * k, 1.1 + c.dw, 0, 0, c.y); });
  }
}

/**
 * Cars parked along residential streets: not agents, only instances. Where they stand follows from the street
 * itself, so they are the same every time you come back.
 */
class Parked {
  constructor(traffic) {
    this.traffic = traffic;
    this.slots = new Map();            // edge id -> [x, z, hx, hz, paint, kind] * n
    this.taken = new Set();            // positions the player drove off from
    this.pos = new Float32Array(PARKED * 4);
    this.y = new Float32Array(PARKED); // road height under each parked car
    this.paint = new Int32Array(PARKED);
    this.kind = new Uint8Array(PARKED);
    this.nextKind = new Uint8Array(PARKED);
    this.nextPos = new Float32Array(PARKED * 4);
    this.nextPaint = new Int32Array(PARKED);
    this.nextY = new Float32Array(PARKED);
    this.building = false; this.token = 0;
    this.n = 0; this.x = 1e9; this.z = 1e9; this.version = -1;
    this.car = { x: 0, y: 0, z: 0, hx: 0, hz: 1, half: 2.3, dw: 0, kind: 0, vx: 0, vz: 0, v: 0, type: 2 };
    const geo = body.fleetGeometry({ low: true });
    this.tint = new InstancedBufferAttribute(new Float32Array(PARKED * 4).fill(1), 4);
    geo.setAttribute('tint', this.tint);
    this.mesh = instanced(traffic.game.scene, geo, PARKED, body.fleetMaterial({ low: true }));
    this.colour = new Color();
  }

  drop(i) { this.slots.delete(i); }

  _edge(i) {
    const T = this.traffic, g = T.graph, e = g.edges[i], col = T.game.col, out = [];
    let a = this.slots.get(i);
    if (a && a.e === e) return a;
    if (parking(e)) {
      const p = e.pts, off = e.w / 2 - 1.05;
      const from = T.trim[e.a] + 5, to = e.len - T.trim[e.b] - 5;
      let s0 = 0;
      for (let k = 0; k + 3 < p.length; k += 2) {
        const dx = p[k + 2] - p[k], dz = p[k + 3] - p[k + 1], l = Math.hypot(dx, dz) || 1, tx = dx / l, tz = dz / l;
        for (let s = Math.max(2.6, from - s0); s < Math.min(l - 2.6, to - s0); s += 6.2) {
          for (let side = -1; side <= 1; side += 2) {
            const x = p[k] + tx * s - tz * off * side, z = p[k + 1] + tz * s + tx * off * side;
            if (e.lv && Math.abs(level.at(e, s0 + s)) > 0.3) continue; // not on a ramp or a deck
            if (T.game.train?.crossings?.at(x, z, 4)) continue;
            const h = hash(x, z);
            if ((h & 7) > 3 || (col && !(Math.abs(col.floor(x, z, 0.6)) < 0.08))) continue; // half the spaces free; on the road only
            const way = e.oneway ? 1 : side;
            out.push(x, z, tx * way, tz * way, (h >>> 3) % PAINT.length, kindOf(hash(z, x) / 4294967296, x, z));
          }
        }
        s0 += l;
      }
    }
    this.slots.set(i, a = Float32Array.from(out));
    a.e = e;
    return a;
  }

  update(px, pz) {
    const T = this.traffic;
    if (this.building || (Math.hypot(px - this.x, pz - this.z) < 25 && T.version === this.version)) return;
    if (!ready(T.game, px, pz)) return;
    this.x = px; this.z = pz; this.version = T.version;
    this.building = true;
    T.jobs.add(this._build(px, pz));
  }

  *_build(px, pz) {
    const T = this.traffic, token = this.token, pos = this.nextPos, paint = this.nextPaint, high = this.nextY, kinds = this.nextKind;
    const cx = Math.floor(px / 128), cz = Math.floor(pz / 128), others = T.game.vehicles?.list ?? [];
    let n = 0, k = 0;
    // nearest cells first, so the limit is spent close by
    for (let ring = 0; ring <= 2; ring++) for (let i = -ring; i <= ring; i++) for (let j = -ring; j <= ring; j++) {
      if (Math.max(Math.abs(i), Math.abs(j)) !== ring) continue;
      for (const e of T.cells.get(cellKey((cx + i) * 128, (cz + j) * 128))?.list.slice() ?? []) {
        if ((++k & 3) === 0) yield;
        if (!T.known(e)) continue;
        const mx = T.graph.edges[e].pts[0], mz = T.graph.edges[e].pts[1];
        if (!ready(T.game, mx, mz)) continue;
        const a = this._edge(e);
        for (let q = 0; q < a.length && n < PARKED; q += 6) {
          const x = a[q], z = a[q + 1];
          if ((x - px) ** 2 + (z - pz) ** 2 > PARK_R * PARK_R || this.taken.has(nodeKey(x, z))) continue;
          if (T.game.city.shops?.mouth(x, z)) continue; // not across a drive-through
          let clash = false;
          for (let v = 0; v < others.length; v++) if ((others[v].pos.x - x) ** 2 + (others[v].pos.z - z) ** 2 < 20) { clash = true; break; }
          // nor into one already parked from the next street over
          for (let v = 0; v < n && !clash; v++) {
            const dx = pos[v * 4] - x, dz = pos[v * 4 + 1] - z;
            if (dx * dx + dz * dz > 30) continue;
            const one = KINDS[a[q + 5]], two = KINDS[kinds[v]];
            clash = dx * dx + dz * dz < 11 || (Math.abs(dx * a[q + 2] + dz * a[q + 3]) < (one.length + two.length) / 2 + 0.1 && Math.abs(dz * a[q + 2] - dx * a[q + 3]) < (one.width + two.width) / 2 + 0.09);
          }
          if (clash) continue;
          pos[n * 4] = x; pos[n * 4 + 1] = z; pos[n * 4 + 2] = a[q + 2]; pos[n * 4 + 3] = a[q + 3];
          high[n] = 0; // only ground-level spots are taken (see _edge)
          kinds[n] = a[q + 5];
          paint[n++] = a[q + 5] === TAXI ? TAXI_PAINT : PAINT[a[q + 4]];
        }
      }
    }
    yield;
    this.building = false;
    if (token !== this.token) { this.version = -1; return; } // a car was driven off meanwhile: again
    this.nextPos = this.pos; this.pos = pos; this.nextPaint = this.paint; this.paint = paint; this.nextY = this.y; this.y = high; this.nextKind = this.kind; this.kind = kinds;
    for (let i = 0; i < n; i++) {
      putMatrix(this.mesh.instanceMatrix.array, i, pos[i * 4], high[i], pos[i * 4 + 1], pos[i * 4 + 2] * FORWARD, pos[i * 4 + 3] * FORWARD);
      this.colour.setHex(paint[i]);
      this.tint.setXYZW(i, this.colour.r, this.colour.g, this.colour.b, kinds[i]);
    }
    this.n = n;
    this.mesh.count = Math.max(1, n);
    if (!n) this.mesh.instanceMatrix.array.fill(0, 0, 16);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.tint.needsUpdate = true;
  }

  near(x, z, r, fn) {
    const p = this.pos, c = this.car;
    for (let i = 0; i < this.n; i++) {
      const dx = p[i * 4] - x, dz = p[i * 4 + 1] - z;
      if (dx * dx + dz * dz > r * r) continue;
      c.x = p[i * 4]; c.y = this.y[i]; c.z = p[i * 4 + 1]; c.hx = p[i * 4 + 2]; c.hz = p[i * 4 + 3]; c.vx = c.vz = 0;
      shape(c, this.kind[i]);
      fn(c);
    }
  }

  take(x, z, r) {
    let best = -1, bd = r * r;
    for (let i = 0; i < this.n; i++) {
      const d = (this.pos[i * 4] - x) ** 2 + (this.pos[i * 4 + 1] - z) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    if (best < 0) return null;
    const px = this.pos[best * 4], pz = this.pos[best * 4 + 1];
    const res = { x: px, y: this.y[best], z: pz, yaw: yawOf(this.pos[best * 4 + 2], this.pos[best * 4 + 3]), color: this.paint[best], kind: this.kind[best] };
    this.taken.add(nodeKey(px, pz));
    this.version = -1;
    this.token++;
    this.pos[best * 4] = 1e9;
    this.mesh.instanceMatrix.array.fill(0, best * 16, best * 16 + 16);
    this.mesh.instanceMatrix.needsUpdate = true;
    return res;
  }
}

function hash(x, z) {
  const h = Math.imul(Math.round(x * 2) | 0, 73856093) ^ Math.imul(Math.round(z * 2) | 0, 19349663);
  return Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 0;
}
function markKey(x, z) { return (Math.floor(x / 64) + 4096) * 16384 + Math.floor(z / 64) + 4096; }
function cellKey(x, z) { return (Math.floor(x / 128) + 512) * 4096 + Math.floor(z / 128) + 512; }
