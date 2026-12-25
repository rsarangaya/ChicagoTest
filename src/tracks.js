// Rails, ties, ballast and the third rail: flat ribbons along the lines the trains run on (cta.js, so curves, switches,
// ramps and raised stretches are the data's own), and along the freight and Metra lines of the region files. They join the
// tile's paint mesh, so there is no draw call of their own, and the shader draws what is on them (materials.js, S.track):
// uv is metres across the track and along it, tint the kind of ribbon and the side of the third rail.

import { YARDS, ENDS } from './yards.js';

const TILE = 512;
const STEP = 2, CELL = 8;           // sample spacing along a line, and the grid they are found in
const GAUGE = 0.7175;                  // half the standard gauge
const GROUND = 0.35;                   // rail heights up to this are tracks on the ground
const BED = 0.125, FLUSH = 0.016;      // ribbon heights on the ground: over the ballast layer, or flush in a street
const REACH = 14;                      // how far from a mapped crossing point rails may run in the street
const KIND = { ballast: 0, deck: 1, rail: 2 };
// the embankments of the Red, Purple, Green and Orange lines (as tools/cta_city.py): ballast up there too
const EMBANK = [[-4600, -14700, -2500, -10000], [-15000, -60, -11000, 520], [-8600, 4500, -1500, 10000]];
const banked = (x, z) => EMBANK.some(([a, b, c, d]) => x > a && x < c && z > b && z < d);

// A tile's runs are worked out when it is meshed, from the track this far around it: enough that which of two
// overlapping lines is kept, and which side the third rail is on, come out as they would from the whole city.
const MARGIN = 40;

let source = null;
/** lines: cta.js LINES (pts, y); platforms: their x, z, dirx, dirz, len. */
export function setTracks(lines, platforms = []) {
  if (!lines) { source = null; return; }
  lines = lines.concat(YARDS.map((pts) => ({ pts, y: new Array(pts.length >> 1).fill(0) }))); // after the trains' lines: they win an overlap
  const along = lines.map((L) => {   // metres from the start of the line to each of its points
    const p = L.pts, s = new Float64Array(p.length >> 1);
    for (let i = 0; i + 3 < p.length; i += 2) s[i / 2 + 1] = s[i / 2] + Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]);
    return s;
  });
  source = { lines, platforms, along };
}

const cell = (x, z) => (Math.floor(x / CELL) + 8192) * 16384 + Math.floor(z / CELL) + 8192;

/**
 * The track around tile (tx, tz) cut into points STEP apart, counted from each line's start: [{x, z, y, s, tx, tz, line}]
 * in line order, null where a run cannot go on (under ground, out of reach).
 */
function samples({ lines, along }, tx, tz) {
  const x0 = tx * TILE - MARGIN, x1 = (tx + 1) * TILE + MARGIN, z0 = tz * TILE - MARGIN, z1 = (tz + 1) * TILE + MARGIN;
  const out = [];
  lines.forEach((L, line) => {
    const p = L.pts;
    let last = -1; // the segment before this one that reached the tile
    for (let i = 0; i + 3 < p.length; i += 2) {
      const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 3];
      if ((ax < x0 && bx < x0) || (ax > x1 && bx > x1) || (az < z0 && bz < z0) || (az > z1 && bz > z1)) continue;
      if (last !== i - 2) out.push(null);
      last = i;
      const k = i / 2, s0 = along[line][k], end = along[line][k + 1], dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz);
      if (!l) continue;
      for (let at = s0 ? (Math.floor(s0 / STEP) + 1) * STEP : 0; at <= end; at += STEP) {
        const t = (at - s0) / l, x = ax + dx * t, z = az + dz * t, y = L.y ? L.y[k] + (L.y[k + 1] - L.y[k]) * t : 6.6;
        out.push(y < -0.5 || ENDS.some(([a, b, c, d]) => x > a && x < c && z > b && z < d) || x < x0 || x > x1 || z < z0 || z > z1 ? null : { x, z, y, s: at, tx: dx / l, tz: dz / l, line });
      }
    }
    out.push(null);
  });
  return out;
}

/** The kept points near p that run the same way at its height: fn(q, lateral offset, positive to the right of p). */
function alongside(grid, p, reach, fn) {
  for (let x = Math.floor((p.x - reach) / CELL); x <= Math.floor((p.x + reach) / CELL); x++) {
    for (let z = Math.floor((p.z - reach) / CELL); z <= Math.floor((p.z + reach) / CELL); z++) {
      const list = grid.get(cell(x * CELL, z * CELL));
      if (!list) continue;
      for (const q of list) {
        const dx = q.x - p.x, dz = q.z - p.z, lat = dz * p.tx - dx * p.tz;
        if (Math.abs(dx * p.tx + dz * p.tz) > STEP * 0.75 || Math.abs(lat) > reach || Math.abs(q.y - p.y) > 1) continue;
        if (Math.abs(p.tx * q.tx + p.tz * q.tz) < 0.9 || (q.line === p.line && Math.abs(q.s - p.s) < 12)) continue;
        fn(q, lat);
      }
    }
  }
}

// Which side the third rail is on: away from a platform alongside, else away from the other track (1 right, -1 left).
function thirdSide(grid, platforms, p) {
  for (const f of platforms) {
    const dx = p.x - f.x, dz = p.z - f.z;
    if (Math.abs(dx * f.dirx + dz * f.dirz) > f.len / 2 || Math.abs(dz * f.dirx - dx * f.dirz) > 8) continue;
    return (f.z - p.z) * p.tx - (f.x - p.x) * p.tz > 0 ? -1 : 1;
  }
  let best = 7.5, side = 1;
  alongside(grid, p, 7, (q, lat) => { if (Math.abs(lat) >= 2.4 && Math.abs(lat) < best) { best = Math.abs(lat); side = lat > 0 ? -1 : 1; } });
  return side;
}

// drops points that lie on the line between their neighbours (in plan and in height), no more than 24 m apart
function thin(run) {
  const out = [run[0]];
  let a = 0;
  for (let b = 2; b < run.length; b++) {
    const p = run[a], q = run[b], dx = q.x - p.x, dz = q.z - p.z, l = Math.hypot(dx, dz) || 1;
    let straight = q.s - p.s <= 24;
    for (let i = a + 1; straight && i < b; i++) {
      const m = run[i], t = ((m.x - p.x) * dx + (m.z - p.z) * dz) / (l * l);
      straight = Math.abs((m.z - p.z) * dx - (m.x - p.x) * dz) / l < 0.04 && Math.abs(m.y - p.y - (q.y - p.y) * t) < 0.03;
    }
    if (!straight) out.push(run[a = b - 1]);
  }
  out.push(run[run.length - 1]);
  return out;
}

/** The runs of CTA track of tile (tx, tz): [{pts: [{x, z, y, s}], third, only (rails alone: it lies over another track's bed)}]. */
function build(tx, tz) {
  const grid = new Map(), pts = samples(source, tx, tz), out = [];
  const inTile = (p) => Math.floor(p.x / TILE) === tx && Math.floor(p.z / TILE) === tz;
  // one track where lines share it, rails alone where two run into one another at a switch
  let any = false;
  for (const p of pts) {
    if (!p) continue;
    let near = Infinity;
    alongside(grid, p, 2.4, (q, lat) => { near = Math.min(near, Math.abs(lat)); });
    p.drop = near < 1;
    p.only = near < 2.4;
    if (p.drop) continue;
    any ||= inTile(p);
    const k = cell(p.x, p.z);
    let list = grid.get(k);
    if (!list) grid.set(k, list = []);
    list.push(p);
  }
  if (!any) return out;
  // only the platforms that reach this tile
  const platforms = source.platforms.filter((f) => {
    const r = f.len / 2 + 8;
    return f.x + r >= tx * TILE && f.x - r <= (tx + 1) * TILE && f.z + r >= tz * TILE && f.z - r <= (tz + 1) * TILE;
  });
  for (const p of pts) if (p && !p.drop && inTile(p)) p.third = p.only ? 0 : thirdSide(grid, platforms, p);
  let run = [];
  const put = () => {
    if (run.length > 1 && inTile(run[0])) out.push({ pts: thin(run), third: run[0].third, only: run[0].only });
    run = [];
  };
  for (const p of pts) {
    const head = run[0];
    // a run ends where the track goes under ground or another line has it, where its look changes and at a tile edge;
    // its last point is where the next one begins
    if (head && (!p || p.drop || p.third !== head.third || p.only !== head.only || inTile(p) !== inTile(head))) {
      if (p) run.push(p);
      put();
    }
    if (p && !p.drop) run.push(p);
  }
  return out;
}

// One stretch between two points as a strip u0..u1 across; m0, m1: the right-hand normals at its ends (mitred).
function strip(m, a, b, m0, m1, ya, yb, u0, u1, kind, third, st) {
  const k = m.vert(a.x + m0[0] * u0, ya, a.z + m0[1] * u0, 0, 1, 0, u0, a.s, kind, third, 0, st);
  m.vert(b.x + m1[0] * u0, yb, b.z + m1[1] * u0, 0, 1, 0, u0, b.s, kind, third, 0, st);
  m.vert(b.x + m1[0] * u1, yb, b.z + m1[1] * u1, 0, 1, 0, u1, b.s, kind, third, 0, st);
  m.vert(a.x + m0[0] * u1, ya, a.z + m0[1] * u1, 0, 1, 0, u1, a.s, kind, third, 0, st);
  m.ix.push(k, k + 2, k + 1, k, k + 3, k + 2); // faces up
}

const unit = (x, z) => { const l = Math.hypot(x, z) || 1; return [x / l, z / l]; };

function ribbon(m, run, onRoad, crossing, st, lift) {
  const { pts, third, only } = run;
  // the right-hand normal at each point, stretched so the strip keeps its width round a bend
  const normals = pts.map((p, i) => {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    const one = unit(p.x - a.x, p.z - a.z), two = unit(b.x - p.x, b.z - p.z), t = unit(one[0] + two[0], one[1] + two[1]);
    const c = i && i < pts.length - 1 ? Math.max(0.7, t[0] * two[0] + t[1] * two[1]) : 1;
    return [-t[1] / c, t[0] / c];
  });
  const side = third > 0 ? 1 : third < 0 ? 2 : 0;
  // flush: a street crosses here, so no bed
  const lay = (a, b, m0, m1, flush) => {
    // in a street only at a real level crossing: elsewhere the street is a bridge or an underpass, and has no track in it
    if (flush && !crossing((a.x + b.x) / 2, (a.z + b.z) / 2, Math.hypot(b.x - a.x, b.z - a.z) / 2)) return;
    const high = Math.max(a.y, b.y) > GROUND;
    const ya = (high ? a.y + 0.045 : flush ? FLUSH : BED) + lift, yb = (high ? b.y + 0.045 : flush ? FLUSH : BED) + lift;
    if (only || flush) { // the two rail heads and nothing else
      for (const u of [-GAUGE, GAUGE]) strip(m, a, b, m0, m1, ya + 0.004, yb + 0.004, u - 0.05, u + 0.05, KIND.rail, 0, st);
      return;
    }
    const deck = high && !banked(a.x, a.z), half = deck ? 1.5 : 1.7;
    strip(m, a, b, m0, m1, ya, yb, -half, half, deck ? KIND.deck : KIND.ballast, side, st);
  };
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1], l = Math.hypot(b.x - a.x, b.z - a.z);
    if (l < 0.05) continue;
    const at = (t) => ({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, y: a.y + (b.y - a.y) * t, s: a.s + (b.s - a.s) * t });
    const nm = (t) => [normals[i][0] + (normals[i + 1][0] - normals[i][0]) * t, normals[i][1] + (normals[i + 1][1] - normals[i][1]) * t];
    // on the ground a street may cross anywhere: look every 3 m, and cut only where the answer changes
    const n = Math.min(a.y, b.y) > GROUND ? 1 : Math.max(1, Math.ceil(l / 3));
    const street = (j) => Math.max(a.y, b.y) <= GROUND && onRoad(a.x + (b.x - a.x) * (j + 0.5) / n, a.z + (b.z - a.z) * (j + 0.5) / n);
    for (let j = 0, from = 0, flush = street(0); j < n; j++) {
      const next = j + 1 < n && street(j + 1);
      if (j + 1 < n && next === flush) continue;
      lay(at(from / n), at((j + 1) / n), nm(from / n), nm((j + 1) / n), flush);
      from = j + 1; flush = next;
    }
  }
}

/**
 * The tracks of tile t into mesh m. freight: the tile's freight lines (flat x, z), all on the ground.
 * onRoad(x, z): whether a carriageway is there; xings: flat x, z of the level crossings around; st: the style number.
 */
export function meshTracks(m, t, freight, onRoad, xings, st) {
  // within half a crossing's widest street (and the piece's own half length) of a mapped crossing
  const crossing = (x, z, half) => {
    for (let i = 0; i < (xings?.length ?? 0); i += 2) if (Math.hypot(xings[i] - x, xings[i + 1] - z) < REACH + half) return true;
    return false;
  };
  if (source) {
    const list = build(Math.floor((t.x0 + 1) / TILE), Math.floor((t.z0 + 1) / TILE));
    // the little lifts keep neighbours that touch from fighting
    list.forEach((run, i) => ribbon(m, run, onRoad, crossing, st, (i % 3) * 0.002));
  }
  for (const line of freight ?? []) { // no third rail
    let s = 0;
    const pts = [];
    for (let i = 0; i < line.length; i += 2) {
      if (i) s += Math.hypot(line[i] - line[i - 2], line[i + 1] - line[i - 1]);
      pts.push({ x: line[i], z: line[i + 1], y: 0, s });
    }
    if (pts.length > 1) ribbon(m, { pts, third: 0, only: false }, onRoad, crossing, st, 0.001);
  }
}
