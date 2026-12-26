"""Short underpasses: a road that the data takes through a tunnel under another road is carried there as a dip with
retaining walls (src/dips.js), instead of stopping dead on both sides. Runs after tools/levels.py; running it again
changes nothing.

    python3 tools/dips.py [--city public/city]

For each entry of DIPS: the missing graph edge is added between the two road ends, the chain of road on both sides is
ramped down at RAMP to DEPTH under it, and the ground (and its trees) is cut away where the ramps are open to the sky.
Where the other road crosses, the ground stays: it is the roof."""
import os, sys, math
import numpy as np, shapely
from shapely import ops
from shapely.geometry import LineString, Point, Polygon, box
from common import *
import levels

DEPTH, SLAB, RAMP, SIDE = 4.9, 0.6, 0.068, 0.5   # floor below the ground, roof thickness, slope, wall off the lane edge
# name: the road through, as points from the end it is driven from (the two outer ones are the road ends already drawn),
# and the point each ramp must at least leave level
DIPS = {
    "Oak Street: the ramp to northbound Lake Shore Drive under the Drive":
        [(189.0, -1435.0), (192.7, -1455.7), (194.4, -1472.1), (194.5, -1497.3), (194.6, -1508.7)],
}

# Short gaps with nothing to dip under: the road is drawn through at street level, as the converter does for short
# tunnels elsewhere (and as the other carriageway of S Central Ave already is).
LINKS = {
    "Mount Prospect Rd at O'Hare, west half": [(-24965.5, -12171.6), (-24900.2, -12150.3)],
    "Mount Prospect Rd at O'Hare, east half": [(-24896.1, -12160.2), (-24961.1, -12181.9)],
    "E Lower North Water St": [(609.4, -56.3), (591.5, -58.6)],
    "S Central Ave, northbound": [(-11453.1, 2338.8), (-11457.9, 2163.9), (-11461.4, 2039.2)],
}


# Repairs from tools/audit_roads.py (points are graph nodes).
# one-way streets that the data has running into, or out of, the same point from both sides: open both ways
TWO_WAY = [(-15891.1, -4115.4), (-14971.0, 2617.5), (933.4, 10440.9)]
# 6 m of road left over beside the road it branches from: (its two ends)
LEFT_OVER = [((-8339.1, 15605.7), (-8343.9, 15602.8)), ((2357.5, 8005.8), (2363.3, 8005.8))]
# roads that meet at different heights: they all meet at this one
STEPS = {(-1823.4, -11.1): 1.9, (-2154.2, 1472.5): 3.1, (994.8, -310.7): 4.7}
BLEND = 0.06   # slope on which a road takes up such a difference


def open_both_ways(city, p):
    R = Region(city, p)
    for k, e in enumerate(R.edges):
        if e['o'] and min(math.dist(e['pts'][0], p), math.dist(e['pts'][-1], p)) < 0.6:
            e['o'] = 0; R.flags[k] = 0
    R.write()


def drop(city, a, b):
    R = Region(city, a)
    gone = [k for k, e in enumerate(R.edges) if math.dist(e['pts'][0], a) < 0.6 and math.dist(e['pts'][-1], b) < 0.6
            or math.dist(e['pts'][0], b) < 0.6 and math.dist(e['pts'][-1], a) < 0.6]
    if not gone: return
    heights = R.profiles()
    assert gone[0] not in heights
    heights = {k - (k > gone[0]): v for k, v in heights.items()}
    R.dropped = gone[:1]
    R.write(R.height_words(heights))


def meet(city, p, y):
    # the roads of one node may be filed in neighbouring regions
    around = {(int((p[0] + dx) // REGION), int((p[1] + dz) // REGION)) for dx in (-300, 300) for dz in (-300, 300)}
    for rx, rz in sorted(around):
        if os.path.exists(f'{city}/r_{rx}_{rz}.json'): meet_in(city, (rx, rz), p, y)


def meet_in(city, region, p, y):
    R = Region(city, ((region[0] + 0.5) * REGION, (region[1] + 0.5) * REGION))
    heights = R.profiles()
    for k, e in enumerate(R.edges):
        for end in (0, -1):
            if math.dist(e['pts'][end], p) >= 0.6: continue
            L = e['len']
            prof = heights.get(k, [(0.0, 0.0), (L, 0.0)])
            have = prof[end][1]
            if abs(have - y) < 0.05: continue
            reach = min(L, abs(y - have) / BLEND)
            s0 = [v for v, _ in prof]; h0 = [h for _, h in prof]
            far = (lambda v: v) if end == 0 else (lambda v: L - v)
            marks = sorted(set(s0) | {round(far(reach), 1)})
            heights[k] = [(v, float(np.interp(v, s0, h0)) + (y - have) * max(0.0, 1 - far(v) / reach)) for v in marks]
    R.write(R.height_words(heights))


class Region:
    """A region file opened for adding roads and cutting or paving its ground."""
    def __init__(self, city, p):
        self.rx, self.rz = int(p[0] // REGION), int(p[1] // REGION)
        self.path = f'{city}/r_{self.rx}_{self.rz}.json'
        self.s, self.meta = levels.read_words(self.path)
        self.tiles, _, raw, _, self.heights_at = levels.walk(self.s)
        self.origin = np.array((self.rx * REGION, self.rz * REGION), float)
        self.edges = [dict(a=a, b=b, cls=c, o=o, w=w, pts=q / 10 + self.origin) for a, b, c, o, w, q in raw]
        for e in self.edges: e['len'] = float(np.hypot(*np.diff(e['pts'], axis=0).T).sum())
        # the street names go by the edge's number, so they move with the edges
        of = self.meta.get('edges', [])
        for k, e in enumerate(self.edges):
            e['name'] = self.meta['names'][of[k]] if k < len(of) and of[k] >= 0 else None
        u = self.u = self.s.view('<u2')
        i = self.tiles[-1]['trees'][0][1]; self.ne_at = i + 1 + 3 * int(u[i]); j = self.ne_at + 1
        self.spans, self.flags, self.dropped, self.names_added = [], {}, [], []
        for _ in range(int(u[self.ne_at])):
            a = j; j += 5; j += 1 + 2 * int(u[j]); self.spans.append((a, j))
        self.edges_end, self.added, self.swaps = j, [], []
        self.nn_at, self.nn, self.nodes = i, int(u[i]), []

    def profiles(self):
        """edge -> [(metres along, height)] of the raised and sunk ones."""
        u, j, out = self.u, self.heights_at, {}
        for _ in range(int(u[j]) if j < len(u) else 0):
            if j == self.heights_at: j += 1
            k, n = int(u[j]), int(u[j + 1]); v = self.s[j + 2:j + 2 + 2 * n].astype(float).reshape(n, 2); j += 2 + 2 * n
            out[k] = list(zip((np.cumsum(v[:, 0]) / 10).tolist(), (v[:, 1] / 10).tolist()))
        return out

    def height_words(self, profiles):
        out = [len(profiles)]
        for k in sorted(profiles):
            out += [k, len(profiles[k])]
            last = 0
            for v, h in profiles[k]:
                q = round(v * 10); out += [q - last, round(h * 10)]; last = q
        return out

    def add_node(self, p):
        self.nodes += [int(v) for v in levels_writer(self.rx, self.rz).q(p)] + [0]
        return self.nn + len(self.nodes) // 3 - 1

    def has(self, a, b):
        return next((k for k, e in enumerate(self.edges) if {True} == {math.dist(e['pts'][0], a) < 4 or math.dist(e['pts'][-1], a) < 4,
                     math.dist(e['pts'][0], b) < 4 or math.dist(e['pts'][-1], b) < 4}), None)

    def add_edge(self, a, b, like, pts):
        W = levels_writer(self.rx, self.rz)
        W.put(a, b, like['cls'], like['o'], round(like['w'] * 10)); W.path([W.q(p) for p in pts])
        self.added += W.out
        self.names_added.append(like.get('name'))
        self.edges.append(dict(a=a, b=b, cls=like['cls'], o=like['o'], w=like['w'], pts=pts, name=like.get('name'),
                               len=float(np.hypot(*np.diff(pts, axis=0).T).sum())))

    def unstripe(self, road):
        """Parking lots lose the road: their stall lines would be painted across it."""
        u, i = self.u, self.edges_end
        def n():
            nonlocal i; v = int(u[i]); i += 1; return v
        def ring():
            nonlocal i
            c = n(); a = np.cumsum(self.s[i:i + 2 * c].reshape(c, 2).astype(np.int64), 0); i += 2 * c; return a
        ring()
        for _ in range(n()): ring()
        for _ in range(n()):
            for _ in range(n()): ring()
        for _ in range(n()): i += 3; ring()
        for t in range(16):
            a, W, count, changed = i, levels_writer(self.rx, self.rz), 0, False
            for _ in range(n()):
                angle = n(); rings = [ring() for _ in range(n())]
                pg = shapely.make_valid(Polygon(rings[0] / 10 + self.origin, [r / 10 + self.origin for r in rings[1:]]))
                parts = None if pg.intersection(road).area < 0.5 else [q for q in polys(pg.difference(road)) if q.area >= 0.5]
                for q in ([None] if parts is None else parts):
                    W.out.append(angle)
                    if q is None:
                        W.out.append(len(rings))
                        for r in rings: W.path([(int(v[0]), int(v[1])) for v in r])
                    else: W.poly(q)
                    count += 1
                changed |= parts is not None
            if changed: self.swaps.append((a, i, [count] + W.out))

    def reground(self, t, layer, change):
        """change(polygon) -> the parts that replace it, or None to keep it; change(None) -> polygons to add."""
        a, b, ps = self.tiles[t]['layers'][layer]
        W, count, changed = levels_writer(self.rx, self.rz), 0, False
        for rings in ps:
            parts = change(shapely.make_valid(Polygon(rings[0] / 10 + self.origin, [r / 10 + self.origin for r in rings[1:]])))
            if parts is None:
                W.out.append(len(rings))
                for r in rings: W.path([(int(v[0]), int(v[1])) for v in r])
                count += 1; continue
            changed = True
            for part in parts: W.poly(part); count += 1
        for part in change(None) or []: W.poly(part); count += 1; changed = True
        if changed: self.swaps.append((a, b, [count] + W.out))

    def write(self, height_words=None):
        words, heights_at = self.s.tolist(), self.heights_at
        order = sorted(self.swaps, key=lambda w: (w[0], w[1]), reverse=True)
        for a, b, new in order:   # what lies after the graph (parking lots) first: adding roads moves it
            if a >= self.edges_end: words[a:b] = new; heights_at += len(new) - (b - a)
        heights = height_words if height_words is not None else words[heights_at:]
        kept = []
        for k, (a, b) in enumerate(self.spans):
            if k in self.dropped: continue
            record = words[a:b]
            if k in self.flags: record[3] = self.flags[k]
            kept += record
        out = words[:self.ne_at] + [len(self.edges) - len(self.dropped)] + kept + self.added + words[self.edges_end:heights_at] + heights
        out[self.ne_at:self.ne_at] = self.nodes
        out[self.nn_at] = self.nn + len(self.nodes) // 3
        for a, b, new in order:
            if a < self.edges_end: out[a:b] = new
        if 'edges' in self.meta:
            names = self.meta['names']
            for name in self.names_added:
                if name is not None and name not in names: names.append(name)
            of = self.meta['edges'] + [-1] * (len(self.spans) - len(self.meta['edges']))
            self.meta = dict(self.meta, edges=[v for k, v in enumerate(of[:len(self.spans)]) if k not in self.dropped]
                                        + [-1 if name is None else names.index(name) for name in self.names_added])
        data = (np.array(out, np.int64) & 0xFFFF).astype('<u2').tobytes()
        if data != self.s.tobytes(): save(self.path, data, self.meta)


def link(city, name, gap):
    R = Region(city, gap[0])
    if R.has(gap[0], gap[-1]) is not None or any(math.dist(e['pts'][k], gap[0]) < 4 and math.dist(e['pts'][-1 - k], gap[-1]) < 4
                                                 for e in R.edges for k in (0, -1)): return
    ends = []
    for p in (gap[0], gap[-1]):
        here = (int(p[0] // REGION), int(p[1] // REGION)) == (R.rx, R.rz)
        other = R if here else Region(city, p)   # a road may end in the next region: nodes meet by their coordinates
        hit = [(min(math.dist(e['pts'][0], p), math.dist(e['pts'][-1], p)), k) for k, e in enumerate(other.edges)]
        d, k = min(hit); assert d < 4, (name, p, d)
        e = other.edges[k]; first = math.dist(e['pts'][0], p) <= math.dist(e['pts'][-1], p)
        at = e['pts'][0 if first else -1]
        ends.append((e, first, (e['a'] if first else e['b']) if here else R.add_node(at), at))
    (e0, first0, n0, p0), (e1, first1, n1, p1) = ends
    pts = np.array([p0, *gap[1:-1], p1], float)
    if e0['o'] and first0: pts, n0, n1 = pts[::-1], n1, n0   # one-way, and it leaves from here: it is driven the other way
    R.add_edge(n0, n1, e0, pts)
    line = LineString(pts)
    road = line.buffer(e0['w'] / 2, cap_style='round', quad_segs=2)
    built = 0
    for t in range(len(R.tiles)):
        x, z = R.origin + (t % 4 * TILE, t // 4 * TILE)
        cell = box(x, z, x + TILE, z + TILE); here = road.intersection(cell)
        if here.area < 0.3: continue
        R.reground(t, 0, lambda pg: polys(here) if pg is None else None)
        for layer in range(1, 6):
            R.reground(t, layer, lambda pg: None if pg is None or pg.intersection(here).area < 0.5 else [q for q in polys(pg.difference(here)) if q.area >= 0.3])
        for head, ring in R.tiles[t]['buildings'][1]:
            if len(ring) > 2 and head[0] < 30 and shapely.make_valid(Polygon(ring / 10 + R.origin)).intersection(road).area > 2: built += 1
    R.unstripe(line.buffer(e0['w'] / 2 - 0.05, cap_style='round', quad_segs=2))
    R.write()
    print(f'{name}: {line.length:.0f} m drawn at street level' + (f', {built} buildings stand on it' if built else ''))


def find_edge(edges, p, end):
    """The one edge whose end (0 first, 1 last point) lies at p."""
    hit = [k for k, e in enumerate(edges) if math.dist(e['pts'][-end], p) < 0.6]
    assert len(hit) == 1, (p, end, hit)
    return hit[0]


def continue_from(edges, k, end, need, taken):
    """Edges met going out from end `end` of edge k, until `need` metres: [(edge, whether walked from its first point)]."""
    chain, have = [], 0.0
    fwd = end == 1   # walking away from the gap starts at the edge's end that touches it
    while True:
        chain.append((k, fwd)); taken.add(k)
        e = edges[k]; have += e['len']
        if have >= need + 1: return chain
        far = e['pts'][0] if fwd else e['pts'][-1]
        nxt = [(j, math.dist(f['pts'][-1], far) < 0.6) for j, f in enumerate(edges)
               if j not in taken and (math.dist(f['pts'][-1], far) < 0.6 or math.dist(f['pts'][0], far) < 0.6)]
        assert len(nxt) == 1, ("a junction or an end on the ramp", tuple(far), [j for j, _ in nxt], have)
        k, fwd = nxt[0][0], nxt[0][1]   # walked backwards in point order when we reach its last point


def apply(city, name, gap):
    R = Region(city, gap[0])
    s, u, edges, tiles, origin, rx, rz, heights_at = R.s, R.u, R.edges, R.tiles, R.origin, R.rx, R.rz, R.heights_at
    present = [k for k, e in enumerate(edges) if math.dist(e['pts'][0], gap[0]) < 0.6 and math.dist(e['pts'][-1], gap[-1]) < 0.6]
    if present: mid = present[0]
    else:
        eb, ea = edges[find_edge(edges, gap[0], 1)], edges[find_edge(edges, gap[-1], 0)]
        mid = len(edges)
        pts = np.array(gap, float); pts[0], pts[-1] = eb['pts'][-1], ea['pts'][0]
        R.add_edge(eb['b'], ea['a'], eb, pts)
    m = edges[mid]
    hw = m['w'] / 2 + SIDE
    ramp = DEPTH / RAMP
    taken = {mid}
    rest = [e if k != mid else dict(e, pts=e['pts'] * 0 + 1e9) for k, e in enumerate(edges)]
    up = continue_from(edges, find_edge(rest, m['pts'][0], 1), 1, ramp, taken)
    down = continue_from(edges, find_edge(rest, m['pts'][-1], 0), 0, ramp, taken)
    # the chain in driving order: (edge, forward, offset of its start along the chain)
    seq, off, pts = [], 0.0, []
    for k, forward in list(reversed(up)) + [(mid, True)] + [(k, not f) for k, f in down]:
        p = edges[k]['pts'] if forward else edges[k]['pts'][::-1]
        seq.append((k, forward, off)); off += edges[k]['len']
        pts.extend(p if not pts else p[1:])
    line = LineString(pts)
    g0 = next(o for k, f, o in seq if k == mid); g1 = g0 + m['len']

    # the roof: wherever a road that is not the dipped one lies across the trench, near the gap
    others = [LineString(e['pts']).buffer(e['w'] / 2 + 0.6, quad_segs=2) for k, e in enumerate(edges) if k not in taken]
    roof = shapely.union_all(others)
    c0, c1 = g0, g1
    for x in np.arange(g0 - 30, g1 + 30, 0.5):
        a, b = line.interpolate(x), line.interpolate(x + 0.5)
        dx, dz = b.x - a.x, b.y - a.y; l = math.hypot(dx, dz) or 1
        cross = LineString([(a.x - dz / l * hw, a.y + dx / l * hw), (a.x + dz / l * hw, a.y - dx / l * hw)])
        if cross.intersects(roof): c0, c1 = min(c0, x - 0.5), max(c1, x + 0.5)
    assert c0 - ramp > 0 and c1 + ramp < line.length, (name, c0, c1, line.length)

    depth = lambda x: max(0.0, DEPTH - RAMP * max(0.0, c0 - x, x - c1))
    marks = [c0 - ramp, c0, c1, c1 + ramp]
    profiles = {}
    for k, forward, o in seq:
        L = edges[k]['len']
        at = sorted({0.0, L} | {(x - o) if forward else (o + L - x) for x in marks if o + 0.3 < x < o + L - 0.3})
        profiles[k] = [(v, -depth(o + v if forward else o + L - v)) for v in at]

    # heights: keep the other edges' and replace these
    j = heights_at; old = {}
    count = int(u[j]); j += 1
    for _ in range(count):
        k, n = int(u[j]), int(u[j + 1]); old[k] = [int(u[j])] + [n] + s[j + 2:j + 2 + 2 * n].tolist(); j += 2 + 2 * n
    assert j == len(s)
    for k, p in profiles.items():
        if all(y == 0 for _, y in p): continue
        assert k == mid or k not in old or min(s2 for s2 in old[k][3::2]) <= 0, ("the ramp is already raised", k)
        words, last = [k, len(p)], 0
        for v, y in p:
            q = round(v * 10); words += [q - last, round(y * 10)]; last = q
        old[k] = words
    height_words = [len(old)] + [w for k in sorted(old) for w in old[k]]

    # the ground is cut where a ramp is open to the sky
    open_ = [ops.substring(line, c0 - ramp, c0), ops.substring(line, c1, c1 + ramp)]
    trench = shapely.union_all([g.buffer(hw, cap_style='flat', quad_segs=2) for g in open_])
    cut_area, felled = 0.0, 0
    def cut(pg):
        nonlocal cut_area
        over = 0 if pg is None else pg.intersection(trench.buffer(-0.15)).area
        if over < 0.05: return None
        cut_area += over
        return [q for q in polys(pg.difference(trench)) if q.area >= 0.3]
    for t, tile in enumerate(tiles):
        for layer in range(6): R.reground(t, layer, cut)
        (a, b), trees = tile['trees']
        keep = [v for v in trees if not trench.buffer(1.5).contains(Point(*(v / 10 + origin)))]
        if len(keep) != len(trees):
            felled += len(trees) - len(keep)
            R.swaps.append((a, b, [len(keep)] + [int(x) for v in keep for x in v]))
        for head, ring in tile['buildings'][1]:
            if len(ring) > 2 and shapely.make_valid(Polygon(ring / 10 + origin)).intersects(trench):
                print('  a building stands in the trench at', np.round(ring[0] / 10 + origin), 'height', head[1] / 10)
    R.write(height_words)
    print(f'{name}: roof {c1 - c0:.0f} m, ramps {ramp:.0f} m, {len(seq)} edges, {cut_area:.0f} m2 of ground cut, {felled} trees')


def levels_writer(rx, rz): return Writer(10, rx * REGION, rz * REGION)


if __name__ == '__main__':
    city = sys.argv[sys.argv.index('--city') + 1] if '--city' in sys.argv else os.path.join(os.path.dirname(__file__), '..', 'public', 'city')
    for name, gap in DIPS.items(): apply(city, name, gap)
    for name, gap in LINKS.items(): link(city, name, gap)
    for p in TWO_WAY: open_both_ways(city, p)
    for a, b in LEFT_OVER: drop(city, a, b)
    for p, y in STEPS.items(): meet(city, p, y)
