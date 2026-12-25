// Closes the lips tools/levels.py leaves where carriageways at slightly different heights overlap in plan: the lower
// one is raised to the higher and both are eased back at GRADE (0.6 m over 7.5 m), across nodes too. Only the heights
// section of public/city/r_*.json changes, so the drawn surface, collision and traffic all follow.
// Run after levels.py and before bake_shops.mjs:  node tools/slope.mjs   (--public <dir>: another build of the map)
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync, gunzipSync } from 'node:zlib';
import { heightAt, regionFromData } from '../src/regions.js';
import { unpackCity } from '../src/city.worker.js';
import { LINES } from '../src/cta.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const at = process.argv.indexOf('--public');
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

// Ceilings under the L: a road that runs below a raised track is not lifted into its deck, and the roads that lead to it
// or lie over it keep low enough to come down to it at GRADE. A ceiling is never under the height the road came with.
const first = Float32Array.from(stations, (t) => t.h), cap = new Float32Array(stations.length).fill(Infinity);
const under = new Map(); // station under a raised track: the height of its rails
for (const L of LINES) {
  for (let i = 0; i + 3 < L.pts.length; i += 2) {
    const [ax, az, bx, bz] = L.pts.slice(i, i + 4), dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz), k = i / 2;
    if (!l) continue;
    for (let s = 0; s <= l; s += STEP) {
      const x = ax + dx * s / l, z = az + dz * s / l, y = L.y ? L.y[k] + (L.y[k + 1] - L.y[k]) * s / l : 6.6;
      if (y < 2) continue;
      for (const a of [-CELL, 0, CELL]) for (const b of [-CELL, 0, CELL]) for (const t of grid.get(cell(x + a, z + b)) ?? []) {
        if (first[t.id] >= y - DECK_UNDER || Math.hypot(t.x - x, t.z - z) > 2 + t.e.w / 2) continue;
        cap[t.id] = Math.min(cap[t.id], Math.max(first[t.id], y - DECK_UNDER - HEAD));
        under.set(t, Math.min(y, under.get(t) ?? Infinity));
      }
    }
  }
}
for (const t of stations) {
  if (GROUND.some(([x0, x1, z0, z1]) => t.x >= x0 && t.x <= x1 && t.z >= z0 && t.z <= z1)) cap[t.id] = Math.min(cap[t.id], first[t.id]);
}
{
  const queue = stations.filter((t) => cap[t.id] < Infinity);
  for (let i = 0; i < queue.length; i++) {
    const t = queue[i];
    for (const [o, d, over] of t.next) {
      if (over && Math.abs(first[t.id] - first[o.id]) >= APART) continue;
      const v = Math.max(first[o.id], cap[t.id] + d * GRADE);
      if (v < cap[o.id] - 0.01 && v < 12) { cap[o.id] = v; queue.push(o); }
    }
  }
}

// highest first: along a road and over its nodes a height falls off at GRADE, or as steeply as the data's own ramp does
// there; across an overlap the other road comes up to it. No value ever exceeds the one it came from.
const heap = [];
const push = (h, t) => {
  let i = heap.push([h, t]) - 1;
  while (i && heap[(i - 1) >> 1][0] < h) { heap[i] = heap[(i - 1) >> 1]; i = (i - 1) >> 1; }
  heap[i] = [h, t];
};
const pop = () => {
  const top = heap[0], last = heap.pop();
  if (heap.length) {
    let i = 0;
    for (;;) {
      let j = i * 2 + 1;
      if (j >= heap.length) break;
      if (j + 1 < heap.length && heap[j + 1][0] > heap[j][0]) j++;
      if (heap[j][0] <= last[0]) break;
      heap[i] = heap[j]; i = j;
    }
    heap[i] = last;
  }
  return top;
};
// twice: what the first pass lifts meets roads it did not reach before
for (let pass = 0; pass < 2; pass++) {
  const was = Float32Array.from(stations, (t) => t.h);
  for (const t of stations) if (t.h > 0.05) push(t.h, t);
  while (heap.length) {
    const [h, t] = pop();
    if (h < t.h) continue;
    for (const [o, d, over] of t.next) {
      if (over && Math.abs(was[t.id] - was[o.id]) >= APART) continue; // only roads that were on one level
      const v = Math.min(was[o.id] + MOST, cap[o.id], over ? h : h - Math.max(d * GRADE, Math.abs(was[t.id] - was[o.id])));
      if (v > o.h + 0.01) { o.h = v; push(v, o); }
    }
  }
}

// Down under the L: a road that ends up closer to the deck than HEAD is let down, and eased into at GRADE. A bridge
// over another road is not: it keeps its height, and what leads up to it comes down no faster than GRADE.
const want = new Float32Array(stations.length).fill(Infinity), floor = new Float32Array(stations.length);
for (const [t, y] of under) want[t.id] = Math.min(want[t.id], Math.max(0, y - DECK_UNDER - HEAD));
function spread(values, sign, start) {
  const queue = [...start];
  for (let i = 0; i < queue.length; i++) {
    const t = queue[i];
    for (const [o, d, over] of t.next) {
      if (over && Math.abs(t.h - o.h) >= APART) continue;
      const v = values[t.id] + sign * d * GRADE;
      if (sign > 0 ? v < values[o.id] - 0.01 && v < o.h : v > values[o.id] + 0.01 && v > 0) { values[o.id] = v; queue.push(o); }
    }
  }
}
spread(want, 1, stations.filter((t) => want[t.id] < t.h - 0.02));
const low = stations.filter((t) => want[t.id] < t.h - 0.02);
if (low.length) {
  const bridges = [];
  for (const t of stations) {
    if (t.h < APART_UP) continue;
    let over = false;
    for (const a of [-CELL, 0, CELL]) for (const b of [-CELL, 0, CELL]) for (const o of grid.get(cell(t.x + a, t.z + b)) ?? []) {
      if (o.e !== t.e && t.h - o.h >= APART_UP && Math.hypot(o.x - t.x, o.z - t.z) < (o.e.w + t.e.w) / 2 - 1) over = true;
    }
    if (over) { floor[t.id] = t.h; bridges.push(t); }
  }
  spread(floor, -1, bridges);
}
const forced = [];
let let_down = 0;
for (const t of low) {
  const h = Math.max(floor[t.id], want[t.id]);
  if (floor[t.id] > want[t.id] + 0.05 && under.has(t)) forced.push(t);
  if (h < t.h - 0.02) { t.h = h; let_down++; }
}
console.log(`${let_down} stations let down under the L; held up by a bridge: ${[...new Set(forced.map((t) => `${Math.round(t.x / 20) * 20},${Math.round(t.z / 20) * 20}`))].join(' ') || 'none'}`);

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
    most = Math.max(most, ...e.st.map((t) => t.h - first[t.id]));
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
console.log(`${stations.length} stations, ${pairs} overlaps; ${changed} edges in ${files} files raised, by ${most.toFixed(2)} m at most`);
