// Where the businesses stand in one tile: run at map build time by tools/bake_shops.mjs, never by the game.
// Signs go on the street side of the mapped building; where there is none, a plain building with a lot is fitted into
// free land; gas stations get a forecourt, canopy, pumps and price sign. Nothing here is put into a road, a building,
// a park or a station.
import { S, inRing, insideOf, parkland, surroundings } from '../src/city.worker.js';
import BRANDS from '../src/brands.json' with { type: 'json' };
import { STATIONS, LINES } from '../src/cta.js';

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

export const TALLY = { on: null }; // audits set .on = {} to count what became of the places

function bounds(ring) {
  let ax = Infinity, az = Infinity, bx = -Infinity, bz = -Infinity;
  for (let i = 0; i < ring.length; i += 2) {
    ax = Math.min(ax, ring[i]); bx = Math.max(bx, ring[i]); az = Math.min(az, ring[i + 1]); bz = Math.max(bz, ring[i + 1]);
  }
  return [ax, az, bx, bz];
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

/**
 * t: the tile, city: the 3 x 3 context, roads: prepareRoads(city),
 * places: the region's {b, s} or null, (rox, roz): the region's corner.
 * Returns {items: x, y, z, yaw, width, height, depth, label per sign, labels: [brand, text], rects: forecourts and
 * lots, points: flat x, z of posts, added: buildings, site: shapes to draw} or null.
 */
export function placeShops(t, city, roads, places, rox, roz) {
  if (!places) return null;
  const own = (x, z) => x >= t.x0 && x < t.x1 && z >= t.z0 && z < t.z1;
  const brands = [], shops = [];
  for (const [key, x, z] of places.b) if (own(x + rox, z + roz)) brands.push({ key, x: x + rox, z: z + roz });
  for (const [x, z, name] of places.s) if (own(x + rox, z + roz)) shops.push({ key: '', name, x: x + rox, z: z + roz });
  if (!brands.length && !shops.length) return null;
  const count = (k) => { if (TALLY.on) TALLY.on[k] = (TALLY.on[k] || 0) + 1; };

  const around = surroundings(t, city);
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
  const buildingAt = (x, z, reach, houses) => {
    let best = null, d = reach;
    for (let cx = Math.floor((x - reach) / CELL); cx <= Math.floor((x + reach) / CELL); cx++) {
      for (let cz = Math.floor((z - reach) / CELL); cz <= Math.floor((z + reach) / CELL); cz++) {
        for (const b of around.at((cx + 0.5) * CELL, (cz + 0.5) * CELL)) {
          if (b === best || (!houses && b.style === HOUSE) || !stands(b)) continue;
          // not nearer than its first corner less the reach of a long wall: cheap to rule out
          if (Math.abs(b.ring[0] - x) > d + 90 || Math.abs(b.ring[1] - z) > d + 90) continue;
          const at = distance(b.ring, x, z);
          if (at < d) { d = at; best = b; }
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
            if (Math.hypot(r.x + vx * D / 2 - x, r.z + vz * D / 2 - z) <= reach && likely(r) && free(r)) return r;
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
    if (around.road(x, z) || around.filled(x, z, 1, null) || onCta(x, z)) return false;
    const ux = Math.cos(yaw), uz = -Math.sin(yaw);
    site.push({ x, z, y0: 0, y1: height - 0.7, hx: 0.14, hz: 0.14, ux, uz, c: [110, 112, 116], st: S.metal, solid: true });
    sign(x, height, z, yaw, 3.0, 1.4, 0.3, label(key, ''));
    points.push(x, z);
    return true;
  };

  // ---- a sign on the wall of b that faces the street, beside what already hangs there
  const hung = new Map();
  let lots = null; // parking lots of this tile and its neighbours
  const onWall = (b, p, key, text) => {
    const info = BRAND.get(key);
    // big boxes and supermarkets; a drugstore only when it is a building of its own
    const store = b.hi - b.lo >= 3.6 && (BIG_BOX.has(key) || SUPERMARKET.has(key) || ((key === 'walgreens' || key === 'cvs') && alone(b)));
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
        taken.push({ i: wall.i, at, w });
        // over the shop windows where the wall has them (materials.js), else at head height
        // a big store's name stands high, over its entrance
        const y = wall.big ? Math.max(Math.min(b.hi - h / 2 - 0.3, 6.5), Math.min(3.5 + h / 2, b.hi - h / 2 - 0.05)) : Math.min(b.lo + 0.825 * storey, b.hi - h / 2 - 0.1);
        sign(x, y, z, Math.atan2(wall.ox, wall.oz), w, h, 0.1, label(key, text));
        if (wall.big && b.lo < 0.5) entrance(x - wall.ox * 0.09, z - wall.oz * 0.09, wall, info, Math.min(3.1, y - h / 2 - 0.1));
        return { x, z, street: toStreet(x, z) };
      }
    }
    return null;
  };

  // doors and a canopy over them, under a big store's name; (x, z) is on the wall
  const entrance = (x, z, wall, info, top) => {
    const part = (out, along, y0, y1, hx, hz, c, bottom = false, solid = false) => site.push({
      x: x + wall.ox * out + wall.ux * along, z: z + wall.oz * out + wall.uz * along, y0, y1, hx, hz, ux: wall.ux, uz: wall.uz, c, st: S.plain, solid, bottom });
    if (top < 2.6 || [-2.6, 0, 2.6].some((a) => [0.2, 1.1].some((out) => {
      const qx = x + wall.ox * out + wall.ux * a, qz = z + wall.oz * out + wall.uz * a;
      return around.road(qx, qz) || around.filled(qx, qz, 2, null);
    }))) return;
    part(0.04, 0, DECK - 0.02, top - 0.35, 1.9, 0.03, [40, 52, 64], false, true); // solid: its wall may be in the next tile
    for (const a of [-1.9, -0.95, 0, 0.95, 1.9]) part(0.07, a, DECK - 0.02, top - 0.35, 0.05, 0.04, [198, 198, 192]);
    const bg = rgb(info.bg), tone = bg[0] + bg[1] + bg[2] > 600 ? rgb(info.fg) : bg;
    part(0.5, 0, top - 0.35, top - 0.1, 2.5, 0.5, tone, true);
  };

  // ---- gas stations first: they need the most room
  brands.sort((a, b) => Number(BRAND.get(b.key)?.kind === 'gas' || b.key === 'gas') - Number(BRAND.get(a.key)?.kind === 'gas' || a.key === 'gas'));
  for (const p of brands) {
    const info = BRAND.get(p.key), gas = p.key === 'gas' || info?.kind === 'gas';
    const colour = rgb(info?.bg ?? '#2f5d50'), accent = colour[0] + colour[1] + colour[2] > 600 ? rgb(info.fg) : colour;
    if (gas) {
      const r = fit(p.x, p.z, [[24, 20], [18, 14], [13, 11], [10, 8]], 65, true);
      if (r) {
        const existing = buildingAt(p.x, p.z, 30, true);
        claim(r);
        quad(r, -r.W / 2, 0, r.W / 2, r.D, DECK, DECK, ASPHALT, S.asphalt);
        for (const a of r.W >= 18 ? [-r.W / 2 + 3.2, r.W / 2 - 3.2] : [0]) driveway(r, a, r.W >= 18 ? 3 : 3.5);
        const kiosk = !existing && r.D >= 16;
        const cw = Math.min(13, r.W - 2), cd = Math.min(9, r.D - (kiosk ? 8 : 2)), cb = (r.D >= 10 ? 1.5 : 1) + cd / 2;
        box(r, 0, cb, 4.7, 5.5, cw / 2, cd / 2, WHITE, false, true);
        box(r, 0, cb, 4.95, 5.2, cw / 2 + 0.04, cd / 2 + 0.04, accent);
        for (const b of cd >= 7 ? [cb - 2.3, cb + 2.3] : [cb]) {
          box(r, 0, b, 0, DECK + 0.16, Math.min(3, cw / 2 - 0.8), 0.45, [178, 174, 166], true);
          for (const a of [-1.3, 1.3]) {
            box(r, a, b, DECK + 0.16, 1.75, 0.34, 0.26, accent, true);
            box(r, a, b, 1.05, 1.5, 0.35, 0.27, [30, 34, 40]);
          }
          for (const a of [-1, 1]) box(r, a * Math.min(2.75, cw / 2 - 1), b, 0, 4.7, 0.14, 0.14, WHITE, true);
        }
        const front = Math.atan2(-r.vx, -r.vz), along = Math.atan2(r.ux, r.uz);
        const [fx, fz] = P(r, 0, cb - cd / 2 - 0.1);
        sign(fx, 5.1, fz, front, Math.min(4.2, cw - 1), 0.72, 0.1, label(p.key, ''));
        const [px, pz] = P(r, r.W / 2 - 0.6, 0.6);
        if (pole(px, pz, along, p.key, 5.6)) sign(px, 4.1, pz, along, 2.4, 1.5, 0.24, label(p.key, '$'));
        if (kiosk) {
          const half = Math.min(6, r.W / 2 - 1);
          onWall(building(r, -half, r.D - 5.5, half, r.D - 0.8, [206, 200, 188]), { x: P(r, 0, r.D - 5.5)[0], z: P(r, 0, r.D - 5.5)[1] }, p.key, '');
        } else if (existing) onWall(existing, p, p.key, '');
        count('gas: forecourt');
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
    count(at ? (gas ? 'gas: sign only' : 'brand: on its building') : 'brand: no free wall');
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
    else if (onWall(b, p, '', p.name)) { n++; count('shop: on its building'); } else count('shop: no free wall');
  }

  if (TALLY.on) TALLY.site = site;
  return items.length || site.length ? { items, labels, rects, points, added, site } : null;
}
