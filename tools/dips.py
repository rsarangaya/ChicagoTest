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
    rx, rz = int(gap[0][0] // REGION), int(gap[0][1] // REGION)
    path = f'{city}/r_{rx}_{rz}.json'
    s, meta = levels.read_words(path)
    tiles, nodes, raw, _, heights_at = levels.walk(s)
    origin = np.array((rx * REGION, rz * REGION), float)
    edges = [dict(a=a, b=b, cls=c, o=o, w=w, pts=q / 10 + origin) for a, b, c, o, w, q in raw]
    for e in edges: e['len'] = float(np.hypot(*np.diff(e['pts'], axis=0).T).sum())

    present = [k for k, e in enumerate(edges) if math.dist(e['pts'][0], gap[0]) < 0.6 and math.dist(e['pts'][-1], gap[-1]) < 0.6]
    u = s.view('<u2')
    i = tiles[-1]['trees'][0][1]; ne_at = i + 1 + 3 * int(u[i]); j = ne_at + 1
    for _ in range(int(u[ne_at])):
        j += 5; j += 1 + 2 * int(u[j])
    edges_end = j
    added = []
    if present: mid = present[0]
    else:
        before, after = find_edge(edges, gap[0], 1), find_edge(edges, gap[-1], 0)
        eb, ea = edges[before], edges[after]
        mid = len(edges)
        pts = np.array(gap, float); pts[0], pts[-1] = eb['pts'][-1], ea['pts'][0]
        edges.append(dict(a=eb['b'], b=ea['a'], cls=eb['cls'], o=eb['o'], w=eb['w'], pts=pts,
                          len=float(np.hypot(*np.diff(pts, axis=0).T).sum())))
        W = levels_writer(rx, rz)
        W.put(eb['b'], ea['a'], eb['cls'], eb['o'], round(eb['w'] * 10)); W.path([W.q(p) for p in pts])
        added = W.out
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
    swaps, cut_area, felled = [], 0.0, 0
    for t, tile in enumerate(tiles):
        for a, b, ps in tile['layers']:
            W, count, changed = levels_writer(rx, rz), 0, False
            for rings in ps:
                pg = shapely.make_valid(Polygon(rings[0] / 10 + origin, [r / 10 + origin for r in rings[1:]]))
                over = pg.intersection(trench.buffer(-0.15)).area
                if over < 0.05:
                    W.out.append(len(rings))
                    for r in rings: W.path([(int(v[0]), int(v[1])) for v in r])
                    count += 1; continue
                changed = True; cut_area += over
                for part in polys(pg.difference(trench)):
                    if part.area >= 0.3: W.poly(part); count += 1
            if changed: swaps.append((a, b, [count] + W.out))
        (a, b), trees = tile['trees']
        keep = [v for v in trees if not trench.buffer(1.5).contains(Point(*(v / 10 + origin)))]
        if len(keep) != len(trees):
            felled += len(trees) - len(keep)
            swaps.append((a, b, [len(keep)] + [int(x) for v in keep for x in v]))
        for head, ring in tile['buildings'][1]:
            if len(ring) > 2 and shapely.make_valid(Polygon(ring / 10 + origin)).intersects(trench):
                print('  a building stands in the trench at', np.round(ring[0] / 10 + origin), 'height', head[1] / 10)

    words = s.tolist()
    out = words[:edges_end] + added + words[edges_end:heights_at] + height_words
    if added: out[ne_at] = len(edges)
    for a, b, new in sorted(swaps, key=lambda w: (w[0], w[1]), reverse=True):
        out[a:b] = new
    data = (np.array(out, np.int64) & 0xFFFF).astype('<u2').tobytes()
    if data != s.tobytes(): save(path, data, meta)
    print(f'{name}: roof {c1 - c0:.0f} m, ramps {ramp:.0f} m, {len(seq)} edges, {cut_area:.0f} m2 of ground cut, {felled} trees')


def levels_writer(rx, rz): return Writer(10, rx * REGION, rz * REGION)


if __name__ == '__main__':
    city = sys.argv[sys.argv.index('--city') + 1] if '--city' in sys.argv else os.path.join(os.path.dirname(__file__), '..', 'public', 'city')
    for name, gap in DIPS.items(): apply(city, name, gap)
