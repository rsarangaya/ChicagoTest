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
RUNS.append(("Purple", "#522398", "Loop", [("Howard", -3896, -14455)] + NORTH + CW + NORTH[::-1] + [("Howard", -3896, -14455)]))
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
    def key(p):   # points within 0.4 m are one node (cuts along a segment do not land exactly on each other)
        x, z = int(p[0] // 1), int(p[1] // 1)
        for i in (x, x - 1, x + 1):
            for j in (z, z - 1, z + 1):
                for q in cells.get((i, j), ()):
                    if math.dist(p, q) < 0.4: return q
        q = (round(p[0], 1), round(p[1], 1))
        cells.setdefault((x, z), []).append(q)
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
            q = [key(v) for v in shapely.segmentize(p, 8).coords]
            for u, v in zip(q, q[1:]):
                if u != v: E[min(u, v), max(u, v)] = [cls, "is_bridge" in fl]
    return E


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
            h = HIGH if h > 4.6 else LOW if -1 < h < 1.8 else DEEP if h < -5 else h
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
    return y


class Router(Tracks):
    def __init__(self, E):
        self.adj = collections.defaultdict(set)
        for u, v in E: self.adj[u].add(v); self.adj[v].add(u)
        segs = [LineString(k) for k in E]
        self.tree, self.segs, self.cache, self.used = STRtree(segs), segs, {}, set()

    def cost(self, u, v):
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


def build(D, segs, L, out_js):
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
        q = R.route([(stations[i]["x"], stations[i]["z"]) for i in ids])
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
    roads_ = [(s["g"], WIDTH[s["class"]] / 2) for s in segs if s["subtype"] == "road" and s["class"] in WIDTH and s["g"].geom_type == "LineString"]
    road_tree = STRtree([g for g, _ in roads_])
    def clear_ground(g):
        if len(houses_tree.query(g, predicate="intersects")): return False
        return not any(roads_[j][0].distance(g) < roads_[j][1] for j in road_tree.query(g.buffer(9), predicate="intersects"))
    wet = [r["g"] for r in rows(table(f"{D}/d_water.parquet", columns=["names", "class", "geometry", "bbox"])) if is_water(r)]
    hit = STRtree(wet).query([Point(s["x"], s["z"]).buffer(200) for s in stations], predicate="intersects")[1]
    water = shapely.union_all([shapely.make_valid(wet[j]) for j in np.unique(hit)])
    shapely.prepare(water)
    def spot(x, z, w, d, avoid):   # the free rectangle nearest to (x, z)
        for r in range(4, 90, 3):
            for a in range(0, 360, 30):
                cx, cz = x + r * math.cos(math.radians(a)), z + r * math.sin(math.radians(a))
                g = box(cx - w / 2, cz - d / 2, cx + w / 2, cz + d / 2)
                if not avoid.intersects(g) and not water.intersects(g) and clear_ground(g): return cx, cz, g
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

    boxes, trim_hi, trim_lo, stair_g, missing, gaps = [], [], [], [], [], []
    def box_(lo, hi, col, g, st=0):
        for p in polys(g):
            for q in unholed(p):
                if q.area > 0.02: boxes.append((round(lo, 1), round(hi, 1), col, st, q))

    def put_house(st, g, top, nm, base=0):
        """Walls go into the city (plain: no shop fronts); doors, glass, roof edge and sign are drawn by stations.js."""
        col = HOUSE.get(st["name"], [0x8E4636, 0x96503A, 0x7C8288, 0xB8B4AC][sum(map(ord, st["name"])) % 4])
        box_(base, top, col, g)
        ring = shapely.geometry.polygon.orient(g, 1).exterior.coords[:-1]
        st["houses"].append(dict(kind="poly", ring=[round(v, 1) for p in ring for v in p], y1=round(top, 1), c=col, **({"y0": base} if base else {})))
        if not base: trim_lo.append(g); stair_g.append(g)

    # ---------- platforms ----------
    for i, st in enumerate(stations):
        if not st.get("gen"): continue
        if st["type"] == "subway":
            cx, cz, g = spot(st["x"], st["z"], 6.0, 3.0, Polygon())
            st["underground"] = True
            for x0, z0, x1, z1 in ((-2.5, -1.2, 2.5, -1.05), (-2.5, 1.05, 2.5, 1.2), (-2.5, -1.05, -2.35, 1.05)):
                box_(0, 1.2, 0x2F4438, box(cx + x0, cz + z0, cx + x1, cz + z1))
            box_(0, 3.0, 0x2F4438, box(cx + 2.7, cz + 1.3, cx + 2.9, cz + 1.5))
            st["entrance"] = dict(x=round(cx, 1), z=round(cz, 1), yaw=round(math.pi / 2, 3))
            st["stairs"] = [dict(x=round(cx + 3.2, 1), z=round(cz, 1))]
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
            isl = [sd for sd in (-1, 1) if 5.6 <= g_[sd] <= 16]
            if isl:
                side = min(isl, key=lambda sd: g_[sd]); w = min(12.8, g_[side] - 2 * IN); island = 1
            else:
                side = 1 if g_[1] > 5.6 else -1; w = 3.2; island = 0
            length = 130
            half = length / 2
            s = max(half, min(ln.length - half, s))
            poly = strip(ln, s - half, s + half, side * IN, side * (IN + w))
            poly = shapely.make_valid(poly)
            env = envelope(poly, solid_lo, F)
            if env is not None: poly = poly.difference(env)
            if any(poly.intersection(q["poly"]).area > 0.3 * poly.area for q in built): continue
            built.append(dict(k=k, s=s, ln=ln, side=side, w=w, island=island, poly=poly, len=length))

        # A platform serves both directions, and the two tracks are not quite parallel (nor is each route of a
        # terminal): wherever a track stops here, the floor reaches its edge beside the platform it faces.
        for k, s, ln, _ in tracks:
            for side in (1, -1):
                lip = strip(ln, max(0, s - 65), min(ln.length, s + 65), side * IN, side * (IN + 1.6))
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
        for q in built:
            ln, s, side, w, island, half = q["ln"], q["s"], q["side"], q["w"], q["island"], q["len"] / 2
            def at_(a, o, ln=ln, s=s, side=side):
                x, z, tx, tz = frame(ln, max(0, min(ln.length, s + a)))
                return (x - tz * o * side, z + tx * o * side)
            def band(a0, a1, o0, o1, ln=ln, s=s, side=side):
                a0, a1 = max(a0, 0.2 - s), min(a1, ln.length - 0.2 - s)
                return strip(ln, s + a0, s + a1, side * o0, side * o1) if a1 - a0 > 0.05 else Polygon()
            flights, taken, holes = [], [], []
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
            for e in (-1, 1):
                a_end, a_foot = e * half, e * (half + N * RUN)
                if s + a_foot < 1 or s + a_foot > ln.length - 1: continue
                whole = band(*sorted((a_end + e * 0.05, a_foot)), o0, o0 + wd)
                hit = envelope(whole, 0, F)
                if (hit is not None and hit.intersection(whole).area > 0.3) or whole.intersects(others.buffer(-0.3)) or water.intersects(whole.buffer(1.5)): continue
                flight(a_end, e, o0, wd)
                landing = band(*sorted((a_end - e * 0.2, a_foot + e * 2.0)), o0 - 0.4, o0 + wd + 0.4)   # and room to step off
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
                post = band(a - .12, a + .12, mid_o - .12, mid_o + .12)
                if envelope(post, F, F + 3.6) is None: box_(F, F + 3.6, rail_col, post)
                a += 9
            benches, breaks = [], []
            for share in (-0.66, 0.66): 
                a = share * half; o = mid_o + (0.9 if island else w / 2 - 0.45)
                seat = band(a - .9, a + .9, o - .22, o + .22)
                if envelope(seat, F, F + 0.45) is not None: continue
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
                                    post = box(x_ - .2, z_ - .2, x_ + .2, z_ + .2)
                                    if q.contains(Point(x_, z_)) and envelope(post, st["floor"], 5.8) is None: box_(st["floor"], 5.8, 0x8C949A, post)
                    continue
                under = st["type"] == "elevated" and over > 0.02   # a house below the tracks stays under the deck
                top = F - 1.6 if under else min(9.0, r["height"] or (r["num_floors"] or 0) * 3.6 or 4.6)
                shape = g.simplify(0.6).difference(climb)
                if not under: shape = shape.difference(plats.buffer((9.0 if st["type"] == "median" else 3.0) if over > 0.2 else 0.4))   # clear of the platform
                env = envelope(shape, 0, top)
                if env is not None: shape = shape.difference(env)
                streets = [roads_[j][0].buffer(roads_[j][1], cap_style=2) for j in road_tree.query(shape.buffer(9), predicate="intersects")]
                if streets: shape = shape.difference(shapely.union_all(streets))
                for part in polys(shapely.make_valid(shape)):
                    if part.area < 25: continue
                    for q in unholed(part):
                        if q.area < 25 or q.buffer(-2.0).is_empty: continue   # a sliver along the platform is no house
                        put_house(st, q, top, nm)
                        real_houses += 1
        # a station house on the pavement beside the line, where the map has none
        if st["platforms"] and not real_houses:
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
                    if any(roads_[j][0].distance(q) < roads_[j][1] for j in road_tree.query(q.buffer(9), predicate="intersects")): continue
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
    print("4c: stations", len(stations), dict(types), "platforms", sum(len(s["platforms"]) for s in stations), "no stairs", missing,
          "boxes", len(boxes), "columns", ncol, flush=True)
    over = shapely.union_all([p for lo, hi, col, sty, p in boxes if col in (0x87776A, 0xA9A59C)])
    return dict(boxes=boxes, trim=trim_hi, trim_low=trim_lo, stairs=stairs_all, platforms=over,
                skip={k for k, v in decided.items() if v != "canopy"}, canopy_ids={k for k, v in decided.items() if v == "canopy"})
