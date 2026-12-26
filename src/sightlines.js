// What a driver looks along to read an expressway sign, 60 m and 30 m before it: no tree stands in that. Pure functions,
// from the signs as baked into public/city/p_*.json (tools/bake_shops.mjs).
const CM = 0.01, A = 1e-6, BACK = [60, 30];

/** The sight lines [ex, ey, ez, px, py, pz] to the plates of the signs of one baked tile whose corner is (x0, z0). */
export function sightsOf(tile, x0, z0, out = []) {
  const add = (s, off, width, height, lanes) => {
    const rx = -s.tz, rz = s.tx;
    for (const across of [-0.4, 0, 0.4]) {
      const px = s.x + rx * (off + width * across), pz = s.z + rz * (off + width * across);
      for (const d of BACK) {
        for (const lane of lanes) out.push([s.x + rx * lane - s.tx * d, s.y + 1.3, s.z + rz * lane - s.tz * d, px, height, pz]);
      }
    }
  };
  const head = ([x, z, a, y]) => ({ x: x0 + x * CM, z: z0 + z * CM, tx: Math.cos(a * A), tz: Math.sin(a * A), y: y * CM });
  // beside the road: seen from the lanes just inside the sign
  const beside = (s, off, width, height) => {
    const side = off < 0 ? -1 : 1;
    add(s, off, width, height, [off - side * (width / 2 + 2.5), off - side * (width / 2 + 6)]);
  };
  for (const w of tile.w ?? []) {
    const s = head(w);
    if (Array.isArray(w[5])) { // a gantry: each panel from the lane under it
      for (const [off, rows] of w[5]) {
        const high = rows.reduce((a, r) => a + r[0], 0) * CM, wide = Math.max(...rows.map((r) => r[1].reduce((a, c) => a + c[0], 0))) * CM;
        add(s, off * CM, wide, s.y + 5.6 + high / 2, [off * CM]);
      }
    } else {
      const high = w[4].reduce((a, r) => a + r[0], 0) * CM, wide = Math.max(...w[4].map((r) => r[1].reduce((a, c) => a + c[0], 0))) * CM;
      beside(s, (w[5] ?? 0) * CM, wide, s.y + 2.2 + high / 2);
    }
  }
  for (const x of tile.x ?? []) { // the exit boards, as regions.js draws them
    const s = head(x), boards = x.length - 5;
    beside(s, x[4] * (s.y >= 1.5 ? 3.05 : 2.9), 6.1, s.y + 3.4 + 0.75 * boards);
  }
  return out;
}

/** The sight lines that can cross the tile with corner (x0, z0): its own signs' and its neighbours' in the same region file. */
export function sightsNear(places, x0, z0) {
  const out = [], i = ((x0 / 512) % 4 + 4) % 4, j = ((z0 / 512) % 4 + 4) % 4;
  for (let a = Math.max(0, i - 1); a <= Math.min(3, i + 1); a++) {
    for (let b = Math.max(0, j - 1); b <= Math.min(3, j + 1); b++) {
      const tile = places?.T?.[`${a},${b}`];
      if (tile) sightsOf(tile, x0 + (a - i) * 512, z0 + (b - j) * 512, out);
    }
  }
  return out;
}

/** Whether the crown of the tree at (x, z), grown to scale (city.js treeGeometry), is in one of the sight lines. */
export function hides(lines, x, z, scale) {
  const r = 1.9 * scale, low = 1.9 * scale, high = 6.4 * scale;
  return lines.some(([ex, ey, ez, px, py, pz]) => {
    const dx = px - ex, dz = pz - ez, u = Math.max(0, Math.min(1, ((x - ex) * dx + (z - ez) * dz) / (dx * dx + dz * dz || 1)));
    if (Math.hypot(x - ex - dx * u, z - ez - dz * u) > r) return false;
    const y = ey + (py - ey) * u;
    return y > low && y < high;
  });
}
