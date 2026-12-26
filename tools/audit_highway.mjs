// The expressway signs as baked (tile.w of public/city/p_*.json): each faces its road, stands clear of every
// carriageway or 5.2 m over it, has no leg in a lane or a building, and none doubles another. Counts by kind.
// Usage: node tools/audit_highway.mjs
import fs from 'node:fs';
import { openSource, context, regionsFor, heightAt, tileJob } from '../src/regions.js';
import { sightsOf, hides } from '../src/sightlines.js';
import { inRing } from '../src/city.worker.js';
import { on, at } from './exits_place.mjs';
import { ON_WALL, WALL_FROM } from './highway_place.mjs';

const real = globalThis.fetch;
globalThis.fetch = async (u) => { u = new URL(u); return u.protocol !== 'file:' ? real(u) : fs.existsSync(u) ? new Response(fs.readFileSync(u)) : new Response(null, { status: 404 }); };
const base = new URL('../public/', import.meta.url);
const src = await openSource(base.href);
const signs = [];
for (const name of fs.readdirSync(new URL('city/', base))) {
  const m = name.match(/^p_(-?\d+)_(-?\d+)\.json$/);
  if (!m) continue;
  for (const [key, tile] of Object.entries(JSON.parse(fs.readFileSync(new URL(`city/${name}`, base))).T)) {
    const [i, j] = key.split(',').map(Number), x0 = (m[1] * 4 + i) * 512, z0 = (m[2] * 4 + j) * 512;
    for (const [x, z, a, y, b, d] of tile.w ?? []) {
      const c = Array.isArray(d) ? d : null, shift = c ? 0 : (d ?? 0) / 100;
      const s = { x: x0 + x / 100, z: z0 + z / 100, tx: Math.cos(a / 1e6), tz: Math.sin(a / 1e6), y: y / 100, legs: c && b.map((v) => v / 100), shift, rows: c ? c.flatMap((p) => p[1]) : b };
      s.words = s.rows.flatMap((r) => r[1].map((q) => q[2] || q[1])).join(' ');
      s.kind = c ? (/MIN/.test(s.words) ? 'board' : 'guide') : /WRONG/.test(s.words) ? 'wrong' : /SPEED/.test(s.words) ? 'speed limit' : /MERGE/.test(s.words) ? 'merge'
        : /CURVE/.test(s.words) ? 'curve' : /EXPRESS/.test(s.words) ? 'express lanes' : /↑/.test(s.words) ? 'entrance' : /NORTH|SOUTH|EAST|WEST/.test(s.words) ? 'route marker' : 'name';
      signs.push(s);
    }
  }
}
// the exit signs (tile.x) stand by the same rule
for (const name of fs.readdirSync(new URL('city/', base))) {
  const m = name.match(/^p_(-?\d+)_(-?\d+)\.json$/);
  if (!m) continue;
  for (const [key, tile] of Object.entries(JSON.parse(fs.readFileSync(new URL(`city/${name}`, base))).T)) {
    const [i, j] = key.split(',').map(Number), x0 = (m[1] * 4 + i) * 512, z0 = (m[2] * 4 + j) * 512;
    for (const [x, z, a, y, side, ...lines] of tile.x ?? []) {
      signs.push({ x: x0 + x / 100, z: z0 + z / 100, tx: Math.cos(a / 1e6), tz: Math.sin(a / 1e6), y: y / 100, side, exit: true,
        shift: side * (y >= 150 ? 3.05 : 2.9), rows: lines.map((t) => [1.5, [[610, 'G', t]]]), words: lines.join(' '), kind: 'exit' });
    }
  }
}
const count = {}, bad = {};
const least = { post: Infinity, plate: Infinity, wall: 0 }; // m from the edge of the nearest carriageway at the sign's level
const fail = (why, s) => { (bad[why] ??= []).push(`${s.kind} ${s.x.toFixed(0)},${s.z.toFixed(0)} "${s.words}"`); };
for (const s of signs) {
  count[s.kind] = (count[s.kind] ?? 0) + 1;
  const tx = Math.floor(s.x / 512), tz = Math.floor(s.z / 512), near = new Map();
  for (const [a, b] of regionsFor(tx, tz)) { const r = await src.get(a, b); if (r) near.set(`${a}_${b}`, r); }
  const { city } = context(near, tx, tz), rx = -s.tz, rz = s.tx;
  const edges = city.graph.edges.filter(Boolean).map((e) => ({ e, h: on(e, s.x, s.z) })).filter((o) => o.h.d < 40);
  // facing: a road beside it going its readers' way (against it for wrong way)
  const want = s.kind === 'wrong' ? -1 : 1;
  if (!edges.some(({ e, h }) => h.d < e.w / 2 + 12 && (e.oneway ? h.tx * s.tx + h.tz * s.tz : Math.abs(h.tx * s.tx + h.tz * s.tz) * want) * want > 0.7)) fail('faces no road', s);
  // posts 0.6 m clear of every carriageway, or on top of a deck's parapet; plates on posts 0.3 m clear
  const level = (e, h) => Math.abs(heightAt(e, h.s) - s.y) < 2.5;
  for (const off of s.legs ?? [0]) {
    const x = s.x + rx * off, z = s.z + rz * off, half = s.legs ? 0.15 : s.exit ? 0.14 : 0.08;
    let near = Infinity;
    for (const { e } of edges) { const h = on(e, x, z); if (level(e, h)) near = Math.min(near, h.d - e.w / 2); }
    const wall = s.y >= WALL_FROM && near >= ON_WALL - 0.05;
    if (wall) least.wall++; else least.post = Math.min(least.post, near - half);
    if (!wall && near - half < 0.6) fail('post nearer than 0.6 m', s);
    if (s.y > 0.3 && s.y < WALL_FROM) fail('post where there is neither ground nor wall', s);
    if (city.tiles.some((t) => t.buildings.some((b) => b.hi > s.y + 0.5 && b.lo < s.y + 3 && inRing(b.ring, x, z)))) fail('post in a building', s);
  }
  if (!s.legs) {
    const half = Math.max(...s.rows.map((r) => r[1].reduce((a, q) => a + q[0], 0))) / 200;
    let near = Infinity;
    for (let i = 0; i <= 16; i++) {
      const k = s.shift - half + half * i / 8;
      for (const { e } of edges) { const h = on(e, s.x + rx * k, s.z + rz * k); if (level(e, h)) near = Math.min(near, h.d - e.w / 2); }
    }
    least.plate = Math.min(least.plate, near);
    if (near < 0.29) fail('plate nearer than 0.3 m', s);
  }
  // nothing of it low over a road: plates of a gantry from 5.2 m
  if (s.legs) {
    const [L, R] = s.legs;
    for (let k = L; k <= R; k += 1) {
      for (const { e } of edges) {
        const h = on(e, s.x + rx * k, s.z + rz * k), hy = heightAt(e, h.s);
        if (h.d < e.w / 2 && hy > s.y + 1 && hy - 1.2 < s.y + 5.6) { fail('gantry under a deck', s); k = R; break; }
      }
    }
  }
}
signs.sort((a, b) => a.x - b.x);
for (let i = 0; i < signs.length; i++) {
  for (let j = i + 1; j < signs.length && signs[j].x - signs[i].x < 40; j++) {
    const a = signs[i], b = signs[j], d = Math.hypot(a.x - b.x, a.z - b.z);
    if (a.tx * b.tx + a.tz * b.tz < 0.3) continue;
    if (d < 8) fail('two signs within 8 m', a);
    else if (d < 40 && a.words === b.words) fail('the same sign twice within 40 m', a);
  }
}
console.log(`${signs.length} signs`, count);
console.log(`nearest post to a carriageway ${least.post.toFixed(2)} m (${least.wall} legs and posts on a parapet), nearest plate edge ${least.plate.toFixed(2)} m; gantry plates 5.6 m over the road`);
for (const [k, v] of Object.entries(bad)) console.log(`${v.length} ${k}; e.g. ${v.slice(0, 3).join(' | ')}`);
// trees: none left in the sight lines (60 m and 30 m before each sign), across region borders too
if (process.argv.includes('--trees')) {
  const lines = [], tiles = new Set();
  for (const name of fs.readdirSync(new URL('city/', base))) {
    const m = name.match(/^p_(-?\d+)_(-?\d+)\.json$/);
    if (!m) continue;
    for (const [key, tile] of Object.entries(JSON.parse(fs.readFileSync(new URL(`city/${name}`, base))).T)) {
      const [i, j] = key.split(',').map(Number);
      sightsOf(tile, (m[1] * 4 + i) * 512, (m[2] * 4 + j) * 512, lines);
    }
  }
  const near = new Map();
  for (const l of lines) {
    for (const [x, z] of [[l[0], l[2]], [l[3], l[5]], [(l[0] + l[3]) / 2, (l[2] + l[5]) / 2]]) {
      for (const du of [-4, 4]) {
        for (const dv of [-4, 4]) {
          const k = `${Math.floor((x + du) / 512)},${Math.floor((z + dv) / 512)}`;
          if (!near.has(k)) near.set(k, new Set());
          near.get(k).add(l);
        }
      }
    }
  }
  let dropped = 0, left = 0, checked = 0;
  for (const [k, set] of near) {
    const [tx, tz] = k.split(',').map(Number), regions = new Map();
    for (const [a, b] of regionsFor(tx, tz)) { const r = await src.get(a, b); if (r) regions.set(`${a}_${b}`, r); }
    const home = regions.get(`${Math.floor(tx / 4)}_${Math.floor(tz / 4)}`);
    if (!home) continue;
    const msg = tileJob(regions, tx, tz, 0, [], false, [], await src.places(Math.floor(tx / 4), Math.floor(tz / 4)));
    const own = [...set];
    checked++;
    dropped += msg.hidden ?? 0;
    for (let i = 0; msg.trees && i < msg.trees.length; i += 4) if (hides(own, msg.trees[i], msg.trees[i + 1], msg.trees[i + 2])) left++;
  }
  console.log(`trees: ${checked} tiles beside signs, ${dropped} dropped from sight lines, ${left} left in one`);
  if (left) bad['tree in a sight line'] = [left];
}
if (Object.keys(bad).length) process.exit(1);
