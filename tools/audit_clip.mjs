// Clipping audit on the real regions: camera, player body, vehicles and parked cars against what is drawn.
//   node tools/audit_clip.mjs [--src <dir with player.js, camera.js, vehicles.js>] [--part camera,body,vehicles,parked,roofs]
//                             [--area Wrigleyville,...] [--samples 100] [--list 5]
// Collision queries of the game run on the collision data; every measurement is against the render triangles
// (tile meshes and stations) plus trees and lamps. Depths are in metres. Seeded: the same code gives the same numbers.
import { readFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import * as THREE from 'three/webgpu';
import { regionFromData, tileJob, regionKey, REGION, TILE } from '../src/regions.js';
import { unpackCity, ColBuilder } from '../src/city.worker.js';
import { Collision } from '../src/collision.js';
import { addStations } from '../src/stations.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const SRC = resolve(arg('src', join(ROOT, 'src')));
const PARTS = arg('part', 'camera,body,vehicles,parked,roofs').split(',');
const SAMPLES = +arg('samples', 100), LIST = +arg('list', 0);
const load = (f) => import(pathToFileURL(join(SRC, f)).href);
const { Player, WATER_Y } = await load('player.js');
const { Vehicles } = await load('vehicles.js');
const { CameraRig } = await load('camera.js');

const ll = (lat, lon) => [(lon + 87.626) * 82873, (41.889 - lat) * 111080];
const AREAS = {
  Downtown: ll(41.8827, -87.6300), Wrigleyville: ll(41.9474, -87.6566), Hegewisch: ll(41.6540, -87.5465), LoganSquare: ll(41.9290, -87.7080),
  Pilsen: ll(41.8570, -87.6610), HydePark: ll(41.7950, -87.5940), Uptown: ll(41.9660, -87.6590), Chinatown: ll(41.8530, -87.6320), LincolnPark: ll(41.9215, -87.6490),
};

let seed = 1;
const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };

// ---------------------------------------------------------------- the world around a spot
const regions = new Map();
async function region(rx, rz) {
  const key = regionKey(rx, rz);
  if (!regions.has(key)) {
    const file = join(ROOT, `public/city/r_${rx}_${rz}.json`);
    let r = null;
    if (existsSync(file)) { const d = JSON.parse(readFileSync(file)); r = regionFromData(await unpackCity(d), d[1], rx, rz); }
    regions.set(key, r);
  }
  return regions.get(key);
}

let stationTris = null;
function stations() {
  if (stationTris) return stationTris;
  const scene = new THREE.Scene(), v = new THREE.Vector3();
  addStations(scene);
  scene.updateMatrixWorld(true);
  stationTris = [];
  scene.traverse((o) => {
    if (!o.isMesh) return;
    const p = o.geometry.attributes.position, ix = o.geometry.index, n = ix ? ix.count : p.count;
    for (let i = 0; i < n; i++) { v.fromBufferAttribute(p, ix ? ix.getX(i) : i).applyMatrix4(o.matrixWorld); stationTris.push(v.x, v.y, v.z); }
  });
  return stationTris;
}

async function world([cx, cz]) {
  const t0x = Math.floor(cx / TILE) - 1, t0z = Math.floor(cz / TILE) - 1;
  for (let i = -1; i <= 3; i++) for (let j = -1; j <= 3; j++) await region(Math.floor((t0x + i) / 4), Math.floor((t0z + j) / 4));
  const have = new Map([...regions].filter(([, r]) => r));
  const col = new Collision(), seen = new Collision(), tiles = new Map(), lamps = [], trees = [];
  for (let tx = t0x; tx < t0x + 3; tx++) for (let tz = t0z; tz < t0z + 3; tz++) {
    const job = tileJob(have, tx, tz, 0);
    col.addTile(job.col);
    const b = new ColBuilder(), p = job.mesh.position, ix = job.mesh.index;
    for (let i = 0; i < ix.length; i += 3) {
      const [a, c, d] = [ix[i] * 3, ix[i + 1] * 3, ix[i + 2] * 3];
      b.tri(p[a] + job.ox, p[a + 1], p[a + 2] + job.oz, p[c] + job.ox, p[c + 1], p[c + 2] + job.oz, p[d] + job.ox, p[d + 1], p[d + 2] + job.oz);
    }
    const x0 = tx * TILE, z0 = tz * TILE, S = stations();
    for (let i = 0; i < S.length; i += 9) {
      if (S[i] >= x0 && S[i] < x0 + TILE && S[i + 2] >= z0 && S[i + 2] < z0 + TILE) b.tri(...S.slice(i, i + 9));
    }
    seen.addTile(b.build());
    // trees as city.js draws them: instance matrices relative to the tile
    const m = new Float32Array(job.trees.length / 4 * 16), at = new THREE.Matrix4(), q = new THREE.Quaternion(), pos = new THREE.Vector3(), sc = new THREE.Vector3();
    for (let i = 0; i < job.trees.length / 4; i++) {
      const s = job.trees[i * 4 + 2], v = job.trees[i * 4 + 3];
      pos.set(job.trees[i * 4] - job.ox, 0.12, job.trees[i * 4 + 1] - job.oz);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), v * 6.283);
      at.compose(pos, q, sc.set(s, s * (0.9 + v * 0.3), s)).toArray(m, i * 16);
      trees.push(job.trees[i * 4], job.trees[i * 4 + 1], s, s * (0.9 + v * 0.3));
    }
    const lm = new Float32Array(job.lamps.length / 3 * 16), pm = new Float32Array(job.posts.length / 4 * 16);
    for (let i = 0; i < job.lamps.length / 3; i++) { at.makeTranslation(job.lamps[i * 3] - job.ox, 0.12, job.lamps[i * 3 + 1] - job.oz).toArray(lm, i * 16); lamps.push(job.lamps[i * 3], job.lamps[i * 3 + 1]); }
    for (let i = 0; i < job.posts.length / 4; i++) { at.makeTranslation(job.posts[i * 4] - job.ox, 0, job.posts[i * 4 + 1] - job.oz).toArray(pm, i * 16); lamps.push(job.posts[i * 4], job.posts[i * 4 + 1]); }
    tiles.set(`${tx}_${tz}`, { x0: job.ox, z0: job.oz, lod: 0, props: { trees: { m }, lamps: { m: lm }, signals: { m: pm } } });
  }
  // one road graph out of the regions around
  const nx = [], nz = [], edges = [], ids = new Map();
  for (const r of have.values()) {
    if (Math.abs(r.rx * REGION + REGION / 2 - cx) > REGION || Math.abs(r.rz * REGION + REGION / 2 - cz) > REGION) continue;
    const node = (i) => {
      const k = `${Math.round(r.nx[i] * 10)},${Math.round(r.nz[i] * 10)}`;
      if (!ids.has(k)) { ids.set(k, nx.length); nx.push(r.nx[i]); nz.push(r.nz[i]); }
      return ids.get(k);
    };
    for (const e of r.edges) edges.push({ ...e, a: node(e.a), b: node(e.b) });
  }
  const x0 = t0x * TILE, z0 = t0z * TILE;
  const inside = (x, z) => x > x0 + 20 && x < x0 + 3 * TILE - 20 && z > z0 + 20 && z < z0 + 3 * TILE - 20;
  const city = { graph: { nx, nz, edges: edges.map((e) => ({ ...e })) }, tiles, ready: inside, playable: inside, bounds: { x0, z0, x1: x0 + 3 * TILE, z1: z0 + 3 * TILE }, streetAt: () => null };
  return { col, seen, city, trees, lamps, cx, cz };
}

function makeGame(w) {
  const held = new Set(), hits = new Set();
  const input = { moveX: 0, moveY: 0, mx: 0, my: 0, wheel: 0, held, down: (c) => held.has(c), hit: (c) => hits.has(c), press(c) { held.add(c); hits.add(c); }, endFrame() { hits.clear(); this.mx = this.my = 0; } };
  const game = { scene: new THREE.Scene(), col: w.col, city: w.city, input, camera: new THREE.PerspectiveCamera(62, 16 / 9, 0.4, 14000), time: 0 };
  // the parts of traffic.js the parking code asks about: lane places, and that it lines residential streets itself
  const parking = (e) => (e.cls === 5 || e.cls === 6) && e.w >= 8;
  game.traffic = { parked: { n: 0, pos: new Float32Array(0) }, total: 0, cars: [], lanes: () => 1, laneOffset(d) {
    const e = w.city.graph.edges[d >> 1];
    if (e.oneway) return !parking(e) && e.w >= 9 ? e.w * 0.25 : 0;
    return parking(e) ? Math.min(1.35, Math.max(1, e.w / 2 - 2.98)) : e.w >= 13 ? e.w * 0.375 : e.w * 0.25;
  } };
  game.player = new Player(game);
  game.cam = new CameraRig(game);
  game.vehicles = new Vehicles(game);
  game.vehicles.auto = false;
  return game;
}

/** A spot on open ground near the area's middle; half of them up against a wall. */
function spot(w, nearWall) {
  const col = w.col, q = new THREE.Vector3();
  for (let n = 0; n < 4000; n++) {
    const x = w.cx + (rnd() - 0.5) * 700, z = w.cz + (rnd() - 0.5) * 700;
    const y = col.floor(x, z, 1);
    if (!(y > -0.5) || !w.city.ready(x, z)) continue;
    q.set(x, y, z);
    if (col.push(q, 0.35, y + 0.45, y + 1.75) || col.ray(x, y + 0.3, z, 0, 1, 0, 60) < 1.5) continue;
    if (!nearWall) return { x, y, z, a: rnd() * Math.PI * 2 };
    const a = rnd() * Math.PI * 2, dx = -Math.sin(a), dz = -Math.cos(a), d = col.ray(x, y + 1, z, dx, 0, dz, 25);
    if (d >= 25) continue;
    const wx = x + dx * (d - 0.36), wz = z + dz * (d - 0.36), wy = col.floor(wx, wz, y + 0.5);
    if (!(wy > -0.5)) continue;
    q.set(wx, wy, wz);
    col.push(q, 0.35, wy + 0.45, wy + 1.75);
    return { x: q.x, y: wy, z: q.z, a };
  }
  return null;
}

const report = {};
const tally = (part, what, area, depth, info) => {
  const r = report[`${part}: ${what}`] ??= { n: 0, max: 0, sum: 0, areas: {}, worst: [] };
  r.n++; r.sum += depth; r.max = Math.max(r.max, depth); r.areas[area] = (r.areas[area] ?? 0) + 1;
  if (info) { r.worst.push({ depth: +depth.toFixed(2), area, ...info }); r.worst.sort((a, b) => b.depth - a.depth); r.worst.length = Math.min(r.worst.length, LIST); }
};
const totals = {};
const sampled = (part, n = 1) => { totals[part] = (totals[part] ?? 0) + n; };
const rayTo = (col, a, b) => {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z, l = Math.hypot(dx, dy, dz);
  if (l < 1e-5) return [l, l];
  return [col.ray(a.x, a.y, a.z, dx / l, dy / l, dz / l, l), l];
};

// how deep a point is inside a tree crown or trunk
function inTree(w, p) {
  let worst = 0;
  const T = w.trees;
  for (let i = 0; i < T.length; i += 4) {
    const dx = p.x - T[i], dz = p.z - T[i + 1], s = T[i + 2], sy = T[i + 3];
    if (dx > 3 || dx < -3 || dz > 3 || dz < -3) continue;
    const dy = (p.y - 0.12 - 3.7 * sy) * s / sy;
    worst = Math.max(worst, 1.75 * s - Math.hypot(dx, dy, dz));
    if (p.y < 0.12 + 2.6 * sy) worst = Math.max(worst, 0.2 * s - Math.hypot(dx, dz));
  }
  return worst;
}

// ---------------------------------------------------------------- camera
function auditCamera(w, area) {
  const game = makeGame(w), { player: P, cam, camera } = game;
  const head = new THREE.Vector3(), c = [0, 1, 2, 3].map(() => new THREE.Vector3()), f = new THREE.Vector3();
  for (let i = 0; i < SAMPLES; i++) {
    const s = spot(w, i % 2 === 0);
    if (!s) continue;
    P.teleport(s.x, s.z, s.y);
    P.focus.set(s.x, s.y, s.z);
    // on the wall spots look away from the wall as often as along it
    const yaw = rnd() * Math.PI * 2, pitch = -0.7 + rnd() * 1.1;
    cam.yaw = yaw; cam.pitch = pitch; cam.ready = false;
    for (let k = 0; k < 40; k++) cam.update(1 / 60);
    camera.updateMatrixWorld(true);
    sampled('camera');
    head.set(s.x, s.y + 1.5, s.z);
    const hh = camera.near * Math.tan(camera.fov * Math.PI / 360), hw = hh * camera.aspect;
    for (let k = 0; k < 4; k++) c[k].set(k & 1 ? hw : -hw, k & 2 ? hh : -hh, -camera.near).applyMatrix4(camera.matrixWorld);
    const info = { x: +s.x.toFixed(1), z: +s.z.toFixed(1), yaw: +yaw.toFixed(2), pitch: +pitch.toFixed(2) };
    // a surface crossing the near plane rectangle is seen cut open
    let cut = 0;
    for (const [a, b] of [[0, 1], [1, 3], [3, 2], [2, 0], [0, 3], [1, 2]]) {
      const [t, l] = rayTo(w.seen, c[a], c[b]);
      if (t < l - 1e-3) cut = Math.max(cut, Math.min(t, l - t));
    }
    if (cut > 0.02) tally('camera', 'near plane cuts a surface', area, cut, info);
    f.copy(camera.position);
    const [t, l] = rayTo(w.seen, head, f);
    // hidden means the hero's middle and half a metre to both sides of it: a post or column in between is not
    const side = new THREE.Vector3(Math.cos(cam.yaw) * 0.5, 0, -Math.sin(cam.yaw) * 0.5);
    const wide = [1, -1].every((k) => { const [u, v] = rayTo(w.seen, head.clone().addScaledVector(side, k), f.clone()); return u < v - 0.02; });
    if (t < l - 0.02 && wide) tally('camera', rayTo(w.col, head, f)[0] < l - 0.02 ? 'camera behind a surface' : 'camera behind drawn detail that has no collision', area, l - t,
      { ...info, at: `seen ${t.toFixed(2)} of ${l.toFixed(2)} from ${f.x.toFixed(1)},${f.y.toFixed(2)},${f.z.toFixed(1)} root ${P.root.visible}` });
    const tree = inTree(w, camera.position);
    if (tree > 0.02) tally('camera', 'camera inside a tree', area, tree, info);
    // the body is a capsule; the near plane must stay clear of it while the hero is drawn (less than half faded)
    const cy = Math.max(s.y + 0.25, Math.min(s.y + 1.6, camera.position.y));
    const d = Math.hypot(camera.position.x - s.x, camera.position.y - cy, camera.position.z - s.z) - 0.22;
    const faded = !P.root.visible || (P.mesh.material.opacity ?? 1) < 0.5;
    if (!faded && d < camera.near) tally('camera', 'near plane in the character', area, camera.near - d, info);
  }
}

// ---------------------------------------------------------------- player body
function auditBody(w, area) {
  const game = makeGame(w), { player: P, cam, input } = game;
  const v = new THREE.Vector3(), a = new THREE.Vector3();
  const count = P.mesh.geometry.attributes.position.count;
  const moves = ['walk', 'sprint', 'dash', 'slide', 'jump'];
  for (let i = 0; i < SAMPLES; i++) {
    const s = spot(w, true);
    if (!s) continue;
    const move = moves[i % moves.length];
    // run at the wall, more or less obliquely, from a few metres back
    const yaw = s.a + (rnd() - 0.5) * 2.2, back = 3.5;
    const x = s.x + Math.sin(s.a) * back, z = s.z + Math.cos(s.a) * back, y = w.col.floor(x, z, s.y + 0.6);
    if (!(y > -0.5) || w.col.ray(s.x, s.y + 1, s.z, Math.sin(s.a), 0, Math.cos(s.a), back) < back) continue;
    P.reset ? P.reset(x, z, y, yaw) : P.teleport(x, z, y);
    cam.yaw = yaw; input.held.clear();
    sampled('body');
    const worst = { wall: 0, floor: 0 };
    for (let n = 0; n < 90; n++) {
      input.moveY = 1; input.moveX = 0;
      if (move === 'sprint' || move === 'dash' || move === 'slide') cam.yaw = yaw;
      if (move === 'dash' && n === 12) input.press('ShiftLeft');
      if (move === 'slide' && n === 40) input.press('KeyC');
      if (move === 'jump' && (n === 20 || n === 34 || n === 60)) input.press('Space');
      P.update(1 / 60);
      input.endFrame();
      if (n % 6 !== 5 || P.state === 'mantle') continue;
      P.root.updateMatrixWorld(true);
      P.bones[0].updateMatrixWorld(true); // the game before the fix never did: measure the pose it meant to show
      P.mesh.skeleton.update();
      for (let k = 0; k < count; k += 3) {
        P.mesh.getVertexPosition(k, v).applyMatrix4(P.mesh.matrixWorld);
        a.set(P.pos.x, v.y, P.pos.z);
        const [t, l] = rayTo(w.seen, a, v);
        if (t < l && Math.abs(v.y - P.pos.y) > 0.06 && l - t > worst.wall) { worst.wall = l - t; worst.w = `${move} ${P.state} part ${P.mesh.geometry.attributes.part.getX(k)} dy ${(v.y - P.pos.y).toFixed(2)} off ${P.stepOff.toFixed(2)} hitd ${t.toFixed(2)} out ${l.toFixed(2)} P ${P.pos.x.toFixed(2)},${P.pos.y.toFixed(2)},${P.pos.z.toFixed(2)} v ${v.x.toFixed(2)},${v.z.toFixed(2)} col ${w.col.ray(a.x, a.y, a.z, (v.x - a.x) / l, 0, (v.z - a.z) / l, l).toFixed(2)}`; }
        // under the floor: something walkable less than half a metre above the vertex
        if (P.grounded) {
          const g = w.col.floor(v.x, v.z, P.pos.y + 0.05);
          if (g - v.y > worst.floor) { worst.floor = g - v.y; worst.f = `${P.state} part ${P.mesh.geometry.attributes.part.getX(k)} dy ${(v.y - P.pos.y).toFixed(2)} off ${P.stepOff.toFixed(2)} root ${(P.root.position.y - P.pos.y).toFixed(2)} g ${(g - P.pos.y).toFixed(2)}`; }
        }
      }
    }
    const info = { x: +s.x.toFixed(1), z: +s.z.toFixed(1), move };
    if (worst.wall > 0.03) tally('body', / col ([\d.]+)/.exec(worst.w) && +/ col ([\d.]+)/.exec(worst.w)[1] < +/ out ([\d.]+)/.exec(worst.w)[1] - 0.02 ? 'body in a wall or deck' : 'body in drawn detail that has no collision', area, worst.wall, { ...info, at: worst.w });
    if (worst.floor > 0.05) tally('body', 'body under the floor', area, worst.floor, { ...info, at: worst.f });
  }
}

// ---------------------------------------------------------------- vehicles
function vertices(v, step) {
  const out = [];
  v.group.updateMatrixWorld(true);
  v.group.traverseVisible((o) => {
    if (!o.isMesh) return;
    const p = o.geometry.attributes.position, q = new THREE.Vector3();
    for (let i = 0; i < p.count; i += step) out.push(q.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld).clone());
  });
  return out;
}

// how far a trunk or post stands inside the car's footprint
function inPost(w, v) {
  const fx = -Math.sin(v.yaw), fz = -Math.cos(v.yaw);
  let worst = 0;
  for (const [list, n] of [[w.trees, 4], [w.lamps, 2]]) {
    for (let i = 0; i < list.length; i += n) {
      const dx = list[i] - v.pos.x, dz = list[i + 1] - v.pos.z;
      if (Math.abs(dx) > 3.5 || Math.abs(dz) > 3.5) continue;
      const r = n === 4 ? 0.2 * list[i + 2] : 0.12;
      worst = Math.max(worst, Math.min(2.25 + r - Math.abs(dx * fx + dz * fz), 0.93 + r - Math.abs(dz * fx - dx * fz)));
    }
  }
  return worst;
}

function roadSpot(w) {
  const E = w.city.graph.edges;
  for (let n = 0; n < 4000; n++) {
    const e = E[(rnd() * E.length) | 0];
    if (e.len < 14 || e.cls < 2) continue;
    const x = e.pts[0] + (e.pts[2] - e.pts[0]) * 0.5, z = e.pts[1] + (e.pts[3] - e.pts[1]) * 0.5;
    if (!w.city.ready(x, z) || Math.hypot(x - w.cx, z - w.cz) > 450 || !(Math.abs(w.col.floor(x, z, 0.6)) < 0.05)) continue;
    return { x, z, yaw: Math.atan2(e.pts[0] - e.pts[2], e.pts[1] - e.pts[3]) };
  }
  return null;
}

// no room to stand a helicopter and lift it straight up
function cramped(w, s) {
  if (w.col.push(new THREE.Vector3(s.x, 0.1, s.z), 5.8, 0.3, 9)) return true;
  for (let i = 0; i < 24; i++) {
    const a = i / 8 * Math.PI * 2, r = i < 8 ? 2 : i < 16 ? 4 : 5.6;
    for (const map of [w.col, w.seen]) if (map.ray(s.x + Math.sin(a) * r, 0.3, s.z + Math.cos(a) * r, 0, 1, 0, 12) < 12) return true;
  }
  return false;
}

function auditVehicles(w, area) {
  const game = makeGame(w), { vehicles: V, input } = game;
  const types = ['car', 'car', 'car', 'heli', 'boat'];
  for (let i = 0; i < Math.ceil(SAMPLES / 2); i++) {
    const type = types[i % types.length];
    let s = type === 'boat' ? null : roadSpot(w);
    // a helicopter is only ever left where it has room: nothing within the rotor's reach at the start
    for (let n = 0; type === 'heli' && n < 500 && s && cramped(w, s); n++) s = roadSpot(w);
    if (type === 'heli' && s && cramped(w, s)) s = null;
    if (type === 'boat') {
      for (let n = 0; n < 3000 && !s; n++) {
        const x = w.cx + (rnd() - 0.5) * 1200, z = w.cz + (rnd() - 0.5) * 1200;
        for (let k = 0; k < 4; k++) if (w.city.ready(x, z) && V._boatFits(x, z, k * 0.8)) { s = { x, z, yaw: k * 0.8 }; break; }
      }
    }
    if (!s) continue;
    // away from the street's line, so that kerbs, walls and poles are met
    const car = V.spawn(type, s.x, s.z, s.yaw + (rnd() - 0.5) * 2.4);
    V.enter(car);
    sampled(type);
    let worst = 0, post = 0, air = type === 'heli', at = '';
    input.held.clear();
    for (let n = 0; n < 240; n++) {
      input.moveY = air && n < 70 ? 0 : 1;
      input.moveX = n > 150 ? (i & 1 ? 1 : -1) : 0;
      if (type === 'heli') { if (n < 30) input.held.add('Space'); else input.held.clear(); }
      V.update(1 / 60);
      input.endFrame();
      if (n % 10 !== 9) continue;
      if (type === 'car') post = Math.max(post, inPost(w, car));
      for (const p of vertices(car, type === 'car' ? 5 : 3)) {
        if (p.y < car.pos.y + (type === 'boat' ? 0.1 : 0.15)) continue;
        const a = new THREE.Vector3(car.pos.x, p.y, car.pos.z);
        const [t, l] = rayTo(w.seen, a, p);
        if (t < l && l - t > worst) { worst = l - t; at = `n ${n} y ${car.pos.y.toFixed(1)} dy ${(p.y - car.pos.y).toFixed(2)} r ${l.toFixed(2)} wall ${t.toFixed(2)} col ${w.col.ray(a.x, a.y, a.z, (p.x - a.x) / l, 0, (p.z - a.z) / l, l).toFixed(2)} push ${[[0.4, 1.7], [-3.4, 1.7]].map(([o, r]) => w.col.push(new THREE.Vector3(car.pos.x - Math.sin(car.pyaw) * o, 0, car.pos.z - Math.cos(car.pyaw) * o), r, car.pos.y + 0.25, car.pos.y + 2.9))} v ${car.vel.x.toFixed(1)},${car.vel.z.toFixed(1)} rot ${car.rotorSpeed?.toFixed(1)} yaw ${car.pyaw.toFixed(2)} hit ${(() => { const hx = a.x + (p.x - a.x) / l * (t + 0.05), hz = a.z + (p.z - a.z) / l * (t + 0.05); return `floor ${w.col.floor(hx, hz, 200).toFixed(1)} wallthere ${w.col.push(new THREE.Vector3(hx, 0, hz), 0.3, p.y - 0.1, p.y + 0.1)} at ${hx.toFixed(1)},${hz.toFixed(1)}`; })()} start ${s.yaw.toFixed(2)} ang ${Math.atan2(p.x - a.x, p.z - a.z).toFixed(2)}`; }
      }
    }
    if (worst > 0.05) tally(type, / col ([\d.]+)/.exec(at) && +/ col ([\d.]+)/.exec(at)[1] > +/ r ([\d.]+)/.exec(at)[1] - 0.02 ? 'in drawn detail that has no collision' : 'body or rotor in a wall', area, worst, { x: +s.x.toFixed(1), z: +s.z.toFixed(1), at });
    if (post > 0.05) tally(type, 'body through a tree or post', area, post, { x: +s.x.toFixed(1), z: +s.z.toFixed(1) });
    V.abandon();
    car.transient = true;
    V.release(car);
  }
}

// ---------------------------------------------------------------- helicopter against roofs: dive, push, climb away
// a pole or wire: nothing to either side of the crossing edge, neither across nor above and below
function thin(col, a, b) {
  const d = b.clone().sub(a).normalize(), u = new THREE.Vector3(-d.z, 0, d.x);
  if (u.lengthSq() < 0.01) u.set(1, 0, 0);
  const v = d.clone().cross(u.normalize());
  return [u, v].some((axis) => ![0.4, -0.4].some((k) => { const [t, l] = rayTo(col, a.clone().addScaledVector(axis, k), b.clone().addScaledVector(axis, k)); return t < l; }));
}
function auditRoofs(w, area) {
  const game = makeGame(w), { vehicles: V, input } = game;
  const c = new THREE.Vector3(), q = new THREE.Vector3(), p = new THREE.Vector3();
  let ms = 0, steps = 0;
  for (let i = 0; i < Math.ceil(SAMPLES / 3); i++) {
    let x, z, y, n = 0;
    // start in clear air 25 m up
    do { x = w.cx + (rnd() - 0.5) * 600; z = w.cz + (rnd() - 0.5) * 600; y = 25; }
    while (++n < 200 && (!w.city.ready(x, z) || V._heliHits?.(x, y, z, 0, 0, 0) || w.col.floor(x, z, 200) > 20));
    if (n >= 200) continue;
    const yaw = rnd() * Math.PI * 2, car = V.spawn('heli', x, z, yaw);
    car.p.y = car.pos.y = car.prev.y = y; car.grounded = false;
    V.enter(car);
    sampled('roofs');
    let rose = 0, worst = 0, shake = 0, last = null, lastD = null, info = '';
    const slow = i % 2 === 0;
    input.held.clear();
    for (let n = 0; n < 660; n++) {
      input.held.clear();
      input.moveY = n >= 540 ? 1 : n >= 420 ? -1 : slow ? (n % 60 < 20 ? 1 : 0) : n < 330 ? 1 : 0;
      input.moveX = n > 200 && n < 300 ? (i & 2 ? 1 : -1) : 0;
      if (n < 330) input.held.add('KeyC'); else input.held.add('Space');
      const t0 = performance.now(); V.update(1 / 60); ms += performance.now() - t0; steps++;
      input.endFrame();
      // jitter: the step turning back on itself frame after frame
      if (last && n > 30) {
        const d = car.pos.clone().sub(last);
        if (lastD && d.length() > 0.03 && lastD.length() > 0.03 && d.dot(lastD) < -0.5 * d.length() * lastD.length()) shake++;
        lastD = d;
      }
      last = car.pos.clone();
      if (n === 329) c.copy(car.pos);
      if (n > 329) rose = Math.max(rose, car.pos.y - c.y, car.pos.distanceTo(c));
      if (n % 10 !== 9) continue;
      // every edge of every drawn triangle against the surfaces: how far past the crossing it goes, the short way
      car.group.updateMatrixWorld(true);
      car.group.traverseVisible((o) => {
        if (!o.isMesh) return;
        const g = o.geometry, at = g.attributes.position, idx = g.index, count = idx ? idx.count : at.count;
        for (let k = 0; k < count; k += 3) for (let e = 0; e < 3; e++) {
          q.fromBufferAttribute(at, idx ? idx.getX(k + e) : k + e).applyMatrix4(o.matrixWorld);
          p.fromBufferAttribute(at, idx ? idx.getX(k + (e + 1) % 3) : k + (e + 1) % 3).applyMatrix4(o.matrixWorld);
          const [t, l] = rayTo(w.col, q, p);
          if (Math.max(p.y, q.y) - car.pos.y < 0.15) continue; // skids touching what they rest on
          if (t < l - 1e-3 && Math.min(t, l - t) > worst && !thin(w.col, q, p)) { worst = Math.min(t, l - t);
            info = `n ${n} y ${car.pos.y.toFixed(2)} hits ${V._heliHits?.(car.p.x, car.p.y, car.p.z, car.pyaw, car.pitch, car.roll, 99)} ${o === car.rotor ? 'rotor' : o === car.tail ? 'tail' : 'body'} t ${t.toFixed(2)} of ${l.toFixed(2)} q ${(q.x - car.pos.x).toFixed(1)},${(q.y - car.pos.y).toFixed(2)},${(q.z - car.pos.z).toFixed(1)} grp ${(o.getWorldPosition(new THREE.Vector3()).y - car.pos.y).toFixed(2)} at ${(p.x - car.pos.x).toFixed(1)},${(p.y - car.pos.y).toFixed(2)},${(p.z - car.pos.z).toFixed(1)}`; }
        }
      });
    }
    if (worst > 0.08) tally('roofs', 'helicopter inside a roof or wall', area, worst, { x: +x.toFixed(1), z: +z.toFixed(1), slow, info });
    if (shake > 5) tally('roofs', 'helicopter jitters', area, shake, { x: +x.toFixed(1), z: +z.toFixed(1) });
    if (rose < 3) tally('roofs', 'helicopter cannot get 3 m away again', area, 3 - rose, { i, x: +x.toFixed(1), z: +z.toFixed(1), y: +car.pos.y.toFixed(1), hits: V._heliHits?.(car.p.x, car.p.y, car.p.z, car.pyaw, car.pitch, car.roll, 99), vy: +car.vel.y.toFixed(2), up: car.grounded });
    V.abandon();
    car.transient = true;
    V.release(car);
  }
  globalThis.heliMs = ms / steps;
}

// ---------------------------------------------------------------- parked cars
function auditParked(w, area) {
  const game = makeGame(w), { vehicles: V, player: P } = game;
  const g = w.city.graph;
  globalThis.parkEdges = Math.max(globalThis.parkEdges ?? 0, g.edges.length);
  const degree = new Int32Array(g.nx.length);
  for (const e of g.edges) { degree[e.a]++; degree[e.b]++; }
  const done = new Set();
  for (let i = 0; i < SAMPLES; i++) {
    const s = roadSpot(w);
    if (!s) continue;
    P.teleport(s.x, s.z, 0);
    for (let k = 0; k < 40; k++) { const t0 = performance.now(); V._parkCars(); const ms = performance.now() - t0; if (ms > (globalThis.parkMs ?? 0)) globalThis.parkMs = ms; }
    for (const v of [...V.list]) {
      const key = `${v.pos.x.toFixed(1)},${v.pos.z.toFixed(1)}`;
      if (!done.has(key)) { done.add(key); sampled('parked'); measureParked(w, area, v, degree); }
    }
    for (const v of [...V.list]) V.release(v);
  }
}

function measureParked(w, area, v, degree) {
  const g = w.city.graph, x = v.pos.x, z = v.pos.z, fx = -Math.sin(v.yaw), fz = -Math.cos(v.yaw);
  const info = { x: +x.toFixed(1), z: +z.toFixed(1) };
  let own = null, bd = 1e9, s0 = 0;
  const near = (e) => {
    let best = 1e9, at = 0, run = 0;
    const p = e.pts;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1], l = Math.hypot(dx, dz) || 1e-6;
      const t = Math.max(0, Math.min(1, ((x - p[i]) * dx + (z - p[i + 1]) * dz) / (l * l)));
      const d = Math.hypot(x - p[i] - dx * t, z - p[i + 1] - dz * t);
      if (d < best) { best = d; at = run + t * l; }
      run += l;
    }
    return [best, at, run];
  };
  for (const e of g.edges) { const [d, at] = near(e); if (d < bd) { bd = d; own = e; s0 = at; } }
  const len = near(own)[2];
  for (const [node, d] of [[own.a, s0], [own.b, len - s0]]) if (degree[node] !== 2 && d < 9.5) tally('parked', 'within 10 m of a road end', area, 10 - d, info);
  let walk = 0, cross = 0, lane = 0, prop = 0;
  for (const [along, side] of [[2.25, 0.93], [2.25, -0.93], [-2.25, 0.93], [-2.25, -0.93], [0, 0.93], [0, -0.93]]) {
    const px = x + fx * along - fz * side, pz = z + fz * along + fx * side;
    const h = w.col.floor(px, pz, 0.6);
    if (h > 0.05) walk = Math.max(walk, h);
    for (const e of g.edges) {
      if (e === own || !e.pts) continue;
      const shared = e.a === own.a && degree[own.a] === 2 || e.a === own.b && degree[own.b] === 2 || e.b === own.a && degree[own.a] === 2 || e.b === own.b && degree[own.b] === 2;
      if (shared) continue;
      const p = e.pts;
      for (let i = 0; i + 3 < p.length; i += 2) {
        const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1], l2 = dx * dx + dz * dz || 1e-6;
        const t = Math.max(0, Math.min(1, ((px - p[i]) * dx + (pz - p[i + 1]) * dz) / l2));
        cross = Math.max(cross, e.w / 2 - Math.hypot(px - p[i] - dx * t, pz - p[i + 1] - dz * t));
      }
    }
  }
  // the moving traffic's lane (traffic.js laneOffset), 0.93 m to each side of its middle
  const parking = (own.cls === 5 || own.cls === 6) && own.w >= 8;
  const offset = own.oneway ? (!parking && own.w >= 9 ? own.w * 0.25 : 0) : parking ? Math.min(1.35, Math.max(1, own.w / 2 - 2.98)) : own.w >= 13 ? own.w * 0.375 : own.w * 0.25;
  lane = offset + 0.93 - (bd - 0.93);
  for (const [list, r] of [[w.trees, 0.2], [w.lamps, 0.13]]) {
    const n = list === w.trees ? 4 : 2;
    for (let i = 0; i < list.length; i += n) {
      const dx = list[i] - x, dz = list[i + 1] - z;
      if (Math.abs(dx) > 4 || Math.abs(dz) > 4) continue;
      const along = Math.abs(dx * fx + dz * fz), side = Math.abs(-dx * fz + dz * fx);
      prop = Math.max(prop, Math.min(2.25 + r - along, 0.93 + r - side));
    }
  }
  if (walk > 0.05) tally('parked', 'on the sidewalk', area, walk, info);
  if (cross > 0.05) tally('parked', 'in another road (junction mouth)', area, cross, info);
  if (lane > 0.05) tally('parked', 'clips the traffic lane', area, lane, info);
  if (prop > 0.02) tally('parked', 'in a tree or lamp post', area, prop, info);
  // traffic's own parked cars (traffic.js Parked._edge)
  if (parking) {
    const off = own.w / 2 - 1.05, p = own.pts;
    const trim = (n) => degree[n] < 2 ? 0 : degree[n] === 2 ? 1.5 : own.w * 0.5 + 2;
    let start = 0, worst = 0;
    for (let k = 0; k + 3 < p.length; k += 2) {
      const dx = p[k + 2] - p[k], dz = p[k + 3] - p[k + 1], l = Math.hypot(dx, dz) || 1, tx = dx / l, tz = dz / l;
      for (let s = Math.max(2.6, trim(own.a) + 5 - start); s < Math.min(l - 2.6, len - trim(own.b) - 5 - start); s += 6.2) {
        for (let side = -1; side <= 1; side += 2) {
          const px = p[k] + tx * s - tz * off * side, pz = p[k + 1] + tz * s + tx * off * side;
          let h = Math.imul(Math.round(px * 2) | 0, 73856093) ^ Math.imul(Math.round(pz * 2) | 0, 19349663);
          h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 0;
          if ((h & 7) > 3 || !(Math.abs(w.col.floor(px, pz, 0.6)) < 0.08)) continue;
          const ax = Math.abs((px - x) * fx + (pz - z) * fz), ay = Math.abs(-(px - x) * fz + (pz - z) * fx);
          worst = Math.max(worst, Math.min(4.45 - ax, 1.86 - ay));
        }
      }
      start += l;
    }
    if (worst > 0.05) tally('parked', 'where traffic.js may park a car', area, worst, info);
  }
}

const only = arg('area', null)?.split(',');
for (const [area, at] of Object.entries(AREAS)) {
  if (only && !only.includes(area)) continue;
  const w = await world(at);
  seed = 7 + Math.abs(Math.round(at[0]));
  if (PARTS.includes('camera')) auditCamera(w, area);
  seed = 11 + Math.abs(Math.round(at[1]));
  if (PARTS.includes('body')) auditBody(w, area);
  if (PARTS.includes('vehicles')) auditVehicles(w, area);
  if (PARTS.includes('parked')) auditParked(w, area);
  if (PARTS.includes('roofs')) auditRoofs(w, area);
  regions.clear();
  process.stderr.write(`${area} `);
}
console.log(`\nsampled ${JSON.stringify(totals)}`);
for (const [name, r] of Object.entries(report).sort()) {
  console.log(`${name}: ${r.n}  mean ${(r.sum / r.n).toFixed(2)} m  max ${r.max.toFixed(2)} m  ${JSON.stringify(r.areas)}`);
  for (const x of r.worst) console.log('    ', JSON.stringify(x));
}
process.on("exit", () => globalThis.heliMs && console.log("heli vehicles.update ms per frame", globalThis.heliMs.toFixed(3)));
process.on("exit", () => globalThis.parkMs && console.log("slowest _parkCars call ms", globalThis.parkMs.toFixed(1), "edges", globalThis.parkEdges));
