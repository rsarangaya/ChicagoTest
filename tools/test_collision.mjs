// node tools/test_collision.mjs : collision queries on a synthetic tile and on the real city.bin
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { Collision } from '../src/collision.js';
import * as W from '../src/city.worker.js';

let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };
const near = (a, b, msg, eps = 1e-3) => ok(Math.abs(a - b) < eps, `${msg}: ${a} != ${b}`);

// ---- synthetic tile: flat ground 100 x 100, a 10 x 10 block 8 m tall at (20..30, 20..30), a thin railing at x = 50
{
  const b = new W.ColBuilder();
  b.tri(0, 0, 0, 0, 0, 100, 100, 0, 100); b.tri(0, 0, 0, 100, 0, 100, 100, 0, 0);
  const ring = [20, 20, 30, 20, 30, 30, 20, 30]; // same orientation as city.bin
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    b.wall(ring[i * 2], ring[i * 2 + 1], ring[j * 2], ring[j * 2 + 1], 0, 8);
  }
  b.tri(20, 8, 20, 30, 8, 30, 30, 8, 20); b.tri(20, 8, 20, 20, 8, 30, 30, 8, 30);
  b.wall(50, 0, 50, 100, -0.9, 1.1);
  const col = new Collision();
  col.addTile(b.build());

  near(col.floor(5, 5, 10), 0, 'ground');
  near(col.floor(25, 25, 10), 8, 'roof');
  near(col.floor(25, 25, 3), 0, 'ground under roof when yMax is low');
  ok(col.floor(200, 5, 10) === -Infinity, 'outside is water');
  ok(col.floor(5, 5, -1) === -Infinity, 'nothing below ground');

  const p = { x: 19.8, z: 25 };
  ok(col.push(p, 0.4, 0.1, 1.8), 'hits wall');
  near(p.x, 19.6, 'pushed out of west face', 2e-3); near(col.nx, -1, 'normal x'); near(col.nz, 0, 'normal z');
  p.x = 19.8; p.z = 19.8;
  col.push(p, 0.4, 0.1, 1.8);
  ok(Math.hypot(p.x - 20, p.z - 20) >= 0.4 - 1e-3, 'corner resolved');
  p.x = 19.8; p.z = 25;
  ok(!col.push(p, 0.4, 8.5, 10), 'above the block');
  // walking into walls in steps smaller than r never tunnels, at any angle
  for (let a = 0; a < 64; a++) {
    const ang = a / 64 * Math.PI * 2;
    const q = { x: 25 - Math.cos(ang) * 12, z: 25 - Math.sin(ang) * 12 };
    for (let s = 0; s < 80; s++) {
      q.x += Math.cos(ang) * 0.38; q.z += Math.sin(ang) * 0.38;
      col.push(q, 0.4, 0.1, 1.8);
      ok(!(q.x > 20 && q.x < 30 && q.z > 20 && q.z < 30), `no tunnelling ${a}`);
    }
  }
  const rail = { x: 49.7, z: 40 };
  col.push(rail, 0.4, 0, 1.8); near(rail.x, 49.6, 'railing west side', 2e-3);
  rail.x = 50.3; col.push(rail, 0.4, 0, 1.8); near(rail.x, 50.4, 'railing east side', 2e-3);

  near(col.ray(5, 4, 25, 1, 0, 0, 100), 15, 'ray to wall');
  near(col.ray(25, 20, 25, 0, -1, 0, 100), 12, 'ray to roof');
  near(col.ray(5, 4, 5, 0, -1, 0, 100), 4, 'ray to ground');
  near(col.ray(5, 4, 5, 0, 1, 0, 100), 100, 'ray to sky');
  near(col.ray(5, 20, 25, 1, 0, 0, 100), 100, 'ray over the block');
  near(col.ray(-30, 4, 25, 1, 0, 0, 100), 50, 'ray starting outside the tile');
}

// ---- the real map
const file = new URL('../public/city.bin', import.meta.url);
if (existsSync(file)) {
  const raw = gunzipSync(readFileSync(file));
  let t = performance.now();
  const city = W.decode(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  const decodeMs = performance.now() - t;
  const roads = W.prepareRoads(city);
  const col = new Collision();
  const sum = { verts: 0, tris: 0, marks: 0, floors: 0, walls: 0, lamps: 0, trees: 0, bytes: 0 };
  t = performance.now();
  for (const tile of city.tiles) {
    const { mesh, col: c } = W.meshTile(tile, city);
    const marks = W.meshMarks(city, roads, tile.tz * city.NX + tile.tx);
    const props = W.placeProps(tile, city, roads);
    ok(mesh.position.every(Number.isFinite), 'finite positions');
    col.addTile(c);
    sum.verts += mesh.position.length / 3; sum.tris += mesh.index.length / 3; sum.marks += marks.index.length / 3;
    sum.floors += c.tris.length / 9; sum.walls += c.walls.length / 6;
    sum.lamps += props.lamps.length / 3; sum.trees += props.trees.length / 4;
    for (const a of [...Object.values(mesh), ...Object.values(marks)]) sum.bytes += a.byteLength;
  }
  const meshMs = performance.now() - t;
  const far = W.meshFar(city);
  console.log(`decode ${decodeMs.toFixed(0)} ms, mesh ${meshMs.toFixed(0)} ms, far ${far.index.length / 3} tris`, sum,
    `graph ${city.graph.nx.length} nodes ${city.graph.edges.length} edges, signals ${city.graph.sig.reduce((a, b) => a + b, 0)}`);
  ok(col.floor(120, 60, 2) >= 0, 'spawn has ground');
  // random walkers on the streets must never end up inside a building
  const inside = (x, z) => city.tiles.some((tl) => tl.buildings.some((b) => b.lo < 0.5 && b.hi > 3 && b.ring.length > 8 && W.inRing(b.ring, x, z)));
  let seed = 1;
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  let walked = 0, bad = 0;
  for (let n = 0; n < 60; n++) {
    const p = { x: -600 + rnd() * 1200, z: -100 + rnd() * 1200 };
    if (col.floor(p.x, p.z, 0.5) < 0 || inside(p.x, p.z)) continue;
    col.push(p, 0.4, 0.3, 1.9);
    let a = rnd() * 6.28;
    for (let s = 0; s < 150; s++) {
      if (rnd() < 0.04) a = rnd() * 6.28;
      p.x += Math.cos(a) * 0.35; p.z += Math.sin(a) * 0.35;
      col.push(p, 0.4, 0.3, 1.9);
    }
    walked++;
    if (inside(p.x, p.z)) bad++;
  }
  console.log(`walkers ${walked}, ended inside a footprint: ${bad}`);
  // speed
  const q = { x: 0, z: 0 };
  t = performance.now();
  for (let i = 0; i < 20000; i++) { q.x = -800 + (i % 1600); q.z = 300 + (i % 700); col.floor(q.x, q.z, 3); col.push(q, 0.4, 0.3, 1.9); }
  const fp = (performance.now() - t) / 20000 * 1000;
  t = performance.now();
  for (let i = 0; i < 2000; i++) col.ray(-800 + (i % 1600), 3, 300 + (i % 700), 0.8, -0.05, 0.598, 60);
  console.log(`floor+push ${fp.toFixed(1)} us, ray(60 m) ${((performance.now() - t) / 2000 * 1000).toFixed(1)} us`);
}
console.log(`ok, ${checks} checks`);
