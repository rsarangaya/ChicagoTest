// Sunk roads (tools/dips.py): graph edges whose heights go below the ground. The floor, the retaining walls with their
// parapet and, where the floor is at its deepest, the underside of the road that passes over (its own surface is the
// ground's, which stays there) with the portals at both ends.
import { heightAt } from './regions.js';
import { S } from './city.worker.js';
import { PORTALS, RAMPS, RAISED, ENDS } from './portals.js';

const DEPTH = 4.9, SLAB = 0.6, SIDE = 0.5, PARAPET = 1.0, STEP = 2;
const PAVE = [184, 178, 168], KERB = [205, 200, 190];
const RED = [186, 52, 40], WHITE = [226, 224, 216], DARK = [22, 21, 20];
const ASPHALT = [90, 85, 80], DIM = [58, 55, 53], CONCRETE = [170, 166, 157], SHADE = [104, 101, 96], SOFFIT = [78, 76, 73];

const sunk = (e) => !!e?.lv && e.lv.some((v, i) => i & 1 && v < -0.05);

// The edge cut every STEP m and at its height points: position, the mitred step to the right-hand wall, height.
function rows(e) {
  const p = e.pts, marks = [];
  for (let i = 0; i < e.lv.length; i += 2) marks.push(e.lv[i]);
  const dir = (k) => { const x = p[k + 2] - p[k], z = p[k + 3] - p[k + 1], l = Math.hypot(x, z) || 1; return [x / l, z / l, l]; };
  const out = [];
  for (let k = 0, s0 = 0; k + 3 < p.length; k += 2) {
    const [tx, tz, l] = dir(k);
    const at = new Set([0, l]);
    for (let u = STEP; u < l - 0.4; u += STEP) at.add(u);
    for (const s of marks) if (s > s0 + 0.05 && s < s0 + l - 0.05) at.add(s - s0);
    for (const u of [...at].sort((a, b) => a - b)) {
      if (out.length && u === 0) continue;
      let nx = -tz, nz = tx;
      if (u === l && k + 5 < p.length) { // the corner: between this piece's side and the next one's
        const [ux, uz] = dir(k + 2), mx = -tz - uz, mz = tx + ux, d = (mx * -tz + mz * tx) || 1;
        nx = mx / d; nz = mz / d;
      }
      out.push({ x: p[k] + tx * u, z: p[k + 1] + tz * u, nx, nz, y: heightAt(e, s0 + u) });
    }
    s0 += l;
  }
  return out;
}

export function meshDips(m, col, t, city, simple) {
  const own = (x, z) => x >= t.x0 && x < t.x1 && z >= t.z0 && z < t.z1;
  const wall = (ax, az, bx, bz, y0, y1, c, st = S.plain) => {
    m.wall(ax, az, bx, bz, y0, y1, 0, 0, 0, 0, ...c, st);
    m.wall(bx, bz, ax, az, y0, y1, 0, 0, 0, 0, ...c, st);
  };
  // the collider walks on what faces up and only stops rays on what faces down
  const deck = (u, v, w, up) => {
    const faces = (v[2] - u[2]) * (w[0] - u[0]) - (v[0] - u[0]) * (w[2] - u[2]) > 0;
    col.tri(...u, ...(faces === up ? v : w), ...(faces === up ? w : v));
  };
  // a low red and white barrier from (ax, az) to (bx, bz): boards a metre long, on posts
  const barrier = (ax, az, bx, bz, y) => {
    const l = Math.hypot(bx - ax, bz - az), n = Math.max(2, Math.round(l));
    for (let k = 0; k < n; k++) {
      const x0 = ax + (bx - ax) * k / n, z0 = az + (bz - az) * k / n, x1 = ax + (bx - ax) * (k + 1) / n, z1 = az + (bz - az) * (k + 1) / n;
      wall(x0, z0, x1, z1, y + 0.55, y + 0.95, k & 1 ? WHITE : RED);
      if (!(k & 1)) wall(x0, z0, x0 + (x1 - x0) * 0.15, z0 + (z1 - z0) * 0.15, y, y + 0.55, CONCRETE);
    }
  };
  // closed tunnel mouths (tools/mouths.py) in the face of the building the road runs into: a dark opening in a concrete
  // frame, the asphalt brought up to it and a barrier in front; nothing stands out from the face
  for (const [cx, cz, nx, nz, tx, tz, left, right, h, px, pz] of PORTALS) {
    if (!own(cx, cz)) continue;
    const at = (a, out, y) => [cx + tx * a + nx * out, y, cz + tz * a + nz * out];
    const face = (a0, a1, out, y0, y1, c, st) => { const p = at(a0, out, 0), q = at(a1, out, 0); wall(p[0], p[2], q[0], q[2], y0, y1, c, st); };
    face(-left, right, 0.08, 0, h, DARK);
    face(-left - 0.4, -left, 0.12, 0, h + 0.4, CONCRETE, S.stone);
    face(right, right + 0.4, 0.12, 0, h + 0.4, CONCRETE, S.stone);
    face(-left, right, 0.12, h, h + 0.4, CONCRETE, S.stone);
    const gap = (px - cx) * nx + (pz - cz) * nz;
    if (gap > 0.3 && gap < 8) {
      const q = [at(-left, 0, 0.135), at(right, 0, 0.135), at(right, gap, 0.135), at(-left, gap, 0.135)];
      m.tri(q[0], q[1], q[2], ...ASPHALT, S.asphalt, 1); m.tri(q[0], q[2], q[3], ...ASPHALT, S.asphalt, 1);
    }
    const l = at(-left, 0.6, 0), r = at(right, 0.6, 0);
    col.wall(l[0], l[2], r[0], r[2], 0, h);
    if (!simple) barrier(l[0], l[2], r[0], r[2], 0);
  }
  // the low end of a ramp: the dark closed mouth under the street, a parapet along the street's edge above it; and at the
  // top a barrier over part of the way down, so that only a car that means to gets past it
  for (const [px, pz, dx, dz, depth, w, sx, sz, ux, uz, open] of RAMPS) {
    const hw = w / 2;
    if (own(px, pz)) {
      const at = (side) => [px - dz * side, pz + dx * side];
      const face = (a, b, y0, y1, c, st) => { const p = at(a), q = at(b); wall(p[0], p[1], q[0], q[1], y0, y1, c, st); };
      // open: a lower street goes on from here (lower.js), and only the street's edge is over the mouth
      if (!open) face(-hw, hw, -depth, -0.45, DARK);
      if (!open) face(-hw - 0.5, -hw, -depth, 0, CONCRETE, S.stone);
      if (!open) face(hw, hw + 0.5, -depth, 0, CONCRETE, S.stone);
      face(-hw, hw, open ? -0.62 : -0.45, 0, CONCRETE, S.stone);
      face(-hw - 0.5, hw + 0.5, 0, PARAPET, CONCRETE, S.stone);
      const l = at(-hw - 0.5), r = at(hw + 0.5);
      col.wall(l[0], l[1], r[0], r[1], open ? -0.45 : -depth, PARAPET);
    }
    if (own(sx, sz) && !open) {
      const at = (side) => [sx - uz * side + ux, sz + ux * side + uz];
      const l = at(hw + 0.3), r = at(hw - Math.max(1, w - 2.9));
      col.wall(l[0], l[1], r[0], r[1], -0.1, 0.9);
      if (!simple) barrier(l[0], l[1], r[0], r[1], -0.07);
    }
  }
  // a raised road that stops: a barrier across it
  for (const [px, pz, y, dx, dz, w] of RAISED) {
    if (!own(px, pz)) continue;
    const at = (side) => [px - dz * side - dx * 0.6, pz + dx * side - dz * 0.6];
    const l = at(-w / 2 + 0.3), r = at(w / 2 - 0.3);
    col.wall(l[0], l[1], r[0], r[1], y, y + 0.95);
    if (!simple) barrier(l[0], l[1], r[0], r[1], y);
  }
  // streets that stop on open ground: a kerb and pavement round the end and a low barrier, made only near the player
  if (!simple) for (const [px, pz, dx, dz, w] of ENDS) {
    if (!own(px, pz)) continue;
    const hw = w / 2, at = (side, u, h) => [px - dz * side + dx * u, h, pz + dx * side + dz * u];
    const slab = (a0, a1, u0, u1) => {
      const q = [at(a0, u0, 0.125), at(a0, u1, 0.125), at(a1, u1, 0.125), at(a1, u0, 0.125)];
      m.tri(q[0], q[1], q[2], ...PAVE, S.walk); m.tri(q[0], q[2], q[3], ...PAVE, S.walk);
      deck(q[0], q[1], q[2], true); deck(q[0], q[2], q[3], true);
    };
    slab(-hw - 1.6, hw + 1.6, 0, 1.8);
    for (const k of [-1, 1]) slab(k * hw, k * (hw + 1.6), -2.5, 0);
    const a = at(-hw, 0, 0), b = at(hw, 0, 0);
    wall(a[0], a[2], b[0], b[2], 0, 0.125, KERB);
    const l = at(-hw + 0.3, 0.6, 0), r = at(hw - 0.3, 0.6, 0);
    barrier(l[0], l[2], r[0], r[2], 0);
    col.wall(l[0], l[2], r[0], r[2], 0, 0.95);
  }
  for (const e of city.graph.edges) {
    if (!sunk(e)) continue;
    const R = rows(e), hw = e.w / 2 + SIDE;
    const covered = R.slice(1).map((b, i) => R[i].y < 0.02 - DEPTH && b.y < 0.02 - DEPTH);
    for (let i = 0; i + 1 < R.length; i++) {
      const a = R[i], b = R[i + 1];
      if (!own((a.x + b.x) / 2, (a.z + b.z) / 2) || Math.min(a.y, b.y) > -0.005) continue;
      const roof = covered[i], low = Math.min(a.y, b.y);
      const side = (r, k, y) => [r.x + r.nx * hw * k, y ?? r.y, r.z + r.nz * hw * k];
      const q = [side(a, -1), side(b, -1), side(b, 1), side(a, 1)];
      for (const [u, v, w] of [[q[0], q[1], q[2]], [q[0], q[2], q[3]]]) {
        m.tri(u, v, w, ...(roof ? DIM : ASPHALT), S.asphalt);
        deck(u, v, w, true);
      }
      for (const k of [-1, 1]) {
        const [ax, , az] = side(a, k), [bx, , bz] = side(b, k);
        wall(ax, az, bx, bz, low, roof ? -SLAB : PARAPET, roof ? SHADE : CONCRETE, S.stone);
        col.wall(ax, az, bx, bz, low, roof ? -SLAB : PARAPET);
      }
      if (!roof) continue;
      const c = [side(a, -1, -SLAB), side(b, -1, -SLAB), side(b, 1, -SLAB), side(a, 1, -SLAB)];
      for (const [u, v, w] of [[c[0], c[1], c[2]], [c[0], c[2], c[3]]]) {
        m.tri(u, v, w, ...SOFFIT, S.under, -1);
        deck(u, v, w, false);
      }
      // the portals: the slab's face, and a parapet along its edge so that nothing drives off the roof into the ramp
      for (const [end, r] of [[i - 1, a], [i + 1, b]]) {
        if (covered[end] !== false) continue;
        const [ax, , az] = side(r, -1), [bx, , bz] = side(r, 1);
        wall(ax, az, bx, bz, -SLAB, PARAPET, CONCRETE, S.stone);
        col.wall(ax, az, bx, bz, -SLAB, PARAPET);
      }
    }
  }
}
