// Where nobody walks: along rails that lie in the street's level, away from the level crossings (crossings.js has
// those). The rails and crossings are baked (xings.js), so this is ready before any train is.
import XINGS, { RAILS } from './xings.js';

export const CLEAR = 1.42 + 0.6;   // half a train's width, and a person's room
const CELL = 32;
let grid = null;                   // cell -> segments, each [ax, az, bx, bz]

function build() {
  grid = new Map();
  for (const r of RAILS) for (let i = 0; i + 3 < r.length; i += 2) {
    const s = [r[i], r[i + 1], r[i + 2], r[i + 3]];
    for (let x = Math.floor((Math.min(s[0], s[2]) - CLEAR) / CELL); x <= Math.floor((Math.max(s[0], s[2]) + CLEAR) / CELL); x++)
      for (let z = Math.floor((Math.min(s[1], s[3]) - CLEAR) / CELL); z <= Math.floor((Math.max(s[1], s[3]) + CLEAR) / CELL); z++) {
        const k = x * 100000 + z;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(s);
      }
  }
}

function crossing(x, z) {
  for (let i = 0; i < XINGS.length; i++) {
    const s = XINGS[i], dx = x - s.x, dz = z - s.z;
    if (Math.abs(dx) > 60 || Math.abs(dz) > 60) continue;
    const a = dx * s.tx + dz * s.tz, c = -dx * s.tz + dz * s.tx;
    if (a > s.a0 && a < s.a1 && c > s.c0 && c < s.c1) return true;
  }
  return false;
}

/** Whether any rails come within reach of the box: the cheap test before walking a pavement's length. */
export function railsNear(x0, z0, x1, z1) {
  if (!grid) build();
  for (let x = Math.floor(x0 / CELL); x <= Math.floor(x1 / CELL); x++)
    for (let z = Math.floor(z0 / CELL); z <= Math.floor(z1 / CELL); z++) if (grid.has(x * 100000 + z)) return true;
  return false;
}

/** Whether (x, z) is in a train's way, and not at a crossing. */
export function onRails(x, z) {
  if (!grid) build();
  const list = grid.get(Math.floor(x / CELL) * 100000 + Math.floor(z / CELL));
  if (list) for (let i = 0; i < list.length; i++) {
    const s = list[i], dx = s[2] - s[0], dz = s[3] - s[1], t = Math.max(0, Math.min(1, ((x - s[0]) * dx + (z - s[1]) * dz) / (dx * dx + dz * dz || 1)));
    if ((x - s[0] - dx * t) ** 2 + (z - s[1] - dz * t) ** 2 < CLEAR * CLEAR) return !crossing(x, z);
  }
  return false;
}

/** Whether a straight walk from a to b goes over or along rails away from a crossing. */
export function railsBetween(ax, az, bx, bz) {
  if (!grid) build();
  const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az)));
  for (let i = 1; i <= n; i++) if (onRails(ax + (bx - ax) * i / n, az + (bz - az) * i / n)) return true;
  return false;
}
