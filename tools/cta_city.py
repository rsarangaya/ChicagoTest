"""Phase 4c (build_map.py --next): all eight CTA lines on their real tracks with heights, every station, and the structure outside
downtown. The 13 downtown stations and their boxes come unchanged from cta.build; this adds to them."""
import collections, heapq, json, math
import numpy as np, shapely
from shapely.geometry import LineString, Point, Polygon, box
from shapely.strtree import STRtree
import pyarrow.compute as pc
import shapely.ops
from common import *
from roads import CLS, WIDTH, pieces
from downtown import is_water
from cta import Tracks, STATIONS as DOWNTOWN
from stations import strip, frame, IN, RUN
import pack

GRADE, HIGH, LOW, DEEP = 0.045, 6.6, 0.3, -8.0
SUBWAY = 500   # m across: anything shorter tagged as tunnel is not one
# short tunnels that are real, by name: (x0, z0, x1, z1) around them
UNDERPASS = {"Red Line under the Dan Ryan's lanes into its median": (-460, 5150, -370, 5480),
             "Blue Line under the Eisenhower's eastbound lanes by Cicero": (-11280, 1930, -10900, 2100)}
MIDWAY = (-9283, 11361)
EMBANK = [box(-4600, -14700, -2500, -10000),     # Red and Purple north of Bryn Mawr
          box(-15000, -60, -11000, 520),         # Green along the Union Pacific west of Laramie
          box(-8600, 4500, -1500, 10000)]        # Orange along the freight lines
# station: (name in the data, x, z near it)
def T(s): return [(a, int(b), int(c)) for a, b, c in (q.split(",") for q in s.split(";"))]
RED = T("Howard,-3896,-14455;Jarvis,-3574,-14093;Morse,-3313,-13249;Loyola,-2904,-12455;Granville,-2749,-11631;Thorndale,-2740,-11247;Bryn Mawr,-2723,-10590;"
        "Berwyn,-2709,-9909;Argyle,-2698,-9375;Lawrence,-2691,-8925;Wilson,-2645,-8417;Sheridan,-2424,-7208;Addison,-2289,-6500;Belmont,-2265,-5640;"
        "Fullerton,-2221,-4021;North/Clybourn,-1907,-2395;Clark/Division,-513,-1656;Chicago,-181,-848;Grand,-173,-336;Lake,-157,497;Monroe,-144,913;Jackson,-141,1197;"
        "Harrison,-129,1765;Roosevelt,-123,2285;Cermak-Chinatown,-429,3907;Sox-35th,-390,6247;47th,-416,8733;Garfield,-431,10363;63rd,-416,12007;69th,16,13427;"
        "79th,71,15466;87th,103,17072;95th/Dan Ryan,132,18507")
BLUE = T("O'Hare,-22906,-9946;Rosemont,-19355,-10504;Cumberland,-17557,-10587;Harlem,-15152,-10367;Jefferson Park,-11173,-9069;Montrose,-9750,-8052;"
         "Irving Park,-8533,-7089;Addison,-7708,-6474;Belmont,-7165,-5569;Logan Square,-6865,-4552;California,-5877,-3668;Western,-5044,-2987;Damen,-4277,-2315;"
         "Division,-3441,-1639;Chicago,-2430,-801;Grand,-1812,-264;Clark/Lake,-559,362;Washington,-287,638;Monroe,-281,918;Jackson,-274,1201;LaSalle,-434,1487;"
         "Clinton,-1243,1488;UIC-Halsted,-1964,1501;Racine,-2769,1456;Illinois Medical District,-3909,1481;Western,-5189,1497;Kedzie-Homan,-6827,1650;"
         "Pulaski,-8444,1680;Cicero,-10035,1933;Austin,-12497,2011;Oak Park,-13719,1878;Harlem,-14987,1718;Forest Park,-15809,1636")
NORTH = T("Belmont,-2265,-5640;Wellington,-2260,-5269;Diversey,-2248,-4842;Fullerton,-2221,-4021;Armitage,-2207,-3248;Sedgwick,-1072,-2378;Chicago,-800,-763;"
          "Merchandise Mart,-663,19")
BROWN_N = T("Kimball,-7223,-8731;Kedzie,-6939,-8563;Francisco,-6334,-8570;Rockwell,-5676,-8578;Western,-5170,-8584;Damen,-4405,-8598;Montrose,-4074,-8060;"
            "Irving Park,-4056,-7236;Addison,-4039,-6471;Paulina,-3719,-6079;Southport,-3118,-6090") + NORTH
D = {k: (k, *v) for k, v in DOWNTOWN.items()}
def L(*names): return [D[n] for n in names]
CCW = L("Washington/Wells", "Quincy", "LaSalle/Van Buren", "Harold Washington Library", "Adams/Wabash", "Washington/Wabash", "State/Lake", "Clark/Lake")
CW = L("Clark/Lake", "State/Lake", "Washington/Wabash", "Adams/Wabash", "Harold Washington Library", "LaSalle/Van Buren", "Quincy", "Washington/Wells")
MART = L("Merchandise Mart")
ORANGE = T("Midway,-9283,11361;Pulaski,-8166,9900;Kedzie,-6494,9402;Western,-4836,9366;35th/Archer,-4537,6616;Ashland,-3259,5516;Halsted,-1837,4677")
PINK = T("54th/Cermak,-10820,4133;Cicero,-9911,4119;Kostner,-8884,3915;Pulaski,-8119,3902;Central Park,-7371,3887;Kedzie,-6599,3872;California,-5683,3855;"
         "Western,-4881,3847;Damen,-4225,3832;18th,-3580,3454;Polk,-3612,1933;Ashland,-3338,406;Morgan,-2114,376") + L("Clinton")
GREEN_W = T("Harlem/Lake,-14752,237;Oak Park,-13913,217;Ridgeland,-13061,201;Austin,-12292,188;Central,-11569,174;Laramie,-10660,204;Cicero,-9812,275;"
            "Pulaski,-8368,386;Conservatory-Central Park Drive,-7486,450;Kedzie,-6647,515;California,-5835,526;Ashland,-3338,406;Morgan,-2114,376") + L("Clinton")
GREEN_S = T("Cermak-McCormick Place,-35,4039;35th-Bronzeville-IIT,9,6327;Indiana,336,7462;43rd,576,8075;47th,592,8884;51st,619,9612;Garfield,634,10399")
EAST = T("King Drive,861,12080;Cottage Grove,1661,12062")
SOUTH = T("Halsted,-1535,12215;Ashland/63rd,-3159,12225")
RUNS = []   # (line, colour, headsign, stations in order)
def both(name, color, seq, a, b):
    RUNS.append((name, color, a, seq)); RUNS.append((name, color, b, seq[::-1]))
both("Red", "#c60c30", RED, "95th/Dan Ryan", "Howard")
both("Blue", "#00a1de", BLUE, "Forest Park", "O'Hare")
RUNS.append(("Brown", "#62361b", "Loop", BROWN_N + CCW + NORTH[::-1][:] + BROWN_N[:11][::-1]))
EVANSTON = [("Howard", -3896, -14455), ("Wilson", -2645, -8417)]   # the express also calls at Wilson since its rebuilding
RUNS.append(("Purple", "#522398", "Loop", EVANSTON + NORTH + CW + NORTH[::-1] + EVANSTON[::-1]))
RUNS.append(("Orange", "#f9461c", "Loop", ORANGE + L("Roosevelt", "Harold Washington Library", "LaSalle/Van Buren", "Quincy", "Washington/Wells", "Clark/Lake",
                                                    "State/Lake", "Washington/Wabash", "Adams/Wabash", "Roosevelt") + ORANGE[::-1]))
RUNS.append(("Pink", "#e27ea6", "Loop", PINK + CW + PINK[::-1][:]))
for branch, dest in ((EAST, "Cottage Grove"), (SOUTH, "Ashland/63rd")):
    g = GREEN_W + L("Clark/Lake", "State/Lake", "Washington/Wabash", "Adams/Wabash", "Roosevelt") + GREEN_S + branch
    RUNS.append(("Green", "#009b3a", dest, g)); RUNS.append(("Green", "#009b3a", "Harlem/Lake", g[::-1]))
both("Yellow", "#f9e300", [("Howard", -3896, -14455), ("Oakton-Skokie", -10075, -15341)], "Skokie", "Howard")


def network(segs):
    """Track graph at 8 m steps: nodes (x, z), edges {(u, v): [class, is_bridge]}; class T tunnel, E raised, S ground."""
    E, cells = {}, {}
    def key(p, level=None):
        """The node at p. Points within 0.4 m are one node (cuts along a segment do not land exactly on each other), except
        two that lie along segments of different levels: there a flyover crosses the track below it, they do not join."""
        x, z = int(p[0] // 1), int(p[1] // 1)
        for i in (x, x - 1, x + 1):
            for j in (z, z - 1, z + 1):
                for q, l in cells.get((i, j), ()):
                    if math.dist(p, q) < 0.4 and (level is None or l is None or level == l): return q
        q = (round(p[0], 1), round(p[1], 1))
        while any(o == q for o, _ in cells.get((x, z), ())): q = (round(q[0] + 0.1, 1), q[1])
        cells.setdefault((x, z), []).append((q, level))
        return q
    for s in segs:
        if s["subtype"] != "rail" or s["class"] != "subway": continue
        g = s["g"]
        cutpts = {0.0, 1.0}
        for k in ("rail_flags", "level_rules"):
            for r in s.get(k) or []:
                if r.get("between"): cutpts |= {min(1, max(0, v)) for v in r["between"] if v is not None}
        cutpts = sorted(cutpts)
        for a, b in zip(cutpts, cutpts[1:]):
            if b - a < 1e-6: continue
            t = (a + b) / 2
            at = lambda r: not r.get("between") or r["between"][0] <= t <= r["between"][1]
            fl = [v for r in s.get("rail_flags") or [] if at(r) for v in r["values"]]
            lv = next((r["value"] for r in s.get("level_rules") or [] if at(r)), 0) or 0
            cls = "T" if "is_tunnel" in fl or lv < 0 else "E" if "is_bridge" in fl or lv > 0 else "S"
            p = shapely.ops.substring(g, a, b, normalized=True)
            if p.geom_type != "LineString": continue
            pts = shapely.segmentize(p, 8).coords
            q = [key(v, None if i in (0, len(pts) - 1) else "is_bridge" in fl) for i, v in enumerate(pts)]
            for u, v in zip(q, q[1:]):
                if u != v: E[min(u, v), max(u, v)] = [cls, "is_bridge" in fl]
    return E


# Places where a street, which tools/levels.py cannot raise there, meets the track: the track goes over it (x, z, rail
# height at least), or under it (at most). Stations stay as they are; elsewhere the track eases back at its grade.
OVER = [(-453, 3470, 6.0), (-394, 4225, 6.0), (-421, 4617, 6.0), (-409, 4537, 6.0), (-439, 4943, 6.0), (-19492, -10521, 6.0),
         (-20223, -10474, 6.0), (-19497, -10492, 6.0), (-20002, -10478, 6.0), (-21525, -9899, 6.0), (-8655, -7178, 6.0),
         (-8431, -7008, 6.0), (-3903, -1992, 6.0), (-9307, -7667, 6.0), (-8830, -7313, 6.0), (-15682, 1650, 7.9),
         (-15568, 1702, 6.0), (-11472, 2099, 6.0), (-19988, -10551, 6.0), (-20179, -10516, 6.0), (-1486, 4501, 6.0),
         (-1042, 4105, 6.0), (-1226, 4352, 6.0), (-9283, 10655, 6.0), (-8593, 3908, 6.0), (-1500, 4495, 6.0),
        (-432, 4700, 6.2), (-436, 4991, 6.2), (-1458, 4488, 6.2)]
RAISE = {"Rosemont": HIGH}   # N River Rd passes under both tracks just past the platform's end
UNDER = [(-2197, -2750, -4.7)]


def clear_streets(E, adj, y, fixed):
    segs = list(E)
    tree = STRtree([LineString(k) for k in segs])
    for points, sign in ((OVER, 1), (UNDER, -1)):
        q, best = [], {}
        for x, z, h in points:
            for j in tree.query(Point(x, z), predicate="dwithin", distance=14):
                if sign < 0 and E[segs[j]][0] == "E": continue   # not the tracks on a structure above the one that goes under
                for n in segs[j]: q.append((-sign * h, n))
        heapq.heapify(q)
        while q:
            v, n = heapq.heappop(q); v = -v * sign
            if n in fixed or (v - y[n]) * sign <= 0 or (n in best and (v - best[n]) * sign <= 0): continue
            best[n] = y[n] = v
            for m, d in adj[n]: heapq.heappush(q, (-sign * (v - sign * GRADE * d), m))
    return y


def heights(E, stations):
    adj = collections.defaultdict(list)
    for (u, v) in E: d = math.dist(u, v); adj[u].append((v, d)); adj[v].append((u, d))
    zone = shapely.union_all(EMBANK)
    shapely.prepare(zone)
    for (u, v), e in E.items():
        e.append(e[0] == "S" and zone.contains(Point(u)))
        if e[2]: e[0] = "E"
    for (u, v), e in E.items():   # Midway is at street level; the data marks its road underpasses as tunnel
        if e[0] == "T" and math.dist(u, MIDWAY) < 500: e[0] = "S"
    def parts():   # connected runs of one class
        par = {}
        def f(a):
            while par.setdefault(a, a) != a: par[a] = par[par[a]]; a = par[a]
            return a
        for (u, v), e in E.items(): par[f((u, e[0]))] = f((v, e[0]))
        out = collections.defaultdict(list)
        for (u, v), e in E.items(): out[f((u, e[0]))].append((u, v))
        return out.values()
    for short, to, limit in (("E", "S", 130), ("S", "E", 220)):
        for run in list(parts()):
            if E[run[0]][0] != short or sum(math.dist(*q) for q in run) > limit: continue
            nodes = {n for q in run for n in q}
            near = [E[min(n, m), max(n, m)][0] for n in nodes for m, _ in adj[n] if m not in nodes]
            if near and all(c == to for c in near):
                for q in run: E[q][0] = to
    # A tunnel is a subway: kilometres of track. Short lengths tagged as tunnel are a highway ramp over the line or a
    # yard track through its shop, and stay on the ground (or the trains would dive under and come up again).
    seen = set()
    for first in E:
        if E[first][0] != "T" or first in seen: continue
        part, todo = [first], [first]
        seen.add(first)
        while todo:
            for n in todo.pop():
                for m, _ in adj[n]:
                    q = (min(n, m), max(n, m))
                    if E[q][0] == "T" and q not in seen: seen.add(q); part.append(q); todo.append(q)
        xs, zs = [p[0] for q in part for p in q], [p[1] for q in part for p in q]
        real = any(a <= x <= c and b <= z <= d for a, b, c, d in UNDERPASS.values() for x, z in zip(xs, zs))
        if not real and math.hypot(max(xs) - min(xs), max(zs) - min(zs)) < SUBWAY:
            for q in part: E[q][0] = "S"
    val = {"T": DEEP, "E": HIGH, "S": LOW}
    raw = collections.defaultdict(list)
    for (u, v), e in E.items(): raw[u].append(val[e[0]]); raw[v].append(val[e[0]])
    raw = {n: max(set(a), key=a.count) for n, a in raw.items()}
    def envelope(sign):
        best = {n: sign * h for n, h in raw.items()}
        q = [(-h, n) for n, h in best.items()]
        heapq.heapify(q)
        while q:
            h, n = heapq.heappop(q); h = -h
            if h < best[n]: continue
            for m, d in adj[n]:
                if h - GRADE * d > best[m]: best[m] = h - GRADE * d; heapq.heappush(q, (-best[m], m))
        return {n: sign * h for n, h in best.items()}
    up, lo = envelope(1), envelope(-1)
    y = {n: (up[n] + lo[n]) / 2 for n in raw}
    # level platforms: flatten around each station, then ease back into the grade
    tree = STRtree([Point(n) for n in raw]); keys = list(raw)
    fixed = {}
    for s in stations:
        near = [keys[i] for i in tree.query(Point(s["x"], s["z"]).buffer(100), predicate="intersects")]
        if not near: continue
        inside, groups = set(near), []
        left = set(near)
        while left:   # tracks that join within the station are one level
            group = [left.pop()]
            for n in group:
                for m, _ in adj[n]:
                    if m in left: left.remove(m); group.append(m)
            groups.append(group)
        for group in groups:
            h = float(np.median([y[n] for n in group]))
            h = RAISE.get(s["name"], HIGH if h > 4.6 else LOW if -1 < h < 1.8 else DEEP if h < -5 else h)
            for n in group: fixed[n] = h; y[n] = h
    for sign in (1, -1):
        q = [(-sign * h, n) for n, h in fixed.items()]; heapq.heapify(q); seen = dict(fixed)
        while q:
            v, n = heapq.heappop(q); v = -v * sign
            if seen.get(n) != v: continue
            for m, d in adj[n]:
                if m in fixed: continue
                w = v - sign * GRADE * d
                if (m not in seen or (w - seen[m]) * sign > 0) and (w - y[m]) * sign > 0:
                    seen[m] = w; y[m] = w; heapq.heappush(q, (-sign * w, m))
    return clear_streets(E, adj, y, fixed)


class Router(Tracks):
    def __init__(self, E):
        self.adj = collections.defaultdict(set)
        for u, v in E: self.adj[u].add(v); self.adj[v].add(u)
        segs = [LineString(k) for k in E]
        self.tree, self.segs, self.cache, self.used = STRtree(segs), segs, {}, set()

    inner = False   # set while routing the Red Line: on the four tracks of the North Side it keeps to the middle pair
    def parallels(self, u, v):   # offsets of the other tracks alongside edge u-v, right of travel positive
        d = math.dist(u, v); tx, tz = (v[0] - u[0]) / d, (v[1] - u[1]) / d
        m = ((u[0] + v[0]) / 2, (u[1] + v[1]) / 2)
        ray = LineString([(m[0] + tz * 17, m[1] - tx * 17), (m[0] - tz * 17, m[1] + tx * 17)])
        out = []
        for i in self.tree.query(ray, predicate="intersects"):
            a, b = self.segs[i].coords
            if abs((b[0] - a[0]) * tx + (b[1] - a[1]) * tz) <= 0.9 * math.dist(a, b): continue
            p = ray.intersection(self.segs[i])
            if p.geom_type != "Point": continue
            o = -(p.x - m[0]) * tz + (p.y - m[1]) * tx
            if abs(o) > 1 and all(abs(o - q) > 1.5 for q in out): out.append(o)
        return out

    def cost(self, u, v):
        if self.inner and NORTH_SIDE[0] < u[1] < NORTH_SIDE[1]:
            if ("in", u, v) not in self.cache:
                near = self.parallels(u, v)
                if len(near) >= 2: self.cache["in", u, v] = math.dist(u, v) * (1 if sum(o > 0 for o in near) == 1 else 2.5)
                else: self.cache["in", u, v] = None
            if self.cache["in", u, v] is not None: return self.cache["in", u, v] * (8 if (v, u) in self.used else 1)
        if (u, v) not in self.cache:
            d = math.dist(u, v); tx, tz = (v[0] - u[0]) / d, (v[1] - u[1]) / d
            wrong = False
            for o in (4, 8.5, 12.5):   # a parallel track on the right means this is the wrong one
                for i in self.tree.query(Point((u[0] + v[0]) / 2 - tz * o, (u[1] + v[1]) / 2 + tx * o), predicate="dwithin", distance=2.2):
                    a, b = self.segs[i].coords
                    if abs((b[0] - a[0]) * tx + (b[1] - a[1]) * tz) > 0.9 * math.dist(a, b): wrong = True
            self.cache[u, v] = d * (2.5 if wrong else 1)
        return self.cache[u, v] * (8 if (v, u) in self.used else 1)

    def candidates(self, p):
        out = {}
        for r in (28, 60, 140):
            for i in self.tree.query(Point(p).buffer(r), predicate="intersects"):
                a, b = self.segs[i].coords
                d = self.segs[i].distance(Point(p))
                out[a, b] = out[b, a] = d
            if out: return out
        raise SystemExit(f"no track at {p}")

    def hop(self, start, goal):
        """Cheapest paths from the states in `start` {state: cost} to each state of `goal`."""
        best = dict(start); prev = {}; q = [(c, s) for s, c in start.items()]; heapq.heapify(q)
        left, done = set(goal), {}
        while q and left:
            d, s = heapq.heappop(q)
            if d > best[s]: continue
            if s in left and (s in prev or s not in start): left.discard(s); done[s] = d
            u, v = s; l = math.dist(u, v)
            for w in self.adj[v]:
                m = math.dist(v, w)
                if ((v[0] - u[0]) * (w[0] - v[0]) + (v[1] - u[1]) * (w[1] - v[1])) / (l * m) < 0.766: continue
                n = d + self.cost(v, w)
                if n < best.get((v, w), 1e18): best[v, w] = n; prev[v, w] = s; heapq.heappush(q, (n, (v, w)))
        return done, prev

    def route(self, points):
        cand = [self.candidates(p) for p in points]
        cost = {s: 6 * d for s, d in cand[0].items()}
        back = []
        for i, c in enumerate(cand[1:], 1):
            done, prev = self.hop(cost, c)
            if not done: raise SystemExit(f"no way from {points[i - 1]} to {points[i]}")
            cost = {s: v + 6 * c[s] for s, v in done.items()}
            back.append((prev, set(cand[i - 1])))
        s = min(cost, key=cost.get); path = [s]
        for prev, starts in reversed(back):
            s = path[-1]
            first = True
            while first or s not in starts:
                s = prev[s]; path.append(s); first = False
        path = path[::-1]
        for u, v in path: self.used.add((u, v))
        return [path[0][0]] + [s[1] for s in path]


def thin(pts, tol=0.12):   # Douglas-Peucker in x, z and (weighted) height
    a = np.array(pts) * (1, 1, 8)
    keep = np.zeros(len(a), bool); keep[[0, -1]] = True
    stack = [(0, len(a) - 1)]
    while stack:
        i, j = stack.pop()
        if j <= i + 1: continue
        d = a[j] - a[i]; n = d @ d or 1
        t = np.clip((a[i + 1:j] - a[i]) @ d / n, 0, 1)
        e = np.linalg.norm(a[i + 1:j] - a[i] - np.outer(t, d), axis=1)
        k = int(e.argmax())
        if e[k] > tol: keep[i + 1 + k] = True; stack += [(i, i + 1 + k), (i + 1 + k, j)]
    return [p for p, k in zip(pts, keep) if k]


def corridor():
    """Points along every line, station to station: regions there are built even outside the city limits."""
    out = []
    for *_, seq in RUNS:
        for (_, x0, z0), (_, x1, z1) in zip(seq, seq[1:]):
            n = math.ceil(math.dist((x0, z0), (x1, z1)) / 100) + 1
            out += [(x0 + (x1 - x0) * i / n, z0 + (z1 - z0) * i / n) for i in range(n + 1)]
    return out


# walls of station houses that are not the usual brick or concrete
HOUSE = {"95th/Dan Ryan": 0xA6343A, "Howard": 0xDDE0E2, "Wilson": 0xD8CCB4, "Conservatory-Central Park Drive": 0xE4E6E0,
         "35th-Bronzeville-IIT": 0x8E6A4A, "Belmont": 0xA05A40, "Fullerton": 0x9A4632, "Midway": 0xA8ACAE,
         "Garfield": 0x9AA0A4, "54th/Cermak": 0x8E5A44}


CLEAR = 4.5   # headroom over a roadway (region.py)

# canopy posts: the colour of the steel they belong to (stations.js draws the roof in it), round where the real ones are
POSTS = {"Wilson": 0xEEF0F0, "95th/Dan Ryan": 0x8C949A, "Howard": 0xB6BCC0, "Midway": 0xE4E6E6, "Belmont": 0xD6DADE,
         "Fullerton": 0xD6DADE, "Garfield": 0xD8DCDC, "Damen": 0x55504A, "35th-Bronzeville-IIT": 0x3C4448, "Morgan": 0xC8CED0,
         "Cermak-McCormick Place": 0xD8DCDE}
ROUND = {"Wilson"}
def post_colour(st):
    if st["name"] in POSTS: return POSTS[st["name"]]
    if st["type"] == "median" or "Red" in st["lines"]: return 0xECEEEE
    if "Brown" in st["lines"]: return 0x5A3A2E
    if "Green" in st["lines"]: return 0x6A7478
    return 0x9AA2A8

NORTH_SIDE = (-14600, -3400)   # z of Howard and of a little south of Fullerton

# station houses the map draws as a hut or not at all, at their real size: offset from the station point (east, south),
# length along the track, width across it, height, the side its doors are on (-1 north, 1 south), a style of its own
# in stations.js. Under the deck they stay below it.
PLAN = {"Belmont/Red": [(0, 2, 20, 22, 5.8, -1, None)],       # the 2009 house under all four tracks, south of the avenue
        "Fullerton/Red": [(0, 0, 20, 22, 5.8, -1, None)],
        "Garfield/Green": [(-9, 92, 12, 14, 5.8, -1, "Garfield/1892")]}   # the old house across the boulevard from the modern one
# glass headhouses over subway entrances: width (east), depth, height
PAVILION = {"Logan Square": (10, 7, 4.2), "O'Hare": (16, 10, 4.5)}

def build(D, segs, L, out_js, ways=()):
    """ways: every road strip of the map as (line, half width), alleys included."""
    """segs: all road and rail segments (rows), L: cta.build's result. Returns what region.build needs on top of L; writes out_js."""
    # ---------- stations ----------
    pts = [((r["names"] or {}).get("primary"), r["g"].centroid) for r in
           rows(table(f"{D}/d_infra.parquet", columns=["names", "class", "geometry", "bbox"], extra=pc.field("class") == "subway_station"))]
    stations = [dict(s, type="elevated", floor=7.6) for s in L["stations"]]
    index = {(s["name"], s["x"], s["z"]): i for i, s in enumerate(stations)}
    for s in stations: s["lines"] = []
    runs = []
    for name, color, dest, seq in RUNS:
        ids = []
        for nm, x, z in seq:
            if (nm, x, z) not in index:
                near = [(p.distance(Point(x, z)), p) for n, p in pts if n == nm and p.distance(Point(x, z)) < 250]
                if not near: raise SystemExit(f"no station {nm} at {x},{z} in the data")
                p = min(near, key=lambda q: q[0])[1]
                key = (nm, round(p.x), round(p.y))
                if key not in index:
                    index[key] = len(stations)
                    stations.append(dict(name=nm, x=round(p.x), z=round(p.y), lines=[], platforms=[], stairs=[], houses=[], gen=True))
                index[nm, x, z] = index[key]
            ids.append(index[nm, x, z])
        runs.append((name, color, dest, ids))

    # ---------- heights and routes ----------
    E = network(segs)
    Y = heights(E, stations)
    R = Router(E)
    done, lines, stops = {}, [], []
    for name, color, dest, ids in runs:
        R.inner = name == "Red"
        q = R.route([(stations[i]["x"], stations[i]["z"]) for i in ids])
        R.inner = False
        for end, i in ((0, ids[0]), (-1, ids[-1])):   # a train waits with its whole length at a terminal: track runs on 85 m past it
            st_ = Point(stations[i]["x"], stations[i]["z"])
            head = LineString(q[:60] if end == 0 else q[-60:])
            have = head.project(st_) if end == 0 else head.length - head.project(st_)
            want = 100 if end == 0 else 85   # the stop mark lies ahead of the station's middle
            if have < want:
                a, b = (q[min(3, len(q) - 1)], q[0]) if end == 0 else (q[max(-4, -len(q))], q[-1])
                d = math.dist(a, b)
                more = (b[0] + (b[0] - a[0]) / d * (want - have), b[1] + (b[1] - a[1]) / d * (want - have))
                Y[more] = Y[b]
                q = [more] + q if end == 0 else q + [more]
        xyz = thin([(x, z, Y[x, z]) for x, z in q], 0.35)
        if name == "Pink":   # the arriving route would cross over beside 54th/Cermak's platform: keep it straight to the end
            (ax, az, _), (bx, bz, by) = xyz[-2], xyz[-1]
            if math.dist((ax, az), (-10801, 4125)) < 30 and bx < ax: xyz[-1] = (bx, az, by)
        ln = LineString([(p[0], p[1]) for p in xyz])
        lines.append(dict(name=name, color=color, dest=dest, xyz=xyz, line=ln))
        s, mine = 0.0, []
        samples = np.arange(0, ln.length, 2.0)
        P = shapely.get_coordinates(shapely.line_interpolate_point(ln, samples))
        for i in ids:
            d = np.hypot(P[:, 0] - stations[i]["x"], P[:, 1] - stations[i]["z"])
            after = np.nonzero((samples >= s) & (d < 170))[0]
            if not len(after): raise SystemExit(f"{name}: {stations[i]['name']} is not on the route")
            stop = after[after < after[0] + 200]
            k = stop[d[stop].argmin()]
            s = float(samples[k]); mine.append((i, round(s, 1)))
            if name not in stations[i]["lines"]: stations[i]["lines"].append(name)
            s += 100
        stops.append(mine)
        print(name, "->", dest, "km", round(ln.length / 1000, 1), "stops", len(mine), flush=True)

    def height(k, s):   # track height of line k at distance s
        a = lines[k]["xyz"]
        cum = lines[k].setdefault("cum", np.concatenate(([0], np.cumsum(np.hypot(*np.diff(np.array(a)[:, :2], axis=0).T)))))
        return float(np.interp(s, cum, [p[2] for p in a]))

    # ---------- station kinds ----------
    zone = shapely.union_all(EMBANK)
    fast = STRtree([s["g"] for s in segs if s["subtype"] == "road" and s["class"] == "motorway"])
    at = collections.defaultdict(list)
    for k, mine in enumerate(stops):
        for i, s in mine: at[i].append((k, s))
    for i, st in enumerate(stations):
        if not st.get("gen"): continue
        y = float(np.median([height(k, s) for k, s in at[i]]))
        p = Point(st["x"], st["z"])
        st["type"] = ("subway" if y < -3 else "embankment" if y > 3 and zone.contains(p) else "elevated" if y > 3
                      else "median" if len(fast.query(p.buffer(45), predicate="intersects")) else "street")
        st["y"] = y
        st["floor"] = round(y + 1.0, 1)

    # ---------- what stands around the stations ----------
    tree = STRtree([p for p in (Point(s["x"], s["z"]) for s in stations)])
    bt = table(f"{D}/d_building.parquet", columns=["geometry", "id", "class", "subtype", "names", "height", "num_floors", "is_underground"])
    geo = to_m(shapely.from_wkb(bt.column("geometry").to_numpy(zero_copy_only=False)))
    centre = shapely.centroid(geo)
    near = np.unique(tree.query(centre, predicate="dwithin", distance=220)[0])
    houses_tree = STRtree(geo[near])
    info = bt.drop_columns(["geometry"]).take(near).to_pylist()
    del bt
    decided, used, listing = {}, set(), []   # building id -> "drop" / "house" / "canopy"
    roads_ = list(ways) or [(s["g"], WIDTH[s["class"]] / 2) for s in segs if s["subtype"] == "road" and s["class"] in WIDTH and s["g"].geom_type == "LineString"]
    road_tree = STRtree([g for g, _ in roads_])
    def clear_ground(g):
        if len(houses_tree.query(g, predicate="intersects")): return False
        return not any(roads_[j][0].distance(g) < roads_[j][1] + 0.3 for j in road_tree.query(g.buffer(25), predicate="intersects"))
    wet = [r["g"] for r in rows(table(f"{D}/d_water.parquet", columns=["names", "class", "geometry", "bbox"])) if is_water(r)]
    hit = STRtree(wet).query([Point(s["x"], s["z"]).buffer(200) for s in stations], predicate="intersects")[1]
    water = shapely.union_all([shapely.make_valid(wet[j]) for j in np.unique(hit)])
    shapely.prepare(water)
    def spot(x, z, w, d, avoid):   # the free rectangle nearest to (x, z)
        for r in range(4, 90, 3):
            for a in range(0, 360, 30):
                cx, cz = x + r * math.cos(math.radians(a)), z + r * math.sin(math.radians(a))
                g = box(cx - w / 2, cz - d / 2, cx + w / 2, cz + d / 2)
                if not avoid.intersects(g) and not water.intersects(g) and clear_ground(g.buffer(0.8)): return cx, cz, g
        return x + 6, z + 6, box(x + 6 - w / 2, z + 6 - d / 2, x + 6 + w / 2, z + 6 + d / 2)

    # what the trains really follow: the finished routes, in short pieces with their height
    low, lowy, seen = [], [], set()
    for l in lines:
        a = l["xyz"]
        for p, q in zip(a, a[1:]):
            d = math.dist(p[:2], q[:2]); n = max(1, math.ceil(d / 8))
            for k in range(n):
                u, v = [(p[0] + (q[0] - p[0]) * j / n, p[1] + (q[1] - p[1]) * j / n) for j in (k, k + 1)]
                y = p[2] + (q[2] - p[2]) * (k + .5) / n
                key = (round(u[0]), round(u[1]), round(v[0]), round(v[1]), round(y))
                if y > -4 and u != v and key not in seen: seen.add(key); low.append(LineString((u, v))); lowy.append(y)
    all_tracks = STRtree(low)
    def envelope(g, y0, y1):   # does g (between heights y0 and y1) meet a train?
        out = []
        for j in all_tracks.query(g.buffer(IN), predicate="intersects"):
            y = lowy[j]
            if y1 > y + 0.3 and y0 < y + 4.3: out.append(low[j].buffer(IN - 0.02, quad_segs=2))
        return shapely.union_all(out) if out else None

    outlines = [r["g"] for r in rows(table(f"{D}/d_infra.parquet", columns=["class", "geometry", "bbox"], extra=pc.field("class") == "platform")) if r["g"].geom_type == "Polygon"]
    outline_tree = STRtree(outlines)
    def mapped(ln, s, side):
        """(length, width) of the platform the map draws along track `ln` at s on that side, or None."""
        sub = shapely.ops.substring(ln, max(0, s - 150), min(ln.length, s + 150))
        zone_ = shapely.make_valid(strip(ln, max(0, s - 90), min(ln.length, s + 90), side * 0.2, side * 11))
        best = None
        for j in outline_tree.query(zone_, predicate="intersects"):
            g = outlines[j]
            near = g.distance(sub)
            if near > 3.8 or g.intersection(zone_).area < 0.5 * g.area: continue   # beyond the next track
            a = [sub.project(Point(p)) - min(150, s) for p in g.exterior.segmentize(3).coords]
            length = max(a) - min(a)
            if length < 60 or min(a) > 30 or max(a) < -30: continue
            if best is None or near < best[0]: best = (near, length, g.area / length)
        return best and best[1:]
    sizes = []   # (station, lines, island, width, length, mapped length or None, mapped width or None)

    boxes, trim_hi, trim_lo, stair_g, missing, gaps = [], [], [], [], [], []
    moved_, in_road_left = [], []
    def box_(lo, hi, col, g, st=0):
        for p in polys(g):
            for q in unholed(p):
                if q.area > 0.02: boxes.append((round(lo, 1), round(hi, 1), col, st, q))

    def put_house(st, g, top, nm, base=0, style=None):
        """Walls go into the city (plain: no shop fronts); doors, glass, roof edge and sign are drawn by stations.js."""
        col = 0x8A4434 if style else HOUSE.get(st["name"], [0x8E4636, 0x96503A, 0x7C8288, 0xB8B4AC][sum(map(ord, st["name"])) % 4])
        box_(base, top, col, g)
        ring = shapely.geometry.polygon.orient(g, 1).exterior.coords[:-1]
        st["houses"].append(dict(kind="poly", ring=[round(v, 1) for p in ring for v in p], y1=round(top, 1), c=col, **({"y0": base} if base else {}), **({"style": style} if style else {})))
        if not base: trim_lo.append(g); stair_g.append(g)

    # ---------- platforms ----------
    for i, st in enumerate(stations):
        if not st.get("gen"): continue
        if st["type"] == "subway":
            hall = PAVILION.get(st["name"]) if "Blue" in st["lines"] else None
            cx, cz, g = spot(st["x"], st["z"], hall[0] + 1, hall[1] + 1, Polygon()) if hall else spot(st["x"], st["z"], 6.0, 3.0, Polygon())
            st["underground"] = True
            if hall:   # open towards the head of the stairs (+x), glass on the other three sides
                pw, pd, ph = hall
                for x0, z0, x1, z1 in ((-pw / 2, -pd / 2, pw / 2, -pd / 2 + 0.15), (-pw / 2, pd / 2 - 0.15, pw / 2, pd / 2), (-pw / 2, -pd / 2, -pw / 2 + 0.15, pd / 2)):
                    box_(0, ph, 0x8FB4C0, box(cx + x0, cz + z0, cx + x1, cz + z1))
                box_(ph, ph + 0.35, 0xD8DCE0, box(cx - pw / 2 - 0.4, cz - pd / 2 - 0.4, cx + pw / 2 + 0.4, cz + pd / 2 + 0.4))
                st["pavilion"] = dict(w=pw, d=pd, h=ph)
                g = box(cx - pw / 2, cz - pd / 2, cx + pw / 2, cz + pd / 2)
            for x0, z0, x1, z1 in ((-2.5, -1.2, 2.5, -1.05), (-2.5, 1.05, 2.5, 1.2), (-2.5, -1.05, -2.35, 1.05)):
                box_(0, 1.2, 0x2F4438, box(cx + x0, cz + z0, cx + x1, cz + z1))
            box_(0, 3.0, 0x2F4438, box(cx + 2.7, cz + 1.3, cx + 2.9, cz + 1.5))
            st["entrance"] = dict(x=round(cx, 1), z=round(cz, 1), yaw=round(math.pi / 2, 3))
            st["stairs"] = [dict(x=round(cx + (hall[0] / 2 + 0.6 if hall else 3.2), 1), z=round(cz, 1))]
            trim_lo.append(g); stair_g.append(g)
            continue
        F, y = st["floor"], st["y"]
        solid_lo = F - 1.4 if st["type"] == "elevated" else 0
        floor_col = 0x87776A if st["type"] == "elevated" else 0xA9A59C
        rail_col = [0x8C9498, 0x5C6E66, 0x6E3028, 0x4A5A6A, 0xD4D8DA][i % 5]
        tracks = []
        for k, s in at[i]:
            ln = lines[k]["line"]
            tracks.append((k, s, ln, shapely.ops.substring(ln, max(0, s - 130), min(ln.length, s + 130))))
        lens = [180]
        built = []
        for k, s, ln, _ in tracks:
            x, z, tx, tz = frame(ln, s)
            def gap(side):
                best = 99.0
                for a in (-30, 0, 30):
                    fx, fz, ux, uz = frame(ln, max(0, min(ln.length, s + a)))
                    ray = LineString([(fx - uz * side * 1.5, fz + ux * side * 1.5), (fx - uz * side * 18, fz + ux * side * 18)])
                    for _k, _s, _l, sub in tracks:
                        hit = ray.intersection(sub)
                        if not hit.is_empty: best = min(best, math.dist((fx, fz), shapely.get_coordinates(hit)[0])) if a == 0 or best < 99 else best
                return best
            g_ = {1: gap(1), -1: gap(-1)}
            drawn = {sd: m for sd in (-1, 1) for m in [mapped(ln, s, sd)] if m}
            # between two tracks and no wider than the space there: an island; otherwise a platform of this track's own
            between = [sd for sd in (-1, 1) if 5.6 <= g_[sd] <= 16 and (not drawn or sd in drawn and g_[sd] - 2 * IN <= drawn[sd][1] + 3.5)]
            if between:
                side = min(between, key=lambda sd: g_[sd]); w = min(12.8, g_[side] - 2 * IN); island = 1
            elif drawn:
                side = min(drawn, key=lambda sd: (g_[sd] < 5.6, sd)); w = round(min(6.5, max(2.8, drawn[side][1])), 1); island = 0
            else:
                side = 1 if g_[1] > 5.6 else -1; w = 3.2; island = 0
            found = drawn.get(side)
            # as long as the map draws it (a train is 8 cars at most)
            length = round(min(200, max(100, found[0]))) if found else 130
            half = length / 2
            s = max(half, min(ln.length - half, s))
            poly = strip(ln, s - half, s + half, side * IN, side * (IN + w))
            poly = shapely.make_valid(poly)
            env = envelope(poly, solid_lo, F)
            if env is not None: poly = poly.difference(env)
            if any(poly.intersection(q["poly"]).area > 0.3 * poly.area for q in built): continue
            built.append(dict(k=k, s=s, ln=ln, side=side, w=w, island=island, poly=poly, len=length))
            sizes.append((st["name"], "/".join(st["lines"]), island, round(w, 1), length, found and round(found[0]), found and round(found[1], 1)))

        # A platform serves both directions, and the two tracks are not quite parallel (nor is each route of a
        # terminal): wherever a track stops here, the floor reaches its edge beside the platform it faces.
        for k, s, ln, _ in tracks:
            for side in (1, -1):
                lip = strip(ln, max(0, s - 100), min(ln.length, s + 100), side * IN, side * (IN + 1.6))
                lip = shapely.make_valid(lip)
                env = envelope(lip, solid_lo, F)
                if env is not None: lip = lip.difference(env)
                for q in built:
                    if lip.intersection(q["poly"].buffer(0.15)).area > 4:
                        half = q["len"] / 2   # alongside the platform only: the stairs start past its ends
                        q.setdefault("lips", []).append(lip.intersection(strip(q["ln"], q["s"] - half, q["s"] + half, -24, 24)))
                        break

        others = shapely.union_all([q["poly"] for q in built])
        here, first_step = [], len(stair_g)
        near_ = road_tree.query(Point(st["x"], st["z"]).buffer(220), predicate="intersects")
        street = shapely.union_all([roads_[j][0].buffer(roads_[j][1] + 0.45, quad_segs=2) for j in near_])
        shapely.prepare(street)
        for q in built:
            ln, s, side, w, island, half = q["ln"], q["s"], q["side"], q["w"], q["island"], q["len"] / 2
            def at_(a, o, ln=ln, s=s, side=side):
                x, z, tx, tz = frame(ln, max(0, min(ln.length, s + a)))
                return (x - tz * o * side, z + tx * o * side)
            def band(a0, a1, o0, o1, ln=ln, s=s, side=side):
                a0, a1 = max(a0, 0.2 - s), min(a1, ln.length - 0.2 - s)
                return strip(ln, s + a0, s + a1, side * o0, side * o1) if a1 - a0 > 0.05 else Polygon()
            flights, taken, holes, gaps_, mine_ = [], [], [], [], []
            N = math.ceil((F - 0.05) / 0.38)   # from road level (0): a foot may land on a street
            wd = min(2.2, w - 0.6)
            o0 = IN + (w - wd) / 2 if island else IN + 0.3
            def flight(a_top, e, o0, wd):   # treads from the floor at a_top down towards direction e
                for n in range(N):
                    h = round(F * (N - n) / N, 1)
                    a0, a1 = sorted((a_top + e * RUN * n, a_top + e * RUN * (n + 1)))
                    box_(max(0, h - 0.5) if st["type"] == "elevated" and h > 1.3 else 0, h, 0x6E6A64, band(a0, a1, o0, o0 + wd))
                a_foot = a_top + e * N * RUN
                foot, top = at_(a_foot, o0 + wd / 2), at_(a_top, o0 + wd / 2)
                flights.append([round(v, 2) for v in (*foot, *top, wd, 0.12, F)])
                end = at_(a_foot + e * 0.6, o0 + wd / 2)
                st["stairs"].append(dict(x=round(end[0], 1), z=round(end[1], 1)))
            def fits(a_top, e, o):   # room for a flight: on the line, clear of trains, platforms and water
                a_foot = a_top + e * N * RUN
                if s + a_foot < 1 or s + a_foot > ln.length - 1: return False
                whole = band(*sorted((a_top + e * 0.05, a_foot)), o, o + wd)
                hit = envelope(whole, 0, F)
                return not ((hit is not None and hit.intersection(whole).area > 0.3) or water.intersects(whole.buffer(1.5)) or
                            (o == o0 and abs(a_top) >= half and whole.intersects(others.buffer(-0.3))) or (o != o0 and whole.intersects(others)))
            def low_part(a_top, e, o):   # where a flight and the step off it are solid below the headroom of a road
                n0 = next((n for n in range(N) if F * (N - n) / N < CLEAR + 0.5), 0) if st["type"] == "elevated" else 0
                return band(*sorted((a_top + e * RUN * n0, a_top + e * (RUN * N + 0.9))), o - 0.05, o + wd + 0.05)
            def road_area(g): return street.intersection(g).area if street.intersects(g) else 0.0
            def off_road(end):
                """Where the flight from this end of the platform (or one led there by a walkway or a bridge across to
                the pavement) comes down clear of every roadway: (top along, direction, offset) with the least detour."""
                a_end = end * half
                if fits(a_end, end, o0) and road_area(low_part(a_end, end, o0)) < 0.2: return a_end, end, o0
                cand = [(abs(k), k, end, 0.0) for k in range(-int(2 * half - N * RUN - 1), 31, 2) if k]
                if not island:   # sideways, over the kerb: beyond the platform's outer edge
                    first = IN + w + 0.25 - o0
                    cand += [(6 + 2 * (first + x) + abs(a - a_end) * 0.4, a - a_end, d, first + x)
                             for x in range(0, 22) for a in range(int(-half) + 3, int(half) - 2, 6) for d in (end, -end)]
                best = None
                for cost, k, d, off in sorted(cand):
                    if best and cost >= best[0]: break
                    a_top, o = a_end + (end * k if off == 0 else k), o0 + off
                    if road_area(low_part(a_top, d, o)) >= 0.2: continue
                    if F < CLEAR + 0.25:   # a low platform: the way to the stairs stands on the ground too
                        way_ = (band(*sorted((a_top - d * 1.8, a_top)), IN + w - 0.1, o + wd) if off else
                                band(*sorted((a_end, a_top)), o, o + wd) if end * k > 0 else Polygon())
                        if road_area(way_) >= 0.2: continue
                    foot = band(*sorted((a_top, a_top + d * (N * RUN + 0.9))), o - 0.3, o + wd + 0.3)
                    if any(foot.intersects(t) for t in mine_) or not fits(a_top, d, o): continue
                    if off == 0 and end * k > 0 and envelope(band(*sorted((a_end, a_top)), o, o + wd), F - 0.3, F) is not None: continue
                    built_on = len(houses_tree.query(foot.buffer(-0.2), predicate="intersects")) > 0
                    total = cost + (25 if built_on else 0)
                    if best is None or total < best[0]: best = (total, a_top, d, o)
                return best[1:] if best else None
            def overpass(end):
                """An island platform over a street: stairs up to a bridge above the trains, across to the pavement and down."""
                H = F + 4.6
                wu = min(1.6, max(1.1, w / 2 - 1.1))
                om = IN + w / 2 - wu - 0.3                 # beside the canopy posts
                a_t = end * (half - 1.0)
                n1, n2 = math.ceil((H - F) / 0.36), math.ceil((H - 0.05) / 0.38)
                a_up = a_t - end * n1 * RUN
                best = None
                for x in range(0, 24):
                    for od in (IN + w + IN + 0.6 + x, -(IN + 0.6 + x) - wd):
                        for dd in (end, -end):
                            top = a_t + end * 1.8 if dd == end else a_t
                            foot_a = top + dd * n2 * RUN
                            if best or s + foot_a < 1 or s + foot_a > ln.length - 1: continue
                            solid = band(*sorted((top + dd * RUN * next(n for n in range(n2) if H * (n2 - n) / n2 < CLEAR + 0.5), foot_a + dd * 0.9)), od - 0.05, od + wd + 0.05)
                            if road_area(solid) >= 0.2: continue
                            whole = band(*sorted((top + dd * 0.05, foot_a)), od, od + wd)
                            hit = envelope(whole, 0, H)
                            if (hit is not None and hit.intersection(whole).area > 0.3) or water.intersects(whole) or any(whole.intersects(t) for t in mine_) or whole.intersects(others): continue
                            best = (od, dd, top)
                if not best: return False
                od, dd, top = best
                for n in range(n1):
                    h = round(F + (H - F) * (n + 1) / n1, 1)
                    box_(round(h - 0.5, 1), h, 0x6E6A64, band(*sorted((a_up + end * RUN * n, a_up + end * RUN * (n + 1))), om, om + wu))
                flights.append([round(v, 2) for v in (*at_(a_up, om + wu / 2), *at_(a_t, om + wu / 2), wu, F, H)])
                a0, a1 = sorted((a_t, a_t + end * 1.8))
                o0_, o1_ = min(om, od), max(om + wu, od + wd)
                deck_g = band(a0, a1, o0_, o1_)
                box_(H - 0.25, H, floor_col, deck_g); trim_hi.append(deck_g)
                for edge, opening in ((a_t, [(om, om + wu)] + ([(od, od + wd)] if dd != end else [])), (a_t + end * 1.8, [(od, od + wd)] if dd == end else [])):
                    a_ = min(max(edge - 0.06, a0), a1 - 0.12)
                    at_o = o0_
                    for g0, g1 in sorted(opening) + [(o1_, o1_)]:
                        if g0 - at_o > 0.2: box_(H + 0.7, H + 1.1, rail_col, band(a_, a_ + 0.12, at_o, g0))
                        at_o = max(at_o, g1)
                for o_ in (o0_, o1_ - 0.12): box_(H + 0.7, H + 1.1, rail_col, band(a0, a1, o_, o_ + 0.12))
                for n in range(n2):
                    h = round(H * (n2 - n) / n2, 1)
                    box_(round(h - 0.5, 1) if h > 1.3 else 0, h, 0x6E6A64, band(*sorted((top + dd * RUN * n, top + dd * RUN * (n + 1))), od, od + wd))
                foot_a = top + dd * n2 * RUN
                flights.append([round(v, 2) for v in (*at_(foot_a, od + wd / 2), *at_(top, od + wd / 2), wd, 0.12, H)])
                end_ = at_(foot_a + dd * 0.6, od + wd / 2)
                st["stairs"].append(dict(x=round(end_[0], 1), z=round(end_[1], 1)))
                mine_.append(band(*sorted((top, foot_a)), od - 0.1, od + wd + 0.1))
                taken.append(sorted((round(a_up, 1), round(a_t, 1))))
                landing = band(*sorted((top - dd * 0.2, foot_a + dd * 2.0)), od - 0.4, od + wd + 0.4)
                stair_g.append(landing); trim_lo.append(landing); trim_hi.append(landing)
                return True
            for e in (-1, 1):
                a_end = e * half
                found = off_road(e)
                if found is None:   # no way off the road: over the top, or the plain flight if there is room for it at all
                    if island and st["type"] != "subway" and fits(a_end, e, o0) and overpass(e): moved_.append(st["name"]); continue
                    if not fits(a_end, e, o0): continue
                    found = (a_end, e, o0); in_road_left.append(st["name"])
                a_top, d, o = found
                flight(a_top, d, o, wd)
                mine_.append(band(*sorted((a_top, a_top + d * N * RUN)), o - 0.1, o + wd + 0.1))
                deck_g = []
                if o != o0:   # a bridge from the platform's edge out to the head of the stairs
                    moved_.append(st["name"])
                    a0, a1 = sorted((a_top - d * 1.8, a_top))
                    deck_g.append(band(a0, a1, IN + w - 0.1, o + wd))
                    for r_ in (band(a0, a0 + 0.12, IN + w, o + wd) if d > 0 else band(a1 - 0.12, a1, IN + w, o + wd),
                               band(a1 - 0.12, a1, IN + w, o) if d > 0 else band(a0, a0 + 0.12, IN + w, o), band(a0, a1, o + wd - 0.12, o + wd)):
                        box_(F + 0.7, F + 1.1, rail_col, r_)
                    gaps_.append((a0, a1))
                elif (a_top - a_end) * e > 0.05:   # a walkway on from the end of the platform
                    moved_.append(st["name"])
                    a0, a1 = sorted((a_end - e * 0.1, a_top))
                    deck_g.append(band(a0, a1, o, o + wd))
                    for o_ in (o, o + wd - 0.12): box_(F + 0.7, F + 1.1, rail_col, band(a0, a1, o_, o_ + 0.12))
                elif (a_end - a_top) * e > 0.05:   # inside the platform: an opening in it
                    moved_.append(st["name"])
                    stop_ = a_end + e * 0.1
                    if st["type"] == "elevated" and F > 6:   # the floor closes again once there is headroom under it
                        down = a_top + d * RUN * math.ceil(N * 0.6)
                        if (stop_ - down) * e > 0: stop_ = down
                    hole = band(*sorted((a_top, stop_)), o, o + wd)
                    holes.append(hole); taken.append(sorted((round(a_top, 1), round(min(stop_, a_end, key=lambda v: v * e), 1))))
                for g_ in deck_g:
                    box_(0 if F < 2.5 else F - 0.25, F, floor_col, g_); trim_hi.append(g_)
                landing = band(*sorted((a_top - d * 0.2, a_top + d * (N * RUN + 2.0))), o - 0.4, o + wd + 0.4)   # and room to step off
                stair_g.append(landing); trim_lo.append(landing); trim_hi.append(landing)
            if not flights:   # no room past the ends: the stair goes down through the platform instead
                width = min(1.8, w - 1.1)
                out_ = IN + (w - width) / 2 if island else IN + w - width - 0.1
                for e in (-1, 1):
                    a_top = e * (half - 0.5 - N * RUN)
                    hole = band(*sorted((a_top, e * (half + 0.1))), out_, out_ + width)
                    holes.append(hole)
                    flight(a_top, e, out_, width)
                    for o in (out_ - 0.14, out_ + width + 0.02) if island else (out_ - 0.14,):
                        box_(F + 0.7, F + 1.1, rail_col, band(*sorted((a_top + e * 0.6, e * half)), o, o + 0.12))
                    landing = band(*sorted((a_top, e * (half + 1.5))), out_, out_ + width)
                    stair_g.append(landing); trim_lo.append(landing); trim_hi.append(landing)
                    taken.append(sorted((round(a_top, 1), round(e * half, 1))))
                if not flights: missing.append((st["name"], st["lines"]))
            slab = shapely.make_valid(shapely.union_all([q["poly"], *q.get("lips", [])]).buffer(0.02).buffer(-0.02))
            if holes: slab = shapely.make_valid(slab.difference(shapely.union_all(holes)))
            box_(solid_lo, F, floor_col, slab)
            rails = [] if island else [[-half, half]]
            for g0, g1 in sorted(gaps_):   # the railing opens where a bridge leaves
                rails = [r_ for a0, a1 in rails for r_ in ([a0, min(a1, g0)], [max(a0, g1), a1]) if r_[1] - r_[0] > 0.2]
            for a0, a1 in rails:
                rail = band(a0, a1, IN + w - 0.14, IN + w)
                hit = envelope(rail, F + 0.7, F + 1.1)   # a track that turns off across the platform edge
                box_(F + 0.7, F + 1.1, rail_col, rail if hit is None else rail.difference(hit))
            if st["name"] == "Garfield" and "Green" in st["lines"] and not holes and len(here) == 0:   # its white lift tower
                tower = band(half * 0.7, half * 0.7 + 3.0, IN + w + 0.8, IN + w + 3.8)
                if envelope(tower, 0, 13.5) is None:
                    box_(0, 13.5, 0xE8EAE8, tower); box_(13.5, 13.9, 0xA0A6AA, tower.buffer(0.3, join_style=2)); trim_lo.append(tower)
            cover = half * (0.45 + 0.1 * (i % 5))
            mid_o = IN + w / 2
            a = -cover + 1.5
            while a < cover - 1:
                post = Point(at_(a, mid_o)).buffer(.14, quad_segs=2) if st["name"] in ROUND else band(a - .12, a + .12, mid_o - .12, mid_o + .12)
                if envelope(post, F, F + 3.6) is None and not any(post.intersects(h) for h in holes): box_(F, F + 3.6, post_colour(st), post)
                a += 9
            benches, breaks = [], []
            for share in (-0.66, 0.66): 
                a = share * half; o = mid_o + (0.9 if island else w / 2 - 0.45)
                seat = band(a - .9, a + .9, o - .22, o + .22)
                if envelope(seat, F, F + 0.45) is not None or any(seat.intersects(h) for h in holes): continue
                benches.append(round(a, 1)); box_(F, F + 0.45, 0x8E9496, seat)
            signs = []
            for a in (-half * .55, -half * .1, half * .45):
                o = mid_o + 0.7 if island else IN + w - 0.22
                sx, sz = at_(a, o); qx, qz = at_(a, 0)
                signs.append(dict(x=round(sx, 2), y=round(F + 2.1, 1), z=round(sz, 2), yaw=round(math.atan2(qx - sx, qz - sz), 3)))
            x, z = at_(0, mid_o)
            tx, tz = frame(ln, s)[2:]
            plat = dict(x=round(x, 1), z=round(z, 1), dirx=round(tx, 3), dirz=round(tz, 3), len=q["len"], side=side, island=island,
                        w=round(w, 2), mid=round(mid_o if island else 1.8, 2), cover=round(cover, 1), floor=F,
                        axis=[round(v, 2) for n in range(21) for v in at_(-half + q["len"] * n / 20, 0)], edge=[round(IN + w, 2)] * 21,
                        rails=[[round(a, 1), round(b, 1)] for a, b in rails], taken=taken, flights=flights, signs=signs, benches=benches, breaks=breaks)
            st["platforms"].append(plat)
            (trim_hi if st["type"] == "elevated" else trim_lo).append(q["poly"])
            here.append(q)
        # What the map has of this station as "buildings" (its roofs, platforms, station houses, bus shelters) would be
        # drawn with shop fronts: roofs and platform outlines go (the stations have their own), station houses are
        # rebuilt as such below, shelters become thin canopies. Neighbours are left alone.
        real_houses = 0
        climb = shapely.union_all(stair_g[first_step:]).buffer(0.6)   # no house stands on the stairs
        steps_only = climb
        ways = []   # and a way through at the foot of each flight, so that no house walls it in
        for fx, fz, tx, tz, *_ in (f for p_ in st["platforms"] for f in p_["flights"]):
            l = math.dist((fx, fz), (tx, tz)) or 1
            dx, dz = (fx - tx) / l, (fz - tz) / l
            ways.append(Polygon([(fx + dx * a - dz * o, fz + dz * a + dx * o) for a, o in ((-0.3, -16), (2.3, -16), (2.3, 16), (-0.3, 16))]))
        climb = shapely.union_all([climb, *ways])
        if st["type"] == "embankment": gaps += ways   # underpasses through the bank
        planned = []
        for dx, dz, long_, wide, top, front, style in (p_ for l_ in st["lines"] for p_ in PLAN.get(f"{st['name']}/{l_}", [])):
            if not st["platforms"]: break
            ux, uz = st["platforms"][0]["dirx"], st["platforms"][0]["dirz"]
            cx, cz = st["x"] + dx, st["z"] + dz
            f = front if uz > 0 else -front   # the front edge is a touch the longest, so the doors and name go on it
            g = Polygon([(cx + ux * a - uz * b, cz + uz * a + ux * b) for a, b in [(e * long_ / 2, k * (wide / 2 + (0.3 if e == f else 0))) for e, k in ((-1, -1), (1, -1), (1, 1), (-1, 1))]])
            g = g.difference(climb)
            streets = [roads_[j][0].buffer(roads_[j][1] + 0.6, cap_style=2) for j in road_tree.query(g.buffer(9), predicate="intersects")]
            stand = [geo[near[j]] for j in houses_tree.query(g, predicate="intersects")   # neighbours that stay
                     if decided.get(info[j]["id"]) != "drop" and info[j]["class"] not in ("shelter", "roof", "train_station", "transportation")]
            g = g.difference(shapely.union_all([*streets, *[h_.buffer(0.3) for h_ in stand]])) if streets or stand else g
            env = envelope(g, 0, top)
            if env is not None: g = g.difference(env)
            for part in polys(shapely.make_valid(g.simplify(0.3))):
                for q in unholed(part):
                    if q.area < 30 or q.buffer(-2.0).is_empty: continue
                    put_house(st, q, top, "", style=style)
                    planned.append(q)
        planned_zone = shapely.union_all(planned).buffer(1)
        if here:
            plats = shapely.union_all([q["poly"] for q in here] + [l for q in here for l in q.get("lips", [])])
            zone = shapely.union_all([plats] + [low[j].buffer(2.5) for j in all_tracks.query(Point(st["x"], st["z"]).buffer(150))])
            shapely.prepare(zone)
            for j in houses_tree.query(Point(st["x"], st["z"]).buffer(125), predicate="intersects"):
                r, g = info[j], geo[near[j]]
                cls, sub, nm = r["class"], r["subtype"], (r["names"] or {}).get("primary") or ""
                if r["is_underground"] or r["id"] in decided or g.area < 1: continue
                over = g.intersection(zone).area / g.area if zone.intersects(g) else 0
                onplat = g.intersection(plats).area / g.area if over else 0
                ours = "CTA" in nm or nm.startswith(st["name"]) or over >= 0.05
                what = None
                if cls in ("shelter", "roof"): what = "drop" if over >= 0.05 else "canopy" if cls == "shelter" else None
                elif cls == "train_station" or (cls == "transportation" and sub == "transportation"):
                    if ours: what = "drop" if g.area < 40 else "house"
                elif cls is None and sub is None and g.area < 60 and g.intersects(steps_only): what = "drop"   # a hut on the stairs
                elif (cls is None and sub is None and onplat >= 0.3 and g.area < 800) or (onplat >= 0.5 and g.area < 60): what = "drop"
                if what == "house" and planned and g.intersects(planned_zone): what = "drop"   # drawn above, at its real size
                if not what: continue
                decided[r["id"]] = what
                listing.append((st["name"], "/".join(st["lines"]), what, cls or "unclassed", nm, round(g.area), round(over, 2)))
                if what != "house": continue
                c = g.centroid
                if st["type"] == "median" and over > 0.2 and g.area > 600:   # a terminal built over the tracks, at bridge height
                    shape = g.simplify(0.8).difference(climb)
                    env = envelope(shape, 5.8, 9.4)
                    if env is not None: shape = shape.difference(env)
                    for part in polys(shapely.make_valid(shape)):
                        for q in unholed(part):
                            if q.area < 80 or q.buffer(-2.0).is_empty: continue
                            put_house(st, q, 9.4, nm, base=5.8)
                            real_houses += 1
                            for p_ in st["platforms"]:   # posts down the middle of each platform carry it
                                off = p_["mid"] * p_["side"]
                                for k in range(2, 20, 3):
                                    x_, z_ = p_["axis"][k * 2] - p_["dirz"] * off, p_["axis"][k * 2 + 1] + p_["dirx"] * off
                                    post = box(x_ - .15, z_ - .15, x_ + .15, z_ + .15)
                                    if q.contains(Point(x_, z_)) and envelope(post, st["floor"], 5.8) is None: box_(st["floor"], 5.8, 0x8C949A, post)
                    continue
                under = st["type"] == "elevated" and over > 0.02   # a house below the tracks stays under the deck
                top = F - 1.6 if under else min(9.0, r["height"] or (r["num_floors"] or 0) * 3.6 or 4.6)
                shape = g.simplify(0.6).difference(climb)
                if not under: shape = shape.difference(plats.buffer((9.0 if st["type"] == "median" else 3.0) if over > 0.2 else 0.4))   # clear of the platform
                env = envelope(shape, 0, top)
                if env is not None: shape = shape.difference(env)
                streets = [roads_[j][0].buffer(roads_[j][1], cap_style=2) for j in road_tree.query(shape.buffer(25), predicate="intersects")]
                if streets: shape = shape.difference(shapely.union_all(streets))
                for part in polys(shapely.make_valid(shape)):
                    if part.area < 25: continue
                    for q in unholed(part):
                        if q.area < 25 or q.buffer(-2.0).is_empty: continue   # a sliver along the platform is no house
                        put_house(st, q, top, nm)
                        real_houses += 1
        # a station house on the pavement beside the line, where the map has none
        if st["platforms"] and not real_houses and not planned:
            avoid = shapely.union_all([others.buffer(1), climb] + [low[j] for j in all_tracks.query(Point(st["x"], st["z"]).buffer(150))]).buffer(3.5)
            cx, cz, g = spot(st["x"], st["z"], 9, 6, avoid)
            if math.dist((cx, cz), (st["x"], st["z"])) < 60:
                put_house(st, g, 4.4, "")

    # ---------- structure outside today's downtown box ----------
    dt = box(*DT)
    stairs_all = shapely.union_all(stair_g) if stair_g else Polygon()
    groups = collections.defaultdict(list)
    for (u, v), e in E.items():
        if e[0] == "T" and max(Y[u], Y[v]) < -4.5: continue
        m = ((u[0] + v[0]) / 2, (u[1] + v[1]) / 2)
        h = round((Y[u] + Y[v]) / 2 * 5) / 5
        seg = LineString((u, v))
        if -4.5 < h < -0.3:
            if in_dt(*m): continue
            groups["portal"].append(seg)
        elif h >= 0.8 and not in_dt(*m):
            bank = zone.contains(Point(m)) and not e[1]
            groups["bank" if bank else "deck", h].append(seg)
        if e[0] != "T" and not in_dt(*m): (trim_hi if h > 4 else trim_lo).append(seg.buffer(1.7))
    def cells(g):
        for p in polys(g):
            x0, z0, x1, z1 = p.bounds
            for cx in range(int(x0 // 256), int(x1 // 256) + 1):
                for cz in range(int(z0 // 256), int(z1 // 256) + 1):
                    yield from polys(p.intersection(box(cx * 256, cz * 256, cx * 256 + 256, cz * 256 + 256)))
    for seg, y in zip(low, lowy):
        m = seg.interpolate(0.5, normalized=True)
        if not in_dt(m.x, m.y): (trim_hi if y > 4 else trim_lo).append(seg.buffer(1.7))
    deck_tops = []
    for key, segs_ in groups.items():
        if key == "portal":
            u_ = shapely.union_all([s.buffer(2.6, cap_style="flat") for s in segs_])
            inner = shapely.union_all([s.buffer(2.3, cap_style="square") for s in segs_])
            walls = u_.difference(inner).simplify(0.2)
            env = envelope(walls, 0, 4.6)
            if env is not None: walls = walls.difference(env)
            for p in cells(walls): box_(0, 4.6, 0x8F8A80, p)
            roof = u_.simplify(0.3)
            high = envelope(roof, 4.4, 4.9)   # not over track that is already up
            if high is not None: roof = roof.difference(high)
            for p in cells(roof): box_(4.4, 4.9, 0x77736C, p)
            continue
        kind, h = key
        g = shapely.union_all([s.buffer(2.3 if kind == "deck" else 2.7, quad_segs=2) for s in segs_]).simplify(0.3)
        if not stairs_all.is_empty: g = g.difference(stairs_all.buffer(0.05))
        if kind == "bank" and gaps:   # open below, the track bed carries on over them
            holes_ = shapely.union_all(gaps)
            for p in cells(g.intersection(holes_)): box_(h - 0.8, h, 0x6E6858, p)
            g = g.difference(holes_)
        # nothing may stand in the way of a train on another level
        env = envelope(g, 0 if kind == "bank" else h - 1, h)
        if env is not None: g = g.difference(env)
        for p in cells(g):
            box_(0 if kind == "bank" else h - 1.0, h, 0x6E6858 if kind == "bank" else 0x5B4636, p)
        if kind == "deck" and h >= 2.5: deck_tops.append((h, g))
    road_nodes = collections.Counter(c["connector_id"] for s in segs if s["subtype"] == "road" and s["class"] in CLS for c in s["connectors"])
    ncol = 0
    for h, g in deck_tops:
        for p in polys(g):
            for ring in [p.exterior]:
                for n in range(int(ring.length // 30)):
                    q = ring.interpolate(n * 30 + 15)
                    sq = q.buffer(0.3, quad_segs=1)
                    if any(roads_[j][0].distance(q) < roads_[j][1] + 0.45 for j in road_tree.query(q.buffer(25), predicate="intersects")): continue
                    if envelope(sq, 0, h - 1) is not None and envelope(sq, 0, h - 1).intersects(sq): continue
                    if stairs_all.distance(q) < 0.8: continue
                    box_(0, h - 1.0, 0x54402F, box(q.x - .3, q.y - .3, q.x + .3, q.y + .3)); ncol += 1

    # ---------- src/cta.js ----------
    out = ["// Generated by tools/build_map.py --next (tools/cta.py, cta_city.py, stations.py). Metres, x east, z south.",
           "// STATIONS[i]: platforms, stairs, houses as before; type, floor (platform top), gen (generic or special design), underground.",
           "// LINES[j]: pts flat x,z; y rail-top height per point (floor = y + 1); tunnel [[s0,s1]]; dest; stops {station, s: metres along pts}.",
           "export const STATIONS = ["]
    for s in stations:
        s.pop("y", None)
        out.append("  " + json.dumps(s, separators=(",", ":")) + ",")
    out += ["];", "export const LINES = ["]
    for k, (l, st) in enumerate(zip(lines, stops)):
        a = l["xyz"]
        under, s, start = [], 0.0, 0.0 if a[0][2] < -3 else None
        for q, p in zip(a, a[1:]):   # the ranges end where the height (linear between points) crosses -3
            d = math.dist(q[:2], p[:2])
            if (q[2] < -3) != (p[2] < -3):
                c = s + d * (-3 - q[2]) / (p[2] - q[2])
                if start is None: start = c
                else: under.append([round(start), round(c)]); start = None
            s += d
        if start is not None: under.append([round(start), round(s)])
        out.append("  " + json.dumps(dict(name=l["name"], color=l["color"], dest=l["dest"], closed=False,
                   pts=[round(v, 1) for p in a for v in p[:2]], y=[round(p[2], 2) for p in a], tunnel=under,
                   stops=[dict(station=i, s=s) for i, s in st]), separators=(",", ":")) + ",")
    out.append("];")
    open(out_js, "w").write("\n".join(out) + "\n")
    pack.pack(out_js)
    with open(out_js.rsplit("/", 2)[0] + "/station-buildings.tsv", "w") as f:
        for row in listing: f.write("\t".join(map(str, row)) + "\n")
    print("4c: station buildings", collections.Counter(v for v in decided.values()), flush=True)
    types = collections.Counter(s["type"] for s in stations)
    with open(out_js.rsplit("/", 2)[0] + "/station-platforms.tsv", "w") as f:
        for row in sizes: f.write("\t".join(map(str, row)) + "\n")
    print("platforms sized from a mapped outline:", sum(r[5] is not None for r in sizes), "without one:", [(r[0], r[1]) for r in sizes if r[5] is None])
    print("stairs led off the road:", len(moved_), "left in it:", len(in_road_left), in_road_left)
    print("4c: stations", len(stations), dict(types), "platforms", sum(len(s["platforms"]) for s in stations), "no stairs", missing,
          "boxes", len(boxes), "columns", ncol, flush=True)
    over = shapely.union_all([p for lo, hi, col, sty, p in boxes if col in (0x87776A, 0xA9A59C)])
    return dict(boxes=boxes, trim=trim_hi, trim_low=trim_lo, stairs=stairs_all, platforms=over,
                skip={k for k, v in decided.items() if v != "canopy"}, canopy_ids={k for k, v in decided.items() if v == "canopy"})
