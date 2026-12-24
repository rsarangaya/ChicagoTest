// Trees in parks, generated in the worker (only a few park trees are mapped one by one). Deterministic: every candidate comes from
// world coordinates, so a tree is the same whichever job asks, and each belongs to the tile it stands in.
//
// t.zones ([kind, polygon], tools/parks.py) says what the grass is. Files without it still get trees, in open parkland only.
export const OPEN = 1, WOOD = 2, CEMETERY = 3, GOLF = 4, PARK = 5;

const CELL = 7;          // m between candidates: at most 204 to the hectare
const PER_TILE = 1200;   // ceiling for one tile (26 ha), for the instance budget
// share of candidates planted: [inside a grove, on the lawn between]
const DENSITY = {
  [WOOD]: [0.24, 0.24],       // on top of the trees already mapped in woods
  [CEMETERY]: [0.24, 0.08],
  [GOLF]: [0.26, 0.006],
  [PARK]: [0.34, 0.006],
  0: [0.08, 0],               // grass of no known use: an odd clump
};
const MOST = 0.34;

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

/**
 * t: the tile; around: its surroundings; grass(x, z): on the grass layer; park(x, z): open parkland (no building near);
 * inside(polys) -> test; onBorder: the tile-line test; vacant(x, z, r); add(x, z, scale, spin) plants a tree.
 */
export function parkTrees(t, city, { grass, park, around, inside, onBorder, vacant, add }) {
  if (!t.layers[2].length) return;
  let zoned = false;
  const lists = [[], [], [], [], [], []];
  for (const o of city.tiles) {
    if (!o.zones) continue;
    zoned = true;
    for (const [kind, p] of o.zones) lists[kind]?.push(p);
  }
  const tests = lists.map((l) => (l.length ? inside(l) : null));
  const is = (k, x, z) => tests[k] !== null && tests[k](x, z);
  const kindAt = (x, z) => {
    if (zoned) for (let k = OPEN; k <= PARK; k++) if (is(k, x, z)) return k;
    return park(x, z) ? (zoned ? 0 : PARK) : -1;
  };
  let count = 0;
  const own = (x, z) => x >= t.x0 && x < t.x1 && z >= t.z0 && z < t.z1;
  // grass all round (never on a path, a road, sand or water), clear of walls, and of everything already standing
  const room = (x, z) => own(x, z) && vacant(x, z, 2) && grass(x, z)
    && grass(x + 2, z) && grass(x - 2, z) && grass(x, z + 2) && grass(x, z - 2)
    && !(is(OPEN, x, z) || is(OPEN, x + 3, z) || is(OPEN, x - 3, z) || is(OPEN, x, z + 3) || is(OPEN, x, z - 3))
    && around.clear(x, z) > 3.5;
  const plant = (x, z, scale, spin) => {
    if (count >= PER_TILE || around.deck(x, z, 1.9 * scale)) return;
    add(x, z, scale, spin);
    count++;
  };

  // rows along the edges of the grass: beside paths and drives, and the park's own boundary; some stretches, not all
  const lined = !zoned || tests[PARK] !== null || tests[CEMETERY] !== null;
  for (const p of lined ? t.layers[2] : []) for (const r of p) {
    let next = 5;
    for (let i = 0; i < r.length; i += 2) {
      const j = (i + 2) % r.length, ax = r[i], az = r[i + 1], bx = r[j], bz = r[j + 1];
      const l = Math.hypot(bx - ax, bz - az);
      if (onBorder(ax, az, bx, bz) || l < 0.05) continue;
      const ux = (bx - ax) / l, uz = (bz - az) / l;
      for (; next < l; next += 10) {
        const x = ax + ux * next, z = az + uz * next;
        if (noise(x, z, 90, 21) < 0.54) continue;
        const side = grass(x - uz * 2.8, z + ux * 2.8) ? 2.8 : -2.8;
        const px = x - uz * side, pz = z + ux * side;
        const k = kindAt(px, pz);
        if ((k !== PARK && k !== CEMETERY) || !room(px, pz)) continue;
        const a = Math.round(px * 4), b = Math.round(pz * 4);
        plant(px, pz, 0.9 + hash(a, b, 22) * 0.2, hash(a, b, 23));
      }
      next -= l;
    }
  }

  // the noise is far cheaper than the polygon tests: settle first what can still be planted
  const lawnMost = tests[WOOD] ? DENSITY[WOOD][1] : tests[CEMETERY] ? DENSITY[CEMETERY][1] : DENSITY[PARK][1];
  for (let cx = Math.floor(t.x0 / CELL); cx * CELL < t.x1; cx++) {
    for (let cz = Math.floor(t.z0 / CELL); cz * CELL < t.z1; cz++) {
      const u = hash(cx, cz, 1);
      if (u >= MOST) continue;
      const x = (cx + 0.15 + hash(cx, cz, 2) * 0.7) * CELL, z = (cz + 0.15 + hash(cx, cz, 3) * 0.7) * CELL;
      if (!own(x, z)) continue;
      const g = grove(x, z) ? 0 : 1;
      if ((g && u >= lawnMost) || !grass(x, z)) continue;
      const d = DENSITY[kindAt(x, z)];
      if (!d || u >= d[g] || !room(x, z)) continue;
      // a few young ones, mostly grown, a big one now and then
      const s = hash(cx, cz, 4);
      plant(x, z, 0.65 + s * s * 0.65, hash(cx, cz, 5));   // no bigger than the mapped ones (1.3)
    }
  }
}
