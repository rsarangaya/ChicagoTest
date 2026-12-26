// The United Center (see src/sites.js), 1901 W Madison: the arena on the map's own outline, in buff precast with a
// vaulted roof, and the glass atrium on its east side. One walks in through the atrium to a court, two tiers of seats
// and the board over the middle. No logos, no statues (they are other people's sculpture), no pictures used.
//
// Sources (text only):
// - buff precast after the old Chicago Stadium's limestone, its vaulted roof, the lit names on the east and west ends,
//   the glass atrium of 2017 on the east side, 140 ft (43 m) high: https://en.wikipedia.org/wiki/United_Center,
//   https://populous.com/?p=28712, https://hok.com/news/2017-03/chicagos-united-center-opens-hok-designed-addition-for-bulls-and-blackhawks
// Unconfirmed, no source says: the tall windows, the height of the walls under the vault, which way the vault runs,
// and the inside, which is a plain arena of the right size and not a plan of this one. The court is the standard
// 28.65 x 15.24 m.
import { Build } from './wrigley.js';
import { S } from './city.worker.js';

const OX = -3993, OZ = 924;
// the arena's outline as the map has it
const OUTLINE = [-4041.7, 863.5, -3995.6, 862.1, -3946.9, 861.8, -3947, 863.9, -3929.9, 863.5, -3930, 868.5, -3921.8, 868.6, -3921.8, 875.9, -3916.8, 876, -3916.1, 895.7, -3917.9, 896.3, -3915.5, 902.1, -3914.3, 909.3, -3910.5, 909.3, -3910.5, 934.7, -3913.1, 934.8, -3914.2, 941.2, -3916.8, 948.5, -3915.5, 949.2, -3915.1, 969.2, -3919.3, 969.2, -3919.4, 977.6, -3927.6, 977.6, -3927.6, 982.3, -3944.8, 982.5, -3944.9, 984.9, -3991.9, 986.1, -4039.3, 986.7, -4039.4, 984.4, -4056.1, 984.7, -4056.3, 980.2, -4064.5, 980.3, -4064.8, 972.4, -4069.3, 972.5, -4069.4, 952.9, -4068.2, 952.4, -4072.7, 938.5, -4075.6, 938.7, -4075.7, 913.1, -4073.1, 912.8, -4069.4, 899.1, -4070.8, 899, -4071.1, 879.4, -4066.3, 879.3, -4066.6, 871.4, -4058.8, 871.1, -4058.8, 866.3, -4041.7, 865.8];
const EAVE = 27, TOP = 43, DOOR = { z0: 916, z1: 928, h: 4.6 };
const VAULT = { x0: -4058, x1: -3927, z0: 872, z1: 977 };
// the atrium's outline past the arena wall, as the map has its two parts; the doors are in the long east side
const ATRIUM = [-3916.6, 884.8, -3890, 879.5, -3888.9, 869, -3859.9, 863.1, -3863.1, 929.1, -3860.5, 929.1, -3854.9, 958.7, -3884.7, 959.3, -3886.4, 950.3, -3915.4, 950.5];
const AH = 18, GATE = [913, 928], EAST = (z) => -3859.9 - 3.2 * (z - 863.1) / 66; // x of that side at z

const BUFF = [196, 176, 142], BUFF2 = [212, 196, 164], BASE = [132, 116, 96], INNER = [120, 108, 92];
const GLASS = [70, 100, 120], PANE = [112, 150, 170], FRAME = [206, 208, 204], STEEL = [96, 100, 104];
const ROOF = [146, 148, 146], CEIL = [88, 88, 92], RIB = [120, 122, 126], FLOOR = [168, 162, 150];
const WOOD = [190, 142, 90], PAINT = [156, 40, 44], CHALK = [244, 242, 234], SEAT = [172, 34, 46], STEP = [150, 146, 138];
const LAMP = [255, 244, 214], RIM = [230, 110, 30], BOARD = [30, 32, 38];
// the own light of what is inside (Build.lit): the court brightest, the vault darkest, the lamps glowing
const LIT = { court: 1, floor: 0.55, seat: 0.65, wall: 0.4, atrium: 0.35, vault: 0.12, lamp: 1.6 };

const points = (list) => { const p = []; for (let i = 0; i < list.length; i += 2) p.push([list[i], list[i + 1]]); return p; };

// the walls as pieces [a, b, out]; the longest east wall is split for the way through to the atrium
function walls() {
  const p = points(OUTLINE), n = p.length;
  let area = 0;
  for (let i = 0; i < n; i++) area += p[i][0] * p[(i + 1) % n][1] - p[(i + 1) % n][0] * p[i][1];
  return p.map((a, i) => {
    const b = p[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]), s = area > 0 ? 1 : -1;
    return { a, b, l, out: [(b[1] - a[1]) / l * s, -(b[0] - a[0]) / l * s] };
  });
}
const doorway = (w) => w.a[0] === -3910.5 && w.b[0] === -3910.5;

// a flat panel on the wall w: metres t0..t1 along it, y0..y1, `proud` out of it
function panel(b, w, t0, t1, y0, y1, col, proud = 0.05) {
  const t = [(w.b[0] - w.a[0]) / w.l, (w.b[1] - w.a[1]) / w.l];
  const P = (s, y) => [w.a[0] + t[0] * s + w.out[0] * proud, y, w.a[1] + t[1] * s + w.out[1] * proud];
  face(b, P(t0, y0), P(t1, y0), P(t1, y1), P(t0, y1), [w.out[0], 0, w.out[1]], col);
}
// a quad seen from the side n points to, whatever order it is given in
function face(b, p, q, r, s, n, col) {
  const u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], v = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
  const up = (u[1] * v[2] - u[2] * v[1]) * n[0] + (u[2] * v[0] - u[0] * v[2]) * n[1] + (u[0] * v[1] - u[1] * v[0]) * n[2];
  if (up >= 0) b.quad(p, q, r, s, col); else b.quad(s, r, q, p, col);
}

// the outside: base course, tall windows with round heads between pilasters, cornice, parapet
function facade(b) {
  for (const w of walls()) {
    const pieces = doorway(w)
      ? [[0, Math.abs(DOOR.z0 - w.a[1]), 0], [Math.abs(DOOR.z0 - w.a[1]), Math.abs(DOOR.z1 - w.a[1]), DOOR.h], [Math.abs(DOOR.z1 - w.a[1]), w.l, 0]]
      : [[0, w.l, 0]];
    for (const [t0, t1, y0] of pieces) {
      panel(b, w, t0, t1, y0, EAVE + 1, BUFF, 0);
      b.lit(LIT.wall, () => face(b, ...[[t0, y0], [t1, y0], [t1, EAVE], [t0, EAVE]].map(([s, y]) => [w.a[0] + (w.b[0] - w.a[0]) * s / w.l - w.out[0] * 0.3, y, w.a[1] + (w.b[1] - w.a[1]) * s / w.l - w.out[1] * 0.3]), [-w.out[0], 0, -w.out[1]], INNER));
      const at = (s) => [w.a[0] + (w.b[0] - w.a[0]) * s / w.l, w.a[1] + (w.b[1] - w.a[1]) * s / w.l];
      if (y0 === 0) { b.wall(at(t0), at(t1), 0, EAVE); panel(b, w, t0, t1, 0, 3.6, BASE, 0.06); }
    }
    panel(b, w, 0, w.l, 22.5, 24, BUFF2, 0.25);
    panel(b, w, 0, w.l, EAVE, EAVE + 1.2, BUFF2, 0.12);
    if (w.l < 7 || doorway(w)) continue;
    const bays = Math.floor(w.l / 6.5), step = w.l / bays;
    for (let i = 0; i < bays; i++) {
      const c = step * (i + 0.5), h = Math.min(1.8, step * 0.3);
      panel(b, w, c - h - 0.35, c + h + 0.35, 7, 18, BUFF2, 0.08);
      panel(b, w, c - h, c + h, 7.4, 18, GLASS, 0.12);
      // the round head, as a fan
      const t = [(w.b[0] - w.a[0]) / w.l, (w.b[1] - w.a[1]) / w.l];
      const P = (s, y, o) => [w.a[0] + t[0] * s + w.out[0] * o, y, w.a[1] + t[1] * s + w.out[1] * o];
      for (let k = 0; k < 6; k++) for (const [r, col, o] of [[h + 0.35, BUFF2, 0.08], [h, GLASS, 0.12]]) {
        const q = (j) => P(c - Math.cos(j / 6 * Math.PI) * r, 18 + Math.sin(j / 6 * Math.PI) * r, o);
        face(b, P(c, 18, o), q(k), q(k + 1), q(k + 1), [w.out[0], 0, w.out[1]], col);
      }
      panel(b, w, c - 0.07, c + 0.07, 7.4, 18 + h, FRAME, 0.15);
      for (const y of [11, 14.5, 18]) panel(b, w, c - h, c + h, y, y + 0.14, FRAME, 0.15);
      // doors at the pavement under every other window
      if (i % 2 === 0) { panel(b, w, c - 1.6, c + 1.6, 0.12, 3.1, BOARD, 0.1); for (const k of [-0.75, 0.75]) panel(b, w, c + k - 0.6, c + k + 0.6, 0.2, 2.7, PANE, 0.13); }
    }
    for (let i = 0; i <= bays; i++) {
      const c = Math.min(w.l - 0.35, Math.max(0.35, step * i));
      panel(b, w, c - 0.35, c + 0.35, 3.6, 22.5, BUFF2, 0.3);
    }
  }
}

// the flat margin at the eave and the vault over it, ends and all
function roof(b, fine) {
  const { x0, x1, z0, z1 } = VAULT, zc = (z0 + z1) / 2, hw = (z1 - z0) / 2, N = fine ? 18 : 7;
  b.m.flat(OUTLINE.slice(), null, EAVE, 1, ROOF[0] - 20, ROOF[1] - 20, ROOF[2] - 20, S.roof, b.c);
  const at = (i) => [zc - Math.cos(i / N * Math.PI) * hw, EAVE + 0.05 + Math.sin(i / N * Math.PI) * (TOP - EAVE)];
  for (let i = 0; i < N; i++) {
    const [za, ya] = at(i), [zb, yb] = at(i + 1), n = [0, zb - za, -(yb - ya)];
    face(b, [x0, ya, za], [x1, ya, za], [x1, yb, zb], [x0, yb, zb], n, ROOF);
    // the vault is stood on from above, like the eaves under it (corners in the order that faces up)
    b.c.tri(x0, ya, za, x0, yb, zb, x1, yb, zb); b.c.tri(x0, ya, za, x1, yb, zb, x1, ya, za);
    if (fine) b.lit(LIT.vault, () => face(b, [x0, ya - 0.2, za], [x1, ya - 0.2, za], [x1, yb - 0.2, zb], [x0, yb - 0.2, zb], n.map((v) => -v), CEIL));
    for (const [x, side] of [[x0, -1], [x1, 1]]) {
      face(b, [x, EAVE, za], [x, EAVE, zb], [x, yb, zb], [x, ya, za], [side, 0, 0], BUFF);
      if (fine) b.lit(LIT.vault * 2, () => face(b, [x - side * 0.2, EAVE, za], [x - side * 0.2, EAVE, zb], [x - side * 0.2, yb, zb], [x - side * 0.2, ya, za], [-side, 0, 0], INNER));
    }
  }
  if (!fine) return;
  // ribs across the vault, outside and in
  for (let x = x0; x <= x1 + 0.1; x += (x1 - x0) / 10) {
    for (let i = 0; i < N; i++) {
      const [za, ya] = at(i), [zb, yb] = at(i + 1), n = [0, zb - za, -(yb - ya)];
      face(b, [x - 0.3, ya + 0.12, za], [x + 0.3, ya + 0.12, za], [x + 0.3, yb + 0.12, zb], [x - 0.3, yb + 0.12, zb], n, BUFF2);
      b.lit(LIT.vault, () => face(b, [x - 0.25, ya - 0.5, za], [x + 0.25, ya - 0.5, za], [x + 0.25, yb - 0.5, zb], [x - 0.25, yb - 0.5, zb], n.map((v) => -v), RIB));
    }
  }
}

function names(b) {
  const zc = (VAULT.z0 + VAULT.z1) / 2;
  for (const [x, nx] of [[VAULT.x0 - 0.3, -1], [VAULT.x1 + 0.3, 1]]) b.signs.push({ c: [x, EAVE + 5.5, zc], n: [nx, 0], w: 44, h: 6.5, kind: 'name', lines: ['UNITED CENTER'] });
  // the boards on the north and south faces
  for (const [z, nz] of [[861.2, -1], [987.3, 1]]) b.signs.push({ c: [-3993, 20.4, z], n: [0, nz], w: 16, h: 3.6, kind: 'name', lines: ['UNITED CENTER'] });
}

// the atrium: glass walls on a steel grid on its own outline, its doors open to the east
function atrium(b, fine) {
  const p = points(ATRIUM);
  const run = (a, c, y0) => {
    const l = Math.hypot(c[0] - a[0], c[1] - a[1]), k = Math.max(1, Math.round(l / 3.2)), n = [(c[1] - a[1]) / l, -(c[0] - a[0]) / l];
    face(b, [a[0], y0, a[1]], [c[0], y0, c[1]], [c[0], AH, c[1]], [a[0], AH, a[1]], [n[0], 0, n[1]], PANE);
    if (!fine) return;
    const q = (v, y) => [v[0] - n[0] * 0.1, y, v[1] - n[1] * 0.1];
    b.lit(LIT.atrium, () => face(b, q(a, y0), q(c, y0), q(c, AH), q(a, AH), [-n[0], 0, -n[1]], PANE));
    for (let i = 0; i <= k; i++) b.post(a[0] + (c[0] - a[0]) * i / k + n[0] * 0.08, a[1] + (c[1] - a[1]) * i / k + n[1] * 0.08, y0, AH, 0.08, FRAME);
    for (let y = 4.6; y < AH; y += 4.5) if (y > y0 + 0.1) b.bar([a[0] + n[0] * 0.08, a[1] + n[1] * 0.08], [c[0] + n[0] * 0.08, c[1] + n[1] * 0.08], y - 0.15, y + 0.15, 0.12, FRAME);
    if (y0 === 0) b.wall(a, c, 0, AH);
  };
  for (let i = 0; i + 1 < p.length; i++) {
    if (i === 3) { // the side with the doors
      const g0 = [EAST(GATE[0]), GATE[0]], g1 = [EAST(GATE[1]), GATE[1]];
      run(p[3], g0, 0); run(g0, g1, DOOR.h); run(g1, p[4], 0);
    } else run(p[i], p[i + 1], 0);
  }
  b.m.flat(ATRIUM.slice(), null, AH, 1, ROOF[0], ROOF[1], ROOF[2], S.roof, b.c);
  if (!fine) return;
  b.lit(LIT.atrium, () => b.m.flat(ATRIUM.slice(), null, AH - 0.2, -1, FRAME[0], FRAME[1], FRAME[2], S.plain, null));
  const x = EAST((GATE[0] + GATE[1]) / 2);
  b.bar([x + 1.6, GATE[0] - 1], [x + 1.6, GATE[1] + 1], 4.9, 5.3, 3.4, FRAME);
  for (const z of [GATE[0] - 0.8, GATE[1] + 0.8]) { b.post(EAST(z) + 3, z, 0, 5, 0.14, STEEL); b.c.post(EAST(z) + 3, z, 0.14, 5); }
  b.signs.push({ c: [x + 3.6, 5.95, (GATE[0] + GATE[1]) / 2], n: [1, 0], w: 10, h: 1.3, kind: 'name', lines: ['GATE 4'] });
}

// a rounded rectangle round the court, d metres out: n points, from the east round through the south
const COURT = [17, 11], N = 56;
function ring(d) {
  const r = d * 0.6 + 2, a = COURT[0] + d - r, c = COURT[1] + d - r, out = [];
  for (let i = 0; i < N; i++) {
    const t = (i + 0.5) / N * Math.PI * 2 - Math.PI / N * 8, x = Math.cos(t), z = Math.sin(t);
    out.push([OX + Math.sign(x) * a + x * r, OZ + Math.sign(z) * c + z * r]);
  }
  return out;
}
// segments of a ring that the way in cuts through: those on the east side near the middle
const tunnel = (p, q) => (p[0] + q[0]) / 2 > OX + 10 && Math.abs((p[1] + q[1]) / 2 - OZ) < 4.5;

function bowl(b) {
  const tier = (d0, d1, y0, y1, rows, open) => {
    const R = Array.from({ length: rows + 1 }, (_, i) => ring(d0 + (d1 - d0) * i / rows));
    for (let i = 0; i < rows; i++) {
      const ya = y0 + (y1 - y0) * i / rows, yb = y0 + (y1 - y0) * (i + 1) / rows;
      for (let k = 0; k < N; k++) {
        const p = R[i][k], q = R[i][(k + 1) % N], u = R[i + 1][k], v = R[i + 1][(k + 1) % N];
        if (open && tunnel(R[0][k], R[0][(k + 1) % N])) continue;
        b.lit(k % 9 === 0 ? LIT.floor : LIT.wall, () => b.floor([p[0], ya, p[1]], [q[0], ya, q[1]], [v[0], yb, v[1]], [u[0], yb, u[1]], k % 9 === 0 ? STEP : CEIL, 1));
        if (k % 9 === 0) continue; // an aisle
        const m = (s, t, f) => [s[0] + (t[0] - s[0]) * f, s[1] + (t[1] - s[1]) * f];
        const a = m(p, u, 0.45), c = m(q, v, 0.45), y = ya + (yb - ya) * 0.45;
        b.lit(LIT.seat, () => b.both([a[0], y, a[1]], [c[0], y, c[1]], [c[0], y + 0.55, c[1]], [a[0], y + 0.55, a[1]], SEAT));
      }
    }
    return R;
  };
  const low = tier(3, 24, 0.14, 10, 18, true), up = tier(27, 39, 10, 19, 10, false);
  const back = low[18], mid = up[0];
  for (let k = 0; k < N; k++) {
    const j = (k + 1) % N, p = back[k], q = back[j], u = mid[k], v = mid[j];
    // the walk between the tiers, and the walls that close the lower one's back and the upper one's top
    b.lit(LIT.floor, () => b.floor([p[0], 10, p[1]], [q[0], 10, q[1]], [v[0], 10, v[1]], [u[0], 10, u[1]], FLOOR, 1));
    const cut = tunnel(low[0][k], low[0][j]);
    b.lit(LIT.wall, () => b.both([p[0], cut ? 4.6 : 0, p[1]], [q[0], cut ? 4.6 : 0, q[1]], [q[0], 10, q[1]], [p[0], 10, p[1]], INNER));
    if (!cut) b.wall(p, q, 0, 8.6);
    const s = up[10][k], t = up[10][j];
    b.lit(LIT.wall, () => b.both([s[0], 19, s[1]], [t[0], 19, t[1]], [t[0], 21, t[1]], [s[0], 21, s[1]], INNER));
    b.wall(s, t, 19, 21);
    if (k % 2 === 0) b.lit(LIT.lamp, () => b.both([s[0], 21, s[1]], [t[0], 21, t[1]], [t[0], 21.5, t[1]], [s[0], 21.5, s[1]], LAMP));
  }
  // the cheeks of the way in: the ends of the rows it cuts
  for (let k = 0; k < N; k++) {
    const j = (k + 1) % N, a = tunnel(low[0][(k + N - 1) % N], low[0][k]), c = tunnel(low[0][k], low[0][j]);
    if (a === c) continue;
    for (let i = 0; i < 18; i++) {
      const p = low[i][k], q = low[i + 1][k], y0 = 0.14 + 9.86 * i / 18, y1 = 0.14 + 9.86 * (i + 1) / 18;
      b.lit(LIT.wall, () => b.both([p[0], 0, p[1]], [q[0], 0, q[1]], [q[0], y1, q[1]], [p[0], y0, p[1]], BASE));
      b.wall(p, q, 0, y0 + 0.2);
    }
  }
}

// the court and what stands on it, and the board that hangs over it
function court(b) {
  const flat = (x0, z0, x1, z1, y, col, share = LIT.court) => b.lit(share, () => b.floor([x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1], col));
  const L = 14.325, W = 7.62;
  flat(OX - COURT[0] - 2, OZ - COURT[1] - 2, OX + COURT[0] + 2, OZ + COURT[1] + 2, 0.14, FLOOR, LIT.floor);
  flat(OX - L - 1.5, OZ - W - 1.5, OX + L + 1.5, OZ + W + 1.5, 0.152, PAINT);
  flat(OX - L, OZ - W, OX + L, OZ + W, 0.165, WOOD);
  for (const k of [-1, 1]) {
    flat(OX - L, OZ + k * W - 0.05, OX + L, OZ + k * W + 0.05, 0.18, CHALK);
    flat(OX + k * L - 0.05, OZ - W, OX + k * L + 0.05, OZ + W, 0.18, CHALK);
    // the key, the hoop and its stand
    const e = OX + k * L, f = OX + k * (L - 5.8);
    flat(Math.min(e, f), OZ - 2.44, Math.max(e, f), OZ + 2.44, 0.173, PAINT);
    const hoop = OX + k * (L - 1.575);
    b.post(OX + k * (L + 1.2), OZ, 0.13, 3.2, 0.12, STEEL);
    b.c.post(OX + k * (L + 1.2), OZ, 0.12, 3.2);
    b.bar([OX + k * (L + 1.2), OZ], [OX + k * (L - 1.2), OZ], 3.1, 3.25, 0.12, STEEL);
    b.bar([OX + k * (L - 1.2), OZ - 0.91], [OX + k * (L - 1.2), OZ + 0.91], 2.9, 3.97, 0.08, CHALK);
    for (let i = 0; i < 12; i++) {
      const a = i / 12 * Math.PI * 2, c = (i + 1) / 12 * Math.PI * 2;
      b.bar([hoop + Math.cos(a) * 0.23, OZ + Math.sin(a) * 0.23], [hoop + Math.cos(c) * 0.23, OZ + Math.sin(c) * 0.23], 3.03, 3.07, 0.03, RIM);
    }
  }
  flat(OX - 0.05, OZ - W, OX + 0.05, OZ + W, 0.18, CHALK);
  for (let i = 0; i < 24; i++) {
    const a = i / 24 * Math.PI * 2, c = (i + 1) / 24 * Math.PI * 2, P = (t, r) => [OX + Math.cos(t) * r, 0.182, OZ + Math.sin(t) * r];
    b.lit(LIT.court, () => b.floor(P(a, 1.75), P(c, 1.75), P(c, 1.85), P(a, 1.85), CHALK));
  }
  // the board and its lines up to the vault
  b.bar([OX - 4, OZ], [OX + 4, OZ], 16, 22, 8, BOARD);
  for (const [nx, nz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) b.signs.push({ c: [OX + nx * 4.08, 19, OZ + nz * 4.08], n: [nx, nz], w: 7.2, h: 4.4, kind: 'video', bright: true, lines: ['CHICAGO'] });
  for (const [x, z] of [[-3.8, -3.8], [3.8, -3.8], [3.8, 3.8], [-3.8, 3.8]]) b.post(OX + x, OZ + z, 22, TOP - 1, 0.04, STEEL);
}

// floors of the concourse and the atrium, pylons of lamps under the vault
function inside(b) {
  b.lit(LIT.wall, () => b.m.flat(OUTLINE.slice(), null, 0.125, 1, FLOOR[0], FLOOR[1], FLOOR[2], S.plain, null));
  b.lit(LIT.atrium, () => b.m.flat(ATRIUM.slice(), null, 0.142, 1, BUFF2[0], BUFF2[1], BUFF2[2], S.plain, null));
  // a ceiling over the margin between the walls and the vault: each wall to the nearest edge of the vault
  const under = (p) => [Math.min(VAULT.x1, Math.max(VAULT.x0, p[0])), EAVE - 0.1, Math.min(VAULT.z1, Math.max(VAULT.z0, p[1]))];
  for (const w of walls()) b.lit(LIT.vault, () => face(b, [w.a[0], EAVE - 0.1, w.a[1]], [w.b[0], EAVE - 0.1, w.b[1]], under(w.b), under(w.a), [0, -1, 0], CEIL));
  for (let x = -34; x <= 34; x += 17) for (const z of [-20, 0, 20]) {
    if (!x && !z) continue;
    b.lit(LIT.lamp, () => b.bar([OX + x - 1.6, OZ + z], [OX + x + 1.6, OZ + z], 33, 33.4, 1.2, LAMP));
    b.post(OX + x, OZ + z, 33.4, EAVE + (TOP - EAVE) * Math.sin(Math.acos(z / ((VAULT.z1 - VAULT.z0) / 2))) - 0.3, 0.05, STEEL);
  }
}

function far() {
  const b = new Build();
  for (const w of walls()) {
    panel(b, w, 0, w.l, 0, EAVE + 1, BUFF, 0);
    if (w.l >= 7) panel(b, w, 1, w.l - 1, 7, 18, [130, 134, 132], 0.3);
  }
  roof(b, false);
  atrium(b, false);
  return b.m.arrays(OX, OZ);
}

/** Yields between pieces of work; returns the whole (see src/sites.js). */
export function* build() {
  const coarse = far();
  yield;
  const b = new Build();
  facade(b);
  yield;
  roof(b, true);
  names(b);
  atrium(b, true);
  yield;
  inside(b);
  court(b);
  yield;
  bowl(b);
  yield;
  const near = b.m.arrays(OX, OZ);
  yield;
  return { origin: [OX, OZ], far: coarse, near, col: b.c.build(), signs: b.signs, ways: b.ways };
}
