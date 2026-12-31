// CTA buses: a few real routes over the road graph, stops with shelters, and passengers can ride.
// Buses are agents inside Traffic (same driving code); this file owns routes, stops, meshes and boarding.
import {
  BufferGeometry, BufferAttribute, InstancedMesh, DynamicDrawUsage, MeshLambertMaterial, Color, Vector3,
  PlaneGeometry, InstancedBufferAttribute, MeshBasicNodeMaterial, MeshLambertNodeMaterial,
} from 'three/webgpu';
import { attribute, texture, uv, mix } from 'three/tsl';
import { makeTextAtlas } from './signs.js';
import { culled } from './cull.js';
import { putMatrix, putSloped, FORWARD, yawOf, addInteract, nodeKey } from './traffic.js';

/** Merged geometry from coloured boxes: [cx,cy,cz, sx,sy,sz, hex]. */
export function boxes(list) {
  const F = [[0, 1, 1], [0, -1, 1], [1, 1, 2], [1, -1, 2], [2, 1, 0], [2, -1, 0]];
  const pos = new Float32Array(list.length * 108), nor = new Float32Array(list.length * 108), colr = new Float32Array(list.length * 108);
  const c = new Color();
  let o = 0;
  for (const [x, y, z, sx, sy, sz, hex] of list) {
    const ctr = [x, y, z], half = [sx / 2, sy / 2, sz / 2];
    c.setHex(hex);
    for (const [axis, sign] of F) {
      const u = (axis + 1) % 3, v = (axis + 2) % 3;
      const quad = sign > 0 ? [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]] : [[-1, -1], [1, 1], [1, -1], [-1, -1], [-1, 1], [1, 1]];
      for (const [a, b] of quad) {
        const p = ctr.slice();
        p[axis] += sign * half[axis]; p[u] += a * half[u]; p[v] += b * half[v];
        pos.set(p, o); nor[o + axis] = sign; colr[o] = c.r; colr[o + 1] = c.g; colr[o + 2] = c.b;
        o += 3;
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3));
  g.setAttribute('normal', new BufferAttribute(nor, 3));
  g.setAttribute('color', new BufferAttribute(colr, 3));
  return g;
}

/** Appends flat-shaded triangles ([[x,y,z] x3, hex]) to a boxes() geometry. */
export function addTriangles(geo, tris) {
  const n = geo.attributes.position.count, total = n + tris.length * 3;
  const arr = ['position', 'normal', 'color'].map(k => { const a = new Float32Array(total * 3); a.set(geo.attributes[k].array); return a; });
  const [pos, nor, colr] = arr, c = new Color();
  let o = n * 3;
  for (const [a, b, d, hex] of tris) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
    let x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    const l = Math.hypot(x, y, z) || 1;
    c.setHex(hex);
    for (const p of [a, b, d]) { pos.set(p, o); nor[o] = x / l; nor[o + 1] = y / l; nor[o + 2] = z / l; colr[o] = c.r; colr[o + 1] = c.g; colr[o + 2] = c.b; o += 3; }
  }
  ['position', 'normal', 'color'].forEach((k, i) => geo.setAttribute(k, new BufferAttribute(arr[i], 3)));
  return geo;
}

/** A wheel on an axle along x, with a lighter hub on the outer face. */
export function wheel(tris, x, y, z, r, w, sides, tyre = 0x17181a, hub = 0x8b9096) {
  const out = Math.sign(x) || 1, face = x + out * w / 2, back = x - out * w / 2;
  const quad = (a, b, c, d, hex) => tris.push([a, b, c, hex], [a, c, d, hex]);
  for (let i = 0; i < sides; i++) {
    const t0 = i / sides * Math.PI * 2, t1 = (i + 1) / sides * Math.PI * 2;
    const p = (fx, t, k = 1) => [fx, y + Math.sin(t) * r * k, z + Math.cos(t) * r * k];
    const flip = (a, b, c, hex) => tris.push(out > 0 ? [a, b, c, hex] : [a, c, b, hex]);
    if (out > 0) quad(p(back, t0), p(back, t1), p(face, t1), p(face, t0), tyre);
    else quad(p(face, t0), p(face, t1), p(back, t1), p(back, t0), tyre);
    flip([face, y, z], p(face, t1), p(face, t0), tyre);
    flip([face + out * 0.01, y, z], p(face + out * 0.01, t1, 0.5), p(face + out * 0.01, t0, 0.5), hub);
  }
}

/** Drawn only where it can be seen (cull.js): the mesh returned is written to but is not itself in the scene. */
export function instanced(scene, geo, count, mat, shadow = true) {
  const m = new InstancedMesh(geo, mat ?? new MeshLambertMaterial({ vertexColors: true }), count);
  m.instanceMatrix.setUsage(DynamicDrawUsage);
  m.instanceMatrix.array.fill(0);
  m.frustumCulled = false; m.castShadow = shadow; m.receiveShadow = true;
  if (scene) culled(scene, m);
  return m;
}

/** Lit text panels in one instanced draw call: any instance can show any label of the atlas. */
export function signBoards(scene, labels, count) {
  const atlas = typeof document === 'undefined' ? null : makeTextAtlas(labels);
  const geo = new PlaneGeometry(1, 1);
  const rect = new InstancedBufferAttribute(new Float32Array(count * 4), 4);
  rect.setUsage(DynamicDrawUsage);
  geo.setAttribute('rect', rect);
  const mat = new MeshBasicNodeMaterial();
  if (atlas) { const r = attribute('rect', 'vec4'); mat.colorNode = texture(atlas.texture, mix(r.xy, r.zw, uv())); }
  mat.alphaTest = 0.4; // labels drawn on a clear background are cut out: lamps, logos, lettering
  const mesh = instanced(null, geo, count, mat, false);
  mesh.receiveShadow = false;
  if (scene) culled(scene, mesh);
  const m = mesh.instanceMatrix.array, shown = new Int16Array(count).fill(-1);
  return {
    mesh, shown,
    label(i, l) {
      if (shown[i] === l) return;
      shown[i] = l;
      if (atlas) { const r = atlas.uv(l); rect.array[i * 4] = r[0]; rect.array[i * 4 + 1] = r[1]; rect.array[i * 4 + 2] = r[2]; rect.array[i * 4 + 3] = r[3]; rect.needsUpdate = true; }
    },
    /** Panel of w x h metres centred at (x,y,z), facing the horizontal unit normal (nx,nz); text reads left to right. */
    place(i, x, y, z, nx, nz, w, h) {
      const o = i * 16;
      m[o] = nz * w; m[o + 1] = 0; m[o + 2] = -nx * w; m[o + 3] = 0;
      m[o + 4] = 0; m[o + 5] = h; m[o + 6] = 0; m[o + 7] = 0;
      m[o + 8] = nx; m[o + 9] = 0; m[o + 10] = nz; m[o + 11] = 0;
      m[o + 12] = x; m[o + 13] = y; m[o + 14] = z; m[o + 15] = 1;
    },
    hide(i, n = 1) { m.fill(0, i * 16, (i + n) * 16); },
    dirty() { mesh.instanceMatrix.needsUpdate = true; },
  };
}

/** See-through panes that move with `body` (they share its instance matrices). */
export function glazing(scene, body, list) {
  const mat = new MeshLambertMaterial({ color: 0xa9cfe0, transparent: true, opacity: 0.2, depthWrite: false });
  const g = instanced(scene, boxes(list), body.count, mat, false);
  g.instanceMatrix = body.instanceMatrix;
  return g;
}

/** "N Michigan Ave" -> "Michigan" */
const shortStreet = s => s && s.replace(/^[NSEW] /, '').replace(/ (Ave|Avenue|St|Street|Blvd|Dr|Drive|Pl)\.?$/, '');

const at = (lon, lat) => [(lon + 87.626) * 82873, (41.889 - lat) * 111080];
// Real routes on their real streets; dest[0] is shown on the way out to the far waypoint, dest[1] on the way back.
const ROUTES = [
  { name: '3 King Drive', per: 3, dest: ['Fairbanks/Ontario', '95th/St. Lawrence'], far: (x, z) => -z, on: /Michigan/,
    via: [at(-87.6244, 41.8735), at(-87.6243, 41.8840), at(-87.6241, 41.8975), at(-87.6243, 41.8840)] },
  { name: '36 Broadway', per: 3, dest: ['Clark/Arthur', 'Polk/Clark'], far: (x, z) => -z, on: /State/,
    via: [at(-87.6277, 41.8755), at(-87.6280, 41.8860), at(-87.6283, 41.8960), at(-87.6280, 41.8860)] },
  { name: '20 Madison', per: 3, dest: ['Austin', 'Columbus/Randolph'], far: x => -x, on: /Madison|Washington/,
    via: [at(-87.6255, 41.8820), at(-87.6335, 41.8821), at(-87.6335, 41.8832), at(-87.6255, 41.8833)] },
];
// the shelter's bench and the stop sign's pole in model space; signs are drawn this near, the nearest this many
export const BENCH_X = -0.27;
const SIGN_X = 0.5, SIGN_Z = 2.4, SIGN_RANGE = 150, SIGNS = 40, SIGN_PANELS = 14;
const compass = (hx, hz) => (Math.abs(hx) > Math.abs(hz) ? (hx > 0 ? 'Eastbound' : 'Westbound') : hz > 0 ? 'Southbound' : 'Northbound');
const HALF = 6, DWELL = 9, BUS_PANELS = 24, SHELTERS = 96, ASLEEP = 6.5; // m/s a bus makes while its streets are unloaded
// where a shelter may stand, tried from its own spot outwards: along the street, then across the pavement
const ALONG = [0, 3, -3, 6, -6, 9, -9, 13, -13, 18, -18, 24, -24], OUT = [0, -0.6, 0.7, -1.2, 1.4, 2.2, 3.2, 4.4, 5.6, 7, 8.5];
// the shelter's and sign's footprint in model space, and how far behind them no road may be
const FOOT_X = [-0.62, 0, 0.62], FOOT_Z = [-1.7, -0.85, 0, 0.85, 1.7, 2.45], BEHIND = [-1.6, -2.6, -3.6];

export class Buses {
  constructor(game, traffic) {
    this.game = game; this.traffic = traffic;
    // a route is found over the streets the first time they are all loaded, and kept by position from then on
    this.routes = ROUTES.map(r => ({ ...r, edges: null, stops: [], keys: null, cum: null, busy: false, token: 0, total: 0, turn: 0, live: false, prog: null, version: -1 }));
    this.count = this.routes.reduce((n, r) => n + r.per, 0);
    this.shown = 0;
    this.flags = []; this.flagT = 0; // stop signs: {x, y, z, hx, hz, lines: [name label, direction label]}
    this.pending = []; this.placed = []; this.placing = false; this.placeT = 0;   // shelters still to be stood
    this.riding = null;
    this.near = null;
    this.seat = { pos: new Vector3(), yaw: 0, interior: true };
    this._v = new Vector3();
    addInteract(game, p => this._interact(p));
  }

  *_nearNode(x, z) {
    const g = this.traffic.graph;
    let best = -1, bd = Infinity, k = 0;
    for (const n of this.traffic.nodeAt.values()) {
      if ((++k & 511) === 0) yield;
      if (!g.out[n].length || (g.ny && Math.abs(g.ny[n]) > 0.5)) continue; // a route is not pinned to a deck
      const d = (g.nx[n] - x) ** 2 + (g.nz[n] - z) ** 2;
      // only nodes on a real street, so routes can pass through
      if (d < bd && g.out[n].some(o => this.traffic.good[o] && g.edges[o >> 1].cls >= 2 && g.edges[o >> 1].cls <= 5)) { bd = d; best = n; }
    }
    return bd < 300 * 300 ? best : -1;
  }

  /** Dijkstra over directed edges (no U-turns) through the waypoints, closing back on the start. */
  *_route(via, on) {
    const T = this.traffic, g = T.graph;
    // keep to the route's own street(s); side streets only where a turn-around needs them
    const off = !on ? () => 1 : e => on.test(e.name ?? '') ? 1 : 4;
    const nodes = [];
    for (const [x, z] of via) { const n = yield* this._nearNode(x, z); if (n >= 0) nodes.push(n); }
    if (nodes.length < 2) return null;
    const first = g.out[nodes[0]].find(o => T.good[o]);
    if (first === undefined) return null;
    const route = [first];
    const leg = function* (goalTest) {
      let popped = 0;
      const start = route[route.length - 1];
      const dist = new Map([[start, 0]]), prev = new Map(), heap = [[0, start]];
      while (heap.length) {
        const [d, u] = pop(heap);
        if ((++popped & 127) === 0) yield;
        if (d > dist.get(u)) continue;
        if (goalTest(u, start)) {
          const path = [];
          for (let e = u; e !== start; e = prev.get(e)) path.push(e);
          route.push(...path.reverse());
          return true;
        }
        for (const o of g.out[T.endNode(u)]) {
          if (!T.good[o] || (o >> 1) === (u >> 1) || !T.known(o >> 1)) continue;
          const e = g.edges[o >> 1];
          const nd = d + e.len * (e.cls >= 2 && e.cls <= 4 ? 1 : 2.5) * off(e) + 8;
          if (nd < (dist.get(o) ?? Infinity)) { dist.set(o, nd); prev.set(o, u); push(heap, [nd, o]); }
        }
      }
      return false;
    };
    for (let i = 1; i < nodes.length; i++) if (!(yield* leg(u => T.endNode(u) === nodes[i]))) return null;
    // close the cycle: arrive back onto the first edge
    if (!(yield* leg((u, s) => u !== s && g.out[T.endNode(u)].includes(first) && (u >> 1) !== (first >> 1)))) return null;
    return route;
  }

  *_stops(edges) {
    const T = this.traffic, stops = [];
    let since = 150;
    for (let ri = 0; ri < edges.length; ri++) {
      if ((ri & 7) === 7) yield;
      const d = edges[ri];
      if (!T.known(d >> 1)) return [];
      const lane = T.lanes(d) - 1, P = T.path(d, lane);
      since += P.len;
      if (since < 260 || P.len - P.t0 - P.t1 < 22 || T.graph.edges[d >> 1].lv) continue; // no stops on ramps or decks
      // short of the stop line, never on a crosswalk or inside a junction
      // (far from the player the crossing is not painted yet, so leave room for one anyway)
      const owner = T.graph.owner, line = owner[T.endNode(d)] >= 0 ? Math.max(T.stopLine(d), T.trim[T.endNode(d)] + 9) : T.stopLine(d);
      if (owner[T.startNode(d)] >= 0 && owner[T.startNode(d)] === owner[T.endNode(d)]) continue;
      const s = Math.min(P.len - P.t1 - HALF - 5, line < 0 ? Infinity : P.len - line - HALF - 3);
      if (s < P.t0 + HALF + 2) continue;
      const q = T.sample(P, s, { x: 0, z: 0, tx: 0, tz: 0 });
      const curb = T.graph.edges[d >> 1].w / 2 - T.laneOffset(d, lane) + 2.2;
      stops.push({ ri, s, x: q.x - q.tz * curb, z: q.z + q.tx * curb, hx: q.tx, hz: q.tz });
      since = 0;
    }
    return stops;
  }

  attach(cars, base) {
    this.cars = cars; this.base = base;
    this.agents = [];
    let k = base;
    for (const r of this.routes) {
      for (let j = 0; j < r.per; j++) {
        const c = cars[k++];
        c.type = 1; c.half = HALF; c.name = r.name; c.line = r; c.doors = 0; c.ns = 0;
        c.slot = this.agents.length;
        this.agents.push(c);
      }
    }
    this._meshes();
  }

  /** The streets at every waypoint of the route are in the graph. */
  *_loaded(r) {
    const g = this.traffic.graph;
    for (const [x, z] of r.via) {
      const n = yield* this._nearNode(x, z);
      if (n < 0 || (g.nx[n] - x) ** 2 + (g.nz[n] - z) ** 2 > 150 * 150) return false;
    }
    return true;
  }

  /** First time: find the way, its stops, and where on it each node lies. */
  *_build(r) {
    const T = this.traffic, g = T.graph;
    if (!(yield* this._loaded(r))) return false;
    const edges = yield* this._route(r.via, r.on);
    if (!edges || edges.length < 4 || edges.some(d => !T.known(d >> 1))) return false;
    const stops = yield* this._stops(edges);
    if (!stops.length) return false;
    const keys = new Float64Array(edges.length * 3), cum = new Float32Array(edges.length + 1);
    let best = -Infinity;
    for (let i = 0; i < edges.length; i++) {
      const d = edges[i];
      if (!T.known(d >> 1)) return false;
      const a = T.startNode(d), b = T.endNode(d), e = g.edges[d >> 1], v = r.far(g.nx[b], g.nz[b]);
      keys[i * 3] = nodeKey(g.nx[a], g.nz[a]); keys[i * 3 + 1] = nodeKey(g.nx[b], g.nz[b]); keys[i * 3 + 2] = e.len;
      cum[i + 1] = cum[i] + e.len;
      if (v > best) { best = v; r.turn = i; }
    }
    r.edges = Int32Array.from(edges); r.stops = stops; r.keys = keys; r.cum = cum;
    r.total = cum[edges.length];
    r.prog = Array.from({ length: r.per }, (_, j) => (j + 0.37) / r.per * r.total);
    this._shelters(r);
    return true;
  }

  /** Looks the stored way up again in the graph; false until all of it is loaded. */
  *_resolve(r) {
    const T = this.traffic, g = T.graph;
    for (let i = 0; i < r.edges.length; i++) {
      if ((i & 31) === 31) yield;
      const a = T.nodeAt.get(r.keys[i * 3]), b = T.nodeAt.get(r.keys[i * 3 + 1]);
      if (a === undefined || b === undefined) return false;
      let found = -1;
      for (const o of g.out[a]) if (T.good[o] && T.known(o >> 1) && T.endNode(o) === b && Math.abs(g.edges[o >> 1].len - r.keys[i * 3 + 2]) < 0.5) found = o;
      if (found < 0) return false;
      r.edges[i] = found;
    }
    return true;
  }

  /** Finds (or finds again) a route's way and puts its buses on it, unless streets are removed meanwhile. */
  *_wakeJob(r) {
    const token = r.token, inner = r.edges ? this._resolve(r) : this._build(r);
    for (;;) {
      const step = inner.next();
      if (token !== r.token) break;
      if (step.done) { if (step.value) this._wake(r); break; }
      yield;
    }
    r.busy = false;
  }

  /** Puts the route's buses on the road where they have got to. */
  _wake(r) {
    const T = this.traffic;
    for (const c of this.agents) {
      if (c.line !== r) continue;
      const j = this.agents.filter(o => o.line === r).indexOf(c);
      let ri = 0;
      while (ri < r.edges.length - 1 && r.cum[ri + 1] <= r.prog[j]) ri++;
      const d = r.edges[ri], lane = T.lanes(d) - 1, P = T.path(d, lane);
      c.route = r.edges; c.stops = r.stops; c.ri = ri; c.dwell = 0; c.doors = 0;
      T.place(c, d, lane, Math.max(P.t0, Math.min(P.len - P.t1, r.prog[j] - r.cum[ri])));
      c.ns = 0;
      while (c.ns < r.stops.length && (r.stops[c.ns].ri < ri || (r.stops[c.ns].ri === ri && r.stops[c.ns].s <= c.s))) c.ns++;
      c.ns %= r.stops.length;
    }
    r.live = true;
  }

  /** Called while the edges `gone` are still readable: routes using them leave the road but keep time. */
  drop(gone) {
    for (const r of this.routes) {
      r.token++; // a search half done may hold edges that are going
      if (!r.live || !r.edges.some(d => gone.has(d >> 1))) continue;
      let j = 0;
      for (const c of this.agents) {
        if (c.line !== r) continue;
        r.prog[j++] = (r.cum[c.ri] + Math.min(c.conn ? r.keys[c.ri * 3 + 2] : c.s, r.keys[c.ri * 3 + 2])) % r.total;
        if (this.riding === c) this._off();
        this.traffic.free(c, this.base + c.slot);
        this._hide(c);
      }
      r.live = false;
    }
  }

  _hide(c) {
    const i = c.slot;
    this.mesh.instanceMatrix.array.fill(0, i * 16, i * 16 + 16);
    this.door.instanceMatrix.array.fill(0, i * 64, i * 64 + 64);
    this.signs.hide(i * BUS_PANELS, BUS_PANELS);
    this.mesh.instanceMatrix.needsUpdate = this.door.instanceMatrix.needsUpdate = true;
    this.signs.dirty();
    if (this.near === c) this.near = null;
  }

  _routes(dt) {
    const T = this.traffic;
    for (const r of this.routes) {
      if (r.live) continue;
      if (r.prog) for (let j = 0; j < r.prog.length; j++) r.prog[j] = (r.prog[j] + ASLEEP * dt) % r.total;
      if (r.busy || r.version === T.version) continue;
      r.version = T.version;
      r.busy = true;
      T.jobs.add(this._wakeJob(r));
    }
  }

  /** A shelter for every stop, stood where it belongs once the ground there is loaded. */
  _shelters(r) {
    for (const s of r.stops) {
      s.shelter = this.shown < SHELTERS ? this.shown++ : -1; s.placed = null;
      s.line = r.ways + (s.ri < r.turn ? 0 : 1) * 4 + 'NESW'.indexOf(compass(s.hx, s.hz)[0]);
      s.route = r.number;
      this.pending.push(s);
    }
  }

  /** Stands the waiting shelters near the player on the pavement, a little at a time. */
  *_placeJob() {
    const city = this.game.city, P = this.game.player?.pos;
    for (let i = 0; i < this.pending.length; i++) {
      const s = this.pending[i];
      if (P && Math.hypot(s.x - P.x, s.z - P.z) > 420) continue;
      if (city.ready && !(city.ready(s.x - 30, s.z - 30) && city.ready(s.x + 30, s.z + 30) && city.ready(s.x - 30, s.z + 30) && city.ready(s.x + 30, s.z - 30))) continue;
      const props = this.propsNear(s.x, s.z, 34);
      let found = null;
      for (let a = 0; a < ALONG.length && !found && s.shelter >= 0; a++) {
        for (const out of OUT) {
          const x = s.x + s.hx * ALONG[a] - s.hz * out, z = s.z + s.hz * ALONG[a] + s.hx * out;
          if (!this.stopFault(s, x, z, props)) { found = { x, z }; break; }
        }
        yield;
      }
      this.pending.splice(i--, 1);
      // two routes calling at one place share its shelter and its sign
      const near = this.placed.find(o => Math.hypot(o.x - (found ?? s).x, o.z - (found ?? s).z) < (found ? 5 : 12));
      if (near) { this._flag(near.flag, s); continue; }
      if (found) {
        found.y = this.game.col?.floor(found.x, found.z, 0.6) ?? 0.12;
        s.placed = found;
        this.placed.push(found);
        putMatrix(this.shelters.instanceMatrix.array, s.shelter, found.x, found.y, found.z, s.hx, s.hz);
        this.shelters.instanceMatrix.needsUpdate = true;
        found.flag = { x: found.x + s.hz * SIGN_X + s.hx * SIGN_Z, z: found.z - s.hx * SIGN_X + s.hz * SIGN_Z, hx: s.hx, hz: s.hz, y: found.y, lines: [] };
      } else {
        // no room for a shelter: the sign alone
        const at = this._poleSpot(s, props);
        if (!at) continue;
        const flag = { ...at, hx: s.hx, hz: s.hz, lines: [] };
        this.placed.push(found = { x: at.x, z: at.z, y: at.y, flag });
      }
      this.flags.push(found.flag);
      this._flag(found.flag, s);
      yield;
    }
    this.placing = false;
  }

  /** Adds stop s's route and direction to a sign. */
  _flag(flag, s) {
    if (!flag || flag.lines.length >= 3 || flag.lines.some(([n, d]) => n === s.route && d === s.line)) return;
    flag.lines.push([s.route, s.line]);
    this.flagT = 0;
  }

  /** Where a sign's pole can stand by stop s: on the pavement, in nothing. */
  _poleSpot(s, props) {
    const col = this.game.col;
    if (!col) return { x: s.x, z: s.z, y: 0.12 };
    for (const along of ALONG) for (const out of OUT) {
      const x = s.x + s.hx * along - s.hz * out, z = s.z + s.hz * along + s.hx * out, y = col.floor(x, z, 0.6);
      if (!(y > 0.08 && y < 0.3) || col.push(this._v.set(x, y, z), 0.3, 0.55, 2.6) && Math.hypot(this._v.x - x, this._v.z - z) > 0.01) continue;
      let free = true;
      for (let i = 0; i < props.length && free; i += 3) free = Math.hypot(props[i] - x, props[i + 1] - z) > props[i + 2];
      if (free) return { x, y, z };
    }
    return null;
  }

  /** The signs near the player: a pole, and on both faces of the flag BUS STOP, then each route and where it goes. */
  _drawFlags() {
    const P = this.game.player?.pos;
    if (!P) return;
    const B = this.boards, poles = this.poles.instanceMatrix.array;
    let n = 0;
    for (let i = 0; i < this.flags.length && n < SIGNS; i++) {
      const f = this.flags[i];
      if (Math.abs(f.x - P.x) > SIGN_RANGE || Math.abs(f.z - P.z) > SIGN_RANGE) continue;
      putMatrix(poles, n, f.x, f.y, f.z, f.hx, f.hz);
      let k = n * SIGN_PANELS;
      for (const side of [1, -1]) {
        const x = f.x + f.hx * side * 0.035, z = f.z + f.hz * side * 0.035;
        let top = f.y + 3.05;
        const board = (label, h) => { B.label(k, label); B.place(k++, x, top - h / 2, z, f.hx * side, f.hz * side, 0.64, h); top -= h; };
        board(this.header, 0.2);
        for (const [name, dir] of f.lines) { board(name, 0.17); board(dir, 0.11); }
      }
      B.hide(k, (n + 1) * SIGN_PANELS - k);
      n++;
    }
    if (n < this.flagsShown) { B.hide(n * SIGN_PANELS, (this.flagsShown - n) * SIGN_PANELS); poles.fill(0, n * 16, this.flagsShown * 16); }
    this.flagsShown = n;
    B.dirty();
    this.poles.instanceMatrix.needsUpdate = true;
  }

  /** Trees, lamps and signal poles round (x, z), as [x, z, clearance, ...]. */
  propsNear(x, z, r) {
    const out = [];
    for (const t of this.game.city.tiles?.values() ?? []) {
      if (!t.props || x < t.x0 - r || x > t.x1 + r || z < t.z0 - r || z > t.z1 + r) continue;
      for (const kind of ['trees', 'lamps', 'signals', 'cans', 'drums', 'benches']) {
        const m = t.props[kind]?.m;
        for (let i = 0; m && i < m.length; i += 16) {
          const px = m[i + 12] + t.x0, pz = m[i + 14] + t.z0;
          if (Math.abs(px - x) < r && Math.abs(pz - z) < r) out.push(px, pz, kind === 'benches' ? 4.5 : kind === 'trees' ? 1.1 : kind === 'cans' || kind === 'drums' ? 0.45 : 0.3);
        }
      }
    }
    return out;
  }

  /**
   * What is wrong with standing stop s (its sign and shelter) at (x, z), or null. The shelter's curb side is model +x, the
   * left of travel: it must be on raised pavement with the road beside it, clear of walls, trees and poles, and not on a
   * strip with traffic behind it as well.
   */
  stopFault(s, x, z, props) {
    const col = this.game.col;
    if (!col) return null;
    const at = (mx, mz) => { this._v.set(x + s.hz * mx + s.hx * mz, 0, z - s.hx * mx + s.hz * mz); return this._v; };
    for (const mx of FOOT_X) for (const mz of FOOT_Z) {
      const q = at(mx, mz), y = col.floor(q.x, q.z, 0.6);
      if (!(y > 0.08 && y < 0.3)) return 'not on pavement';
      const qx = q.x, qz = q.z;
      q.y = 0.12;
      if (col.push(q, 0.2, 0.55, 2.6) && Math.hypot(q.x - qx, q.z - qz) > 0.01) return 'in a building or wall';
    }
    for (const mz of [-1.7, 0, 1.7]) {   // nothing between the road and its back: not inside a building
      const q = at(3.5, mz), ox = q.x, oz = q.z, b = at(-0.62, mz), dx = b.x - ox, dz = b.z - oz, l = Math.hypot(dx, dz);
      if (col.ray(ox, 1.4, oz, dx / l, 0, dz / l, l) < l - 0.01) return 'in a building or wall';
    }
    for (const mx of BEHIND) for (const mz of [-1.5, 0, 1.5]) { const q = at(mx, mz); if (col.floor(q.x, q.z, 0.6) < 0.08) return 'road on both sides'; }
    for (let i = 0; i < props.length; i += 3) {
      const dx = props[i] - x, dz = props[i + 1] - z, mx = dx * s.hz - dz * s.hx, mz = dx * s.hx + dz * s.hz;
      if (Math.hypot(Math.max(-0.6 - mx, 0, mx - 0.6), Math.max(-1.7 - mz, 0, mz - 2.55)) < props[i + 2]) return 'in a tree or pole';
    }
    return null;
  }

  _meshes() {
    const body = [], tris = [];
    const W = 2.6, L = 12, cream = 0xe9e6da, skirt = 0x9a9ea3, blue = 0x1b3f8f, red = 0xa3182a, black = 0x121316, trim = 0x2b2e33, seat = 0x33548c, chrome = 0xd5dade, amber = 0xe8891a, flag = 0xbf2234, canton = 0x2a3a7c;
    const AXLES = [2.85, -3.5]; // along the bus, both clear of the two doors
    const doors = [[-0.9, 0.5], [3.9, 5.3]];
    /** [a, b] minus the holes, in "along the bus" coordinates. */
    const split = (holes, a = -L / 2, b = L / 2) => {
      const out = [];
      for (const [h0, h1] of [...holes].sort((p, q) => p[0] - q[0])) { if (h0 > a) out.push([a, Math.min(h0, b)]); a = Math.max(a, h1); }
      if (b > a) out.push([a, b]);
      return out;
    };
    const arches = AXLES.map(c => [c - 0.62, c + 0.62]);
    const quad = (a, b, c, d, hex) => tris.push([a, b, c, hex], [a, c, d, hex]);
    body.push([0, 0.55, 0, W, 0.14, L, trim]);                                                 // floor
    body.push([0, 3.07, 0, W, 0.12, L, cream], [0, 3.17, 0, W - 0.3, 0.1, L - 0.4, cream]);    // roof
    body.push([0, 3.33, -1.9 * FORWARD, 2.0, 0.24, 4.6, cream], [0, 3.3, 2.4 * FORWARD, 1.7, 0.18, 2.6, cream]); // roof units
    // the front face is bowed in plan: these are its points, [x, how far it reaches past the body's end]
    const BOW = [[-1.3, 0], [-1.12, 0.12], [-0.6, 0.2], [0, 0.23], [0.6, 0.2], [1.12, 0.12], [1.3, 0]];
    const bow = (y0, y1, hex, out = 0, list = tris) => {
      for (let k = 0; k + 1 < BOW.length; k++) {
        const [x0, d0] = BOW[k], [x1, d1] = BOW[k + 1], z0 = (L / 2 + d0 + out) * FORWARD, z1 = (L / 2 + d1 + out) * FORWARD;
        // wound to face forward (-z)
        list.push([[x0, y0, z0], [x0, y1, z0], [x1, y1, z1], hex], [[x0, y0, z0], [x1, y1, z1], [x1, y0, z1], hex]);
      }
    };
    bow(0.5, 0.74, black, 0.04);          // bumper
    bow(0.74, 1.06, red);                 // red front panel
    bow(1.06, 1.46, cream);
    bow(1.46, 1.56, black, 0.01);         // windscreen surround
    bow(2.66, 3.13, cream);
    bow(2.7, 3.08, black, 0.012);         // destination box
    for (const [x, d] of BOW) if (Math.abs(x) > 1.2) body.push([x * 0.97, 2.1, (L / 2 + d) * FORWARD, 0.12, 1.14, 0.12, black]);
    for (const x of [-0.55, 0.45]) body.push([x, 1.72, (L / 2 + 0.25) * FORWARD, 0.05, 0.46, 0.02, black], [x + 0.2, 1.56, (L / 2 + 0.25) * FORWARD, 0.4, 0.03, 0.02, black]); // wipers
    for (const s of [-1, 1]) {
      const x = s * (W / 2 - 0.05), face = s * (W / 2 + 0.006), curb = s * FORWARD < 0, gaps = curb ? doors : [];
      const run = (holes, y, h, hex, out = 0, a0, a1) => { for (const [a, b] of split(holes, a0, a1)) body.push([x + s * out, y, (a + b) / 2 * FORWARD, 0.1, h, b - a, hex]); };
      run([...gaps, ...arches], 0.73, 0.44, skirt);
      run([...gaps, ...arches], 1.0, 0.1, cream);
      run(gaps, 1.3, 0.5, cream);
      run([], 2.86, 0.36, cream);
      run(gaps, 1.6, 0.1, black, 0.004);
      run([], 2.62, 0.14, black, 0.004);
      // blue and red stripes along the rear of the bus
      run([...gaps, ...arches], 1.29, 0.2, blue, 0.008, -L / 2, -0.9);
      run([...gaps, ...arches], 1.14, 0.07, red, 0.01, -L / 2, -0.9);
      for (let a = -L / 2 + 0.1; a <= L / 2; a += 1.45) if (!gaps.some(([p, q]) => a > p - 0.1 && a < q + 0.1)) body.push([x, 2.1, a * FORWARD, 0.11, 1.0, 0.13, black]);
      for (const [p, q] of gaps) for (const a of [p, q]) body.push([x, 1.6, a * FORWARD, 0.11, 2.15, 0.08, black]);
      for (const a of AXLES) {
        body.push([x, 1.09, a * FORWARD, 0.14, 0.08, 1.26, black]);
        for (const e of [-0.66, 0.66]) body.push([x, 0.78, (a + e) * FORWARD, 0.13, 0.58, 0.08, black]);
        wheel(tris, s * 1.12, 0.5, a * FORWARD, 0.5, 0.34, 14, 0x17181a, 0xb4b9be);
      }
      for (let z = -4.6; z < 3; z += 1.1) body.push([s * 0.82, 1.0, z, 0.8, 0.12, 0.5, seat], [s * 0.82, 1.4, z - 0.24 * FORWARD, 0.8, 0.7, 0.1, seat]);
      // flag above the front windows
      for (let k = 0; k < 5; k++) body.push([face, 2.93 - k * 0.05, 3.2 * FORWARD, 0.006, 0.05, 0.46, k & 1 ? 0xffffff : flag]);
      body.push([face + s * 0.002, 2.9, 3.32 * FORWARD, 0.006, 0.12, 0.22, canton]);
      // marker lamps, wing mirrors on stalks
      for (const a of [5.7, -5.7]) body.push([face, 2.86, a * FORWARD, 0.02, 0.08, 0.14, amber]);
      body.push([s * 1.42, 2.62, (L / 2 + 0.16) * FORWARD, 0.36, 0.05, 0.05, black], [s * 1.56, 2.36, (L / 2 + 0.18) * FORWARD, 0.14, 0.48, 0.14, black]);
    }
    { // rear end
      const z = -(L / 2) * FORWARD, e = -FORWARD;
      body.push([0, 1.1, z, W, 1.0, 0.12, cream], [0, 2.95, z, W, 0.34, 0.12, black], [0, 0.62, z + e * 0.07, W + 0.04, 0.24, 0.1, black]);
      body.push([0, 1.29, z + e * 0.062, W - 0.1, 0.2, 0.01, blue], [0, 1.14, z + e * 0.064, W - 0.1, 0.07, 0.01, red], [0, 1.64, z, W, 0.1, 0.13, black], [0, 2.25, z, 2.4, 0.5, 0.11, cream]);
      for (const px of [-1.24, 1.24]) body.push([px, 2.2, z, 0.12, 1.3, 0.12, black]);
    }
    // chrome bike rack folded against the front
    const rz = (L / 2 + 0.44) * FORWARD;
    for (const y of [0.72, 0.9, 1.12]) body.push([0, y, rz, 1.8, 0.045, 0.045, chrome]);
    for (const px of [-0.9, -0.3, 0.3, 0.9]) body.push([px, 0.92, rz, 0.045, 0.45, 0.045, chrome], [px, 0.72, (L / 2 + 0.33) * FORWARD, 0.045, 0.045, 0.22, chrome]);
    const n = Math.max(1, this.count);
    // livery per bus: the electric one swaps every paint colour for CTA's electric blue in the same draw call
    const geo = addTriangles(boxes(body), tris);
    const colour = geo.attributes.color.array, alt = Float32Array.from(colour), paints = [cream, skirt, red, blue].map(h => new Color(h)), eblue = new Color(0x1257d8);
    for (let i = 0; i < alt.length; i += 3) if (paints.some(c => Math.abs(c.r - colour[i]) + Math.abs(c.g - colour[i + 1]) + Math.abs(c.b - colour[i + 2]) < 1e-4)) { alt[i] = eblue.r; alt[i + 1] = eblue.g; alt[i + 2] = eblue.b; }
    geo.setAttribute('alt', new BufferAttribute(alt, 3));
    const electric = new Float32Array(n);
    this.electric = Math.min(n - 1, 7); // one of the fleet
    electric[this.electric] = 1;
    geo.setAttribute('electric', new InstancedBufferAttribute(electric, 1));
    const paint = new MeshLambertNodeMaterial();
    paint.colorNode = mix(attribute('color', 'vec3'), attribute('alt', 'vec3'), attribute('electric', 'float'));
    this.mesh = instanced(this.game.scene, geo, n, paint);
    const panes = [];
    for (const s of [-1, 1]) for (const [a, b] of split(s * FORWARD < 0 ? doors : [])) panes.push([s * (W / 2 - 0.05), 2.1, (a + b) / 2 * FORWARD, 0.02, 0.94, b - a, 0xffffff]);
    panes.push([0, 2.24, -(L / 2) * FORWARD, 2.36, 1.1, 0.02, 0xffffff]);
    const glass = glazing(this.game.scene, this.mesh, panes), screen = [];
    bow(1.56, 2.66, 0xffffff, -0.01, screen); // one-piece curved windscreen
    addTriangles(glass.geometry, screen);
    // destination signs, lamps, logos and lettering share one draw call
    const labels = [], lamp = '#ffab1a', dark = '#0c0c0e', clear = 'rgba(0,0,0,0)';
    for (const r of this.routes) {
      r.label = labels.length;
      for (const d of r.dest) labels.push({ text: `${r.name}  ${d}`.toUpperCase(), fg: lamp, bg: dark, w: 640, h: 80 }, { text: r.name.split(' ')[0], fg: lamp, bg: dark, w: 128, h: 96 });
    }
    this.extra = labels.length;
    for (const fg of ['#fff6da', '#ff2a1c', '#ff9d1c', '#1b4a96', '#c41f30']) labels.push({ text: '\u25CF', fg, bg: clear, w: 96, h: 96 }); // head, tail, turn, logo, ring
    labels.push({ text: 'cta', fg: '#ffffff', bg: clear, w: 96, h: 64 }, { text: '———√—— electric bus ——√———', fg: '#ffffff', bg: clear, w: 1280, h: 80 });
    this.signs = signBoards(this.game.scene, labels, n * BUS_PANELS);
    this.door = instanced(this.game.scene, boxes([[0, 1.75, 0, 0.06, 2.25, 0.68, 0x1c232b], [0, 1.75, 0, 0.08, 2.1, 0.07, 0xb9c0c6]]), n * 4);
    const sh = boxes([
      [-0.55, 1.35, -1.6, 0.09, 2.5, 0.09, dark], [-0.55, 1.35, 1.6, 0.09, 2.5, 0.09, dark], [0.45, 1.35, -1.6, 0.09, 2.5, 0.09, dark], [0.45, 1.35, 1.6, 0.09, 2.5, 0.09, dark],
      [-0.05, 2.65, 0, 1.4, 0.12, 3.6, dark], [-0.57, 1.5, 0, 0.04, 1.6, 3.1, 0x8fb0bf],
      [BENCH_X, 0.43, 0, 0.42, 0.05, 2.4, 0x6b4a32], [-0.5, 0.82, 0, 0.04, 0.15, 2.4, 0x6b4a32],
      ...[-1.1, 0, 1.1].map((z) => [BENCH_X, 0.205, z, 0.36, 0.41, 0.07, dark]),
    ]);
    this.shelters = instanced(this.game.scene, sh, SHELTERS);
    // stop signs: a slim pole and a blue and white flag, plain lettering
    const blueBg = '#1b3f8f', signs = [{ text: 'BUS STOP', fg: '#ffffff', bg: blueBg, w: 320, h: 100 }];
    this.header = 0;
    for (const r of this.routes) {
      r.number = signs.length;
      signs.push({ text: r.name, fg: blueBg, bg: '#ffffff', w: 320, h: 85 });
    }
    for (const r of this.routes) {
      r.ways = signs.length;
      for (const d of r.dest) for (const way of ['Northbound', 'Eastbound', 'Southbound', 'Westbound']) signs.push({ text: `${way} to ${d}`, fg: '#1a1a1a', bg: '#ffffff', w: 320, h: 55 });
    }
    this.boards = signBoards(this.game.scene, signs, SIGNS * SIGN_PANELS);
    this.poles = instanced(this.game.scene, boxes([[0, 1.45, 0, 0.07, 2.9, 0.05, 0x777b80]]), SIGNS);
    this.flagsShown = 0;
  }

  stopGap(c, i, dt) {
    const st = c.stops[c.ns];
    if (st.ri !== c.ri || c.conn) { c.doors = Math.max(0, c.doors - dt * 2); return 1e3; }
    const g = st.s - c.s;
    if (c.dwell > DWELL || g < -2) { c.ns = (c.ns + 1) % c.stops.length; c.dwell = 0; return 1e3; }
    if (g < 0.8 && c.v < 0.5) {
      c.dwell += dt; c.waited = 0;
      c.doors = c.dwell < DWELL - 1.2 ? Math.min(1, c.doors + dt * 2) : Math.max(0, c.doors - dt * 2);
      return 0;
    }
    return Math.max(0, g);
  }

  /** World position of a point given in bus space (side: + right of travel, along: + forward). */
  /** A point by the bus; y is measured from the road under it. */
  _local(c, side, along, y, out) {
    return out.set(c.x + c.hx * along - c.hz * side, c.y + c.slope * along + y, c.z + c.hz * along + c.hx * side);
  }

  update(dt) {
    if (!this.mesh) return;
    const P = this.game.player, a = this.agents;
    this._routes(dt);
    if ((this.flagT -= dt) <= 0) { this.flagT = 0.5; this._drawFlags(); }
    if (this.pending.length && !this.placing && (this.placeT -= dt) <= 0) {
      this.placeT = 1; this.placing = true;
      this.traffic.jobs.add(this._placeJob());
    }
    for (let i = 0; i < a.length; i++) {
      const c = a[i];
      if (!c.line.live) continue;
      putSloped(this.mesh.instanceMatrix.array, i, c.x, c.y, c.z, c.hx * FORWARD, c.hz * FORWARD, c.slope * FORWARD);
      for (let k = 0; k < 4; k++) {
        const along = (k < 2 ? 4.6 : -0.2) + (k & 1 ? 1 : -1) * (0.34 + c.doors * 0.62);
        const v = this._local(c, 1.3, along, 0, this._v);
        putSloped(this.door.instanceMatrix.array, i * 4 + k, v.x, v.y, v.z, c.hx, c.hz, c.slope);
      }
      this._signs(c, i * BUS_PANELS);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.door.instanceMatrix.needsUpdate = true;
    this.signs.dirty();
    this._ride();
    this.near = null;
    if (!this.riding && P.mode === 'foot' && !P.sitting) {
      for (let i = 0; i < a.length; i++) {
        const c = a[i];
        if (!c.line.live || c.doors < 0.8 || Math.abs(P.pos.y - c.y) >= 2) continue;
        const v = this._local(c, 2.0, 4.6, 0, this._v);
        const d = Math.min(Math.hypot(P.pos.x - v.x, P.pos.z - v.z), Math.hypot(P.pos.x - v.x + c.hx * 4.8, P.pos.z - v.z + c.hz * 4.8));
        if (d > 3) continue;
        this.near = c;
        this._hint(`F  board ${c.name} to ${this.dest(c)}`);
        break;
      }
    }
  }

  dest(c) { return c.line.dest[c.ri < c.line.turn ? 0 : 1]; }

  _signs(c, o) {
    const s = this.signs, l = c.line.label + (c.ri < c.line.turn ? 0 : 2), x = this.extra, v = this._v;
    let k = o;
    // side: +1 right of travel, -1 left; along and way likewise for the two ends
    const side = (sd, along, y, out, w, h, label) => {
      this._local(c, sd * out, along, 0, v);
      s.label(k, label); s.place(k++, v.x, y, v.z, -c.hz * sd, c.hx * sd, w, h);
    };
    const end = (way, across, y, out, w, h, label) => {
      this._local(c, across, way * out, 0, v);
      s.label(k, label); s.place(k++, v.x, y, v.z, c.hx * way, c.hz * way, w, h);
    };
    end(1, 0, 2.89, 6.27, 2.0, 0.3, l);                    // one amber line above the windscreen
    end(-1, 0, 2.95, 6.07, 0.55, 0.3, l + 1);              // route number on the back
    side(1, 2.2, 2.42, 1.31, 2.4, 0.3, l);                 // behind the glass on the kerb side
    side(-1, 2.2, 2.42, 1.31, 2.4, 0.3, l);
    for (const sd of [-1, 1]) {
      end(1, sd * 0.86, 0.92, 6.19, 0.34, 0.34, x);        // headlamp
      end(1, sd * 1.08, 0.92, 6.13, 0.3, 0.3, x + 2);      // round amber lamp beside it
      end(-1, sd * 1.05, 1.02, 6.07, 0.34, 0.34, x + 1);   // tail lamp
    }
    // round cta logo: red ring, blue disc, white letters
    const logo = (place, y, out, size) => {
      place(y, out, size * 2.25, x + 4); place(y, out + 0.004, size * 1.95, x + 3); place(y, out + 0.008, size * 0.8, x + 5);
    };
    logo((y, out, d, label) => end(1, -0.6, y, out, label === x + 5 ? d * 1.5 : d, d, label), 1.26, 6.215, 0.34);
    for (const sd of [-1, 1]) logo((y, out, d, label) => side(sd, 1.6, y, out, label === x + 5 ? d * 1.5 : d, d, label), 1.2, 1.315, 0.5);
    for (const sd of [-1, 1]) {
      if (c.slot === this.electric) side(sd, -1.2, 1.14, 1.315, 5.6, 0.36, x + 6);
      else s.hide(k++);
    }
  }

  /** Cross streets of a stop, from the map's street names. */
  stopName(st) {
    if (st.label !== undefined) return st.label;
    const city = this.game.city;
    if (!city.streetAt) return 'next stop';
    // from the road beside the stop, look ahead for the cross street
    const x = st.x + st.hz * 4, z = st.z - st.hx * 4, own = city.streetAt(x, z, 0);
    let cross = null;
    for (let k = 6; k <= 90 && !cross; k += 4) {
      for (const off of [-16, 16]) {
        const n = city.streetAt(x + st.hx * k - st.hz * off, z + st.hz * k + st.hx * off, 0);
        if (n && n !== own) { cross = n; break; }
      }
    }
    return st.label = [shortStreet(own), shortStreet(cross)].filter(Boolean).join('/') || 'next stop';
  }

  _hint(text) { const h = this.game.hud; if (h?.hint) h.hint(text); else h?.prompt?.(text); }

  _seat(c) {
    this._local(c, -0.82, -0.9, 0.62, this.seat.pos);
    this.seat.yaw = yawOf(c.hx, c.hz);
    return this.seat;
  }

  _interact(player) {
    const c = this.riding;
    if (c) {
      if (c.v > 1.5) { this.game.hud?.toast?.('Stop requested'); return true; }
      this._off();
      return true;
    }
    if (!this.near || this.near.doors < 0.5 || !player.sit) return false;
    this.riding = this.near;
    player.sit(this._seat(this.riding));
    this.said = -1;
    this.game.hud?.toast?.(`${this.riding.name} to ${this.dest(this.riding)}`);
    this.game.audio?.chime?.('door');
    return true;
  }

  _off() {
    const c = this.riding;
    this._local(c, 2.6, 4.6, 0.12, this._v);
    this.riding = null;
    this.game.player.stand?.(this._v.x, this._v.y, this._v.z);
  }

  // Player.syncSeat (called by the camera) follows the seat we move here.
  _ride() {
    const c = this.riding;
    if (!c) return;
    const P = this.game.player;
    if (P.sitting !== this.seat) { this.riding = null; return; }
    this._seat(c);
    const next = this.stopName(c.stops[c.ns]);
    if (c.ns !== this.said && c.doors < 0.1 && c.v > 3) { this.said = c.ns; this.game.hud?.toast?.(`Next stop: ${next}`); this.game.audio?.chime?.('cta'); }
    this._hint(`${c.name} to ${this.dest(c)},  next: ${next}\n${c.v < 1.5 ? 'F  get off' : 'F  request stop'}`);
  }
}

function push(h, v) {
  let i = h.push(v) - 1;
  while (i > 0) { const p = (i - 1) >> 1; if (h[p][0] <= v[0]) break; h[i] = h[p]; i = p; }
  h[i] = v;
}
function pop(h) {
  const top = h[0], v = h.pop();
  if (h.length) {
    let i = 0;
    for (;;) {
      let c = i * 2 + 1;
      if (c >= h.length) break;
      if (c + 1 < h.length && h[c + 1][0] < h[c][0]) c++;
      if (h[c][0] >= v[0]) break;
      h[i] = h[c]; i = c;
    }
    h[i] = v;
  }
  return top;
}
