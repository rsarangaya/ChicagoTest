// Level crossings: where a CTA line runs in the street's own level (Brown Line by Kedzie and Rockwell, Pink Line to
// 54th/Cermak, Yellow Line in Skokie). The places are the mapped ones (xings, tools/tracks.py) that lie on a line's
// track. A site is closed while a train comes, stands or passes: the arms come down, the lamps flash and the bell rings.
// Cars stop short of it, and enter only when there is room beyond the tracks; whoever is on them drives or walks off.
// What is still in a train's way stops the train.
import { instanced, boxes } from './bus.js';

const CLEAR = 3.3;          // from the middle of a track to where the road is free of its trains
const LOW = 0.35;           // rails up to this height lie in the street
const JOIN = 16;            // mapped points this close belong to one crossing
const AHEAD = 9, NEAR = 22; // the bells start this many seconds before a train is due, and no later than this far out
const HALF_TRAIN = 1.45;    // half a car's width
const SITES = 64, GATES = 128;

export class Crossings {
  /** lines: the built lines of train.js; len: a train's length. */
  constructor(game, lines, len) {
    this.game = game;
    this.lines = lines;
    this.len = len;
    this.sites = [];
    this.byLine = lines.map(() => []);
    this.regions = new Map();   // key -> the mapped points and roads of a loaded region
    this.grid = new Map();      // 64 m cell -> sites
    this.dirty = false;
    this.bell = 0;
    this.time = 0;
    this._pt = {};
    this._ahead = {};
    this._mesh();
    game.city?.on?.('region', (ev) => this._region(ev));
  }

  _region(ev) {
    if (ev.type !== 'add') this.regions.delete(ev.key);
    else {
      const points = [], g = this.game.city.graph, x = ev.xings ?? [];
      for (let i = 0; i < x.length; i += 2) {
        const hit = this._onTrack(x[i], x[i + 1]);
        if (hit.length) points.push({ x: x[i], z: x[i + 1], hit });
      }
      // the roads near them, kept while the region is
      const roads = [];
      if (points.length) for (const id of ev.edges) {
        const e = g.edges[id], p = e.pts;
        for (let k = 0; k + 3 < p.length; k += 2) {
          if (points.some((q) => segDist(q.x, q.z, p, k) < 14)) roads.push({ ax: p[k], az: p[k + 1], bx: p[k + 2], bz: p[k + 3], w: e.w, oneway: e.oneway });
        }
      }
      this.regions.set(ev.key, { points, roads });
    }
    this.dirty = true;
  }

  /** The tracks that run in the street at (x, z): line, distance along it, and its direction there. */
  _onTrack(x, z) {
    const found = [];
    this.lines.forEach((L, li) => {
      // a line may pass the same place twice, out and back: the nearest point of each pass
      let best = 25, k = -1, f = 0, last = -9;
      const keep = () => {
        if (k < 0 || L.y[k] > LOW) return;
        const dx = L.x[k + 1] - L.x[k], dz = L.z[k + 1] - L.z[k], l = Math.hypot(dx, dz) || 1, step = L.len / (L.m - 1);
        found.push({ li, s: (k + f) * step, x: L.x[k] + dx * f, z: L.z[k] + dz * f, tx: dx / l, tz: dz / l });
      };
      for (let i = 0; i + 1 < L.m; i++) {
        const ax = L.x[i], az = L.z[i];
        if (Math.abs(ax - x) > 9 || Math.abs(az - z) > 9) continue;
        if (i > last + 8) { keep(); best = 25; k = -1; }
        last = i;
        const dx = L.x[i + 1] - ax, dz = L.z[i + 1] - az, l2 = dx * dx + dz * dz || 1;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)), d = (x - ax - dx * t) ** 2 + (z - az - dz * t) ** 2;
        if (d < best) { best = d; k = i; f = t; }
      }
      keep();
    });
    return found;
  }

  _build() {
    this.dirty = false;
    const old = this.sites;
    const sites = [];
    for (const r of this.regions.values()) for (const p of r.points) for (const h of p.hit) {
      let s = sites.find((s) => Math.hypot(h.x - s.x, h.z - s.z) < JOIN && Math.abs(h.tx * s.tx + h.tz * s.tz) > 0.8);
      if (!s) sites.push(s = { x: h.x, z: h.z, tx: h.tx, tz: h.tz, hits: [], roads: [], closed: false, since: 0, arm: 0 });
      s.hits.push(h);
    }
    if (sites.length > SITES) sites.length = SITES;
    for (const s of sites) {
      // in the site's own frame: a along the track, c across it
      let a0 = 0, a1 = 0, c0 = 0, c1 = 0;
      for (const h of s.hits) {
        const a = (h.x - s.x) * s.tx + (h.z - s.z) * s.tz, c = -(h.x - s.x) * s.tz + (h.z - s.z) * s.tx;
        a0 = Math.min(a0, a); a1 = Math.max(a1, a); c0 = Math.min(c0, c); c1 = Math.max(c1, c);
      }
      for (const r of this.regions.values()) for (const road of r.roads) {
        const at = cross(road, s);
        if (!at || s.roads.some((o) => Math.hypot(o.x - at.x, o.z - at.z) < 4 && Math.abs(o.dx * at.dx + o.dz * at.dz) > 0.9)) continue;
        s.roads.push(at);
      }
      // as long as the widest road crossing it, seen along the track
      let half = s.roads.length ? 4 : 9;
      for (const r of s.roads) {
        const along = Math.abs(r.dx * s.tx + r.dz * s.tz), sin = Math.max(0.35, Math.sqrt(1 - Math.min(1, along * along)));
        half = Math.max(half, (r.w / 2 + 3.2 + CLEAR * Math.min(1, along)) / sin); // the pavements beside it too
        const a = (r.x - s.x) * s.tx + (r.z - s.z) * s.tz;
        a0 = Math.min(a0, a); a1 = Math.max(a1, a);
      }
      s.a0 = a0 - half; s.a1 = a1 + half; s.c0 = c0 - CLEAR; s.c1 = c1 + CLEAR;
      s.entries = [];
      for (const h of s.hits) {
        const sign = h.tx * s.tx + h.tz * s.tz >= 0 ? 1 : -1, a = (h.x - s.x) * s.tx + (h.z - s.z) * s.tz;
        const sc = h.s - sign * a, c = -(h.x - s.x) * s.tz + (h.z - s.z) * s.tx; // the line's distance at a = 0
        const s0 = sc + (sign > 0 ? s.a0 : -s.a1), s1 = sc + (sign > 0 ? s.a1 : -s.a0);
        let e = s.entries.find((e) => e.li === h.li && Math.abs(e.sc - sc) < 60);
        if (e) { e.s0 = Math.min(e.s0, s0); e.s1 = Math.max(e.s1, s1); } else s.entries.push(e = { site: s, li: h.li, s0, s1, sc, sign, c, stop: Infinity });
      }
      const was = old.find((o) => Math.hypot(o.x - s.x, o.z - s.z) < JOIN);
      if (was) { s.closed = was.closed; s.since = was.since; s.arm = was.arm; }
    }
    this.sites = sites;
    this.byLine = this.lines.map(() => []);
    this.grid.clear();
    for (const s of sites) {
      for (const e of s.entries) this.byLine[e.li].push(e);
      s.r = Math.hypot(Math.max(-s.a0, s.a1), Math.max(-s.c0, s.c1));
      const R = s.r + 60;
      for (let ix = Math.floor((s.x - R) / 64); ix <= Math.floor((s.x + R) / 64); ix++)
        for (let iz = Math.floor((s.z - R) / 64); iz <= Math.floor((s.z + R) / 64); iz++) {
          const k = ix * 100000 + iz;
          if (!this.grid.has(k)) this.grid.set(k, []);
          this.grid.get(k).push(s);
        }
    }
    this._place();
    const parked = this.game.traffic?.parked;
    if (parked) { parked.slots.clear(); parked.x = 1e9; } // the spaces were laid out before the tracks were known
  }

  /** The sites within 60 m of (x, z), or undefined. */
  near(x, z) { return this.grid.get(Math.floor(x / 64) * 100000 + Math.floor(z / 64)); }

  /** Whether (x, z) lies on a site's tracks, within pad of them. */
  inside(s, x, z, pad = 0) {
    const dx = x - s.x, dz = z - s.z, a = dx * s.tx + dz * s.tz, c = -dx * s.tz + dz * s.tx;
    return a > s.a0 - pad && a < s.a1 + pad && c > s.c0 - pad && c < s.c1 + pad;
  }

  /** The site whose tracks (x, z) is on, or null; closed: only a closed one. */
  at(x, z, pad = 0, closed = false) {
    const l = this.near(x, z);
    if (l) for (let i = 0; i < l.length; i++) if ((!closed || l[i].closed) && this.inside(l[i], x, z, pad)) return l[i];
    return null;
  }

  /**
   * How far car c (of traffic T) may still go: `gap` as traffic has it, cut short before a crossing that is closed, or
   * that it could not get clear of. c.gap is what the vehicles ahead alone allow.
   */
  carGap(T, c, gap) {
    const sites = this.near(c.x, c.z);
    if (!sites || c.y > 2) return gap;
    for (let i = 0; i < sites.length; i++) {
      const s = sites[i];
      if (Math.hypot(s.x - c.x, s.z - c.z) > s.r + 55) continue;
      let enter = -1, leave = -1;
      for (let d = 0; d <= 60; d += 2) {
        const q = T.ahead(c, d, this._pt), on = this.inside(s, q.x, q.z);
        if (on && enter < 0) enter = d;
        if (!on && enter >= 0) { leave = d; break; }
      }
      if (enter >= 0) for (let from = Math.max(0, enter - 2), i = 0; i < 4 && enter > 0; i++) { // to a few cm: a car stands on this
        const mid = (from + enter) / 2, q = T.ahead(c, mid, this._pt);
        if (this.inside(s, q.x, q.z)) enter = mid; else from = mid;
      }
      // the path is known one street ahead only, which can be too late to stop: its gate is seen from further back
      for (const g of s.gates) {
        if (c.hx * g.ix + c.hz * g.iz < 0.85 || Math.abs((c.x - g.mx) * g.iz - (c.z - g.mz) * g.ix) > g.w / 2 + 0.5) continue;
        const d = (g.mx - c.x) * g.ix + (g.mz - c.z) * g.iz;
        if (d > c.half - 0.4 && d < 60 && (enter < 0 || d < enter)) { enter = d; if (leave < d) leave = d + g.deep; }
      }
      if (enter < 0) continue;
      if (leave < 0) leave = 60;
      if (enter < c.half - 0.4) { // the nose is over the edge
        // on the tracks already: no light, sign or junction holds it here, only what is in the way
        if (s.closed) { c.atLight = 0; return Math.max(gap, c.gap); }
        continue;
      }
      const stop = enter - c.half - 1.2, need = leave + c.half + 0.8;
      // a closed crossing holds whoever can still stop; an open one whoever would have to stand on it
      // (once told to stop it stays told: the braking lags, and must not talk itself into going through)
      if (!s.closed && c.holds === s) c.holds = null;
      const hold = (s.closed && (c.holds === s || stop > c.v * c.v / 12 - 1.8)) || (stop < c.v * c.v / 6 + 6 && (gap < need || T._noRoom(c, Math.max(0, stop), need - Math.max(0, stop))));
      if (hold) { if (s.closed) c.holds = s; c.atLight = 1; c.held = 1; return Math.min(gap, Math.max(0, stop)); }
    }
    return gap;
  }

  /**
   * The next crossing train t has yet to reach, if near: where it has to stop short of it (short), and how far its head
   * has to get for the tail to be clear (clear); both along its line. None where a station stop lies in between.
   */
  ahead(t) {
    const list = this.byLine[t.li], stop = t.line.stops[t.next]?.head ?? Infinity;
    let next = null;
    if (list) for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (t.s > e.s0 - 1 || e.s0 - t.s > 250 || (next && e.s0 > next.s0)) continue;
      next = e;
    }
    if (!next || stop < next.s1 + this.len) return null;
    this._ahead.s0 = next.s0; this._ahead.short = next.s0 - 1; this._ahead.clear = next.s1 + this.len + 4;
    return this._ahead;
  }

  /** How far (x, z) is from entry e's own track, which need not run straight along the site. */
  off(e, x, z) {
    const s = e.site, L = this.lines[e.li], at = e.sc + e.sign * ((x - s.x) * s.tx + (z - s.z) * s.tz);
    const k = Math.floor(at / (L.len / (L.m - 1)));
    let best = 1e9;
    for (let i = Math.max(0, k - 2); i < Math.min(L.m - 1, k + 3); i++) {
      const dx = L.x[i + 1] - L.x[i], dz = L.z[i + 1] - L.z[i], t = Math.max(0, Math.min(1, ((x - L.x[i]) * dx + (z - L.z[i]) * dz) / (dx * dx + dz * dz || 1)));
      best = Math.min(best, Math.hypot(x - L.x[i] - dx * t, z - L.z[i] - dz * t));
    }
    return best;
  }

  /** Whether (x, z) is in the way of a train on one of site s's tracks. */
  onRail(s, x, z) {
    for (let i = 0; i < s.entries.length; i++) if (this.off(s.entries[i], x, z) < HALF_TRAIN + 0.55) return true;
    return false;
  }

  /** How far train t may go before it reaches something on a crossing. */
  room(t) {
    const list = this.byLine[t.li];
    let room = Infinity;
    if (list) for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (e.stop < Infinity && e.stop > t.s - 2) room = Math.min(room, Math.max(0, e.stop - t.s - 1.5));
    }
    return room;
  }

  // something at (x, y, z) with radius r is on site s: the trains coming to it stop short of it
  _block(s, x, y, z, r) {
    if (y > 2 || y < -1.5 || !this.inside(s, x, z, r)) return false;
    const a = (x - s.x) * s.tx + (z - s.z) * s.tz;
    let hit = false;
    for (const e of s.entries) {
      if (this.off(e, x, z) > HALF_TRAIN + r) continue;
      e.stop = Math.min(e.stop, e.sc + e.sign * a - r);
      hit = true;
    }
    return hit;
  }

  /** Once a frame, after the trains have moved. */
  update(dt, trains) {
    if (this.dirty) this._build();
    const sites = this.sites;
    if (!sites.length) return;
    this.time += dt;
    for (const s of sites) { s.want = false; for (const e of s.entries) e.stop = Infinity; }
    for (const t of trains) {
      if (!t.active) continue;
      const list = this.byLine[t.li];
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        // (one standing well short of it, held by a signal, does not keep the street shut)
        if (e.s0 - t.s < (t.v < 0.3 ? 6 : NEAR + t.v * AHEAD) && t.s - this.len < e.s1 + 6) e.site.want = true;
      }
    }
    const G = this.game, T = G.traffic, P = G.player, vehicles = G.vehicles?.list, people = G.people?.list;
    for (const s of sites) {
      s.closed = s.want;
      s.since = s.closed ? s.since + dt : 0;
      s.arm = Math.max(0, Math.min(1, s.arm + (s.closed ? (s.since > 1.5 ? dt / 3 : 0) : -dt / 2.5)));
      if (!s.closed) continue;
      if (T?.hash) {
        const h = T.hash, cs = h.cell, R = s.r + 8;
        for (let ix = Math.floor((s.x - R) / cs); ix <= Math.floor((s.x + R) / cs); ix++)
          for (let iz = Math.floor((s.z - R) / cs); iz <= Math.floor((s.z + R) / cs); iz++)
            for (let id = h.head[h.key(ix, iz)]; id >= 0; id = h.next[id]) {
              if (id >= T.total) continue;
              const c = T.cars[id];
              if (!c.active) continue;
              let on = false;
              for (let k = -1; k <= 1; k++) on = this._block(s, c.x + c.hx * k * (c.half - 1), c.y, c.z + c.hz * k * (c.half - 1), 1) || on;
              if (on && c.knocked) this._shove(s, c, dt);
            }
      }
      if (vehicles) for (const v of vehicles) {
        if (v.type && v.type !== 'car') continue;
        const hx = -Math.sin(v.yaw), hz = -Math.cos(v.yaw);
        let on = false;
        for (let k = -1; k <= 1; k++) on = this._block(s, v.pos.x + hx * k * 1.4, v.pos.y, v.pos.z + hz * k * 1.4, 1) || on;
        if (on && !(v === P?.vehicle && P.mode !== 'foot')) this._shove(s, v.pos, dt); // left there: pushed off
      }
      if (P?.pos && P.mode === 'foot' && !P.riding) this._block(s, P.pos.x, P.pos.y, P.pos.z, 0.4);
      if (people) for (const p of people) if (p.state && p.state !== 'ride' && p.state !== 'alight' && p.state !== 'board') this._block(s, p.x, p.y, p.z, 0.3);
    }
    this._draw();
    this._ring(dt);
  }

  // slides something off the tracks, to the nearer side
  _shove(s, o, dt) {
    const c = -(o.x - s.x) * s.tz + (o.z - s.z) * s.tx, way = c > (s.c0 + s.c1) / 2 ? 1 : -1;
    o.x -= s.tz * way * dt * 2.5; o.z += s.tx * way * dt * 2.5;
  }

  _ring(dt) {
    this.bell -= dt;
    const p = this.game.player?.pos, audio = this.game.audio;
    if (this.bell > 0 || !p || !audio?.tone) return;
    let near = 0;
    for (const s of this.sites) if (s.closed) near = Math.max(near, 1 - Math.hypot(s.x - p.x, s.z - p.z) / 120);
    if (near <= 0) return;
    this.bell = 0.42;
    audio.tone(1180, 0.3, 0.09 * near, 0, 'triangle');
    audio.tone(1575, 0.22, 0.04 * near, 0, 'sine');
  }

  // ---------- gates ----------
  _mesh() {
    const scene = this.game.scene;
    // a post with the crossbuck and the lamp bar; its face is towards +z, where the drivers come from
    this.posts = instanced(scene, boxes([
      [0, 1.4, 0, 0.14, 2.8, 0.14, 0x9aa0a6], [0, 0.25, 0, 0.34, 0.5, 0.34, 0x6d7278],
      [0, 2.75, 0.09, 1.3, 0.2, 0.04, 0xf2f2ee], [0, 2.75, 0.09, 0.2, 0.7, 0.03, 0xf2f2ee], [0, 2.75, 0.115, 0.9, 0.06, 0.01, 0x16181a],
      [0, 2.15, 0.06, 0.9, 0.1, 0.08, 0x22252a], [-0.34, 2.15, 0.08, 0.34, 0.34, 0.08, 0x16181a], [0.34, 2.15, 0.08, 0.34, 0.34, 0.08, 0x16181a],
    ]), GATES);
    // the arm, one metre long from its pivot along +x, striped
    this.arms = instanced(scene, boxes(Array.from({ length: 6 }, (_, i) => [(i + 0.5) / 6, 0, 0, 1 / 6, 0.11, 0.07, i % 2 ? 0xc8231c : 0xf2f2ee])), GATES);
    this.lamps = instanced(scene, boxes([[0, 0, 0, 0.22, 0.22, 0.03, 0xff2a1a]]), GATES, undefined, false);
    if (this.lamps.material.emissive) { this.lamps.material.emissive.setHex(0xff2a1a); this.lamps.material.emissiveIntensity = 0.7; }
    this.gates = [];
  }

  /** A gate on the right of each way into each crossing. */
  _place() {
    const gates = this.gates;
    gates.length = 0;
    this.posts.instanceMatrix.array.fill(0);
    for (const s of this.sites) s.gates = [];
    for (const s of this.sites) for (const r of s.roads) {
      const across = -r.dx * s.tz + r.dz * s.tx; // how fast this road gets across the tracks
      if (Math.abs(across) < 0.35) continue;
      for (const way of r.oneway ? [1] : [1, -1]) {
        if (gates.length >= GATES) break;
        const dx = r.dx * way, dz = r.dz * way, k = across * way;
        const c = -(r.x - s.x) * s.tz + (r.z - s.z) * s.tx;
        const back = ((k > 0 ? c - s.c0 : s.c1 - c) + 0.5) / Math.abs(across);
        const rx = -dz, rz = dx; // to the right of the way in
        const g = { ix: dx, iz: dz, mx: r.x - dx * back, mz: r.z - dz * back, w: r.w, deep: (s.c1 - s.c0 + 1) / Math.abs(across), s, x: r.x - dx * back + rx * (r.w / 2 + 0.4), z: r.z - dz * back + rz * (r.w / 2 + 0.4), ax: -rx, az: -rz, fx: -dx, fz: -dz, len: r.oneway ? r.w : r.w / 2 + 0.2, drawn: -1 };
        put(this.posts.instanceMatrix.array, gates.length, g.x, 0.1, g.z, g.fz, 0, -g.fx, 0, 1, 0, g.fx, 0, g.fz);
        gates.push(g);
        s.gates.push(g);
      }
    }
    this.posts.count = this.arms.count = this.lamps.count = Math.max(1, gates.length);
    this.posts.instanceMatrix.needsUpdate = true;
    this.arms.instanceMatrix.array.fill(0);
    this.lamps.instanceMatrix.array.fill(0);
    this.arms.instanceMatrix.needsUpdate = this.lamps.instanceMatrix.needsUpdate = true;
  }

  _draw() {
    const gates = this.gates, A = this.arms.instanceMatrix.array, B = this.lamps.instanceMatrix.array;
    const blink = (this.time * 2) & 1;
    let arms = false, lamps = false;
    for (let i = 0; i < gates.length; i++) {
      const g = gates[i], s = g.s;
      if (g.drawn !== s.arm) {
        g.drawn = s.arm;
        arms = true;
        const up = (1 - s.arm) * 1.45, c = Math.cos(up), n = Math.sin(up);
        // x along the arm, rising with `up`; y square to it
        put(A, i, g.x + g.ax * 0.1, 1.15, g.z + g.az * 0.1, g.ax * c * g.len, n * g.len, g.az * c * g.len, -g.ax * n, c, -g.az * n, g.fx, 0, g.fz);
      }
      const lit = s.closed ? 1 + blink : 0;
      if (g.lit !== lit) {
        g.lit = lit;
        lamps = true;
        if (!lit) B.fill(0, i * 16, i * 16 + 16);
        else {
          const side = lit === 1 ? -0.34 : 0.34; // across the post's face
          put(B, i, g.x + g.fz * side + g.fx * 0.13, 2.25, g.z - g.fx * side + g.fz * 0.13, g.fz, 0, -g.fx, 0, 1, 0, g.fx, 0, g.fz);
        }
      }
    }
    if (arms) this.arms.instanceMatrix.needsUpdate = true;
    if (lamps) this.lamps.instanceMatrix.needsUpdate = true;
  }
}

// an instance matrix from its three axes and its place
function put(a, i, x, y, z, xx, xy, xz, yx, yy, yz, zx, zy, zz) {
  const o = i * 16;
  a[o] = xx; a[o + 1] = xy; a[o + 2] = xz; a[o + 3] = 0;
  a[o + 4] = yx; a[o + 5] = yy; a[o + 6] = yz; a[o + 7] = 0;
  a[o + 8] = zx; a[o + 9] = zy; a[o + 10] = zz; a[o + 11] = 0;
  a[o + 12] = x; a[o + 13] = y; a[o + 14] = z; a[o + 15] = 1;
}

function segDist(x, z, p, k) {
  const dx = p[k + 2] - p[k], dz = p[k + 3] - p[k + 1], t = Math.max(0, Math.min(1, ((x - p[k]) * dx + (z - p[k + 1]) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(x - p[k] - dx * t, z - p[k + 1] - dz * t);
}

// where road segment r crosses the track line of site s (within 14 m of the site's middle), with the road's direction
function cross(r, s) {
  const dx = r.bx - r.ax, dz = r.bz - r.az, den = dx * s.tz - dz * s.tx, l = Math.hypot(dx, dz) || 1;
  if (Math.abs(den) < 0.2 * l) return null;
  const u = ((s.x - r.ax) * s.tz - (s.z - r.az) * s.tx) / den;
  if (u < -0.02 || u > 1.02) return null;
  const x = r.ax + dx * u, z = r.az + dz * u;
  if (Math.hypot(x - s.x, z - s.z) > 14) return null;
  return { x, z, dx: dx / l, dz: dz / l, w: r.w, oneway: r.oneway };
}
