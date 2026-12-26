// What a few stations have beyond the map's data, shared by their drawing (stations.js, signs.js) and collision (city.js).
// By "name/line". Addison, Red Line: rebuilt 1994 with a plain tan brick house on the north side of Addison, under the
// tracks, and a lift to the island platform (https://www.chicago-l.org/stations/addison-howard.html,
// https://en.wikipedia.org/wiki/Addison_station_(CTA_Red_Line)).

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
