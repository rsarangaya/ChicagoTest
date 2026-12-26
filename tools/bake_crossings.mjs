// The level crossings, worked out once from the map and the lines, so that the game has nothing to search while it
// runs: writes src/xings.js. Run after a change to public/city (tools/tracks.py) or to src/cta.js.
// node tools/bake_crossings.mjs
import fs from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { Scene, PerspectiveCamera } from 'three/webgpu';
import { openSource } from '../src/regions.js';
import { Collision } from '../src/collision.js';
import { Train } from '../src/train.js';

const CLEAR = 3.3;          // from the middle of a track to where the road is free of its trains
const LOW = 0.35;           // rails up to this height lie in the street
const JOIN = 16;            // mapped points this close belong to one crossing
const HIGH = 1.8;           // and up to this height a train on them still meets a person walking

const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  if (!String(url).startsWith('file:')) return realFetch(url);
  const path = fileURLToPath(url);
  return fs.existsSync(path) ? new Response(fs.readFileSync(path)) : new Response('', { status: 404 });
};
const source = await openSource(pathToFileURL(new URL('../public/', import.meta.url).pathname).href);

const game = { scene: new Scene(), camera: new PerspectiveCamera(), col: new Collision(), city: { on() {} }, time: 0, dt: 0.05, paused: false };
const train = new Train(game);
for (let i = 0; i < 1e6 && !train.ready; i++) train.update(0.05);
const lines = train.lines;

/** The tracks that run in the street at (x, z): line, distance along it, and its direction there. */
function onTrack(x, z) {
  const found = [];
  lines.forEach((L, li) => {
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


// the mapped points on a track, then every road near them
const hits = [], points = [], regions = [];
const index = JSON.parse(fs.readFileSync(new URL('../public/city/index.json', import.meta.url)));
for (const [rx, rz] of index.regions) {
  const r = await source.get(rx, rz);
  for (let i = 0; i < r.xings.length; i += 2) {
    const hit = onTrack(r.xings[i], r.xings[i + 1]);
    if (!hit.length) continue;
    hits.push(...hit);
    points.push({ x: r.xings[i], z: r.xings[i + 1] });
  }
  regions.push([rx, rz]);
}
// and wherever a road on the ground runs over rails in the street that the map has no crossing for
const low = new Map(); // 64 m cell -> [line, track point]
lines.forEach((L, li) => {
  for (let i = 0; i + 1 < L.m; i++) if (L.y[i] <= LOW && L.y[i] > -0.5) {
    const k = `${Math.floor(L.x[i] / 64)}_${Math.floor(L.z[i] / 64)}`;
    (low.get(k) ?? low.set(k, []).get(k)).push([li, i]);
  }
});
for (const [rx, rz] of regions) {
  for (const e of (await source.get(rx, rz)).edges) {
    if (e.lv?.some((v) => Math.abs(v) > 0.5)) continue; // a deck goes over, a tunnel under
    const p = e.pts;
    for (let j = 0; j + 3 < p.length; j += 2) {
      const ax = p[j], az = p[j + 1], bx = p[j + 2], bz = p[j + 3];
      for (let gx = Math.floor((Math.min(ax, bx) - 4) / 64); gx <= Math.floor((Math.max(ax, bx) + 4) / 64); gx++)
        for (let gz = Math.floor((Math.min(az, bz) - 4) / 64); gz <= Math.floor((Math.max(az, bz) + 4) / 64); gz++)
          for (const [li, i] of low.get(`${gx}_${gz}`) ?? []) {
            const L = lines[li], cx = L.x[i], cz = L.z[i], dx = L.x[i + 1] - cx, dz = L.z[i + 1] - cz, den = (bx - ax) * dz - (bz - az) * dx;
            if (Math.abs(den) < 0.3 * Math.hypot(bx - ax, bz - az) * Math.hypot(dx, dz)) continue;
            const u = ((cx - ax) * dz - (cz - az) * dx) / den, v = ((cx - ax) * (bz - az) - (cz - az) * (bx - ax)) / den;
            if (u < 0 || u > 1 || v < 0 || v > 1) continue;
            const x = cx + dx * v, z = cz + dz * v;
            if (points.some((q) => Math.hypot(q.x - x, q.z - z) < 2)) continue;
            // both tracks there, however far apart
            for (const h of onTrack(x, z)) if (!hits.some((o) => o.li === h.li && Math.abs(o.s - h.s) < 3)) hits.push(h);
            points.push({ x, z });
          }
    }
  }
}
const roads = [];
for (const [rx, rz] of regions) {
  if (!points.some((q) => q.x > rx * 2048 - 2100 && q.x < rx * 2048 + 4200 && q.z > rz * 2048 - 2100 && q.z < rz * 2048 + 4200)) continue;
  const r = await source.get(rx, rz);
  for (const e of r.edges) {
    const p = e.pts;
    for (let j = 0; j + 3 < p.length; j += 2) {
      if (points.some((q) => segDist(q.x, q.z, p, j) < 14)) roads.push({ ax: p[j], az: p[j + 1], bx: p[j + 2], bz: p[j + 3], w: e.w, oneway: e.oneway });
    }
  }
}

const sites = [];
for (const h of hits) {
  let s = sites.find((s) => Math.hypot(h.x - s.x, h.z - s.z) < JOIN && Math.abs(h.tx * s.tx + h.tz * s.tz) > 0.8);
  if (!s) sites.push(s = { x: h.x, z: h.z, tx: h.tx, tz: h.tz, hits: [], roads: [] });
  s.hits.push(h);
}
for (const s of sites) {
  // in the site's own frame: a along the track, c across it
  let a0 = 0, a1 = 0, c0 = 0, c1 = 0;
  for (const h of s.hits) {
    const a = (h.x - s.x) * s.tx + (h.z - s.z) * s.tz, c = -(h.x - s.x) * s.tz + (h.z - s.z) * s.tx;
    a0 = Math.min(a0, a); a1 = Math.max(a1, a); c0 = Math.min(c0, c); c1 = Math.max(c1, c);
  }
  for (const road of roads) {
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
}

// the rails in the street's level, as polylines (kept within 0.1 m), for whoever must keep clear of them (src/rails.js)
function thin(p) {
  const keep = [0, p.length - 1];
  const split = (a, b) => {
    let worst = 0.1, k = -1;
    for (let i = a + 1; i < b; i++) {
      const d = segDist(p[i][0], p[i][1], [p[a][0], p[a][1], p[b][0], p[b][1]], 0);
      if (d > worst) { worst = d; k = i; }
    }
    if (k >= 0) { keep.push(k); split(a, k); split(k, b); }
  };
  split(0, p.length - 1);
  return keep.sort((a, b) => a - b).map((i) => p[i]);
}
const rails = [], laid = new Set(); // 1 m cells already covered: lines share their tracks
for (const L of lines) {
  let run = [];
  const end = () => { if (run.length > 1) rails.push(thin(run).map(([x, z]) => `${Math.round(x * 10) / 10},${Math.round(z * 10) / 10}`).join(',')); run = []; };
  const mine = [];
  for (let i = 0; i < L.m; i++) {
    const x = L.x[i], z = L.z[i], key = `${Math.round(x)},${Math.round(z)}`;
    if (L.y[i] <= HIGH && L.y[i] > -0.5 && !laid.has(key)) { run.push([x, z]); mine.push(key); } else end();
  }
  end();
  for (const k of mine) laid.add(k);
}

const n = (v) => Math.round(v * 1000) / 1000;
const rows = sites.map((s) => JSON.stringify({
  x: n(s.x), z: n(s.z), tx: n(s.tx), tz: n(s.tz), a0: n(s.a0), a1: n(s.a1), c0: n(s.c0), c1: n(s.c1),
  roads: s.roads.map((r) => [n(r.x), n(r.z), n(r.dx), n(r.dz), n(r.w), r.oneway ? 1 : 0]),
  entries: s.entries.map((e) => [e.li, n(e.s0), n(e.s1), n(e.sc), e.sign, n(e.c)]),
}));
const out = new URL('../src/xings.js', import.meta.url), text = `// Written by tools/bake_crossings.mjs: do not edit. The level crossings: the site (its middle and the track's direction),
// its extent along and across the track, the roads over it [x, z, dx, dz, width, oneway], and the lines through it
// [line, from, to, at the middle (distances along the line), direction, offset across].
export default [
  ${rows.join(',\n  ')},
];
// every run of track a train on which meets a person on the pavement: x, z, x, z, ...
export const RAILS = [
  [${rails.join('],\n  [')}],
];
`;
if (process.argv.includes('--check')) process.exit(fs.readFileSync(out, 'utf8') === text ? 0 : 1);
fs.writeFileSync(out, text);
console.log(`${rails.length} runs of track at street level, ${sites.length} crossings, ${sites.reduce((a, s) => a + s.roads.length, 0)} roads`);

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
