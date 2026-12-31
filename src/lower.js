// The lower streets (Lower Wacker and its neighbours, tools/lower.py): one level under the ground, whose own surface
// stays as their roof. Floor, walls on its outline, columns, lamps and paint, all in the tile's mesh and collision.
// Lamps and walls give their own light (S.lit: uv.x is its share), so nothing here needs a light or a draw call.
import { S } from './city.worker.js';
import { LOWER } from './lower_data.js';
import { RAMPS } from './portals.js';

export const FLOOR = -4.9, ROOF = -0.6;
const ASPHALT = [90, 85, 80], SOFFIT = [96, 91, 84], CONCRETE = [176, 170, 158], DADO = [96, 92, 86];
const PAINTED = [196, 160, 52], SIDES = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
const YELLOW = [222, 170, 40], WHITE = [222, 222, 214], LAMP = [255, 208, 140];
const mouths = RAMPS.filter((r) => r[10]);
// (dx, dz) leads in from a mouth: no wall across it, nor along the ramp's last metres
const atMouth = (x, z) => mouths.some(([px, pz, dx, dz, , w]) => {
  const u = (x - px) * dx + (z - pz) * dz, v = Math.abs((x - px) * dz - (z - pz) * dx);
  return u > -9 && u < 1.5 && v < w / 2 + 0.8;
});
// an edge along a tile line is where the floor was cut, not a wall
const cut = (ax, az, bx, bz) => (ax === bx && ax % 5120 === 0) || (az === bz && az % 5120 === 0);

// a quad lit by itself: corners in order, seen from the side the normal points to
function glow(m, q, nx, ny, nz, rgb, share) {
  const k = m.count;
  for (const p of q) m.vert(p[0], p[1], p[2], nx, ny, nz, share, 0, ...rgb, S.lit);
  m.ix.push(k, k + 1, k + 2, k, k + 2, k + 3);
}

export function meshLower(m, col, t) {
  const tile = LOWER[`${Math.floor(t.x0 / 512)}_${Math.floor(t.z0 / 512)}`];
  if (!tile) return;
  for (const rings of tile.f) {
    const coords = [], holes = [];
    for (const r of rings) {
      if (coords.length) holes.push(coords.length / 2);
      for (const v of r) coords.push(v / 10);
      for (let i = 0; i < r.length; i += 2) {
        const j = (i + 2) % r.length;
        if (cut(r[i], r[i + 1], r[j], r[j + 1])) continue;
        const ax = r[i] / 10, az = r[i + 1] / 10, bx = r[j] / 10, bz = r[j + 1] / 10;
        const l = Math.hypot(bx - ax, bz - az);
        if (l < 0.05) continue;
        // long straight stretches are cut so that a mouth only opens its own width
        const near = mouths.some(([px, pz]) => Math.hypot((ax + bx) / 2 - px, (az + bz) / 2 - pz) < l / 2 + 12);
        for (let k = 0, n = near ? Math.ceil(l / 2) : 1; k < n; k++) {
          const x0 = ax + (bx - ax) * k / n, z0 = az + (bz - az) * k / n, x1 = ax + (bx - ax) * (k + 1) / n, z1 = az + (bz - az) * (k + 1) / n;
          if (atMouth((x0 + x1) / 2, (z0 + z1) / 2)) continue;
          // the floor is on the left of a ring's way round (holes run the other way): the wall faces it
          m.wall(x1, z1, x0, z0, FLOOR, FLOOR + 1.1, 0.12, 0.12, 0, 0, ...DADO, S.lit);
          m.wall(x1, z1, x0, z0, FLOOR + 1.1, ROOF, 0.3, 0.3, 0, 0, ...CONCRETE, S.lit);
          col.wall(x0, z0, x1, z1, FLOOR, ROOF);
        }
      }
    }
    m.flat(coords, holes, FLOOR, 1, ...ASPHALT, S.asphalt, col);
    m.flat(coords, holes, ROOF, -1, ...SOFFIT, S.under, col);
  }
  for (let i = 0; i < tile.c.length; i += 2) {
    const x = tile.c[i] / 10, z = tile.c[i + 1] / 10;
    // four sides each, and no ends: nobody sees them
    for (const [y0, y1, h, rgb, st] of [[FLOOR, FLOOR + 1.2, 0.26, PAINTED, S.plain], [FLOOR + 1.2, ROOF, 0.24, CONCRETE, S.stone]]) {
      for (let k = 0; k < 4; k++) {
        const [a, b] = SIDES[k], [c, d] = SIDES[(k + 1) % 4];
        m.wall(x + a * h, z + b * h, x + c * h, z + d * h, y0, y1, 0, 0, 0, 0, ...rgb, st);
        if (y0 === FLOOR) col.wall(x + a * h, z + b * h, x + c * h, z + d * h, FLOOR, ROOF);
      }
    }
  }
  for (let i = 0; i < tile.l.length; i += 4) {
    const x = tile.l[i] / 10, z = tile.l[i + 1] / 10, dx = tile.l[i + 2] / 100, dz = tile.l[i + 3] / 100;
    const P = (a, b, y) => [x + dx * a - dz * b, y, z + dz * a + dx * b];
    const y = ROOF - 0.12;
    glow(m, [P(-0.8, -0.2, y), P(0.8, -0.2, y), P(0.8, 0.2, y), P(-0.8, 0.2, y)], 0, -1, 0, LAMP, 1);
    for (const k of [-1, 1]) glow(m, [P(-0.8 * k, 0.2 * k, y), P(0.8 * k, 0.2 * k, y), P(0.8 * k, 0.2 * k, ROOF), P(-0.8 * k, 0.2 * k, ROOF)], -dz * k, 0, dx * k, LAMP, 1);
  }
  const Y = FLOOR + 0.012;
  for (const line of tile.p) {
    const colour = line[0] === 1 ? YELLOW : WHITE, broken = line[0] === 2;
    let s = 0;
    for (let i = 1; i + 3 < line.length; i += 2) {
      const ax = line[i] / 10, az = line[i + 1] / 10, l = Math.hypot(line[i + 2] / 10 - ax, line[i + 3] / 10 - az);
      if (l < 0.02) continue;
      const tx = (line[i + 2] / 10 - ax) / l, tz = (line[i + 3] / 10 - az) / l, px = -tz * 0.07, pz = tx * 0.07;
      // dashes 3 m long every 9 m, counted along the whole line
      for (let u = broken ? Math.floor(s / 9) * 9 - s : 0; u < l; u += broken ? 9 : l) {
        const a = Math.max(0, u), b = Math.min(l, broken ? u + 3 : l);
        if (b - a < 0.05) continue;
        const p = [ax + tx * a + px, Y, az + tz * a + pz], q = [ax + tx * a - px, Y, az + tz * a - pz];
        const r = [ax + tx * b - px, Y, az + tz * b - pz], w = [ax + tx * b + px, Y, az + tz * b + pz];
        m.tri(p, q, r, ...colour, S.paint);
        m.tri(p, r, w, ...colour, S.paint);
      }
      s += l;
    }
  }
}
