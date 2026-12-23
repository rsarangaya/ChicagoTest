"""The elevated CTA: routes the five lines over the Overture track graph, builds platforms, canopies and stairs
as plain building boxes, and writes src/cta.js. Used by build_map.py."""
import heapq, collections, math, json
import shapely
from shapely.geometry import Polygon, LineString, Point
from shapely.strtree import STRtree

FLOOR, IN, WIDE, RUN = 7.6, 1.6, 3.2, 0.42   # platform top, inner edge from track centre, platform width
STATIONS = dict([("Sedgwick", (-1072, -2378)), ("Chicago", (-800, -760)), ("Merchandise Mart", (-663, 18)),
    ("Clinton", (-1315, 364)), ("Clark/Lake", (-500, 361)), ("State/Lake", (-149, 360)), ("Washington/Wabash", (-17, 721)),
    ("Adams/Wabash", (-10, 1041)), ("Harold Washington Library", (-245, 1343)), ("LaSalle/Van Buren", (-447, 1346)),
    ("Quincy", (-643, 1139)), ("Washington/Wells", (-651, 732)), ("Roosevelt", (-55, 2395))])
E, W, N, S = (1, 0), (-1, 0), (0, -1), (0, 1)
# waypoints: (x, z, heading). None as x or z means "where the track crosses that edge of the map".
NW_IN, NW_OUT, W_IN, W_OUT = (-1788, None, S), (-1788, None, N), (-1788, 365, E), (-1788, 365, W)
S_IN, S_OUT = (None, 2556, N), (None, 2556, S)
NORTH_IN = [NW_IN, (-1072, -2378, E), (-800, -760, S), (-663, 18, S)]
NORTH_OUT = [(-663, 18, N), (-800, -760, N), (-1072, -2378, W), NW_OUT]
WELLS_S, WELLS_N, VB_E, VB_W = (-647, 850, S), (-647, 850, N), (-350, 1345, E), (-350, 1345, W)
WAB_N, WAB_S, LAKE_W, LAKE_E = (-12, 900, N), (-12, 900, S), (-350, 361, W), (-350, 361, E)
CLINTON_E, CLINTON_W, ROOS_N, ROOS_S = (-1315, 364, E), (-1315, 364, W), (-55, 2395, N), (-55, 2395, S)
LINES = [
    ("Brown", "#62361b", NORTH_IN + [WELLS_S, VB_E, WAB_N, LAKE_W] + NORTH_OUT),
    ("Purple", "#522398", NORTH_IN + [LAKE_E, WAB_S, VB_W, WELLS_N] + NORTH_OUT),
    ("Orange", "#f9461c", [S_IN, ROOS_N, VB_W, WELLS_N, LAKE_E, WAB_S, ROOS_S, S_OUT]),
    ("Pink", "#e27ea6", [W_IN, CLINTON_E, LAKE_E, WAB_S, VB_W, WELLS_N, CLINTON_W, W_OUT]),
    ("Green", "#009b3a", [W_IN, CLINTON_E, LAKE_E, WAB_S, ROOS_S, S_OUT]),
    ("Green", "#009b3a", [S_IN, ROOS_N, WAB_N, LAKE_W, CLINTON_W, W_OUT]),
]
LOOP = [WELLS_N, LAKE_E, WAB_S, VB_W, WELLS_N]


class Tracks:
    def __init__(self, elev):
        self.adj = collections.defaultdict(set)
        key = lambda p: (round(p[0], 1), round(p[1], 1))
        for l in elev:
            q = [key(p) for p in shapely.segmentize(l, 8).coords]
            for a, b in zip(q, q[1:]):
                if a != b: self.adj[a].add(b); self.adj[b].add(a)
        segs = [LineString((a, b)) for a in self.adj for b in self.adj[a] if a < b]
        self.tree, self.segs, self.cache = STRtree(segs), segs, {}

    def cost(self, u, v):   # right-hand running: a track with a twin on its right is the wrong one
        if (u, v) not in self.cache:
            d = math.dist(u, v); tx, tz = (v[0] - u[0]) / d, (v[1] - u[1]) / d
            wrong = any(len(self.tree.query(Point((u[0] + v[0]) / 2 - tz * o, (u[1] + v[1]) / 2 + tx * o),
                                            predicate="dwithin", distance=2.2)) for o in (4, 8.5))
            self.cache[u, v] = d * (5 if wrong else 1)
        return self.cache[u, v]

    def state(self, x, z, h):
        def ends():
            for u in self.adj:
                for v in self.adj[u]:
                    d = math.dist(u, v)
                    if ((v[0] - u[0]) * h[0] + (v[1] - u[1]) * h[1]) / d > 0.85: yield u, v, d
        c = []
        for u, v, d in ends():
            m = ((u[0] + v[0]) / 2, (u[1] + v[1]) / 2)
            if x is None: far = abs(m[1] - z)
            elif z is None: far = abs(m[0] - x) + (m[1] > -2000) * 1e4
            else: far = math.dist(m, (x, z))
            if far < 25: c.append((self.cost(u, v) / d, far, u, v))
        assert c, ("no track at", x, z, h)
        return min(c)[2:]

    def path(self, a, b):   # Dijkstra over directed segments, no turns sharper than 40 degrees
        best, prev, h = {a: 0}, {}, [(0, a)]
        while h:
            d, s = heapq.heappop(h)
            if s == b and (s != a or prev): break
            if d > best.get(s, 1e18): continue
            u, v = s
            l = math.dist(u, v)
            for w in self.adj[v]:
                m = math.dist(v, w)
                if ((v[0] - u[0]) * (w[0] - v[0]) + (v[1] - u[1]) * (w[1] - v[1])) / (l * m) < 0.766: continue
                n = d + self.cost(v, w)
                if n < best.get((v, w), 1e18): best[v, w] = n; prev[v, w] = s; heapq.heappush(h, (n, (v, w)))
        r = [b]
        while r[-1] != a: r.append(prev[r[-1]])
        return r[::-1]

    def route(self, wp):
        st = [self.state(*w) for w in wp]
        segs = [st[0]]
        for a, b in zip(st, st[1:]): segs += self.path(a, b)[1:]
        return [segs[0][0]] + [s[1] for s in segs]


def frame(line, s):
    a, b = line.interpolate(max(0, s - 1.5)), line.interpolate(min(line.length, s + 1.5))
    d = math.dist((a.x, a.y), (b.x, b.y))
    p = line.interpolate(s)
    tx, tz = (b.x - a.x) / d, (b.y - a.y) / d
    return p.x, p.y, tx, tz


def strip(line, s0, s1, o0, o1):
    """Polygon covering distance s0..s1 along the line, o0..o1 metres to the right of travel."""
    n = max(1, math.ceil((s1 - s0) / 6))
    fr = [frame(line, s0 + (s1 - s0) * i / n) for i in range(n + 1)]
    side = lambda o: [(x - tz * o, z + tx * o) for x, z, tx, tz in fr]
    return Polygon(side(o0) + side(o1)[::-1])


def build(elev, walk, grass, footprints):
    T = Tracks(elev)
    lines = []
    for name, color, wp in LINES:
        lines.append((name, color, LineString(T.route(wp)).simplify(0.05)))
    track = shapely.union_all(elev)
    clear = track.buffer(IN - 0.05)

    # stops, and one platform per track at each station
    stations = [dict(name=k, x=x, z=z, lines=[], platforms=[], stairs=[]) for k, (x, z) in STATIONS.items()]
    stops = [[] for _ in lines]
    plats = []   # (station index, line, s, length)
    for li, (name, color, ln) in enumerate(lines):
        for si, st in enumerate(stations):
            p = Point(st["x"], st["z"])
            near = [s for s in range(0, int(ln.length), 1) if ln.interpolate(s).distance(p) < 24]
            runs = []
            for s in near:
                if not runs or s - runs[-1][-1] > 5: runs.append([])
                runs[-1].append(s)
            for r in runs:
                s = min(r, key=lambda s: ln.interpolate(s).distance(p))
                x, z, tx, tz = frame(ln, s)
                for q in plats:
                    if q[0] == si:
                        qx, qz, ux, uz = frame(q[1], q[2])
                        if math.dist((x, z), (qx, qz)) < 3 and tx * ux + tz * uz > 0.9:
                            s = ln.project(Point(qx, qz)) if len(runs) == 1 else s
                            break
                else:
                    plats.append((si, ln, s, 90 if st["name"] == "Roosevelt" else 80))
                stops[li].append((si, round(s, 1)))
                if name not in st["lines"]: st["lines"].append(name)
        stops[li].sort(key=lambda q: q[1])

    deck = track.buffer(2.45)
    pf = [shapely.make_valid(strip(l, s - n / 2, s + n / 2, IN, IN + WIDE)).difference(clear) for _, l, s, n in plats]
    platform_area = shapely.union_all(pf)
    solid = shapely.union_all(footprints)
    free = shapely.union(walk, grass).difference(shapely.union_all([solid.buffer(0.3), deck, platform_area.buffer(0.3)]))
    shapely.prepare(free); shapely.prepare(solid)

    boxes, stair_area, missing = [], [], []
    def box_(lo, hi, col, g):
        for p in getattr(g, "geoms", [g]):
            if p.geom_type == "Polygon" and p.area > 0.02: boxes.append((lo, hi, col, p))

    taken = []
    for (si, ln, s, length), area in zip(plats, pf):
        st = stations[si]
        x, z, tx, tz = frame(ln, s)
        st["platforms"].append(dict(x=round(x - tz * (IN + WIDE / 2), 1), z=round(z + tx * (IN + WIDE / 2), 1),
                                    dirx=round(tx, 3), dirz=round(tz, 3), len=length))
        box_(6.2, FLOOR, 0x8F8A80, area)
        box_(FLOOR, FLOOR + 0.02, 0xC9A227, strip(ln, s - length / 2, s + length / 2, IN, IN + 0.45))
        # a stair on the pavement: nearest to the platform that fits, one near each end if possible
        half, gaps = length / 2, []
        # along-the-street stairs first (way = +-1, climbing with or against travel), then ones climbing straight at the platform (0)
        cand = [(way == 0, d / 2, a, way) for d in range(48) for a in range(-int(half) + 1, int(half), 2) for way in (1, -1, 0)]
        for _, d, a, way in sorted(cand):
            if len(gaps) == 2: break
            if gaps and abs(a - gaps[0][0]) < 30: continue
            sa = s + a
            g0, g1 = sorted((a, a + way * 2.2)) if way else (a - 1.1, a + 1.1)
            if g0 < -half + 0.3 or g1 > half - 0.3 or sa - 12 < 0 or sa + 12 > ln.length: continue
            fx, fz, tx_, tz_ = frame(ln, sa)
            lat = IN + WIDE + d + (1 if way else 0)
            # u = the direction of climbing, (px, pz) = top of the stair
            ux, uz = (tx_ * way, tz_ * way) if way else (tz_, -tx_)
            px, pz = fx - tz_ * lat, fz + tx_ * lat
            def rect(u0, u1, v0=-1.0, v1=1.0):
                return Polygon([(px + ux * u - uz * v, pz + uz * u + ux * v) for u, v in ((u0, v0), (u1, v0), (u1, v1), (u0, v1))])
            foot = rect(-RUN * 20 - 1.2, 0)
            over = strip(ln, s + g0, s + g1, IN + WIDE - 0.05, lat + (1 if way else 0.05))
            if way: over = shapely.union(over, rect(0, 2.2))
            if not free.contains(foot) or solid.intersects(over) or over.intersects(clear) or any(t.intersects(shapely.union(foot, over)) for t in taken):
                continue
            taken.append(shapely.union(foot, over)); stair_area.append(foot); gaps.append((g0, g1))
            for i in range(20):
                top = round(0.12 + (FLOOR - 0.12) * (i + 1) / 20, 1)   # thin slabs, open underneath
                box_(round(top - 0.5, 1) if top > 1.3 else 0, top, 0x6E6A64, rect(RUN * (i - 20), RUN * (i - 19)))
            box_(7.2, FLOOR, 0x8F8A80, over)
            if way:   # rails on the two closed sides of the landing
                box_(FLOOR, FLOOR + 1, 0x3F4A4C, rect(2.2, 2.35))
                box_(FLOOR, FLOOR + 1, 0x3F4A4C, rect(0, 2.2, way - 0.08, way + 0.08))
            st["stairs"].append(dict(x=round(px - ux * (RUN * 20 + 0.6), 1), z=round(pz - uz * (RUN * 20 + 0.6), 1)))
        if not gaps: missing.append((st["name"], round(x), round(z)))
        # outer railing with openings at the stairs, posts and a canopy over the middle
        at = -half
        for g0, g1 in sorted(gaps) + [[half, half]]:
            if g0 - at > 0.3: box_(FLOOR, FLOOR + 1.05, 0x3F4A4C, strip(ln, s + at, s + g0, IN + WIDE - 0.16, IN + WIDE))
            at = max(at, g1)
        for a in range(-24, 25, 12):
            if not any(g0 - 0.4 < a < g1 + 0.4 for g0, g1 in gaps):
                box_(FLOOR, 10.6, 0x39493F, strip(ln, s + a - 0.12, s + a + 0.12, IN + WIDE - 0.4, IN + WIDE - 0.16))
        box_(10.6, 10.85, 0x3E6353, strip(ln, s - 26, s + 26, IN + 0.4, IN + WIDE))

    write_js(stations, lines, stops)
    ring = T.route(LOOP)
    l = LineString(ring[1:])            # starts and ends on the same waypoint segment
    loop = list(l.simplify(0.15).coords)[:-1]
    for (n, _, ln), st in zip(lines, stops): print(n, "m", round(ln.length), "stops", len(st))
    print("platforms", len(plats), "stairs", len(stair_area), "platforms without stairs", missing)
    return dict(boxes=boxes, loop=loop, trim=shapely.union(track.buffer(1.7), platform_area),
                stairs=shapely.union_all(stair_area), lines=lines, platforms=pf, track=track)


def write_js(stations, lines, stops):
    out = ["// Generated by tools/build_map.py (tools/cta.py). Metres, x east, z south.",
           "// STATIONS[i].platforms: centre, travel direction of the adjacent track (on the platform's left), length; top y=7.6.",
           "// STATIONS[i].stairs: foot of each stair on the pavement. LINES[j].stops: {station: index into STATIONS, s: metres along pts}.",
           "export const STATIONS = ["]
    out += ["  " + json.dumps(s, separators=(",", ":")) + "," for s in stations]
    out += ["];", "export const LINES = ["]
    for (name, color, ln), st in zip(lines, stops):
        pts = [round(v, 1) for p in ln.coords for v in p]
        out.append("  " + json.dumps(dict(name=name, color=color, closed=False, pts=pts,
                   stops=[dict(station=a, s=b) for a, b in st]), separators=(",", ":")) + ",")
    out.append("];")
    open("src/cta.js", "w").write("\n".join(out) + "\n")
