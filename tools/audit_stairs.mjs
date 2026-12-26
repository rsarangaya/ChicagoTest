// Every stair walked the way a player walks it: the real player step code on the real collision, holding only
// forward, straight and 15 degrees off to either side, walking and sprinting, up and down.
//   node tools/audit_stairs.mjs [--list] [--quick] [--only=Addison] [--jobs=3]
// Station flights (street to platform, island stairs, transfer bridges and the bridges themselves) and the stairs,
// ramp, bridge and aisles of Wrigley Field. --quick: the stairs that have caught the walker before and a few others,
// three runs each (test_cta).
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import * as THREE from 'three/webgpu';
import { openSource, tileJob, regionsFor, TILE } from '../src/regions.js';
import { Collision } from '../src/collision.js';
import { stationRails } from '../src/city.js';
import { Player, SPRINT } from '../src/player.js';
import { STATIONS } from '../src/cta.js';
import { build as buildKimball } from '../src/kimball.js';
import { build as buildWrigleyville } from '../src/wrigleyville.js';
import { build as buildWrigley } from '../src/wrigley.js';

const SLOW = 0.45; // share of the stick: a walk
const R = 0.35;

// from the top of a street stair: a step onto the landing, then across to the middle of the platform
function landing(pl, x, z, ux, uz, y) {
  const q = pl.axis, out = 1.6 + pl.w / 2, lx = x + ux * 1.1, lz = z + uz * 1.1;
  let best = Infinity, px = lx, pz = lz;
  for (let i = 0; i + 3 < q.length; i += 2) {
    const dx = q[i + 2] - q[i], dz = q[i + 3] - q[i + 1], l = Math.hypot(dx, dz), t = Math.max(i ? 0 : 0.35, Math.min(i + 4 < q.length ? 1 : 0.65, ((lx - q[i]) * dx + (lz - q[i + 1]) * dz) / (l * l))); // not the very ends
    const ax = q[i] + dx * t - dz / l * out * pl.side, az = q[i + 1] + dz * t + dx / l * out * pl.side, d = Math.hypot(ax - lx, az - lz);
    if (d < best) { best = d; px = ax; pz = az; }
  }
  return [[lx, lz, y], [px, pz, y]];
}

/** Everything to walk: { name, pts: [[x, z, y], ..], w }, pts from the low end to the high one. */
export function paths() {
  const out = [];
  for (const st of STATIONS) {
    const name = `${st.name} (${st.lines.join('/')})`;
    st.platforms.forEach((pl, p) => (pl.flights ?? []).forEach(([fx, fz, tx, tz, w, y0, y1], i) =>
      {
        const pts = [[fx, fz, y0], [tx, tz, y1]];
        if (!pl.island && y0 < 1) pts.push(...landing(pl, tx, tz, (tx - fx) / Math.hypot(tx - fx, tz - fz), (tz - fz) / Math.hypot(tx - fx, tz - fz), y1));
        out.push({ name: `${name} platform ${p + 1} flight ${i + 1}`, pts, w });
      }));
    if (st.bridge) { // from rail to rail, short of both
      const [ax, az, bx, bz] = st.bridge, l = Math.hypot(bx - ax, bz - az), ux = (bx - ax) / l * 0.8, uz = (bz - az) / l * 0.8;
      out.push({ name: `${name} bridge`, pts: [[ax + ux, az + uz, 11.4], [bx - ux, bz - uz, 11.4]], w: 2.4, deck: true });
    }
  }
  return out;
}

export async function ballpark(made) {
  const out = [], { stairs, aisles, bleacher } = made.ways;
  const at = (s, d, y) => [s.F[0] + s.u[0] * d, s.F[1] + s.u[1] * d, y];
  stairs.forEach((s, i) => out.push({ name: `Wrigley Field stair ${i + 1}`, pts: [at(s, 37, 0.125), at(s, 36, 0.125), at(s, 25, 4.9), at(s, 24, 4.9)], w: 3.6 }));
  if (bleacher) out.push({ name: 'Wrigley Field bleacher gate', pts: [at(bleacher, bleacher.W + 2, 0), at(bleacher, bleacher.W, 0.125), at(bleacher, 4, null)], w: 3.6 });
  aisles.forEach((s, i) => { if (i % 3 === 0) out.push({ name: `Wrigley Field aisle ${i + 1}`, pts: [at(s, 1.4, 0.125), at(s, 2.2, 0.125), at(s, 22, 4.9), at(s, 23, 4.9)], w: 16 }); }); // open seating either side
  out.push({ name: 'Wrigley Field ramp and bridge', pts: [[-2529.5, -6644, 0.125], [-2529.5, -6642, 0.125], [-2529.5, -6607, 13], [-2529.5, -6604.5, 13], [-2524, -6604.5, 13]], w: 4.4 });
  return out;
}

// ---------------------------------------------------------------- the map round a path
let source = null, sites = null;
const regions = new Map(), tiles = new Map();
export async function open() {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (!String(url).startsWith('file:')) return realFetch(url);
    const path = fileURLToPath(url);
    return fs.existsSync(path) ? new Response(fs.readFileSync(path)) : new Response('', { status: 404 });
  };
  source = await openSource(pathToFileURL(new URL('../public/', import.meta.url).pathname).href);
  const run = (build) => { const job = build(); let r; while (!(r = job.next()).done); return r.value; };
  const wrigley = run(buildWrigley);
  sites = [wrigley, run(buildWrigleyville), run(buildKimball)];
  return wrigley;
}

async function tile(tx, tz) {
  const id = `${tx}_${tz}`;
  if (tiles.has(id)) return tiles.get(id);
  const list = [];
  if (source.has(tx >> 2, tz >> 2)) {
    const near = new Map();
    for (const [rx, rz] of regionsFor(tx, tz)) {
      if (!source.has(rx, rz)) continue;
      const k = `${rx}_${rz}`;
      if (!regions.has(k)) regions.set(k, await source.get(rx, rz));
      near.set(k, regions.get(k));
    }
    list.push(tileJob(near, tx, tz, 0).col);
    const rails = stationRails(tx * TILE, tz * TILE, (tx + 1) * TILE, (tz + 1) * TILE);
    if (rails) list.push(rails);
  }
  tiles.set(id, list);
  return list;
}

export async function collisionFor(pts) {
  const xs = pts.map((p) => p[0]), zs = pts.map((p) => p[1]);
  const M = 150; // a platform belongs to one tile, its middle may be that far
  const x0 = Math.min(...xs) - M, x1 = Math.max(...xs) + M, z0 = Math.min(...zs) - M, z1 = Math.max(...zs) + M;
  const col = new Collision();
  for (let tx = Math.floor(x0 / TILE); tx <= Math.floor(x1 / TILE); tx++)
    for (let tz = Math.floor(z0 / TILE); tz <= Math.floor(z1 / TILE); tz++) for (const t of await tile(tx, tz)) col.addTile(t);
  for (const s of sites) if (s.col && s.col.x1 > x0 && s.col.x0 < x1 && s.col.z1 > z0 && s.col.z0 < z1) col.addTile(s.col);
  return col;
}

// ---------------------------------------------------------------- one walk
const input = { moveX: 0, moveY: 0, down: () => false, hit: () => false };
const game = { scene: new THREE.Scene(), col: null, input, cam: { yaw: 0 } };
let player = null;

/** Walks pts in order; null if the end was reached, else what stopped it. */
export function walk(path, pts, offset, sprint, trace) {
  const P = player ??= new Player(game);
  const [a, b] = pts, l0 = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const ux = (b[0] - a[0]) / l0, uz = (b[1] - a[1]) / l0;
  // a metre short of the start, or as near to that as there is floor at its height
  let back = 0.1, sx, sz, y;
  for (const d of path.deck ? [0] : [1, 0.6, 0.1, -0.2]) {
    back = d; sx = a[0] - ux * d; sz = a[1] - uz * d;
    y = game.col.floor(sx, sz, (a[2] ?? 0.2) + 0.5);
    if (Math.abs(y - (a[2] ?? y)) < 0.3) break;
  }
  P.teleport(sx, sz, y > -Infinity ? y : a[2]);
  P.moveTime = 0; P.seatFound = null;
  input.moveY = sprint ? 1 : SLOW;
  if (sprint) { P.moveTime = 2; P.v.set(ux * SPRINT, 0, uz * SPRINT); }
  let total = back;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  const pace = sprint ? 5 : 2;
  let seg = 1, best = 0, still = 0, was = P.p.y, prev = P.p.y, done = back;
  for (let n = 0; n < (total / pace + 4) * 60; n++) {
    const p = pts[seg - 1], q = pts[seg], len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1e-6;
    const flight = path.deck || p[2] === null || q[2] === null || Math.abs(q[2] - p[2]) > 0.01;
    let dx = (q[0] - p[0]) / len, dz = (q[1] - p[1]) / len, hx = dx, hz = dz;
    if (flight) { // forward along the stair (or so much off it), and no steering back
      const c = Math.cos(offset), s = Math.sin(offset);
      hx = dx * c - dz * s; hz = dx * s + dz * c;
    } else { // landings and platforms: walked to the next spot, as anyone would
      const d = Math.hypot(q[0] - P.p.x, q[1] - P.p.z) || 1;
      hx = (q[0] - P.p.x) / d; hz = (q[1] - P.p.z) / d;
    }
    game.cam.yaw = Math.atan2(-hx, -hz);
    P.update(1 / 60);
    if (trace) trace(P, game.col);
    const along = (P.p.x - p[0]) * dx + (P.p.z - p[1]) * dz, side = (P.p.z - p[1]) * dx - (P.p.x - p[0]) * dz;
    const u = done + along, up = q[2] === null ? 1 : Math.sign(q[2] - p[2]);
    const where = () => `${along.toFixed(1)}/${len.toFixed(1)} m along piece ${seg}, ${side.toFixed(1)} m off the middle, height ${P.p.y.toFixed(2)} at ${P.p.x.toFixed(1)},${P.p.z.toFixed(1)}`;
    const last = seg === pts.length - 1;
    if (along >= len - (last ? 0.25 : 0.05) || (!flight && Math.hypot(q[0] - P.p.x, q[1] - P.p.z) < 0.5)) {
      if (q[2] !== null && Math.abs(P.p.y - q[2]) > 0.46) return `ends at the wrong height (${q[2]} wanted): ${where()}`;
      if (last) return null;
      done += len; seg++; continue;
    }
    if (flight && Math.abs(side) > path.w / 2 + 0.3 && along > 0.2 && along < len - 0.4) return `off the side: ${where()}`;
    if (Math.abs(P.p.y - prev) > 1) return `fell: ${where()}`;
    prev = P.p.y;
    if ((up > 0 && P.p.y < was - 0.7) || (up < 0 && P.p.y > was + 0.7)) return `${up > 0 ? 'fell' : 'climbed'} ${Math.abs(P.p.y - was).toFixed(1)} m: ${where()}`;
    was = up > 0 ? Math.max(was, P.p.y) : up < 0 ? Math.min(was, P.p.y) : P.p.y;
    if (u > best + 0.08) { best = u; still = 0; } else if (++still > 45) return `stopped: ${where()}`;
  }
  return `too slow: at height ${P.p.y.toFixed(2)}`;
}

export const setCol = (c) => { game.col = c; };
const DEG = Math.PI / 12;
// one of each kind that has stopped the walker: narrow treads, a deck across the stair, a walk over a track
const CAUGHT = ['Addison (Red) platform 1 flight 1', 'Halsted (Green) platform 1 flight 2', 'Pulaski (Orange) platform 1 flight 1',
  'Forest Park (Blue) platform 1 flight 1', 'Roosevelt (Orange/Green) platform 1 flight 1', 'Sheridan (Red) platform 2 flight 1',
  'Wrigley Field stair 1', 'Wrigley Field ramp'];
export async function audit(list, quick = false) {
  const bad = [];
  let runs = 0;
  for (const path of list) {
    game.col = await collisionFor(path.pts);
    const down = [...path.pts].reverse();
    // the far end of a slope of unknown height: whatever is there
    if (down[0][2] === null) down[0] = [down[0][0], down[0][1], game.col.floor(down[0][0], down[0][1], 9)];
    const fails = [];
    const ways = quick ? [['up', 0, false], ['up', -1, false], ['down', 0, false]] : [];
    if (!quick) for (const d of ['up', 'down']) for (const o of [0, 1, -1]) for (const sprint of [false, true]) ways.push([d, o, sprint]);
    for (const [d, o, sprint] of ways) {
      runs++;
      const why = walk(path, d === 'up' ? path.pts : down, o * DEG, sprint);
      if (why) fails.push(`${d} ${sprint ? 'sprinting' : 'walking'} ${o * 15} deg: ${why}`);
    }
    if (fails.length) bad.push({ name: path.name, fails });
  }
  return { bad, runs, paths: list.length };
}

/** All the paths, or every job-th one from part. */
export async function auditAll({ quick = false, part = 0, jobs = 1, only = '' } = {}) {
  const wrigley = await open();
  let list = [...paths(), ...(await ballpark(wrigley))];
  if (quick) list = list.filter((p, i) => CAUGHT.some((n) => p.name.startsWith(n)) || i % 40 === 0);
  list = list.filter((p, i) => i % jobs === part && p.name.includes(only));
  return audit(list, quick);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
  const quick = process.argv.includes('--quick'), only = arg('only', ''), jobs = Number(arg('jobs', only ? 1 : 3)), part = arg('part', null);
  if (part !== null) {
    process.stdout.write(JSON.stringify(await auditAll({ quick, only, jobs, part: Number(part) })));
  } else {
    const t0 = Date.now();
    const parts = await Promise.all(Array.from({ length: jobs }, (_, i) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...process.argv.slice(2), `--part=${i}`, `--jobs=${jobs}`], { stdio: ['ignore', 'pipe', 'inherit'] });
      let text = '';
      child.stdout.on('data', (d) => (text += d));
      child.on('close', (code) => (code ? reject(new Error(`part ${i} exited ${code}`)) : resolve(JSON.parse(text))));
    })));
    const bad = parts.flatMap((p) => p.bad), sum = (k) => parts.reduce((n, p) => n + p[k], 0);
    const kinds = {};
    for (const b of bad) for (const f of b.fails) { const k = f.split(': ')[1].split(' (')[0]; kinds[k] = (kinds[k] ?? 0) + 1; }
    for (const b of bad.sort((a, c) => a.name.localeCompare(c.name)).slice(0, process.argv.includes('--list') ? Infinity : 15)) {
      console.log(`${b.name}: ${b.fails.length} runs`);
      for (const f of b.fails.slice(0, process.argv.includes('--list') ? 12 : 2)) console.log(`    ${f}`);
    }
    console.log(`${sum('paths')} paths, ${sum('runs')} runs, ${bad.length} paths with a failure, ${bad.reduce((n, b) => n + b.fails.length, 0)} runs failed ${JSON.stringify(kinds)}, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    process.exit(bad.length ? 1 : 0);
  }
}
