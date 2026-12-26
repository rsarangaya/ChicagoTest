// The Calumet River's bridges and the Chicago Skyway's (see src/sites.js). The road decks are the map's and stay; added
// are the bascule bridges' trusses, girders, piers and bridge houses at 92nd (Ewing), 95th, 100th and 106th Streets, the
// vertical lift bridges of the railways and of Torrence Avenue, and the Skyway's cantilever through truss over the river.
//
// Sources (text only, web search result summaries): the Library of Congress HAER record of the Skyway (a 650 ft
// cantilever Warren through truss, about 1,300 ft in all, the deck some 125 ft over the water);
// https://www.chicago.gov (the four city bridges are bascules; 2007 landmark report on the lift bridges);
// https://encyclopedia.chicagohistory.org/pages/300042.html (lift towers almost 190 ft, one span standing open);
// https://structurae.net (95th Street: a 1958 double-leaf bascule); WJE (106th Street: each leaf two riveted trusses).
// Where the bridges and bridge houses stand is the map's. Unconfirmed, estimates all: truss and tower shapes and panel
// counts, pier sizes, every colour, the bridge houses' look, which of the lift spans stands raised, and the Skyway
// truss's depths. The game's Skyway deck is 23 m over the water, not 38: the road's height is the map build's.
import { Build } from './wrigley.js';
import { made } from './museums.js';

const RED = [142, 70, 56], RED2 = [112, 56, 46], STEEL = [112, 122, 132], STEEL2 = [88, 96, 106], RUST = [120, 92, 74], DARK = [50, 52, 58];
const STONE = [178, 170, 154], STONE2 = [140, 134, 122], BRICK = [170, 112, 82], ROOF = [96, 132, 116], GLASS = [56, 74, 92], TIE = [84, 66, 50];
const SKY = [86, 102, 116], SKY2 = [68, 82, 96];

// a square bar from p to q ([x, y, z]), t thick
function beam(b, p, q, t, col) {
  const d = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], l = Math.hypot(...d);
  if (l < 0.05) return;
  const flat = Math.hypot(d[0], d[2]);
  // u: level and across the bar; v: across both
  const u = flat > 1e-3 ? [-d[2] / flat * t / 2, 0, d[0] / flat * t / 2] : [t / 2, 0, 0];
  const v = [(d[1] * u[2] - d[2] * u[1]) / l, (d[2] * u[0] - d[0] * u[2]) / l, (d[0] * u[1] - d[1] * u[0]) / l];
  const at = (o, i, j) => [o[0] + u[0] * i + v[0] * j, o[1] + u[1] * i + v[1] * j, o[2] + u[2] * i + v[2] * j];
  const c = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
  for (let k = 0; k < 4; k++) {
    const [i, j] = c[k], [m, n] = c[(k + 1) % 4];
    b.quad(at(p, m, n), at(p, i, j), at(q, i, j), at(q, m, n), col);
  }
}

// a line across the river from a to c: at(s, y, o) is s metres along it, o to its right
function axis(a, c) {
  const l = Math.hypot(c[0] - a[0], c[1] - a[1]), ux = (c[0] - a[0]) / l, uz = (c[1] - a[1]) / l;
  return { l, at: (s, y, o = 0) => [a[0] + ux * s - uz * o, y, a[1] + uz * s + ux * o] };
}
const wall = (b, A, s0, s1, o, y0, y1) => { const p = A.at(s0, 0, o), q = A.at(s1, 0, o); b.c.wall(p[0], p[2], q[0], q[2], y0, y1); };
// a solid block on the axis: s0..s1 along, o0..o1 across
function block(b, A, s0, s1, o0, o1, y0, y1, col) {
  const p = A.at(s0, 0, (o0 + o1) / 2), q = A.at(s1, 0, (o0 + o1) / 2);
  b.bar([p[0], p[2]], [q[0], q[2]], y0, y1, Math.abs(o1 - o0), col);
  for (const o of [o0, o1]) wall(b, A, s0, s1, o, y0, y1);
  for (const s of [s0, s1]) { const m = A.at(s, 0, o0), n = A.at(s, 0, o1); b.c.wall(m[0], m[2], n[0], n[2], y0, y1); }
}

// ------------------------------------------------------------ bascules
function house(b, x, z, A, fine) {
  const H = 2.8, c = (i, j, y, r = H) => [x + i * r, y, z + j * r];
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (let k = 0; k < 4; k++) {
    const [i, j] = corners[k], [m, n] = corners[(k + 1) % 4];
    b.quad(c(m, n, -6), c(i, j, -6), c(i, j, 0.6), c(m, n, 0.6), STONE);
    b.quad(c(m, n, 0.6), c(i, j, 0.6), c(i, j, 8), c(m, n, 8), BRICK);
    b.quad(c(m, n, 8, H + 0.35), c(i, j, 8, H + 0.35), c(i, j, 8.5, H + 0.35), c(m, n, 8.5, H + 0.35), STONE);
    b.tri(c(m, n, 8.5, H + 0.35), c(i, j, 8.5, H + 0.35), [x, 11, z], ROOF);
    b.c.wall(x + i * H, z + j * H, x + m * H, z + n * H, -6, 8.5);
    if (!fine) continue;
    const o = 1.012; // proud of the wall
    for (const [y0, y1, w] of [[4.6, 7, 0.75], [1.3, 3.2, 0.35]]) {
      for (const at of y0 > 4 ? [-0.45, 0.45] : [0]) {
        const P = (t, y) => [x + (i + (m - i) * t) * H * o, y, z + (j + (n - j) * t) * H * o];
        const t = 0.5 + at / 2, half = w / (2 * H) / 2 + 0.02;
        b.quad(P(t + half, y0), P(t - half, y0), P(t - half, y1), P(t + half, y1), GLASS);
      }
    }
  }
}

// a, c: the road's middle at the two river walls; edge: how far to each side the trusses and girders run
function bascule(b, fine, { a, c, edge, truss, houses }) {
  const A = axis(a, c), half = A.l / 2, n = truss ? (fine ? 5 : 3) : 0;
  for (const o of [-edge, edge]) {
    for (const [from, dir] of [[0, 1], [A.l, -1]]) {
      const S = (t) => from + dir * t * (half - 0.25);
      // the girder under the deck, deep at the pier and shallow where the leaves meet
      const m = fine ? 8 : 3, deep = truss ? 3 : 4;
      for (let i = 0; i < m; i++) {
        const t0 = i / m, t1 = (i + 1) / m, y = (t) => -1.1 - (deep - 1.1) * (1 - t) * (1 - t);
        b.both(A.at(S(t0), y(t0), o), A.at(S(t1), y(t1), o), A.at(S(t1), -0.45, o), A.at(S(t0), -0.45, o), RED2);
        beam(b, A.at(S(t0), y(t0), o), A.at(S(t1), y(t1), o), 0.35, RED);
      }
      if (!truss) continue;
      const top = (t) => 4.4 - 2.6 * t;
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        beam(b, A.at(S(t), 0, o), A.at(S(t), top(t), o), 0.3, RED);
        if (i === n) break;
        const u = (i + 1) / n;
        beam(b, A.at(S(t), top(t), o), A.at(S(u), top(u), o), 0.4, RED);
        beam(b, A.at(S(t), 0.15, o), A.at(S(u), 0.15, o), 0.3, RED);
        beam(b, A.at(S(t), i % 2 ? top(t) : 0.15, o), A.at(S(u), i % 2 ? 0.15 : top(u), o), 0.22, RED2);
      }
    }
    if (truss) wall(b, A, 0.2, A.l - 0.2, o, 0, 3);
  }
  for (const [s0, s1] of [[0, 4.5], [A.l - 4.5, A.l]]) block(b, A, s0, s1, -edge - 1, edge + 1, -6, -1.2, STONE2); // the piers with the pits
  for (const [x, z] of houses) house(b, x, z, A, fine);
}

const B92 = { a: [6978, 17920], c: [7028, 17956], edge: 6, truss: true, houses: [[6964.5, 17928.5], [7038.5, 17949]] };
const B95 = { a: [6823, 18454.5], c: [6899, 18454], edge: 18, truss: false, houses: [[6901.5, 18433], [6821, 18476.5]] };
const B100 = { a: [6892, 19459], c: [6952, 19458], edge: 6.4, truss: true, houses: [[6887, 19471], [6953, 19445]] };
const B106 = { a: [6601, 20687.6], c: [6671, 20687.6], edge: 5.9, truss: true, houses: [[6593, 20698], [6677, 20675]] };

// ------------------------------------------------------------ vertical lift bridges
// a, c: the towers' middles; w: between the trusses; up: the span stands raised; rail: it carries track
function lift(b, fine, { a, c, w, up, rail, h = 56 }) {
  const A = axis(a, c), y = up ? 34 : -0.35, half = w / 2, leg = fine ? 0.6 : 0.8;
  for (const [s, out] of [[0, -1], [A.l, 1]]) {
    const legs = [[s, -half - 1], [s, half + 1], [s + out * 7, -half - 1], [s + out * 7, half + 1]];
    for (const [t, o] of legs) {
      beam(b, A.at(t, -5.5, o), A.at(t, h, o), leg, STEEL2);
      const p = A.at(t, 0, o); b.c.post(p[0], p[2], 0.35, h, -5.5);
    }
    const tiers = fine ? 6 : 2;
    for (const o of [-half - 1, half + 1]) for (let i = 0; i < tiers; i++) {
      const y0 = 1 + (h - 1) * i / tiers, y1 = 1 + (h - 1) * (i + 1) / tiers;
      beam(b, A.at(s, y1, o), A.at(s + out * 7, y1, o), 0.3, STEEL);
      beam(b, A.at(s, y0, o), A.at(s + out * 7, y1, o), 0.22, STEEL);
      beam(b, A.at(s + out * 7, y0, o), A.at(s, y1, o), 0.22, STEEL);
    }
    for (let i = 1; i <= tiers; i++) for (const t of [s, s + out * 7]) { // across, clear of what passes below
      const y1 = 1 + (h - 1) * i / tiers;
      if (y1 > 9) beam(b, A.at(t, y1, -half - 1), A.at(t, y1, half + 1), 0.3, STEEL);
    }
    // the sheaves on top, and the counterweight: high when the span is down
    for (const o of [-half + 0.6, half - 0.6]) {
      const n = fine ? 10 : 5, r = 2.2, P = (i) => A.at(s + out * 2.5 + Math.cos(i / n * 6.283) * r, h + 1.2 + Math.sin(i / n * 6.283) * r, o);
      for (let i = 0; i < n; i++) beam(b, P(i), P(i + 1), 0.4, DARK);
      if (fine) { beam(b, A.at(s + out * 4.7, h + 1.2, o), A.at(s + out * 4.7, up ? 14 : h - 9, o), 0.1, DARK); beam(b, A.at(s + out * 0.4, h + 1.2, o), A.at(s + out * 0.4, y + 9, o), 0.1, DARK); }
    }
    beam(b, A.at(s + out * 2.5, h, -half - 1), A.at(s + out * 2.5, h, half + 1), 0.6, STEEL2);
    const wy = up ? 9 : h - 14;
    block(b, A, s + out * 3.5, s + out * 6, -half + 0.3, half - 0.3, wy, wy + 6, STONE2);
    block(b, A, s - out * 0.2, s - out * 4, -half - 1.5, half + 1.5, -6, -1.1, STONE2); // the pier in the water
  }
  // the span: a truss on each side, braced overhead
  const n = Math.max(4, Math.round(A.l / (fine ? 10 : 20))), s0 = 0.6, step = (A.l - 1.2) / n, H = 10;
  const top = (i) => H - (i === 0 || i === n ? 3 : 0);
  for (const o of [-half, half]) {
    for (let i = 0; i <= n; i++) {
      const s = s0 + step * i;
      beam(b, A.at(s, y, o), A.at(s, y + top(i), o), 0.35, STEEL);
      if (i === n) break;
      beam(b, A.at(s, y, o), A.at(s + step, y, o), 0.6, STEEL2);
      beam(b, A.at(s, y + top(i), o), A.at(s + step, y + top(i + 1), o), 0.45, STEEL);
      beam(b, A.at(s, y + (i % 2 ? top(i) : 0), o), A.at(s + step, y + (i % 2 ? 0 : top(i + 1)), o), 0.3, STEEL);
    }
    if (!up) wall(b, A, 0, A.l, o, -0.5, 4);
  }
  for (let i = 1; i < n; i++) beam(b, A.at(s0 + step * i, y + H, -half), A.at(s0 + step * i, y + H, half), 0.25, STEEL);
  // what it carries
  b.floor(A.at(0, y + 0.25, -half), A.at(A.l, y + 0.25, -half), A.at(A.l, y + 0.25, half), A.at(0, y + 0.25, half), rail ? TIE : DARK, up || !rail ? 0 : 4);
  b.quad(A.at(0, y, half), A.at(A.l, y, half), A.at(A.l, y, -half), A.at(0, y, -half), STEEL2);
  if (rail && fine) for (const o of [-half / 2 - 0.72, -half / 2 + 0.72, half / 2 - 0.72, half / 2 + 0.72]) beam(b, A.at(0, y + 0.33, o), A.at(A.l, y + 0.33, o), 0.09, RUST);
}
// Torrence Avenue's road deck is the map's: only the towers and the span's trusses over it
function roadLift(b, fine, { a, c, w, h }) {
  const A = axis(a, c), half = w / 2;
  for (const [s, out] of [[0, -1], [A.l, 1]]) {
    for (const o of [-half, half]) {
      for (const t of [s, s + out * 5]) { beam(b, A.at(t, -5.5, o), A.at(t, h, o), 0.7, RUST); const p = A.at(t, 0, o); b.c.post(p[0], p[2], 0.4, h, -5.5); }
      for (let i = 0; i < 4; i++) beam(b, A.at(s, h * i / 4, o), A.at(s + out * 5, h * (i + 1) / 4, o), 0.3, RUST);
    }
    for (const t of [s, s + out * 5]) for (const y of [h * 0.55, h]) beam(b, A.at(t, y, -half), A.at(t, y, half), 0.45, RUST);
  }
  const n = fine ? 10 : 5, step = A.l / n;
  for (const o of [-half + 0.5, half - 0.5]) {
    for (let i = 0; i <= n; i++) {
      beam(b, A.at(step * i, 0, o), A.at(step * i, i && i < n ? 8 : 6.4, o), 0.3, RUST);
      if (i === n) break;
      beam(b, A.at(step * i, i ? 8 : 6.4, o), A.at(step * (i + 1), i + 1 < n ? 8 : 6.4, o), 0.4, RUST);
      beam(b, A.at(step * i, 0.2, o), A.at(step * (i + 1), 0.2, o), 0.4, RUST);
      beam(b, A.at(step * i, i % 2 ? 7.6 : 0.2, o), A.at(step * (i + 1), i % 2 ? 0.2 : 7.6, o), 0.24, RUST);
    }
    wall(b, A, 0, A.l, o, 0, 4);
  }
  for (let i = 1; i < n; i++) beam(b, A.at(step * i, 8, -half + 0.5), A.at(step * i, 8, half - 0.5), 0.25, RUST);
}

const NS = { a: [6849, 18801], c: [6912, 18862], w: 10, up: false, rail: true };
const NYC = { a: [6852, 18753], c: [6915, 18814], w: 10, up: true, rail: true };
const EJE = { a: [7152, 17765], c: [7184, 17835], w: 9, up: false, rail: true, h: 48 };
const CWI = { a: [5551.5, 24365], c: [5551.5, 24449], w: 6, up: false, rail: true, h: 48 };
const NKP = { a: [5110, 24730], c: [5110, 24812], w: 6, up: false, rail: true, h: 40 };
const CSS = { a: [4394, 25654], c: [4486, 25654], w: 10, up: false, rail: true, h: 36 };
const TORRENCE = { a: [5531, 24364], c: [5531, 24461], w: 23, h: 34 };

// ------------------------------------------------------------ the Skyway
// The two carriageways' common middle crosses the river's middle at C, heading D; the deck's height along it (metres
// from C) is the map's (public/city/, the road's own levels).
const C = [6896, 19032], D = [0.739, 0.674], HALF = 12.8, MAIN = 99, END = 198;
const DECKY = [[-200, 14.4], [-131, 18], [121, 18], [199, 14]];
export const skywayDeck = (s) => {
  let i = 1;
  while (i < DECKY.length - 1 && DECKY[i][0] < s) i++;
  const [s0, y0] = DECKY[i - 1], [s1, y1] = DECKY[i];
  return y0 + (y1 - y0) * Math.max(0, Math.min(1, (s - s0) / (s1 - s0)));
};
// the top chord over the deck: highest over the two main piers
const rise = (s) => {
  const x = Math.abs(s);
  return x <= MAIN ? 11 + 16 * Math.pow(x / MAIN, 2.2) : 7.5 + 19.5 * Math.pow((END - x) / (END - MAIN), 1.4);
};
function skyway(b, fine) {
  const A = axis([C[0] - D[0] * END, C[1] - D[1] * END], [C[0] + D[0] * END, C[1] + D[1] * END]);
  const n = fine ? 24 : 12, step = 2 * END / n;
  const k = fine ? 1 : 1.5; // from far off the members are drawn heavier, or they break up into dots
  const P = (i, up, o) => { const s = -END + step * i; return A.at(s + END, skywayDeck(s) + (up ? rise(s) : -0.9), o); };
  for (const o of [-HALF, HALF]) {
    for (let i = 0; i <= n; i++) {
      beam(b, P(i, 0, o), P(i, 1, o), 0.8 * k, SKY);
      if (i === n) break;
      beam(b, P(i, 0, o), P(i + 1, 0, o), 1.2 * k, SKY2);
      beam(b, P(i, 1, o), P(i + 1, 1, o), 1.1 * k, SKY);
      // Warren diagonals, leaning towards the piers
      const up = i % 2 === 0;
      beam(b, P(i, up ? 0 : 1, o), P(i + 1, up ? 1 : 0, o), 0.7 * k, SKY);
    }
    if (fine) for (let i = 0; i < n; i++) for (const t of [0, 0.5]) wall(b, A, step * (i + t), step * (i + t + 0.5), o, skywayDeck(-END + step * (i + t)) - 0.9, skywayDeck(-END + step * (i + t)) + 4);
  }
  for (let i = 0; i <= n; i++) {
    const s = -END + step * i;
    if (rise(s) < 6.5) continue; // what drives below needs its room
    beam(b, P(i, 1, -HALF), P(i, 1, HALF), 0.45 * k, SKY2);
    if (fine && i < n && rise(s + step) >= 6.5) beam(b, P(i, 1, -HALF), P(i + 1, 1, HALF), 0.2, SKY2), beam(b, P(i, 1, HALF), P(i + 1, 1, -HALF), 0.2, SKY2);
  }
  // piers: the two in the river on wide footings, one at each end of the truss
  for (const s of [-END, -MAIN, MAIN, END]) {
    const main = Math.abs(s) === MAIN, at = s + END, r = main ? 3.2 : 1.8, y = skywayDeck(s) - 1.4;
    for (const o of [-10, 10]) block(b, A, at - r, at + r, o - r, o + r, -6, y - 1.2, STONE);
    block(b, A, at - r * 0.7, at + r * 0.7, -HALF - 0.5, HALF + 0.5, y - 1.2, y, STONE);
    if (main) block(b, A, at - 5, at + 5, -15, 15, -6, -3.4, STONE2);
  }
}

// ------------------------------------------------------------ the sites
const BUILDS = {
  '92nd Street Bridge': [7003, 17938, (b, f) => { bascule(b, f, B92); lift(b, f, EJE); }],
  '95th Street Bridge': [6861, 18454, (b, f) => bascule(b, f, B95)],
  '100th Street Bridge': [6922, 19458, (b, f) => bascule(b, f, B100)],
  '106th Street Bridge': [6636, 20688, (b, f) => bascule(b, f, B106)],
  'Calumet Lift Bridges': [6882, 18810, (b, f) => { lift(b, f, NS); lift(b, f, NYC); }],
  'Torrence Lift Bridges': [5540, 24410, (b, f) => { roadLift(b, f, TORRENCE); lift(b, f, CWI); }],
  'Nickel Plate Lift Bridge': [5110, 24771, (b, f) => lift(b, f, NKP)],
  '130th Street Rail Bridge': [4440, 25654, (b, f) => lift(b, f, CSS)],
  'Chicago Skyway Bridge': [6896, 19032, skyway],
};

/** The build of one of src/sites.js's bridges, or undefined. */
export const calumet = (name) => BUILDS[name] && made(...BUILDS[name]);
