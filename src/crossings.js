// Level crossings: where a CTA line runs in the street's own level (Brown Line by Kedzie and Rockwell, Pink Line to
// 54th/Cermak, Yellow Line in Skokie). The places are baked (src/xings.js). A site is closed while a train comes,
// stands or passes: the arms come down, the lamps flash and the bell rings. Cars stop short of it, and enter only when
// there is room beyond the tracks; whoever is on them drives or walks off. What is still in a train's way stops the
// train. Only the sites near the player are alive: elsewhere this costs next to nothing.
import { instanced, boxes } from './bus.js';
import XINGS from './xings.js';

const CLEAR = 3.3;          // from the middle of a track to where the road is free of its trains
const AHEAD = 9, NEAR = 22; // the bells start this many seconds before a train is due, and no later than this far out
const HALF_TRAIN = 1.45;    // half a car's width
const AWAKE = 260;          // a crossing this near the player is alive: cars are drawn to 250 m
const GATES = 128;

export class Crossings {
  /** lines: the built lines of train.js; len: a train's length. */
  constructor(game, lines, len) {
    this.game = game;
    this.lines = lines;
    this.len = len;
    this.byLine = lines.map(() => []);
    this.grid = new Map();      // 64 m cell -> sites
    this.live = [];             // the sites near the player
    this.box = [1, 0, 1, 0];    // x0, x1, z0, z1 of the live ones and their approaches: empty while none is
    this.lookT = 0;
    this.bell = 0;
    this.time = 0;
    this._pt = {};
    this._ahead = {};
    this.sites = XINGS.map((q) => {
      const s = { x: q.x, z: q.z, tx: q.tx, tz: q.tz, a0: q.a0, a1: q.a1, c0: q.c0, c1: q.c1, closed: false, want: false, since: 0, arm: 0, live: false, broke: 0 };
      s.roads = q.roads.map(([x, z, dx, dz, w, oneway]) => ({ x, z, dx, dz, w, oneway }));
      s.entries = q.entries.filter((e) => e[0] < lines.length).map(([li, s0, s1, sc, sign, c]) => ({ site: s, li, s0, s1, sc, sign, c, stop: Infinity }));
      s.r = Math.hypot(Math.max(-s.a0, s.a1), Math.max(-s.c0, s.c1));
      for (const e of s.entries) this.byLine[e.li].push(e);
      const R = s.r + 60;
      for (let ix = Math.floor((s.x - R) / 64); ix <= Math.floor((s.x + R) / 64); ix++)
        for (let iz = Math.floor((s.z - R) / 64); iz <= Math.floor((s.z + R) / 64); iz++) {
          const k = ix * 100000 + iz;
          if (!this.grid.has(k)) this.grid.set(k, []);
          this.grid.get(k).push(s);
        }
      return s;
    });
    // crossings a car cannot stand between are worked as one: they close together and are crossed in one go
    for (const s of this.sites) s.group = [s];
    for (const a of this.sites) for (const b of this.sites) {
      if (a.group === b.group || Math.hypot(a.x - b.x, a.z - b.z) > 30) continue;
      for (const s of b.group) { a.group.push(s); s.group = a.group; }
    }
    this._mesh();
    this._place();
    const parked = game.traffic?.parked;
    if (parked) { parked.slots.clear(); parked.x = 1e9; } // any spaces already laid out did not know of the tracks
  }

  /** Wakes the sites near (x, z) and puts the others to rest. */
  _wake(x, z) {
    const box = this.box, live = this.live;
    live.length = 0;
    box[0] = box[2] = 1e9; box[1] = box[3] = -1e9;
    for (const s of this.sites) {
      const on = s.group.some((o) => Math.abs(o.x - x) < AWAKE && Math.abs(o.z - z) < AWAKE);
      if (on) {
        live.push(s);
        const R = s.r + 60;
        box[0] = Math.min(box[0], s.x - R); box[1] = Math.max(box[1], s.x + R); box[2] = Math.min(box[2], s.z - R); box[3] = Math.max(box[3], s.z + R);
      } else if (s.live) { // left behind: open, arms up
        s.closed = false; s.since = 0; s.arm = 0; s.broke = 0;
        for (const e of s.entries) e.stop = Infinity;
        this.rest = true;
      }
      s.live = on;
    }
  }

  /** Whether (x, z) is anywhere near a live site: the cheap test made before any other. */
  nearby(x, z) { const b = this.box; return x > b[0] && x < b[1] && z > b[2] && z < b[3]; }

  /** The sites within 60 m of (x, z), or undefined. */
  near(x, z) { return this.grid.get(Math.floor(x / 64) * 100000 + Math.floor(z / 64)); }

  /** Whether (x, z) lies on a site's tracks, within pad of them. */
  inside(s, x, z, pad = 0) {
    const dx = x - s.x, dz = z - s.z, a = dx * s.tx + dz * s.tz, c = -dx * s.tz + dz * s.tx;
    return a > s.a0 - pad && a < s.a1 + pad && c > s.c0 - pad && c < s.c1 + pad;
  }

  /** The site whose tracks (x, z) is on, or null; closed: only a closed one. */
  at(x, z, pad = 0, closed = false) {
    if (closed && !this.nearby(x, z)) return null; // only a live one is ever closed
    const l = this.near(x, z);
    if (l) for (let i = 0; i < l.length; i++) if ((!closed || l[i].closed) && this.inside(l[i], x, z, pad)) return l[i];
    return null;
  }

  _onGroup(group, x, z) {
    for (let i = 0; i < group.length; i++) if (this.inside(group[i], x, z)) return true;
    return false;
  }

  /**
   * How far car c (of traffic T) may still go: `gap` as traffic has it, cut short before a crossing that is closed, or
   * that it could not get clear of. c.gap is what the vehicles ahead alone allow.
   */
  carGap(T, c, gap) {
    if (!this.nearby(c.x, c.z) || c.y > 2) return gap;
    const sites = this.live;
    for (let i = 0; i < sites.length; i++) {
      const s = sites[i], group = s.group;
      if (s !== group[0]) continue;
      // closed, it matters as far off as the path is known; open, only as far as a car looks to stop; behind, not at all
      const dx = s.x - c.x, dz = s.z - c.z, look = s.closed ? 60 : Math.min(60, c.v * c.v / 6 + 14), far = look + s.r + 25;
      if (Math.abs(dx) > far || Math.abs(dz) > far || (dx * c.hx + dz * c.hz < -s.r - 8 && c.leaving !== s)) continue;
      let enter = -1, leave = -1;
      for (let d = 0; d <= look; d += 2) {
        const q = T.ahead(c, d, this._pt), on = this._onGroup(group, q.x, q.z);
        if (on && enter < 0) enter = d;
        if (!on && enter >= 0) { leave = d; break; }
      }
      if (enter >= 0) for (let from = Math.max(0, enter - 2), i = 0; i < 4 && enter > 0; i++) { // to a few cm: a car stands on this
        const mid = (from + enter) / 2, q = T.ahead(c, mid, this._pt);
        if (this._onGroup(group, q.x, q.z)) enter = mid; else from = mid;
      }
      // the path is known one street ahead only, which can be too late to stop: its gate is seen from further back
      for (let j = 0; j < group.length; j++) for (const g of group[j].gates) {
        if (c.hx * g.ix + c.hz * g.iz < 0.85 || Math.abs((c.x - g.mx) * g.iz - (c.z - g.mz) * g.ix) > g.w / 2 + 0.5) continue;
        const d = (g.mx - c.x) * g.ix + (g.mz - c.z) * g.iz;
        if (d > c.half - 0.4 && d < 60 && (enter < 0 || d < enter)) { enter = d; if (leave < d) leave = d + g.deep; }
      }
      if (enter < 0) { if (c.leaving === s) c.leaving = null; continue; }
      if (leave < 0) leave = look;
      if (enter < c.half - 0.4) { // the nose is over the edge
        // on the tracks already: no light, sign or junction holds it here, only what is in the way
        // (nor does one let it stand there long with the crossing open)
        if (s.closed || c.waited > 6) c.leaving = s;
        if (c.leaving === s) { c.atLight = 0; return Math.max(gap, c.gap); } // and once on its way, all the way off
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
    const list = this.byLine[t.li];
    if (!list.length) return null;
    const stop = t.line.stops[t.next]?.head ?? Infinity;
    let next = null;
    for (let i = 0; i < list.length; i++) {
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
    if (!this.live.length) return Infinity;
    const list = this.byLine[t.li];
    let room = Infinity;
    for (let i = 0; i < list.length; i++) {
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
    const at = this.game.player?.pos;
    if (at && (this.lookT -= dt) <= 0) { this.lookT = 0.5; this._wake(at.x, at.z); }
    const sites = this.live;
    if (!sites.length) {
      if (this.rest) { this.rest = false; this._draw(); }
      return;
    }
    this.time += dt;
    for (const s of sites) { s.want = false; for (const e of s.entries) e.stop = Infinity; }
    for (const t of trains) {
      if (!t.active) continue;
      const list = this.byLine[t.li];
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        // (one standing well short of it, held by a signal, does not keep the street shut)
        if (e.site.live && e.s0 - t.s < (t.v < 0.3 ? 6 : NEAR + t.v * AHEAD) && t.s - this.len < e.s1 + 6) e.site.want = true;
      }
    }
    for (const s of sites) if (s.want) for (const o of s.group) o.want = true;
    const G = this.game, T = G.traffic, P = G.player, vehicles = G.vehicles?.list, people = G.people?.list;
    for (const s of sites) {
      s.closed = s.want;
      s.since = s.closed ? s.since + dt : 0;
      s.arm = Math.max(0, Math.min(1, s.arm + (s.closed ? (s.since > 1.5 ? dt / 3 : 0) : -dt / 2.5)));
      if (!s.closed) { s.broke = 0; continue; } // nothing to look for where no train is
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
        for (let k = -1; k <= 1; k++) on = this._block(s, v.pos.x + hx * k * 1.8, v.pos.y, v.pos.z + hz * k * 1.8, 1.1) || on; // nose and tail too
        if (on && !(v === P?.vehicle && P.mode !== 'foot')) this._shove(s, v.pos, dt); // left there: pushed off
      }
      if (P?.pos && P.mode === 'foot' && !P.riding) this._block(s, P.pos.x, P.pos.y, P.pos.z, 0.4);
      if (people) for (const p of people) if (p.state && p.state !== 'ride' && p.state !== 'alight' && p.state !== 'board') this._block(s, p.x, p.y, p.z, 0.3);
    }
    this.rest = false;
    this._draw();
    this._ring(dt);
    this._hit();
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
    for (const s of this.live) if (s.closed) near = Math.max(near, 1 - Math.hypot(s.x - p.x, s.z - p.z) / 120);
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

  // the player's car against a lowered arm: the arm gives way and swings up, the car loses a little speed
  _hit() {
    const v = this.game.player?.vehicle, gates = this.gates;
    const driving = v && this.game.player.mode !== 'foot' && (!v.type || v.type === 'car') ? v : null;
    for (let i = 0; i < gates.length; i++) {
      const g = gates[i];
      if (g.broken && g.s.arm === 0) g.broken = false;
      if (!driving || g.broken || g.s.arm < 0.6) continue;
      const dx = driving.pos.x - g.x, dz = driving.pos.z - g.z, along = dx * g.ax + dz * g.az, off = dx * g.fx + dz * g.fz;
      if (along < -0.8 || along > g.len + 1 || Math.abs(off) > 2.2 || Math.abs(driving.pos.y) > 2) continue;
      g.broken = true;
      driving.vel?.multiplyScalar(0.85);
      this.game.audio?.burst?.(600, 0.8, 0.25, 0.3, 'bandpass', 0.4);
    }
  }

  _draw() {
    const gates = this.gates, A = this.arms.instanceMatrix.array, B = this.lamps.instanceMatrix.array;
    const blink = (this.time * 2) & 1;
    let arms = false, lamps = false;
    for (let i = 0; i < gates.length; i++) {
      const g = gates[i], s = g.s;
      const arm = g.broken ? 0 : s.arm;
      if (g.drawn !== arm) {
        g.drawn = arm;
        arms = true;
        const up = (1 - arm) * 1.45, c = Math.cos(up), n = Math.sin(up);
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

