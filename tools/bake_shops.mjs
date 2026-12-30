// Places the businesses of tools/places.json on the map and writes what the game loads: public/city/p_<rx>_<rz>.json.
// Run it after every build of the city (outlines, roads, ground and stations all matter):
//   node tools/bake_shops.mjs        (JOBS=n sets the number of threads)
import { readFileSync, writeFileSync, existsSync, readdirSync, unlinkSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainThread, workerData } from 'node:worker_threads';
import { pool, serve } from './pool.mjs';
import { gzipSync } from 'node:zlib';
import { context, regionFromData, regionsFor, regionKey } from '../src/regions.js';
import { unpackCity, prepareRoads } from '../src/city.worker.js';
import { BOX, QUAD, LOT, DROP, FRONT, WARD, WARD_STYLE } from '../src/shopsite.js';
import { placeShops, TALLY, isCanopy, onCta, hospitalBuildings } from './shops_place.mjs';
import { exitSigns } from './exits_place.mjs';
import { highwaySign } from './highway_place.mjs';
import BRANDS from '../src/brands.json' with { type: 'json' };
import { inRing } from '../src/city.worker.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const city = join(resolve(arg('public', join(root, 'public'))), 'city'); // --public <dir>: another build of the map
const places = JSON.parse(readFileSync(join(root, 'tools/places.json')));

const cache = new Map();
async function region(rx, rz) {
  const key = regionKey(rx, rz);
  let r = cache.get(key);
  if (r === undefined) {
    const file = join(city, `r_${key}.json`);
    r = null;
    if (existsSync(file)) { const d = JSON.parse(readFileSync(file)); r = regionFromData(await unpackCity(d), d[1], rx, rz); }
  } else cache.delete(key);
  cache.set(key, r);
  if (cache.size > 24) cache.delete(cache.keys().next().value);
  return r;
}

const cm = (v) => Math.round(v * 100), angle = (ux, uz) => Math.round(Math.atan2(uz, ux) * 1e6);

function encode(made, x0, z0, colour) {
  const X = (x) => cm(x - x0), Z = (z) => cm(z - z0);
  const out = { l: made.labels, s: [], b: [], r: [], p: [], q: [] };
  const it = made.items;
  for (let o = 0; o < it.length; o += 8) out.s.push(X(it[o]), cm(it[o + 1]), Z(it[o + 2]), Math.round(it[o + 3] * 1e6), cm(it[o + 4]), cm(it[o + 5]), cm(it[o + 6]), it[o + 7]);
  for (const b of made.added) out.b.push(...Array.from(b.ring, (v, i) => (i & 1 ? Z(v) : X(v))), colour([b.r, b.g, b.b]), cm(b.hi));
  for (const r of made.rects) {
    // +1: (vx, vz) is (-uz, ux), else its opposite
    out.r.push(X(r.x), Z(r.z), angle(r.ux, r.uz), r.vx * -r.uz + r.vz * r.ux > 0 ? 1 : -1, cm(r.W), cm(r.D), cm(r.front), 0);
  }
  out.h = made.hsigns.flatMap((s) => [X(s.x), Z(s.z), angle(s.tx, s.tz)]);
  for (let i = 0; i < made.points.length; i += 2) out.p.push(X(made.points[i]), Z(made.points[i + 1]));
  for (const q of made.site) {
    if (q.quad) {
      out.q.push(QUAD);
      for (const [x, z, y] of q.quad) out.q.push(X(x), Z(z), cm(y));
      out.q.push(colour(q.c), q.st);
    } else if (q.lot) {
      out.q.push(LOT, angle(q.along.ux, q.along.uz), ...q.lot.map((v, i) => (i & 1 ? Z(v) : X(v))));
    } else out.q.push(BOX, X(q.x), Z(q.z), cm(q.y0), cm(q.y1), cm(q.hx), cm(q.hz), angle(q.ux, q.uz), colour(q.c), q.st, (q.solid ? 1 : 0) | (q.bottom ? 2 : 0));
  }
  // drive-throughs: label, where to stop for the board and for the window, then the middle of the lane
  out.d = made.drives.map((d) => [d.label, ...[d.board, d.window, ...d.path].flatMap(([x, z]) => [X(x), Z(z)])]);
  for (const k of Object.keys(out)) if (!out[k].length) delete out[k];
  return out;
}

const KIND = new Map(BRANDS.map(([key, , , bg, fg, , kind]) => [key, { kind, bg, fg }]));
const isGas = (key) => key === 'gas' || KIND.get(key)?.kind === 'gas';
// in a building of their own these get the plain front: big stores whatever stands near, the rest only alone on a lot
const BIG = new Set(['homedepot', 'lowes', 'menards', 'target', 'walmart', 'costco', 'samsclub', 'jewel', 'marianos', 'aldi', 'wholefoods', 'traderjoes', 'bestbuy', 'marshalls']);

// every business by 64 m cell, to count the tenants of a footprint
const all = new Map();
for (const [key, list] of Object.entries(places)) {
  const [rx, rz] = key.split('_').map(Number);
  const put = (brand, x, z) => {
    const k = Math.floor(x / 64) * 65536 + Math.floor(z / 64);
    if (!all.has(k)) all.set(k, []);
    all.get(k).push([brand, x, z]);
  };
  for (const [brand, x, z] of list.b) put(brand, rx * 2048 + x, rz * 2048 + z);
  for (const [x, z] of list.s) put('', rx * 2048 + x, rz * 2048 + z);
}
function tenants(ring, own) {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity, n = 0;
  for (let i = 0; i < ring.length; i += 2) { x0 = Math.min(x0, ring[i]); x1 = Math.max(x1, ring[i]); z0 = Math.min(z0, ring[i + 1]); z1 = Math.max(z1, ring[i + 1]); }
  for (let cx = Math.floor(x0 / 64); cx <= Math.floor(x1 / 64); cx++) {
    for (let cz = Math.floor(z0 / 64); cz <= Math.floor(z1 / 64); cz++) {
      for (const [brand, x, z] of all.get(cx * 65536 + cz) ?? []) if (brand !== own && !isGas(brand) && inRing(ring, x, z)) n++;
    }
  }
  return n;
}
const area = (r) => {
  let a = 0;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) a += (r[j] - r[0]) * (r[i + 1] - r[1]) - (r[i] - r[0]) * (r[j + 1] - r[1]);
  return Math.abs(a) / 2;
};
const toRing = (r, x, z) => {
  if (inRing(r, x, z)) return 0;
  let best = Infinity;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    const dx = r[i] - r[j], dz = r[i + 1] - r[j + 1], l2 = dx * dx + dz * dz;
    const s = l2 ? Math.max(0, Math.min(1, ((x - r[j]) * dx + (z - r[j + 1]) * dz) / l2)) : 0;
    best = Math.min(best, Math.hypot(x - r[j] - dx * s, z - r[j + 1] - dz * s));
  }
  return best;
};
// no other building within a few metres (houses aside), and a parking lot at hand
function alone(b, grid) {
  const box = (r) => { let a = Infinity, c = Infinity, d = -Infinity, e = -Infinity; for (let i = 0; i < r.length; i += 2) { a = Math.min(a, r[i]); d = Math.max(d, r[i]); c = Math.min(c, r[i + 1]); e = Math.max(e, r[i + 1]); } return [a, c, d, e]; };
  const [ax, az, bx, bz] = box(b.ring);
  for (const t of grid.tiles) for (const o of t.buildings) {
    if (o === b || o.style === 6 || o.lo > 0.5 || o.hi < 2.5) continue;
    const [ox, oz, px, pz] = box(o.ring);
    if (ox < bx + 6 && px > ax - 6 && oz < bz + 6 && pz > az - 6) return false;
  }
  return true;
}
function hasLot(b, grid) {
  const lots = grid.tiles.flatMap((t) => (t.lots ?? []).map((v) => v[1]));
  const r = b.ring;
  for (let i = 0; i < r.length; i += 2) {
    const j = (i + 2) % r.length, dx = r[j] - r[i], dz = r[j + 1] - r[i + 1], l = Math.hypot(dx, dz) || 1;
    for (const out of [4, 10, 18]) {
      const x = r[i] + dx / 2 + dz / l * out, z = r[i + 1] + dz / 2 - dx / l * out;
      if (lots.some((p) => p.reduce((odd, ring) => odd !== inRing(ring, x, z), false))) return true;
    }
  }
  return false;
}
// the smallest rectangle round an outline, along one of its edges; ux runs along the long side
function rectOf(r) {
  let best = null;
  for (let i = 0; i < r.length; i += 2) {
    const j = (i + 2) % r.length, l = Math.hypot(r[j] - r[i], r[j + 1] - r[i + 1]);
    if (l < 0.5) continue;
    let ux = (r[j] - r[i]) / l, uz = (r[j + 1] - r[i + 1]) / l, a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (let k = 0; k < r.length; k += 2) {
      const a = r[k] * ux + r[k + 1] * uz, b = r[k + 1] * ux - r[k] * uz;
      a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b);
    }
    const size = (a1 - a0) * (b1 - b0);
    if (best && size >= best.size) continue;
    const a = (a0 + a1) / 2, b = (b0 + b1) / 2, c = { size, x: a * ux - b * uz, z: a * uz + b * ux, ux, uz, hx: (a1 - a0) / 2, hz: (b1 - b0) / 2 };
    best = c.hx >= c.hz ? c : { ...c, ux: -uz, uz: ux, hx: c.hz, hz: c.hx };
  }
  return best;
}

// ---- which mapped buildings change: "x,z" of the first corner -> {b, what, ...}
let edits = new Map(), canopies = new Map();
const id = (b) => `${b.ring[0].toFixed(2)},${b.ring[1].toFixed(2)}`;
const where = (p) => `${p.x},${p.z}`;

/** The tiles of one region that have businesses, each with the 3 x 3 grid round it. */
async function* grids(key, list) {
  const [rx, rz] = key.split('_').map(Number);
  const own = new Set([...(list.h ?? []).map((p) => `${p[0] >> 9},${p[1] >> 9}`), ...list.b.map((p) => `${p[1] >> 9},${p[2] >> 9}`), ...list.s.map((p) => `${p[0] >> 9},${p[1] >> 9}`)]);
  for (const at of [...own].sort()) {
    const [i, j] = at.split(',').map(Number), tx = rx * 4 + i, tz = rz * 4 + j, near = new Map();
    for (const [a, b] of regionsFor(tx, tz)) { const r = await region(a, b); if (r) near.set(regionKey(a, b), r); }
    if (near.has(key)) yield { at, i, j, rx, rz, grid: context(near, tx, tz).city };
  }
}

// The work of one region, pass by pass; what a pass needs to know of the ones before comes with the job.
function change(grid) {
  for (const t of grid.tiles) {
    t.buildings = t.buildings.filter((b) => edits.get(id(b))?.what !== DROP);
    for (const b of t.buildings) {
      const e = edits.get(id(b));
      if (e?.what === WARD) { b.style = WARD_STYLE(b.style); b.ward = true; b.apex = 0; }
      else if (e) { b.hi = e.hi; b.apex = 0; b.front = Object.assign([...e.colour], { big: e.big, brand: e.brand }); }
    }
  }
}

const PASS = {
  // the gas stations' mapped canopies
  async canopies(key) {
    const found = [];
    for await (const { i, j, rx, rz, grid } of grids(key, places[key])) {
      for (const [brand, x, z] of places[key].b) {
        if (!isGas(brand) || x >> 9 !== i || z >> 9 !== j) continue;
        const wx = rx * 2048 + x, wz = rz * 2048 + z;
        const slabs = grid.tiles.flatMap((t) => t.buildings).filter((b) => isCanopy(b) && area(b.ring) >= 40 && toRing(b.ring, wx, wz) < 30 && !onCta(b.ring[0], b.ring[1])); // not a station's
        found.push({ at: `${wx},${wz}`, slabs: slabs.map((b) => ({ id: id(b), area: area(b.ring), rect: rectOf(b.ring) })) });
      }
    }
    return found;
  },
  // the hospitals' own buildings
  async wards(key) {
    const found = [], [rx, rz] = key.split('_').map(Number);
    for await (const { i, j, grid } of grids(key, places[key])) {
      for (const [x, z] of places[key].h ?? []) {
        if (x >> 9 !== i || z >> 9 !== j) continue;
        const at = hospitalBuildings(grid, rx * 2048 + x, rz * 2048 + z);
        if (at) for (const b of [at.main, ...at.parts]) found.push(id(b));
      }
    }
    return found;
  },
  // which buildings the brands' signs go on, and which of those are stores by themselves
  async fronts(key) {
    const out = [], [rx, rz] = key.split('_').map(Number);
    for await (const { grid } of grids(key, places[key])) {
      change(grid);
      const hung = [], t = grid.tiles[4];
      placeShops(t, grid, prepareRoads(grid), places[key], rx * 2048, rz * 2048, { hung, canopy: (p) => canopies.get(where(p)) });
      for (const { b, key: brand } of hung) {
        const k = KIND.get(brand), h = b.hi - b.lo, a = area(b.ring);
        if (!k || k.kind === 'gas' || k.kind === 'mail' || b.lo > 0.5 || b.style === 6) continue;
        const big = BIG.has(brand) && a >= 700, left = (why) => out.push({ id: id(b), left: why });
        // a taller mixed building keeps its front: the brand is only its ground floor
        if (h > (big ? 13 : 9.5)) { left(`front: ${brand} left, taller building`); continue; }
        if (tenants(b.ring, brand) > (big ? 2 : 0)) { left('front: left, other tenants'); continue; }
        if (!big && !(a >= 60 && a <= 2500 && alone(b, grid) && hasLot(b, grid))) { left('front: left, not alone on a lot'); continue; }
        const rgb = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
        let colour = rgb(k.bg);
        if (colour[0] + colour[1] + colour[2] > 600) colour = rgb(k.fg);
        out.push({ id: id(b), what: FRONT, hi: big ? Math.max(6.5, Math.min(9, h)) : Math.max(4.4, Math.min(4.8, h)), colour, big, brand, x: b.ring[0], z: b.ring[1], area: Math.round(a) });
      }
    }
    return out;
  },
  // everything placed on the changed map; with each tile, the changed buildings of the grid round it and who owns them
  async place(key) {
    TALLY.on = {};
    TALLY.hospitals = [];
    TALLY.where = [];
    const out = [], [rx, rz] = key.split('_').map(Number);
    for await (const { at, grid } of grids(key, places[key])) {
      const changed = [];
      for (const o of grid.tiles) {
        for (const b of o.buildings) if (edits.has(id(b))) changed.push({ id: id(b), x0: o.x0, z0: o.z0, x: b.ring[0], z: b.ring[1] });
      }
      change(grid);
      const t = grid.tiles[4];
      const made = placeShops(t, grid, prepareRoads(grid), places[key], rx * 2048, rz * 2048, { canopy: (p) => canopies.get(where(p)) });
      out.push({ at, x0: t.x0, z0: t.z0, changed, made });
    }
    return { tiles: out, tally: TALLY.on, hospitals: TALLY.hospitals, where: TALLY.where };
  },
};

if (!isMainThread) {
  serve(({ pass, key, know }) => {
    if (know) { edits = new Map(know.edits); canopies = new Map(know.canopies); }
    return PASS[pass](key);
  });
} else {
  const t0 = Date.now(), keys = Object.keys(places), threads = pool(new URL(import.meta.url), {});
  // every job carries what is known so far: cheap, a few hundred entries
  const run = (pass) => threads.map(keys.map((key) => ({ pass, key, know: { edits: [...edits], canopies: [...canopies] } })));
  const stats = {};
  const count = (k) => { stats[k] = (stats[k] ?? 0) + 1; };

  for (const found of await run('canopies')) {
    for (const { at, slabs } of found) {
      count('gas stations');
      const free = slabs.filter((s) => !edits.has(s.id)); // the first station to claim a slab has it
      if (!free.length) continue;
      count('gas stations with a mapped canopy');
      for (const s of free) edits.set(s.id, { what: DROP });
      canopies.set(at, free.reduce((a, b) => (b.area > a.area ? b : a)).rect);
    }
  }
  for (const list of await run('wards')) for (const w of list) if (!edits.has(w)) edits.set(w, { what: WARD });
  for (const list of await run('fronts')) {
    for (const e of list) {
      if (edits.has(e.id)) continue;
      if (e.left) { count(e.left); continue; }
      edits.set(e.id, e);
      count(e.big ? 'front: big store' : 'front: freestanding');
    }
  }
  const fronts = [...edits.values()].filter((e) => e.what === FRONT);
  const placed = await run('place');
  await threads.close();

  const out = new Map(); // region key -> {colours, ids, T}
  const file = (key) => {
    let f = out.get(key);
    if (!f) out.set(key, f = { colours: [], ids: new Map(), T: {} });
    return f;
  };
  const colourIn = (f) => (c) => {
    const k = c.join();
    if (!f.ids.has(k)) { f.ids.set(k, f.colours.length); f.colours.push([...c]); }
    return f.ids.get(k);
  };
  const owned = new Set();
  let bytes = 0, gzipped = 0, files = 0, tiles = 0;
  for (const [n, { tiles: list, tally }] of placed.entries()) {
    const key = keys[n];
    for (const [k, v] of Object.entries(tally)) stats[k] = (stats[k] ?? 0) + v;
    for (const { at, x0, z0, changed, made } of list) {
      // which tile owns each changed building
      for (const c of changed) {
        if (owned.has(c.id)) continue;
        owned.add(c.id);
        const e = edits.get(c.id), tx = Math.floor(c.x0 / 512), tz = Math.floor(c.z0 / 512), f = file(regionKey(tx >> 2, tz >> 2));
        const tile = (f.T[`${tx & 3},${tz & 3}`] ??= {});
        (tile.f ??= []).push(cm(c.x - c.x0), cm(c.z - c.z0), e.what, e.what === FRONT ? colourIn(f)(e.colour) : 0, e.what === FRONT ? cm(e.hi) : 0);
      }
      if (!made) continue;
      const f = file(key);
      Object.assign(f.T[at] ??= {}, encode(made, x0, z0, colourIn(f)));
      tiles++;
    }
  }
  // green exit signs: x, z, way of travel, height (cm), then the words of its boards
  const exits = JSON.parse(readFileSync(join(root, 'tools/exits.json'))), standingSigns = [];
  for (const exit of exits.sort((a, b) => a.x - b.x || a.z - b.z)) {
    const near = new Map(), tx = Math.floor(exit.x / 512), tz = Math.floor(exit.z / 512);
    for (const du of [-1, 0, 1]) {
      for (const dv of [-1, 0, 1]) for (const [a, b] of regionsFor(tx + du, tz + dv)) { const r = await region(a, b); if (r) near.set(regionKey(a, b), r); }
    }
    const cities = new Map(), cityAt = (x, z) => {
      const i = Math.floor(x / 512), j = Math.floor(z / 512), k = `${i},${j}`;
      if (!cities.has(k)) cities.set(k, context(near, i, j).city);
      return cities.get(k);
    };
    const signs = near.size ? exitSigns(cityAt(exit.x, exit.z), exit, cityAt) : [];
    count(`exit: ${signs.length} of 2 signs`);
    for (const s of signs) {
      // never two boards on one spot (two ramps off one gore)
      if (standingSigns.some((o) => Math.hypot(o.x - s.x, o.z - s.z) < 8 && o.tx * s.tx + o.tz * s.tz > 0.3)) { count('exit: on top of another'); continue; }
      standingSigns.push({ x: s.x, z: s.z, tx: s.tx, tz: s.tz, gap: 25 });
      const i = Math.floor(s.x / 512), j = Math.floor(s.z / 512), f = file(regionKey(i >> 2, j >> 2));
      const tile = (f.T[`${i & 3},${j & 3}`] ??= {});
      (tile.x ??= []).push([cm(s.x - i * 512), cm(s.z - j * 512), angle(s.tx, s.tz), cm(s.y), s.side, ...s.lines]);
    }
  }
  // everything else on the expressways: a post [x, z, way, height, rows] or a gantry [.., legs, panels], cm
  const ways = JSON.parse(readFileSync(join(root, 'tools/highway.json')));
  const up = standingSigns;
  const order = ['guide', 'board', 'entrance', 'wrong', 'express', 'marker', 'merge', 'curve', 'speed', 'name'];
  ways.sort((a, b) => order.indexOf(a.k) - order.indexOf(b.k) || a.x - b.x || a.z - b.z);
  const taken = (x, z, tx, tz) => up.some((o) => Math.abs(o.x - x) < o.gap && Math.abs(o.z - z) < o.gap && Math.hypot(o.x - x, o.z - z) < o.gap && o.tx * tx + o.tz * tz > 0.3);
  const mapped = new Set(JSON.parse(readFileSync(join(city, 'index.json'))).regions.map(([a, b]) => regionKey(a, b)));
  const rows = (list) => list.map(([h, cells]) => [cm(h), cells.map(([w, st, text]) => [cm(w), st, text])]);
  for (const way of ways) {
    const near = new Map(), tx = Math.floor(way.x / 512), tz = Math.floor(way.z / 512);
    for (const [a, b] of regionsFor(tx, tz)) { const r = await region(a, b); if (r) near.set(regionKey(a, b), r); }
    const s = near.size ? highwaySign(context(near, tx, tz).city, way, taken) : null;
    count(`${way.k}: ${s ? 'placed' : 'no room'}`);
    if (!s) continue;
    up.push({ x: s.x, z: s.z, tx: s.tx, tz: s.tz, gap: s.panels ? 60 : way.k === 'wrong' || way.k === 'entrance' ? 40 : 18 });
    const i = Math.floor(s.x / 512), j = Math.floor(s.z / 512);
    if (!mapped.has(regionKey(i >> 2, j >> 2))) continue;
    const f = file(regionKey(i >> 2, j >> 2));
    const tile = (f.T[`${i & 3},${j & 3}`] ??= {});
    const head = [cm(s.x - i * 512), cm(s.z - j * 512), angle(s.tx, s.tz), cm(s.y)];
    (tile.w ??= []).push(s.panels ? [...head, s.legs.map(cm), s.panels.map(([off, r]) => [cm(off), rows(r)])] : [...head, rows(s.rows), ...(s.shift ? [cm(s.shift)] : [])]);
  }
  for (const old of readdirSync(city)) if (/^p_-?\d+_-?\d+\.json$/.test(old)) unlinkSync(join(city, old));
  // a file for every region of the map, empty where there is nothing: the game asks for each as it comes near
  for (const [rx, rz] of JSON.parse(readFileSync(join(city, 'index.json'))).regions) {
    const key = regionKey(rx, rz);
    if (!Object.keys(out.get(key)?.T ?? {}).length) writeFileSync(join(city, `p_${key}.json`), '{"T":{}}');
  }
  for (const [key, f] of out) {
    if (!Object.keys(f.T).length) continue;
    const text = JSON.stringify({ c: f.colours, T: f.T });
    writeFileSync(join(city, `p_${key}.json`), text);
    files++;
    bytes += text.length;
    gzipped += gzipSync(text, { level: 9 }).length;
  }
  console.log(JSON.stringify(stats));
  const where = placed.flatMap((p) => p.where);
  console.log(`businesses placed: ${where.length}, of them across a street from the mapped point: ${where.filter((w) => w.across).length}`);
  if (process.argv.includes('--where')) writeFileSync(arg('where'), JSON.stringify(where));
  console.log(`${files} regions, ${tiles} tiles, ${(bytes / 1e6).toFixed(2)} MB (${(gzipped / 1e6).toFixed(2)} MB gzipped), ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  if (process.argv.includes('--hospitals')) writeFileSync(arg('hospitals'), JSON.stringify(placed.flatMap((p) => p.hospitals)));
  if (process.argv.includes('--list')) writeFileSync(arg('list'), JSON.stringify(fronts.map(({ brand, big, hi, x, z, area }) => ({ brand, big, hi, x, z, area }))));
}
