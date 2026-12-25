// Station fittings against the trains. node tools/audit_stations.mjs [--list]
// Every name board must run along the track beside it, and nothing of a station (boards, legs, lamps, posts,
// roofs, rails) may reach into the space a train takes: the car's width + 0.3 m (0.15 each side), more on curves.
import * as THREE from 'three/webgpu';
import { STATIONS, LINES } from '../src/cta.js';
import { addStations } from '../src/stations.js';
import { stationBoards } from '../src/signs.js';
import { HALF_W } from '../src/train.js';

const CELL = 32, grid = new Map(), LIST = process.argv.includes('--list');
const segs = [];
for (const L of LINES) {
  const n = L.pts.length / 2;
  for (let i = 0; i < n - 1; i++) {
    const ax = L.pts[i * 2], az = L.pts[i * 2 + 1], bx = L.pts[i * 2 + 2], bz = L.pts[i * 2 + 3], len = Math.hypot(bx - ax, bz - az);
    if (len < 0.01) continue;
    // radius here, from the turn between points 7 m each way
    const at = (from, way) => { let j = from, d = 0; while (d < 7 && j + way >= 0 && j + way < n) { d += Math.hypot(L.pts[(j + way) * 2] - L.pts[j * 2], L.pts[(j + way) * 2 + 1] - L.pts[j * 2 + 1]); j += way; } return j; };
    const p = at(i, -1), q = at(i + 1, 1);
    const a0 = Math.atan2(az - L.pts[p * 2 + 1], ax - L.pts[p * 2]), a1 = Math.atan2(L.pts[q * 2 + 1] - bz, L.pts[q * 2] - bx);
    let turn = p === i || q === i + 1 ? 0 : Math.abs(Math.atan2(Math.sin(a1 - a0), Math.cos(a1 - a0)));
    const R = turn > 0.02 ? (len + 14) / turn : Infinity;
    const s = { ax, az, bx, bz, ay: L.y[i], by: L.y[i + 1], half: HALF_W + 0.15 + Math.min(0.5, 14 / R) };
    segs.push(s);
    for (let cx = Math.floor((Math.min(ax, bx) - 4) / CELL); cx <= Math.floor((Math.max(ax, bx) + 4) / CELL); cx++)
      for (let cz = Math.floor((Math.min(az, bz) - 4) / CELL); cz <= Math.floor((Math.max(az, bz) + 4) / CELL); cz++) {
        const k = `${cx},${cz}`;
        (grid.get(k) ?? grid.set(k, []).get(k)).push(s);
      }
  }
}
const near = (x, z) => grid.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`) ?? [];
const project = (s, x, z) => {
  const dx = s.bx - s.ax, dz = s.bz - s.az, t = Math.max(0, Math.min(1, ((x - s.ax) * dx + (z - s.az) * dz) / (dx * dx + dz * dz)));
  return { t, d: Math.hypot(x - s.ax - dx * t, z - s.az - dz * t), y: s.ay + (s.by - s.ay) * t };
};
/** How far inside a train's space a point is, m; 0 if outside. The space starts just above the platform. */
function inside(x, y, z) {
  let worst = 0;
  for (const s of near(x, z)) {
    const p = project(s, x, z), up = y - p.y; // above the rail; the platform floor is 1 m up
    if (up > 1.12 && up < 3.65) worst = Math.max(worst, s.half - p.d);
  }
  return worst;
}

const labels = [], list = [];
stationBoards(labels, list);
let boards = 0, skew = 0, boardsIn = 0;
const bad = new Map(), note = (st, what) => { const k = `${st} ${what}`; bad.set(k, (bad.get(k) ?? 0) + 1); };
const nearestStation = (x, z) => STATIONS.reduce((a, b) => (Math.hypot(b.x - x, b.z - z) < Math.hypot(a.x - x, a.z - z) ? b : a));
for (let o = 0; o < list.length; o += 8) {
  const [x, y, z, yaw, w, h, d] = list.slice(o, o + 7);
  if (w < 0.5) { if (inside(x, y, z) > 0.02 || inside(x, y - h / 2 + 0.2, z) > 0.02 || inside(x, y + h / 2, z) > 0.02) { boardsIn++; note(nearestStation(x, z).name, "board post in the way"); } continue; }
  boards++;
  const ux = Math.cos(yaw), uz = -Math.sin(yaw), st = nearestStation(x, z);
  let deep = 0;
  for (let i = 0; i <= 8; i++) for (const v of [-h / 2, 0, h / 2]) for (const n of [-d / 2, d / 2]) {
    const a = (i / 8 - 0.5) * w;
    deep = Math.max(deep, inside(x + ux * a - uz * n, y + v, z + uz * a + ux * n));
  }
  if (deep > 0.02) { boardsIn++; note(st.name, 'board in the way'); }
  // the angle to the track beside it, for the boards on a platform
  if (st.platforms.length && st.platforms.some((p) => (p.signs ?? []).some((g) => Math.hypot(g.x - x, g.z - z) < 0.1))) {
    let best = null, bd = 12;
    for (let cx = -1; cx <= 1; cx++) for (let cz = -1; cz <= 1; cz++) for (const s of near(x + cx * 8, z + cz * 8)) {
      const p = project(s, x, z);
      if (p.d < bd && Math.abs(y - p.y - 3.1) < 1.5) { bd = p.d; best = s; }
    }
    if (best) {
      const l = Math.hypot(best.bx - best.ax, best.bz - best.az);
      const angle = Math.acos(Math.min(1, Math.abs(ux * (best.bx - best.ax) + uz * (best.bz - best.az)) / l)) * 180 / Math.PI;
      if (angle > 10) { skew++; note(st.name, 'board across the track'); }
    } else note(st.name, 'board with no track within 12 m');
  }
}
// everything the station meshes hold
const scene = new THREE.Scene();
addStations(scene);
let tris = 0, trisIn = 0;
const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), P = new THREE.Vector3();
scene.updateMatrixWorld(true);
scene.traverse((o) => {
  if (!o.isMesh || o.isInstancedMesh) return;
  const g = o.geometry, pos = g.attributes.position, index = g.index;
  const n = (index ? index.count : pos.count) / 3;
  for (let i = 0; i < n; i++) {
    const v = [0, 1, 2].map((k) => (index ? index.getX(i * 3 + k) : i * 3 + k));
    A.fromBufferAttribute(pos, v[0]).applyMatrix4(o.matrixWorld);
    B.fromBufferAttribute(pos, v[1]).applyMatrix4(o.matrixWorld);
    C.fromBufferAttribute(pos, v[2]).applyMatrix4(o.matrixWorld);
    tris++;
    const m = Math.min(40, Math.max(1, Math.ceil(Math.max(A.distanceTo(B), B.distanceTo(C), C.distanceTo(A)) / 0.6)));
    let deep = 0;
    for (let a = 0; a <= m && deep <= 0.02; a++) for (let b = 0; a + b <= m; b++) {
      P.copy(A).multiplyScalar(1 - (a + b) / m).addScaledVector(B, a / m).addScaledVector(C, b / m);
      deep = inside(P.x, P.y, P.z);
      if (deep > 0.02) break;
    }
    if (deep > 0.02) { trisIn++; note(nearestStation(A.x, A.z).name, `fitting in the way (${Math.min(A.y, B.y, C.y).toFixed(0)} m)`); }
  }
});
console.log(`${STATIONS.length} stations: ${boards} boards, ${skew} across the track, ${boardsIn} in a train's way; ${tris} station triangles, ${trisIn} in a train's way`);
const by = [...bad].sort((a, b) => b[1] - a[1]);
for (const [k, v] of by.slice(0, LIST ? 1e9 : 25)) console.log(`  ${v} ${k}`);
if (by.length > 25 && !LIST) console.log(`  ... ${by.length - 25} more (--list)`);
process.exitCode = skew + boardsIn + trisIn ? 1 : 0;
