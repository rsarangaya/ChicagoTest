// CTA buses: a few real routes over the road graph, stops with shelters, and passengers can ride.
// Buses are agents inside Traffic (same driving code); this file owns routes, stops, meshes and boarding.
import {
  BufferGeometry, BufferAttribute, InstancedMesh, DynamicDrawUsage, MeshLambertMaterial, Color, Vector3,
  PlaneGeometry, InstancedBufferAttribute, MeshBasicNodeMaterial,
} from 'three/webgpu';
import { attribute, texture, uv, mix } from 'three/tsl';
import { makeTextAtlas } from './signs.js';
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

export function instanced(scene, geo, count, mat) {
  const m = new InstancedMesh(geo, mat ?? new MeshLambertMaterial({ vertexColors: true }), count);
  m.instanceMatrix.setUsage(DynamicDrawUsage);
  m.instanceMatrix.array.fill(0);
  m.frustumCulled = false; m.castShadow = true; m.receiveShadow = true;
  scene?.add(m);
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
  const mesh = instanced(scene, geo, count, mat);
  mesh.castShadow = mesh.receiveShadow = false;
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
  const g = instanced(scene, boxes(list), body.count, mat);
  g.instanceMatrix = body.instanceMatrix;
  g.castShadow = false;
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
const HALF = 6, DWELL = 9, BUS_PANELS = 10;

export class Buses {
  constructor(game, traffic) {
    this.game = game; this.traffic = traffic;
    this.routes = [];
    for (const r of ROUTES) {
      const edges = this._route(r.via, r.on);
      if (!edges || edges.length < 4) continue;
      const stops = this._stops(edges);
      if (!stops.length) continue;
      let turn = 0, best = -Infinity;
      const g = traffic.graph;
      edges.forEach((d, i) => { const n = traffic.endNode(d), v = r.far(g.nx[n], g.nz[n]); if (v > best) { best = v; turn = i; } });
      this.routes.push({ name: r.name, dest: r.dest, turn, edges: Int32Array.from(edges), stops, per: r.per });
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
  _route(via, on) {
    const T = this.traffic, g = T.graph;
    // keep to the route's own street(s); side streets only where a turn-around needs them
    const city = this.game.city;
    const off = !on || !city.streetAt ? () => 1 : e => { const m = (e.pts.length >> 2) << 1; return on.test(city.streetAt(e.pts[m], e.pts[m + 1]) ?? '') ? 1 : 4; };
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
          const nd = d + e.len * (e.cls >= 2 && e.cls <= 4 ? 1 : 2.5) * off(e) + 8;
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
        c.type = 1; c.half = HALF; c.route = r.edges; c.stops = r.stops; c.name = r.name; c.line = r; c.doors = 0;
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
    const body = [], tris = [];
    const W = 2.6, L = 12, white = 0xeef0f2, blue = 0x1b4a96, red = 0xc01f30, black = 0x141518, trim = 0x2b2e33, seat = 0x33548c;
    const AXLES = [2.85, -3.5]; // along the bus, both clear of the two doors
    const doors = [[-0.9, 0.5], [3.9, 5.3]];
    /** [a, b] minus the holes, in "along the bus" coordinates. */
    const split = (holes, a = -L / 2, b = L / 2) => {
      const out = [];
      for (const [h0, h1] of [...holes].sort((p, q) => p[0] - q[0])) { if (h0 > a) out.push([a, h0]); a = Math.max(a, h1); }
      if (b > a) out.push([a, b]);
      return out;
    };
    const arches = AXLES.map(c => [c - 0.62, c + 0.62]);
    body.push([0, 0.55, 0, W, 0.14, L, trim]);                                                 // floor
    body.push([0, 3.07, 0, W, 0.12, L, white], [0, 3.17, 0, W - 0.3, 0.1, L - 0.4, white]);    // roof
    body.push([0, 3.34, -1.4 * FORWARD, 1.9, 0.24, 4.2, 0xd5d9dd], [0, 3.3, 3.2 * FORWARD, 1.4, 0.16, 1.8, 0xd5d9dd]); // roof units
    for (const s of [-1, 1]) {
      const x = s * (W / 2 - 0.05), curb = s * FORWARD < 0, gaps = curb ? doors : [];
      const run = (holes, y, h, hex, out = 0) => { for (const [a, b] of split(holes)) body.push([x + s * out, y, (a + b) / 2 * FORWARD, 0.1, h, b - a, hex]); };
      run([...gaps, ...arches], 0.78, 0.54, white);
      run(gaps, 1.3, 0.5, white);
      run([...gaps, ...arches], 0.93, 0.22, blue, 0.008);
      run(gaps, 1.36, 0.1, red, 0.008);
      run([], 2.84, 0.34, white);
      run(gaps, 1.6, 0.1, black, 0.004);
      run([], 2.62, 0.12, black, 0.004);
      for (let a = -L / 2 + 0.1; a <= L / 2; a += 1.45) if (!gaps.some(([p, q]) => a > p - 0.1 && a < q + 0.1)) body.push([x, 2.1, a * FORWARD, 0.11, 1.0, 0.09, black]);
      for (const [p, q] of gaps) for (const a of [p, q]) body.push([x, 1.6, a * FORWARD, 0.11, 2.15, 0.08, black]);
      for (const a of AXLES) {
        body.push([x, 1.09, a * FORWARD, 0.14, 0.08, 1.26, black]);
        for (const e of [-0.66, 0.66]) body.push([x, 0.78, (a + e) * FORWARD, 0.13, 0.58, 0.08, black]);
        wheel(tris, s * 1.12, 0.5, a * FORWARD, 0.5, 0.34, 14);
      }
      for (let z = -4.6; z < 3; z += 1.1) body.push([s * 0.82, 1.0, z, 0.8, 0.12, 0.5, seat], [s * 0.82, 1.4, z - 0.24 * FORWARD, 0.8, 0.7, 0.1, seat]);
      // wing mirrors on stalks at the front corners
      body.push([s * 1.42, 2.62, (L / 2 + 0.12) * FORWARD, 0.34, 0.05, 0.05, black], [s * 1.56, 2.36, (L / 2 + 0.14) * FORWARD, 0.14, 0.48, 0.14, black]);
    }
    for (const e of [-1, 1]) {
      const z = e * L / 2;
      body.push([0, 1.1, z, W, 1.0, 0.12, white], [0, 2.95, z, W, 0.34, 0.12, black], [0, 0.62, z + e * 0.07, W + 0.04, 0.24, 0.1, black]); // bumper
      body.push([0, 0.93, z + e * 0.062, W - 0.1, 0.22, 0.01, blue], [0, 1.36, z + e * 0.062, W - 0.1, 0.1, 0.01, red]);
      for (const px of [-1.24, 1.24]) body.push([px, 2.2, z, 0.12, 1.3, 0.12, black]);
      body.push([0, 1.64, z, W, 0.1, 0.13, black]);
    }
    body.push([0, 2.2, (L / 2) * FORWARD, 0.06, 1.1, 0.13, black]);                             // split windscreen
    body.push([0, 2.25, -(L / 2) * FORWARD, 2.4, 0.5, 0.11, white]);                            // high rear panel
    // folded bike rack
    for (const y of [0.78, 1.0]) body.push([0, y, (L / 2 + 0.3) * FORWARD, 1.8, 0.05, 0.05, trim]);
    for (const px of [-0.9, -0.3, 0.3, 0.9]) body.push([px, 0.82, (L / 2 + 0.3) * FORWARD, 0.05, 0.4, 0.05, trim], [px, 0.66, (L / 2 + 0.18) * FORWARD, 0.05, 0.05, 0.26, trim]);
    const n = Math.max(1, this.count);
    this.mesh = instanced(this.game.scene, addTriangles(boxes(body), tris), n);
    const panes = [];
    for (const s of [-1, 1]) for (const [a, b] of split(s * FORWARD < 0 ? doors : [])) panes.push([s * (W / 2 - 0.05), 2.1, (a + b) / 2 * FORWARD, 0.02, 0.94, b - a, 0xffffff]);
    for (const e of [-1, 1]) panes.push([0, 2.24, e * L / 2, 2.36, 1.1, 0.02, 0xffffff]);
    glazing(this.game.scene, this.mesh, panes);
    // destination signs, lamps and lettering share one draw call
    const labels = [], amber = '#ffab1a', dark = '#0c0c0e';
    for (const r of this.routes) {
      r.label = labels.length;
      for (const d of r.dest) labels.push({ text: `${r.name}  ${d}`, fg: amber, bg: dark, w: 560, h: 76 }, { text: `${r.name}\n${d}`, fg: amber, bg: dark, w: 384, h: 96 });
    }
    this.extra = labels.length;
    labels.push({ text: ' ', bg: '#fff6da', w: 32, h: 32 }, { text: ' ', bg: '#e8251c', w: 32, h: 32 }, { text: 'CTA', bg: '#eef0f2', fg: '#1b4a96', w: 128, h: 56 });
    this.signs = signBoards(this.game.scene, labels, n * BUS_PANELS);
    this.door = instanced(this.game.scene, boxes([[0, 1.75, 0, 0.06, 2.25, 0.68, 0x1c232b], [0, 1.75, 0, 0.08, 2.1, 0.07, 0xb9c0c6]]), n * 4);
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
      this._signs(c, i * BUS_PANELS);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.door.instanceMatrix.needsUpdate = true;
    this.signs.dirty();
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
        this._hint(`F  board ${c.name} to ${this.dest(c)}`);
        break;
      }
    }
  }

  dest(c) { return c.line.dest[c.ri < c.line.turn ? 0 : 1]; }

  _signs(c, o) {
    const s = this.signs, l = c.line.label + (c.ri < c.line.turn ? 0 : 2), v = this._v;
    for (let k = 0; k < 2; k++) {
      const side = k ? -1 : 1;
      this._local(c, side * 1.34, 1.4, 0, v);
      s.label(o + k, l);
      s.place(o + k, v.x, 2.86, v.z, -c.hz * side, c.hx * side, 3.1, 0.42);
      this._local(c, 0, side * 6.09, 0, v);
      s.label(o + 2 + k, l + 1);
      s.place(o + 2 + k, v.x, 2.93, v.z, c.hx * side, c.hz * side, 2.0, 0.48);
    }
    for (let k = 0; k < 2; k++) {
      const side = k ? -1 : 1;
      for (let end = 0; end < 2; end++) { // headlamps in front, tail lamps behind
        const way = end ? -1 : 1;
        this._local(c, side * 0.92, way * 6.075, 0, v);
        s.label(o + 4 + k * 2 + end, this.extra + end);
        s.place(o + 4 + k * 2 + end, v.x, 1.14, v.z, c.hx * way, c.hz * way, 0.3, 0.17);
      }
      this._local(c, side * 1.318, 1.9, 0, v);
      s.label(o + 8 + k, this.extra + 2);
      s.place(o + 8 + k, v.x, 1.14, v.z, -c.hz * side, c.hx * side, 0.55, 0.22);
    }
  }

  /** Cross streets of a stop, from the map's street names. */
  stopName(st) {
    if (st.label !== undefined) return st.label;
    const city = this.game.city;
    if (!city.streetAt) return 'next stop';
    // from the road beside the stop, look ahead for the cross street
    const x = st.x + st.hz * 4, z = st.z - st.hx * 4, own = city.streetAt(x, z);
    let cross = null;
    for (let k = 6; k <= 90 && !cross; k += 4) {
      for (const off of [-16, 16]) {
        const n = city.streetAt(x + st.hx * k - st.hz * off, z + st.hz * k + st.hx * off);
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
      this._local(c, 2.6, 4.6, 0.12, this._v);
      this.riding = null;
      player.stand?.(this._v.x, this._v.y, this._v.z);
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
