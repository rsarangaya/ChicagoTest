// The space a train takes, for everything that stands beside the tracks: the car's half width + 0.15 m from the track's
// middle, more on curves (its ends swing out and its middle cuts in), from the platform's height to the car's roof.
import { LINES } from './cta.js';

export const CAR_HALF = 1.42, SIDE = 0.15;
const CELL = 32, LOW = 0.9, HIGH = 3.65; // m above the rail
let grid = null;

function build() {
  grid = new Map();
  for (const L of LINES) {
    const p = L.pts, n = p.length / 2;
    for (let i = 0; i < n - 1; i++) {
      const ax = p[i * 2], az = p[i * 2 + 1], bx = p[i * 2 + 2], bz = p[i * 2 + 3], len = Math.hypot(bx - ax, bz - az);
      if (len < 0.01) continue;
      // the radius here, from how the track turns between points 7 m to either side
      let a = i, b = i + 1;
      for (let d = 0; d < 7 && a > 0; a--) d += Math.hypot(p[a * 2] - p[a * 2 - 2], p[a * 2 + 1] - p[a * 2 - 1]);
      for (let d = 0; d < 7 && b < n - 1; b++) d += Math.hypot(p[b * 2 + 2] - p[b * 2], p[b * 2 + 3] - p[b * 2 + 1]);
      const t0 = Math.atan2(az - p[a * 2 + 1], ax - p[a * 2]), t1 = Math.atan2(p[b * 2 + 1] - bz, p[b * 2] - bx);
      const turn = a === i || b === i + 1 ? 0 : Math.abs(Math.atan2(Math.sin(t1 - t0), Math.cos(t1 - t0)));
      const s = { ax, az, bx, bz, ay: L.y[i], by: L.y[i + 1], half: CAR_HALF + SIDE + (turn > 0.02 ? Math.min(0.5, 14 * turn / (len + 14)) : 0) };
      for (let cx = Math.floor((Math.min(ax, bx) - 4) / CELL); cx <= Math.floor((Math.max(ax, bx) + 4) / CELL); cx++) {
        for (let cz = Math.floor((Math.min(az, bz) - 4) / CELL); cz <= Math.floor((Math.max(az, bz) + 4) / CELL); cz++) {
          const k = `${cx},${cz}`;
          (grid.get(k) ?? grid.set(k, []).get(k)).push(s);
        }
      }
    }
  }
}

/**
 * How to move a point at height y out of every train's way: [dx, dz], straight away from the track. spare: m kept
 * beyond that, for the thickness of what is there. [0, 0] where it is clear.
 */
export function shove(x, y, z, spare = 0) {
  if (!grid) build();
  let px = x, pz = z;
  for (let round = 0; round < 3; round++) {
    let deep = 0, mx = 0, mz = 0;
    for (const s of grid.get(`${Math.floor(px / CELL)},${Math.floor(pz / CELL)}`) ?? []) {
      const dx = s.bx - s.ax, dz = s.bz - s.az, t = Math.max(0, Math.min(1, ((px - s.ax) * dx + (pz - s.az) * dz) / (dx * dx + dz * dz)));
      const up = y - (s.ay + (s.by - s.ay) * t);
      if (up < LOW || up > HIGH) continue;
      const ox = px - s.ax - dx * t, oz = pz - s.az - dz * t, d = Math.hypot(ox, oz), short = s.half + spare - d;
      if (short <= deep) continue;
      deep = short;
      // (nothing to tell the side by on the middle itself: to the right of travel)
      mx = d > 1e-3 ? ox / d * short : -dz / Math.hypot(dx, dz) * short;
      mz = d > 1e-3 ? oz / d * short : dx / Math.hypot(dx, dz) * short;
    }
    if (!deep) break;
    px += mx;
    pz += mz;
  }
  return [px - x, pz - z];
}
