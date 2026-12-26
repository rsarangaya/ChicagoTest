// Platforms as a rider meets them. node tools/audit_platforms.mjs [--list] [--only=Jarvis]
//  signs:   no column, post or screen in front of either face of a name board (seen from where one can stand)
//  edges:   nowhere to walk off a platform, bridge or walkway, the boarding edge apart (the real collision, the player's size)
//  benches: every drawn bench has a seat box under it, offers a seat (player.seats) and can be walked to
import * as THREE from 'three/webgpu';
import { pathToFileURL } from 'node:url';
import { STATIONS, LINES } from '../src/cta.js';
import { addStations } from '../src/stations.js';
import { stationBoards } from '../src/signs.js';
import { stationSeats } from '../src/city.js';
import { CROSSWALKS } from '../src/stationmore.js';
import { shove } from '../src/clearance.js';
import { open, collisionFor } from './audit_stairs.mjs';

export const IN = 1.6, R = 0.35, STEP = 0.45, TALL = 1.75, G = 0.25;

/** The station meshes' triangles in a 2 m grid, to cast rays at. */
export function stationTriangles() {
  const scene = new THREE.Scene(), grid = new Map(), v = new THREE.Vector3();
  addStations(scene);
  scene.updateMatrixWorld(true);
  scene.traverse((o) => {
    if (!o.isMesh || o.isInstancedMesh) return;
    const pos = o.geometry.attributes.position;
    for (let i = 0; i + 2 < pos.count; i += 3) {
      const t = [];
      for (let k = 0; k < 3; k++) { v.fromBufferAttribute(pos, i + k).applyMatrix4(o.matrixWorld); t.push(v.x, v.y, v.z); }
      for (let x = Math.floor(Math.min(t[0], t[3], t[6]) / 2); x <= Math.floor(Math.max(t[0], t[3], t[6]) / 2); x++)
        for (let z = Math.floor(Math.min(t[2], t[5], t[8]) / 2); z <= Math.floor(Math.max(t[2], t[5], t[8]) / 2); z++) {
          const k = x * 100000 + z;
          (grid.get(k) ?? grid.set(k, []).get(k)).push(t);
        }
    }
  });
  return grid;
}

function meets(t, o, d, max) {
  const e1x = t[3] - t[0], e1y = t[4] - t[1], e1z = t[5] - t[2], e2x = t[6] - t[0], e2y = t[7] - t[1], e2z = t[8] - t[2];
  const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x, det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-10) return false;
  const tx = o[0] - t[0], ty = o[1] - t[1], tz = o[2] - t[2], u = (tx * px + ty * py + tz * pz) / det;
  if (u < 0 || u > 1) return false;
  const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x, w = (d[0] * qx + d[1] * qy + d[2] * qz) / det;
  if (w < 0 || u + w > 1) return false;
  const s = (e2x * qx + e2y * qy + e2z * qz) / det;
  return s > 0 && s < max;
}
/** Is anything, drawn or solid, on the straight line from o along the level unit d for max metres? */
export function blocked(grid, col, o, d, max) {
  for (let a = 0; a <= max + 1; a += 1) {
    const k = Math.floor((o[0] + d[0] * Math.min(a, max)) / 2) * 100000 + Math.floor((o[2] + d[2] * Math.min(a, max)) / 2);
    for (const t of grid.get(k) ?? []) if (meets(t, o, d, max)) return true;
  }
  return col.ray(o[0], o[1], o[2], d[0], d[1], d[2], max) < max - 1e-6;
}

export const VIEW = 3; // m in front of a board that must be clear
/** Which faces of a board (x, y, z, yaw, w, h) have something in front of them. */
export function hidden(grid, col, x, y, z, yaw, w, h, faces, view = VIEW) {
  const ux = Math.cos(yaw), uz = -Math.sin(yaw), out = [];
  for (const f of faces) {
    const n = [Math.sin(yaw) * f, 0, Math.cos(yaw) * f];
    let hit = false;
    const m = Math.ceil(w / 0.04); // closer than any post or stem is thick
    for (let i = 0; i <= m && !hit; i++) for (const v of [-0.4, 0, 0.4]) {
      const a = (i / m - 0.5) * w * 0.97;
      if (blocked(grid, col, [x + ux * a + n[0] * 0.07, y + v * h, z + uz * a + n[2] * 0.07], n, view)) { hit = true; break; }
    }
    if (hit) out.push(f);
  }
  return out;
}
/** The faces of a board one can stand in front of, at floor height (the front is always read: from the trains). */
export function facesOf(col, x, z, yaw, floor) {
  const behind = [1, 1.6, 2.4].some((d) => Math.abs(col.floor(x - Math.sin(yaw) * d, z - Math.cos(yaw) * d, floor + 0.6) - floor) < 0.5);
  return behind ? [1, -1] : [1];
}

/** The tracks that stop at station i, as segments. */
export function stopping(i) {
  const st = STATIONS[i], segs = [];
  for (const L of LINES) {
    if (!L.stops.some((s) => s.station === i)) continue;
    for (let k = 0; k + 3 < L.pts.length; k += 2) {
      const ax = L.pts[k], az = L.pts[k + 1], bx = L.pts[k + 2], bz = L.pts[k + 3];
      if (Math.min(Math.abs(ax - st.x), Math.abs(bx - st.x)) > 300 || Math.min(Math.abs(az - st.z), Math.abs(bz - st.z)) > 300) continue;
      segs.push([ax, az, bx, bz, L.y[k / 2] + 1]);
    }
  }
  for (const pl of st.platforms) if (pl.idle) for (let k = 0; k < 20; k++) segs.push([...pl.axis.slice(k * 2, k * 2 + 4), pl.floor]);
  return segs;
}
export function trackDistance(segs, x, z, floor) {
  let best = 99;
  for (const [ax, az, bx, bz, y] of segs) {
    if (Math.abs(y - floor) > 1.5) continue;
    const dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return best;
}

export const platformPoint = (pl, a, o) => {
  const half = pl.len / 2, t = Math.max(0, Math.min(19.999, (a + half) / pl.len * 20)), i = Math.floor(t), q = pl.axis;
  const dx = q[i * 2 + 2] - q[i * 2], dz = q[i * 2 + 3] - q[i * 2 + 1], l = Math.hypot(dx, dz);
  return [q[i * 2] + dx * (t - i) - dz / l * o * pl.side, q[i * 2 + 1] + dz * (t - i) + dx / l * o * pl.side];
};

const stands = (col, x, z, y) => !col.push({ x, z }, R, y + STEP, y + TALL);

const onCrossing = (x, z) => Object.values(CROSSWALKS).some(({ ax, az, bx, bz, half }) => trackDistance([[ax, az, bx, bz, 0]], x, z, 0) < half + 0.5);
/** Every spot the player can walk to on the level of a platform and above, and every place he can fall from there. */
export function flood(col, segs, pl) {
  const floor = pl.floor ?? 7.6, seen = new Map(), falls = [], seams = [], beside = [], queue = [];
  const add = (i, j, y) => {
    const k = i * 1000003 + j;
    if (!seen.has(k)) { seen.set(k, y); queue.push([i, j, y]); }
  };
  const seed = (x, z) => {
    const i = Math.round(x / G), j = Math.round(z / G), y = col.floor(i * G, j * G, floor + 0.3);
    if (Math.abs(y - floor) < 0.3 && stands(col, i * G, j * G, y)) add(i, j, y);
  };
  for (const [fx, fz, tx, tz, , , y1] of pl.flights ?? []) {
    const l = Math.hypot(tx - fx, tz - fz);
    if (Math.abs(y1 - floor) < 0.1) for (const d of [0.4, 1, -0.4]) seed(tx + (tx - fx) / l * d, tz + (tz - fz) / l * d);
  }
  for (let a = -pl.len / 2 + 1; a < pl.len / 2; a += 4) for (const o of [2.2, IN + pl.w / 2, IN + pl.w - 0.6]) seed(...platformPoint(pl, a, o));
  const [cx, cz] = platformPoint(pl, 0, IN + pl.w / 2), reach = pl.len / 2 + 40;
  while (queue.length) {
    const [i, j, y] = queue.pop();
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = (i + di) * G, z = (j + dj) * G, k = (i + di) * 1000003 + j + dj;
      if (seen.has(k) || Math.abs(x - cx) > reach || Math.abs(z - cz) > reach) continue;
      const g = col.floor(x, z, y + STEP);
      if (g > y - 0.6) {
        if (g >= floor - 0.5 && stands(col, x, z, g)) add(i + di, j + dj, g);
      } else if (stands(col, x, z, y)) {
        const d0 = trackDistance(segs, i * G, j * G, floor), d1 = trackDistance(segs, x, z, floor);
        if (y < floor + 1 && d1 < IN + 0.45 && d1 < d0 + 0.02) continue; // the boarding edge
        if (y < floor + 1 && pl.island && sideOf(pl, x, z) > edgeAt(pl, 0) - 0.4) continue; // an island's other one
        // a hairline between two floor slabs is not an edge: floor again within 7 cm on both sides of it
        if ([[0.07, 0], [0, 0.07]].some(([a, b]) => col.floor(x - a, z - b, y + STEP) > y - 0.6 && col.floor(x + a, z + b, y + STEP) > y - 0.6)) { seams.push([x, z, y]); if (g >= floor - 0.5 || y >= floor - 0.5) add(i + di, j + dj, y); continue; }
        if (onCrossing(x, z)) continue; // the boards over a track: the train's way, as at any level crossing
        // a second track close along the edge: a rail there would stand in its trains' way
        if (shove(x, y + 0.3, z, 0.2).some((v) => v !== 0)) { beside.push([x, z, y]); continue; }
        falls.push([x, z, y]);
      }
    }
  }
  return { seen, falls, seams, beside };
}

/** How far from the platform's own track a point is, towards the platform. */
export function sideOf(pl, x, z) {
  let best = 1e9, out = 0;
  for (let k = 0; k < 20; k++) {
    const ax = pl.axis[k * 2], az = pl.axis[k * 2 + 1], dx = pl.axis[k * 2 + 2] - ax, dz = pl.axis[k * 2 + 3] - az, l = Math.hypot(dx, dz);
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (l * l))), d = Math.hypot(x - ax - dx * t, z - az - dz * t);
    if (d < best) { best = d; out = ((z - az) * dx - (x - ax) * dz) / l * pl.side; }
  }
  return out;
}

/** Falls as places: cells closer than 0.6 m are one; returns [{x, z, y, n}]. */
export function places(falls) {
  const cells = new Map(), out = [];
  for (const f of falls) cells.set(`${Math.round(f[0] / G)},${Math.round(f[1] / G)},${Math.round(f[2])}`, f);
  const done = new Set();
  for (const k of cells.keys()) {
    if (done.has(k)) continue;
    const q = [k];
    done.add(k);
    let n = 0;
    while (q.length) {
      const [i, j, h] = q.pop().split(',').map(Number);
      n++;
      for (let di = -2; di <= 2; di++) for (let dj = -2; dj <= 2; dj++) {
        const m = `${i + di},${j + dj},${h}`;
        if (cells.has(m) && !done.has(m)) { done.add(m); q.push(m); }
      }
    }
    const f = cells.get(k);
    out.push({ x: f[0], z: f[1], y: f[2], n });
  }
  return { list: out, metres: cells.size * G };
}

export async function run({ only = '', list = false } = {}) {
  await open();
  const grid = stationTriangles(), labels = [], items = [];
  stationBoards(labels, items);
  const boards = [];
  for (let o = 0; o < items.length; o += 8) if (items[o + 4] > 0.5 && items[o + 7] > 0) boards.push(items.slice(o, o + 8));
  const sum = { boards: 0, faces: 0, boardsHidden: 0, facesHidden: 0, footBoards: 0, footHidden: 0, platforms: 0, open: 0, places: 0, metres: 0, benches: 0, noBox: 0, noSeat: 0, unreached: 0, beside: 0 };
  const notes = [], seen_ = new Set();
  for (const [n, st] of STATIONS.entries()) {
    if (!st.platforms.length || (only && !st.name.includes(only))) continue;
    const pts = st.platforms.flatMap((pl) => [[pl.axis[0], pl.axis[1]], [pl.axis[40], pl.axis[41]], ...(pl.flights ?? []).map((f) => [f[0], f[1]])]);
    const col = await collisionFor(pts), segs = stopping(n), name = `${st.name} (${st.lines.join('/')})`;
    // the name boards: those on a platform, then those at the foot of the stairs and on the house
    for (const [x, y, z, yaw, w, h] of boards) {
      let onPlatform = null;
      for (const pl of st.platforms) if ((pl.signs ?? []).some((g) => Math.hypot(g.x - x, g.z - z) < 1.6 && Math.abs(g.y - y) < 0.3)) onPlatform = pl;
      const foot = !onPlatform && y < 4 && Math.hypot(x - st.x, z - st.z) < 200 && STATIONS.every((s) => Math.hypot(x - s.x, z - s.z) >= Math.hypot(x - st.x, z - st.z));
      if (!onPlatform && !foot) continue;
      const faces = onPlatform ? facesOf(col, x, z, yaw, onPlatform.floor ?? 7.6) : [1, -1];
      const bad = hidden(grid, col, x, y, z, yaw, w, h, faces, foot ? 1.2 : VIEW);
      if (foot) { sum.footBoards++; if (bad.length === faces.length) { sum.footHidden++; notes.push(`${name}: foot board hidden on both faces at ${x.toFixed(1)},${z.toFixed(1)} (${w.toFixed(2)} wide, at ${y.toFixed(2)})`); } continue; }
      sum.boards++; sum.faces += faces.length; sum.facesHidden += bad.length;
      if (bad.length) { sum.boardsHidden++; notes.push(`${name}: board at ${x.toFixed(1)},${z.toFixed(1)} hidden (${bad.join(' ')})`); }
    }
    for (const [p, pl] of st.platforms.entries()) {
      sum.platforms++;
      const floor = pl.floor ?? 7.6, { seen, falls, seams, beside } = flood(col, segs, pl), at = places(falls);
      if (beside.length) { const b = places(beside); sum.beside += b.metres; notes.push(`${name} platform ${p + 1}: ${b.metres.toFixed(0)} m against another track, no room for a rail, e.g. ${b.list[0].x.toFixed(1)},${b.list[0].z.toFixed(1)}`); }
      for (const f of seams) seen_.add(`${Math.round(f[0])},${Math.round(f[1])}`);
      if (at.list.length) {
        sum.open++; sum.places += at.list.length; sum.metres += at.metres;
        notes.push(`${name} platform ${p + 1}: ${at.metres.toFixed(0)} m open in ${at.list.length} places, e.g. ${at.list.sort((a, b) => b.n - a.n).slice(0, 3).map((f) => `${f.x.toFixed(2)},${f.y.toFixed(2)},${f.z.toFixed(2)}`).join(' ')}`);
      }
      for (const a of pl.benches) {
        sum.benches++;
        // where stations.js draws the back rest
        const v = pl.benchAt?.[pl.benches.indexOf(a)] ?? (pl.island ? pl.bench ?? edgeAt(pl, a) - 1 : IN + pl.w - (['Sedgwick', 'Chicago', 'State/Lake', 'Adams/Wabash', 'LaSalle/Van Buren', 'Quincy'].includes(st.name) ? 0.45 : 0.95));
        const [sx, sz] = platformPoint(pl, a, v);
        if (Math.abs(col.floor(sx, sz, floor + 0.6) - floor - 0.45) > 0.07) { sum.noBox++; notes.push(`${name} platform ${p + 1}: bench ${a} has no seat box under its back (${sx.toFixed(1)},${sz.toFixed(1)})`); }
        // walked to: a spot one can stand on from which E offers this seat
        let seat = false, reached = false;
        const out = {};
        for (let i = -8; i <= 8; i++) for (let j = -8; j <= 8; j++) {
          const gi = Math.round(sx / G) + i, gj = Math.round(sz / G) + j, y = seen.get(gi * 1000003 + gj);
          if (y === undefined || Math.abs(y - floor) > 0.3 || reached) continue;
          if (stationSeats?.({ x: gi * G, y, z: gj * G }, out) && Math.hypot(out.x - sx, out.z - sz) < 0.8) reached = true;
        }
        for (const d of [-0.7, -0.3, 0.3, 0.7, 0]) if (stationSeats?.({ x: sx + d * pl.dirx, y: floor, z: sz + d * pl.dirz }, out) && Math.hypot(out.x - sx, out.z - sz) < 0.8) seat = true;
        if (!seat) sum.noSeat++; else if (!reached) { sum.unreached++; notes.push(`${name} platform ${p + 1}: bench ${a} cannot be walked to`); }
      }
    }
  }
  if (list) for (const s of notes) console.log(s);
  console.log(`name boards on platforms: ${sum.boards}, ${sum.boardsHidden} with something in front (${sum.facesHidden} of ${sum.faces} faces); at stair feet and houses ${sum.footBoards}, ${sum.footHidden} hidden on both faces`);
  console.log(`platforms: ${sum.platforms}, ${sum.open} with an open edge: ${sum.places} places, ${sum.metres.toFixed(0)} m`);
  console.log(`edges against a track no train stops at here, where a rail would be in its way: ${sum.beside.toFixed(0)} m`);
  console.log(`hairline seams between floor slabs crossed (not counted as edges): ${seen_.size} places`);
  console.log(`benches: ${sum.benches}, ${sum.noSeat} offer no seat, ${sum.unreached} cannot be reached, ${sum.noBox} drawn off their seat`);
  return sum;
}
export function edgeAt(pl, a) {
  const t = Math.max(0, Math.min(19.999, (a + pl.len / 2) / pl.len * 20)), i = Math.floor(t);
  return pl.edge[i] + (pl.edge[i + 1] - pl.edge[i]) * (t - i);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const sum = await run({ only: process.argv.find((a) => a.startsWith('--only='))?.slice(7) ?? '', list: process.argv.includes('--list') });
  process.exit(sum.facesHidden + sum.footHidden + sum.places + sum.noSeat + sum.unreached + sum.noBox ? 1 : 0);
}
