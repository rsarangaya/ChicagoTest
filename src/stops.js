// Which approaches have a stop sign, decided from the road graph alone, so the sign meshes (city.worker.js)
// and traffic agree. Pure: no three.js, no DOM; node tests can import it.
//
//   const stops = stopSigns(city.graph);   // or any graph {nx, nz, sig, edges}, edges [{a, b, cls, oneway, w, pts, len}]
//   stops.at(d)                            // d = edge * 2 + reversed, as in graph.out and traffic.js
//
// at(d) answers for a vehicle travelling d as it arrives at the far node of the edge:
//   NONE (0)    no sign: not a junction, signals, an expressway, or this is the through road
//   SIDE (1)    stop, cross traffic does not
//   ALL_WAY (2) stop, and so does every other approach (the sign carries an ALL WAY plate)
// Rules: none within 32 m of a signal; all-way where only residential streets cross (and tertiary x tertiary);
// at a residential T only the stem stops; at larger streets only the smaller side street stops.
// The answer depends only on the edges at that node, and is recomputed when graph.version changes.

export const NONE = 0, SIDE = 1, ALL_WAY = 2;
const SIGNAL_NEAR = 32, TERTIARY = 4, RESIDENTIAL = 5;

/** Unit direction pointing from the node away along edge e; end 0: the node is e.a, 1: e.b. */
export function armDir(e, end) {
  const p = e.pts, n = p.length;
  // a few metres out, so that a kink at the very corner does not turn the arm
  let i = end ? n - 4 : 2;
  const x = end ? p[n - 2] : p[0], z = end ? p[n - 1] : p[1];
  while ((end ? i > 0 : i < n - 2) && Math.hypot(p[i] - x, p[i + 1] - z) < 8) i += end ? -2 : 2;
  const dx = p[i] - x, dz = p[i + 1] - z, l = Math.hypot(dx, dz) || 1;
  return [dx / l, dz / l];
}

export function stopSigns(graph) {
  let version, built = false, cache;
  // the edges at each node as runs of one array (edge * 2 + end), rebuilt in about a millisecond when the graph changes
  let start = new Int32Array(1), list = new Int32Array(0);
  const lights = new Map(), cell = (x, z) => Math.floor(x / SIGNAL_NEAR) * 65536 + Math.floor(z / SIGNAL_NEAR);
  const index = () => {
    if (built && version === graph.version) return;
    built = true;
    version = graph.version;
    cache = new Map();
    const E = graph.edges, nodes = graph.nx.length;
    if (start.length !== nodes + 1) start = new Int32Array(nodes + 1); else start.fill(0);
    if (list.length < E.length * 2) list = new Int32Array(E.length * 4);
    for (let i = 0; i < E.length; i++) {
      const e = E[i];
      if (!e || e.a === e.b) continue;
      start[e.a]++;
      start[e.b]++;
    }
    for (let n = 1; n <= nodes; n++) start[n] += start[n - 1]; // each run's end; filling walks it back to the start
    for (let i = E.length - 1; i >= 0; i--) {
      const e = E[i];
      if (!e || e.a === e.b) continue;
      list[--start[e.b]] = i * 2 + 1;
      list[--start[e.a]] = i * 2;
    }
    lights.clear();
    for (let n = 0; n < nodes; n++) {
      if (!graph.sig[n] || start[n] === start[n + 1]) continue;
      const k = cell(graph.nx[n], graph.nz[n]), at = lights.get(k);
      if (at) at.push(n); else lights.set(k, [n]);
    }
  };
  const degree = (n) => start[n + 1] - start[n];
  const signalled = (n) => {
    const x = graph.nx[n], z = graph.nz[n];
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      for (const m of lights.get(cell(x + dx * SIGNAL_NEAR, z + dz * SIGNAL_NEAR)) || []) {
        if (Math.hypot(graph.nx[m] - x, graph.nz[m] - z) < SIGNAL_NEAR) return true;
      }
    }
    return false;
  };

  // the answers for every arm of one node: Map(edge * 2 + end -> SIDE | ALL_WAY)
  const node = (n) => {
    let out = cache.get(n);
    if (out) return out;
    cache.set(n, out = new Map());
    if (degree(n) < 3) return out;
    const at = Array.from(list.subarray(start[n], start[n + 1]), (h) => {
      const e = graph.edges[h >> 1], end = h & 1;
      return { h, e, end, cls: e.cls, dir: armDir(e, end), in: !e.oneway || end === 1 };
    });
    if (at.some((a) => a.cls === 0) || (graph.ny && Math.abs(graph.ny[n]) > 0.5) || signalled(n)) return out; // nor up on a deck or ramp
    const dot = (a, b) => a.dir[0] * b.dir[0] + a.dir[1] * b.dir[1];
    const major = Math.min(...at.map((a) => a.cls));
    // the two arms of a street that runs through
    const through = (a, among) => among.some((b) => b !== a && dot(a, b) < -0.8);
    const allWay = at.every((a) => a.cls >= RESIDENTIAL) ? at.length > 3 || at.every((a) => through(a, at))
      : major === TERTIARY && at.length > 3 && at.every((a) => a.cls === TERTIARY);
    for (const a of at) {
      if (!a.in) continue;
      // a link between the halves of one junction: no sign inside it
      if (a.e.len < 18 && degree(a.end ? a.e.a : a.e.b) >= 3) continue;
      if (allWay) { out.set(a.h, ALL_WAY); continue; }
      let side;
      if (major >= RESIDENTIAL) side = !through(a, at); // T: the stem stops
      else side = a.cls > major && !through(a, at.filter((b) => b.cls === major));
      if (side) out.set(a.h, SIDE);
    }
    return out;
  };

  return {
    at(d) {
      index();
      const e = graph.edges[d >> 1];
      if (!e || (d & 1 && e.oneway)) return NONE;
      const end = d & 1 ? 0 : 1;
      return node(end ? e.b : e.a).get((d >> 1) * 2 + end) || NONE;
    },
  };
}

// The road sign faces, in atlas order (signs.js paints them, city.worker.js places them).
export const ROAD = { stop: 0, allWay: 1, oneLeft: 2, oneRight: 3, noEntry: 4, speed: 5, hospital: 12 }; // speed takes 5..11
export const SPEEDS = [20, 25, 30, 35, 40, 45, 55]; // face = ROAD.speed + index
