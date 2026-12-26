// Humboldt Park (see src/sites.js): the Prairie School boathouse with its three great arches on the map's outline,
// reeds along the lagoon beside it, and the two steel flags of Puerto Rico over Division Street (Paseo Boricua).
// No logos, no pictures used.
//
// Sources (text only; web search result summaries): https://webapps1.chicago.gov/landmarksweb/web/landmarkdetails.htm?lanId=1330
// (Schmidt, Garden & Martin, 1906-07); https://architecture.org/online-resources/buildings-of-chicago/humboldt-park and
// https://choosechicago.com/listing/humboldt-park-boat-house (Prairie style, a broad hipped roof, three arches);
// https://en.wikipedia.org/wiki/Paseo_Boricua (two steel flags about 18 m high across Division, 1995).
// Unconfirmed: every plan size inside the outline, the colours, the arches' size, which way they face, and the flags'
// exact places, poles and waves. The outline and building height are the map's (copied from public/city/).
import { made } from './museums.js';

const BRICK = [184, 150, 106], BRICK2 = [166, 132, 92], STONE = [212, 204, 184], TILE = [150, 82, 60], TILE2 = [130, 70, 52], DARK = [52, 54, 60], WOOD = [88, 60, 42], SOFFIT = [196, 176, 140];
const STEEL = [150, 156, 164], RED = [200, 40, 48], WHITE = [238, 238, 232], BLUE = [40, 84, 168], REED = [116, 138, 66], REED2 = [150, 150, 80];

// ---- the boathouse: u along the building, v across it (toward the lagoon to the south-east)
const C = [-6378, -2011], A = [0.946, 0.324];
const at = (u, y, v) => [C[0] + A[0] * u - A[1] * v, y, C[1] + A[1] * u + A[0] * v];
const xz = (u, v) => { const p = at(u, 0, v); return [p[0], p[2]]; };
const OUTLINE = [-6354.5, -1978.9, -6358.4, -1981.4, -6363.5, -1990.1, -6396.2, -2000.8, -6401, -2000.6, -6409.4, -1996.6, -6415.2, -1999.1, -6423.9, -2016.6, -6421, -2023.9, -6396.7, -2036.4, -6387.7, -2033.5, -6379.5, -2033.1, -6356.3, -2025.3, -6345.6, -2020.5, -6332, -1994.5, -6334.5, -1988.1, -6352.6, -1978.9];

// a flat quad on the wall v = const, proud of it by `off` toward side s
const face = (b, u0, u1, y0, y1, v, col) => b.both(at(u0, y0, v), at(u1, y0, v), at(u1, y1, v), at(u0, y1, v), col);
const end = (b, v0, v1, y0, y1, u, col) => b.both(at(u, y0, v0), at(u, y0, v1), at(u, y1, v1), at(u, y1, v0), col);

// a hipped roof with wide eaves over u0..u1, v0..v1
function hipped(b, u0, u1, v0, v1, y, rise) {
  const half = (v1 - v0) / 2, m = (v0 + v1) / 2, l = at(u0 + half, y + rise, m), r = at(u1 - half, y + rise, m);
  b.both(at(u0, y, v0), at(u1, y, v0), r, l, TILE); b.both(at(u0, y, v1), at(u1, y, v1), r, l, TILE2);
  for (const [u, t] of [[u0, l], [u1, r]]) { b.tri(at(u, y, v0), at(u, y, v1), t, TILE); b.tri(at(u, y, v1), at(u, y, v0), t, TILE); }
  b.both(at(u0, y - 0.3, v0), at(u1, y - 0.3, v0), at(u1, y - 0.3, v1), at(u0, y - 0.3, v1), SOFFIT);
  face(b, u0, u1, y - 0.3, y, v0, STONE); face(b, u0, u1, y - 0.3, y, v1, STONE);
  end(b, v0, v1, y - 0.3, y, u0, STONE); end(b, v0, v1, y - 0.3, y, u1, STONE);
}

function boat(b, fine) {
  // the stone terrace over the whole outline, level with the ground it stands on
  const c = xz(0, 0);
  for (let i = 0; i < OUTLINE.length; i += 2) {
    const j = (i + 2) % OUTLINE.length;
    b.floor([c[0], 0.16, c[1]], [OUTLINE[i], 0.16, OUTLINE[i + 1]], [OUTLINE[j], 0.16, OUTLINE[j + 1]], [c[0], 0.16, c[1]], STONE);
  }
  // the loggia: three arches on each long side, open right through
  const H = 6.4, SPAN = 9, PIER = 1.6, V = 8, U = (3 * SPAN + 4 * PIER) / 2;
  for (const v of [-V, V]) {
    for (let k = 0; k <= 3; k++) {
      const u = -U + k * (SPAN + PIER);
      for (const d of [-0.45, 0.45]) face(b, u, u + PIER, 0, H, v + d, BRICK);
      for (const e of [u, u + PIER]) end(b, v - 0.45, v + 0.45, 0, H, e, BRICK2);
      b.wall(xz(u, v), xz(u + PIER, v), 0, H); // a pier to walk round
      if (k === 3) break;
      // the arch over the opening: a half circle flattened, brick above it, a stone ring round it
      const x0 = u + PIER, r = SPAN / 2, spring = 2.9, rise = 2.7, n = fine ? 10 : 4;
      const top = (i) => [x0 + r - Math.cos(i / n * Math.PI) * r, spring + Math.sin(i / n * Math.PI) * rise];
      for (let i = 0; i < n; i++) {
        const [a0, y0] = top(i), [a1, y1] = top(i + 1);
        for (const d of [-0.45, 0.45]) b.both(at(a0, y0, v + d), at(a1, y1, v + d), at(a1, H, v + d), at(a0, H, v + d), BRICK);
        b.both(at(a0, y0, v - 0.45), at(a1, y1, v - 0.45), at(a1, y1, v + 0.45), at(a0, y0, v + 0.45), BRICK2);
        if (fine) for (const d of [-0.52, 0.52]) b.both(at(a0, y0, v + d), at(a1, y1, v + d), at(a1, y1 + 0.35, v + d), at(a0, y0 + 0.35, v + d), STONE);
      }
    }
  }
  hipped(b, -U - 2.6, U + 2.6, -V - 3, V + 3, H + 0.5, 3.1);
  for (const v of [-V - 0.5, V + 0.5]) face(b, -U, U, H, H + 0.5, v, BRICK2);
  // the two end pavilions
  for (const s of [-1, 1]) {
    const u0 = Math.min(s * U, s * (U + 11)), u1 = Math.max(s * U, s * (U + 11)), h = 4.8, W = 9;
    for (const v of [-W, W]) {
      face(b, u0, u1, 0, h, v, BRICK);
      b.wall(xz(u0, v), xz(u1, v), 0, h);
      if (!fine) continue;
      const o = v + Math.sign(v) * 0.08;
      face(b, u0, u1, 3.5, 3.75, o, STONE); face(b, u0, u1, 0.9, 1.1, o, STONE);
      for (let u = u0 + 1.2; u + 1.1 < u1; u += 1.9) face(b, u, u + 1.1, 1.2, 3.3, o, DARK);
    }
    for (const u of [u0, u1]) {
      end(b, -W, W, 0, h, u, BRICK2);
      b.wall(xz(u, -W), xz(u, W), 0, h);
    }
    if (fine) end(b, -1.2, 1.2, 0.16, 2.9, (s > 0 ? u1 : u0) + s * 0.08, WOOD);
    hipped(b, u0 - 1.8, u1 + 1.8, -W - 1.8, W + 1.8, h + 0.3, 2.3);
  }
}

// reeds on the lagoon's edge near the boathouse: [x, z, ...] on the shore
const SHORE = [-6259, -1932.3, -6258.5, -1934.4, -6244.2, -1928.5, -6244.7, -1926.3, -6245.2, -1924.2, -6245.7, -1922.1];
function reeds(b) {
  for (let i = 0; i < SHORE.length; i += 2) {
    const x = SHORE[i], z = SHORE[i + 1];
    for (let k = 0; k < 5; k++) {
      const a = i * 1.7 + k * 2.4, px = x + Math.cos(a) * 0.5 * (k % 3), pz = z + Math.sin(a) * 0.5 * (k % 3), h = 0.7 + (i + k) % 4 * 0.2;
      for (const [dx, dz] of [[0.12, 0], [0, 0.12]]) { b.tri([px - dx, 0, pz - dz], [px + dx, 0, pz + dz], [px, h, pz], k % 2 ? REED : REED2); b.tri([px + dx, 0, pz + dz], [px - dx, 0, pz - dz], [px, h, pz], k % 2 ? REED : REED2); }
    }
  }
}

export const boathouse = made(C[0], C[1], (b, fine) => { boat(b, fine); if (fine) reeds(b); });

// ---- Paseo Boricua: a pole on each pavement, the flag in steel waving between them high over Division Street
function flag(b, x, z0, z1, fine) {
  const Y0 = 9.4, Y1 = 17, n = fine ? 16 : 6;
  for (const z of [z0, z1]) {
    b.post(x, z, 0, 18, 0.35, STEEL);
    b.post(x, z, 0, 0.8, 0.6, DARK);
    b.c.post(x, z, 0.6, 18);
  }
  const span = z1 - z0 - 1.2;
  // s: 0 at the hoist to 1; y: 0 top to 1 bottom; o: proud of the sheet
  const P = (s, y, o = 0) => {
    const wave = Math.sin(s * Math.PI * 2.5) * 1.1 * Math.min(1, s * 3);
    return [x + wave + o, Y1 - y * (Y1 - Y0) + Math.sin(s * Math.PI * 3) * 0.35, z0 + 0.6 + s * span];
  };
  for (let i = 0; i < n; i++) {
    const s0 = i / n, s1 = (i + 1) / n;
    for (let k = 0; k < 5; k++) b.both(P(s0, k / 5), P(s1, k / 5), P(s1, (k + 1) / 5), P(s0, (k + 1) / 5), k % 2 ? WHITE : RED);
  }
  const reach = 0.45, T = fine ? 8 : 3;
  for (let i = 0; i < T; i++) {
    const s0 = i / T * reach, s1 = (i + 1) / T * reach, half = (s) => 0.5 * (1 - s / reach);
    for (const o of [-0.1, 0.1]) b.both(P(s0, 0.5 - half(s0), o), P(s1, 0.5 - half(s1), o), P(s1, 0.5 + half(s1), o), P(s0, 0.5 + half(s0), o), BLUE);
  }
  // the white star in the triangle
  const star = (i, o) => {
    const a = i / 10 * Math.PI * 2, r = i % 2 ? 0.55 : 1.35;
    return P(0.15 + Math.sin(a) * r / span, 0.5 - Math.cos(a) * r / (Y1 - Y0), o);
  };
  for (const o of [-0.22, 0.22]) for (let i = 0; i < 10; i++) { b.tri(P(0.15, 0.5, o), star(i, o), star(i + 1, o), WHITE); b.tri(star(i, o), P(0.15, 0.5, o), star(i + 1, o), WHITE); }
}

export const flagEast = made(-5145, -1556, (b, fine) => flag(b, -5145, -1566.2, -1546.8, fine));
export const flagWest = made(-5962, -1547, (b, fine) => flag(b, -5962, -1555.6, -1536.4, fine));
