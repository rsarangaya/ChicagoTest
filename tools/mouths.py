"""Road ends where the data goes on into a tunnel or under a building that the game does not draw (the lower streets
downtown, the service tunnels of McCormick Place, long tunnels). Each is treated by what is there:

  A  the road runs into a building or wall: a mouth flush in that face;
  B  the street goes on, or the ground is open: the road is sunk into a ramp (src/dips.js draws it) with a dark closed
     mouth at its low end, under the street's own surface;
  C  a tag under 25 m, or no room for a ramp: the piece is taken up and the ground closes over it;
  K  two pieces kept that the streets round them hang on (below);
  R  a raised road that stops: a barrier across, nothing else.

Writes tools/mouths.json for tools/portals.py and changes public/city. Runs once, after tools/dips.py on the
converter's output, before tools/drives.py.

    python3 tools/mouths.py <data_dir> [--city public/city]"""
import os, sys, math, json, collections
import numpy as np, shapely, pyarrow.compute as pc
from shapely import ops
from shapely.geometry import LineString, Point, Polygon, box
from shapely.strtree import STRtree
from common import *
from roads import CLS
import levels, dips, drives, portals

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
TAG, RAMP, DEPTHS, NARROW, WIDE, TAPER = 25.0, 0.068, (4.9, 3.0), 3.8, 7.0, 12.0
# E Hubbard St and N Rush St at their fork by the start: without these two arms the streets left there lead nowhere and
# the traffic on them stands for ever (tools/test_life.mjs). They end on open ground with a kerb and a barrier.
KEEP = [(55.3, -73.7), (80.3, -123.9)]
# the three arms of the fork at 193, 242: short as tags, but all run into one wall, so they get one mouth in it
FORK = [(192.7, 234.1), (192.8, 242.0), (192.9, 247.6)]


def heights(city):
    out = {}
    for f in sorted(os.listdir(city)):
        if f.startswith('r_'):
            rx, rz = map(int, f[2:-5].split('_'))
            for k, v in dips.Region(city, ((rx + 0.5) * REGION, (rz + 0.5) * REGION)).profiles().items():
                out[(rx, rz), k] = v
    return out


class City:
    def __init__(self, city):
        self.city = city
        _, self.edges = levels.load(city)
        self.lines = [LineString(e.pts) for e in self.edges]; self.tree = STRtree(self.lines)
        self.h = heights(city)
        solid, ballast, roofs, shore = [], [], [], []
        for f in sorted(os.listdir(city)):
            if not f.startswith('r_'): continue
            rx, rz = map(int, f[2:-5].split('_'))
            o = np.array((rx * REGION, rz * REGION), float)
            for tile in levels.walk(levels.read_words(f'{city}/{f}')[0])[0]:
                for head, ring in tile['buildings'][1]:
                    if len(ring) > 2 and head[0] < 30:
                        solid.append(shapely.make_valid(Polygon(ring / 10 + o))); roofs.append(head[1] / 10)
                ballast += [shapely.make_valid(Polygon(r[0] / 10 + o)) for r in tile['layers'][4][2]]
                shore += [LineString(r / 10 + o) for r in tile['shore'] if len(r) > 1]
        self.solid, self.roofs, self.solid_t = solid, roofs, STRtree(solid)
        self.ballast, self.ballast_t = ballast, STRtree(ballast)
        self.shore, self.shore_t = shore, STRtree(shore)
        self.leads = []   # (line, width) of the flat road left before an accepted ramp
        self.removed = set()   # edges taken up or rebuilt: the files change only at the end

    def profile(self, j): return self.h.get((self.edges[j].region, self.edges[j].local), [(0.0, 0.0), (self.edges[j].len, 0.0)])

    def grounded(self, j):
        """The part of edge j that is at street level (not up on a deck): what a ramp must keep off."""
        v = self.profile(j)
        if max(h for _, h in v) < 5.0: return self.lines[j]
        s = np.arange(0, self.edges[j].len + 1.9, 2.0).clip(0, self.edges[j].len)
        low = np.interp(s, [a for a, _ in v], [h for _, h in v]) < 5.0
        return shapely.union_all([LineString([self.lines[j].interpolate(a), self.lines[j].interpolate(b)])
                                  for a, b, p, q in zip(s, s[1:], low, low[1:]) if p and q and b > a] or [LineString()])

    def ends_at(self, p, r=0.6):
        return [(int(j), k) for j in self.tree.query(Point(*p).buffer(r + 0.1)) for k in (0, -1) if int(j) not in self.removed and math.dist(self.edges[j].pts[k], p) < r]

    def chain(self, j, k, far=130.0):
        """The road back from the end k of edge j to its first junction: ([(edge, end nearer the mouth)], line)."""
        chain, pts, length = [], [], 0.0
        while True:
            chain.append((j, k))
            a = list(self.edges[j].pts if k == 0 else self.edges[j].pts[::-1])
            pts += a if not pts else a[1:]
            length += self.edges[j].len
            nb = [(i, m) for i, m in self.ends_at(pts[-1]) if i != j]
            if len(nb) != 1 or length > far or any(nb[0][0] == i for i, _ in chain): return chain, LineString(pts)
            j, k = nb[0]


def dead_ends(D, C):
    """(edge, end, point, way out, height) of the road ends behind which the data's road goes on."""
    t = table(f'{D}/d_seg.parquet', columns='class subtype geometry'.split(), extra=pc.field('class').isin(CLS))
    src = [s['g'] for s in rows(t) if s['subtype'] == 'road' and s['g'].geom_type == 'LineString']
    stree = STRtree(src)
    boundary = portals.city_limits(D).buffer(-40)
    out = []
    for j, e in enumerate(C.edges):
        for k in (0, -1):
            p = e.pts[k]
            if len(C.ends_at(p, 0.45)) != 1 or not boundary.contains(Point(*p)): continue
            d = p - e.pts[1 if k == 0 else -2]; d = d / np.linalg.norm(d)
            P, goes_on = Point(*p), False
            for i in stree.query(P, predicate='dwithin', distance=4):
                l = src[i]; s = l.project(P)
                for sign in (1, -1):
                    q = l.interpolate(min(max(s + sign * 12, 0), l.length)); v = np.array((q.x, q.y)) - p; L = np.linalg.norm(v)
                    if L > 6 and v @ d / L > 0.7 and C.lines[C.tree.nearest(q)].distance(q) > 3: goes_on = True
            y = C.profile(j)[0 if k == 0 else -1][1]
            if goes_on and y >= -0.3: out.append((j, k, p, d, y))
    return out


def face(C, p, d, least=0.7):
    """The wall face the road end runs into: the mouth in it, or None."""
    ray = LineString([p - d * 6, p + d * 8])
    hits = []
    for i in C.solid_t.query(ray, predicate='intersects'):
        x = shapely.union_all([ray.intersection(g.boundary) for g in polys(C.solid[i])])
        for q in getattr(x, 'geoms', [x]):
            if q.geom_type != 'Point': continue
            s = ray.project(q) - 6
            if s < -5 or s > 7.5: continue
            v = np.array((q.x, q.y))
            if C.solid[i].contains(Point(*(v + d * 0.4))) and not len(C.solid_t.query(Point(*(v - d * 0.4)), predicate='intersects')):
                hits.append((s, int(i), v))
    for s, i, c in sorted(hits, key=lambda h: h[0]):
        for part in polys(C.solid[i]):
            ring = np.array(part.exterior.simplify(0.3).coords)
            segs = [(LineString(ring[k:k + 2]).distance(Point(*c)), k) for k in range(len(ring) - 1)]
            dist, k = min(segs)
            if dist > 0.5: continue
            a, b = ring[k], ring[k + 1]
            t = (b - a) / np.linalg.norm(b - a)
            n = np.array((-t[1], t[0]))
            if n @ d > 0: n, t, a, b = -n, -t, b, a
            h = float(C.roofs[i])
            if -(n @ d) < least or h < 3.0: continue
            return dict(c=c, t=t, n=n, before=float((c - a) @ t), after=float((b - c) @ t), h=min(4.3, h - 0.4), gap=float(s))
    return None


def shifted(line, offset):
    """The polyline moved `offset(metres along)` to the right of its direction."""
    pts = np.array(line.coords); s = np.concatenate(([0], np.cumsum(np.hypot(*np.diff(pts, axis=0).T))))
    out = []
    for k, p in enumerate(pts):
        v = pts[min(k + 1, len(pts) - 1)] - pts[max(k - 1, 0)]; v = v / (np.linalg.norm(v) or 1)
        out.append(p + np.array((-v[1], v[0])) * offset(s[k]))
    return LineString(out)


def every(line, step):
    pts = [Point(c) for c in line.coords]
    at = sorted({line.project(q) for q in pts} | set(np.arange(0, line.length, step).tolist()) | {line.length})
    return LineString([line.interpolate(a) for a in at])


def ramp_line(back, R):
    """The first R metres back from the mouth, without the vertices that would fold the walls."""
    pts = list(ops.substring(back, 0, R).simplify(0.35).coords)
    out = [pts[0]]
    for q in pts[1:-1]:
        if math.dist(q, out[-1]) > 3 and math.dist(q, pts[-1]) > 3: out.append(q)
    return LineString(out + [pts[-1]])


def bends(line):
    """Whether it turns more than 35 degrees within 12 m."""
    s = np.arange(0, line.length - 1, 2.0)
    way = [math.atan2(*(np.subtract(line.interpolate(a + 1).coords[0], line.interpolate(a).coords[0]))) for a in s]
    return any(abs((way[j] - way[i] + math.pi) % (2 * math.pi) - math.pi) > 0.61 for i in range(len(way)) for j in range(i + 1, min(i + 7, len(way))))


def ramp_for(C, chain, back, w, taken):
    """(depth, ramp length, width, offset) of the deepest, widest ramp that has room, or None."""
    ids = {j for j, _ in chain}
    for depth in DEPTHS:
        R = depth / RAMP
        if R + 8 > back.length: continue
        core = ramp_line(back, R)
        if bends(core): continue
        near = [(C.grounded(int(j)), C.edges[int(j)].w) for j in C.tree.query(core, predicate='dwithin', distance=30) if int(j) not in ids and int(j) not in C.removed] + C.leads
        for width in np.arange(min(w, WIDE), NARROW - 0.01, -0.4) if w >= NARROW else [NARROW]:
            reach = max(0.0, (w - width) / 2) + 1.5
            for off in sorted(np.arange(-reach, reach + 0.01, 0.25), key=abs):
                line = shifted(core, lambda s: off)
                half = width / 2 + 0.5
                trench = line.buffer(half, cap_style='flat', quad_segs=2)
                if any(not g.is_empty and g.distance(trench) < ow / 2 - 0.15 for g, ow in near): continue
                if any(C.solid[i].intersection(trench).area > 1.5 for i in C.solid_t.query(trench, predicate='intersects')): continue
                if any(C.ballast[i].intersection(trench).area > 0.5 for i in C.ballast_t.query(trench, predicate='intersects')): continue
                if any(trench.intersects(x) for x in taken): continue
                if len(C.shore_t.query(line.buffer(half + 2, cap_style='flat', quad_segs=2), predicate='intersects')): continue   # a river under or beside
                return depth, float(R), float(round(width, 1)), float(off)
    return None


# ---- changing the region files

def rebuild(city, drop, add):
    """drop: {region: [local edge index]}; add: {region: [(from, to, like, pts, profile or None)]}."""
    for region in sorted(set(drop) | set(add)):
        R = dips.Region(city, ((region[0] + 0.5) * REGION, (region[1] + 0.5) * REGION))
        gone = sorted(set(drop.get(region, [])))
        old = R.profiles()
        keep = len(R.edges) - len(gone)
        new = {k - sum(g < k for g in gone): v for k, v in old.items() if k not in gone}
        made = {}
        def node(p):
            key = (round(float(p[0]), 1), round(float(p[1]), 1))
            if key in made: return made[key]
            for k, e in enumerate(R.edges[:keep + len(gone)]):
                for end, field in ((0, 'a'), (-1, 'b')):
                    if math.dist(e['pts'][end], p) < 0.15: return e[field]
            made[key] = R.add_node(p)
            return made[key]
        for n, (a, b, like, pts, profile) in enumerate(add.get(region, [])):
            R.add_edge(node(a), node(b), like, pts)
            if profile: new[keep + n] = profile
        R.dropped = gone
        R.write(R.height_words(new))


REGIONS = {}


def ground_of(city, area, layers=(0,)):
    out = []
    for rx, rz in {(int(x // REGION), int(z // REGION)) for x in area.bounds[0::2] for z in area.bounds[1::2]}:
        if os.path.exists(f'{city}/r_{rx}_{rz}.json'):
            for layer in layers:
                if (rx, rz, layer) not in REGIONS:
                    R = dips.Region(city, ((rx + 0.5) * REGION, (rz + 0.5) * REGION))
                    g = [shapely.make_valid(Polygon(r[0] / 10 + R.origin, [q / 10 + R.origin for q in r[1:]])) for tile in R.tiles for r in tile['layers'][layer][2]]
                    REGIONS[rx, rz, layer] = (g, STRtree(g))
                g, t = REGIONS[rx, rz, layer]
                out += [g[i] for i in t.query(area, predicate='intersects')]
    return out


def close_over(city, C, gone):
    """The asphalt that only the removed roads had goes back to pavement or grass; what lies inside a street stays."""
    work = []
    for chain, back, w in gone:
        ids = {j for j, _ in chain}
        area = back.buffer(w / 2 + 0.3, quad_segs=2)
        others = [C.lines[j].buffer(C.edges[j].w / 2 + 0.4, quad_segs=2) for j in C.tree.query(area, predicate='dwithin', distance=20) if int(j) not in ids and int(j) not in C.removed]
        area = area.difference(shapely.union_all(others))
        if area.is_empty: continue
        black = shapely.union_all(ground_of(city, area.buffer(5)))
        for part in polys(area):
            if part.area < 4: continue
            ring = part.buffer(1.0).difference(part)
            if ring.intersection(black).area < 0.6 * ring.area: work.append((part, None))
    done = drives.lay(city, work)
    return done[1] + done[2]


def cut_trench(city, trench):
    x0, z0, x1, z1 = trench.bounds
    for rx in range(int(x0 // REGION), int(x1 // REGION) + 1):
        for rz in range(int(z0 // REGION), int(z1 // REGION) + 1):
            if not os.path.exists(f'{city}/r_{rx}_{rz}.json'): continue
            R = dips.Region(city, ((rx + 0.5) * REGION, (rz + 0.5) * REGION))
            def cut(pg):
                if pg is None or pg.intersection(trench.buffer(-0.15)).area < 0.05: return None
                return [q for q in polys(pg.difference(trench)) if q.area >= 0.3]
            for t, tile in enumerate(R.tiles):
                for layer in range(6): R.reground(t, layer, cut)
                (a, b), trees = tile['trees']
                keep = [v for v in trees if not trench.buffer(1.5).contains(Point(*(v / 10 + R.origin)))]
                if len(keep) != len(trees): R.swaps.append((a, b, [len(keep)] + [int(x) for v in keep for x in v]))
            R.unstripe(trench)
            R.write()


def merged(mouths):
    """Mouths that overlap in one face become one (the arms of a fork)."""
    out = []
    for m in mouths:
        for o in out:
            cx, cz, nx, nz, tx, tz, left, right = o[:8]
            a = (m[0] - cx) * tx + (m[1] - cz) * tz; off = (m[0] - cx) * nx + (m[1] - cz) * nz
            same = m[4] * tx + m[5] * tz
            lo, hi = sorted((a - m[6] * same, a + m[7] * same))
            if abs(same) < 0.95 or abs(off) > 1.0 or lo > right + 0.8 or hi < -left - 0.8: continue
            o[6], o[7], o[8] = round(max(left, -lo), 2), round(max(right, hi), 2), min(o[8], m[8])
            break
        else: out.append(list(m))
    return out


def main(D, city):
    C = City(city)
    ends = dead_ends(D, C)
    result = dict(A=[], B=[], C=[], R=[], K=[])
    REGIONS.clear()

    # C first: tags, so that a tag does not stand in a ramp's way
    gone, drop, add, trenches, rest, regions = [], collections.defaultdict(list), collections.defaultdict(list), [], [], {}
    def region_edges(e):
        if e.region not in regions: regions[e.region] = dips.Region(city, ((e.region[0] + 0.5) * REGION, (e.region[1] + 0.5) * REGION)).edges
        return regions[e.region]
    def remove(chain):
        for j, _ in chain:
            C.removed.add(j); drop[C.edges[j].region].append(C.edges[j].local)
    def take_up(chain, back, w, p, why):
        gone.append((chain, back, w)); remove(chain)
        result['C'].append(dict(at=[round(float(v), 1) for v in p], length=round(back.length), why=why))
    for j, k, p, d, y in ends:
        if j in C.removed: continue
        chain, back = C.chain(j, k)
        if back.length < TAG and not any(math.dist(p, q) < 1 for q in FORK): take_up(chain, back, C.edges[j].w, p, 'tag')
        else: rest.append((p, d, y))

    taken = []
    for p, d, y in rest:
        hit = C.ends_at(p)
        if len(hit) != 1: continue   # the other half of a piece already taken up
        j, k = hit[0]; e = C.edges[j]
        chain, back = C.chain(j, k)
        at = [round(float(v), 1) for v in p]
        if abs(y) > 0.3:
            result['R'].append([at[0], at[1], round(float(y), 1), round(float(d[0]), 3), round(float(d[1]), 3), round(e.w, 1)])
            continue
        f = face(C, p, d, 0.3 if any(math.dist(p, q) < 1 for q in FORK) else 0.7)   # (its outer arms meet the wall at a slant)
        if f:
            left, right = min(e.w / 2, f['before'] - 0.45), min(e.w / 2, f['after'] - 0.45)
            if left + right >= 3.0:
                c, t, n = f['c'], f['t'], f['n']
                result['A'].append([*(round(float(v), 2) for v in (c[0], c[1], n[0], n[1], t[0], t[1], left, right, f['h'])), at[0], at[1], round(e.w, 1)])
                continue
        if any(math.dist(p, q) < 1 for q in KEEP):
            result['K'].append(at)   # left as it is: tools/portals.py ends it like any street that stops
            continue
        r = ramp_for(C, chain, back, e.w, taken)
        if not r:
            take_up(chain, back, e.w, p, 'no room for a ramp')
            continue
        depth, R, width, off = r
        low = shifted(ramp_line(back, R), lambda s: off)          # from the mouth back to the top
        lead = shifted(every(ops.substring(back, R, back.length), 2.0), lambda s: off * max(0.0, 1 - s / TAPER))
        lead = LineString([low.coords[-1], *lead.coords[1:]])     # one node for both
        inward = k == -1   # the edge was drawn towards the mouth
        top, mouth = np.array(low.coords[-1]), np.array(low.coords[0])
        junction = np.array(lead.coords[-1])
        filed = region_edges(e)[e.local]
        like = dict(cls=e.cls, o=filed['o'], w=e.w, name=filed['name'])
        narrow = dict(like, w=width)
        b_pts = np.array(low.coords)[::-1] if inward else np.array(low.coords)
        a_pts = np.array(lead.coords)[::-1] if inward else np.array(lead.coords)
        length = low.length
        profile = [(0.0, 0.0), (length, -depth)] if inward else [(0.0, -depth), (length, 0.0)]
        add[e.region].append((top, mouth, narrow, b_pts, profile) if inward else (mouth, top, narrow, b_pts, profile))
        add[e.region].append((junction, top, like, a_pts, None) if inward else (top, junction, like, a_pts, None))
        remove(chain); C.leads.append((lead, e.w))
        trench = low.buffer(width / 2 + 0.5, cap_style='flat', quad_segs=2)
        trenches.append(trench); taken.append(trench.buffer(0.3))
        v = mouth - np.array(low.coords[1]); v = v / np.linalg.norm(v)
        u = np.array(low.coords[-2]) - top; u = u / np.linalg.norm(u)
        result['B'].append([*(round(float(x), 2) for x in (mouth[0], mouth[1], v[0], v[1])), depth, width, round(float(top[0]), 2), round(float(top[1]), 2),
                            round(float(u[0]), 3), round(float(u[1]), 3)])

    print('classified', flush=True)
    rebuild(city, drop, add)
    REGIONS.clear()
    m2 = close_over(city, C, gone)
    for trench in trenches: cut_trench(city, trench)
    print(f'{m2:.0f} m2 of asphalt closed over')

    result['A'] = merged(result['A'])
    for k, v in result.items(): v.sort(key=lambda x: json.dumps(x))
    json.dump(result, open(os.path.join(ROOT, 'tools', 'mouths.json'), 'w'), separators=(',', ':'))
    print({k: len(v) for k, v in result.items()}, 'B at 4.9 m:', sum(b[4] > 4 for b in result['B']),
          'C tags:', sum(c['why'] == 'tag' for c in result['C']))


if __name__ == '__main__':
    city = sys.argv[sys.argv.index('--city') + 1] if '--city' in sys.argv else os.path.join(ROOT, 'public', 'city')
    main(sys.argv[1], city)
