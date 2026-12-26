// The Museum of Science and Industry (see src/sites.js), the Palace of Fine Arts of 1893 in Jackson Park: the long
// limestone front with its columns, the porticoes north and south with their steps, the great dome and the two small
// ones, on the map's own outline and in the map's stead. The caryatids are drawn as plain columns (they are
// sculpture); no logos, no pictures used.
//
// Sources (text only): https://en.wikipedia.org/wiki/Museum_of_Science_and_Industry_(Chicago) (Beaux-Arts front
// recast in limestone, the central dome roofed in tile, the south portico with its steps to the lagoon).
// Unconfirmed, no source says: every height, the colours, the small domes' size, the order and number of columns.
import { column } from './soldierfield.js';
import { edges, panel, ledge, roof, stair, pediment, made } from './museums.js';

const STONE = [214, 204, 182], STONE2 = [230, 222, 202], BASE = [178, 166, 146], DARK = [56, 58, 66];
const TILE = [150, 160, 128], TILE2 = [170, 178, 146], ROOF = [160, 152, 136];

// the parts of the outline, each with its height
const CENTRE = [3646, 10919, 3656, 10918, 3656, 10950, 3646, 10951, 3647, 10983, 3595, 10984, 3595, 10990, 3588, 10991, 3588, 10994, 3571, 10995, 3555, 10995, 3555, 10991, 3546, 10991, 3546, 10985, 3494, 10986, 3494, 10953, 3483, 10953, 3483, 10921, 3493, 10921, 3492, 10888, 3544, 10887, 3544, 10881, 3553, 10881, 3553, 10877, 3585, 10877, 3585, 10880, 3593, 10880, 3593, 10887, 3645, 10886, 3645, 10919];
const WEST = [3395, 10854, 3398, 10854, 3398, 10838, 3423, 10837, 3423, 10834, 3440, 10834, 3440, 10838, 3466, 10837, 3466, 10853, 3469, 10853, 3469, 10862, 3466, 10862, 3466, 10879, 3440, 10879, 3440, 10882, 3424, 10882, 3424, 10880, 3398, 10880, 3398, 10864, 3395, 10864];
const EAST = [3668, 10850, 3672, 10850, 3671, 10833, 3696, 10833, 3698, 10830, 3714, 10830, 3714, 10833, 3739, 10833, 3739, 10849, 3742, 10848, 3743, 10858, 3739, 10858, 3740, 10875, 3714, 10874, 3714, 10878, 3697, 10878, 3697, 10875, 3672, 10875, 3672, 10860, 3668, 10860];
const ANNEX = [3690, 10935, 3740, 10934, 3740, 10982, 3690, 10983];
const LINKS = [
  [3455, 10879, 3466, 10879, 3466, 10891, 3492, 10890, 3492, 10901, 3455, 10901],
  [3645, 10888, 3672, 10888, 3672, 10875, 3683, 10875, 3683, 10900, 3676, 10903, 3645, 10899],
  [3676, 10901, 3679, 10901, 3679, 10948, 3690, 10948, 3690, 10951, 3676, 10951],
];

// walls of one part: base, a wall with windows between engaged columns, entablature, attic
function block(b, list, H, fine, orders = true) {
  for (const w of edges(list)) {
    b.wall(w.a, w.b, 0, H);
    panel(b, w, 0, w.l, 0, H, STONE);
    panel(b, w, 0, w.l, 0, 3, BASE, 0.06);
    ledge(b, w, 3, 3.5, 0.4, STONE2);
    ledge(b, w, H - 4, H - 2.6, 0.7, STONE2);
    ledge(b, w, H, H + 0.8, 0.4, STONE2);
    if (!fine || !orders || w.l < 8) continue;
    const n = Math.floor(w.l / 5.4), step = w.l / n;
    for (let i = 0; i < n; i++) {
      const c = step * (i + 0.5);
      panel(b, w, c - 1.2, c + 1.2, 5, H - 5, STONE2, 0.07);
      panel(b, w, c - 0.9, c + 0.9, 5.3, H - 5.3, DARK, 0.11);
      panel(b, w, c - 0.8, c + 0.8, 0.8, 2.3, DARK, 0.1);
      panel(b, w, c - 0.8, c + 0.8, H - 2.1, H - 0.7, DARK, 0.09);
    }
    for (let i = 0; i <= n; i++) {
      const s = Math.min(w.l - 0.6, Math.max(0.6, step * i)), x = w.a[0] + w.t[0] * s + w.out[0] * 0.3, z = w.a[1] + w.t[1] * s + w.out[1] * 0.3;
      column(b, x, z, 3.5, H - 4, 0.55, 8);
    }
  }
  roof(b, list, H + 0.05, ROOF);
}

// a drum with windows and a tiled dome with its lantern
function dome(b, x, z, r, y0, drum, rise, fine) {
  const N = fine ? 24 : 10, K = fine ? 6 : 3;
  const P = (i, rr, y) => [x + Math.cos(i / N * Math.PI * 2) * rr, y, z + Math.sin(i / N * Math.PI * 2) * rr];
  const ring = (ra, ya, rb, yb, col, col2 = col) => { for (let i = 0; i < N; i++) b.quad(P(i + 1, ra, ya), P(i, ra, ya), P(i, rb, yb), P(i + 1, rb, yb), i % 2 ? col : col2); };
  ring(r * 1.12, y0, r * 1.12, y0 + 2, BASE);
  ring(r * 1.12, y0 + 2, r, y0 + 2, STONE2);
  ring(r, y0 + 2, r, y0 + drum, STONE);
  if (fine) for (let i = 0; i < N; i += 2) {
    const a = P(i + 0.25, r + 0.08, 0), c = P(i + 0.75, r + 0.08, 0), lo = y0 + 3, hi = y0 + drum - 1.6;
    b.both([a[0], lo, a[2]], [c[0], lo, c[2]], [c[0], hi, c[2]], [a[0], hi, a[2]], DARK);
    column(b, P(i + 1.5, r + 0.6, 0)[0], P(i + 1.5, r + 0.6, 0)[2], y0 + 2, y0 + drum - 0.6, 0.45, 6);
  }
  ring(r * 1.1, y0 + drum - 0.6, r * 1.1, y0 + drum + 0.4, STONE2);
  ring(r * 1.1, y0 + drum + 0.4, r * 0.96, y0 + drum + 0.4, STONE2);
  const base = y0 + drum + 0.4;
  for (let k = 0; k < K; k++) {
    const e = k / K * Math.PI / 2, f = (k + 1) / K * Math.PI / 2, top = 0.18;
    ring(r * 0.96 * Math.max(top, Math.cos(e)), base + Math.sin(e) * rise, r * 0.96 * Math.max(top, Math.cos(f)), base + Math.sin(f) * rise, TILE, TILE2);
  }
  ring(r * 0.2, base + rise, r * 0.17, base + rise + r * 0.22, STONE);
  ring(r * 0.21, base + rise + r * 0.22, 0.05, base + rise + r * 0.42, TILE, TILE2);
}

// a front with free columns under a pediment, and steps up to it. dir: +1 south, -1 north
function portico(b, x0, x1, z, dir, n, fine) {
  const land = z + dir * 5.5, back = z - dir * 5; // the landing runs back to the walls set in behind the front
  b.floor([x0, 3, back], [x1, 3, back], [x1, 3, land], [x0, 3, land], STONE2, 1);
  b.both([x0, 0, land], [x1, 0, land], [x1, 3, land], [x0, 3, land], BASE);
  stair(b, x0 + 2, x1 - 2, land + dir * 7, land, 3, fine ? 12 : 3, STONE2);
  for (const x of [x0, x1]) { b.both([x, 0, back], [x, 0, land], [x, 3, land], [x, 3, back], BASE); b.wall([x, back], [x, land], 0, 4); }
  for (let i = 0; i < n; i++) {
    const x = x0 + 1.6 + (x1 - x0 - 3.2) * i / (n - 1);
    column(b, x, z + dir * 3.6, 3, 15, 0.95, fine ? 12 : 4);
    b.c.post(x, z + dir * 3.6, 0.85, 15);
  }
  pediment(b, x0, x1, z + dir * 5, z, 15, (x1 - x0) * 0.09);
  if (!fine) return;
  for (const k of [0.3, 0.5, 0.7]) {
    const x = x0 + (x1 - x0) * k;
    b.both([x - 1.4, 3, z + dir * 0.12], [x + 1.4, 3, z + dir * 0.12], [x + 1.4, 9, z + dir * 0.12], [x - 1.4, 9, z + dir * 0.12], DARK);
  }
}

function parts(b, fine) {
  block(b, CENTRE, 19, fine);
  block(b, WEST, 17, fine);
  block(b, EAST, 17, fine);
  block(b, ANNEX, 13, fine);
  for (const l of LINKS) block(b, l, 9, fine, false);
  // the crossing under the great dome stands above the roof
  block(b, [3547, 10912, 3591, 10912, 3591, 10958, 3547, 10958], 26, fine, false);
  dome(b, 3569, 10935, 20, 26, 11, 17, fine);
  dome(b, 3431, 10858, 9, 17, 5.5, 7.5, fine);
  dome(b, 3705, 10854, 9, 17, 5.5, 7.5, fine);
  portico(b, 3546, 3595, 10995, 1, 10, fine);
  portico(b, 3553, 3585, 10877, -1, 6, fine);
  portico(b, 3419, 3445, 10882, 1, 6, fine);
  portico(b, 3693, 3719, 10878, 1, 6, fine);
  if (fine) for (const [z, dz] of [[11000.1, 1], [10871.9, -1]]) b.signs.push({ c: [3569.5, 16.1, z], n: [0, dz], w: 26, h: 1, kind: 'carved', lines: ['MUSEUM OF SCIENCE AND INDUSTRY'] });
}

export const build = made(3569, 10915, parts);
