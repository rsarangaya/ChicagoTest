// What the platforms need beside the city build's boxes, read off the real collision and written into src/cta.js:
//   benchAt  where each bench's seat box is (metres from the track), for the back rest and the seat (E)
//   guards   railings [ax, az, bx, bz, y] wherever one could walk off a platform, bridge or walkway, the boarding
//            edge apart: ends, stair wells, landings, sides of walkways
//   posts    [x, z, y] under the rail bars the map's boxes have with nothing holding them up
//   signs    name boards moved along the platform until no post stands in front of either face; st.stairs[i].sign
//            the same for the board at the foot of a stair
// Run after a city build (and after tools/kimball.mjs): node tools/platforms_place.mjs
// Running it again changes nothing. tools/audit_platforms.mjs checks the result.
import fs from 'node:fs';
import { STATIONS } from '../src/cta.js';
import { open, collisionFor } from './audit_stairs.mjs';
import { IN, R, STEP, TALL, VIEW, platformPoint, stopping, trackDistance, stationTriangles, hidden, facesOf, sideOf, edgeAt } from './audit_platforms.mjs';
import { outOfTheWay } from '../src/signs.js';
import { shove } from '../src/clearance.js';

const r = (v) => Math.round(v * 100) / 100;
const file = new URL('../src/cta.js', import.meta.url);

await open();
for (const st of STATIONS) st.platforms = st.platforms.filter((pl) => !pl.sub); // subway.js makes its own at run time
for (const st of STATIONS) for (const pl of st.platforms) { delete pl.guards; delete pl.posts; delete pl.benchAt; }

const pointsOf = (st) => st.platforms.flatMap((pl) => [[pl.axis[0], pl.axis[1]], [pl.axis[40], pl.axis[41]], ...(pl.flights ?? []).map((f) => [f[0], f[1]])]);

// ---------------------------------------------------------------- benches: the middle of the seat box under each
function benchAt(col, pl) {
  const floor = pl.floor ?? 7.6;
  return pl.benches.map((a) => {
    let best = null, run = [];
    const close = () => { if (run.length && (!best || run.length > best.length)) best = run; run = []; };
    for (let o = 1; o <= IN + pl.w + 1; o += 0.02) {
      const [x, z] = platformPoint(pl, a, o);
      if (Math.abs(col.floor(x, z, floor + 0.6) - floor - 0.45) < 0.07) run.push(o); else close();
    }
    close();
    if (!best) throw new Error(`no seat box for a bench at ${pl.x},${pl.z}`);
    return r((best[0] + best.at(-1)) / 2);
  });
}

// ---------------------------------------------------------------- guard rails
function candidates(col, st) {
  const out = [];
  const floors = new Set();
  for (const pl of st.platforms) {
    const floor = pl.floor ?? 7.6;
    floors.add(floor);
    for (const f of pl.flights ?? []) if (f[6] > floor + 1) floors.add(f[6]);
  }
  if (st.bridge) floors.add(11.4);
  const near = (x, z) => st.platforms.some((pl) => Math.hypot(pl.x - x, pl.z - z) < pl.len / 2 + 45);
  // the sides of every box whose top is a floor one walks on
  for (const t of col.tiles) {
    const W = t.walls;
    for (let i = 0; i < W.length; i += 6) {
      if (!near((W[i] + W[i + 2]) / 2, (W[i + 1] + W[i + 3]) / 2)) continue;
      for (const y of floors) if (Math.abs(W[i + 5] - y) < 0.07) out.push([W[i], W[i + 1], W[i + 2], W[i + 3], y]);
    }
  }
  // and the outline of each platform as listed (Kimball's east platform is a floor without box sides)
  for (const pl of st.platforms) {
    const floor = pl.floor ?? 7.6, half = pl.len / 2;
    const line = (a0, o0, a1, o1) => {
      const n = Math.max(1, Math.ceil(Math.hypot(a1 - a0, o1 - o0) / 5));
      for (let k = 0; k < n; k++) {
        const p = platformPoint(pl, a0 + (a1 - a0) * k / n, o0 + (o1 - o0) * k / n), q = platformPoint(pl, a0 + (a1 - a0) * (k + 1) / n, o0 + (o1 - o0) * (k + 1) / n);
        out.push([p[0], p[1], q[0], q[1], floor]);
      }
    };
    for (let k = 0; k < 20; k++) line(-half + pl.len * k / 20, pl.edge[k], -half + pl.len * (k + 1) / 20, pl.edge[k + 1]);
    for (const e of [-1, 1]) line(e * (half - 0.01), IN, e * (half - 0.01), edgeAt(pl, e * half));
  }
  return out;
}

function guardsOf(col, st, segs) {
  const out = st.platforms.map(() => []), done = [];
  const nearest = (x, z) => {
    let best = 0, bd = 1e9;
    st.platforms.forEach((pl, i) => {
      for (let k = 0; k <= 20; k++) {
        const d = Math.hypot(pl.axis[k * 2] - x, pl.axis[k * 2 + 1] - z);
        if (d < bd) { bd = d; best = i; }
      }
    });
    return best;
  };
  const has = (x, z, y) => Math.abs(col.floor(x, z, y + 0.3) - y) < 0.3;
  const drops = (x, z, y) => col.floor(x, z, y + STEP) < y - 0.6;
  for (const [ax, az, bx, bz, y] of candidates(col, st)) {
    const l = Math.hypot(bx - ax, bz - az);
    if (l < 0.05) continue;
    const ux = (bx - ax) / l, uz = (bz - az) / l, n = Math.max(1, Math.ceil(l / 0.15));
    for (const s of [-1, 1]) {
      const nx = -uz * s, nz = ux * s; // outwards
      let run = null;
      const close = () => {
        if (run && run.t1 - run.t0 >= 0.05) {
          const at = (t) => [r(ax + ux * t - nx * 0.08), r(az + uz * t - nz * 0.08)];
          const t0 = inTrain(...at(run.t0 - 0.12), y) ? run.t0 : run.t0 - 0.12, t1 = inTrain(...at(run.t1 + 0.12), y) ? run.t1 : run.t1 + 0.12;
          const p = at(t0), q = at(t1);
          out[nearest(p[0], p[1])].push([...p, ...q, y]);
          done.push([...p, ...q, y]);
        }
        run = null;
      };
      for (let i = 0; i <= n; i++) {
        const t = l * i / n, x = ax + ux * t, z = az + uz * t;
        let open_ = has(x - nx * 0.12, z - nz * 0.12, y) && drops(x + nx * 0.12, z + nz * 0.12, y) && drops(x + nx * 0.4, z + nz * 0.4, y);
        // the edge the trains are boarded from
        if (open_ && y < st.platforms[0].floor + 1 || open_ && st.platforms.every((pl) => y <= (pl.floor ?? 7.6) + 0.1)) {
          const d0 = trackDistance(segs, x - nx * 0.3, z - nz * 0.3, y), d1 = trackDistance(segs, x + nx * 0.2, z + nz * 0.2, y);
          if (d1 < IN + 0.3 && d1 < d0 - 0.05) open_ = false;
          if (st.platforms.some((pl) => pl.island && Math.abs((pl.floor ?? 7.6) - y) < 0.2 && islandSide(pl, x, z, nx, nz))) open_ = false;
        }
        // no railing where a train passes (a second track close along the edge)
        if (open_ && inTrain(x - nx * 0.08, z - nz * 0.08, y)) open_ = false;
        // already railed: a wall at chest height across the way out
        for (let v = -0.45; open_ && v <= 0.25; v += 0.07) if (col.push({ x: x + nx * v, z: z + nz * v }, 0.05, y + STEP, y + TALL)) open_ = false;
        if (open_ && done.some((g) => g[4] === y && segmentDistance(g, x - nx * 0.08, z - nz * 0.08) < 0.14)) open_ = false;
        if (open_) { run ??= { t0: t, t1: t }; run.t1 = t; } else close();
      }
      close();
    }
  }
  return out;
}
// is a post or a bar here in the space a train takes? (clearance.js; 6 cm for its thickness)
const inTrain = (x, z, y) => shove(x, y + 0.3, z, 0.06).some((v) => v !== 0);
// the far edge of an island, outwards
function islandSide(pl, x, z, nx, nz) {
  const o = sideOf(pl, x, z);
  return o > edgeAt(pl, 0) - 0.4 && o < edgeAt(pl, 0) + 0.6 && Math.abs(sideOf(pl, x + nx, z + nz) - o) > 0.8 && sideOf(pl, x + nx, z + nz) > o;
}
function segmentDistance([ax, az, bx, bz], x, z) {
  const dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(x - ax - dx * t, z - az - dz * t);
}

// ---------------------------------------------------------------- posts under rail bars that have none
function postsOf(col, st) {
  const out = st.platforms.map(() => []), all = [];
  for (const t of col.tiles) {
    const W = t.walls;
    for (let i = 0; i < W.length; i += 6) {
      const ax = W[i], az = W[i + 1], bx = W[i + 2], bz = W[i + 3], y0 = W[i + 4], y1 = W[i + 5], l = Math.hypot(bx - ax, bz - az);
      if (l < 0.5 || Math.abs(y1 - y0 - 0.4) > 0.03) continue;
      st.platforms.forEach((pl, p) => {
        const floor = pl.floor ?? 7.6, y = [floor, ...(pl.flights ?? []).map((f) => f[6]), st.bridge ? 11.4 : floor].find((v) => Math.abs(y0 - v - 0.72) < 0.06);
        if (y === undefined) return;
        const n = Math.max(1, Math.round(l / 1.8));
        for (let k = 0; k <= n; k++) {
          const x = ax + (bx - ax) * (k + 0.001) / (n + 0.002), z = az + (bz - az) * (k + 0.001) / (n + 0.002);
          if (Math.hypot(pl.x - x, pl.z - z) > pl.len / 2 + 45 || all.some((q) => q[2] === y && Math.hypot(q[0] - x, q[1] - z) < 0.9)) continue;
          // the platform's own railing (pl.rails) has its posts
          if (y === floor && !pl.island && st.platforms.some((q) => Math.abs(sideOf(q, x, z) - (IN + q.w - 0.07)) < 0.3 && (q.rails ?? []).length)) continue;
          if (col.floor(x, z, y + 0.3) < y - 0.3 && col.floor(x + 0.2, z, y + 0.3) < y - 0.3 && col.floor(x - 0.2, z, y + 0.3) < y - 0.3 && col.floor(x, z + 0.2, y + 0.3) < y - 0.3 && col.floor(x, z - 0.2, y + 0.3) < y - 0.3) continue;
          if (inTrain(x, z, y)) continue;
          const post = [r(x), r(z), y];
          all.push(post); out[p].push(post);
        }
      });
    }
  }
  return out;
}

for (const st of STATIONS) {
  if (!st.platforms.length) continue;
  const n = STATIONS.indexOf(st), col = await collisionFor(pointsOf(st)), segs = stopping(n);
  const guards = guardsOf(col, st, segs), posts = postsOf(col, st);
  st.platforms.forEach((pl, i) => { pl.guards = guards[i]; pl.posts = posts[i]; pl.benchAt = benchAt(col, pl); });
}

// ---------------------------------------------------------------- name boards
// hung where signs.js will hang them, so that stations.js stands their legs in the same place
for (const st of STATIONS) for (const pl of st.platforms) pl.signs = (pl.signs ?? []).map((sg) => {
  const [x, z] = outOfTheWay(sg.x, sg.y, sg.z, sg.yaw, 2.4, 0.5, 0.1);
  return { ...sg, x: r(x), z: r(z) };
});
const grid = stationTriangles(); // with the new railings
const W = 2.4, H = 0.5;
let moved = 0, stuck = 0;
for (const st of STATIONS) {
  if (!st.platforms.length) continue;
  const col = await collisionFor(pointsOf(st));
  const placed = [];
  for (const pl of st.platforms) {
    const floor = pl.floor ?? 7.6;
    // what is in front of a board put here, where signs.js will really hang it
    const bad = (x, z, yaw, y, w = W) => {
      const [px, pz] = outOfTheWay(x, y, z, yaw, W, H, 0.1);
      return hidden(grid, col, px, y, pz, yaw, w, H, facesOf(col, px, pz, yaw, floor)).length;
    };
    const boardOk = (x, z, yaw, y) => {
      for (const k of [-0.8, 0.8]) if (Math.abs(col.floor(x + Math.cos(yaw) * k, z - Math.sin(yaw) * k, floor + 0.3) - floor) > 0.05) return false;
      const [px, pz] = outOfTheWay(x, y, z, yaw, W, H, 0.1);
      return Math.hypot(px - x, pz - z) < 0.01 && !bad(x, z, yaw, y) && !bad(x, z, yaw, y, W + 0.2); // and with room to spare
    };
    pl.signs = (pl.signs ?? []).map((sg) => {
      if (!bad(sg.x, sg.z, sg.yaw, sg.y)) { placed.push(sg); return sg; }
      // where it is along and across, then the nearest clear spot: along the platform first, then in from the edge
      let a0 = 0, bd = 1e9;
      for (let a = -pl.len / 2; a <= pl.len / 2; a += 0.25) {
        const [x, z] = platformPoint(pl, a, sideOf(pl, sg.x, sg.z)), d = Math.hypot(x - sg.x, z - sg.z);
        if (d < bd) { bd = d; a0 = a; }
      }
      const o0 = sideOf(pl, sg.x, sg.z);
      const tries = [];
      for (let da = 0; da < pl.len; da += 0.25) for (const way of da ? [1, -1] : [1]) for (const o of [o0, o0 - 0.6, o0 - 1.2, IN + pl.w / 2]) tries.push([da + Math.abs(o - o0) * 8, a0 + da * way, o]);
      tries.sort((p, q) => p[0] - q[0]);
      for (const [, a, o] of tries) {
        if (Math.abs(a) > pl.len / 2 - 2) continue;
        const [px, pz] = platformPoint(pl, a, o), [qx, qz] = platformPoint(pl, a, 0), x = r(px), z = r(pz), yaw = Math.round(Math.atan2(qx - x, qz - z) * 1000) / 1000;
        if (placed.some((q) => Math.hypot(q.x - x, q.z - z) < 7) || !boardOk(x, z, yaw, sg.y)) continue;
        const s = { x, y: sg.y, z, yaw };
        placed.push(s); moved++;
        return s;
      }
      stuck++; placed.push(sg);
      console.log(`no clear spot: ${st.name} ${sg.x},${sg.z}`);
      return sg;
    });
  }
  // the board at the foot of each stair: beside it, where one of its faces can be read
  for (const foot of st.stairs) {
    delete foot.sign;
    let pl = st.platforms[0], best = Infinity;
    for (const c of st.platforms) { const d = Math.hypot(c.x - foot.x, c.z - foot.z); if (d < best) { best = d; pl = c; } }
    const len = Math.hypot(pl.dirx, pl.dirz) || 1, dx = pl.dirx / len, dz = pl.dirz / len, yaw = Math.atan2(-dz, dx);
    const clear = (x, z) => {
      const [px, pz] = outOfTheWay(x, 2.95, z, yaw, 2.2, 0.46, 0.07);
      return hidden(grid, col, px, 2.95, pz, yaw, 2.2, 0.46, [1, -1], 1.2).length < 2;
    };
    if (clear(foot.x - dz * 1.5, foot.z + dx * 1.5)) continue;
    const tries = [];
    for (const side of [1.5, -1.5, 2, -2, 2.6, -2.6, 3.4, -3.4]) for (let along = -6; along <= 6; along += 0.5) tries.push([Math.abs(side - 1.5) * 0.6 + Math.abs(along), side, along]);
    tries.sort((p, q) => p[0] - q[0]);
    let found = false;
    for (const [, side, along] of tries) {
      const x = foot.x - dz * side + dx * along, z = foot.z + dx * side + dz * along;
      if (col.push({ x, z }, 0.15, 0.6, 3.1) || col.floor(x, z, 1) < -0.01 || col.floor(x, z, 1) > 0.2 || !clear(x, z)) continue;
      foot.sign = [r(x), r(z)];
      found = true; moved++;
      break;
    }
    if (!found) { stuck++; console.log(`no clear spot at the stair foot: ${st.name} ${foot.x},${foot.z}`); }
  }
}

// write back into the packed file, station by station
const lines = fs.readFileSync(file, 'utf8').split('\n');
let at = lines.findIndex((l) => l.startsWith('export const STATIONS'));
for (const st of STATIONS) {
  const raw = lines[++at], s = JSON.parse(raw.trim().replace(/,$/, ''));
  if (s.name !== st.name) throw new Error(`station order: ${s.name} / ${st.name}`);
  s.platforms.forEach((pl, i) => {
    const from = st.platforms[i];
    Object.assign(pl, { signs: from.signs, benchAt: from.benchAt, guards: from.guards, posts: from.posts });
  });
  s.stairs.forEach((foot, i) => { if (st.stairs[i].sign) foot.sign = st.stairs[i].sign; else delete foot.sign; });
  lines[at] = `  ${JSON.stringify(s)},`;
}
fs.writeFileSync(file, lines.join('\n'));
const all = STATIONS.flatMap((s) => s.platforms);
const metres = all.flatMap((p) => p.guards ?? []).reduce((n, g) => n + Math.hypot(g[2] - g[0], g[3] - g[1]), 0);
console.log(`guards: ${all.reduce((n, p) => n + (p.guards?.length ?? 0), 0)} runs, ${metres.toFixed(0)} m; posts under bars: ${all.reduce((n, p) => n + (p.posts?.length ?? 0), 0)}; boards moved ${moved}, stuck ${stuck}`);
