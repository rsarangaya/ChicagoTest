// Region data for streaming: reading public/city/*.json and the jobs the worker runs on it. Pure functions,
// importable from Node.
import { sightsNear, hides } from './sightlines.js';
import {
  decode, unpackCity, prepareRoads, meshTile, meshMarks, placeProps, streetSigns, roadSigns, meshFar, shortName,
} from './city.worker.js';
import { deckLamps, deckModel } from './decks.js';
import { decodeShops, editBuildings } from './shopsite.js';
import { cleared, clearedRing, onGrounds, treeless } from './sites.js';

export const REGION = 2048, TILE = 512;
const MARGIN = 128; // m of neighbouring roads a tile needs to lay out its intersections
export const regionKey = (rx, rz) => `${rx}_${rz}`;
export const tileKey = (tx, tz) => `${tx}_${tz}`;

const emptyTile = (tx, tz) => ({
  tx, tz, x0: tx * TILE, z0: tz * TILE, x1: (tx + 1) * TILE, z1: (tz + 1) * TILE,
  buildings: [], layers: [[], [], [], [], [], []], lots: [], shore: [], rails: [], trees: [],
});
const newRegion = (rx, rz) => ({ rx, rz, tiles: new Map(), nx: [], nz: [], ny: [], sig: [], edges: [], lLines: [], freight: [], xings: [] });
function tileAt(region, x, z) {
  const tx = Math.floor(x / TILE), tz = Math.floor(z / TILE), key = tileKey(tx, tz);
  let t = region.tiles.get(key);
  if (!t) region.tiles.set(key, t = emptyTile(tx, tz));
  return t;
}
/**
 * Height of the road surface of a graph edge, s metres along its pts; linear between the points of edge.lv
 * ([s0, y0, s1, y1, ..], or null on the ground). No allocation. Everything that follows an edge uses this.
 */
export function heightAt(edge, s) {
  const v = edge.lv;
  if (!v) return 0;
  let lo = 0, hi = v.length / 2 - 1;
  if (s <= v[0]) return v[1];
  if (s >= v[hi * 2]) return v[hi * 2 + 1];
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (v[mid * 2] <= s) lo = mid; else hi = mid;
  }
  const s0 = v[lo * 2], y0 = v[lo * 2 + 1];
  return y0 + (v[hi * 2 + 1] - y0) * (s - s0) / (v[hi * 2] - s0 || 1);
}
/** A road of the lower level (tools/lower.py): under the ground from end to end. The street's own paint, furniture and
 * junctions pass it by. */
export const under = (e) => !!e.lv && e.lv.every((v, i) => !(i & 1) || v < -2.5)
  && e.pts[0] > -1800 && e.pts[0] < 1200 && e.pts[1] > -600 && e.pts[1] < 2000; // tools/lower.py's AREA
function centre(ring) {
  let x = 0, z = 0;
  for (let i = 0; i < ring.length; i += 2) { x += ring[i]; z += ring[i + 1]; }
  return [x * 2 / ring.length, z * 2 / ring.length];
}
const moved = (ring, dx, dz) => {
  const out = new Float32Array(ring.length);
  for (let i = 0; i < ring.length; i += 2) { out[i] = ring[i] + dx; out[i + 1] = ring[i + 1] + dz; }
  return out;
};

/** The raw bytes of public/city/r_<rx>_<rz>.json (coordinates relative to the region corner) -> a region. */
export function regionFromData(buffer, extra, rx, rz) {
  const city = decode(buffer);
  const ox = rx * REGION, oz = rz * REGION;
  const out = newRegion(rx, rz);
  for (const t of city.tiles) {
    const n = emptyTile(rx * 4 + t.tx, rz * 4 + t.tz);
    n.buildings = t.buildings.map((b) => ({ ...b, ring: moved(b.ring, ox, oz) }));
    n.layers = t.layers.map((l) => l.map((p) => p.map((r) => moved(r, ox, oz))));
    n.lots = (t.lots ?? []).map(([bearing, p]) => [bearing, p.map((r) => moved(r, ox, oz))]);
    n.zones = t.zones?.map(([kind, p]) => [kind, p.map((r) => moved(r, ox, oz))]);
    n.shore = t.shore.map((r) => moved(r, ox, oz));
    n.rails = t.rails.map((r) => moved(r, ox, oz));
    n.trees = Array.from(t.trees, (v, i) => v + (i & 1 ? oz : ox));
    out.tiles.set(tileKey(n.tx, n.tz), n);
  }
  const g = city.graph;
  out.nx = Array.from(g.nx, (v) => v + ox);
  out.nz = Array.from(g.nz, (v) => v + oz);
  out.sig = Array.from(g.sig);
  out.ny = Array.from(g.ny);
  const names = (extra?.names || []).map(shortName);
  out.edges = g.edges.map((e, k) => ({ ...e, pts: moved(e.pts, ox, oz), name: names[extra?.edges?.[k] ?? -1] ?? null }));
  out.lLines = city.lLines.map((r) => moved(r, ox, oz));
  // freight and Metra lines (tools/tracks.py): x, z of the first point, then steps, in decimetres
  out.freight = (extra?.rails ?? []).map((r) => {
    const line = new Float32Array(r.length);
    for (let i = 0, x = 0, z = 0; i < r.length; i += 2) { x += r[i]; z += r[i + 1]; line[i] = ox + x / 10; line[i + 1] = oz + z / 10; }
    return line;
  });
  out.xings = Array.from(extra?.xings ?? [], (v, i) => (i & 1 ? oz : ox) + v / 10);
  return out;
}

// ---------------------------------------------------------------- source
/** get(rx, rz) -> region or null, far() -> the coarse layer. base: the page URL. */
export async function openSource(base) {
  const url = (p) => new URL(p, base).href;
  const res = await fetch(url('city/index.json'));
  if (!res.ok) throw new Error(`city/index.json: HTTP ${res.status}`);
  const index = await res.json();
  const have = new Set(index.regions.map(([rx, rz]) => regionKey(rx, rz)));
  const b = index.bounds;
  const shops = new Map(); // key -> promise of a region's baked businesses (tools/bake_shops.mjs)
  return {
    places(rx, rz) {
      const key = regionKey(rx, rz);
      let p = shops.get(key);
      if (!p) shops.set(key, p = have.has(key) ? fetch(url(`city/p_${key}.json`)).then((r) => (r.ok ? r.json() : null)).catch(() => null) : Promise.resolve(null));
      return p;
    },
    bounds: Array.isArray(b) ? { x0: b[0], z0: b[1], x1: b[2], z1: b[3] } : b,
    has: (rx, rz) => have.has(regionKey(rx, rz)),
    async get(rx, rz) {
      if (!have.has(regionKey(rx, rz))) return null;
      const res = await fetch(url(`city/r_${rx}_${rz}.json`));
      if (!res.ok) throw new Error(`region ${rx}_${rz}: HTTP ${res.status}`);
      const data = await res.json();
      return regionFromData(await unpackCity(data), data[1], rx, rz);
    },
    async far() {
      const res = await fetch(url('city/far.json'));
      if (!res.ok) return null;
      const data = await res.json();
      return decodeFar(await unpackCity(data), data[1]?.unit || 4);
    },
  };
}

// ---------------------------------------------------------------- jobs
/** Regions whose tiles or roads a tile job reads. */
export function regionsFor(tx, tz) {
  const out = [];
  const x0 = Math.floor((tx * TILE - MARGIN) / REGION), x1 = Math.floor(((tx + 1) * TILE + MARGIN) / REGION);
  const z0 = Math.floor((tz * TILE - MARGIN) / REGION), z1 = Math.floor(((tz + 1) * TILE + MARGIN) / REGION);
  for (let rz = z0; rz <= z1; rz++) for (let rx = x0; rx <= x1; rx++) out.push([rx, rz]);
  return out;
}

// the 3 x 3 tiles around (tx, tz) and the roads near the middle one, shaped like a decoded city
export function context(regions, tx, tz) {
  const tiles = [];
  for (let z = 0; z < 3; z++) for (let x = 0; x < 3; x++) {
    const gx = tx + x - 1, gz = tz + z - 1;
    const r = regions.get(regionKey(Math.floor(gx / 4), Math.floor(gz / 4)));
    // tx/tz are local here: the pure functions index this little grid with them
    tiles.push({ ...(r?.tiles.get(tileKey(gx, gz)) || emptyTile(gx, gz)), tx: x, tz: z });
  }
  const x0 = tx * TILE - MARGIN, x1 = (tx + 1) * TILE + MARGIN, z0 = tz * TILE - MARGIN, z1 = (tz + 1) * TILE + MARGIN;
  const nx = [], nz = [], ny = [], sig = [], edges = [], out = [], names = [], edgeName = [], lLines = [], freight = [], xings = [];
  const ids = new Map(), nameIds = new Map();
  for (const r of regions.values()) {
    const node = (i) => {
      const key = (Math.round(r.nx[i] * 10) + 1e6) * 4e6 + Math.round(r.nz[i] * 10) + 1e6;
      let n = ids.get(key);
      if (n === undefined) {
        ids.set(key, n = nx.length);
        nx.push(r.nx[i]); nz.push(r.nz[i]); ny.push(r.ny[i]); sig.push(r.sig[i]); out.push([]);
      } else if (r.ny[i] > ny[n]) ny[n] = r.ny[i];
      return n;
    };
    for (const e of r.edges) {
      const p = e.pts;
      let ax = Infinity, az = Infinity, bx = -Infinity, bz = -Infinity;
      for (let i = 0; i < p.length; i += 2) {
        if (p[i] < ax) ax = p[i]; if (p[i] > bx) bx = p[i]; if (p[i + 1] < az) az = p[i + 1]; if (p[i + 1] > bz) bz = p[i + 1];
      }
      if (bx < x0 || ax > x1 || bz < z0 || az > z1 || under(e)) continue;
      const k = edges.length, a = node(e.a), b = node(e.b);
      edges.push({ ...e, a, b });
      out[a].push(k * 2);
      if (!e.oneway) out[b].push(k * 2 + 1);
      let id = -1;
      if (e.name) {
        id = nameIds.get(e.name) ?? -1;
        if (id < 0) { id = names.length; names.push(e.name); nameIds.set(e.name, id); }
      }
      edgeName.push(id);
    }
    for (const l of r.lLines) {
      const mx = (l[0] + l[2]) / 2, mz = (l[1] + l[3]) / 2;
      if (mx >= tx * TILE && mx < (tx + 1) * TILE && mz >= tz * TILE && mz < (tz + 1) * TILE) lLines.push(l);
    }
    const q = r.xings ?? [];
    for (let i = 0; i < q.length; i += 2) if (q[i] > x0 && q[i] < x1 && q[i + 1] > z0 && q[i + 1] < z1) xings.push(q[i], q[i + 1]);
    for (const l of r.freight ?? []) { // cut at tile edges by tools/tracks.py, so the first stretch says whose it is
      const mx = (l[0] + l[2]) / 2, mz = (l[1] + l[3]) / 2;
      if (mx >= tx * TILE && mx < (tx + 1) * TILE && mz >= tz * TILE && mz < (tz + 1) * TILE) freight.push(l);
    }
  }
  return {
    city: {
      NX: 3, NZ: 3, TILE, X0: (tx - 1) * TILE, Z0: (tz - 1) * TILE, tiles, lLines, freight, xings,
      graph: { nx: Float32Array.from(nx), nz: Float32Array.from(nz), ny: Float32Array.from(ny), sig: Uint8Array.from(sig), edges, out },
    },
    names, edgeName,
  };
}

// One exit sign into the street signs' own boxes (no draw call of its own): a post on the shoulder, green boards one
// above the other reaching away from the road, facing the drivers.
function exitBoards(list, col, standing, s) {
  // the boards reach away from the road: to the right of travel, or to the left (side -1)
  // motorway size (they all stand on motorways and their ramps): to be read from about 100 m
  const yaw = Math.atan2(-s.tx, -s.tz), k = s.side, mid = s.y >= 1.5 ? 3.05 : 2.9, W = 6.1, H = 1.5, low = s.y + 3.4;
  const foot = s.y >= 1.5 ? s.y + 0.8 : s.y; // up on a deck the post stands on the parapet
  const top = low + H * s.lines.length;
  const boxes = new Float32Array(list.boxes.length + (s.lines.length + 1) * 8);
  boxes.set(list.boxes);
  let o = list.boxes.length;
  boxes.set([s.x, (foot + top) / 2, s.z, yaw, 0.28, top - foot, 0.2, 0], o);
  s.lines.forEach((text, i) => {
    const label = list.labels.push({ text, bg: '#00694e', fg: '#ffffff', border: '#e8f2ee', size: 0.86, w: 352, h: 80 }) - 1;
    boxes.set([s.x - s.tz * k * mid, top - H * (i + 0.5), s.z + s.tx * k * mid, yaw, W, H, 0.16, label], o += 8);
  });
  list.boxes = boxes;
  if (s.y < 1.5) col.post(s.x, s.z, 0.14, top, s.y); // on a parapet the wall itself stops the car
  if (s.y < 0.3) standing.push(s.x, s.z);
}

// plate styles of the expressway signs (tools/highway_place.mjs): [ground, lettering]
const PLATE = {
  G: ['#00694e', '#ffffff'], W: ['#f2f2ee', '#111214'], Y: ['#f2b81e', '#111214'], R: ['#b5121b', '#ffffff'],
  K: ['#0b0c0d', '#ffb02e'], I: ['#1f3f8f', '#ffffff'], U: ['#111214', '#111214'], N: ['#b5121b', '#ffffff'],
};
const PX = 64; // label height in pixels: the atlas cell of a name is 4 by 1, of a shield square

// One expressway sign into the street signs' own boxes: rows of plates on a post, or hung from a gantry over the road.
function waySign(list, col, standing, s) {
  const yaw = Math.atan2(-s.tx, -s.tz), rx = -s.tz, rz = s.tx, boxes = [], known = new Map();
  const label = (st, text) => {
    const key = `${st} ${text}`;
    let i = known.get(key);
    if (i === undefined) {
      const [bg, fg] = PLATE[st], square = st === 'I' || st === 'U' || st === 'N';
      i = list.labels.push({
        text, bg, fg, shape: square ? st : undefined, border: st === 'G' || st === 'W' || st === 'Y' ? fg : undefined,
        size: 0.8, w: square ? PX : 4 * PX, h: PX,
      }) - 1;
      known.set(key, i);
    }
    return i;
  };
  // a stack of rows, its middle off to the right of (s.x, s.z) and its underside at height low
  const stack = (rows, off, low) => {
    let y = low + rows.reduce((a, r) => a + r[0], 0);
    for (const [h, cells] of rows) {
      y -= h;
      let a = off - cells.reduce((v, c) => v + c[0], 0) / 2;
      for (const [w, st, text] of cells) {
        boxes.push(s.x + rx * (a + w / 2), y + h / 2, s.z + rz * (a + w / 2), yaw, w, h, 0.14, label(st, text));
        a += w;
      }
    }
  };
  const pole = (off, top, thick) => {
    const x = s.x + rx * off + s.tx * 0.16, z = s.z + rz * off + s.tz * 0.16; // behind the plates
    const foot = s.y >= 1.5 ? s.y + 0.8 : s.y; // on a deck: on top of the parapet, which stops the car itself
    boxes.push(x, (foot + top) / 2, z, yaw, thick, top - foot, thick, 0);
    if (s.y < 1.5) col.post(x, z, thick / 2, top, s.y);
    if (s.y < 0.3) standing.push(x, z);
  };
  if (s.panels) {
    const low = s.y + 5.6, top = low + Math.max(...s.panels.map((p) => p[1].reduce((a, r) => a + r[0], 0)));
    const [L, R] = s.legs, m = (L + R) / 2;
    for (const leg of s.legs) pole(leg, top + 0.3, 0.3);
    boxes.push(s.x + rx * m + s.tx * 0.16, top + 0.15, s.z + rz * m + s.tz * 0.16, yaw, R - L, 0.3, 0.16, 0);
    for (const [off, rows] of s.panels) stack(rows, off, top - rows.reduce((a, r) => a + r[0], 0));
  } else {
    pole(0, s.y + 2.2 + s.rows.reduce((a, r) => a + r[0], 0), 0.16);
    stack(s.rows, s.shift, s.y + 2.2); // up on a deck the post stands under the plates' inner end
  }
  const out = new Float32Array(list.boxes.length + boxes.length);
  out.set(list.boxes);
  out.set(boxes, list.boxes.length);
  list.boxes = out;
}

/** The (x, z, yaw) entries of list that are at least r from every (x, z) of spots. */
function farFrom(list, spots, r) {
  if (!spots.length) return list;
  const near = (i) => { for (let k = 0; k < spots.length; k += 2) if (Math.hypot(list[i] - spots[k], list[i + 1] - spots[k + 1]) < r) return true; return false; };
  return list.filter((v, i) => !near(i - i % 3));
}

function middle(ring) {
  let x = 0, z = 0;
  for (let i = 0; i < ring.length; i += 2) { x += ring[i] * 2 / ring.length; z += ring[i + 1] * 2 / ring.length; }
  return [x, z];
}

// is the middle of the ring (flat x, z) inside the polygon (outer ring, then holes)?
function inPark(poly, ring) {
  const [x, z] = middle(ring);
  let odd = false;
  for (const r of poly) for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    if ((r[i + 1] > z) !== (r[j + 1] > z) && x < (r[j] - r[i]) * (z - r[i + 1]) / (r[j + 1] - r[i + 1]) + r[i]) odd = !odd;
  }
  return odd;
}

// ground a landmark took, or an airfield: no tree, bench, can or lamp of the map's own
const felled = (x, z) => cleared(x, z) || treeless(x, z);

/** Everything one tile needs. lod 0: full detail with collision; lod 1: shell only. Positions are relative to (ox, oz).
 * spots: flat x, z of station stairs and subway entrances (they get a trash can).
 * bare: without road signs, cans and benches, for the tiles the first frame waits for; asked for again later.
 * avoid: flat x, z of spots already taken (bus shelters and their signs).
 * places: the businesses of the tile's region, or null. */
export function tileJob(regions, tx, tz, lod, spots = [], bare = false, avoid = [], places = null) {
  const { city, names, edgeName } = context(regions, tx, tz);
  const t = city.tiles[4];
  const ox = t.x0, oz = t.z0;
  const shops = decodeShops(places, t, lod); // baked by tools/bake_shops.mjs
  if (shops) {
    if (shops.edits.length) t.buildings = editBuildings(t.buildings, shops.edits);
    // no business on an airfield or in a terminal: they are drawn as the airport's own (airports.js)
    const added = shops.added.filter((b) => !treeless(...middle(b.ring)));
    if (added.length) t.buildings = t.buildings.concat(added);
    t.site = shops.site.filter((q) => !treeless(...(q.quad ? q.quad[0] : q.lot ?? [q.x, q.z])));
    t.hsigns = shops.hsigns;
  }
  // what a hand-built landmark stands on is its own (src/sites.js)
  t.buildings = t.buildings.filter((b) => !clearedRing(b.ring));
  // one rule for parks and landmarks: what stands in a park, a cemetery or a golf course (zone kinds 3 to 5,
  // tools/parks.py) or on a landmark's grounds (sites.js) has no shop windows
  const parks = (t.zones ?? []).filter(([kind]) => kind >= 3).map(([, p]) => p);
  t.buildings = t.buildings.map((b) => (parks.some((p) => inPark(p, b.ring)) || onGrounds(...middle(b.ring)) ? { ...b, ward: true } : b));
  if (t.trees.some((v, i) => !(i & 1) && felled(v, t.trees[i + 1]))) t.trees = t.trees.filter((v, i) => !felled(t.trees[i & ~1], t.trees[i | 1]));
  if (lod > 0) return { tx, tz, lod, ox, oz, mesh: meshTile(t, city, { simple: true, ox, oz }).mesh };
  const roads = prepareRoads(city, t); // only for full detail: a distant tile draws no markings, signals or signs
  const own = (x, z) => x >= t.x0 && x < t.x1 && z >= t.z0 && z < t.z1;
  const msg = { tx, tz, lod, ox, oz, bare, shops: shops && { items: shops.items, labels: shops.labels, drives: shops.drives } };
  const posts = [];
  for (let i = 0; i < roads.posts.length; i += 4) {
    if (!own(roads.posts[i], roads.posts[i + 1])) continue;
    posts.push(roads.posts[i], roads.posts[i + 1], roads.posts[i + 2], roads.offsets[roads.posts[i + 3]]);
  }
  msg.posts = Float32Array.from(posts);
  // the height each signal pole stands on
  const postY = [];
  for (let i = 0; i < roads.posts.length; i += 4) if (own(roads.posts[i], roads.posts[i + 1])) { const y = city.graph.ny?.[roads.posts[i + 3]] ?? 0; postY.push(y > 0.3 ? y : 0); }
  msg.postY = Float32Array.from(postY);
  msg.crossings = roads.crossings.filter((c) => c.ti === 4)
    .map((c) => ({ x: c.cx, z: c.cz, dx: c.dx, dz: c.dz, D: c.D, lo: c.lo, hi: c.hi, stops: c.stops }));
  msg.signs = names.length ? streetSigns(city, roads, names, edgeName, own) : null;
  // the ground furniture goes into the collision with the buildings
  const furnish = (col, poles) => {
    const standing = [...avoid, ...poles.flat(), ...(shops?.keep ?? [])];
    for (let i = 0; i < roads.posts.length; i += 4) standing.push(roads.posts[i], roads.posts[i + 1]);
    // posts of the street name signs: thin, tall boxes standing on the pavement
    const named = msg.signs?.boxes ?? [];
    for (let o = 0; o < named.length; o += 8) if (named[o + 5] > 3 && named[o + 4] < 0.2) standing.push(named[o], named[o + 2]);
    const road = bare ? { cards: new Float32Array(0), posts: [] } : roadSigns(t, city, roads, names, edgeName, own, standing);
    msg.road = road.cards;
    // their posts are grey boxes like the other sign posts
    const list = msg.signs ??= { labels: [{ text: '', bg: '#3a3f44', w: 16, h: 16 }], boxes: new Float32Array(0), report: [] };
    if (road.posts.length) {
      const boxes = new Float32Array(list.boxes.length + road.posts.length / 3 * 8);
      boxes.set(list.boxes);
      for (let i = 0, o = list.boxes.length; i < road.posts.length; i += 3, o += 8) {
        const [x, z, h] = road.posts.slice(i, i + 3);
        const base = road.bases[i / 3];
        boxes.set([x, base + h / 2, z, 0, 0.07, h, 0.07, 0], o);
        if (!base) standing.push(x, z);
      }
      list.boxes = boxes;
    }
    for (const s of shops?.exits ?? []) if (!bare) exitBoards(list, col, standing, s);
    for (const s of shops?.ways ?? []) if (!bare) waySign(list, col, standing, s);
    const at = [];
    for (let i = 0; i < standing.length; i += 2) at.push([standing[i], standing[i + 1]]);
    const props = placeProps(t, city, roads, at, bare ? null : spots);
    // nothing of the street's on a landmark's ground
    const outside = (list, stride) => (list.some((v, i) => !(i % stride) && felled(v, list[i + 1])) ? list.filter((v, i) => !felled(list[i - i % stride], list[i - i % stride + 1])) : list);
    // and no tree where a driver looks for an expressway sign
    const lines = sightsNear(places, t.x0, t.z0);
    let trees = outside(props.trees, 4);
    if (lines.length) {
      const all = trees.length;
      trees = trees.filter((_, i) => !hides(lines, trees[i - i % 4], trees[i - i % 4 + 1], trees[i - i % 4 + 2]));
      msg.hidden = (all - trees.length) / 4;
    }
    const lamps = outside(props.lamps, 3), placed = outside(props.cans, 3), benches = farFrom(outside(props.benches, 3), avoid, 6); // no loose bench beside a bus shelter
    // under and beside raised roads the map's ground is all pavement: no can may stand in a lane there
    const D = deckModel(city), cans = !D ? placed : Float32Array.from(placed).filter((_, i) => !D.inLane(null, placed[i - i % 3], placed[i - i % 3 + 1], 1.1, (h) => h < 0.5));
    Object.assign(msg, { trees, lamps, cans, benches });
    msg.deckLamps = Float32Array.from(deckLamps(t, city));
    if (msg.deckLamps.some((v, i) => !(i % 4) && treeless(v, msg.deckLamps[i + 1]))) msg.deckLamps = msg.deckLamps.filter((v, i) => !treeless(msg.deckLamps[i - i % 4], msg.deckLamps[i - i % 4 + 1]));
    for (let i = 0; i < msg.deckLamps.length; i += 4) col.post(msg.deckLamps[i], msg.deckLamps[i + 1], 0.1, msg.deckLamps[i + 3] + 6.2, msg.deckLamps[i + 3]);
    for (let i = 0; i < trees.length; i += 4) col.post(trees[i], trees[i + 1], Math.min(0.38, 0.17 * trees[i + 2]), 2.6 * trees[i + 2]);
    for (let i = 0; i < lamps.length; i += 3) col.post(lamps[i], lamps[i + 1], 0.1, 6.2);
    for (let i = 0; i < msg.posts.length; i += 4) col.post(msg.posts[i], msg.posts[i + 1], 0.1, msg.postY[i / 4] + 4.4, msg.postY[i / 4]);
    for (let i = 0; i < cans.length; i += 3) col.post(cans[i], cans[i + 1], 0.22, 1.1);
    for (let i = 0; i < benches.length; i += 3) {
      const x = benches[i], z = benches[i + 1], c = Math.cos(benches[i + 2]), s = Math.sin(benches[i + 2]);
      // seat and back, low enough to jump
      const P = (a, b) => [x + c * a + s * b, z - s * a + c * b];
      const q = [P(-0.9, -0.22), P(0.9, -0.22), P(0.9, 0.28), P(-0.9, 0.28)];
      q.forEach((p, k) => col.wall(...p, ...q[(k + 1) % 4], 0, 0.6));
    }
    // no sign on an airfield or in a terminal: cards and boxes are x, ., z, ...
    const off = (a, n) => (a.some((v, i) => !(i % n) && treeless(v, a[i + 2])) ? a.filter((v, i) => !treeless(a[i - i % n], a[i - i % n + 2])) : a);
    list.boxes = off(list.boxes, 8);
    msg.road = off(msg.road, 7);
    if (msg.shops) msg.shops.items = off(msg.shops.items, 8);
    const boxes = list.boxes;
    for (let o = 0; o < boxes.length; o += 8) if (boxes[o + 5] > 2 && boxes[o + 4] < 0.2) col.post(boxes[o], boxes[o + 2], 0.05, boxes[o + 1] + boxes[o + 5] / 2, boxes[o + 1] - boxes[o + 5] / 2);
  };
  const { mesh, col } = meshTile(t, city, { ox, oz, furnish, bare });
  msg.mesh = mesh;
  msg.col = col;
  msg.marks = meshMarks(city, roads, 4, ox, oz);
  return msg;
}

/** The graph piece of one region, packed for transfer, with its index for streetAt. */
export function regionJob(region) {
  const nodes = region.nx.length, count = region.edges.length;
  const nx = Float32Array.from(region.nx), nz = Float32Array.from(region.nz), sig = Uint8Array.from(region.sig);
  const ny = Float32Array.from(region.ny);
  const roads = prepareRoads({
    NX: 1, NZ: 1, TILE: REGION, X0: region.rx * REGION, Z0: region.rz * REGION, lLines: [],
    tiles: [{ layers: [[], [], [], [], [], []], buildings: [] }], graph: { nx, nz, sig, edges: region.edges.map((e) => (under(e) ? null : e)) },
  });
  // an intersection is named after where it is, so it keeps its id wherever it is computed
  const ids = roads.clusters.map((c) => (Math.round(c.cx / 4) + 8192) * 16384 + Math.round(c.cz / 4) + 8192);
  const owner = Int32Array.from({ length: nodes }, (_, i) => (roads.owner[i] < 0 ? -1 : ids[roads.owner[i]]));
  const info = new Float32Array(count * 6); // a, b, cls, oneway, w, len
  const start = new Uint32Array(count + 1);
  const lanes = Uint8Array.from(region.edges, (e) => e.lanes);
  region.edges.forEach((e, k) => {
    info.set([e.a, e.b, e.cls, e.oneway, e.w, e.len], k * 6);
    start[k + 1] = start[k] + e.pts.length;
  });
  const pts = new Float32Array(start[count]);
  // edge k's lv is lv.subarray(lvStart[k], lvStart[k + 1]), empty on the ground
  const lvStart = new Uint32Array(count + 1);
  region.edges.forEach((e, k) => { lvStart[k + 1] = lvStart[k] + (e.lv?.length ?? 0); });
  const lv = new Float32Array(lvStart[count]);
  region.edges.forEach((e, k) => { if (e.lv) lv.set(e.lv, lvStart[k]); });
  const names = [], nameIds = new Map(), edgeName = new Int16Array(count).fill(-1);
  region.edges.forEach((e, k) => {
    pts.set(e.pts, start[k]);
    if (!e.name) return;
    let id = nameIds.get(e.name);
    if (id === undefined) { nameIds.set(e.name, id = names.length); names.push(e.name); }
    edgeName[k] = id;
  });
  return {
    rx: region.rx, rz: region.rz, nx, nz, ny, sig, lv, lvStart, offset: roads.offsets, owner, info, lanes, start, pts, names, edgeName,
    streets: streetGrid(region.edges, edgeName), lLines: region.lLines,
  };
}

// named road segments in 32 m cells (segment: ax, az, bx, bz, half width, name)
function streetGrid(edges, edgeName) {
  const CELL = 32, REACH = 20;
  const segs = [];
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  edges.forEach((e, k) => {
    if (edgeName[k] < 0) return;
    const p = e.pts;
    for (let i = 0; i + 3 < p.length; i += 2) {
      segs.push(p[i], p[i + 1], p[i + 2], p[i + 3], e.w / 2, edgeName[k]);
      x0 = Math.min(x0, p[i], p[i + 2]); x1 = Math.max(x1, p[i], p[i + 2]);
      z0 = Math.min(z0, p[i + 1], p[i + 3]); z1 = Math.max(z1, p[i + 1], p[i + 3]);
    }
  });
  if (!segs.length) return null;
  x0 -= REACH; z0 -= REACH; x1 += REACH; z1 += REACH;
  const nx = Math.ceil((x1 - x0) / CELL), nz = Math.ceil((z1 - z0) / CELL);
  const lists = Array.from({ length: nx * nz }, () => []);
  const clamp = (v, n) => Math.min(n - 1, Math.max(0, Math.floor(v / CELL)));
  for (let s = 0; s * 6 < segs.length; s++) {
    const [ax, az, bx, bz] = segs.slice(s * 6, s * 6 + 4);
    for (let z = clamp(Math.min(az, bz) - REACH - z0, nz); z <= clamp(Math.max(az, bz) + REACH - z0, nz); z++) {
      for (let x = clamp(Math.min(ax, bx) - REACH - x0, nx); x <= clamp(Math.max(ax, bx) + REACH - x0, nx); x++) lists[z * nx + x].push(s);
    }
  }
  const start = new Uint32Array(nx * nz + 1);
  for (let c = 0; c < nx * nz; c++) start[c + 1] = start[c] + lists[c].length;
  const items = new Uint32Array(start[nx * nz]);
  for (let c = 0; c < nx * nz; c++) items.set(lists[c], start[c]);
  return { x0, z0, cell: CELL, nx, nz, reach: REACH, start, items, segs: Float32Array.from(segs) };
}

// ---------------------------------------------------------------- far layer
/** public/city/far.json (tools/far.py): land, parks, major roads, rail and tall buildings in absolute coordinates. */
export function decodeFar(buffer, unit) {
  const s = new Int16Array(buffer), u = new Uint16Array(buffer);
  let i = 0;
  const n = () => u[i++];
  const path = () => {
    const c = n(), a = new Float32Array(c * 2);
    let x = 0, z = 0;
    for (let j = 0; j < c; j++) { x += s[i++]; z += s[i++]; a[j * 2] = x * unit; a[j * 2 + 1] = z * unit; }
    return a;
  };
  const list = (f) => Array.from({ length: n() }, f);
  const poly = () => list(path);
  const line = () => ({ cls: n(), pts: path() });
  const farLand = list(poly), parks = list(poly), roads = list(line), rails = list(line);
  const farBuildings = list(() => {
    const h = s[i++] * 0.4, a = n(), b = n();
    return { lo: 0, hi: h, apex: 0, r: a >> 8, g: a & 255, b: b >> 8, style: b & 255, ring: path() };
  });
  if (i !== u.length) throw new Error(`far.json: read ${i} of ${u.length} words`);
  return { farLand, parks, roads, rails, farBuildings };
}

/** Whole-city coarse layer in 8 km chunks. home: the tile of each vertex's building (it hides while that tile is loaded). */
export function farJob(data) {
  const chunks = new Map();
  const at = (ring) => {
    const [x, z] = centre(ring);
    const cx = Math.floor(x / 8192), cz = Math.floor(z / 8192), key = `${cx}_${cz}`;
    let c = chunks.get(key);
    if (!c) chunks.set(key, c = { ox: cx * 8192, oz: cz * 8192, farLand: [], parks: [], roads: [], rails: [], farBuildings: [] });
    return c;
  };
  for (const p of data.farLand) at(p[0]).farLand.push(p);
  for (const p of data.parks || []) at(p[0]).parks.push(p);
  for (const l of data.roads || []) at(l.pts).roads.push(l);
  for (const l of data.rails || []) at(l.pts).rails.push(l);
  for (const b of data.farBuildings) at(b.ring).farBuildings.push(b);
  return [...chunks.values()].map((c) => ({ ox: c.ox, oz: c.oz, mesh: meshFar(c, c.ox, c.oz) }));
}
