// The three museums of the Museum Campus (see src/sites.js), each on the map's own outline and in the map's stead:
// the Field Museum with its porticoes, steps and a plain main hall one can walk through; the Shedd Aquarium with its
// octagon, Doric front and the glass of the Oceanarium to the lake; the Adler Planetarium with its twelve sides and
// copper dome. No statues (other people's sculpture), no logos, no pictures used.
//
// Sources (text only): https://en.wikipedia.org/wiki/Field_Museum_of_Natural_History (Classical Revival),
// https://en.wikipedia.org/wiki/Shedd_Aquarium (octagonal, Beaux-Arts, Doric front with a stair, dome, Oceanarium
// with windows to the lake), https://en.wikipedia.org/wiki/Adler_Planetarium (Art Deco of 1930, Sky Pavilion).
// Unconfirmed, no source says: every height, the stone and dome colours, the twelve sides, which side each front is
// on, the order of the Field's columns, and its hall's size and look.
import { Build } from './wrigley.js';
import { column } from './soldierfield.js';

const MARBLE = [222, 216, 202], MARBLE2 = [236, 232, 220], BASE = [184, 176, 162], DARK = [52, 56, 66];
const GLASS = [92, 130, 152], PANE = [120, 164, 188], ROOF = [156, 150, 138], STEEL = [128, 134, 140];
const GRANITE = [156, 132, 122], GRANITE2 = [182, 160, 148], COPPER = [96, 148, 128], COPPER2 = [118, 168, 146];
const HALL = [214, 204, 184], FLOOR = [198, 188, 170], SKY = [220, 236, 248];

export const points = (list) => { const p = []; for (let i = 0; i < list.length; i += 2) p.push([list[i], list[i + 1]]); return p; };
// an outline's edges, each with its outward direction
export function edges(list) {
  const p = points(list), n = p.length;
  let area = 0;
  for (let i = 0; i < n; i++) area += p[i][0] * p[(i + 1) % n][1] - p[(i + 1) % n][0] * p[i][1];
  const s = area > 0 ? 1 : -1;
  return p.map((a, i) => {
    const b = p[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-6, t = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    return { a, b, l, t, out: [t[1] * s, -t[0] * s] };
  });
}
const at = (w, s, y, o = 0) => [w.a[0] + w.t[0] * s + w.out[0] * o, y, w.a[1] + w.t[1] * s + w.out[1] * o];
// a quad seen from the side n points to, whatever order it is given in
export function face(b, p, q, r, s, n, col) {
  const u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], v = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
  const up = (u[1] * v[2] - u[2] * v[1]) * n[0] + (u[2] * v[0] - u[0] * v[2]) * n[1] + (u[0] * v[1] - u[1] * v[0]) * n[2];
  if (up >= 0) b.quad(p, q, r, s, col); else b.quad(s, r, q, p, col);
}
// a flat panel on the wall w: metres s0..s1 along it, y0..y1, `o` out of it
export const panel = (b, w, s0, s1, y0, y1, col, o = 0) => face(b, at(w, s0, y0, o), at(w, s1, y0, o), at(w, s1, y1, o), at(w, s0, y1, o), [w.out[0], 0, w.out[1]], col);
// a moulding standing `o` out of the wall, seen from above and below as well
export function ledge(b, w, y0, y1, o, col) {
  b.bar([w.a[0] + w.out[0] * o / 2, w.a[1] + w.out[1] * o / 2], [w.b[0] + w.out[0] * o / 2, w.b[1] + w.out[1] * o / 2], y0, y1, o, col);
}
// a flat roof: stood on from above; whoever is under it (the walk-in halls) is far below and never lifted onto it
export const roof = (b, list, y, col) => b.m.flat(list.slice(), null, y, 1, col[0], col[1], col[2], 6, b.c);
// a flight of steps: from (x0..x1) at z0 and y 0 up to y at z1; walked as a ramp
export function stair(b, x0, x1, z0, z1, y, n, col) {
  for (let i = 0; i < n; i++) {
    const za = z0 + (z1 - z0) * i / n, zb = z0 + (z1 - z0) * (i + 1) / n, yb = y * (i + 1) / n;
    b.floor([x0, yb, za], [x1, yb, za], [x1, yb, zb], [x0, yb, zb], col);
    b.both([x0, y * i / n, za], [x1, y * i / n, za], [x1, yb, za], [x0, yb, za], BASE);
  }
  const up = z1 < z0;
  const q = [[x0, 0, z0], [x1, 0, z0], [x1, y, z1], [x0, y, z1]];
  for (const [p, r, s] of [[q[0], q[1], q[2]], [q[0], q[2], q[3]]]) {
    if (up) b.c.tri(...p, ...r, ...s, 1); else b.c.tri(...p, ...s, ...r, 1);
  }
  for (const x of [x0 - 0.7, x1 + 0.7]) {
    b.bar([x, z0], [x, z1], 0, y * 0.6, 1.2, BASE);
    b.bar([x, (z0 + z1) / 2], [x, z1], y * 0.6, y + 0.3, 1.2, BASE);
    b.wall([x, z0], [x, z1], 0, y + 0.3);
  }
}
// entablature and pediment over a row of columns: x0..x1 across, front at z, back at zb, from height y
export function pediment(b, x0, x1, z, zb, y, rise) {
  const back = [(x0 + x1) / 2, (z + zb) / 2], d = Math.abs(z - zb);
  b.bar([x0, back[1]], [x1, back[1]], y, y + 1.1, d, MARBLE);
  b.bar([x0 + 0.2, back[1]], [x1 - 0.2, back[1]], y + 1.1, y + 2, d - 0.4, MARBLE2);
  b.bar([x0 - 0.6, back[1]], [x1 + 0.6, back[1]], y + 2, y + 2.6, d + 1, MARBLE);
  const top = y + 2.6, peak = top + rise, m = (x0 + x1) / 2;
  for (const f of [z, zb]) { b.tri([x0, top, f], [x1, top, f], [m, peak, f], MARBLE); b.tri([x1, top, f], [x0, top, f], [m, peak, f], MARBLE); }
  for (const x of [x0 - 0.6, x1 + 0.6]) b.both([x, top, z], [x, top, zb], [m, peak + 0.2, zb], [m, peak + 0.2, z], ROOF);
}

// ------------------------------------------------------------ Field Museum
const FIELD = [653.4, 2482.6, 653.4, 2485.4, 712.8, 2484.3, 712.5, 2470.3, 722.9, 2470.1, 723, 2464.1, 759, 2463.2, 759.1, 2469.5, 769.6, 2469.4, 769.9, 2483.4, 830.1, 2481.9, 830.1, 2479.4, 848.7, 2479.3, 850.3, 2521.8, 851.7, 2521.7, 851.7, 2517, 864.2, 2516.8, 864.1, 2508.6, 868.6, 2508.4, 868.5, 2516.7, 874, 2516.7, 874.5, 2540.2, 868.7, 2540.3, 868.7, 2547.9, 864.9, 2548, 864.8, 2540.4, 852, 2540.7, 851.9, 2535.9, 850.5, 2535.9, 851.1, 2578.6, 832, 2579, 832, 2576.3, 771.5, 2577.6, 771.7, 2592, 761.4, 2592.3, 761.4, 2599.1, 725.9, 2599.6, 725.7, 2592.5, 714.6, 2593, 714.4, 2579, 655.3, 2580.3, 655.3, 2583.2, 636.4, 2583.7, 634.4, 2482.9];
const H = 23, UP = 5, DOORX = [736, 748], HALLX = [727, 756];
const NORTH_Z = 2463.6, SOUTH_Z = 2599.3; // the two fronts
const front = (w) => w.l > 30 && Math.abs(w.t[1]) < 0.1 && w.a[0] > 720 && w.a[0] < 765 && (w.a[1] < 2466 || w.a[1] > 2596);

function fieldWalls(b, fine) {
  for (const w of edges(FIELD)) {
    const door = front(w);
    if (door) {
      const s = DOORX.map((x) => (x - w.a[0]) / w.t[0]).sort((u, v) => u - v);
      panel(b, w, 0, s[0], 0, H, MARBLE); panel(b, w, s[1], w.l, 0, H, MARBLE);
      panel(b, w, s[0], s[1], 0, UP, BASE); panel(b, w, s[0], s[1], 15, H, MARBLE);
      b.wall([at(w, 0, 0)[0], at(w, 0, 0)[2]], [at(w, s[0], 0)[0], at(w, s[0], 0)[2]], 0, H);
      b.wall([at(w, s[1], 0)[0], at(w, s[1], 0)[2]], [w.b[0], w.b[1]], 0, H);
      for (const k of s) panel(b, w, k - 0.5, k + 0.5, UP, 15.5, MARBLE2, 0.2);
      panel(b, w, s[0] - 0.5, s[1] + 0.5, 15, 15.8, MARBLE2, 0.25);
    } else {
      panel(b, w, 0, w.l, 0, H, MARBLE);
      b.wall(w.a, w.b, 0, H);
    }
    panel(b, w, 0, w.l, 0, UP, BASE, door ? 0 : 0.05);
    ledge(b, w, UP, UP + 0.6, 0.5, MARBLE2);
    ledge(b, w, 18.4, 19.8, 0.9, MARBLE2);
    ledge(b, w, H, H + 1, 0.5, MARBLE2);
    if (door || w.l < 8 || !fine) continue;
    // tall windows between engaged columns, small ones in the base and the attic
    const n = Math.floor(w.l / 6), step = w.l / n;
    for (let i = 0; i < n; i++) {
      const c = step * (i + 0.5);
      panel(b, w, c - 1.4, c + 1.4, 7, 16.6, MARBLE2, 0.08);
      panel(b, w, c - 1.1, c + 1.1, 7.3, 16.2, DARK, 0.12);
      panel(b, w, c - 0.9, c + 0.9, 1.2, 3.8, DARK, 0.1);
      panel(b, w, c - 0.9, c + 0.9, 20.6, 22.2, DARK, 0.1);
    }
    for (let i = 0; i <= n; i++) {
      const p = at(w, Math.min(w.l - 0.7, Math.max(0.7, step * i)), 0, 0.35);
      column(b, p[0], p[2], UP + 0.6, 18.4, 0.65, 8);
    }
  }
}

// one front: the steps, the landing, four great columns and their pediment. dir: +1 south, -1 north
function portico(b, z, dir, fine) {
  const land = z + dir * 5;
  b.floor([724, UP, z], [761, UP, z], [761, UP, land], [724, UP, land], FLOOR, 1);
  b.both([724, 0, land], [761, 0, land], [761, UP, land], [724, UP, land], BASE);
  stair(b, 727, 758, land + dir * 13, land, UP, fine ? 20 : 5, MARBLE);
  for (const x of [724, 761]) { b.both([x, 0, z], [x, 0, land], [x, UP, land], [x, UP, z], BASE); b.wall([x, z], [x, land], 0, UP + 1); }
  for (const x of [726, 733, 751, 758]) {
    column(b, x, z + dir * 3.2, UP, 18.4, 1.15, fine ? 12 : 4);
    b.c.post(x, z + dir * 3.2, 1, 18);
  }
  pediment(b, 724.6, 759.4, z + dir * 4.6, z, 18.4, 4.2);
  if (fine) b.signs.push({ c: [742, 19.95, z + dir * 4.62], n: [0, dir], w: 22, h: 1.5, kind: 'carved', lines: ['FIELD MUSEUM'] });
}

// the main hall: a floor at the height of the doors, a colonnade down each side, a skylight
function hall(b) {
  const [x0, x1] = HALLX, z0 = NORTH_Z, z1 = SOUTH_Z;
  b.lit(0.45, () => b.floor([x0, UP, z0], [x1, UP, z0], [x1, UP, z1], [x0, UP, z1], FLOOR, 1));
  for (const x of [x0, x1]) {
    const n = [x === x0 ? 1 : -1, 0, 0];
    b.lit(0.4, () => face(b, [x, UP, z0 + 0.4], [x, UP, z1 - 0.4], [x, 22, z1 - 0.4], [x, 22, z0 + 0.4], n, HALL));
    b.wall([x, z0], [x, z1], 0, 22);
    const cx = x + n[0] * 2.6;
    for (let z = z0 + 9; z < z1 - 6; z += 8.4) {
      b.lit(0.45, () => column(b, cx, z, UP, 16, 0.75, 8));
      b.c.post(cx, z, 0.75, 16);
      b.lit(0.4, () => b.bar([x, z], [cx, z], 16, 17.2, 0.8, HALL));
      b.lit(0.15, () => b.bar([x + n[0] * 0.1, z + 2.6], [x + n[0] * 0.1, z + 5.8], UP, 11, 0.2, DARK));
    }
    b.lit(0.45, () => b.bar([cx, z0 + 0.4], [cx, z1 - 0.4], 16, 17.2, 1.2, MARBLE));
  }
  // the end walls round the doors
  for (const [z, dir] of [[z0 + 0.4, 1], [z1 - 0.4, -1]]) {
    for (const [a, c, y0, y1] of [[x0, DOORX[0], UP, 22], [DOORX[1], x1, UP, 22], [DOORX[0], DOORX[1], 15, 22]]) {
      b.lit(0.4, () => face(b, [a, y0, z], [c, y0, z], [c, y1, z], [a, y1, z], [0, 0, dir], HALL));
    }
    b.wall([x0, z], [DOORX[0], z], 0, 22);
    b.wall([DOORX[1], z], [x1, z], 0, 22);
  }
  const mid = (x0 + x1) / 2;
  for (const [a, c] of [[x0, mid - 4], [mid + 4, x1]]) b.lit(0.4, () => b.quad([a, 22, z0], [c, 22, z0], [c, 22, z1], [a, 22, z1], MARBLE2));
  b.lit(1.1, () => b.quad([mid - 4, 22.05, z0], [mid + 4, 22.05, z0], [mid + 4, 22.05, z1], [mid - 4, 22.05, z1], SKY));
  for (let z = z0 + 6; z < z1; z += 6) b.lit(0.3, () => b.bar([mid - 4, z], [mid + 4, z], 21.8, 22, 0.3, STEEL));
}

function fieldMuseumParts(b, fine) {
  fieldWalls(b, fine);
  roof(b, FIELD, H + 0.2, ROOF);
  portico(b, SOUTH_Z, 1, fine);
  portico(b, NORTH_Z, -1, fine);
}

// ------------------------------------------------------------ Shedd Aquarium
const SHEDD = [1096.8, 2350.6, 1099.6, 2359, 1101.3, 2369, 1101.3, 2379.4, 1100.1, 2389.8, 1098.1, 2397.2, 1091, 2412.6, 1085.6, 2419.8, 1078.2, 2428, 1069.2, 2434.7, 1061.9, 2429.7, 1056.4, 2436.9, 1050.3, 2443, 1046.9, 2445.3, 1041.3, 2438.6, 1039.7, 2439.7, 1034.4, 2433, 1032.6, 2434.5, 1022.9, 2420.4, 1006.9, 2420.7, 1007.2, 2422.8, 1000.4, 2423, 1000.3, 2420.9, 978.6, 2421.6, 978.4, 2423.3, 971.9, 2423.4, 971.8, 2421.8, 964.7, 2422, 964.5, 2416, 961.6, 2413.1, 955.6, 2418.7, 956.4, 2421.1, 956.1, 2423.9, 955.3, 2424.7, 953.5, 2425.1, 948.5, 2423.7, 944.4, 2420.4, 941.4, 2416.2, 941.7, 2411.6, 943.8, 2410.6, 947.5, 2411.1, 953.5, 2405.3, 950.1, 2401.9, 943.8, 2402.3, 943.4, 2387.9, 940.9, 2388.1, 940.8, 2366.3, 943.1, 2366.3, 942.8, 2352, 949.3, 2351.7, 962.7, 2337.4, 962.7, 2331.5, 1013.1, 2330.5, 1013.1, 2331.3, 1021.3, 2331.1, 1025.7, 2325, 1024.9, 2324.5, 1030.5, 2316.8, 1032.2, 2318, 1037.6, 2310.7, 1039.2, 2311.9, 1044.4, 2305.3, 1052.4, 2312.6, 1059.6, 2321, 1067.1, 2315.6, 1072.7, 2319.3, 1078.4, 2323.9, 1083.4, 2328.8, 1088.5, 2335.2, 1093, 2342];
const octagon = (x, z, r) => Array.from({ length: 8 }, (_, i) => [x + Math.cos((i + 0.5) / 8 * Math.PI * 2) * r, z + Math.sin((i + 0.5) / 8 * Math.PI * 2) * r]).flat();

function sheddParts(b, fine) {
  for (const w of edges(SHEDD)) {
    b.wall(w.a, w.b, 0, 13);
    const lake = (w.a[0] + w.b[0]) / 2 > 1040; // the Oceanarium's glass
    panel(b, w, 0, w.l, 0, 13, lake ? PANE : MARBLE);
    panel(b, w, 0, w.l, 0, 2, BASE, 0.06);
    ledge(b, w, 12.6, 13.6, lake ? 0.3 : 0.8, MARBLE2);
    if (!fine || w.l < 3) continue;
    const n = Math.max(1, Math.round(w.l / (lake ? 3 : 4.6))), step = w.l / n;
    if (lake) {
      for (let i = 0; i <= n; i++) panel(b, w, Math.max(0, step * i - 0.1), Math.min(w.l, step * i + 0.1), 2, 12.6, STEEL, 0.08);
      for (const y of [5.5, 9]) panel(b, w, 0, w.l, y, y + 0.2, STEEL, 0.09);
    } else {
      for (let i = 0; i < n; i++) panel(b, w, step * (i + 0.5) - 0.9, step * (i + 0.5) + 0.9, 3.6, 10, DARK, 0.08);
      for (let i = 0; i <= n; i++) { const s = Math.min(w.l - 0.4, Math.max(0.4, step * i)); panel(b, w, s - 0.4, s + 0.4, 2, 12.6, MARBLE2, 0.14); }
    }
  }
  roof(b, SHEDD, 13.1, ROOF);
  // the octagon over the middle: its wall, a stepped roof, the lantern
  const cx = 994, cz = 2377;
  for (const w of edges(octagon(cx, cz, 26))) {
    panel(b, w, 0, w.l, 13, 20, MARBLE);
    ledge(b, w, 19.4, 20.6, 0.9, MARBLE2);
    if (fine) for (let i = 0; i < 5; i++) panel(b, w, w.l * (i + 0.5) / 5 - 0.9, w.l * (i + 0.5) / 5 + 0.9, 14.6, 18.2, DARK, 0.08);
  }
  const cone = (r0, y0, r1, y1, col, col2) => {
    const p = points(octagon(cx, cz, r0)), q = points(octagon(cx, cz, r1));
    for (let i = 0; i < 8; i++) {
      const j = (i + 1) % 8, c = i % 2 ? col : col2;
      b.both([p[i][0], y0, p[i][1]], [p[j][0], y0, p[j][1]], [q[j][0], y1, q[j][1]], [q[i][0], y1, q[i][1]], c);
    }
  };
  cone(26, 20.4, 17, 24, ROOF, BASE);
  cone(17, 24, 6, 29.5, COPPER, COPPER2);
  cone(5, 29.5, 5, 32, MARBLE, MARBLE2);
  cone(5.6, 32, 0.2, 35, COPPER, COPPER2);
  // the west front: steps up to six Doric columns and their pediment (the columns run north and south)
  const x = 937, za = 2364, zb = 2390, top = 1.8;
  b.floor([x - 2, top, za - 1], [942, top, za - 1], [942, top, zb + 1], [x - 2, top, zb + 1], FLOOR, 1);
  for (let i = 0; i < 5; i++) {
    const xa = x - 7 + i, y = top * (i + 1) / 6;
    b.floor([xa, y, za - 1], [xa + 1, y, za - 1], [xa + 1, y, zb + 1], [xa, y, zb + 1], MARBLE);
    b.both([xa, y - top / 6, za - 1], [xa, y - top / 6, zb + 1], [xa, y, zb + 1], [xa, y, za - 1], BASE);
  }
  for (const [p, q, r] of [[[x - 7, 0, za - 1], [x - 2, top, za - 1], [x - 2, top, zb + 1]], [[x - 7, 0, za - 1], [x - 2, top, zb + 1], [x - 7, 0, zb + 1]]]) b.c.tri(...p, ...r, ...q, 1);
  for (let i = 0; i < 6; i++) {
    const z = za + 1 + (zb - za - 2) * i / 5;
    column(b, x, z, top, 10.6, 0.8, fine ? 10 : 4);
    b.c.post(x, z, 0.7, 11);
  }
  b.bar([x + 1.5, za], [x + 1.5, zb], 10.6, 11.6, 5, MARBLE);
  b.bar([x + 1.5, za - 0.4], [x + 1.5, zb + 0.4], 11.6, 12.2, 5.8, MARBLE2);
  const m = (za + zb) / 2;
  for (const f of [x - 1.2, x + 4]) { b.tri([f, 12.2, za], [f, 12.2, zb], [f, 15.6, m], MARBLE); b.tri([f, 12.2, zb], [f, 12.2, za], [f, 15.6, m], MARBLE); }
  for (const z of [za - 0.4, zb + 0.4]) b.both([x - 1.2, 12.2, z], [x + 4, 12.2, z], [x + 4, 15.8, m], [x - 1.2, 15.8, m], ROOF);
  if (fine) {
    b.signs.push({ c: [x - 1.45, 11.1, m], n: [-1, 0], w: 17, h: 0.9, kind: 'carved', lines: ['SHEDD AQUARIUM'] });
    for (const dz of [-5, 0, 5]) b.both([940.6, top, m + dz - 1.3], [940.6, top, m + dz + 1.3], [940.6, 6, m + dz + 1.3], [940.6, 6, m + dz - 1.3], DARK);
  }
}

// ------------------------------------------------------------ Adler Planetarium
const PAVILION = [1589.2, 2466.1, 1589.1, 2462.8, 1596.9, 2463, 1605.1, 2464.8, 1610.3, 2466.6, 1617.3, 2470.2, 1625, 2475.3, 1633.7, 2484.9, 1638, 2492.3, 1641.1, 2500.4, 1642.8, 2509.2, 1643, 2513.7, 1642.3, 2522.8, 1640.3, 2531.2, 1636.8, 2539.4, 1631.3, 2547.6, 1626.7, 2552.4, 1617.8, 2559.1, 1607.8, 2563.6, 1603.8, 2564.9, 1595.8, 2566.3, 1590.9, 2566.4, 1590.9, 2563.3, 1584.8, 2562.8, 1587.3, 2544.6, 1593.2, 2544.4, 1592.9, 2537.7, 1585.7, 2538, 1592, 2515, 1592.5, 2484.9, 1586.3, 2485, 1583.1, 2466.6];
const DRUM = [1596.8, 2491.5, 1607.8, 2497.9, 1613.8, 2508.2, 1614, 2520.4, 1608.3, 2531.3, 1597.9, 2537.8, 1585.7, 2538, 1574.5, 2532, 1568.5, 2521.6, 1568, 2508.8, 1574.1, 2497.8, 1584.9, 2491.9];
const AX = 1591, AZ = 2515;
const inset = (list, f) => points(list).map(([x, z]) => [AX + (x - AX) * f, AZ + (z - AZ) * f]).flat();

function adlerParts(b, fine) {
  for (const w of edges(PAVILION)) {
    b.wall(w.a, w.b, 0, 4.6);
    panel(b, w, 0, w.l, 0, 4.6, GLASS);
    ledge(b, w, 4.4, 5, 0.5, GRANITE2);
    if (fine) for (let s = 0; s < w.l; s += 3) panel(b, w, s, Math.min(w.l, s + 0.15), 0, 4.4, STEEL, 0.07);
  }
  roof(b, PAVILION, 5.02, ROOF);
  for (const w of edges(DRUM)) {
    b.wall(w.a, w.b, 0, 12);
    panel(b, w, 0, w.l, 0, 12, GRANITE);
    ledge(b, w, 0, 1.4, 1.4, GRANITE2);
    ledge(b, w, 11.4, 12.4, 0.8, GRANITE2);
    if (!fine) continue;
    for (const k of [0, 1]) panel(b, w, k ? w.l - 0.9 : 0, k ? w.l : 0.9, 1.4, 11.4, GRANITE2, 0.2);
    panel(b, w, w.l / 2 - 2.2, w.l / 2 + 2.2, 3.4, 9.6, GRANITE2, 0.1);
    for (const d of [-1.3, 0, 1.3]) panel(b, w, w.l / 2 + d - 0.4, w.l / 2 + d + 0.4, 3.9, 9.1, DARK, 0.14);
  }
  roof(b, DRUM, 12.4, ROOF);
  for (const w of edges(inset(DRUM, 0.78))) {
    panel(b, w, 0, w.l, 12.4, 16.6, GRANITE);
    ledge(b, w, 16.2, 17, 0.6, GRANITE2);
    if (fine) panel(b, w, w.l * 0.2, w.l * 0.8, 13.6, 15.4, DARK, 0.08);
  }
  roof(b, inset(DRUM, 0.78), 17, ROOF);
  // the dome, twelve ribs of copper
  const N = fine ? 24 : 12, K = fine ? 7 : 3, R = 15.5;
  const P = (i, k) => { const a = i / N * Math.PI * 2, e = k / K * Math.PI / 2; return [AX + Math.cos(a) * Math.cos(e) * R, 17 + Math.sin(e) * 12, AZ + Math.sin(a) * Math.cos(e) * R]; };
  for (let k = 0; k < K; k++) for (let i = 0; i < N; i++) {
    const p = P(i, k), q = P(i + 1, k), r = P(i + 1, k + 1), s = P(i, k + 1), col = i % 2 ? COPPER : COPPER2;
    if (k === K - 1) b.tri(q, p, s, col); else b.quad(q, p, s, r, col);
  }
  b.post(AX, AZ, 29, 31.5, 0.25, COPPER);
  // the west door and its steps
  const x = 1567.6, z = 2515;
  for (let i = 0; i < 4; i++) {
    const xa = x - 5 + i, y = 0.3 * (i + 1);
    b.bar([xa + 0.5, z - 6 + i * 0.4], [xa + 0.5, z + 6 - i * 0.4], 0, y, 1, GRANITE2);
  }
  b.bar([x - 0.6, z - 4], [x - 0.6, z + 4], 1.2, 8.4, 1.4, GRANITE2);
  b.bar([x - 1.25, z - 2.4], [x - 1.25, z + 2.4], 1.2, 5.4, 0.2, DARK);
  if (fine) b.signs.push({ c: [x - 1.4, 7, z], n: [-1, 0], w: 7.6, h: 1.1, kind: 'carved', lines: ['ADLER PLANETARIUM'] });
}

// ------------------------------------------------------------
export const made = (ox, oz, parts, inside) => function* () {
  const f = new Build();
  parts(f, false);
  const far = f.m.arrays(ox, oz);
  yield;
  const b = new Build();
  parts(b, true);
  yield;
  if (inside) { inside(b); yield; }
  const near = b.m.arrays(ox, oz);
  yield;
  return { origin: [ox, oz], far, near, col: b.c.build(), signs: b.signs, ways: b.ways };
};
export const fieldMuseum = made(750, 2530, fieldMuseumParts, hall);
export const shedd = made(1010, 2377, sheddParts);
export const adler = made(1600, 2515, adlerParts);
