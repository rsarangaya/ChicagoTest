// Collision over per-tile typed arrays built in the worker (see ColBuilder). No allocation in queries.
const EPS = 1e-4;

export class Collision {
  constructor() {
    this.tiles = [];
    this.holes = []; // of all tiles: where a stair comes up through a deck, which is then no floor
    this.nx = 0;
    this.nz = 0;
    this.surf = 1; // of the surface floor() last returned
  }

  addTile(t) {
    this.tiles.push(t);
    if (t.holes) this.holes.push(...t.holes);
  }

  removeTile(t) {
    const i = this.tiles.indexOf(t);
    if (i < 0) return;
    this.tiles.splice(i, 1);
    if (t.holes) this.holes = this.holes.filter((h) => !t.holes.includes(h));
  }

  // highest walkable surface y <= yMax, or -Infinity; this.surf is then what that surface is (see ColBuilder.tri)
  floor(x, z, yMax) {
    let best = -Infinity, surf = 1;
    const tiles = this.tiles;
    for (let k = 0; k < tiles.length; k++) {
      const t = tiles[k];
      if (x < t.x0 - EPS || x > t.x1 + EPS || z < t.z0 - EPS || z > t.z1 + EPS || t.y0 > yMax) continue;
      let cx = ((x - t.x0) / t.cell) | 0, cz = ((z - t.z0) / t.cell) | 0;
      if (cx >= t.nx) cx = t.nx - 1;
      if (cz >= t.nz) cz = t.nz - 1;
      if (cx < 0) cx = 0;
      if (cz < 0) cz = 0;
      const c = cz * t.nx + cx, T = t.tris;
      for (let i = t.fStart[c], end = t.fStart[c + 1]; i < end; i++) {
        const j = t.fItems[i];
        if (!t.kind[j]) continue;
        const o = j * 9;
        const ax = T[o], az = T[o + 2], bx = T[o + 3], bz = T[o + 5], qx = T[o + 6], qz = T[o + 8];
        const det = (bz - qz) * (ax - qx) + (qx - bx) * (az - qz);
        if (det > -1e-9 && det < 1e-9) continue;
        const u = ((bz - qz) * (x - qx) + (qx - bx) * (z - qz)) / det;
        const v = ((qz - az) * (x - qx) + (ax - qx) * (z - qz)) / det;
        const w = 1 - u - v;
        if (u < -EPS || v < -EPS || w < -EPS) continue;
        const y = u * T[o + 1] + v * T[o + 4] + w * T[o + 7];
        if (y > best && y <= yMax && !(this.holes.length && this._open(x, y, z))) { best = y; surf = t.kind[j]; }
      }
    }
    this.surf = surf;
    return best;
  }

  // is the surface at height y here taken out by a hole { x, z, dx, dz, len, half, y }: from (x, z) along (dx, dz)?
  _open(x, y, z) {
    const holes = this.holes;
    for (let i = 0; i < holes.length; i++) {
      const h = holes[i];
      if (y < h.y - 0.05 || y > h.y + 0.05) continue;
      const u = (x - h.x) * h.dx + (z - h.z) * h.dz, v = (z - h.z) * h.dx - (x - h.x) * h.dz;
      if (u > 0 && u < h.len && v < h.half && v > -h.half) return true;
    }
    return false;
  }

  // move p.x / p.z out of walls that overlap [y0, y1]
  push(p, r, y0, y1) {
    let hit = false;
    const tiles = this.tiles;
    for (let iter = 0; iter < 6; iter++) {
      // deepest penetration first, so corners settle
      let depth = 1e-5, nx = 0, nz = 0;
      const px = p.x, pz = p.z;
      for (let k = 0; k < tiles.length; k++) {
        const t = tiles[k];
        if (px + r < t.x0 || px - r > t.x1 || pz + r < t.z0 || pz - r > t.z1 || y0 > t.y1 || y1 < t.y0) continue;
        let ix0 = Math.floor((px - r - t.x0) / t.cell), ix1 = Math.floor((px + r - t.x0) / t.cell);
        let iz0 = Math.floor((pz - r - t.z0) / t.cell), iz1 = Math.floor((pz + r - t.z0) / t.cell);
        if (ix0 < 0) ix0 = 0;
        if (iz0 < 0) iz0 = 0;
        if (ix1 >= t.nx) ix1 = t.nx - 1;
        if (iz1 >= t.nz) iz1 = t.nz - 1;
        const W = t.walls;
        for (let cz = iz0; cz <= iz1; cz++) for (let cx = ix0; cx <= ix1; cx++) {
          const c = cz * t.nx + cx;
          for (let i = t.wStart[c], end = t.wStart[c + 1]; i < end; i++) {
            const o = t.wItems[i] * 6;
            if (y0 >= W[o + 5] - 0.02 || y1 <= W[o + 4] + 0.02) continue;
            const ax = W[o], az = W[o + 1], dx = W[o + 2] - ax, dz = W[o + 3] - az;
            const l2 = dx * dx + dz * dz;
            let s = l2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
            s = s < 0 ? 0 : s > 1 ? 1 : s;
            const ex = px - ax - dx * s, ez = pz - az - dz * s;
            const d = Math.sqrt(ex * ex + ez * ez);
            if (r - d > depth) {
              depth = r - d;
              if (d > 1e-6) { nx = ex / d; nz = ez / d; }
              else { const l = Math.sqrt(l2) || 1; nx = dz / l; nz = -dx / l; } // on the line: out the front
            }
          }
        }
      }
      if (nx === 0 && nz === 0) break;
      p.x += nx * (depth + 1e-4);
      p.z += nz * (depth + 1e-4);
      this.nx = nx;
      this.nz = nz;
      hit = true;
    }
    return hit;
  }

  // distance to the first wall / floor / roof along a unit direction, or max
  // least: walls shorter than this (squared) are passed by; 0 for a ray that must see trunks, posts and railings
  ray(ox, oy, oz, dx, dy, dz, max, least = 0.15) {
    let best = max;
    const tiles = this.tiles;
    for (let k = 0; k < tiles.length; k++) {
      const t = tiles[k];
      // clip the ray to this tile's box
      let a = 0, b = best;
      if (dx > 1e-9 || dx < -1e-9) {
        let p = (t.x0 - 0.01 - ox) / dx, q = (t.x1 + 0.01 - ox) / dx;
        if (p > q) { const s = p; p = q; q = s; }
        if (p > a) a = p;
        if (q < b) b = q;
      } else if (ox < t.x0 || ox > t.x1) continue;
      if (dz > 1e-9 || dz < -1e-9) {
        let p = (t.z0 - 0.01 - oz) / dz, q = (t.z1 + 0.01 - oz) / dz;
        if (p > q) { const s = p; p = q; q = s; }
        if (p > a) a = p;
        if (q < b) b = q;
      } else if (oz < t.z0 || oz > t.z1) continue;
      if (dy > 1e-9 || dy < -1e-9) {
        let p = (t.y0 - 0.01 - oy) / dy, q = (t.y1 + 0.01 - oy) / dy;
        if (p > q) { const s = p; p = q; q = s; }
        if (p > a) a = p;
        if (q < b) b = q;
      } else if (oy < t.y0 - 0.01 || oy > t.y1 + 0.01) continue;
      if (a > b) continue;
      // grid walk
      const cell = t.cell;
      let cx = Math.floor((ox + dx * a - t.x0) / cell), cz = Math.floor((oz + dz * a - t.z0) / cell);
      cx = cx < 0 ? 0 : cx >= t.nx ? t.nx - 1 : cx;
      cz = cz < 0 ? 0 : cz >= t.nz ? t.nz - 1 : cz;
      const sx = dx > 0 ? 1 : -1, sz = dz > 0 ? 1 : -1;
      const stepX = dx !== 0 ? Math.abs(cell / dx) : Infinity, stepZ = dz !== 0 ? Math.abs(cell / dz) : Infinity;
      let nextX = dx !== 0 ? (t.x0 + (cx + (dx > 0 ? 1 : 0)) * cell - ox) / dx : Infinity;
      let nextZ = dz !== 0 ? (t.z0 + (cz + (dz > 0 ? 1 : 0)) * cell - oz) / dz : Infinity;
      let enter = a;
      while (enter <= b && enter < best) {
        best = this._cell(t, cz * t.nx + cx, ox, oy, oz, dx, dy, dz, best, least);
        if (nextX < nextZ) { enter = nextX; nextX += stepX; cx += sx; if (cx < 0 || cx >= t.nx) break; }
        else { enter = nextZ; nextZ += stepZ; cz += sz; if (cz < 0 || cz >= t.nz) break; }
        if (enter === Infinity) break;
      }
    }
    return best;
  }

  _cell(t, c, ox, oy, oz, dx, dy, dz, best, least) {
    const W = t.walls, T = t.tris;
    for (let i = t.wStart[c], end = t.wStart[c + 1]; i < end; i++) {
      const o = t.wItems[i] * 6;
      const ax = W[o], az = W[o + 1], ex = W[o + 2] - ax, ez = W[o + 3] - az;
      if (ex * ex + ez * ez < least) continue; // trunks and posts never stop the camera
      const det = dx * ez - dz * ex;
      if (det > -1e-9 && det < 1e-9) continue;
      const d = ((ax - ox) * ez - (az - oz) * ex) / det;
      if (d < 0 || d >= best) continue;
      const s = ((ax - ox) * dz - (az - oz) * dx) / det;
      if (s < -EPS || s > 1 + EPS) continue;
      const y = oy + dy * d;
      if (y < W[o + 4] || y > W[o + 5]) continue;
      best = d;
    }
    for (let i = t.fStart[c], end = t.fStart[c + 1]; i < end; i++) {
      const o = t.fItems[i] * 9;
      const ax = T[o], ay = T[o + 1], az = T[o + 2];
      const e1x = T[o + 3] - ax, e1y = T[o + 4] - ay, e1z = T[o + 5] - az;
      const e2x = T[o + 6] - ax, e2y = T[o + 7] - ay, e2z = T[o + 8] - az;
      const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x;
      const det = e1x * hx + e1y * hy + e1z * hz;
      if (det > -1e-9 && det < 1e-9) continue;
      const sx = ox - ax, sy = oy - ay, sz = oz - az;
      const u = (sx * hx + sy * hy + sz * hz) / det;
      if (u < -EPS || u > 1 + EPS) continue;
      const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
      const v = (dx * qx + dy * qy + dz * qz) / det;
      if (v < -EPS || u + v > 1 + EPS) continue;
      const d = (e2x * qx + e2y * qy + e2z * qz) / det;
      if (d >= 0 && d < best) best = d;
    }
    return best;
  }
}
