"""The elevated CTA: routes the five lines over the Overture track graph, builds platforms, canopies and stairs
as plain building boxes, and writes src/cta.js. Used by build_map.py."""
import heapq, collections, math, json
import shapely
from shapely.geometry import LineString, Point
from shapely.strtree import STRtree
import stations as st_
from stations import IN, frame

STATIONS = dict([("Sedgwick", (-1072, -2378)), ("Chicago", (-800, -763)), ("Merchandise Mart", (-663, 19)),
    ("Clinton", (-1315, 364)), ("Clark/Lake", (-446, 361)), ("State/Lake", (-149, 360)), ("Washington/Wabash", (-16, 724)),
    ("Adams/Wabash", (-10, 1050)), ("Harold Washington Library", (-245, 1343)), ("LaSalle/Van Buren", (-450, 1346)),
    ("Quincy", (-643, 1137)), ("Washington/Wells", (-650, 734)), ("Roosevelt", (-55, 2412))])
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


def build(elev, walk, grass, footprints, streets):
    T = Tracks(elev)
    lines = []
    for name, color, wp in LINES:
        lines.append((name, color, LineString(T.route(wp)).simplify(0.05)))
    track = shapely.union_all(elev)

    # stops, and one platform per track at each station
    stations = [dict(name=k, x=x, z=z, lines=[], platforms=[], stairs=[], houses=[]) for k, (x, z) in STATIONS.items()]
    stops = [[] for _ in lines]
    plats = []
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
                    if q.si == si:
                        qx, qz, ux, uz = frame(q.line, q.s)
                        if math.dist((x, z), (qx, qz)) < 3 and tx * ux + tz * uz > 0.9:
                            s = ln.project(Point(qx, qz)) if len(runs) == 1 else s
                            break
                else:   # right-hand running: an island between the tracks is left of travel
                    plats.append(st_.Platform(si, st["name"], ln, s, -1 if st["name"] == "Roosevelt" else 1))
                stops[li].append((si, round(s, 1)))
                if name not in st["lines"]: st["lines"].append(name)
        stops[li].sort(key=lambda q: q[1])

    boxes, platform_area, taken = st_.build(plats, stations, track, walk, grass, footprints, streets)
    write_js(stations, lines, stops)
    ring = T.route(LOOP)
    l = LineString(ring[1:])            # starts and ends on the same waypoint segment
    loop = list(l.simplify(0.15).coords)[:-1]
    for (n, _, ln), st in zip(lines, stops): print(n, "m", round(ln.length), "stops", len(st))
    return dict(boxes=boxes, loop=loop, trim=shapely.union(track.buffer(1.7), platform_area), stairs=taken, stations=stations)


OUT_JS = "src/cta.js"

def write_js(stations, lines, stops):
    out = ["// Generated by tools/build_map.py (tools/cta.py, tools/stations.py). Metres, x east, z south.",
           "// STATIONS[i].platforms: x,z centre; dirx,dirz travel of the adjacent track; len; side: 1 = right of travel, -1 = left (island);",
           "//   signs [{x,y,z,yaw}]: name boards, front normal (sin yaw, cos yaw). The rest (axis, edge, rails, flights...) is for stations.js.",
           "// STATIONS[i].stairs: foot of each stair on the pavement. LINES[j].stops: {station: index into STATIONS, s: metres along pts}.",
           "export const STATIONS = ["]
    out += ["  " + json.dumps(s, separators=(",", ":")) + "," for s in stations]
    out += ["];", "export const LINES = ["]
    for (name, color, ln), st in zip(lines, stops):
        pts = [round(v, 1) for p in ln.coords for v in p]
        out.append("  " + json.dumps(dict(name=name, color=color, closed=False, pts=pts,
                   stops=[dict(station=a, s=b) for a, b in st]), separators=(",", ":")) + ",")
    out.append("];")
    open(OUT_JS, "w").write("\n".join(out) + "\n")
