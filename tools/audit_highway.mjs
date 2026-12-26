// The expressway signs as baked (tile.w of public/city/p_*.json): each faces its road, stands clear of every
// carriageway or 5.2 m over it, has no leg in a lane or a building, and none doubles another. Counts by kind.
// Usage: node tools/audit_highway.mjs
import fs from 'node:fs';
import { openSource, context, regionsFor, heightAt } from '../src/regions.js';
import { inRing } from '../src/city.worker.js';
import { on, at } from './exits_place.mjs';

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
const count = {}, bad = {};
const least = { post: Infinity, plate: Infinity }; // m from the edge of the nearest carriageway at the sign's level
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
  const points = s.legs ?? [0];
  for (const off of points) {
    const x = s.x + rx * off, z = s.z + rz * off;
    for (const { e } of edges) {
      const h = on(e, x, z);
      if (Math.abs(heightAt(e, h.s) - s.y) < 2.5) least.post = Math.min(least.post, h.d - e.w / 2 - (s.legs ? 0.15 : 0.08));
      if (h.d < e.w / 2 - 0.1 && Math.abs(heightAt(e, h.s) - s.y) < 2.5) { fail('post in a carriageway', s); break; }
    }
    if (city.tiles.some((t) => t.buildings.some((b) => b.hi > s.y + 0.5 && b.lo < s.y + 3 && inRing(b.ring, x, z)))) fail('post in a building', s);
  }
  // the plates of a sign on a post, which hang 2.2 m up
  if (!s.legs) {
    const half = Math.max(...s.rows.map((r) => r[1].reduce((a, q) => a + q[0], 0))) / 200;
    for (let k = s.shift - half; k <= s.shift + half + 0.01; k += half / 4) {
      for (const { e } of edges) {
        const h = on(e, s.x + rx * k, s.z + rz * k);
        if (Math.abs(heightAt(e, h.s) - s.y) < 2.5) least.plate = Math.min(least.plate, h.d - e.w / 2);
        if (h.d < e.w / 2 - 0.05 && Math.abs(heightAt(e, h.s) - s.y) < 2.5) { fail('plate over a lane', s); k = 1e9; break; }
      }
    }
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
console.log(`nearest post to a carriageway ${least.post.toFixed(2)} m, nearest plate of a post sign ${least.plate.toFixed(2)} m; gantry plates 5.6 m over the road`);
for (const [k, v] of Object.entries(bad)) console.log(`${v.length} ${k}; e.g. ${v.slice(0, 3).join(' | ')}`);
