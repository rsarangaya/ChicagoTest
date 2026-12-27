// Where the businesses stand in one tile: run at map build time by tools/bake_shops.mjs, never by the game.
// Signs go on the street side of the mapped building; where there is none, a plain building with a lot is fitted into
// free land; gas stations get a forecourt, canopy, pumps and price sign. Nothing here is put into a road, a building,
// a park or a station.
import { S, inRing, insideOf, parkland, surroundings } from '../src/city.worker.js';
import { deckModel } from '../src/decks.js';
import BRANDS from '../src/brands.json' with { type: 'json' };
import { STATIONS, LINES } from '../src/cta.js';
import { TWO_LINES } from '../src/shopsite.js';

const BRAND = new Map(BRANDS.map(([key, name, sub, bg, fg, , kind]) => [key, { name, sub, bg, fg, kind }]));
const HOUSE = 6, WALK_Y = 0.12, DECK = WALK_Y + 0.02;
const BIG_BOX = new Set(['homedepot', 'lowes', 'menards', 'target', 'walmart', 'costco', 'samsclub']);
const SUPERMARKET = new Set(['jewel', 'marianos', 'aldi', 'wholefoods', 'traderjoes', 'bestbuy', 'marshalls']);
const FLOOR = [3.6, 3.5, 3.9, 3.7, 3.4, 3.7, 3.0, 4.5]; // as in city.worker.js
const KERB = 3.2; // m of pavement between the kerb and a forecourt or lot
const SHOPS_PER_TILE = 260, CELL = 16; // as in surroundings
const ASPHALT = [74, 72, 70], WHITE = [226, 226, 222];
const rgb = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));

// what the CTA puts on the ground, which is not in the map's buildings: station houses, stairs, entrances, what
// stands under the platforms, and track that is not in a tunnel or high on its structure. Flat ax, az, bx, bz, reach.
const CTA = (() => {
  const cells = new Map();
  const add = (ax, az, bx, bz, reach) => {
    for (let cx = Math.floor((Math.min(ax, bx) - reach) / 64); cx <= Math.floor((Math.max(ax, bx) + reach) / 64); cx++) {
      for (let cz = Math.floor((Math.min(az, bz) - reach) / 64); cz <= Math.floor((Math.max(az, bz) + reach) / 64); cz++) {
        const k = cx * 65536 + cz;
        if (!cells.has(k)) cells.set(k, []);
        cells.get(k).push(ax, az, bx, bz, reach);
      }
    }
  };
  for (const st of STATIONS) {
    for (const h of st.houses) {
      if (h.ring) for (let i = 0, n = h.ring.length; i < n; i += 2) add(h.ring[i], h.ring[i + 1], h.ring[(i + 2) % n], h.ring[(i + 3) % n], 3);
      add(h.x, h.z, h.x, h.z, Math.hypot(h.w ?? 6, h.d ?? 6) / 2 + 2);
    }
    for (const f of st.stairs) add(f.x, f.z, f.x, f.z, 4.5);
    if (st.entrance) add(st.entrance.x, st.entrance.z, st.entrance.x, st.entrance.z, 3.5);
    for (const pl of st.platforms) {
      for (const f of pl.flights ?? []) add(f[0], f[1], f[2], f[3], f[4] / 2 + 1.5);
      for (let i = 0; pl.axis && i + 3 < pl.axis.length; i += 2) add(pl.axis[i], pl.axis[i + 1], pl.axis[i + 2], pl.axis[i + 3], pl.w / 2 + 1.5);
    }
  }
  for (const l of LINES) {
    let at = 0;
    for (let i = 0; i + 3 < l.pts.length; i += 2) {
      const len = Math.hypot(l.pts[i + 2] - l.pts[i], l.pts[i + 3] - l.pts[i + 1]), mid = at + len / 2;
      at += len;
      if (l.y[i / 2] < 4.5 && !l.tunnel.some(([a, b]) => mid > a && mid < b)) add(l.pts[i], l.pts[i + 1], l.pts[i + 2], l.pts[i + 3], 4);
    }
  }
  return cells;
})();
export function onCta(x, z) {
  const c = CTA.get(Math.floor(x / 64) * 65536 + Math.floor(z / 64));
  for (let o = 0; c && o < c.length; o += 5) {
    const dx = c[o + 2] - c[o], dz = c[o + 3] - c[o + 1], l2 = dx * dx + dz * dz;
    const s = l2 ? Math.max(0, Math.min(1, ((x - c[o]) * dx + (z - c[o + 1]) * dz) / l2)) : 0;
    if (Math.hypot(x - c[o] - dx * s, z - c[o + 1] - dz * s) < c[o + 4]) return true;
  }
  return false;
}

// the buildings of a hospital: the biggest at the given point (or the nearest to it) and what stands on or in it
export function hospitalBuildings(city, x, z) {
  const all = city.tiles.flatMap((o) => o.buildings).filter((b) => b.hi - b.lo >= 2.5);
  const size = (b) => { const [ax, az, bx, bz] = bounds(b.ring); return (bx - ax) * (bz - az); };
  const ground = all.filter((b) => b.lo <= 0.5 && size(b) >= 250);
  const at = ground.filter((b) => distance(b.ring, x, z) < 25);
  const pool = at.length ? at : ground.filter((b) => distance(b.ring, x, z) < 90);
  const score = (b) => size(b) * Math.min(b.hi, 60) / (1 + distance(b.ring, x, z) / 15);
  const main = pool.sort((a, b) => score(b) - score(a))[0];
  if (!main) return null;
  const centre = (r) => { const [ax, az, bx, bz] = bounds(r); return [(ax + bx) / 2, (az + bz) / 2]; };
  const parts = all.filter((b) => b !== main && (inRing(main.ring, ...centre(b.ring)) || inRing(b.ring, ...centre(main.ring))));
  return { main, parts };
}

export const TALLY = { on: null }; // audits set .on = {} to count what became of the places

function bounds(ring) {
  let ax = Infinity, az = Infinity, bx = -Infinity, bz = -Infinity;
  for (let i = 0; i < ring.length; i += 2) {
    ax = Math.min(ax, ring[i]); bx = Math.max(bx, ring[i]); az = Math.min(az, ring[i + 1]); bz = Math.max(bz, ring[i + 1]);
  }
  return [ax, az, bx, bz];
}
function nearest(ring, x, z) {
  let best = Infinity, out = [x, z];
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const ax = ring[j], az = ring[j + 1], dx = ring[i] - ax, dz = ring[i + 1] - az, l2 = dx * dx + dz * dz;
    const t = l2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
    const d = (x - ax - dx * t) ** 2 + (z - az - dz * t) ** 2;
    if (d < best) { best = d; out = [ax + dx * t, az + dz * t]; }
  }
  return out;
}
function distance(ring, x, z) {
  if (inRing(ring, x, z)) return 0;
  let best = Infinity;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const ax = ring[j], az = ring[j + 1], dx = ring[i] - ax, dz = ring[i + 1] - az, l2 = dx * dx + dz * dz;
    const t = l2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
    best = Math.min(best, (x - ax - dx * t) ** 2 + (z - az - dz * t) ** 2);
  }
  return Math.sqrt(best);
}

// MAP builds a mapped canopy as a thin grey slab overhead (tools/region.py)
export const isCanopy = (b) => b.style === 0 && b.lo >= 2.2 && b.hi - b.lo <= 0.75 && b.r === 138 && b.g === 140 && b.b === 142;

/**
 * opts: canopy(p) -> the mapped canopy of the gas station at place p, as {x, z, ux, uz, hx, hz} with ux along its long side;
 * hung, if given, collects {b, key} for every brand sign put on a mapped building.
 * t: the tile, city: the 3 x 3 context, roads: prepareRoads(city),
 * places: the region's {b, s} or null, (rox, roz): the region's corner.
 * Returns {items: x, y, z, yaw, width, height, depth, label per sign, labels: [brand, text], rects: forecourts and
 * lots, points: flat x, z of posts, added: buildings, site: shapes to draw} or null.
 */
export function placeShops(t, city, roads, places, rox, roz, opts = {}) {
  if (!places) return null;
  const own = (x, z) => x >= t.x0 && x < t.x1 && z >= t.z0 && z < t.z1;
  const brands = [], shops = [];
  for (const [key, x, z] of places.b) if (own(x + rox, z + roz)) brands.push({ key, x: x + rox, z: z + roz });
  for (const [x, z, name] of places.s) if (own(x + rox, z + roz)) shops.push({ key: '', name, x: x + rox, z: z + roz });
  const hospitals = [];
  for (const [x, z, name, ex, ez, signed, emergency] of places.h ?? []) {
    if (own(x + rox, z + roz)) hospitals.push({ name, x: x + rox, z: z + roz, er: ex === null ? null : [ex + rox, ez + roz], signed, emergency });
  }
  if (!brands.length && !shops.length && !hospitals.length) return null;
  const count = (k) => { if (TALLY.on) TALLY.on[k] = (TALLY.on[k] || 0) + 1; };

  // a raised road's footprint is no free land either: the ground under it reads as pavement
  const mapped = surroundings(t, city), decks = deckModel(city);
  const around = decks ? { ...mapped, road: (x, z) => mapped.road(x, z) || decks.blocks(x, z, Infinity, 0.5) } : mapped;
  let park = null, ground = null, green = null; // only worked out when something has to be built
  const items = [], labels = [], ids = new Map(), points = [], site = [], added = [], rects = [];
  const label = (key, text) => {
    const k = `${key}|${text}`;
    let i = ids.get(k);
    if (i === undefined) { ids.set(k, i = labels.length); labels.push([key, text]); }
    return i;
  };
  const sign = (x, y, z, yaw, w, h, d, l) => items.push(x, y, z, yaw, w, h, d, l);

  // ---- buildings at hand, from the 16 m cells the tile already has (surroundings)
  const stands = (b) => b.lo <= 0.5 && b.hi - b.lo >= 2.5;
  const buildingAt = (x, z, reach, houses, p = { x, z }) => {
    let best = null, d = reach;
    for (let cx = Math.floor((x - reach) / CELL); cx <= Math.floor((x + reach) / CELL); cx++) {
      for (let cz = Math.floor((z - reach) / CELL); cz <= Math.floor((z + reach) / CELL); cz++) {
        for (const b of around.at((cx + 0.5) * CELL, (cz + 0.5) * CELL)) {
          if (b === best || (!houses && b.style === HOUSE) || !stands(b)) continue;
          // not nearer than its first corner less the reach of a long wall: cheap to rule out
          if (Math.abs(b.ring[0] - x) > d + 90 || Math.abs(b.ring[1] - z) > d + 90) continue;
          const at = distance(b.ring, x, z);
          if (at < d && !(at && across(p, ...nearest(b.ring, x, z)))) { d = at; best = b; }
        }
      }
    }
    return best;
  };
  // the biggest footprint at hand: a big-box store is not the hut beside it
  const largestAt = (x, z, reach) => {
    let best = null, most = 600;
    for (let cx = Math.floor((x - reach) / CELL); cx <= Math.floor((x + reach) / CELL); cx++) {
      for (let cz = Math.floor((z - reach) / CELL); cz <= Math.floor((z + reach) / CELL); cz++) {
        for (const b of around.at((cx + 0.5) * CELL, (cz + 0.5) * CELL)) {
          if (b === best || b.style === HOUSE || !stands(b) || distance(b.ring, x, z) > reach) continue;
          if (distance(b.ring, x, z) && across({ x, z }, ...nearest(b.ring, x, z))) continue;
          const [ax, az, bx, bz] = bounds(b.ring), area = (bx - ax) * (bz - az);
          if (area > most) { most = area; best = b; }
        }
      }
    }
    return best;
  };
  // no neighbour within a few metres: not a shop in a row
  const alone = (b) => {
    const [ax, az, bx, bz] = bounds(b.ring);
    if ((bx - ax) * (bz - az) > 2500) return false;
    for (let cx = Math.floor((ax - 6) / CELL); cx <= Math.floor((bx + 6) / CELL); cx++) {
      for (let cz = Math.floor((az - 6) / CELL); cz <= Math.floor((bz + 6) / CELL); cz++) {
        for (const o of around.at((cx + 0.5) * CELL, (cz + 0.5) * CELL)) {
          if (o === b || o.style === HOUSE || !stands(o)) continue;
          const [ox, oz, px, pz] = bounds(o.ring);
          if (ox < bx + 6 && px > ax - 6 && oz < bz + 6 && pz > az - 6) return false;
        }
      }
    }
    return true;
  };

  // ---- streets
  const segs = new Map();
  for (const e of city.graph.edges) {
    if (!e || e.cls < 2) continue;
    const p = e.pts;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1], l = Math.hypot(dx, dz);
      if (l < 3) continue;
      if (Math.max(p[i], p[i + 2]) < t.x0 - 90 || Math.min(p[i], p[i + 2]) > t.x1 + 90 || Math.max(p[i + 1], p[i + 3]) < t.z0 - 90 || Math.min(p[i + 1], p[i + 3]) > t.z1 + 90) continue;
      const g = { ax: p[i], az: p[i + 1], ux: dx / l, uz: dz / l, l, half: e.w / 2 };
      // by 64 m cell: every cell within reach of the box round the segment
      for (let cx = Math.floor(Math.min(p[i], p[i + 2]) / 64); cx <= Math.floor(Math.max(p[i], p[i + 2]) / 64); cx++) {
        for (let cz = Math.floor(Math.min(p[i + 1], p[i + 3]) / 64); cz <= Math.floor(Math.max(p[i + 1], p[i + 3]) / 64); cz++) {
          const k = cx * 65536 + cz;
          let list = segs.get(k);
          if (!list) segs.set(k, list = []);
          list.push(g);
        }
      }
    }
  }
  // does a street's centre line run between the mapped point p and (x, z)? A point mapped on the roadway itself
  // says nothing about the side.
  const across = (p, x, z) => {
    const dx = x - p.x, dz = z - p.z;
    for (let cx = Math.floor(Math.min(p.x, x) / 64); cx <= Math.floor(Math.max(p.x, x) / 64); cx++) {
      for (let cz = Math.floor(Math.min(p.z, z) / 64); cz <= Math.floor(Math.max(p.z, z) / 64); cz++) {
        for (const g of segs.get(cx * 65536 + cz) ?? []) {
          const at = dx * g.uz - dz * g.ux;
          if (!at) continue;
          const s = ((g.ax - p.x) * g.uz - (g.az - p.z) * g.ux) / at, u = ((g.ax - p.x) * dz - (g.az - p.z) * dx) / at;
          if (s < 0 || s > 1 || u < -0.5 || u > g.l + 0.5) continue;
          if (Math.abs((p.x - g.ax) * g.uz - (p.z - g.az) * g.ux) > 2) return true;
        }
      }
    }
    return false;
  };
  const placed = (p, x, z) => { if (TALLY.where) TALLY.where.push({ key: p.key, name: p.name ?? '', x: p.x, z: p.z, sx: x, sz: z, across: across(p, x, z) }); };
  const streets = (x, z, reach, n) => {
    const out = [], seen = new Set();
    for (let cx = Math.floor((x - reach) / 64); cx <= Math.floor((x + reach) / 64); cx++) {
      for (let cz = Math.floor((z - reach) / 64); cz <= Math.floor((z + reach) / 64); cz++) {
        for (const g of segs.get(cx * 65536 + cz) ?? []) {
          if (seen.has(g)) continue;
          seen.add(g);
          const s = Math.max(0, Math.min(g.l, (x - g.ax) * g.ux + (z - g.az) * g.uz));
          const d = Math.hypot(x - g.ax - g.ux * s, z - g.az - g.uz * s);
          if (d < reach) out.push({ g, s, d });
        }
      }
    }
    return out.sort((a, b) => a.d - b.d).slice(0, n);
  };

  // ---- free land: a W x D rectangle along a street, on the side of (x, z)
  const inRect = (r, x, z, m = 0) => {
    const dx = x - r.x, dz = z - r.z, a = dx * r.ux + dz * r.uz, b = dx * r.vx + dz * r.vz;
    return Math.abs(a) < r.W / 2 + m && b > -r.front - m && b < r.D + m;
  };
  const seenSpot = new Map(); // metre -> may be built on, before any rectangle of ours
  const bare = (x, z) => {
    const k = Math.round(x) * 65536 + Math.round(z);
    let v = seenSpot.get(k);
    if (v === undefined) {
      seenSpot.set(k, v = own(x, z) && ground(x, z) && !around.road(x, z) && !park(x, z) && !green(x, z) && !onCta(x, z)
        && around.clear(x, z) > 0.8 && !around.filled(x, z, 1, null) && !around.deck(x, z, 1));
    }
    return v;
  };
  const open = (x, z) => bare(x, z) && !rects.some((r) => inRect(r, x, z, 0.5));
  const free = (r) => {
    const at = (a, b) => open(r.x + r.ux * a + r.vx * b, r.z + r.uz * a + r.vz * b);
    for (const a of [-0.5, 0, 0.5]) for (const b of [0, 0.5, 1]) if (!at(a * r.W, b * r.D)) return false;
    for (let a = -r.W / 2; a <= r.W / 2 + 0.01; a += r.W / Math.ceil(r.W / 2)) {
      for (let b = 0; b <= r.D + 0.01; b += r.D / Math.ceil(r.D / 2)) if (!at(a, b)) return false;
      // the pavement in front, for the driveways
      for (let b = -r.front + 0.4; b < 0; b += 1.6) {
        const x = r.x + r.ux * a + r.vx * b, z = r.z + r.uz * a + r.vz * b;
        if (around.road(x, z) || around.filled(x, z, 1, null) || onCta(x, z)) return false;
      }
    }
    for (let i = 0; i < roads.posts.length; i += 4) if (inRect(r, roads.posts[i], roads.posts[i + 1], 0.5)) return false;
    return true;
  };
  const likely = (r) => {
    const at = (a, b) => open(r.x + r.ux * a + r.vx * b, r.z + r.uz * a + r.vz * b);
    return at(0, r.D / 2) && at(-r.W / 2, r.D) && at(r.W / 2, r.D);
  };
  // gas stations are few and need the room: they look further (more streets, set back further)
  const fit = (x, z, sizes, reach, gas = false) => {
    park ??= parkland(t, city);
    green ??= insideOf((t.zones ?? []).map((v) => v[1]), t.z0, t.z1); // parks, woods, cemeteries (tools/parks.py)
    ground ??= insideOf([...t.layers[1], ...t.layers[2], ...(t.lots ?? []).map((l) => l[1])], t.z0, t.z1);
    const near = streets(x, z, gas ? 70 : 55, gas ? 9 : 4);
    for (const [W, D] of sizes) {
      for (const { g, s } of near) {
        const side = (x - g.ax) * -g.uz + (z - g.az) * g.ux >= 0 ? 1 : -1;
        const vx = -g.uz * side, vz = g.ux * side;
        // against the pavement, else set back behind whatever stands along it
        for (const back of gas ? [0, 6, 12, 18] : [0, 8]) {
          for (const k of gas ? [0, 6, -6, 12, -12, 20, -20, 30, -30] : [0, 7, -7, 15, -15]) {
            const a = s + k, out = g.half + KERB + back;
            const r = { x: g.ax + g.ux * a + vx * out, z: g.az + g.uz * a + vz * out, ux: g.ux, uz: g.uz, vx, vz, W, D, front: KERB + back };
            const cx = r.x + vx * D / 2, cz = r.z + vz * D / 2;
            if (Math.hypot(cx - x, cz - z) <= reach && !across({ x, z }, cx, cz) && likely(r) && free(r)) return r;
          }
        }
      }
    }
    return null;
  };
  // local (along the street, away from it) -> world
  const P = (r, a, b) => [r.x + r.ux * a + r.vx * b, r.z + r.uz * a + r.vz * b];
  const box = (r, a, b, y0, y1, ha, hb, c, solid = false, bottom = false, st = S.plain) => {
    const [x, z] = P(r, a, b);
    site.push({ x, z, y0, y1, hx: ha, hz: hb, ux: r.ux, uz: r.uz, c, st, solid, bottom });
  };
  const quad = (r, a0, b0, a1, b1, y0, y1, c, st) => site.push({
    quad: [[...P(r, a0, b0), y0], [...P(r, a1, b0), y0], [...P(r, a1, b1), y1], [...P(r, a0, b1), y1]], c, st, along: r });
  const claim = (r) => rects.push(r);
  const building = (r, a0, b0, a1, b1, c) => {
    const ring = Float32Array.from([P(r, a0, b0), P(r, a1, b0), P(r, a1, b1), P(r, a0, b1)].flat());
    // outlines run one way round in the map data: walls face outward
    const turn = (ring[2] - ring[0]) * (ring[5] - ring[1]) - (ring[3] - ring[1]) * (ring[4] - ring[0]);
    if (turn < 0) { [ring[2], ring[6]] = [ring[6], ring[2]]; [ring[3], ring[7]] = [ring[7], ring[3]]; }
    const b = { lo: 0, hi: 3.9, apex: 0, r: c[0], g: c[1], b: c[2], style: 1, ring };
    added.push(b);
    around.add(b);
    return b;
  };
  // a driveway across the pavement and down the kerb
  const driveway = (r, a, half) => {
    quad(r, a - half, -r.front, a + half, 0, DECK, DECK, ASPHALT, S.asphalt);
    quad(r, a - half, -r.front - 0.8, a + half, -r.front, 0.012, DECK, ASPHALT, S.asphalt);
  };
  const pole = (x, z, yaw, key, height) => {
    if ([-0.2, 0, 0.2].some((i) => [-0.2, 0, 0.2].some((j) => around.road(x + i, z + j) || around.filled(x + i, z + j, 1, null))) || onCta(x, z)) return false;
    const ux = Math.cos(yaw), uz = -Math.sin(yaw);
    site.push({ x, z, y0: 0, y1: height - 0.7, hx: 0.14, hz: 0.14, ux, uz, c: [110, 112, 116], st: S.metal, solid: true });
    sign(x, height, z, yaw, 3.0, 1.4, 0.3, label(key, ''));
    points.push(x, z);
    return true;
  };

  // ---- a sign on the wall of b that faces the street, beside what already hangs there
  const hung = new Map(), doors = new Set(); // plain fronts that have their glass
  let lots = null; // parking lots of this tile and its neighbours
  const onWall = (b, p, key, text) => {
    // a plain front is its own store's; others hang there only from inside it, as small signs
    const own = !!b.front && b.front.brand === key;
    if (b.front && !own && !inRing(b.ring, p.x, p.z)) return null;
    const info = BRAND.get(key), front = b.front;
    // big boxes and supermarkets; a drugstore only when it is a building of its own
    const store = front ? own && front.big : b.hi - b.lo >= 3.6 && (BIG_BOX.has(key) || SUPERMARKET.has(key) || ((key === 'walgreens' || key === 'cvs') && alone(b)));
    const r = b.ring, n = r.length / 2;
    const near = streets(p.x, p.z, 60, 4);
    const toStreet = (x, z) => {
      let best = 90;
      for (const { g } of near) {
        const s = Math.max(0, Math.min(g.l, (x - g.ax) * g.ux + (z - g.az) * g.uz));
        best = Math.min(best, Math.hypot(x - g.ax - g.ux * s, z - g.az - g.uz * s) - g.half);
      }
      return best;
    };
    const walls = [];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, ax = r[i * 2], az = r[i * 2 + 1], dx = r[j * 2] - ax, dz = r[j * 2 + 1] - az, l = Math.hypot(dx, dz);
      if (l < 2.6) continue;
      const ux = dx / l, uz = dz / l, ox = uz, oz = -ux, mx = ax + dx / 2, mz = az + dz / 2;
      const along = Math.max(0, Math.min(l, (p.x - ax) * ux + (p.z - az) * uz));
      // a big store's front: a long wall that looks onto its parking lot or the street, with nothing right before it
      const big = store && l >= 18;
      let score = Math.hypot(ax + ux * along - p.x, az + uz * along - p.z) * 0.6 + toStreet(mx + ox * 3, mz + oz * 3) * 1.5 - Math.min(l, 12) * 0.3;
      if (big) {
        lots ??= insideOf(city.tiles.flatMap((o) => (o.lots ?? []).map((v) => v[1])), t.z0 - 100, t.z1 + 100);
        const onLot = [6, 14].some((out) => lots(mx + ox * out, mz + oz * out));
        const shut = around.filled(mx + ox * 2.5, mz + oz * 2.5, 2, b) || around.filled(mx + ox * 6, mz + oz * 6, 2, b);
        score = score * 0.4 - Math.min(l, 80) * 0.5 - (onLot ? 30 : 0) + (shut ? 60 : 0);
      }
      walls.push({ i, ax, az, ux, uz, ox, oz, l, along: big ? l / 2 : along, big, score });
    }
    walls.sort((a, c) => a.score - c.score);
    const floors = Math.max(1, Math.round((b.hi - b.lo) / FLOOR[b.style])), storey = (b.hi - b.lo) / floors;
    for (const wall of walls) {
      let taken = hung.get(b);
      if (!taken) hung.set(b, taken = []);
      // brands grow with the wall: up to 9 x 1.6 m across the front of a big store
      const w = wall.big ? Math.max(5, Math.min(9, wall.l * 0.3)) : Math.min(info ? 5 : 3.6, wall.l - 0.3);
      const h = wall.big ? Math.min(1.6, w / 5.6, (b.hi - b.lo) * 0.3) : info ? 0.72 : 0.56;
      for (const k of [0, 1, -1, 2, -2, 3, -3, 4, -4]) {
        const at = Math.max(w / 2 + 0.1, Math.min(wall.l - w / 2 - 0.1, wall.along + k * (w + 0.3)));
        if (taken.some((q) => q.i === wall.i && Math.abs(q.at - at) < (q.w + w) / 2 + 0.1)) continue;
        const x = wall.ax + wall.ux * at + wall.ox * 0.09, z = wall.az + wall.uz * at + wall.oz * 0.09;
        const qx = x + wall.ox * 0.4, qz = z + wall.oz * 0.4;
        if (around.road(x, z) || around.road(qx, qz) || around.filled(qx, qz, 2.7, b) || added.some((o) => o !== b && inRing(o.ring, qx, qz))) continue;
        if (across(p, x, z)) continue;
        taken.push({ i: wall.i, at, w });
        // over the shop windows where the wall has them (materials.js), else at head height
        // a big store's name stands high, over its entrance
        // on a plain front (building(), city.worker.js) the name stands on the brand's band under the parapet
        const y = wall.big ? Math.max(Math.min(b.hi - h / 2 - 0.3, 6.5), Math.min(3.5 + h / 2, b.hi - h / 2 - 0.05)) : front ? (own ? b.hi - 0.55 : Math.min(3.4, b.hi - 0.55)) : Math.min(b.lo + 0.825 * storey, b.hi - h / 2 - 0.1);
        sign(x, y, z, Math.atan2(wall.ox, wall.oz), w, h, 0.1, label(key, text));
        if (info && !added.includes(b)) opts.hung?.push({ b, key });
        if (info && (front ? own : wall.big) && b.lo < 0.5) {
          // the glass of a plain front is all it has, so it is as wide as the wall allows
          const half = wall.big ? 1.9 : Math.max(1.2, Math.min(3, wall.l / 2 - 0.9));
          const mid = wall.big ? (x - wall.ox * 0.09 - wall.ax) * wall.ux + (z - wall.oz * 0.09 - wall.az) * wall.uz
            : Math.max(half + 0.2, Math.min(wall.l - half - 0.2, (x - wall.ax) * wall.ux + (z - wall.az) * wall.uz));
          if (front && !doors.has(b)) { if (entrance(wall.ax + wall.ux * mid, wall.az + wall.uz * mid, wall, info, Math.min(3.1, y - h / 2 - 0.1), half)) doors.add(b); }
          else if (!front) entrance(x - wall.ox * 0.09, z - wall.oz * 0.09, wall, info, Math.min(3.1, y - h / 2 - 0.1), half);
        }
        return { x, z, street: toStreet(x, z) };
      }
    }
    return null;
  };

  // doors and a canopy over them, under a big store's name; (x, z) is on the wall
  const entrance = (x, z, wall, info, top, half = 1.9) => {
    const part = (out, along, y0, y1, hx, hz, c, bottom = false, solid = false) => site.push({
      x: x + wall.ox * out + wall.ux * along, z: z + wall.oz * out + wall.uz * along, y0, y1, hx, hz, ux: wall.ux, uz: wall.uz, c, st: S.plain, solid, bottom });
    if (top < 2.6 || [-half - 0.7, 0, half + 0.7].some((a) => [0.2, 1.1].some((out) => {
      const qx = x + wall.ox * out + wall.ux * a, qz = z + wall.oz * out + wall.uz * a;
      return around.road(qx, qz) || around.filled(qx, qz, 2, null) || onCta(qx, qz);
    }))) return false;
    part(0.04, 0, DECK - 0.02, top - 0.35, half, 0.03, [40, 52, 64], false, true); // solid: its wall may be in the next tile
    for (let i = 0, n = Math.max(2, Math.round(half * 2 / 0.95)); i <= n; i++) part(0.07, half * (2 * i / n - 1), DECK - 0.02, top - 0.35, 0.05, 0.04, [198, 198, 192]);
    const bg = rgb(info.bg), tone = bg[0] + bg[1] + bg[2] > 600 ? rgb(info.fg) : bg;
    part(0.5, 0, top - 0.35, top - 0.1, half + 0.6, 0.5, tone, true);
    return true;
  };

  // a footprint half ha x hb round (a, b) of r, clear of every paving and building: what may stand there
  const stand = (r, a, b, ha, hb) => [-1, 0, 1].every((i) => [-1, 0, 1].every((j) => {
    const [x, z] = P(r, a + i * ha, b + j * hb);
    return !around.road(x, z) && !around.filled(x, z, 1, null) && !onCta(x, z);
  }));
  // canopy, pump islands and posts, cw x cd with the middle cb back from the front of r
  const canopy = (r, cw, cd, cb, key, accent) => {
    box(r, 0, cb, 4.7, 5.5, cw / 2, cd / 2, WHITE, false, true);
    box(r, 0, cb, 4.95, 5.2, cw / 2 + 0.04, cd / 2 + 0.04, accent);
    const rows = cd >= 7 ? [cb - 2.3, cb + 2.3] : [cb], islands = cw >= 22 ? [-cw / 4, cw / 4] : [0];
    for (const b of rows) {
      for (const m of islands) {
        if (!stand(r, m, b, Math.min(3, cw / 2 - 0.8), 0.45)) continue; // a drive runs through here
        box(r, m, b, 0, DECK + 0.16, Math.min(3, cw / 2 - 0.8), 0.45, [178, 174, 166], true);
        for (const a of [-1.3, 1.3]) {
          box(r, m + a, b, DECK + 0.16, 1.75, 0.34, 0.26, accent, true);
          box(r, m + a, b, 1.05, 1.5, 0.35, 0.27, [30, 34, 40]);
        }
        for (const a of [-1, 1]) box(r, m + a * Math.min(2.75, cw / 2 - 1), b, 0, 4.7, 0.14, 0.14, WHITE, true);
      }
    }
    // where no island could stand, the canopy still needs its legs
    if (!site.some((q) => q.solid && q.y1 === 4.7)) {
      for (const a of [-1, 1]) for (const b of [-1, 1]) if (stand(r, a * (cw / 2 - 0.3), cb + b * (cd / 2 - 0.3), 0.14, 0.14)) box(r, a * (cw / 2 - 0.3), cb + b * (cd / 2 - 0.3), 0, 4.7, 0.14, 0.14, WHITE, true);
    }
    const front = Math.atan2(-r.vx, -r.vz), [fx, fz] = P(r, 0, cb - cd / 2 - 0.1);
    sign(fx, 5.1, fz, front, Math.min(4.2, cw - 1), 0.72, 0.1, label(key, ''));
  };
  const inStreet = (x, z) => streets(x, z, 40, 6).some(({ g, d }) => d < g.half - 0.3);
  // the forecourt round a mapped canopy c, facing its street, or null when the canopy itself stands in a road or a wall
  const onOutline = (c) => {
    const [s] = streets(c.x, c.z, 70, 1);
    let ux = c.ux, uz = c.uz, vx = -uz, vz = ux;
    if (s && vx * (c.x - s.g.ax - s.g.ux * s.s) + vz * (c.z - s.g.az - s.g.uz * s.s) < 0) { ux = -ux; uz = -uz; vx = -vx; vz = -vz; }
    const cw = Math.max(4, Math.min(34, c.hx * 2)), cd = Math.max(3.5, Math.min(24, c.hz * 2));
    const clear = (w, d) => {
      for (let i = 0, n = Math.ceil(w / 1.5); i <= n; i++) {
        for (let j = 0, m = Math.ceil(d / 1.5); j <= m; j++) {
          const a = w * (i / n - 0.5), b = d * (j / m - 0.5), x = c.x + ux * a + vx * b, z = c.z + uz * a + vz * b;
          // overhead it may cover a forecourt drive, not a street, and not a building that reaches up into it
          if (inStreet(x, z) || around.filled(x, z, 4.6, null) || onCta(x, z)) return false;
        }
      }
      return true;
    };
    if (!clear(cw, cd)) return null;
    // the forecourt's own asphalt only where nothing else is paved or built
    const paved = (w, d) => {
      for (let i = 0, n = Math.ceil(w / 1.5); i <= n; i++) {
        for (let j = 0, k = Math.ceil(d / 1.5); j <= k; j++) {
          const a = w * (i / n - 0.5), b = d * (j / k - 0.5), x = c.x + ux * a + vx * b, z = c.z + uz * a + vz * b;
          if (around.road(x, z) || around.filled(x, z, 1, null) || onCta(x, z)) return false;
        }
      }
      return true;
    };
    const m = [5, 3, 1.5, 0].find((m) => paved(cw + 2 * m, cd + 2 * m));
    const W = cw + 2 * (m ?? 0), D = cd + 2 * (m ?? 0);
    return { x: c.x - vx * D / 2, z: c.z - vz * D / 2, ux, uz, vx, vz, W, D, front: 0, cw, cd, cb: D / 2, bare: m === undefined };
  };

  // ---- hospitals first: the name high on the main building's street front, a red EMERGENCY sign and a canopy at
  // the emergency entrance (else the front nearest a street), and blue H signs on the main streets leading there
  const hsigns = [];
  const roadOff = (near, x, z) => near.reduce((best, { g }) => {
    const s = Math.max(0, Math.min(g.l, (x - g.ax) * g.ux + (z - g.az) * g.uz));
    return Math.min(best, Math.hypot(x - g.ax - g.ux * s, z - g.az - g.uz * s) - g.half);
  }, 90);
  const sides = (b) => {
    const r = b.ring, n = r.length / 2, out = [];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, ax = r[i * 2], az = r[i * 2 + 1], dx = r[j * 2] - ax, dz = r[j * 2 + 1] - az, l = Math.hypot(dx, dz);
      if (l >= 5) out.push({ b, ax, az, ux: dx / l, uz: dz / l, ox: dz / l, oz: -dx / l, l, mx: ax + dx / 2, mz: az + dz / 2 });
    }
    return out;
  };
  const unshut = (b, x, z, y) => !around.road(x, z) && !around.filled(x, z, y, b) && !added.some((o) => inRing(o.ring, x, z));
  for (const h of hospitals) {
    const found = hospitalBuildings(city, h.x, h.z);
    if (!found) { count('hospital: no building'); continue; }
    const { main, parts } = found, near = streets(h.x, h.z, 150, 24);
    // the name, on the longest front toward a street: its size goes with the height it hangs at and the wall's
    // width, up to 22 x 2.8 m, a long name on two lines; no higher than 22 m, so that it reads from across the street
    let named = false;
    const fronts = [main, ...parts].filter((b) => b.lo <= 0.5 || b.hi > main.hi).flatMap(sides).filter((w) => w.l >= 7)
      .map((w) => ({ ...w, score: roadOff(near, w.mx + w.ox * 6, w.mz + w.oz * 6) - Math.min(w.l, 70) * 0.5 - Math.min(w.b.hi, 22) * 2 + (w.b.lo > 17 ? 200 : 0) }))
      .sort((a, b) => a.score - b.score);
    const two = h.name.length > TWO_LINES, shape = two ? 6.2 : 7.9, tallest = two ? 3 : 2.8;
    for (const wall of fronts) {
      const b = wall.b;
      if (wall.l - 0.4 < 6 || b.hi - b.lo < 3.6) continue;
      for (const top of [22, 14, b.hi]) {
        const under = Math.min(b.hi - 0.25, top);
        const height = Math.max(0.95, Math.min(tallest, under * 0.17, (wall.l - 0.4) / shape)), y = under - height / 2 - 0.1;
        const w = Math.max(6, Math.min(22, height * shape, wall.l - 0.4));
        if (y < 3 || b.lo > y - height / 2) continue;
        const at = [0.5, 0.35, 0.65, 0.2, 0.8].map((k) => Math.max(w / 2 + 0.1, Math.min(wall.l - w / 2 - 0.1, wall.l * k)))
          .find((a) => [-0.48, -0.25, 0, 0.25, 0.48].every((k) => [0.5, 5].every((out) => unshut(b, wall.ax + wall.ux * (a + w * k) + wall.ox * out, wall.az + wall.uz * (a + w * k) + wall.oz * out, y - height / 2))));
        if (at === undefined) continue;
        const x = wall.ax + wall.ux * at + wall.ox * 0.09, z = wall.az + wall.uz * at + wall.oz * 0.09;
        sign(x, y, z, Math.atan2(wall.ox, wall.oz), w, height, 0.1, label('hosp', h.name));
        named = { x, y, z, w, h: height };
        break;
      }
      if (named) break;
    }
    // the emergency entrance: on the wall nearest the mapped one, else on the front nearest a street
    const [ex, ez] = h.er ?? [h.x, h.z];
    const beyond = city.tiles.flatMap((o) => o.buildings).filter((b) => b.lo <= 0.5 && b.hi >= 4.3 && b !== main && !parts.includes(b) && h.er && distance(b.ring, ex, ez) < 25);
    const doorsAt = [main, ...parts, ...beyond].filter((b) => b.lo <= 0.5 && b.hi >= 4.3).flatMap(sides).filter((w) => w.l >= 7);
    const spots = [];
    for (const wall of doorsAt) {
      for (let a = 3.2; a <= wall.l - 3.2; a += 4) {
        const x = wall.ax + wall.ux * a, z = wall.az + wall.uz * a, off = roadOff(near, x + wall.ox * 2, z + wall.oz * 2);
        spots.push({ wall, x, z, score: h.er ? Math.hypot(x - ex, z - ez) + Math.min(off, 40) * 0.3 : off + Math.hypot(x - ex, z - ez) * 0.05 });
      }
    }
    spots.sort((a, b) => a.score - b.score);
    const door = h.emergency && spots.find((s) => entrance(s.x, s.z, s.wall, { bg: '#b3202a', fg: '#ffffff' }, 3.3, 1.9));
    if (door) {
      const x = door.x + door.wall.ox * 0.09, z = door.z + door.wall.oz * 0.09;
      sign(x, 3.75, z, Math.atan2(door.wall.ox, door.wall.oz), 4.2, 0.75, 0.1, label('er', ''));
    }
    // blue H signs: one per side the hospital is come at from, on the most main street passing 90 to 320 m out
    let posts = 0;
    if (h.signed) {
      const best = [null, null, null, null];
      for (const e of city.graph.edges) {
        if (!e || e.cls < 1 || e.cls > 4) continue;
        const p = e.pts;
        for (let i = 0; i + 3 < p.length; i += 2) {
          const l = Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]);
          if (l < 1) continue;
          const ux = (p[i + 2] - p[i]) / l, uz = (p[i + 3] - p[i + 1]) / l;
          for (let s = 3; s < l; s += 12) {
            for (const k of e.oneway ? [1] : [1, -1]) {
              const tx = ux * k, tz = uz * k;
              const x = p[i] + ux * s - tz * (e.w / 2 + 0.9), z = p[i + 1] + uz * s + tx * (e.w / 2 + 0.9);
              const d = Math.hypot(h.x - x, h.z - z);
              if (d < 90 || d > 320 || (tx * (h.x - x) + tz * (h.z - z)) / d < 0.85) continue;
              const score = e.cls * 200 + Math.abs(d - 180), q = Math.abs(tx) > Math.abs(tz) ? (tx > 0 ? 0 : 1) : (tz > 0 ? 2 : 3);
              if (best[q] && best[q].score <= score) continue;
              if ([-0.3, 0, 0.3].some((a) => [-0.3, 0, 0.3].some((c) => around.road(x + a, z + c) || around.filled(x + a, z + c, 2, null) || around.filled(x + a, z + c, 0.8, null))) || onCta(x, z)) continue;
              best[q] = { x, z, tx, tz, score };
            }
          }
        }
      }
      for (const s of best.filter(Boolean).sort((a, b) => a.score - b.score).slice(0, 3)) {
        hsigns.push(s);
        posts++;
      }
    }
    count(`hospital: ${named ? 'named' : 'NOT named'}, ${door ? 'entrance' : h.emergency ? 'NO entrance' : 'no emergency department'}`);
    (TALLY.hospitals ??= []).push({ name: h.name, building: [Math.round(main.ring[0]), Math.round(main.ring[1])], hi: main.hi, style: main.style, sign: named, door: door && { x: door.x, z: door.z, ox: door.wall.ox, oz: door.wall.oz, mapped: !!h.er }, posts: hsigns.slice(hsigns.length - posts) });
  }

  // ---- gas stations first: they need the most room
  brands.sort((a, b) => Number(BRAND.get(b.key)?.kind === 'gas' || b.key === 'gas') - Number(BRAND.get(a.key)?.kind === 'gas' || a.key === 'gas'));
  for (const p of brands) {
    const info = BRAND.get(p.key), gas = p.key === 'gas' || info?.kind === 'gas';
    const colour = rgb(info?.bg ?? '#2f5d50'), accent = colour[0] + colour[1] + colour[2] > 600 ? rgb(info.fg) : colour;
    let mapped = null;
    if (gas) {
      // where the map has its canopy, ours takes that outline; else one is fitted beside the pumps' place
      mapped = opts.canopy?.(p) ?? null;
      const own = mapped && !across(p, mapped.x, mapped.z) && onOutline(mapped);
      const r = own ?? fit(p.x, p.z, [[24, 20], [18, 14], [13, 11], [10, 8]], 65, true);
      if (r) {
        const existing = buildingAt(p.x, p.z, 30, true);
        claim(r);
        if (!r.bare) quad(r, -r.W / 2, 0, r.W / 2, r.D, DECK, DECK, ASPHALT, S.asphalt);
        if (!own) for (const a of r.W >= 18 ? [-r.W / 2 + 3.2, r.W / 2 - 3.2] : [0]) driveway(r, a, r.W >= 18 ? 3 : 3.5);
        const kiosk = !own && !existing && r.D >= 16;
        const cw = own ? r.cw : Math.min(13, r.W - 2), cd = own ? r.cd : Math.min(9, r.D - (kiosk ? 8 : 2)), cb = own ? r.cb : (r.D >= 10 ? 1.5 : 1) + cd / 2;
        canopy(r, cw, cd, cb, p.key, accent);
        placed(p, ...P(r, 0, cb));
        const along = Math.atan2(r.ux, r.uz);
        for (const [a, b] of [[r.W / 2 - 0.6, 0.6], [-r.W / 2 + 0.6, 0.6], [r.W / 2 - 0.6, r.D - 0.6], [-r.W / 2 + 0.6, r.D - 0.6]]) {
          const [px, pz] = P(r, a, b);
          if (pole(px, pz, along, p.key, 5.6)) { sign(px, 4.1, pz, along, 2.4, 1.5, 0.24, label(p.key, '$')); break; }
        }
        if (kiosk) {
          const half = Math.min(6, r.W / 2 - 1);
          onWall(building(r, -half, r.D - 5.5, half, r.D - 0.8, [206, 200, 188]), { x: P(r, 0, r.D - 5.5)[0], z: P(r, 0, r.D - 5.5)[1] }, p.key, '');
        } else if (existing) onWall(existing, p, p.key, '');
        count(own ? 'gas: forecourt on the mapped canopy' : mapped ? 'gas: forecourt, mapped canopy dropped' : 'gas: forecourt');
        continue;
      }
    }
    // its own building: a shop building at hand. Failing that one of ours on free land, failing that whatever is near.
    let b = BIG_BOX.has(p.key) ? largestAt(p.x, p.z, 40) : null;
    b ??= buildingAt(p.x, p.z, 18, false);
    if (!b && build(p)) continue;
    b ??= buildingAt(p.x, p.z, 30, true);
    if (!b) { count('brand: nowhere to build'); continue; }
    const at = onWall(b, p, p.key, '');
    if (at) placed(p, at.x, at.z);
    count(at ? (gas ? (mapped ? 'gas: sign only, mapped canopy dropped' : 'gas: sign only') : 'brand: on its building') : 'brand: no free wall');
    // alone in its own lot, set back from the street: a tall sign by the road
    if (at && at.street > 14 && (gas || info.kind === 'food') && alone(b)) {
      const [s] = streets(at.x, at.z, 70, 1);
      if (s) {
        const side = (at.x - s.g.ax) * -s.g.uz + (at.z - s.g.az) * s.g.ux >= 0 ? 1 : -1, out = s.g.half + KERB + 0.6;
        const x = s.g.ax + s.g.ux * s.s - s.g.uz * side * out, z = s.g.az + s.g.uz * s.s + s.g.ux * side * out;
        if (pole(x, z, Math.atan2(s.g.ux, s.g.uz), p.key, 6.2)) count('brand: tall sign');
      }
    }
  }

  // a business with no building: one of our own, with its lot
  function build(p) {
    const r = fit(p.x, p.z, [[18, 20], [11, 12]], 30); // within reach of where it is mapped
    if (!r) return false;
    claim(r);
    const depth = Math.min(8, r.D - 4), half = Math.min(7, r.W / 2 - 0.5);
    site.push({ lot: [P(r, -r.W / 2, 0), P(r, r.W / 2, 0), P(r, r.W / 2, r.D - depth - 1.2), P(r, -r.W / 2, r.D - depth - 1.2)].flat(), along: r });
    driveway(r, 0, Math.min(3, r.W / 2 - 1));
    const tone = [[201, 190, 170], [176, 128, 104], [190, 186, 178], [214, 204, 180]][Math.abs(Math.round(p.x + p.z)) % 4];
    const b = building(r, -half, r.D - depth - 0.6, half, r.D - 0.6, tone);
    const [fx, fz] = P(r, 0, r.D - depth - 0.6);
    onWall(b, { x: fx, z: fz }, p.key, p.name ?? '');
    placed(p, fx, fz);
    if (p.key) {
      const [px, pz] = P(r, r.W / 2 - 1, 1.2);
      if (pole(px, pz, Math.atan2(r.ux, r.uz), p.key, 6.2)) count('brand: tall sign');
    }
    count(p.key ? 'brand: built' : 'shop: built');
    return true;
  }

  // ---- the other shops
  let n = 0;
  for (const p of shops) {
    if (n >= SHOPS_PER_TILE) { count('shop: over the tile limit'); continue; }
    let b = buildingAt(p.x, p.z, 18, false);
    if (!b && !buildingAt(p.x, p.z, 14, true) && build(p)) { n++; continue; }
    b ??= buildingAt(p.x, p.z, 28, false);
    if (!b) count(buildingAt(p.x, p.z, 28, true) ? 'shop: only a house there' : 'shop: nowhere to build');
    else {
      const at = onWall(b, p, '', p.name);
      if (at) { n++; placed(p, at.x, at.z); count('shop: on its building'); } else count('shop: no free wall');
    }
  }

  if (TALLY.on) TALLY.site = site;
  return items.length || site.length || hsigns.length ? { items, labels, rects, points, hsigns, added, site } : null;
}
