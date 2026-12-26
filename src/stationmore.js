// What a few stations have beyond the map's data, shared by their drawing (stations.js, signs.js) and collision (city.js).
// By "name/line". Addison, Red Line: rebuilt 1994 with a plain tan brick house on the north side of Addison, under the
// tracks, and a lift to the island platform (https://www.chicago-l.org/stations/addison-howard.html,
// https://en.wikipedia.org/wiki/Addison_station_(CTA_Red_Line)).

import { STATIONS } from './cta.js';

// the face of the station house that is its front, where that is not its longest wall
export const FRONTS = { 'Addison/Red': 'south' };
// Boards over a track, as at a level crossing, where the walk from a stair to its platform crosses one and the map's
// platform stops short of it: from (ax, az) to (bx, bz), half to either side, at platform height. Sheridan's east
// stair lands beyond the Purple Line express track.
export const CROSSWALKS = { 'Sheridan/Red': { ax: -2360.64, az: -7216.1, bx: -2360.97, bz: -7213.3, half: 1.1 } };
/** Their four corners, x and z. */
export function crosswalk({ ax, az, bx, bz, half }) {
  const l = Math.hypot(bx - ax, bz - az), nx = -(bz - az) / l * half, nz = (bx - ax) / l * half;
  return [[ax + nx, az + nz], [bx + nx, bz + nz], [bx - nx, bz - nz], [ax - nx, az - nz]];
}
// Where a stair comes up to an island platform from below, the track deck is open above it: the worker leaves this
// out of the deck it draws and of the floor and ceiling it makes of it. Rectangles from (x, z), len along (dx, dz),
// half to either side (as wide as the hole in the platform).
export const DECK_Y = 6.6; // the top of the track deck (tools/build_map.py)
export const DECK_HOLES = [];
for (const st of STATIONS) for (const pl of st.platforms) {
  if (pl.island) for (const [fx, fz, tx, tz, w, y0] of pl.flights ?? []) {
    const len = Math.hypot(tx - fx, tz - fz);
    if (y0 < 1 && len > 0.1) DECK_HOLES.push({ x: fx, z: fz, dx: (tx - fx) / len, dz: (tz - fz) / len, len, half: w / 2 + 0.1 });
  }
}

/** The parts of a convex polygon [[x, z], ..] outside a hole, themselves convex. */
export function outside(poly, h) {
  const out = [];
  let rest = poly;
  // one side of the rectangle after another: what lies beyond it is kept, the remainder is cut further
  for (const side of [([x, z]) => (x - h.x) * h.dx + (z - h.z) * h.dz, ([x, z]) => h.len - (x - h.x) * h.dx - (z - h.z) * h.dz,
    ([x, z]) => h.half - (z - h.z) * h.dx + (x - h.x) * h.dz, ([x, z]) => h.half + (z - h.z) * h.dx - (x - h.x) * h.dz]) {
    const beyond = [], within = [];
    for (let i = 0; i < rest.length; i++) {
      const p = rest[i], q = rest[(i + 1) % rest.length], a = side(p), b = side(q);
      (a < 0 ? beyond : within).push(p);
      if ((a < 0) === (b < 0)) continue;
      const c = [p[0] + (q[0] - p[0]) * a / (a - b), p[1] + (q[1] - p[1]) * a / (a - b)];
      beyond.push(c);
      within.push(c);
    }
    if (beyond.length > 2) out.push(beyond);
    rest = within;
    if (rest.length < 3) break;
  }
  return out;
}
// lifts standing on an island platform: metres along it from its middle, how long and how wide
export const LIFTS = { 'Addison/Red': { a: 9.33, len: 2, wide: 1.8 } };

/** The wall of a station house's ring that is its front: the longest, or the southernmost one that takes a door. */
export function frontWall(ring, key) {
  const n = ring.length / 2;
  let best = -Infinity, at = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, l = Math.hypot(ring[j * 2] - ring[i * 2], ring[j * 2 + 1] - ring[i * 2 + 1]);
    const score = FRONTS[key] === 'south' ? (l > 6 ? ring[i * 2 + 1] + ring[j * 2 + 1] : -Infinity) : l;
    if (score > best) { best = score; at = i; }
  }
  return at;
}
