// Garfield Park Conservatory (see src/sites.js): glass houses in place of the map's one brick block, within its
// outline. The tall Palm House with its haystack-shaped roof, the houses beside and behind it and the low stone
// entrance on the Central Park Avenue side. Opaque pale glass with white ribs; no interior, no pictures used.
//
// Sources (text only): https://en.wikipedia.org/wiki/Garfield_Park_Conservatory (Jens Jensen with Schmidt, Garden
// and Martin, 1906-07; the roofs shaped like haystacks; the Palm House is the first room).
// Unconfirmed, no source says: every height and width, which part of the outline is which house, the colours, the
// entrance's form, and whether the northern wings are glass.
import { edges, panel, ledge, roof, made } from './museums.js';

const PANE = [150, 184, 190], PANE2 = [166, 198, 200], RIB = [222, 228, 224], BASE = [176, 164, 142], STONE = [208, 198, 176];
const DOOR = [56, 62, 66], BRICK = [150, 98, 78], FLAT = [128, 124, 118];

// half the cross-section of a haystack roof: across (1 is the eave), up (1 is the crown)
const HAY = [[1, 0], [0.96, 0.24], [0.84, 0.52], [0.64, 0.76], [0.38, 0.92], [0, 1]];

// a glass house over the rectangle, its ridge along x or z: a base wall, glass walls to the eave, the curved roof
export function house(b, x0, z0, x1, z1, along, eave, rise, fine) {
  const ax = along === 'x', L = ax ? x1 - x0 : z1 - z0, half = (ax ? z1 - z0 : x1 - x0) / 2, mid = ax ? (z0 + z1) / 2 : (x0 + x1) / 2;
  const P = (s, c, y) => (ax ? [x0 + s, y, mid + c] : [mid + c, y, z0 + s]);
  const prof = [[-half, 1.2], [-half, eave], ...HAY.slice(1).map(([c, y]) => [-c * half, eave + y * rise])];
  for (let i = prof.length - 2; i >= 0; i--) prof.push([-prof[i][0], prof[i][1]]);
  const n = fine ? Math.max(2, Math.round(L / 3.2)) : 1, bay = L / n, rib = fine ? 0.22 : 0;
  for (let k = 0; k < n; k++) {
    const s0 = k * bay, s1 = s0 + bay;
    for (let i = 0; i + 1 < prof.length; i++) {
      const [c0, y0] = prof[i], [c1, y1] = prof[i + 1];
      b.both(P(s0 + rib, c0, y0), P(s1, c0, y0), P(s1, c1, y1), P(s0 + rib, c1, y1), k % 2 ? PANE2 : PANE);
      if (rib) b.both(P(s0, c0, y0), P(s0 + rib, c0, y0), P(s0 + rib, c1, y1), P(s0, c1, y1), RIB);
    }
  }
  // the gables
  for (const [s, o] of [[0, -1], [L, 1]]) {
    for (let i = 0; i + 1 < prof.length; i++) b.tri(P(s, prof[i][0], prof[i][1]), P(s, prof[i + 1][0], prof[i + 1][1]), P(s, 0, 1.2), PANE);
    if (!fine) continue;
    const t = s + o * 0.08;
    for (let c = -half + 2.4; c < half - 1; c += 2.4) {
      const u = Math.abs(c) / half;
      let i = 0; while (i + 2 < HAY.length && HAY[i + 1][0] > u) i++;
      const [a, ya] = HAY[i], [d, yd] = HAY[i + 1], top = eave + rise * (ya + (yd - ya) * (a - u) / (a - d));
      b.both(P(t, c - 0.08, 1.2), P(t, c + 0.08, 1.2), P(t, c + 0.08, top), P(t, c - 0.08, top), RIB);
    }
    for (const y of [eave, eave + rise * 0.52]) {
      const c = half * (y === eave ? 1 : 0.84);
      b.both(P(s + o * 0.12, -c, y - 0.1), P(s + o * 0.12, c, y - 0.1), P(s + o * 0.12, c, y + 0.1), P(s + o * 0.12, -c, y + 0.1), RIB);
    }
  }
  const ring = [x0, z0, x1, z0, x1, z1, x0, z1];
  for (const w of edges(ring)) { b.wall(w.a, w.b, 0, eave); panel(b, w, 0, w.l, 0, 1.2, BASE, 0.04); }
  // the ridge
  if (fine) for (let s = 0; s + 4 <= L; s += 4) b.both(P(s, -0.25, eave + rise + 0.05), P(s + 4, -0.25, eave + rise + 0.05), P(s + 4, 0, eave + rise + 0.8), P(s, 0, eave + rise + 0.8), RIB);
}

function plain(b, list, H, col, fine) {
  for (const w of edges(list)) {
    b.wall(w.a, w.b, 0, H);
    panel(b, w, 0, w.l, 0, H, col);
    ledge(b, w, H - 0.5, H + 0.3, 0.25, STONE);
    if (fine) for (let s = 2; s + 2 < w.l; s += 4) panel(b, w, s, s + 1.6, 1.4, Math.min(4, H - 1.4), DOOR, 0.05);
  }
  roof(b, list, H + 0.02, FLAT);
}

function parts(b, fine) {
  // the Palm House and the houses either side of it
  house(b, -7597, 266.5, -7556, 342, 'z', 7, 13, fine);
  house(b, -7647, 270.5, -7597.5, 303.5, 'x', 4.5, 7.5, fine);
  house(b, -7647, 304.5, -7597.5, 337.5, 'x', 4.5, 7.5, fine);
  // the houses behind
  house(b, -7695, 199, -7650, 260, 'z', 3.5, 4.5, fine);
  house(b, -7645, 205, -7610.5, 261, 'z', 3.5, 4.5, fine);
  plain(b, [-7612, 137, -7594, 137, -7594, 182, -7601, 182, -7601, 191, -7561, 191, -7561, 197, -7594, 197, -7594, 266, -7608, 266, -7609, 182, -7612, 182], 6.5, BRICK, fine);
  plain(b, [-7594, 221, -7579, 221, -7579, 239, -7594, 239], 5, BRICK, fine);
  // the entrance: a stone front with a gable and three doors, facing east
  plain(b, [-7555.5, 282, -7540, 282, -7540, 325, -7555.5, 325], 6, STONE, false);
  const x = -7539.9;
  b.tri([x, 6.3, 292], [x, 6.3, 315], [x, 9.5, 303.5], STONE);
  b.tri([x, 6.3, 315], [x, 6.3, 292], [x, 9.5, 303.5], STONE);
  for (const z of [297.5, 302, 306.5]) b.both([x, 0, z], [x, 0, z + 3], [x, 3.6, z + 3], [x, 3.6, z], DOOR);
  if (fine) b.signs.push({ c: [-7539.8, 4.7, 303.5], n: [1, 0], w: 18, h: 0.9, kind: 'carved', lines: ['GARFIELD PARK CONSERVATORY'] });
}

export const build = made(-7610, 260, parts);
