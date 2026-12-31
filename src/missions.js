// Five timed missions: foot, taxi, river boat, helicopter and a mixed chain. Checkpoints are snapped to the real
// map (road nodes, open water, walkable floors) when their tiles are loaded.
import { Mesh, Group, CylinderGeometry, TorusGeometry, MeshBasicMaterial, AdditiveBlending, DoubleSide, Vector3 } from 'three/webgpu';
import { yawOf, ready } from './traffic.js';

export const at = (lon, lat) => ({ x: (lon + 87.626) * 82873, z: (41.889 - lat) * 111080 });
const P = (t, lon, lat, extra) => ({ t, ...at(lon, lat), ...extra });
const SPEED = { foot: 7.5, car: 15, boat: 17, heli: 32 };
const RADIUS = { foot: 2.2, car: 7, boat: 10, heli: 18 };
const TYPE_NAME = { car: 'car', boat: 'boat', heli: 'helicopter' };

export const MISSIONS = [
  {
    id: 'plaza', title: 'Plaza Sprint', giver: 'Dee', blurb: 'Dash, slide and double jump across Millennium Park.',
    start: P('foot', -87.62385, 41.88245),
    points: [
      P('foot', -87.62335, 41.88245, { hint: 'Sprint: keep moving to build speed.' }),
      P('foot', -87.62290, 41.88245, { hint: 'Press Shift to dash. Each dash uses a stamina pip.' }),
      P('foot', -87.62285, 41.88195, { hint: 'Hold C while fast to slide.' }),
      P('foot', -87.62285, 41.88140, { jump: true, hint: 'High ring: jump, then jump again in the air.' }),
      P('foot', -87.62360, 41.88140, { hint: 'Slide, then jump out of it to keep the speed.' }),
      P('foot', -87.62385, 41.88195, { jump: true, hint: 'Jump, dash, double jump.' }),
      P('foot', -87.62385, 41.88245, { hint: 'Home stretch.' }),
    ],
  },
  {
    id: 'fare', title: 'Loop Fare', giver: 'Manny', blurb: 'Drive a fare around the Loop before the meter runs out.',
    start: P('car', -87.62440, 41.88250), color: 0xf2c230,
    points: [
      P('car', -87.62440, 41.88450), P('car', -87.62780, 41.88570), P('car', -87.63260, 41.88320),
      P('car', -87.63200, 41.87810), P('car', -87.62780, 41.87820), P('car', -87.62440, 41.87930), P('car', -87.62440, 41.88250),
    ],
  },
  {
    id: 'river', title: 'River Run', giver: 'Captain Rosa', blurb: 'Wolf Point to the lake, under every bridge.',
    start: P('foot', -87.63690, 41.88640), color: 0xd8d4c8, vehicleAt: P('boat', -87.63640, 41.88720),
    points: [
      P('boat', -87.63350, 41.88705), P('boat', -87.63000, 41.88730), P('boat', -87.62650, 41.88790), P('boat', -87.62220, 41.88860),
      P('boat', -87.61750, 41.88850), P('boat', -87.61250, 41.88860), P('boat', -87.60700, 41.88800),
    ],
  },
  {
    id: 'sky', title: 'Skyline Hop', giver: 'Skip', blurb: 'Thread rings above the tallest towers.',
    start: P('foot', -87.62180, 41.88200), color: 0xc8382f,
    points: [
      P('heli', -87.62160, 41.88530, { y: 385 }), P('heli', -87.62360, 41.89060, { y: 175 }), P('heli', -87.62310, 41.89880, { y: 385 }),
      P('heli', -87.62640, 41.88900, { y: 455 }), P('heli', -87.62900, 41.88800, { y: 220 }), P('heli', -87.63590, 41.87890, { y: 490 }),
      P('heli', -87.62360, 41.88200, { y: 60 }),
    ],
  },
  {
    id: 'grand', title: 'Grand Tour', giver: 'Alderman Okafor', blurb: 'On foot, by road, by river and by air.',
    start: P('foot', -87.62440, 41.88560), color: 0x2b2e33,
    points: [
      P('foot', -87.62440, 41.88620), P('foot', -87.62520, 41.88650),
      P('car', -87.62780, 41.88570), P('car', -87.63250, 41.88580), P('car', -87.63720, 41.88580),
      P('boat', -87.63350, 41.88705), P('boat', -87.63000, 41.88730), P('boat', -87.62650, 41.88790), P('boat', -87.62220, 41.88860),
      P('heli', -87.62360, 41.89060, { y: 175 }), P('heli', -87.62640, 41.88900, { y: 455 }), P('heli', -87.62160, 41.88530, { y: 385 }),
      P('heli', -87.62360, 41.88200, { y: 40 }),
    ],
  },
];

export class Missions {
  constructor(game) {
    this.game = game;
    this.list = MISSIONS;
    this.active = null; this.index = 0; this.time = 0; this.state = 'idle';
    this.lastResult = null; this.listeners = [];
    this.away = 0; this.refresh = 0; this.blocked = -1; this.snapT = 0;
    this._v = new Vector3(); this._p = new Vector3();
    this.best = {}; this.fleet = {};
    for (const m of MISSIONS) {
      try { const b = parseFloat(localStorage.getItem('chicago.best.' + m.id)); if (b > 0) this.best[m.id] = b; } catch { /* private mode */ }
      this._snap(m.start);
      let len = 0, last = m.start;
      for (const p of m.points) {
        if (p.t === 'car') this._snap(p);
        const d = p.t === 'car' ? Math.abs(p.x - last.x) + Math.abs(p.z - last.z) : Math.hypot(p.x - last.x, p.z - last.z);
        len += d / SPEED[p.t] + (p.jump ? 1.2 : 0.4) + (p.t !== last.t ? 6 : 0);
        last = p;
      }
      m.par = Math.round(len * 1.1 + 4);
    }
    this._meshes();
  }

  _meshes() {
    const scene = this.game.scene;
    const mat = (color, opacity) => new MeshBasicMaterial({ color, transparent: true, opacity, blending: AdditiveBlending, depthWrite: false, side: DoubleSide, fog: false });
    const beam = new CylinderGeometry(1, 1, 1, 24, 1, true);
    beam.translate(0, 0.5, 0);
    this.markers = MISSIONS.map(m => {
      const g = new Group();
      const a = new Mesh(beam, mat(0xffa83a, 0.13)); a.scale.set(1.5, 60, 1.5);
      const b = new Mesh(beam, mat(0xffd27a, 0.3)); b.scale.set(2.3, 0.4, 2.3);
      g.add(a, b);
      g.position.set(m.start.x, m.start.y ?? 0.12, m.start.z);
      scene?.add(g);
      return g;
    });
    this.ring = new Mesh(new TorusGeometry(1, 0.07, 8, 40), mat(0x59d8ff, 0.95));
    this.next = new Mesh(new TorusGeometry(1, 0.035, 6, 32), mat(0x59d8ff, 0.35));
    this.column = new Mesh(beam, mat(0x59d8ff, 0.16));
    for (const m of [this.ring, this.next, this.column]) { m.visible = false; m.frustumCulled = false; scene?.add(m); }
  }

  // ---------- snapping ----------
  _isWater(x, z) { return this.game.col?.floor(x, z, 1000) === -Infinity; }
  _walkable(x, z) {
    const col = this.game.col;
    if (!col) return 0.12;
    const y = col.floor(x, z, 1.2);
    if (!(y > 0.05) || col.floor(x, z, 1000) > 3) return null;
    this._p.set(x, y, z);
    return col.push(this._p, 1.2, y + 0.4, y + 1.8) ? null : y;
  }
  *_spiral(p, test, max) {
    let tried = 0;
    for (let r = 0; r <= max; r += 4) {
      const n = r ? Math.ceil(r * 1.6) : 1;
      for (let i = 0; i < n; i++) {
        const a = i / n * Math.PI * 2, x = p.x + Math.cos(a) * r, z = p.z + Math.sin(a) * r;
        if ((++tried & 15) === 0) yield;
        const y = test(x, z);
        if (y !== null) { p.x = x; p.z = z; return y; }
      }
    }
    return null;
  }
  _snap(p) { const job = this._snapSteps(p); while (!job.next().done); }
  *_snapSteps(p) {
    const graph = this.game.city?.graph;
    // unloaded ground reads as open water and empty road: leave the point alone until it is in
    if (!ready(this.game, p.x, p.z)) return;
    if (p.t === 'car') {
      if (!graph || p.snapped) return;
      let best = -1, bd = 150 * 150;
      for (let n = 0; n < graph.out.length; n++) {
        if (!graph.out[n]?.length) continue;
        // a street on the ground wins over a deck that is about as near
        const d = (graph.nx[n] - p.x) ** 2 + (graph.nz[n] - p.z) ** 2 + (Math.abs(graph.ny?.[n] ?? 0) > 1 ? 100 : 0);
        if (d < bd && graph.out[n].some(o => graph.edges[o >> 1].cls >= 2 && graph.edges[o >> 1].cls <= 6)) { bd = d; best = n; }
      }
      if (best >= 0) { p.x = graph.nx[best]; p.z = graph.nz[best]; p.y = graph.ny?.[best] ?? 0; p.snapped = true; }
    } else if (p.t === 'boat') {
      p.y = -5;
      const open = (x, z) => this._isWater(x, z) && this._isWater(x + 8, z) && this._isWater(x - 8, z) && this._isWater(x, z + 8) && this._isWater(x, z - 8) ? -5 : null;
      yield* this._spiral(p, open, 90);
    } else if (p.t === 'foot') {
      const y = yield* this._spiral(p, (x, z) => this._walkable(x, z), 70);
      p.y = y ?? 0.12;
    }
  }

  // put a mission start and its beam on real floor, once; its character stands relative to it
  settle(i) { const job = this.settleSteps(i); while (!job.next().done); }
  *settleSteps(i) {
    const s = MISSIONS[i].start;
    if ((s.t !== 'foot' && s.t !== 'car') || s.final || !ready(this.game, s.x, s.z)) return;
    yield* this._snapSteps(s); s.final = true;
    this.markers[i].position.set(s.x, s.y, s.z);
  }

  onResult(fn) { this.listeners.push(fn); }

  // ---------- flow ----------
  start(i) {
    const m = MISSIONS[i];
    if (!m) return;
    this.active = i; this.index = 0; this.time = 0; this.state = 'run'; this.away = 0;
    this._snap(m.start);
    const game = this.game, P = game.player, veh = game.vehicles;
    if (P.mode !== 'foot') veh?.exit?.();
    P.teleport?.(m.start.x, m.start.z);
    const first = m.points[0];
    if (m.start.t !== 'foot') this._board(m.start.t, m.start, first, true);
    else if (first.t !== 'foot') this._board(first.t, m.vehicleAt ?? m.start, first, true);
    for (const g of this.markers) g.visible = false;
    this._show();
    game.hud?.toast?.(`${m.title}: ${m.blurb}`);
    game.audio?.chime?.('start');
  }

  /** Puts a fresh vehicle of `type` at `from`, pointed at `to`; `enter` seats the player in it. */
  _board(type, from, to, enter) {
    const game = this.game, veh = game.vehicles, m = MISSIONS[this.active];
    const p = { t: type === 'heli' ? 'foot' : type, x: from.x, z: from.z, y: from.y };
    if (type !== 'car' || from.t !== 'car') this._snap(p);
    let dx = to.x - p.x, dz = to.z - p.z;
    if (type === 'car') {
      // face along the street towards the goal
      const g = game.city.graph;
      this._snap(p);
      // the node under the point, looked up afresh: ids move as regions come and go
      let node = -1, near = 25;
      for (let n = 0; n < g.out.length; n++) {
        const q = (g.nx[n] - p.x) ** 2 + (g.nz[n] - p.z) ** 2;
        if (q < near && g.out[n]?.length) { near = q; node = n; }
      }
      let best = -2;
      for (const o of g.out[node] ?? []) {
        const e = g.edges[o >> 1], n = o & 1 ? e.a : e.b;
        const ex = g.nx[n] - p.x, ez = g.nz[n] - p.z, l = Math.hypot(ex, ez) || 1;
        const dot = (ex * (to.x - p.x) + ez * (to.z - p.z)) / l / (Math.hypot(to.x - p.x, to.z - p.z) || 1);
        if (dot > best) { best = dot; dx = ex; dz = ez; }
      }
    }
    // reuse the vehicle of a previous attempt instead of piling up new ones
    const yaw = yawOf(dx, dz), key = `${this.active}:${type}`;
    let v = this.fleet[key];
    if (v && veh.current !== v) {
      const y = type === 'boat' ? -5 : Math.max(0, game.col?.floor(p.x, p.z, this._level(p) + 2) ?? 0);
      for (const q of [v.p, v.prev, v.pos]) q?.set(p.x, y, p.z);
      v.yaw = v.pyaw = v.prevYaw = yaw; v.vel.set(0, 0, 0); v.awake = true;
      v.group?.position.set(p.x, y, p.z);
      if (v.group) v.group.rotation.y = yaw;
    } else {
      v = this.fleet[key] = veh?.spawn?.(type, p.x, p.z, yaw, m.color ?? 0xf2c230);
      // spawn() puts it on the street: one whose road is up on a deck goes up there
      const up = v && type === 'car' && this._level(p) > 0.5 ? game.col?.floor(p.x, p.z, p.y + 1) : 0;
      if (up > 0.5) {
        for (const q of [v.p, v.prev, v.pos]) if (q) q.y = up;
        if (v.group) v.group.position.y = up;
      }
    }
    if (v && enter) veh.enter(v);
    return v;
  }

  quit() {
    if (this.active === null) return;
    this.blocked = this.active;
    this.active = null; this.state = 'idle';
    this._hide();
  }
  /** A save is being loaded, with the player at pos: no mission, no mission vehicles, and none starting underfoot. */
  reset(pos) {
    this.quit();
    this.state = 'idle'; this.time = 0; this.lastResult = null;
    for (const v of Object.values(this.fleet)) if (v) this.game.vehicles?.release?.(v);
    this.fleet = {};
    this.blocked = MISSIONS.findIndex(m => Math.hypot(m.start.x - pos.x, m.start.z - pos.z) < 9);
  }
  restart() { if (this.active !== null) this.start(this.active); }
  _hide() {
    this.ring.visible = this.next.visible = this.column.visible = false;
    for (const g of this.markers) g.visible = true;
    this.game.hud?.setMission?.(null);
    this.game.hud?.setNav?.(null);
  }

  fail(why) {
    this.state = 'failed';
    this.ring.visible = this.next.visible = this.column.visible = false;
    this.game.hud?.setNav?.(null);
    this.game.hud?.toast?.(`Mission failed: ${why}`);
    this.game.audio?.chime?.('fail');
    const m = MISSIONS[this.active];
    this.lastResult = { id: m.id, title: m.title, medal: null, time: this.time, failed: true };
    for (const fn of this.listeners) fn(this.lastResult);
  }

  _finish() {
    const m = MISSIONS[this.active], t = this.time;
    const medal = t <= m.par ? 'gold' : t <= m.par * 1.25 ? 'silver' : t <= m.par * 1.6 ? 'bronze' : null;
    const record = !this.best[m.id] || t < this.best[m.id];
    if (record) {
      this.best[m.id] = t;
      try { localStorage.setItem('chicago.best.' + m.id, t.toFixed(2)); } catch { /* private mode */ }
    }
    this.lastResult = { id: m.id, title: m.title, medal, time: t, record, failed: false };
    this.game.hud?.toast?.(`${m.title}: ${fmt(t)} - ${medal ? medal + ' medal' : 'no medal'}${record ? ' - new best' : ''}`);
    this.game.audio?.chime?.(medal ?? 'check');
    this.blocked = this.active;
    this.active = null; this.state = 'idle';
    this._hide();
    for (const fn of this.listeners) fn(this.lastResult);
  }

  _show() {
    const m = MISSIONS[this.active], p = m.points[this.index];
    this._place(this.ring, p);
    const n = m.points[this.index + 1];
    this.next.visible = !!n;
    if (n) this._place(this.next, n);
    this.ring.visible = this.column.visible = true;
    this.column.position.set(p.x, p.y ?? 0, p.z);
    const r = p.t === 'heli' ? 1.5 : p.t === 'foot' ? 0.25 : 0.8;
    this.column.scale.set(r, p.t === 'heli' ? -Math.min(p.y, 60) : p.t === 'foot' ? 14 : 40, r);
    if (p.hint) this.game.hud?.toast?.(p.hint);
    this.snapT = 0;
  }
  _height(p) { return p.t === 'foot' ? (p.y ?? 0.12) + (p.jump ? 4.2 : 1.5) : p.t === 'car' ? (p.y ?? 0) + 3 : p.t === 'boat' ? -5 + 5 : p.y; }
  // the height of the road a car point is on; the others are on the ground
  _level(p) { return p.t === 'car' ? p.y ?? 0 : 0; }
  _radius(p) { return p.jump ? 1.7 : RADIUS[p.t]; }
  _place(mesh, p) {
    if (p.t !== 'heli') this._snap(p);
    mesh.visible = true;
    mesh.position.set(p.x, this._height(p), p.z);
    mesh.scale.setScalar(this._radius(p));
  }

  update(dt) {
    const game = this.game, P_ = game.player, hud = game.hud, input = game.input;
    if (!P_) return;
    const pos = P_.vehicle && P_.mode !== 'foot' ? P_.vehicle.pos : P_.pos;
    const t = game.time ?? 0;
    for (let i = 0; i < this.markers.length; i++) {
      const g = this.markers[i];
      if (g.visible) g.children[1].scale.y = 0.4 + Math.sin(t * 3 + i) * 0.15;
    }

    if (this.active === null) {
      if ((this.refresh -= dt) <= 0) {
        // markers settle onto the floor once their tile has streamed in
        this.refresh = 2;
        for (let i = 0; i < MISSIONS.length; i++) {
          const s = MISSIONS[i].start;
          if (s.final || (s.t !== 'foot' && s.t !== 'car') || Math.hypot(s.x - pos.x, s.z - pos.z) >= 250) continue;
          if (game.jobs) game.jobs.add(this.settleSteps(i)); else this.settle(i);
        }
      }
      for (let i = 0; i < MISSIONS.length; i++) {
        const s = MISSIONS[i].start, d = Math.hypot(s.x - pos.x, s.z - pos.z);
        if (this.blocked === i) { if (d > 9) this.blocked = -1; continue; }
        if (d < (P_.mode === 'car' ? 4.5 : 2.6) && (P_.mode === 'foot' || P_.mode === 'car') && Math.abs(pos.y - (s.y ?? 0)) < 4) { this.start(i); return; }
      }
      return;
    }

    const m = MISSIONS[this.active];
    if (this.state === 'failed') {
      this._hint('Enter  retry      Backspace  quit');
      if (input?.hit('Enter')) this.restart();
      else if (input?.hit('Backspace')) this.quit();
      return;
    }
    if (input?.hit('Backspace')) { this.quit(); return; }

    this.time += dt;
    const p = m.points[this.index];
    if (this.time > m.par * 2.2 + 15) { this.fail('out of time'); return; }
    if (P_.mode !== p.t) {
      this.away += dt;
      const prev = this.index ? m.points[this.index - 1] : m.start;
      if (p.t === 'foot') this._hint('F  get out');
      else if (prev.t !== p.t || this.index === 0) this._hint(`F  get in the ${TYPE_NAME[p.t]}`);
      else this._hint(`Get back in the ${TYPE_NAME[p.t]}  (${Math.ceil(20 - this.away)}s)`);
      if (this.away > 20 && p.t !== 'foot') { this.fail(`you left the ${TYPE_NAME[p.t]}`); return; }
    } else this.away = 0;

    if ((this.snapT -= dt) <= 0) {
      this.snapT = 1;
      if (p.t !== 'heli' && !p.final && Math.hypot(p.x - pos.x, p.z - pos.z) < 250 && ready(game, p.x, p.z)) {
        this._place(this.ring, p); p.final = true;
        this.column.position.set(p.x, p.y ?? 0, p.z);
      }
    }
    const ringY = this._height(p), r = this._radius(p);
    this.ring.rotation.y = Math.atan2(pos.x - p.x, pos.z - p.z);
    this.ring.scale.setScalar(r * (1 + Math.sin(t * 5) * 0.04));
    this.next.rotation.y = this.ring.rotation.y;

    const dx = p.x - pos.x, dz = p.z - pos.z, dist = Math.hypot(dx, dz);
    const cy = pos.y + (P_.mode === 'foot' ? 0.9 : 1), dy = ringY - cy;
    const vertical = p.t === 'car' ? Math.abs(pos.y - (p.y ?? 0)) < 4 : p.t === 'boat' ? Math.abs(pos.y + 5) < 6 : Math.abs(dy) < r + (p.jump ? 0 : 1);
    if (P_.mode === p.t && dist < r && vertical) {
      this.index++;
      game.audio?.chime?.('check');
      if (this.index >= m.points.length) { this._finish(); return; }
      const n = m.points[this.index];
      if (n.t !== p.t) {
        if (n.t === 'car') { if (P_.mode === 'foot') this._board('car', p, n, false); }
        else if (n.t !== 'foot') {
          game.vehicles?.exit?.();
          this._board(n.t, n.t === 'boat' ? n : p, m.points[this.index + 1] ?? n, true);
          hud?.toast?.(`Switching to the ${TYPE_NAME[n.t]}`);
        }
      }
      this._show();
    }

    if (game.camera) {
      game.camera.getWorldDirection(this._v);
      const fx = this._v.x, fz = this._v.z, tx = p.x - pos.x, tz = p.z - pos.z;
      hud?.setNav?.(Math.atan2(fx * tz - fz * tx, fx * tx + fz * tz), dist, p.t === 'heli' ? ringY - pos.y : null, p);
    }
    hud?.setMission?.({
      title: m.title,
      line: `Checkpoint ${this.index + 1}/${m.points.length}   Gold ${fmt(m.par)}  Silver ${fmt(m.par * 1.25)}  Bronze ${fmt(m.par * 1.6)}${this.best[m.id] ? '   Best ' + fmt(this.best[m.id]) : ''}`,
      time: fmt(this.time),
    });
  }

  _hint(text) { const h = this.game.hud; if (h?.hint) h.hint(text); else h?.prompt?.(text); }
}

export function fmt(t) {
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s < 9.95 ? '0' : ''}${s.toFixed(1)}`;
}
