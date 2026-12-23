// CTA buses: a few real routes over the road graph, stops with shelters, and passengers can ride.
// Buses are agents inside Traffic (same driving code); this file owns routes, stops, meshes and boarding.
import {
  BufferGeometry, BufferAttribute, InstancedMesh, DynamicDrawUsage, MeshLambertMaterial, Color, Vector3,
} from 'three/webgpu';
import { putMatrix, FORWARD, yawOf, addInteract } from './traffic.js';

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

export function instanced(scene, geo, count, mat) {
  const m = new InstancedMesh(geo, mat ?? new MeshLambertMaterial({ vertexColors: true }), count);
  m.instanceMatrix.setUsage(DynamicDrawUsage);
  m.instanceMatrix.array.fill(0);
  m.frustumCulled = false; m.castShadow = true; m.receiveShadow = true;
  scene?.add(m);
  return m;
}

const at = (lon, lat) => [(lon + 87.626) * 82873, (41.889 - lat) * 111080];
const ROUTES = [
  { name: '3 Michigan', per: 3, via: [at(-87.6244, 41.8735), at(-87.6243, 41.8840), at(-87.6241, 41.8975), at(-87.6243, 41.8840)] },
  { name: '36 State', per: 3, via: [at(-87.6277, 41.8755), at(-87.6280, 41.8860), at(-87.6283, 41.8960), at(-87.6280, 41.8860)] },
  { name: '20 Madison', per: 3, via: [at(-87.6255, 41.8820), at(-87.6335, 41.8821), at(-87.6335, 41.8832), at(-87.6255, 41.8833)] },
];
const HALF = 6, DWELL = 9;

export class Buses {
  constructor(game, traffic) {
    this.game = game; this.traffic = traffic;
    this.routes = [];
    for (const r of ROUTES) {
      const edges = this._route(r.via);
      if (!edges || edges.length < 4) continue;
      const stops = this._stops(edges);
      if (stops.length) this.routes.push({ name: r.name, edges: Int32Array.from(edges), stops, per: r.per });
    }
    this.count = this.routes.reduce((n, r) => n + r.per, 0);
    this.riding = null;
    this.near = null;
    this.seat = { pos: new Vector3(), yaw: 0, interior: true };
    this._v = new Vector3();
    addInteract(game, p => this._interact(p));
  }

  _nearNode(x, z) {
    const g = this.traffic.graph;
    let best = -1, bd = Infinity;
    for (let n = 0; n < g.nx.length; n++) {
      if (!g.out[n].length) continue;
      const d = (g.nx[n] - x) ** 2 + (g.nz[n] - z) ** 2;
      // only nodes on a real street, so routes can pass through
      if (d < bd && g.out[n].some(o => this.traffic.good[o] && g.edges[o >> 1].cls >= 2 && g.edges[o >> 1].cls <= 5)) { bd = d; best = n; }
    }
    return bd < 300 * 300 ? best : -1;
  }

  /** Dijkstra over directed edges (no U-turns) through the waypoints, closing back on the start. */
  _route(via) {
    const T = this.traffic, g = T.graph;
    const nodes = via.map(([x, z]) => this._nearNode(x, z)).filter(n => n >= 0);
    if (nodes.length < 2) return null;
    const first = g.out[nodes[0]].find(o => T.good[o]);
    if (first === undefined) return null;
    const route = [first];
    const leg = goalTest => {
      const start = route[route.length - 1];
      const dist = new Map([[start, 0]]), prev = new Map(), heap = [[0, start]];
      while (heap.length) {
        const [d, u] = pop(heap);
        if (d > dist.get(u)) continue;
        if (goalTest(u, start)) {
          const path = [];
          for (let e = u; e !== start; e = prev.get(e)) path.push(e);
          route.push(...path.reverse());
          return true;
        }
        for (const o of g.out[T.endNode(u)]) {
          if (!T.good[o] || (o >> 1) === (u >> 1)) continue;
          const e = g.edges[o >> 1];
          const nd = d + e.len * (e.cls >= 2 && e.cls <= 4 ? 1 : 2.5) + 8;
          if (nd < (dist.get(o) ?? Infinity)) { dist.set(o, nd); prev.set(o, u); push(heap, [nd, o]); }
        }
      }
      return false;
    };
    for (let i = 1; i < nodes.length; i++) if (!leg(u => T.endNode(u) === nodes[i])) return null;
    // close the cycle: arrive back onto the first edge
    if (!leg((u, s) => u !== s && g.out[T.endNode(u)].includes(first) && (u >> 1) !== (first >> 1))) return null;
    return route;
  }

  _stops(edges) {
    const T = this.traffic, stops = [];
    let since = 150;
    for (let ri = 0; ri < edges.length; ri++) {
      const d = edges[ri], lane = T.lanes(d) - 1, P = T.path(d, lane);
      since += P.len;
      if (since < 260 || P.len - P.t0 - P.t1 < 22) continue;
      // short of the stop line, never on a crosswalk or inside a junction
      const line = T.stopLine(d), R = T.roads;
      if (R.owner[T.startNode(d)] >= 0 && R.owner[T.startNode(d)] === R.owner[T.endNode(d)]) continue;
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
    const T = this.traffic;
    this.agents = [];
    let k = base;
    for (const r of this.routes) {
      for (let j = 0; j < r.per; j++) {
        const c = cars[k++];
        c.type = 1; c.half = HALF; c.route = r.edges; c.stops = r.stops; c.name = r.name; c.doors = 0;
        const ri = Math.floor((j + 0.37) / r.per * r.edges.length);
        c.ri = ri;
        const d = r.edges[ri], lane = T.lanes(d) - 1, P = T.path(d, lane);
        T.place(c, d, lane, P.len * 0.5);
        c.ns = 0;
        while (c.ns < r.stops.length && r.stops[c.ns].ri <= ri) c.ns++;
        c.ns %= r.stops.length;
        this.agents.push(c);
      }
    }
    this._meshes();
  }

  _meshes() {
    const body = [];
    const W = 2.6, L = 12, silver = 0xd9dde0, blue = 0x1d4f91, red = 0xb5232f, dark = 0x2b2e33, seat = 0x33548c;
    body.push([0, 0.55, 0, W, 0.14, L, dark]);                         // floor
    body.push([0, 3.1, 0, W, 0.16, L, silver], [0, 3.24, -1, 1.8, 0.2, 5, 0xb8bcc0]); // roof + unit
    for (const s of [-1, 1]) {
      const x = s * (W / 2 - 0.05);
      // +x*FORWARD is the model's left side; doors are on the right (curb) side
      const gaps = s * FORWARD < 0 ? [[-L / 2, -0.9], [0.5, 3.9], [5.3, L / 2]] : [[-L / 2, L / 2]];
      for (const [a, b] of gaps) {
        const mid = (a + b) / 2 * FORWARD, len = b - a;
        body.push([x, 1.05, mid, 0.1, 0.9, len, silver], [x * 1.005, 0.95, mid, 0.1, 0.22, len, blue], [x * 1.005, 1.42, mid, 0.1, 0.1, len, red], [x, 2.85, mid, 0.1, 0.42, len, silver]);
      }
      for (let z = -L / 2 + 0.1; z <= L / 2; z += 1.45) if (!(s * FORWARD < 0 && ((z * FORWARD > -0.9 && z * FORWARD < 0.5) || (z * FORWARD > 3.9 && z * FORWARD < 5.3)))) body.push([x, 2.05, z, 0.1, 1.2, 0.14, dark]);
      for (let z = -4.6; z < 3; z += 1.1) body.push([s * 0.82, 1.0, z, 0.8, 0.12, 0.5, seat], [s * 0.82, 1.4, z - 0.24 * FORWARD, 0.8, 0.7, 0.1, seat]);
      for (const z of [-4, 4.1]) body.push([s * 1.18, 0.5, z, 0.36, 1.0, 1.0, 0x17181a]); // wheels
    }
    for (const e of [-1, 1]) {
      body.push([0, 1.15, e * L / 2, W, 1.1, 0.12, silver], [0, 2.95, e * L / 2, W, 0.3, 0.12, dark]);
      body.push([-1.2, 2.2, e * L / 2, 0.2, 1.3, 0.12, silver], [1.2, 2.2, e * L / 2, 0.2, 1.3, 0.12, silver]);
    }
    body.push([0, 2.95, (L / 2 + 0.08) * FORWARD, 1.5, 0.2, 0.05, 0xffb340]);
    const n = Math.max(1, this.count);
    this.mesh = instanced(this.game.scene, boxes(body), n);
    this.door = instanced(this.game.scene, boxes([[0, 1.75, 0, 0.06, 2.25, 0.68, 0x3c4a57], [0, 1.75, 0, 0.08, 2.0, 0.08, 0xd9dde0]]), n * 4);
    const stops = this.routes.flatMap(r => r.stops);
    const sh = boxes([
      [-0.55, 1.35, -1.6, 0.09, 2.5, 0.09, dark], [-0.55, 1.35, 1.6, 0.09, 2.5, 0.09, dark], [0.45, 1.35, -1.6, 0.09, 2.5, 0.09, dark], [0.45, 1.35, 1.6, 0.09, 2.5, 0.09, dark],
      [-0.05, 2.65, 0, 1.4, 0.12, 3.6, dark], [-0.57, 1.5, 0, 0.04, 1.6, 3.1, 0x8fb0bf], [-0.25, 0.62, 0, 0.45, 0.1, 2.4, 0x6b4a32],
      [0.5, 1.4, 2.4, 0.08, 2.6, 0.08, 0x777b80], [0.5, 2.75, 2.4, 0.06, 0.55, 0.55, blue], [0.54, 2.75, 2.4, 0.06, 0.16, 0.5, 0xffffff],
    ]);
    this.shelters = instanced(this.game.scene, sh, Math.max(1, stops.length));
    // shelter opens toward the street: model +x points to the curb side
    stops.forEach((s, i) => {
      const nx = s.hz, nz = -s.hx; // left of travel = toward the road
      putMatrix(this.shelters.instanceMatrix.array, i, s.x, 0.12, s.z, -nz, nx);
    });
    this.shelters.instanceMatrix.needsUpdate = true;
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
  _local(c, side, along, y, out) {
    return out.set(c.x + c.hx * along - c.hz * side, y, c.z + c.hz * along + c.hx * side);
  }

  update(dt) {
    if (!this.mesh) return;
    const P = this.game.player, a = this.agents;
    for (let i = 0; i < a.length; i++) {
      const c = a[i];
      putMatrix(this.mesh.instanceMatrix.array, i, c.x, 0, c.z, c.hx * FORWARD, c.hz * FORWARD);
      for (let k = 0; k < 4; k++) {
        const along = (k < 2 ? 4.6 : -0.2) + (k & 1 ? 1 : -1) * (0.34 + c.doors * 0.62);
        const v = this._local(c, 1.3, along, 0, this._v);
        putMatrix(this.door.instanceMatrix.array, i * 4 + k, v.x, 0, v.z, c.hx, c.hz);
      }
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.door.instanceMatrix.needsUpdate = true;
    this._ride();
    this.near = null;
    if (!this.riding && P.mode === 'foot' && !P.sitting && P.pos.y < 2) {
      for (let i = 0; i < a.length; i++) {
        const c = a[i];
        if (c.doors < 0.8) continue;
        const v = this._local(c, 2.0, 4.6, 0, this._v);
        const d = Math.min(Math.hypot(P.pos.x - v.x, P.pos.z - v.z), Math.hypot(P.pos.x - v.x + c.hx * 4.8, P.pos.z - v.z + c.hz * 4.8));
        if (d > 3) continue;
        this.near = c;
        this._hint(`F  board bus ${c.name}`);
        break;
      }
    }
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
      this._local(c, 2.6, 4.6, 0.12, this._v);
      this.riding = null;
      player.stand?.(this._v.x, this._v.y, this._v.z);
      return true;
    }
    if (!this.near || this.near.doors < 0.5 || !player.sit) return false;
    this.riding = this.near;
    player.sit(this._seat(this.riding));
    this.game.hud?.toast?.(`${this.riding.name} bus`);
    this.game.audio?.chime?.('door');
    return true;
  }

  // Player.syncSeat (called by the camera) follows the seat we move here.
  _ride() {
    const c = this.riding;
    if (!c) return;
    const P = this.game.player;
    if (P.sitting !== this.seat) { this.riding = null; return; }
    this._seat(c);
    this._hint(c.v < 1.5 ? `F  get off  -  bus ${c.name}` : `Riding bus ${c.name}  -  F  request stop`);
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
