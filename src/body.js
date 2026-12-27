// All character and vehicle geometry, built in code.
//
// Conventions for everything here: metres, y up, FORWARD IS -Z at yaw = 0, yaw rotates about +y like
// three.js rotation.y, so forward = (-sin yaw, 0, -cos yaw) and the object's right hand side is +x.
// Origins: person/car at ground between the feet/wheels; boat at the waterline; helicopter under the skids.
//
// Attributes: position, normal, color (vec3), part (float), paint (float, 1 = tintable area).
// personGeometry also has skinIndex/skinWeight. For instanced meshes coloured with setColorAt use carMaterial()
// (works for people too, best with personGeometry({ shirt: 0xffffff })): the instance colour tints only the painted parts.
//
// Crowd vertex animation: `part` is an index into PARTS/PIVOTS. Swing a limb by rotating about
// the x axis through PIVOTS[part]. Positive angle swings a hanging limb forward. Lower limbs (fore arm,
// shin, foot) are children of PARENTS[part]: apply the own rotation first, then the parent's.
// Knees bend with a negative angle, elbows with a positive one.
import * as THREE from 'three/webgpu';
import { Fn, attribute, instance, instanceColor, int, ivec2, mix, normalLocal, positionLocal, textureLoad, uniform, vertexIndex } from 'three/tsl';

export const PARTS = { hips: 0, chest: 1, head: 2, upperArmL: 3, foreArmL: 4, upperArmR: 5, foreArmR: 6, thighL: 7, shinL: 8, thighR: 9, shinR: 10, footL: 11, footR: 12 };
export const PIVOTS = [
  [0, 0.95, 0], [0, 1.06, 0], [0, 1.5, 0],
  [-0.215, 1.41, 0], [-0.245, 1.14, 0], [0.215, 1.41, 0], [0.245, 1.14, 0],
  [-0.095, 0.92, 0], [-0.095, 0.5, 0], [0.095, 0.92, 0], [0.095, 0.5, 0],
  [-0.095, 0.09, 0], [0.095, 0.09, 0],
];
export const PARENTS = [-1, 0, 1, 1, 3, 1, 5, 0, 7, 0, 9, 8, 10];

const rgb = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };

export function personGeometry(opts = {}) {
  const skin = rgb(opts.skin ?? 0xc98f6b), shirt = rgb(opts.shirt ?? 0xe0563a), pants = rgb(opts.pants ?? 0x2e3a55);
  const shoe = rgb(opts.shoe ?? 0xe9e4d8), hair = rgb(opts.hair ?? 0x33211a), trim = rgb(opts.trim ?? 0xf0c24a);
  const pos = [], col = [], part = [], paint = [], si = [], sw = [], index = [];

  // rings: [y, rx, rz, cx, cz, blendBone, blendWeight], bottom to top
  function loft(bone, color, seg, rings, { tint = 0, capB = 0.015, capT = 0.015 } = {}) {
    const vert = (x, y, z, r) => {
      pos.push(x, y, z); col.push(color[0], color[1], color[2]); part.push(bone); paint.push(tint);
      const b = r[5] ?? bone, w = r[6] ?? 0;
      si.push(bone, b, 0, 0); sw.push(1 - w, w, 0, 0);
      return pos.length / 3 - 1;
    };
    const first = pos.length / 3;
    for (const r of rings) {
      for (let i = 0; i < seg; i++) {
        const a = (i + 0.5) / seg * Math.PI * 2;
        vert(r[3] + Math.cos(a) * r[1], r[0], r[4] + Math.sin(a) * r[2], r);
      }
    }
    for (let j = 0; j + 1 < rings.length; j++) {
      for (let i = 0; i < seg; i++) {
        const a = first + j * seg + i, b = first + j * seg + (i + 1) % seg;
        index.push(a, a + seg, b, b, a + seg, b + seg);
      }
    }
    const lo = rings[0], hi = rings[rings.length - 1], last = first + (rings.length - 1) * seg;
    const pb = vert(lo[3], lo[0] - capB, lo[4], lo), pt = vert(hi[3], hi[0] + capT, hi[4], hi);
    for (let i = 0; i < seg; i++) {
      index.push(pb, first + i, first + (i + 1) % seg);
      index.push(pt, last + (i + 1) % seg, last + i);
    }
  }

  const P = PARTS;
  for (const s of [-1, 1]) {
    const L = s < 0;
    const thigh = L ? P.thighL : P.thighR, shin = L ? P.shinL : P.shinR, foot = L ? P.footL : P.footR;
    const ua = L ? P.upperArmL : P.upperArmR, fa = L ? P.foreArmL : P.foreArmR;
    const lx = 0.095 * s;
    loft(foot, shoe, 8, [
      [0.02, 0.062, 0.128, lx, -0.045], [0.065, 0.068, 0.132, lx, -0.042], [0.115, 0.052, 0.07, lx, -0.005],
    ], { capB: 0.012, capT: 0.01 });
    loft(shin, pants, 8, [
      [0.1, 0.05, 0.054, lx, 0], [0.27, 0.064, 0.072, lx, 0.008], [0.44, 0.06, 0.063, lx, 0],
      [0.51, 0.068, 0.07, lx, -0.004, thigh, 0.5],
    ], { capB: 0, capT: 0.03 });
    loft(thigh, pants, 8, [
      [0.49, 0.067, 0.07, lx, -0.002, shin, 0.5], [0.58, 0.072, 0.076, lx, 0], [0.74, 0.085, 0.092, lx, 0],
      [0.9, 0.09, 0.098, lx * 0.95, 0, P.hips, 0.5],
    ], { capB: 0.03 });
    loft(ua, shirt, 8, [
      [1.13, 0.044, 0.046, 0.247 * s, 0, fa, 0.5], [1.24, 0.05, 0.052, 0.24 * s, 0], [1.36, 0.062, 0.064, 0.228 * s, 0],
      [1.43, 0.064, 0.066, 0.21 * s, 0, P.chest, 0.4],
    ], { tint: 1, capT: 0.035 });
    loft(fa, shirt, 8, [
      [0.9, 0.039, 0.04, 0.254 * s, -0.004], [1.02, 0.047, 0.05, 0.25 * s, 0], [1.14, 0.045, 0.047, 0.246 * s, 0, ua, 0.5],
    ], { tint: 1, capB: 0, capT: 0.03 });
    loft(fa, skin, 6, [
      [0.79, 0.022, 0.034, 0.255 * s, -0.006], [0.84, 0.032, 0.048, 0.255 * s, -0.008], [0.9, 0.026, 0.032, 0.254 * s, -0.004],
    ], { capB: 0.02 });
  }
  loft(P.hips, pants, 10, [
    [0.86, 0.14, 0.1, 0, 0], [0.95, 0.163, 0.115, 0, 0.004], [1.04, 0.142, 0.098, 0, 0, P.chest, 0.3],
  ], { capB: 0.03 });
  loft(P.hips, trim, 10, [[1.02, 0.15, 0.106, 0, 0], [1.065, 0.147, 0.104, 0, 0, P.chest, 0.5]], { capB: 0, capT: 0 });
  loft(P.chest, shirt, 10, [
    [1.055, 0.142, 0.1, 0, 0, P.hips, 0.4], [1.16, 0.148, 0.103, 0, 0], [1.3, 0.182, 0.122, 0, -0.008],
    [1.41, 0.19, 0.115, 0, 0], [1.475, 0.14, 0.09, 0, 0.004],
  ], { tint: 1, capT: 0.035 });
  loft(P.head, skin, 8, [[1.47, 0.05, 0.052, 0, 0, P.chest, 0.4], [1.57, 0.048, 0.05, 0, 0]], { capB: 0, capT: 0 });
  loft(P.head, skin, 10, [
    [1.555, 0.05, 0.062, 0, -0.022], [1.6, 0.088, 0.096, 0, -0.008], [1.67, 0.104, 0.11, 0, 0], [1.74, 0.098, 0.105, 0, 0.002],
    [1.79, 0.062, 0.07, 0, 0.004],
  ]);
  const eye = rgb(0x1c1a1e);
  for (const x of [-0.038, 0.038]) loft(P.head, eye, 4, [[1.66, 0.017, 0.011, x, -0.104], [1.685, 0.017, 0.011, x, -0.104]], { capB: 0.003, capT: 0.003 });
  loft(P.head, hair, 10, [
    [1.615, 0.075, 0.05, 0, 0.078], [1.69, 0.112, 0.1, 0, 0.028], [1.755, 0.109, 0.118, 0, 0.012],
    [1.805, 0.066, 0.08, 0, 0.004],
  ], { capT: 0.012 });

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('part', new THREE.Float32BufferAttribute(part, 1));
  g.setAttribute('paint', new THREE.Float32BufferAttribute(paint, 1));
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
  g.setIndex(index);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

/* ------------------------------------------------------------------ flat shaded builder for vehicles */

class Flat {
  constructor() { this.pos = []; this.nor = []; this.col = []; this.part = []; this.paint = []; }
  // the triangle is wound so that it faces away from point c
  tri(a, b, d, color, c, paint = 0, part = 0) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-7) { if (!this.keep) return; ny = 1; nx = nz = 0; } // kept where every shape must have the same triangles
    else { nx /= l; ny /= l; nz /= l; }
    const out = nx * ((a[0] + b[0] + d[0]) / 3 - c[0]) + ny * ((a[1] + b[1] + d[1]) / 3 - c[1]) + nz * ((a[2] + b[2] + d[2]) / 3 - c[2]);
    const flip = out < 0;
    if (flip) { nx = -nx; ny = -ny; nz = -nz; }
    for (const p of flip ? [a, d, b] : [a, b, d]) {
      this.pos.push(p[0], p[1], p[2]); this.nor.push(nx, ny, nz);
      this.col.push(color[0], color[1], color[2]); this.part.push(part); this.paint.push(paint);
    }
  }
  quad(a, b, d, e, color, c, paint = 0, part = 0) {
    this.tri(a, b, d, color, c, paint, part);
    this.tri(a, d, e, color, c, paint, part);
  }
  box(x, y, z, sx, sy, sz, color, paint = 0) {
    const c = [x, y, z], p = [];
    for (let i = 0; i < 8; i++) p.push([x + (i & 1 ? sx : -sx) / 2, y + (i & 2 ? sy : -sy) / 2, z + (i & 4 ? sz : -sz) / 2]);
    for (const [a, b, d, e] of [[0, 1, 3, 2], [4, 5, 7, 6], [0, 1, 5, 4], [2, 3, 7, 6], [0, 2, 6, 4], [1, 3, 7, 5]]) {
      this.quad(p[a], p[b], p[d], p[e], color, c, paint);
    }
  }
  // inset panel floating just off a quad a(u0v0) b(u1v0) d(u1v1) e(u0v1)
  panel(a, b, d, e, u0, u1, v0, v1, color, c, off = 0.012, paint = 0) {
    const at = (u, v) => [0, 1, 2].map((i) => (a[i] * (1 - u) + b[i] * u) * (1 - v) + (e[i] * (1 - u) + d[i] * u) * v);
    const q = [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)];
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = e[0] - a[0], vy = e[1] - a[1], vz = e[2] - a[2];
    let n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const l = Math.hypot(...n) || 1;
    const s = (n[0] * (a[0] - c[0]) + n[1] * (a[1] - c[1]) + n[2] * (a[2] - c[2])) < 0 ? -1 : 1;
    for (const p of q) for (let i = 0; i < 3; i++) p[i] += s * n[i] / l * off;
    this.quad(q[0], q[1], q[2], q[3], color, c, paint);
  }
  // loft of closed cross sections (same point count) along the list
  loft(rings, colorOf, caps = true) {
    const mid = (r) => r.reduce((m, p) => [m[0] + p[0] / r.length, m[1] + p[1] / r.length, m[2] + p[2] / r.length], [0, 0, 0]);
    const n = rings[0].length;
    for (let j = 0; j + 1 < rings.length; j++) {
      const A = rings[j], B = rings[j + 1], ca = mid(A), cb = mid(B);
      const c = [(ca[0] + cb[0]) / 2, (ca[1] + cb[1]) / 2, (ca[2] + cb[2]) / 2];
      for (let i = 0; i < n; i++) {
        const k = (i + 1) % n, [color, paint] = colorOf(j, i);
        this.quad(A[i], A[k], B[k], B[i], color, c, paint);
      }
    }
    if (!caps) return;
    for (const [r, nb, j] of [[rings[0], rings[1], 0], [rings[rings.length - 1], rings[rings.length - 2], rings.length - 2]]) {
      const c = mid(r), inner = mid(nb), [color, paint] = colorOf(j, -1);
      for (let i = 0; i < n; i++) this.tri(c, r[i], r[(i + 1) % n], color, inner, paint);
    }
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('part', new THREE.Float32BufferAttribute(this.part, 1));
    g.setAttribute('paint', new THREE.Float32BufferAttribute(this.paint, 1));
    g.computeBoundingSphere();
    return g;
  }
}

const WHITE = [1, 1, 1];
const DARK = rgb(0x1b1e24), GLASS = rgb(0x2b4a63), TRIM = rgb(0x3a3f47), CHROME = rgb(0xb9c0c8);
const HEAD = rgb(0xfff3c4), TAIL = rgb(0xd8262b), WOOD = rgb(0xa9713f), CREAM = rgb(0xece6d6);

export const CAR = { wheelR: 0.34, trackHalf: 0.81, frontZ: -1.4, rearZ: 1.4, length: 4.5, width: 1.86 };
// The five cars of the streets; a car's kind is its number here. Sizes in metres, height to the top of the roof or sign.
export const CAR_KINDS = [
  { name: 'sedan', length: 4.5, width: 1.86, height: 1.45 },
  { name: 'suv', length: 4.8, width: 1.98, height: 1.85 },
  { name: 'compact', length: 3.9, width: 1.8, height: 1.62 },
  { name: 'sports', length: 4.4, width: 1.96, height: 1.2 },
  { name: 'taxi', length: 4.5, width: 1.86, height: 1.63 },
];

function addWheel(f, x, y, z, part, R = CAR.wheelR) {
  const W = 0.13, N = 10, c = [x, y, z];
  const pt = (i, r, dx) => {
    const a = i / N * Math.PI * 2;
    return [x + dx, y + Math.cos(a) * r, z + Math.sin(a) * r];
  };
  for (let i = 0; i < N; i++) {
    f.quad(pt(i, R, -W), pt(i + 1, R, -W), pt(i + 1, R, W), pt(i, R, W), DARK, c, 0, part);
    for (const s of [-1, 1]) {
      f.tri([x + s * W, y, z], pt(i, R, s * W), pt(i + 1, R, s * W), DARK, c, 0, part);
      f.tri([x + s * (W + 0.035), y, z], pt(i, R * 0.62, s * (W + 0.008)), pt(i + 1, R * 0.62, s * (W + 0.008)), i % 5 === 0 ? TRIM : CHROME, c, 0, part);
    }
  }
}

// one wheel centred on the origin, axle along x
export function wheelGeometry() {
  const f = new Flat();
  addWheel(f, 0, 0, 0, 0);
  return f.geometry();
}

/*
 * The five shapes. All have the same stations, panels and boxes in the same order, only other numbers, so their
 * vertices match one for one (fleetGeometry relies on that).
 *   front, rear: how far the body reaches ahead of and behind the middle. axles: z of the front and rear wheels.
 *   clear: height of the underside. top: height of the body at its 15 stations, nose to tail.
 *   cab: [sill y, roof y, half width below, half width at the roof, z of its front and back below, the same at the roof]
 */
const SEDAN = {
  front: 2.25, rear: 2.27, axles: [-1.4, 1.4], R: 0.34, clear: 0.27,
  top: [0.68, 0.77, 0.82, 0.84, 0.87, 0.9, 0.92, 0.95, 0.97, 0.98, 0.99, 0.99, 0.98, 0.95, 0.82],
  cab: [0.9, 1.43, 0.85, 0.69, -0.98, 1.55, -0.28, 0.93],
};
export const CAR_SHAPES = [
  SEDAN,
  {
    front: 2.38, rear: 2.42, axles: [-1.5, 1.5], R: 0.41, clear: 0.36,
    top: [0.88, 1.02, 1.07, 1.09, 1.11, 1.13, 1.15, 1.17, 1.18, 1.18, 1.19, 1.19, 1.18, 1.16, 1.04],
    cab: [1.1, 1.85, 0.93, 0.82, -0.92, 2.34, -0.46, 2.2],
  },
  {
    front: 1.93, rear: 1.95, axles: [-1.22, 1.22], R: 0.32, clear: 0.27,
    top: [0.7, 0.81, 0.87, 0.9, 0.93, 0.95, 0.97, 1.0, 1.01, 1.02, 1.03, 1.03, 1.02, 1.0, 0.9],
    cab: [0.93, 1.62, 0.83, 0.72, -0.92, 1.86, -0.36, 1.62],
  },
  {
    front: 2.2, rear: 2.2, axles: [-1.38, 1.32], R: 0.32, clear: 0.19,
    top: [0.47, 0.57, 0.68, 0.73, 0.76, 0.76, 0.75, 0.77, 0.83, 0.86, 0.9, 0.9, 0.88, 0.85, 0.74],
    cab: [0.74, 1.2, 0.82, 0.6, -0.36, 1.5, 0.3, 0.86],
  },
  SEDAN, // the taxi, with its sign
];
const TAXI = 4, SIGN = [0.98, 0.9, 0.45];
// TAXI in strokes: four corners in a letter's own square, u to the reader's right, v up
const bar = (u0, v0, u1, v1) => [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
const slant = (from, to) => [[from - 0.13, -0.5], [from + 0.13, -0.5], [to + 0.13, 0.5], [to - 0.13, 0.5]];
const LETTERS = [
  [bar(-0.5, 0.28, 0.5, 0.5), bar(-0.13, -0.5, 0.13, 0.28)],
  [slant(-0.37, -0.05), slant(0.37, 0.05), bar(-0.24, -0.2, 0.24, 0.0)],
  [slant(-0.37, 0.37), slant(0.37, -0.37)],
  [bar(-0.13, -0.5, 0.13, 0.5)],
];

// the plain sign on a taxi's roof; on the other shapes it is shrunk to a point inside the cabin
function addSign(f, on, roof, letters = true) {
  const y = roof + 0.11, z = 0.34, k = on ? 1 : 0;
  const at = on ? (x, v) => [x, y + v, z] : () => [0, 1.0, z];
  f.box(0, on ? y : 1.0, z, 0.72 * k, 0.19 * k, 0.22 * k, SIGN);
  for (const face of letters ? [-1, 1] : []) {
    LETTERS.forEach((letter, i) => {
      // read from in front the car's right is on the left
      const x = (i - 1.5) * 0.16 * face;
      for (const q of letter) {
        const c = q.map(([u, v]) => { const p = at(x + u * 0.11 * face, v * 0.12); if (on) p[2] = z + face * 0.114; return p; });
        f.quad(c[0], c[1], c[2], c[3], DARK, [x, y, z], 0);
      }
    });
  }
}

// brake and reverse give the same car with those lamps lit: colours past 1, so they show in shade too
export function carGeometry({ kind = 0, wheels = true, brake = false, reverse = false } = {}) {
  const f = new Flat();
  f.keep = true;
  const S = CAR_SHAPES[kind] ?? SEDAN, w = (CAR_KINDS[kind] ?? CAR_KINDS[0]).width / 1.86, R = S.R, [za, zb] = S.axles;
  const F = -S.front, B = S.rear, arch = 2 * R - 0.04, top = 2 * R + 0.06, c0 = S.clear, d = c0 - 0.27;
  const Z = [F, F + 0.15, za - R - 0.12, za - R, za, za + R, za + R + 0.12, (za + zb) / 2, zb - R - 0.12, zb - R, zb, zb + R, zb + R + 0.12, B - 0.12, B];
  const bottom = [0.4 + d, 0.28 + d, 0.3 + d, arch, top, arch, c0, c0, c0, arch, top, arch, 0.32 + d, 0.36 + d, 0.46 + d];
  const half = [0.74, 0.87, 0.92, 0.93, 0.94, 0.93, 0.92, 0.93, 0.93, 0.94, 0.94, 0.93, 0.92, 0.87, 0.76];
  const rings = Z.map((z, i) => {
    const b = bottom[i], t = S.top[i], h = half[i] * w;
    const m1 = Math.min(b + 0.16, t - 0.05), m2 = Math.max(m1, t - 0.1);
    return [[-h * 0.93, b, z], [-h, m1, z], [-h, m2, z], [-h * 0.88, t, z], [h * 0.88, t, z], [h, m2, z], [h, m1, z], [h * 0.93, b, z]];
  });
  const arches = [3, 4, 9, 10];
  f.loft(rings, (j, i) => (i === 7 || (i === 0 && !arches.includes(j) && j !== 2 && j !== 8) ? [TRIM, 0] : [WHITE, 1]));

  // greenhouse
  const [by, ty, bw, tw, zf, zr, tf, tr] = S.cab;
  const b = [[-bw, by, zf], [bw, by, zf], [bw, by + 0.07, zr], [-bw, by + 0.07, zr]];
  const t = [[-tw, ty, tf], [tw, ty, tf], [tw, ty - 0.01, tr], [-tw, ty - 0.01, tr]];
  const c = [0, by + 0.15, (zf + zr) / 2];
  f.quad(b[0], b[1], t[1], t[0], WHITE, c, 1); // windscreen frame
  f.quad(b[2], b[3], t[3], t[2], WHITE, c, 1);
  f.quad(b[1], b[2], t[2], t[1], WHITE, c, 1);
  f.quad(b[3], b[0], t[0], t[3], WHITE, c, 1);
  f.quad(t[0], t[1], t[2], t[3], WHITE, c, 1);
  f.panel(b[0], b[1], t[1], t[0], 0.05, 0.95, 0.08, 0.92, GLASS, c);
  f.panel(b[2], b[3], t[3], t[2], 0.07, 0.93, 0.12, 0.88, GLASS, c);
  for (const [a0, a1, a2, a3] of [[b[1], b[2], t[2], t[1]], [b[0], b[3], t[3], t[0]]]) {
    f.panel(a0, a1, a2, a3, 0.1, 0.5, 0.1, 0.87, GLASS, c);
    f.panel(a0, a1, a2, a3, 0.54, 0.87, 0.1, 0.87, GLASS, c);
  }
  const nose = S.top[0] - 0.08, tail = S.top[14] - 0.07, belt = S.top[7];
  for (const s of [-1, 1]) {
    f.box(0.98 * w * s, by + 0.12, zf + 0.2, 0.2, 0.11, 0.13, WHITE, 1); // mirrors
    f.box(0.9 * w * s, by + 0.04, zf + 0.2, 0.1, 0.05, 0.07, TRIM);
    f.box(0.933 * w * s, c0 + 0.29, (za + zb) / 2, 0.02, 0.05, zb - za - 2 * R - 0.42, TRIM); // side strip
    f.box(0.938 * w * s, belt - 0.15, -0.12, 0.02, 0.035, 0.16, TRIM); // handles
    f.box(0.938 * w * s, belt - 0.13, 0.72, 0.02, 0.035, 0.16, TRIM);
    f.box(0.5 * w * s, nose, F - 0.005, 0.34, 0.1, 0.05, HEAD);
    f.box(0.5 * w * s, tail, B - 0.01, 0.36, 0.11, 0.05, brake ? [3.2, 0.2, 0.15] : TAIL);
    if (reverse) f.box(0.23 * w * s, tail, B, 0.13, 0.09, 0.05, [2.6, 2.6, 2.4]);
  }
  f.box(0, nose - 0.06, F - 0.005, 0.56 * w, 0.13, 0.05, DARK); // grille
  f.box(0, c0 + 0.13, F + 0.03, 1.5 * w, 0.14, 0.14, TRIM); // bumpers
  f.box(0, c0 + 0.2, B - 0.04, 1.56 * w, 0.16, 0.14, TRIM);
  f.box(0, c0 + 0.37, B, 0.42, 0.11, 0.02, CREAM); // plate
  for (const z of S.axles) f.box(0, R + 0.14, z, 1.3 * w, 0.5, 2 * R + 0.1, DARK); // wheel wells
  addSign(f, kind === TAXI, ty);
  if (wheels) {
    let part = 1;
    for (const z of S.axles) for (const s of [-1, 1]) addWheel(f, CAR.trackHalf * w * s, R, z, part++, R);
  }
  return f.geometry();
}

const AMBER = [2.7, 0.8, 0.02];
/** The lit turn signal lamps of one side (-1 left, 1 right) of a car: front and rear corner and a repeater on the
 * mirror. Drawn over the body only while they are lit. */
export function signalGeometry(kind, side) {
  const f = new Flat();
  f.keep = true;
  const S = CAR_SHAPES[kind] ?? SEDAN, w = (CAR_KINDS[kind] ?? CAR_KINDS[0]).width / 1.86, [by, , , , zf] = S.cab;
  f.box(0.73 * w * side, S.top[0] - 0.08, -S.front + 0.02, 0.13, 0.11, 0.1, AMBER);
  f.box(0.74 * w * side, S.top[14] - 0.07, S.rear - 0.03, 0.13, 0.12, 0.1, AMBER);
  f.box(1.09 * w * side, by + 0.12, zf + 0.2, 0.04, 0.07, 0.15, AMBER);
  return f.geometry();
}

// a car at the kerb in as few triangles as will do, one shape per type
function lowCarGeometry(kind) {
  const f = new Flat();
  f.keep = true;
  const S = CAR_SHAPES[kind], h = CAR_KINDS[kind].width / 2, [by, ty, bw, tw, zf, zr, tf, tr] = S.cab;
  const low = S.clear + 0.05, Z = [-S.front, S.axles[0], S.axles[1], S.rear], tops = [S.top[0], S.top[4], S.top[10], S.top[14]];
  f.loft(Z.map((z, i) => {
    const x = i === 0 || i === 3 ? h * 0.85 : h;
    return [[-x, low, z], [-x, tops[i], z], [x, tops[i], z], [x, low, z]];
  }), () => [WHITE, 1]);
  const b = [[-bw, by, zf], [bw, by, zf], [bw, by, zr], [-bw, by, zr]];
  const t = [[-tw, ty, tf], [tw, ty, tf], [tw, ty, tr], [-tw, ty, tr]], c = [0, by + 0.1, (zf + zr) / 2];
  for (let i = 0; i < 4; i++) f.quad(b[i], b[(i + 1) % 4], t[(i + 1) % 4], t[i], GLASS, c, 0);
  f.quad(t[0], t[1], t[2], t[3], WHITE, c, 1);
  for (const z of S.axles) f.box(0, S.R, z, h * 2 + 0.06, S.R * 2, S.R * 1.9, DARK);
  f.box(0, S.top[0] - 0.08, -S.front - 0.005, h * 1.7, 0.12, 0.03, HEAD);
  f.box(0, S.top[14] - 0.07, S.rear + 0.005, h * 1.7, 0.12, 0.03, TAIL);
  addSign(f, kind === TAXI, ty, false);
  return f.geometry();
}

/*
 * The fleet: traffic and parked cars of every type in one draw call each. The geometry is the sedan's; where the
 * vertices of each type are (and their normals) is in a small float texture, a column per vertex and two rows per
 * type, and the vertex shader takes the row of its instance. The caller adds an instanced vec4 attribute 'tint':
 * the paint in xyz, the type (CAR_KINDS) in w.
 */
const fleets = [];
function fleet(low) {
  return fleets[+low] ??= (() => {
    const shapes = CAR_KINDS.map((k, i) => (low ? lowCarGeometry(i) : carGeometry({ kind: i })));
    const geometry = shapes[0], n = geometry.attributes.position.count, data = new Float32Array(n * 4 * 2 * shapes.length);
    shapes.forEach((g, k) => {
      const at = [g.attributes.position.array, g.attributes.normal.array];
      for (let row = 0; row < 2; row++) for (let i = 0; i < n; i++) data.set(at[row].subarray(i * 3, i * 3 + 3), ((k * 2 + row) * n + i) * 4);
    });
    geometry.deleteAttribute('part');
    // nothing of the sedan's own size may cull an SUV
    geometry.boundingSphere.radius += 0.6;
    const texture = new THREE.DataTexture(data, n, 2 * shapes.length, THREE.RGBAFormat, THREE.FloatType);
    texture.needsUpdate = true;
    return { geometry, texture };
  })();
}

/** The geometry for an InstancedMesh of cars; a fresh one each call, so the caller may add its attributes. */
export const fleetGeometry = ({ low = false } = {}) => fleet(low).geometry.clone();

/** Its material. Shadows come out in each type's shape too, since the shape is taken in positionNode. */
export function fleetMaterial({ low = false, roughness = 0.55 } = {}) {
  const { texture } = fleet(low);
  const m = low ? new THREE.MeshLambertNodeMaterial() : new THREE.MeshStandardNodeMaterial({ roughness, metalness: 0.05 });
  const tint = attribute('tint', 'vec4');
  m.positionNode = Fn((builder) => {
    const row = int(tint.w.add(0.5)).mul(2);
    normalLocal.assign(textureLoad(texture, ivec2(vertexIndex, row.add(1))).xyz);
    positionLocal.assign(textureLoad(texture, ivec2(vertexIndex, row)).xyz);
    instance(builder.object.instanceMatrix); // placed again, now that the shape is the right one
    return positionLocal;
  })();
  const vc = attribute('color', 'vec3');
  m.colorNode = mix(vc, vc.mul(tint.xyz), attribute('paint', 'float'));
  return m;
}

// origin at the waterline; SEAT is where the driver's feet go
export const BOAT_SEAT = [0, 0.22, 0.75];
export function boatGeometry() {
  const f = new Flat();
  // [z, halfWidth, keelY, deckY]
  const S = [[-3.2, 0.03, 0.38, 0.86], [-2.6, 0.55, 0.0, 0.8], [-1.6, 0.98, -0.22, 0.72], [-0.7, 1.14, -0.28, 0.66], [1.4, 1.18, -0.28, 0.6], [2.7, 1.05, -0.22, 0.6]];
  const rings = S.map(([z, w, k, d]) => [[0, k, z], [-w * 0.86, k + 0.24, z], [-w, d, z], [-w * 0.82, d + 0.04, z], [w * 0.82, d + 0.04, z], [w, d, z], [w * 0.86, k + 0.24, z]]);
  f.loft(rings, (j, i) => {
    if (i === 3) return [j >= 3 ? WOOD : CREAM, 0];
    if (i === 0 || i === 6) return [CREAM, 0];
    return [WHITE, 1];
  });
  for (const s of [-1, 1]) {
    f.box(0.99 * s, 0.73, 1.0, 0.16, 0.2, 3.3, WHITE, 1); // gunwales
    f.box(1.0 * s, 0.85, 1.0, 0.19, 0.05, 3.34, CREAM);
    f.box(0.48 * s, 0.78, 1.0, 0.52, 0.16, 0.5, CREAM); // seats
    f.box(0.48 * s, 1.0, 1.27, 0.52, 0.42, 0.13, CREAM);
    f.box(0.3 * s, 0.72, 2.6, 0.12, 0.3, 0.1, TRIM);
  }
  f.box(0, 0.76, -0.55, 1.9, 0.22, 0.45, WHITE, 1); // console
  const c = [0, 0.8, 0.5];
  f.quad([-0.9, 0.87, -0.72], [0.9, 0.87, -0.72], [0.74, 1.27, -0.4], [-0.74, 1.27, -0.4], GLASS, c);
  f.box(0, 1.28, -0.4, 1.52, 0.04, 0.05, CHROME);
  f.box(0.48, 0.94, -0.3, 0.34, 0.05, 0.05, DARK); // wheel
  f.box(0, 0.86, 2.8, 0.46, 0.5, 0.42, DARK); // outboard
  f.box(0, 1.13, 2.8, 0.4, 0.08, 0.36, TAIL);
  f.box(0, 0.25, 2.85, 0.14, 0.8, 0.16, TRIM);
  return f.geometry();
}

export const HELI = { rotorY: 2.78, tailX: 0.2, tailY: 1.78, tailZ: 4.75 };
export function heliGeometry() {
  const f = new Flat();
  const oct = (z, cy, rx, ry) => {
    const r = [];
    for (let i = 0; i < 8; i++) {
      const a = (i + 0.5) / 8 * Math.PI * 2;
      r.push([Math.cos(a) * rx, cy + Math.sin(a) * ry, z]);
    }
    return r;
  };
  const rings = [oct(-2.3, 1.15, 0.22, 0.18), oct(-1.95, 1.22, 0.68, 0.55), oct(-1.2, 1.38, 0.95, 0.84), oct(-0.2, 1.45, 1.0, 0.9),
    oct(0.8, 1.5, 0.86, 0.78), oct(1.5, 1.62, 0.34, 0.36), oct(3.2, 1.72, 0.19, 0.21), oct(5.0, 1.8, 0.1, 0.12)];
  // faces 0..2 and 7 are the upper and side faces (angle 45..180 degrees plus the right side)
  f.loft(rings, (j, i) => {
    if (i < 0 && j === 0) return [GLASS, 0];
    if (j <= 2 && (i === 0 || i === 1 || i === 2 || i === 3 || i === 7)) return [GLASS, 0];
    if (j === 3 && (i === 0 || i === 2)) return [GLASS, 0];
    return i === 5 ? [CREAM, 0] : [WHITE, 1];
  });
  f.box(0, 2.42, 0.1, 0.8, 0.3, 1.3, WHITE, 1); // engine housing
  f.box(0, 2.65, 0, 0.16, 0.3, 0.16, TRIM); // mast
  f.box(0, 2.15, 4.85, 0.1, 0.95, 0.5, WHITE, 1); // fin
  f.box(0, 1.72, 4.0, 1.5, 0.06, 0.34, WHITE, 1); // tailplane
  f.box(0.12, HELI.tailY, HELI.tailZ, 0.12, 0.14, 0.14, TRIM);
  for (const s of [-1, 1]) {
    f.box(0.95 * s, 0.07, -0.1, 0.11, 0.11, 3.1, DARK);
    f.box(0.95 * s, 0.16, -1.65, 0.11, 0.12, 0.2, DARK);
    for (const z of [-0.9, 0.6]) {
      const c = [0.75 * s, 0.4, z];
      f.quad([0.92 * s, 0.1, z - 0.05], [0.98 * s, 0.1, z - 0.05], [0.6 * s, 0.75, z - 0.05], [0.54 * s, 0.75, z - 0.05], TRIM, [c[0], c[1], z]);
      f.quad([0.92 * s, 0.1, z + 0.05], [0.98 * s, 0.1, z + 0.05], [0.6 * s, 0.75, z + 0.05], [0.54 * s, 0.75, z + 0.05], TRIM, [c[0], c[1], z]);
      f.quad([0.98 * s, 0.1, z - 0.05], [0.98 * s, 0.1, z + 0.05], [0.6 * s, 0.75, z + 0.05], [0.6 * s, 0.75, z - 0.05], TRIM, [0, 0, z]);
      f.quad([0.92 * s, 0.1, z - 0.05], [0.92 * s, 0.1, z + 0.05], [0.54 * s, 0.75, z + 0.05], [0.54 * s, 0.75, z - 0.05], TRIM, [3 * s, 2, z]);
    }
  }
  return f.geometry();
}

// centred on the mast, spins about y
export function rotorGeometry() {
  const f = new Flat();
  f.box(0, 0, 0, 0.34, 0.14, 0.34, TRIM);
  for (const s of [-1, 1]) {
    f.box(2.45 * s, 0.02, 0, 4.4, 0.04, 0.26, DARK);
    f.box(4.5 * s, 0.025, 0, 0.35, 0.045, 0.27, HEAD);
    f.box(0, 0.02, 2.45 * s, 0.26, 0.04, 4.4, DARK);
    f.box(0, 0.025, 4.5 * s, 0.27, 0.045, 0.35, HEAD);
  }
  return f.geometry();
}

// spins about x
export function tailRotorGeometry() {
  const f = new Flat();
  f.box(0, 0, 0, 0.1, 0.16, 0.16, TRIM);
  f.box(0.03, 0, 0, 0.03, 1.3, 0.13, DARK);
  f.box(0.03, 0, 0, 0.03, 0.13, 1.3, DARK);
  return f.geometry();
}

// Vertex colour, with `color` applied to the painted parts only.
// instanced: true reads a per-instance vec3 attribute named 'tint' that the caller adds to its own geometry
// (geo.setAttribute('tint', new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3))).
export function paintMaterial({ color = 0xffffff, instanced = false, roughness = 0.55 } = {}) {
  const m = new THREE.MeshStandardNodeMaterial({ roughness, metalness: 0.05 });
  const vc = attribute('color', 'vec3');
  const tint = instanced ? attribute('tint', 'vec3') : uniform(new THREE.Color(color));
  m.colorNode = mix(vc, vc.mul(tint), attribute('paint', 'float'));
  return m;
}

// For an InstancedMesh with setColorAt / instanceColor: three would multiply the instance colour into everything,
// this keeps it to the painted parts.
class PaintInstanceMaterial extends THREE.MeshStandardNodeMaterial {
  setupDiffuseColor(builder) {
    const object = builder.object, colors = object.instanceColor;
    const vc = attribute('color', 'vec3');
    this.colorNode = colors ? mix(vc, vc.mul(instanceColor), attribute('paint', 'float')) : vc;
    object.instanceColor = null;
    super.setupDiffuseColor(builder);
    object.instanceColor = colors;
  }
}

export function carMaterial({ roughness = 0.55 } = {}) {
  return new PaintInstanceMaterial({ roughness, metalness: 0.05 });
}
