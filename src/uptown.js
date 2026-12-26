// Uptown at Lawrence Avenue (see src/sites.js).
// The Aragon Ballroom east of the Red Line, in place of the map's plain block on the same outline: a stucco front with
// arched windows, a tiled edge to the roof, doors under a marquee and an upright name board.
// The Green Mill's corner: an upright name board on the map's own building at Broadway. Plain lettering only; no logos
// and no pictures used.
//
// Sources (text only): https://en.wikipedia.org/wiki/Aragon_Ballroom_(Chicago) (stucco, Spanish style, Huszagh and
// Hill, a vertical sign and marquee); web search result summaries for the Green Mill (4802 N Broadway, facing east).
// Unconfirmed: every height, colour and ornament, the number of windows, and the size and place of both boards.
import { edges, panel, ledge, roof, made } from './museums.js';

const STUCCO = [222, 200, 164], TRIM = [190, 108, 72], TILE = [168, 74, 52], BASE = [150, 122, 100], DARK = [50, 46, 52], LIGHT = [240, 216, 150];
const A = [-2677.5, -8965.3, -2631.9, -8966.2, -2630.7, -8903.3, -2676.2, -8902.4];
const H = 14;

// a window with a round head, on wall w about s, from y0 to the head's spring at y1
function arch(b, w, s, half, y0, y1, fine) {
  const at = (u, y, o) => [w.a[0] + w.t[0] * u + w.out[0] * o, y, w.a[1] + w.t[1] * u + w.out[1] * o];
  const fan = (r, o, col) => {
    const n = fine ? 8 : 3;
    for (let i = 0; i < n; i++) {
      const p = i / n * Math.PI, q = (i + 1) / n * Math.PI;
      const P = at(s + Math.cos(p) * r, y1 + Math.sin(p) * r, o), Q = at(s + Math.cos(q) * r, y1 + Math.sin(q) * r, o), C = at(s, y1, o);
      b.tri(C, P, Q, col); b.tri(C, Q, P, col);
    }
  };
  panel(b, w, s - half - 0.3, s + half + 0.3, y0 - 0.3, y1, TRIM, 0.07);
  fan(half + 0.3, 0.07, TRIM);
  panel(b, w, s - half, s + half, y0, y1, DARK, 0.11);
  fan(half, 0.11, DARK);
}

// an upright board with letters one above the other: centre (x, z), seen from along the axis n
function upright(b, x, z, nx, nz, wide, y0, y1, text) {
  const ax = -nz, az = nx, half = wide / 2, t = 0.14; // the board's own width runs across n
  for (const s of [-1, 1]) { // its two narrow sides
    const e = [x + ax * half * s, z + az * half * s];
    b.both([e[0] - nx * t, y0, e[1] - nz * t], [e[0] + nx * t, y0, e[1] + nz * t], [e[0] + nx * t, y1, e[1] + nz * t], [e[0] - nx * t, y1, e[1] - nz * t], TRIM);
  }
  for (const y of [y0, y1]) b.both([x - ax * half - nx * t, y, z - az * half - nz * t], [x + ax * half - nx * t, y, z + az * half - nz * t], [x + ax * half + nx * t, y, z + az * half + nz * t], [x - ax * half + nx * t, y, z - az * half + nz * t], TRIM);
  for (const s of [-1, 1]) {
    const o = [x + nx * t * s, z + nz * t * s];
    b.both([o[0] - ax * half, y0, o[1] - az * half], [o[0] + ax * half, y0, o[1] + az * half], [o[0] + ax * half, y1, o[1] + az * half], [o[0] - ax * half, y1, o[1] - az * half], TRIM);
    b.signs.push({ c: [x + nx * (t + 0.03) * s, (y0 + y1) / 2, z + nz * (t + 0.03) * s], n: [nx * s, nz * s], w: wide - 0.16, h: y1 - y0 - 0.16, kind: 'board', lines: [...text] });
  }
}

function parts(b, fine) {
  for (const w of edges(A)) {
    b.wall(w.a, w.b, 0, H);
    panel(b, w, 0, w.l, 0, H, STUCCO);
    panel(b, w, 0, w.l, 0, 1.1, BASE, 0.05);
    ledge(b, w, 4.6, 5.1, 0.3, TRIM);
    ledge(b, w, H - 1.4, H - 0.9, 0.4, TRIM);
    ledge(b, w, H - 0.2, H + 0.5, 0.7, TILE);
    const n = Math.floor(w.l / 6.5), step = w.l / n;
    for (let i = 0; i < n; i++) arch(b, w, step * (i + 0.5), 1.4, 6.2, 9.8, fine);
    // the front on Lawrence Avenue: doors, a marquee and a gable
    if (w.a[1] > -8910 && w.b[1] > -8910) {
      const c = w.l / 2;
      for (let k = -3; k <= 3; k++) panel(b, w, c + k * 2.6 - 1, c + k * 2.6 + 1, 0, 3.2, DARK, 0.09);
      ledge(b, { ...w }, 3.7, 3.85, 0.1, LIGHT);
    }
  }
  roof(b, A, H + 0.02, TILE);
  // the marquee over the pavement and the gable above the middle of the front
  const x = -2653.5, z = -8902.85;
  for (const [y0, y1, d, col] of [[3.9, 4.15, 3, LIGHT], [4.15, 5.5, 2.9, TRIM]]) {
    b.both([x - 9, y0, z + d], [x + 9, y0, z + d], [x + 9, y1, z + d], [x - 9, y1, z + d], col);
    for (const e of [x - 9, x + 9]) b.both([e, y0, z], [e, y0, z + d], [e, y1, z + d], [e, y1, z], col);
  }
  b.both([x - 9, 5.5, z], [x + 9, 5.5, z], [x + 9, 5.5, z + 2.9], [x - 9, 5.5, z + 2.9], DARK);
  b.both([x - 9, 3.9, z], [x + 9, 3.9, z], [x + 9, 3.9, z + 3], [x - 9, 3.9, z + 3], LIGHT);
  b.signs.push({ c: [x, 4.83, z + 2.94], n: [0, 1], w: 14, h: 1.15, kind: 'board', lines: ['ARAGON'] });
  b.tri([x - 7, H + 0.4, z + 0.3], [x + 7, H + 0.4, z + 0.3], [x, H + 4, z + 0.3], STUCCO);
  b.tri([x + 7, H + 0.4, z + 0.3], [x - 7, H + 0.4, z + 0.3], [x, H + 4, z + 0.3], STUCCO);
  for (const s of [-1, 1]) b.bar([x + s * 7.2, z + 0.4], [x, z + 0.4], H + 0.4, H + 0.6, 0.3, TILE);
  // the upright board stands out from the front, read from along the street
  upright(b, -2668, z + 1.15, 1, 0, 1.7, 6, 13.2, 'ARAGON');
  // the Green Mill's, out from the east face of its building on Broadway
  upright(b, -2805.4, -8912, 0, 1, 1.15, 4.3, 10, 'GREEN MILL');
}

export const build = made(-2700, -8915, parts);
