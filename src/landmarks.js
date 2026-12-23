// Hand-made low-poly landmarks: what footprint extrusion cannot show. Positions come from the Overture data.
// One static mesh, plus Cloud Gate and the Navy Pier wheel. Collision for the replaced buildings is plain
// boxes hidden inside these shapes, written into city.json by tools/build_map.py.
import * as THREE from 'three/webgpu';
import { attribute, cameraPosition, color, float, floor, hash, atan, mix, normalWorld, positionLocal, positionWorld,
  reflect, smoothstep, step, time, vec3 } from 'three/tsl';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

const TAU = Math.PI * 2;
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const lerp = (a, b, t) => add(a, add(b, a, -1), t);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// Triangle soup with flat normals and vertex colours. Rings run with increasing angle from +x to +z.
class Soup {
  p = []; n = []; c = []; pivot = []; at = null;   // `at` pins following vertices to a wheel pivot
  tri(a, b, c, col) {
    const n = unit(cross(add(b, a, -1), add(c, a, -1))), k = new THREE.Color(col);
    for (const v of [a, b, c]) { this.p.push(...v); this.n.push(...n); this.c.push(k.r, k.g, k.b); this.pivot.push(...(this.at || v)); }
  }
  quad(a, b, c, d, col) { this.tri(a, b, c, col); this.tri(a, c, d, col); }
  both(a, b, c, d, col) { this.quad(a, b, c, d, col); this.quad(d, c, b, a, col); }
  cap(ring, col) {
    const m = ring.reduce((s, v) => add(s, v, 1 / ring.length), [0, 0, 0]);
    ring.forEach((v, i) => this.tri(m, ring[(i + 1) % ring.length], v, col));
  }
  loft(low, high, col, top = true) {
    low.forEach((v, i) => { const j = (i + 1) % low.length; this.quad(v, high[i], high[j], low[j], col); });
    if (top) this.cap(high, col);
  }
  // upright round solid: radius r0 at y0 to r1 at y1
  drum(x, z, y0, y1, r0, r1, col, sides = 12) { this.loft(circle(x, y0, z, r0, sides), circle(x, y1, z, r1, sides), col); }
  box(x, y0, z, hx, y1, hz, col, yaw = 0) {
    const low = rect(x, y0, z, hx, hz, yaw), high = rect(x, y1, z, hx, hz, yaw);
    this.loft(low, high, col);
    this.cap([...low].reverse(), col);
  }
  beam(a, b, r, col, r1 = r, sides = 4) {
    const d = unit(add(b, a, -1)), u = unit(cross(d, Math.abs(d[1]) > 0.9 ? [0, 0, 1] : [0, 1, 0])), v = cross(u, d);
    const ring = (m, s) => Array.from({ length: sides }, (_, i) => add(add(m, u, Math.cos(i / sides * TAU) * s), v, Math.sin(i / sides * TAU) * s));
    this.loft(ring(a, r), ring(b, r1), col);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    return g;
  }
}
const circle = (x, y, z, r, n) => Array.from({ length: n }, (_, i) => [x + Math.cos(i / n * TAU) * r, y, z + Math.sin(i / n * TAU) * r]);
function rect(x, y, z, hx, hz, yaw = 0) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [[hx, hz], [-hx, hz], [-hx, -hz], [hx, -hz]].map(([u, v]) => [x + u * c - v * s, y, z + u * s + v * c]);
}
function mast(m, x, z, y0, y1) {
  const h = y1 - y0;
  m.box(x, y0, z, 2.4, y0 + 5, 2.4, 0x55585C);
  [[0.06, 0.4, 1.5, 1.2, 0xE8E8E8], [0.4, 0.7, 0.9, 0.8, 0xE8E8E8], [0.7, 0.92, 0.6, 0.5, 0xE8E8E8], [0.92, 1, 0.45, 0.25, 0xC0261F]]
    .forEach(([a, b, r0, r1, col]) => m.drum(x, z, y0 + h * a, y0 + h * b, r0, r1, col, 8));
}

function hancock(m) {   // 875 N Michigan: tapering tower, X bracing, two antennas
  const X = 240.8, Z = -1090.8, H = 344, yaw = -0.018;
  const at = (y, out = 0) => rect(X, y, Z, 41.2 - 16.2 * y / H + out, 26.4 - 10.9 * y / H + out, yaw);
  m.loft(at(0), at(H), 0x2B2C2E);
  for (let y = 5; y < H - 6; y += 3.44) {
    const a = at(y, 0.06), b = at(y + 1.5, 0.06);
    for (let i = 0; i < 4; i++) m.quad(a[i], b[i], b[(i + 1) % 4], a[(i + 1) % 4], 0x55636F);
  }
  for (let k = 0; k < 6; k++) {
    const y0 = k * 57, y1 = Math.min(H, y0 + 57), t = (y1 - y0) / 57, a = at(y0, 0.5), b = at(y1, 0.5);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      m.beam(a[i], lerp(a[i], b[j], 1), 0.9 * t + 0.2, 0x17181A);
      m.beam(a[j], b[i], 0.9 * t + 0.2, 0x17181A);
      m.beam(b[i], b[j], 0.7, 0x17181A);
      m.beam(a[i], b[i], 0.9, 0x17181A);
    }
  }
  m.loft(at(H - 8, 0.3), at(H - 3, 0.3), 0xC9CDD1, false);
  mast(m, 224.9, -1090.5, H, 457);
  mast(m, 255.9, -1091, H, 457);
}

function marina(m, X, Z) {   // corncob: scalloped parking spiral below, scalloped balconies above
  const floorSlab = (y, thick, inner, r, bulge, per, col) => {
    const n = 16 * per, out = (yy) => Array.from({ length: n }, (_, i) => {
      const a = i / n * TAU, rr = r + bulge * Math.sin((i % per) / per * Math.PI);
      return [X + Math.cos(a) * rr, yy, Z + Math.sin(a) * rr];
    });
    const lo = out(y), hi = out(y + thick), ilo = circle(X, y, Z, inner, n), ihi = circle(X, y + thick, Z, inner, n);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      m.quad(lo[i], hi[i], hi[j], lo[j], col);
      m.quad(hi[i], ihi[i], ihi[j], hi[j], col);
      m.quad(ilo[i], lo[i], lo[j], ilo[j], 0x8A8172);
    }
  };
  m.drum(X, Z, 0, 55, 14.2, 14.2, 0x3B3732, 32);
  for (let i = 0; i < 19; i++) floorSlab(3.4 + i * 2.7, 1.1, 14.2, 16, 0.9, 2, 0xD2C8B6);
  m.drum(X, Z, 55, 168, 17.1, 17.1, 0x3E4A52, 32);
  for (let i = 0; i < 40; i++) floorSlab(57 + i * 2.75, 0.95, 17.1, 17.4, 2.3, 3, 0xDDD4C2);
  m.drum(X, Z, 168, 169, 17.6, 17.6, 0xCFC6B4, 32);
  m.drum(X, Z, 168, 179, 5.2, 5.2, 0xBDB4A2, 16);
}

function waterTower(m) {
  const X = 129.6, Z = -907.6, stone = 0xD8C9A0, trim = 0xC4B385;
  m.box(X, 0, Z, 7.6, 10, 7.6, stone);
  m.box(X, 10, Z, 8, 10.8, 8, trim);
  for (const [dx, dz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    m.drum(X + dx * 7.3, Z + dz * 7.3, 10.8, 14, 0.9, 0.9, stone, 8);
    m.drum(X + dx * 7.3, Z + dz * 7.3, 14, 17, 1, 0.05, trim, 8);
  }
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const o of [-4.2, 0, 4.2]) {   // arched windows
    const x = X + dx * 7.62 + dz * o, z = Z + dz * 7.62 - dx * o, p = (u, y) => [x + dz * u, y, z - dx * u];
    m.quad(p(-1, 1), p(1, 1), p(1, 6), p(-1, 6), 0x3B332A);
    m.tri(p(-1, 6), p(1, 6), p(0, 7.8), 0x3B332A);
  }
  m.box(X, 10.8, Z, 4.9, 18, 4.9, stone);
  m.box(X, 18, Z, 5.2, 18.8, 5.2, trim);
  m.drum(X, Z, 18.8, 36, 3.2, 2.7, stone, 8);
  m.drum(X, Z, 33, 34.2, 4, 4, trim, 8);
  m.drum(X, Z, 36, 40, 2.3, 2.3, stone, 8);
  m.drum(X, Z, 40, 43, 2.8, 1.7, 0x7C8A78, 8);
  m.drum(X, Z, 43, 45, 1.7, 0.3, 0x7C8A78, 8);
  m.drum(X, Z, 45, 49, 0.2, 0.05, 0x8D7B45, 6);
}

function wrigleyClocks(m) {
  const X = 97.6, Z = -55.75, yaw = Math.atan2(-10.2, 6.9);
  for (let k = 0; k < 4; k++) {
    const a = yaw + k * TAU / 4, n = [Math.cos(a), 0, Math.sin(a)], side = [n[2], 0, -n[0]];
    const P = (u, v, d) => add(add([X, 104 + v, Z], n, 6.2 + d), side, u);
    const disc = (r, d, col) => { for (let i = 0; i < 20; i++) m.tri(P(0, 0, d), P(Math.cos(i / 20 * TAU) * r, Math.sin(i / 20 * TAU) * r, d), P(Math.cos((i + 1) / 20 * TAU) * r, Math.sin((i + 1) / 20 * TAU) * r, d), col); };
    disc(3.9, 0.15, 0x3A352C);
    disc(3.3, 0.25, 0xF6F1DC);
    m.beam(P(0, 0, 0.35), P(-1.6, 1, 0.35), 0.2, 0x222222);
    m.beam(P(0, 0, 0.35), P(1.4, 2.4, 0.35), 0.14, 0x222222);
  }
}

function theatreSign(m) {   // the vertical CHICAGO blade and marquee on State Street
  const X = -142.5, Z = 398;
  m.box(X - 1.6, 9, Z, 1.4, 28, 0.35, 0xB3171E);
  m.box(X - 1.6, 28, Z, 0.9, 29.4, 0.4, 0xE8C35A);
  const font = { C: '111100100100111', H: '101101111101101', I: '111010010010111', A: '010101111101101', G: '111100101101111', O: '111101101101111' };
  [...'CHICAGO'].forEach((ch, k) => [...font[ch]].forEach((bit, i) => {
    if (bit === '0') return;
    const u = (i % 3 - 1) * 0.6, y = 26.6 - k * 2.5 - Math.floor(i / 3) * 0.42;
    for (const s of [1, -1]) {   // s: which face; letters read left to right from that side
      const x = X - 1.6 + s * u, z = Z + s * 0.37;
      m.quad([x - s * 0.3, y - 0.21, z], [x + s * 0.3, y - 0.21, z], [x + s * 0.3, y + 0.21, z], [x - s * 0.3, y + 0.21, z], 0xFFF4D0);
    }
  }));
  m.box(X - 2, 4.4, Z, 2, 6.4, 9, 0xEFE3C2);
  m.box(X - 2, 6.4, Z, 2.1, 7, 9.1, 0xB3171E);
  m.box(X - 2, 4.2, Z, 2.1, 4.4, 9.1, 0xE8C35A);
}

function pritzker(m) {   // steel ribbons around the stage, facing the lawn (south), and the trellis over it
  const bez = (a, b, c, t) => lerp(lerp(a, b, t), lerp(b, c, t), t);
  const ribbon = (lo, hi, col) => {
    for (let i = 0; i < 10; i++) m.both(bez(...lo, i / 10), bez(...lo, (i + 1) / 10), bez(...hi, (i + 1) / 10), bez(...hi, i / 10), col);
  };
  const P = (x, y, z) => [340 + x, y, 621.5 + z];
  for (const s of [-1, 1]) {
    ribbon([P(s * 17, 1, 0), P(s * 30, 8, 5), P(s * 45, 9, 1)], [P(s * 14, 19, 0), P(s * 30, 30, 9), P(s * 52, 20, 4)], 0xC9CED3);
    ribbon([P(s * 14, 15, 0), P(s * 28, 24, 3), P(s * 40, 17, -2)], [P(s * 8, 25, 0), P(s * 27, 40, 6), P(s * 44, 30, -5)], 0xB6BCC4);
    ribbon([P(s * 19, 2, 1), P(s * 20, 14, 8), P(s * 36, 16, 6)], [P(s * 14, 12, 1), P(s * 17, 27, 12), P(s * 33, 27, 11)], 0xDADEE2);
  }
  ribbon([P(-17, 18, 0), P(0, 27, 4), P(17, 18, 0)], [P(-22, 28, -1), P(-3, 43, 8), P(20, 30, -2)], 0xD3D8DD);
  ribbon([P(-16, 25, -1), P(6, 33, 1), P(24, 24, -3)], [P(-12, 33, -3), P(9, 39, -4), P(29, 34, -9)], 0xAEB5BD);
  m.quad(P(-16, 0.2, 0.3), P(16, 0.2, 0.3), P(14, 17, 0.3), P(-14, 17, 0.3), 0x8A6540);
  for (let k = -3; k <= 3; k++) for (const s of [-1, 1]) {
    const x = k * 22, a = P(Math.max(-48, Math.min(48, x - s * 40)), 0, 14), c = P(Math.max(-48, Math.min(48, x + s * 40)), 0, 128);
    const b = [(a[0] + c[0]) / 2, 34, (a[2] + c[2]) / 2];
    for (let i = 0; i < 10; i++) m.beam(bez(a, b, c, i / 10), bez(a, b, c, (i + 1) / 10), 0.3, 0x9AA0A6);
  }
}

function buckingham(m) {
  const X = 582.5, Z = 1466, marble = 0xC9A58F, spray = 0xEAF6FA, water = 0x6FA8C0;
  const out = circle(X, 0.9, Z, 42, 48), inn = circle(X, 0.9, Z, 40, 48);
  m.loft(circle(X, 0, Z, 42, 48), out, marble, false);
  m.loft(inn, circle(X, 0, Z, 40, 48), marble, false);
  for (let i = 0; i < 48; i++) { const j = (i + 1) % 48; m.quad(out[i], inn[i], inn[j], out[j], marble); }
  m.cap(circle(X, 0.4, Z, 40, 48), water);
  [[9, 12.5, 2.5], [4, 7, 5], [2, 3.2, 7.4]].forEach(([stem, bowl, y], k) => {
    m.drum(X, Z, k ? y - 2.5 : 0, y - 0.7, stem, stem * 0.8, marble, 16);
    m.drum(X, Z, y - 0.7, y, stem, bowl, marble, 24);
    m.cap(circle(X, y + 0.04, Z, bowl - 0.6, 24), water);
    for (const p of circle(X, y, Z, bowl - 1, 24 - k * 7)) m.beam(p, add(p, [0, 2.2, 0]), 0.25, spray, 0.04);
  });
  m.drum(X, Z, 7.4, 21, 0.8, 0.06, spray, 8);
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {   // the four sea horse groups and their arcs
    const x = X + dx * 26, z = Z + dz * 26;
    m.drum(x, z, 0.4, 1.4, 2.6, 2, marble, 8);
    for (const o of [-1.2, 1.2]) m.beam([x + dz * o, 1.4, z + dx * o], [x + dz * o - dx, 3.4, z + dx * o - dz], 0.5, 0x5E7D6A, 0.2);
    const arc = (t) => [x - dx * 14 * t, 3 + 22 * t * (1 - t), z - dz * 14 * t];
    for (let i = 0; i < 8; i++) m.beam(arc(i / 8), arc((i + 1) / 8), 0.16, spray);
  }
}

const HUB = [1535, 33, -300], R = 27;
function wheelLegs(m) {
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) m.beam([HUB[0] + sx * 5, 0, HUB[2] + sz * 11], [HUB[0] + sx * 2.6, HUB[1], HUB[2]], 0.7, 0xE8E8EA, 0.5, 6);
    m.beam([HUB[0] + sx * 2.6, HUB[1], HUB[2]], [HUB[0], HUB[1], HUB[2]], 1.2, 0x2E5E9E, 1.2, 8);
  }
  m.box(HUB[0], 0, HUB[2], 3.5, 0.9, 6, 0x7A7F86);
}
function wheel() {
  const m = new Soup(), at = (i, n, x) => [HUB[0] + x, HUB[1] + Math.sin(i / n * TAU) * R, HUB[2] + Math.cos(i / n * TAU) * R];
  for (const x of [-1.7, 1.7]) {
    for (let i = 0; i < 56; i++) m.beam(at(i, 56, x), at(i + 1, 56, x), 0.28, 0xF2F2F4);
    for (let i = 0; i < 21; i++) m.beam([HUB[0] + x * 0.6, HUB[1], HUB[2]], at(i, 21, x), 0.13, 0xDADCE0);
  }
  m.beam([HUB[0] - 2, HUB[1], HUB[2]], [HUB[0] + 2, HUB[1], HUB[2]], 1.6, 0x2E5E9E, 1.6, 12);
  for (let i = 0; i < 42; i++) {
    const [x, y, z] = at(i, 42, 0);
    m.at = [x, y, z];   // the gondola follows its hanger but stays upright
    m.beam([x - 1.8, y, z], [x + 1.8, y, z], 0.12, 0x999DA3);
    m.box(x, y - 2.6, z, 1.3, y - 0.5, 1.1, 0x3F7FB8);
    m.box(x, y - 0.5, z, 1.45, y - 0.2, 1.25, 0xF2F2F4);
    m.box(x, y - 2.9, z, 1.45, y - 2.6, 1.25, 0x23486E);
    m.at = null;
  }
  const g = m.geometry();
  g.setAttribute('pivot', new THREE.Float32BufferAttribute(m.pivot, 3));
  const mat = new THREE.MeshLambertNodeMaterial({ vertexColors: true });
  const d = attribute('pivot', 'vec3').sub(vec3(...HUB)), a = time.mul(0.08), c = a.cos(), s = a.sin();
  mat.positionNode = positionLocal.add(vec3(0, d.y.mul(c).sub(d.z.mul(s)).sub(d.y), d.y.mul(s).add(d.z.mul(c)).sub(d.z)));
  return new THREE.Mesh(g, mat);
}

function cloudGate() {
  let g = new THREE.SphereGeometry(1, 48, 32);
  g.deleteAttribute('uv'); g.deleteAttribute('normal');
  g = mergeVertices(g);
  const p = g.attributes.position, fat = (v) => Math.sign(v) * Math.abs(v) ** 0.8;
  for (let i = 0; i < p.count; i++) {
    const x = fat(p.getX(i)) * 6.5, z = fat(p.getZ(i)) * 10;
    let y = 5.1 + fat(p.getY(i)) * 4.95;
    // the arch you can walk under
    if (y < 5) y += (1 - y / 5) * 4.2 * Math.max(0, 1 - (z / 6.5) ** 2) * Math.max(0, 1 - (x / 9) ** 2);
    if (y < 5) y -= (1 - y / 5) * 1.6 * Math.exp(-(((Math.abs(z) - 7.2) / 1.8) ** 2));   // the two ends rest on the ground
    p.setXYZ(i, x, Math.max(0, y), z);
  }
  g.computeVertexNormals();
  // mirror faked from the normal: sky above, a ragged skyline at the horizon, paving below
  const r = reflect(positionWorld.sub(cameraPosition).normalize(), normalWorld);
  const cell = floor(atan(r.z, r.x).mul(16));
  const sky = mix(color(0xd9dde2), color(0x5c8ccc), smoothstep(0.02, 0.8, r.y));
  const towers = mix(color(0x3d4752), color(0xb3a48e), hash(cell.add(71))).mul(float(0.85).add(step(0.5, r.y.mul(60).fract()).mul(0.2)));
  const roof = hash(cell.add(300)).mul(0.36).add(0.04);
  const above = mix(towers, sky, step(roof, r.y));
  const mat = new THREE.MeshBasicNodeMaterial();
  mat.colorNode = mix(above, mix(color(0x9a938a), color(0x5f5a54), r.y.negate()), step(r.y, -0.03)).mul(0.95);
  const mesh = new THREE.Mesh(g, mat);
  mesh.position.set(220.5, 0.1, 701.5);
  return mesh;
}

export function addLandmarks(scene) {
  const m = new Soup();
  hancock(m);
  marina(m, -260.2, 115.8);
  marina(m, -206.1, 88);
  mast(m, -845.2, 1124, 442, 527);   // Willis Tower
  mast(m, -818.4, 1123.6, 442, 527);
  m.drum(-36, 2.5, 357, 372, 3.2, 2.2, 0xAEC2CE, 8);   // Trump spire
  m.drum(-36, 2.5, 372, 423, 1.3, 0.2, 0xD5DCE0, 8);
  waterTower(m);
  wrigleyClocks(m);
  theatreSign(m);
  pritzker(m);
  buckingham(m);
  wheelLegs(m);
  const still = new THREE.Mesh(m.geometry(), new THREE.MeshLambertNodeMaterial({ vertexColors: true }));
  still.castShadow = still.receiveShadow = true;
  const bean = cloudGate();
  bean.castShadow = true;
  scene.add(still, bean, wheel());
  return { update() {} };   // the wheel turns on the GPU clock
}
