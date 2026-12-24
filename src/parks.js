// Trees in parks, generated in the worker (only a few park trees are mapped one by one). Deterministic: every candidate comes from
// world coordinates, so a tree is the same whichever job asks, and each belongs to the tile it stands in.
//
// t.zones ([kind, polygon], tools/parks.py) says what the grass is. Files without it still get trees, in open parkland only.
export const OPEN = 1, WOOD = 2, CEMETERY = 3, GOLF = 4, PARK = 5;

const CELL = 9;           // m between candidates
const PER_TILE = 900;     // ceiling for one tile (26 ha), for the instance budget
// share of candidates planted: [inside a grove, on the lawn between]
const DENSITY = {
  [WOOD]: [0.3, 0.3],        // on top of the trees already mapped in woods
  [CEMETERY]: [0.34, 0.1],
  [GOLF]: [0.34, 0.006],
  [PARK]: [0.46, 0.008],
  0: [0.08, 0],              // grass of no known use: an odd clump
};
const MOST = 0.46;
const CROWN = 1.9;        // crown radius of the tree mesh at scale 1
const WIDEST = 2.9 * CROWN;
const TOUCH = 0.74;       // trunks stand at least this share of the two radii apart: crowns meet, and do not pile up
const LEAST = 1.5;        // a generated tree that will not fit at this size is left out

const hash = (x, z, s) => {
  let h = Math.imul(x, 374761393) ^ Math.imul(z, 668265263) ^ Math.imul(s, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
// smooth value noise, 0..1
const noise = (x, z, size, s) => {
  const u = x / size, v = z / size, i = Math.floor(u), j = Math.floor(v);
  const a = u - i, b = v - j, p = a * a * (3 - 2 * a), q = b * b * (3 - 2 * b);
  const top = hash(i, j, s) * (1 - p) + hash(i + 1, j, s) * p;
  return top * (1 - q) + (hash(i, j + 1, s) * (1 - p) + hash(i + 1, j + 1, s) * p) * q;
};
// about a third of the ground is grove, in patches some 30 to 80 m across
const grove = (x, z) => noise(x, z, 55, 11) * 0.7 + noise(x, z, 21, 12) * 0.3 > 0.57;
// mature: three in four full-grown (13 to 18 m tall), the rest still coming up
const age = (a, b) => (a < 0.77 ? 2.15 + b * 0.65 : 1.2 + b * 0.8);

const SIDE = 47, crowns = new Array(SIDE * SIDE), fixed = new Array(SIDE * SIDE);

// ---------------------------------------------------------------- the tile's ground as rasters (worker memory, used again)
const GRASS = 256, ZONE = 128;          // cells across a tile: 2 m and 4 m
const lawn = new Uint8Array(GRASS * GRASS), zone = new Uint8Array(ZONE * ZONE), flip = new Uint8Array(ZONE * ZONE);

// toggle, in each row of cells a ring's edge crosses, the first cell right of the crossing
function toggle(buf, n, x0, z0, size, r, box) {
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    const ax = (r[j] - x0) / size, az = (r[j + 1] - z0) / size - 0.5, bx = (r[i] - x0) / size, bz = (r[i + 1] - z0) / size - 0.5;
    if (box) {
      box[0] = Math.min(box[0], bx); box[1] = Math.min(box[1], bz); box[2] = Math.max(box[2], bx); box[3] = Math.max(box[3], bz);
    }
    if (az === bz) continue;
    const from = Math.max(0, Math.ceil(Math.min(az, bz))), to = Math.min(n - 1, Math.ceil(Math.max(az, bz)) - 1);
    for (let row = from; row <= to; row++) {
      const col = Math.max(0, Math.ceil(ax + (bx - ax) * (row - az) / (bz - az) - 0.5));
      if (col < n) buf[row * n + col] ^= 1;
    }
  }
}

/** What is grass on the tile and what the grass is. park(x, z): open parkland, for files without zones. */
export function ground(t, park) {
  const { x0, z0 } = t;
  lawn.fill(0);
  // the grass polygons do not overlap, so one parity serves them all
  for (const p of t.layers[2]) for (const r of p) toggle(lawn, GRASS, x0, z0, 2, r);
  for (let row = 0; row < GRASS; row++) {
    for (let i = row * GRASS + 1, end = (row + 1) * GRASS; i < end; i++) lawn[i] ^= lawn[i - 1];
  }
  zone.fill(0);
  let kinds = 0;
  const box = [0, 0, 0, 0];
  for (const [kind, p] of t.zones ?? []) {
    box[0] = box[1] = ZONE; box[2] = box[3] = 0;
    for (const r of p) toggle(flip, ZONE, x0, z0, 4, r, box);
    const a = Math.max(0, Math.floor(box[0]) - 1), b = Math.max(0, Math.floor(box[1])), c = Math.min(ZONE - 1, Math.ceil(box[2]) + 1),
      d = Math.min(ZONE - 1, Math.ceil(box[3]));
    for (let row = b; row <= d; row++) {
      let inside = 0;
      for (let col = a; col <= c; col++) {
        const i = row * ZONE + col;
        inside ^= flip[i]; flip[i] = 0;
        if (inside) zone[i] |= 1 << kind;
      }
    }
    kinds |= 1 << kind;
  }
  const cell = (v, n) => Math.max(0, Math.min(n - 1, v | 0));
  const grass = (x, z) => x >= x0 && z >= z0 && x < x0 + 512 && z < z0 + 512 && lawn[cell((z - z0) / 2, GRASS) * GRASS + cell((x - x0) / 2, GRASS)] === 1;
  const bits = (x, z) => zone[cell((z - z0) / 4, ZONE) * ZONE + cell((x - x0) / 4, ZONE)];
  const zoned = t.zones !== undefined;
  const open = (x, z) => (bits(x, z) & 1 << OPEN) !== 0;
  const kindAt = (x, z) => {
    const b = bits(x, z);
    if (b) for (let k = OPEN; k <= PARK; k++) if (b & 1 << k) return k;
    return park(x, z) ? (zoned ? 0 : PARK) : -1;
  };
  return { grass, open, kindAt, zoned, kinds };
}

/** Whether a mapped tree at (x, z) stands in a park, a cemetery or a wood, where trees are grown to full size. */
export const grown = (g, x, z) => g.kindAt(x, z) >= WOOD;

/**
 * t: the tile; g: ground(t); around: its surroundings; mapped: flat x, z, scale, spin of the mapped trees standing in parks;
 * posts: flat x, z of lamps, signals and signs; onBorder: the tile-line test; vacant(x, z, r); small(x, z, scale, spin): plant
 * as a street tree; add(x, z, scale, spin) plants a tree.
 */
export function parkTrees(t, g, { around, mapped, posts, onBorder, vacant, small, add }) {
  const { grass, open, kindAt, zoned, kinds } = g;
  if (!t.layers[2].length && !mapped.length) return;
  const own = (x, z) => x >= t.x0 && x < t.x1 && z >= t.z0 && z < t.z1;

  // crowns already planted, and posts, by 12 m cell of the tile (with a margin of two cells)
  crowns.fill(null); fixed.fill(null);
  const x0 = t.x0 - 24, z0 = t.z0 - 24;
  const put = (grid, x, z, r) => {
    const a = Math.floor((x - x0) / 12), b = Math.floor((z - z0) / 12);
    if (a >= 0 && a < SIDE && b >= 0 && b < SIDE) (grid[b * SIDE + a] ||= []).push(x, z, r);
  };
  for (let i = 0; i < posts.length; i += 2) put(fixed, posts[i], posts[i + 1], 0);
  // the largest scale up to s that clears the neighbouring crowns and posts
  const spaced = (x, z, s) => {
    const cx = Math.floor((x - x0) / 12), cz = Math.floor((z - z0) / 12);
    for (let a = cx - 1; a <= cx + 1; a++) for (let b = cz - 1; b <= cz + 1; b++) {
      const C = crowns[b * SIDE + a], F = fixed[b * SIDE + a];
      if (C) for (let i = 0; i < C.length; i += 3) {
        const dx = C[i] - x, dz = C[i + 1] - z;
        if (dx < 10 && dx > -10 && dz < 10 && dz > -10) s = Math.min(s, (Math.sqrt(dx * dx + dz * dz) / TOUCH - C[i + 2]) / CROWN);
      }
      if (F) for (let i = 0; i < F.length; i += 3) {
        const dx = F[i] - x, dz = F[i + 1] - z;
        if (dx < WIDEST && dx > -WIDEST && dz < WIDEST && dz > -WIDEST) s = Math.min(s, Math.sqrt(dx * dx + dz * dz) / CROWN);
      }
    }
    return s;
  };
  // grass is not road: the road polygons are only asked about what is not grass
  const road = (x, z) => !grass(x, z) && around.road(x, z);
  // a low crown may not hang over a road: the scale that keeps it off, or 0
  const offRoad = (x, z, s) => {
    for (let go = 0; go < 3; go++, s *= 0.72) {
      const r = CROWN * s * 0.85, d = r * 0.71;
      if (!(road(x + r, z) || road(x - r, z) || road(x, z + r) || road(x, z - r)
        || road(x + d, z + d) || road(x - d, z - d) || road(x + d, z - d) || road(x - d, z + d))) return s;
    }
    return 0;
  };
  // as large as s fits here: neighbours, posts, facades and the L, the roadway
  const fit = (x, z, s) => {
    s = spaced(x, z, s);
    if (s < LEAST) return 0;
    s = Math.min(s, around.reach(x, z, CROWN * s) / CROWN);
    return s < LEAST ? 0 : offRoad(x, z, s);
  };
  let count = 0;
  const plant = (x, z, s, spin) => {
    add(x, z, s, spin);
    put(crowns, x, z, CROWN * s);
    count++;
  };

  for (let i = 0; i < mapped.length; i += 4) {
    const x = mapped[i], z = mapped[i + 1], was = mapped[i + 2], v = mapped[i + 3];
    const s = vacant(x, z, 0.8) && !road(x, z) && !road(x + 0.6, z) && !road(x - 0.6, z)
      && !road(x, z + 0.6) && !road(x, z - 0.6) ? fit(x, z, age((v * 17) % 1, (v * 29) % 1)) : 0;
    if (s > was) plant(x, z, s, v);
    else small(x, z, was, v);
  }
  if (!t.layers[2].length) return;

  // grass all round (never on a path, a road, sand or water) and clear of everything already standing
  const room = (x, z) => own(x, z) && grass(x, z) && grass(x + 2, z) && grass(x - 2, z) && grass(x, z + 2) && grass(x, z - 2)
    && !(open(x, z) || open(x + 4, z) || open(x - 4, z) || open(x, z + 4) || open(x, z - 4)) && vacant(x, z, 2);
  const tryPlant = (x, z, wish, spin) => {
    if (count >= PER_TILE) return;
    const s = fit(x, z, wish);
    if (s) plant(x, z, s, spin);
  };

  // rows along the edges of the grass: beside paths and drives, and the park's own boundary; some stretches, not all
  const lined = !zoned || (kinds & (1 << PARK | 1 << CEMETERY)) !== 0;
  for (const p of lined ? t.layers[2] : []) for (const r of p) {
    let next = 5;
    for (let i = 0; i < r.length; i += 2) {
      const j = (i + 2) % r.length, ax = r[i], az = r[i + 1], bx = r[j], bz = r[j + 1];
      const l = Math.hypot(bx - ax, bz - az);
      if (onBorder(ax, az, bx, bz) || l < 0.05) continue;
      const ux = (bx - ax) / l, uz = (bz - az) / l;
      for (; next < l; next += 12) {
        const x = ax + ux * next, z = az + uz * next;
        if (noise(x, z, 90, 21) < 0.54) continue;
        const side = grass(x - uz * 2.8, z + ux * 2.8) ? 2.8 : -2.8;
        const px = x - uz * side, pz = z + ux * side;
        const k = kindAt(px, pz);
        if ((k !== PARK && k !== CEMETERY) || !room(px, pz)) continue;
        const a = Math.round(px * 4), b = Math.round(pz * 4);
        tryPlant(px, pz, 2.2 + hash(a, b, 22) * 0.4, hash(a, b, 23)); // a row is planted together
      }
      next -= l;
    }
  }

  // cheapest first: the raster, then the noise, and only then what stands around
  const lawnMost = kinds & 1 << WOOD ? DENSITY[WOOD][1] : kinds & 1 << CEMETERY ? DENSITY[CEMETERY][1] : DENSITY[PARK][1];
  for (let cx = Math.floor(t.x0 / CELL); cx * CELL < t.x1; cx++) {
    for (let cz = Math.floor(t.z0 / CELL); cz * CELL < t.z1; cz++) {
      const u = hash(cx, cz, 1);
      if (u >= MOST) continue;
      const x = (cx + 0.15 + hash(cx, cz, 2) * 0.7) * CELL, z = (cz + 0.15 + hash(cx, cz, 3) * 0.7) * CELL;
      if (!own(x, z) || !grass(x, z)) continue;
      const g0 = grove(x, z) ? 0 : 1;
      if (g0 && u >= lawnMost) continue;
      const d = DENSITY[kindAt(x, z)];
      if (!d || u >= d[g0] || !room(x, z)) continue;
      tryPlant(x, z, age(hash(cx, cz, 4), hash(cx, cz, 6)), hash(cx, cz, 5));
    }
  }
}
