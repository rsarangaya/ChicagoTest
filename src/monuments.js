// Two small landmarks (see src/sites.js).
// The Chinatown gate over Wentworth Avenue at Cermak Road, in place of the map's plain posts and beam: red posts, a
// name board and three green tiled roofs with raised corners, the middle one highest.
// The Illinois Centennial Monument in Logan Square: a Doric column with an eagle on a round stepped base. The reliefs
// round the base are a plain band. No pictures used.
//
// Sources (text only): https://en.wikipedia.org/wiki/Illinois_Centennial_Monument (21 m Doric column, eagle,
// Tennessee marble, reliefs round the base); web search result summaries for the gate (Peter Fung, 1975, a pagoda
// roof, Chinese characters above the roadway, read as "the world belongs to the commonwealth").
// Unconfirmed: the gate's every size and colour and the exact characters painted here; the column's thickness, base
// and eagle, and its exact spot (taken from the paths of the square).
import { made } from './museums.js';

const RED = [164, 44, 36], GOLD = [214, 168, 72], GREEN = [52, 122, 88], GREEN2 = [66, 142, 102], STONE = [178, 170, 156];
const MARBLE = [222, 212, 200], MARBLE2 = [208, 196, 186], BAND = [188, 176, 160], BRONZE = [150, 118, 82];

// a box from (x0, y0, z0) to (x1, y1, z1)
function box(b, x0, y0, z0, x1, y1, z1, col) {
  b.both([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], col);
  b.both([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], col);
  b.both([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], col);
  b.both([x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0], col);
  b.both([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], col);
}

// a tiled roof along x with its corners turned up
function eaves(b, x0, x1, z, depth, y, rise, fine) {
  const rx0 = x0 + (x1 - x0) * 0.14, rx1 = x1 - (x1 - x0) * 0.14, top = y + rise;
  box(b, x0 + 0.4, y - 0.45, z - depth * 0.55, x1 - 0.4, y - 0.05, z + depth * 0.55, GOLD);
  const n = fine ? Math.max(4, Math.round((x1 - x0) / 0.7)) : 1;
  const lift = (t) => 0.9 * Math.pow(Math.abs(t * 2 - 1), 4);
  for (const s of [-1, 1]) {
    for (let i = 0; i < n; i++) {
      const a = i / n, c = (i + 1) / n;
      b.both([x0 + (x1 - x0) * a, y + (fine ? lift(a) : 0), z + s * depth], [x0 + (x1 - x0) * c, y + (fine ? lift(c) : 0), z + s * depth],
        [rx0 + (rx1 - rx0) * c, top, z], [rx0 + (rx1 - rx0) * a, top, z], i % 2 ? GREEN2 : GREEN);
    }
  }
  for (const [e, r, l] of [[x0, rx0, lift(0)], [x1, rx1, lift(1)]]) b.tri([e, y + (fine ? l : 0), z - depth], [e, y + (fine ? l : 0), z + depth], [r, top, z], GREEN);
  for (const [e, r, l] of [[x0, rx0, lift(0)], [x1, rx1, lift(1)]]) b.tri([e, y + (fine ? l : 0), z + depth], [e, y + (fine ? l : 0), z - depth], [r, top, z], GREEN);
  box(b, rx0 - 0.1, top - 0.1, z - 0.18, rx1 + 0.1, top + 0.3, z + 0.18, GOLD);
  if (fine) for (const x of [rx0, rx1]) box(b, x - 0.2, top + 0.3, z - 0.15, x + 0.2, top + 0.9, z + 0.15, GOLD);
}

function gateParts(b, fine) {
  const Z = 4042.9, W = -506.5, E = -491.6, M = (W + E) / 2;
  for (const x of [W, E]) {
    box(b, x - 0.9, 0, Z - 1.3, x + 0.9, 1.1, Z + 1.3, STONE);
    for (const dz of [-0.75, 0.75]) box(b, x - 0.38, 1.1, Z + dz - 0.38, x + 0.38, 7.9, Z + dz + 0.38, RED);
    b.c.post(x, Z, 1.2, 8);
  }
  box(b, W - 0.5, 5.4, Z - 0.6, E + 0.5, 6, Z + 0.6, RED);
  box(b, W + 0.4, 6, Z - 0.3, E - 0.4, 7.4, Z + 0.3, GOLD);
  box(b, W - 0.5, 7.4, Z - 0.6, E + 0.5, 7.9, Z + 0.6, RED);
  box(b, M - 3.6, 7.9, Z - 0.4, M + 3.6, 9, Z + 0.4, RED);
  eaves(b, W - 2, M - 3.4, Z, 1.8, 8.5, 1.3, fine);
  eaves(b, M + 3.4, E + 2, Z, 1.8, 8.5, 1.3, fine);
  eaves(b, M - 5, M + 5, Z, 2.1, 9.6, 1.7, fine);
  if (fine) for (const s of [-1, 1]) b.signs.push({ c: [M, 6.7, Z + s * 0.36], n: [0, s], w: 6.4, h: 1.15, kind: 'carved', lines: ['天 下 為 公'] });
}

// a ring of n sides about (x, z), from radius r0 at y0 to r1 at y1
function ring(b, x, z, n, r0, y0, r1, y1, col, col2 = col) {
  const P = (i, r, y) => [x + Math.cos(i / n * Math.PI * 2) * r, y, z + Math.sin(i / n * Math.PI * 2) * r];
  for (let i = 0; i < n; i++) b.quad(P(i + 1, r0, y0), P(i, r0, y0), P(i, r1, y1), P(i + 1, r1, y1), i % 2 ? col : col2);
}

function columnParts(b, fine) {
  const x = -6737.9, z = -4375.4, n = fine ? 20 : 8;
  // two round steps, the drum with its band of reliefs, the shaft, the capital
  ring(b, x, z, n, 4.2, 0, 4.2, 0.45, STONE); ring(b, x, z, n, 4.2, 0.45, 3.4, 0.45, STONE);
  ring(b, x, z, n, 3.4, 0.45, 3.4, 0.9, STONE); ring(b, x, z, n, 3.4, 0.9, 2.5, 0.9, STONE);
  ring(b, x, z, n, 2.5, 0.9, 2.5, 1.7, MARBLE);
  ring(b, x, z, n, 2.4, 1.7, 2.4, 3.5, BAND, MARBLE2);
  ring(b, x, z, n, 2.6, 3.5, 2.6, 3.9, MARBLE); ring(b, x, z, n, 2.6, 3.5, 2.4, 3.5, MARBLE); ring(b, x, z, n, 2.6, 3.9, 1.6, 3.9, MARBLE);
  ring(b, x, z, n, 1.6, 3.9, 1.22, 19.4, MARBLE, fine ? MARBLE2 : MARBLE); // the flutes
  ring(b, x, z, n, 1.22, 19.4, 1.75, 20.2, MARBLE);
  box(b, x - 1.85, 20.2, z - 1.85, x + 1.85, 20.8, z + 1.85, MARBLE);
  // the eagle, wings half open
  ring(b, x, z, 8, 0.8, 20.8, 0.55, 21.6, MARBLE);
  ring(b, x, z, 8, 0.35, 21.6, 0.6, 22.4, BRONZE); ring(b, x, z, 8, 0.6, 22.4, 0.25, 23.1, BRONZE);
  box(b, x - 0.2, 23.1, z - 0.1, x + 0.2, 23.5, z + 0.45, BRONZE);
  for (const s of [-1, 1]) {
    b.both([x + s * 0.45, 21.9, z], [x + s * 1.9, 23, z - 0.2], [x + s * 1.7, 23.7, z - 0.2], [x + s * 0.4, 22.8, z], BRONZE);
  }
  b.c.post(x, z, 2.9, 4);
}

export const chinatownGate = made(-499, 4043, gateParts);
export const loganColumn = made(-6738, -4375, columnParts);
