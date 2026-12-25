// A last touch to the heights, after slope.mjs and before bake_shops.mjs: the lanes that the drawn decks (src/decks.js)
// drape more than 10 cm from the graph's height are moved to where they are drawn, and roads that lie over one another
// with a small step between them are brought to one height. Eased along the roads; only the heights section changes.
// node tools/nudge.mjs <drape_points.tsv> <lane_steps.tsv> [--public <dir>]
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync, gunzipSync } from 'node:zlib';
import { heightAt, regionFromData } from '../src/regions.js';
import { unpackCity } from '../src/city.worker.js';
import { LINES } from '../src/cta.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const at = process.argv.indexOf('--public');
const [dragFile, stepFile] = process.argv.slice(2);
const city = join(resolve(at < 0 ? join(root, 'public') : process.argv[at + 1]), 'city');
const GRADE = 0.08; // rise per metre of the ease
const APART = 2; // m: roads differing by more than this are on two levels, and stay so
const MOST = 1.5; // m: no road is lifted further than this, so that no chain of overlaps lifts a whole interchange
const DECK_UNDER = 1.0; // m: the L's deck reaches this far under its rails (src/city.worker.js)
const HEAD = 4.3; // m: the room every road under the L is to have to its deck
const APART_UP = 3.5; // m: a road this far above another in plan is a bridge over it, and is not let down
// as GROUND in tools/levels.py (x0, x1, z0, z1): what lies on the ground there is not lifted
const GROUND = [[-100, 160, 900, 2050]];
const STEP = 2, CELL = 32;

const regions = [], edges = [], nodes = new Map();
for (const [rx, rz] of JSON.parse(readFileSync(join(city, 'index.json'))).regions) {
  const file = join(city, `r_${rx}_${rz}.json`), data = JSON.parse(readFileSync(file));
  const r = regionFromData(await unpackCity(data), data[1], rx, rz);
  const list = r.edges.map((e) => {
    const node = (i) => {
      const k = `${Math.round(r.nx[i] * 10)},${Math.round(r.nz[i] * 10)}`;
      return nodes.get(k) ?? nodes.set(k, nodes.size).get(k);
    };
    return { pts: e.pts, w: e.w, lv: e.lv, a: node(e.a), b: node(e.b) };
  });
  regions.push({ file, meta: data[1], list });
  edges.push(...list);
}

// stations along the edges that are raised or come near one
const cell = (x, z) => Math.floor(x / CELL) * 65536 + Math.floor(z / CELL);
function walk(e) {
  const p = e.pts, cum = [0];
  for (let i = 2; i < p.length; i += 2) cum.push(cum[cum.length - 1] + Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]));
  const len = cum[cum.length - 1], marks = [0, len];
  for (let s = STEP; s < len - 0.5; s += STEP) marks.push(s);
  if (e.lv) for (let i = 0; i < e.lv.length; i += 2) if (e.lv[i] > 0.5 && e.lv[i] < len - 0.5) marks.push(e.lv[i]);
  marks.sort((a, b) => a - b);
  let i = 0;
  return marks.filter((s, k) => !k || s - marks[k - 1] > 0.3 || s === len).map((s) => {
    while (i < cum.length - 2 && s > cum[i + 1]) i++;
    const l = cum[i + 1] - cum[i] || 1, u = (s - cum[i]) / l;
    return { e, s, x: p[i * 2] + (p[i * 2 + 2] - p[i * 2]) * u, z: p[i * 2 + 1] + (p[i * 2 + 3] - p[i * 2 + 1]) * u, h: heightAt(e, s), next: [], id: 0 };
  });
}
const high = new Set();
for (const e of edges) {
  e.raised = !!e.lv && e.lv.some((v, i) => i & 1 && v > 0.05);
  if (e.raised) for (const t of walk(e)) for (const a of [-CELL, 0, CELL]) for (const b of [-CELL, 0, CELL]) high.add(cell(t.x + a, t.z + b));
}
const stations = [], grid = new Map(), atNode = new Map();
for (const e of edges) {
  const p = e.pts;
  let near = e.raised;
  for (let i = 0; i < p.length && !near; i += 2) near = high.has(cell(p[i], p[i + 1]));
  if (!near) continue;
  const list = e.st = walk(e);
  for (const [k, t] of list.entries()) {
    t.id = stations.push(t) - 1;
    if (k) { const o = list[k - 1], d = t.s - o.s; t.next.push([o, d]); o.next.push([t, d]); }
    const key = cell(t.x, t.z);
    (grid.get(key) ?? grid.set(key, []).get(key)).push(t);
  }
  for (const [n, t] of [[e.a, list[0]], [e.b, list[list.length - 1]]]) (atNode.get(n) ?? atNode.set(n, []).get(n)).push(t);
}
for (const list of atNode.values()) for (const t of list) for (const o of list) if (o !== t) t.next.push([o, 0]);
// a station of one road where the carriageway of another lies over its lanes, on the same level
let pairs = 0;
for (const t of stations) {
  const reach = new Set();
  for (const a of [-CELL, 0, CELL]) for (const b of [-CELL, 0, CELL]) for (const o of grid.get(cell(t.x + a, t.z + b)) ?? []) {
    if (o.e === t.e || reach.has(o.e)) continue;
    if (Math.hypot(o.x - t.x, o.z - t.z) > Math.max(1.6, (o.e.w + t.e.w) / 2 - 1.2) || Math.abs(o.h - t.h) >= APART) continue;
    reach.add(o.e);
    t.next.push([o, 0, true]);
    o.next.push([t, 0, true]);
    pairs++;
  }
}

const first = Float32Array.from(stations, (t) => t.h);
const EASE = 0.03; // the move dies away by this much a metre, so a slope grows by 3 in a hundred at most
const near = (x, z, r) => {
  const out = [], n = Math.ceil(r / CELL);
  for (let a = -n; a <= n; a++) for (let b = -n; b <= n; b++) for (const t of grid.get(cell(x + a * CELL, z + b * CELL)) ?? []) if (Math.hypot(t.x - x, t.z - z) <= r) out.push(t);
  return out;
};
const rows = (f) => readFileSync(f, 'utf8').trim().split('\n').map((l) => l.split('\t')).filter((r) => !Number.isNaN(+r[0]));

// Where a driven lane is draped or steps, the roads that lie over one another there are brought to one height (a road on
// the ground cannot move, so the raised one comes down to it): the stations within 7 m of each point, with those they
// lie over at less than BLEND.
const BLEND = 1.7, partners = new Map(), seen = new Set();
for (const file of [dragFile, stepFile]) for (const r of rows(file)) {
  for (const t of near(+r[0], +r[1], file === stepFile ? 30 : 7)) {
    if (seen.has(t)) continue;
    seen.add(t);
    for (const o of near(t.x, t.z, 20)) {
      if (o.e === t.e || Math.abs(o.h - t.h) >= BLEND || Math.hypot(o.x - t.x, o.z - t.z) > (o.e.w + t.e.w) / 2) continue;
      for (const [p, q] of [[t, o], [o, t]]) (partners.get(p) ?? partners.set(p, new Set()).get(p)).add(q);
    }
  }
}
const goal = new Map([...partners.keys()].map((t) => [t, t.h]));
for (let it = 0; it < 30; it++) {
  for (const [t, set] of partners) {
    if (t.h < 0.02) continue;
    let sum = goal.get(t), n = 1, ground = false;
    for (const o of set) { if (o.h < 0.02) ground = true; sum += goal.get(o); n++; }
    goal.set(t, ground ? 0 : sum / n);
  }
}
const target = new Map([...goal].map(([t, h]) => [t, h - t.h]));
// what may not move: the streets on the ground by Michigan Avenue, roads under the L (no higher than they are),
const roof = new Float32Array(stations.length).fill(Infinity), base = new Float32Array(stations.length).fill(-Infinity);
for (const L of LINES) {
  for (let i = 0; i + 3 < L.pts.length; i += 2) {
    const [ax, az, bx, bz] = L.pts.slice(i, i + 4), l = Math.hypot(bx - ax, bz - az), k = i / 2;
    if (!l) continue;
    for (let s = 0; s <= l; s += STEP) {
      const x = ax + (bx - ax) * s / l, z = az + (bz - az) * s / l, y = L.y ? L.y[k] + (L.y[k + 1] - L.y[k]) * s / l : 6.6;
      if (y < 2) continue;
      for (const t of near(x, z, 14)) {
        if (t.h >= y - 1 || Math.hypot(t.x - x, t.z - z) > 2 + t.e.w / 2) continue;
        roof[t.id] = Math.min(roof[t.id], Math.max(t.h, y - 1 - 4.3));
      }
    }
  }
}
// and bridges and what passes under them keep their room (4.3 m under 0.9 of deck), or what little they had
const ROOM = 5.2;
for (const t of stations) {
  if (GROUND.some(([x0, x1, z0, z1]) => t.x >= x0 && t.x <= x1 && t.z >= z0 && t.z <= z1)) { roof[t.id] = base[t.id] = t.h; continue; }
  for (const o of near(t.x, t.z, 20)) {
    if (o.e === t.e || Math.hypot(o.x - t.x, o.z - t.z) > (o.e.w + t.e.w) / 2 - 1) continue;
    const gap = o.h - t.h;
    if (gap >= 3.5) roof[t.id] = Math.min(roof[t.id], t.h + Math.max(0, gap - ROOM) / 2);
    if (gap <= -3.5) base[t.id] = Math.max(base[t.id], t.h - Math.max(0, -gap - ROOM) / 2);
  }
}

// the move spreads along the roads and over their nodes
const up = new Float32Array(stations.length), down = new Float32Array(stations.length);
for (const [values, sign] of [[up, 1], [down, -1]]) {
  const queue = [];
  for (const [t, d] of target) if (d * sign > 0.02) { values[t.id] = Math.max(values[t.id], d * sign); queue.push(t); }
  for (let i = 0; i < queue.length; i++) {
    const t = queue[i];
    for (const [o, d, over] of t.next) {
      if (over) continue;
      const v = values[t.id] - d * EASE;
      if (v > values[o.id] + 0.01) { values[o.id] = v; queue.push(o); }
    }
  }
}
for (const t of stations) {
  const own = target.get(t);
  const move = own ?? up[t.id] - down[t.id];
  t.h = Math.max(0, Math.min(roof[t.id], Math.max(base[t.id], t.h + move)));
  if (Math.abs(t.h - first[t.id]) < 0.02) t.h = first[t.id];
}
// stations at one node have one height
for (const list of atNode.values()) {
  if (list.every((t) => Math.abs(t.h - first[t.id]) < 0.02)) continue;
  const h = list.reduce((a, t) => a + t.h, 0) / list.length;
  for (const t of list) t.h = h;
}
// no move makes a road steeper than 9 in a hundred, or than it was
let steep = 0;
for (let pass = 0; pass < 40; pass++) {
  steep = 0;
  for (const t of stations) for (const [o, d, over] of t.next) {
    if (over || d < 0.3) continue;
    const limit = Math.max(0.09 * d, Math.abs(first[t.id] - first[o.id])), over9 = (t.h - o.h) - limit;
    if (over9 > 0.015) {
      steep++;
      if (t.h > first[t.id]) t.h = Math.max(first[t.id], t.h - over9); else if (o.h < first[o.id]) o.h = Math.min(first[o.id], o.h + over9);
    }
  }
  if (!steep) break;
}
console.log(`${target.size} stations brought together; ${steep} steps still over the slope`);

// back into the files: the old section is rebuilt from what was read, to find where it starts
const words = (list) => {
  const out = [0];
  for (const [k, e] of list.entries()) {
    if (!e.lv) continue;
    out[0]++;
    out.push(k, e.lv.length / 2);
    for (let i = 0, last = 0; i < e.lv.length; i += 2) {
      const s = Math.round(e.lv[i] * 10);
      out.push(s - last, Math.round(e.lv[i + 1] * 10));
      last = s;
    }
  }
  return Uint16Array.from(out);
};
let changed = 0, most = 0, files = 0;
for (const r of regions) {
  const raw = gunzipSync(Buffer.from(JSON.parse(readFileSync(r.file))[0], 'base64'));
  const old = words(r.list), head = raw.length - old.length * 2;
  if (head < 0 || !raw.subarray(head).equals(Buffer.from(old.buffer))) throw new Error(`${r.file}: heights are not where they should be`);
  let touched = false;
  for (const e of r.list) {
    if (!e.st || e.st.every((t) => Math.abs(t.h - first[t.id]) < 0.05)) continue;
    changed++;
    touched = true;
    most = Math.max(most, ...e.st.map((t) => Math.abs(t.h - first[t.id])));
    // the fewest points that stay within 4 cm
    const v = e.st.map((t) => [Math.round(t.s * 10) / 10, Math.round(t.h * 10) / 10]), kept = [v[0]];
    for (let i = 0, j; i < v.length - 1; i = j) {
      for (j = i + 1; j + 1 < v.length; j++) {
        const [s0, y0] = v[i], [s1, y1] = v[j + 1];
        if (!v.slice(i + 1, j + 1).every(([s, y]) => Math.abs(y0 + (y1 - y0) * (s - s0) / (s1 - s0 || 1) - y) < 0.04)) break;
      }
      kept.push(v[j]);
    }
    e.lv = Float32Array.from(kept.flat());
  }
  if (!touched) continue;
  files++;
  const out = Buffer.concat([raw.subarray(0, head), Buffer.from(words(r.list).buffer)]);
  writeFileSync(r.file, JSON.stringify([gzipSync(out, { level: 9 }).toString('base64'), r.meta]));
}
console.log(`${changed} edges in ${files} files moved, by ${most.toFixed(2)} m at most`);
