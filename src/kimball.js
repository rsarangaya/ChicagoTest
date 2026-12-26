// What Kimball has beside the city build's platform and station house: the east platform's floor, the inspection shop
// east of it (where it does not stand on the platform), bumpers at the end of the tracks and trains laid up in the yard.
// Built by src/sites.worker.js, like the ballpark; the canopies and signs are stations.js's (tools/kimball.mjs).
import { Build } from './wrigley.js';
import { STATIONS } from './cta.js';
import { YARDS } from './yards.js';

const OX = -7190, OZ = -8720;
const CONCRETE = [168, 164, 154], EDGE = [122, 116, 106], TRIM = [90, 58, 46], SHOP = [150, 146, 136], ROOF = [96, 96, 98];
const DOOR = [66, 70, 76], GLASS = [70, 92, 108], BUMPER = [196, 160, 40], DARK = [40, 42, 46];
const STEEL = [186, 190, 196], WINDOWS = [44, 56, 72], BOGIE = [34, 34, 36], BROWN = [98, 54, 27];

function platform(b) {
  const pl = STATIONS.find((s) => s.name === 'Kimball').platforms[1], F = pl.floor;
  const at = (n, off) => [pl.axis[n * 2] - pl.dirz * off * pl.side, pl.axis[n * 2 + 1] + pl.dirx * off * pl.side];
  const p = (q, y) => [q[0], y, q[1]];
  const inner = [at(0, 1.6), at(20, 1.6)], outer = [at(0, 1.6 + pl.w), at(20, 1.6 + pl.w)];
  b.floor(p(inner[0], F), p(inner[1], F), p(outer[1], F), p(outer[0], F), CONCRETE, 1);
  const ring = [inner[0], inner[1], outer[1], outer[0]];
  for (let i = 0; i < 4; i++) {
    const q = ring[i], r = ring[(i + 1) % 4];
    b.both(p(q, 0), p(r, 0), p(r, F), p(q, F), EDGE);
    if (i !== 3) b.wall([q[0], q[1]], [r[0], r[1]], 0, F - 0.4); // the north end is where the steps are
  }
  for (const [fx, fz, tx, tz, w] of pl.flights) {
    for (let i = 0; i < 4; i++) {
      const z = fz + (tz - fz) * i / 4, x = fx + (tx - fx) * i / 4, y = F * (i + 1) / 4;
      b.floor(p([x - w / 2, z], y), p([x + w / 2, z], y), p([x + w / 2, tz], y), p([x - w / 2, tz], y), EDGE, 1);
      b.both(p([x - w / 2, z], 0), p([x + w / 2, z], 0), p([x + w / 2, z], y), p([x - w / 2, z], y), EDGE);
    }
  }
  for (let z = 4; z < pl.len - 2; z += 9) { // canopy posts down the middle
    const q = [pl.axis[0] + pl.dirx * z - pl.dirz * pl.side * 3.1, pl.axis[1] + pl.dirz * z + pl.dirx * pl.side * 3.1];
    b.post(q[0], q[1], F, F + 3.6, 0.1, TRIM);
  }
}

// the inspection shop: a plain low hall with doors where the tracks run into it
const HALL = [[-7211.6, -8787], [-7180.9, -8782], [-7178.9, -8684], [-7185, -8678], [-7200, -8677], [-7201, -8659], [-7208.6, -8659]];
function shop(b, far) {
  const H = 7.5, ring = HALL.map(([x, z]) => [x, z]);
  const centre = [ring.reduce((s, q) => s + q[0], 0) / ring.length, ring.reduce((s, q) => s + q[1], 0) / ring.length];
  for (let i = 0; i < ring.length; i++) {
    let q = ring[i], r = ring[(i + 1) % ring.length];
    const nx = r[1] - q[1], nz = q[0] - r[0];
    if (nx * ((q[0] + r[0]) / 2 - centre[0]) + nz * ((q[1] + r[1]) / 2 - centre[1]) < 0) [q, r] = [r, q];
    b.quad([r[0], 0, r[1]], [q[0], 0, q[1]], [q[0], H, q[1]], [r[0], H, r[1]], SHOP);
    if (!far) b.wall(q, r, 0, H);
  }
  // roof: a fan from a point inside
  for (let i = 0; i < ring.length; i++) {
    const q = ring[i], r = ring[(i + 1) % ring.length];
    b.floor([centre[0], H + 0.05, centre[1]], [q[0], H, q[1]], [r[0], H, r[1]], [centre[0], H + 0.05, centre[1]], ROOF, far ? 0 : 1);
  }
  if (far) return;
  const face = (x, z, out, w, y0, y1, col) => { // a panel on a wall that looks along +-z
    const a = [x - w / 2, y0, z + out * 0.08], c = [x + w / 2, y1, z + out * 0.08];
    b.both(a, [c[0], y0, a[2]], c, [a[0], y1, c[2]], col);
  };
  for (const x of [-7206.8, -7202.6]) face(x, -8659, 1, 3.4, 0, 4.4, DOOR);
  for (const x of [-7196, -7190, -7184]) face(x, x > -7185 ? -8678 : -8677.5, 1, 3.6, 0, 4.4, DOOR);
  for (let x = -7207; x < -7183; x += 4) face(x, -8786.8 + (x + 7211.6) * 5 / 30.7, -1, 2.4, 4.6, 6, GLASS);
}

function bumpers(b) {
  for (const x of [-7227.45, -7220.9, -7216.85]) {
    const c = [x, -8794.6];
    b.bar([c[0] - 1, c[1]], [c[0] + 1, c[1]], 0.55, 1.05, 0.35, BUMPER);
    for (const k of [-0.72, 0.72]) b.post(c[0] + k, c[1], 0.12, 0.8, 0.12, DARK);
    b.wall([c[0] - 1.2, c[1]], [c[0] + 1.2, c[1]], 0, 1.1);
  }
}

// a laid-up car from a to b (x, z): body, window band, roof, bogies and brown ends
function car(b, a, c, far) {
  const l = Math.hypot(c[0] - a[0], c[1] - a[1]), dx = (c[0] - a[0]) / l, dz = (c[1] - a[1]) / l;
  const along = (s) => [a[0] + dx * s, a[1] + dz * s];
  b.bar(along(0.15), along(l - 0.15), 1.15, 2.2, 2.7, STEEL);
  b.bar(along(0.15), along(l - 0.15), 2.2, 3.1, 2.66, WINDOWS);
  b.bar(along(0.15), along(l - 0.15), 3.1, 3.6, 2.7, STEEL);
  for (const s of [0.05, l - 0.35]) b.bar(along(s), along(s + 0.3), 1.15, 3.55, 2.76, BROWN);
  if (!far) for (const s of [1.6, l - 4.2]) b.bar(along(s), along(s + 2.6), 0.2, 1.15, 2, BOGIE);
  if (!far) b.wall(along(0), along(l), 0, 3.6);
}

// up to two cars on each long straight yard track east of the shop
function trains(b, far) {
  // a train laid up on track 3, beside the island platform
  for (let k = 0; k < 4; k++) {
    const at = (z) => [-7213.8 + (z + 8658) * 3 / 128, z], z = -8782 + k * 15.1;
    car(b, at(z), at(z + 14.6), far);
  }
  let cars = 0, track = 0;
  for (const p of YARDS) {
    for (let i = 0; i + 3 < p.length && cars < 32; i += 2) {
      const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 3], l = Math.hypot(bx - ax, bz - az);
      if (ax < -7146 || ax > -7095 || az > -8555 || az < -8800 || l < 60 || Math.abs(bx - ax) > 0.1 * l) continue;
      if (track++ % 2) continue;
      const n = 2 + (track % 3), dx = (bx - ax) / l, dz = (bz - az) / l, from = 6 + (track * 7) % 20;
      for (let k = 0; k < n && from + (k + 1) * 15.1 < l; k++, cars++) {
        const s = from + k * 15.1;
        car(b, [ax + dx * s, az + dz * s], [ax + dx * (s + 14.6), az + dz * (s + 14.6)], far);
      }
    }
  }
}

export function* build() {
  const near = new Build(), far = new Build();
  platform(near);
  shop(near, false); shop(far, true);
  yield;
  bumpers(near);
  trains(near, false); trains(far, true);
  return { origin: [OX, OZ], near: near.m.arrays(OX, OZ), far: far.m.arrays(OX, OZ), col: near.c.build(), signs: [] };
}
