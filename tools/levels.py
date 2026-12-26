"""Heights for the road graph: overpasses, ramps and expressways (docs/levels.md).
A pass over finished region files, so it does not depend on how they were built. The levels come from d_seg.parquet
(level_rules, bridge and tunnel flags), the L from src/cta.js, the ground stays at y = 0.
Usage: python tools/levels.py <data_dir> [--city public/city] [--write rx,rz ... | --write all] [--report file.json]
needs: pyarrow shapely numpy, node"""
import sys, os, json, gzip, base64, math, heapq, subprocess, collections, time
import numpy as np, pyarrow.compute as pc, shapely
from shapely import ops
from shapely.geometry import LineString, Point, box
from shapely.strtree import STRtree
from common import *
from roads import CLS, rule, cuts
from downtown import is_water

STEP = 6.0                      # sample spacing along an edge
EASY, STEEP, LAST = 0.05, 0.07, 0.088  # slopes: preferred, limit, and the fallback where the limit cannot separate
DECK = 0.9                      # deck surface to underside
OVER_ROAD, OVER_RAIL = 5.0 + DECK, 6.5 + DECK
TIGHT_ROAD = 4.3 + DECK         # fallback clearance (a CTA bus is 3.2 m)
L_LOW, L_HIGH = 5.6 - 4.3, 11.5   # highest road under the L, lowest road over it
TOP = 24.0
LEVEL, LOW, LOW_RAIL = 0.4, 3.8, 2.2   # two roads this near are level; a gap under LOW cuts through
# places where lanes cross on one surface, though the data draws them without junctions: the Skyway's toll plaza and a
# roundabout west of O'Hare
PLAZAS = [(5075, 17195, 190), (-25525, -7705, 70)]
SEAM, STEP_UP = 0.2, 1.2
TALL = 14.0   # a deck higher than this over a lower deck is a sign the two are chasing each other
HIGH_BRIDGE, CALUMET_X = 18.0, 6000   # the Skyway over the Calumet River (the real deck is higher still)
MOTOR = (0, 1)                  # motorway, trunk
CITY = REGION * 10              # region size in file units (0.1 m)


# ---------------------------------------------------------------- region files
def read_words(path):
    d = json.load(open(path))
    return np.frombuffer(gzip.decompress(base64.b64decode(d[0])), "<i2"), d[1]

def walk(s):
    """A region file taken apart: tiles (with the span of each ground layer), the graph, how many of the two trailing
    sections (parking lots, park zones) it has, and where they end. Heights go after those."""
    u = s.view("<u2"); i = 0
    def n():
        nonlocal i; v = int(u[i]); i += 1; return v
    def ring():
        nonlocal i
        c = n(); a = np.cumsum(s[i:i + 2 * c].reshape(c, 2).astype(np.int64), 0); i += 2 * c; return a
    def poly(): return [ring() for _ in range(n())]
    nx, nz = n(), n(); i += 3
    tiles = []
    for _ in range(nx * nz):
        a = i; blds = []
        for _ in range(n()):
            head = s[i:i + 5].copy(); i += 5
            blds.append((head, ring()))
        where = (a, i)
        layers = []
        for _ in range(6):
            a = i; ps = [poly() for _ in range(n())]; layers.append((a, i, ps))
        shore = [ring() for _ in range(n())]
        a = i; rails = [ring() for _ in range(n())]; drawn = ((a, i), rails)
        a = i; c = n(); trees = s[i:i + 2 * c].reshape(c, 2).astype(np.int64); i += 2 * c
        tiles.append(dict(buildings=(where, blds), layers=layers, rails=drawn, trees=((a, i), trees), shore=shore))
    nn = n()
    nodes = s[i:i + 3 * nn].reshape(nn, 3).astype(np.int64); i += 3 * nn
    edges = []
    for _ in range(n()):
        a, b, c, o, w = (n() for _ in range(5))
        edges.append((a, b, c, o, w / 10, ring()))
    ring()
    for _ in range(n()): ring()
    for _ in range(n()): poly()
    for _ in range(n()): i += 3; ring()
    tail = 0
    while tail < 2 and i < len(u):   # parking lots, then park zones (tools/parks.py): per tile, count x (number, polygon)
        for _ in range(16):
            for _ in range(n()): n(); poly()
        tail += 1
    return tiles, nodes, edges, tail, i


class Edge:
    __slots__ = "a b cls w pts cum len level bridge tunnel region local s idx".split()

def load(city):
    nodes, ids, edges = [], {}, []
    files = sorted(f for f in os.listdir(city) if f.startswith("r_"))
    for f in files:
        rx, rz = map(int, f[2:-5].split("_"))
        s, _ = read_words(f"{city}/{f}")
        _, nd, eds, _, _ = walk(s)
        o = np.array((rx * CITY, rz * CITY))
        def node(k):
            p = (int(nd[k, 0]) + int(o[0]), int(nd[k, 1]) + int(o[1]))
            if p not in ids: ids[p] = len(nodes); nodes.append((p[0] / 10, p[1] / 10))
            return ids[p]
        for k, (a, b, c, _o, w, q) in enumerate(eds):
            e = Edge()
            e.a, e.b, e.cls, e.w, e.region, e.local = node(a), node(b), c, w, (rx, rz), k
            e.pts = (q + o) / 10.0
            e.cum = np.concatenate(([0], np.cumsum(np.hypot(*np.diff(e.pts, axis=0).T))))
            e.len = float(e.cum[-1])
            edges.append(e)
    return nodes, edges


# ---------------------------------------------------------------- what the data says
def source(D):
    """Drivable pieces (class, level, bridge, tunnel, line) and rail pieces at grade."""
    t = table(f"{D}/d_seg.parquet", columns="class subtype road_flags rail_flags level_rules geometry".split(),
              extra=pc.field("class").isin(CLS + ["subway", "standard_gauge"]))
    road, rail = [], []
    for s in rows(t):
        g = s["g"]
        if g.geom_type != "LineString" or g.length < 0.5: continue
        for a, b in cuts(s):
            m = (a + b) / 2
            fl = rule(s["road_flags"] or s["rail_flags"], m, "values") or []
            lv = rule(s["level_rules"], m, "value") or 0
            p = g if (a, b) == (0.0, 1.0) else ops.substring(g, a, b, normalized=True)
            if p.geom_type != "LineString": continue
            if s["subtype"] == "road":
                tun = "is_tunnel" in fl
                if tun and lv == 0 and s["class"] == "motorway" and g.intersects(box(*DT)): tun, lv = False, 1   # as tools/roads.py
                if s["class"] in CLS: road.append((CLS.index(s["class"]), lv, "is_bridge" in fl, tun, p))
            elif "is_tunnel" not in fl and lv == 0: rail.append(p)
    return road, rail

def classify(edges, road):
    """Level, bridge and tunnel of each edge: the data's piece under its middle (pieces are already cut where a rule changes)."""
    tree = STRtree([r[4] for r in road])
    mids = []
    for e in edges:
        k = max(0, int(np.searchsorted(e.cum, e.len / 2)) - 1)
        t = (e.len / 2 - e.cum[k]) / max(1e-9, e.cum[k + 1] - e.cum[k])
        mids.append(e.pts[k] + (e.pts[k + 1] - e.pts[k]) * t)
    q, hit = tree.query(shapely.points(np.array(mids)), predicate="dwithin", distance=2.5)
    near = collections.defaultdict(list)
    for i, j in zip(q.tolist(), hit.tolist()): near[i].append(j)
    lost = 0
    for i, e in enumerate(edges):
        e.level = 0; e.bridge = e.tunnel = False
        if not near[i]: lost += 1; continue
        p = Point(mids[i])
        j = min(near[i], key=lambda j: road[j][4].distance(p) + (0 if road[j][0] == e.cls else 1.0) + (5 if road[j][3] else 0))
        e.level, e.bridge, e.tunnel = road[j][1], road[j][2], road[j][3]
        if e.bridge and e.level == 0: e.level = 1
    return lost

def lines_of_the_L(root):
    """Elevated CTA track as (ax, az, bx, bz) pieces."""
    js = "import('%s/src/cta.js').then(m=>console.log(JSON.stringify(m.LINES.map(l=>[l.pts,l.y||null]))))" % root
    out = []
    for pts, y in json.loads(subprocess.check_output(["node", "-e", js])):
        for i in range(len(pts) // 2 - 1):
            if (y[i] if y else 6.6) > 4.5 or (y[i + 1] if y else 6.6) > 4.5:
                out.append(LineString([pts[2 * i:2 * i + 2], pts[2 * i + 2:2 * i + 4]]))
    return out


# ---------------------------------------------------------------- the sample network
def sample(edges, n_nodes):
    """Samples every STEP metres; the two ends of an edge are its nodes, so heights are continuous by construction."""
    nxt = n_nodes
    adj = [[] for _ in range(n_nodes)]
    for e in edges:
        k = max(1, math.ceil(e.len / STEP))
        e.s = np.linspace(0, e.len, k + 1)
        e.idx = [e.a] + list(range(nxt, nxt + k - 1)) + [e.b]
        nxt += k - 1
        adj.extend([] for _ in range(k - 1))
        d = e.len / k
        for i in range(k):
            a, b = e.idx[i], e.idx[i + 1]
            if a != b: adj[a].append((b, d)); adj[b].append((a, d))
    return adj, nxt

def cone(adj, seeds, grade, upper):
    """upper: the lowest of seed + grade * distance (upper bounds); else the highest of seed - grade * distance, down to 0."""
    sign = 1 if upper else -1
    best = {}
    heap = [(sign * v, k) for k, v in seeds.items()]
    heapq.heapify(heap)
    while heap:
        v, k = heapq.heappop(heap)
        if k in best: continue
        best[k] = sign * v
        for j, d in adj[k]:
            if j in best: continue
            w = v + grade * d
            if (w < TOP) if upper else (-w > 0.02): heapq.heappush(heap, (w, j))
    return best


# ---------------------------------------------------------------- crossings
def crossings(nodes, edges):
    """Every place two edges cross in plan without sharing a node there: (i, j, x, z, si, sj, sine of the angle)."""
    segs, own = [], []
    for i, e in enumerate(edges):
        for k in range(len(e.pts) - 1):
            segs.append((e.pts[k], e.pts[k + 1])); own.append((i, k))
    a = np.array([s[0] for s in segs]); b = np.array([s[1] for s in segs])
    tree = STRtree(shapely.linestrings(np.stack((a, b), 1)))
    q, hit = tree.query(tree.geometries, predicate="intersects")
    out, seen = [], set()
    for m, n in zip(q.tolist(), hit.tolist()):
        i, k = own[m]; j, l = own[n]
        if i >= j: continue
        r, s = b[m] - a[m], b[n] - a[n]
        den = r[0] * s[1] - r[1] * s[0]
        lr, ls = math.hypot(*r), math.hypot(*s)
        if abs(den) < 0.03 * lr * ls: continue   # touching end to end or lying along each other
        d = a[n] - a[m]
        t = (d[0] * s[1] - d[1] * s[0]) / den; u = (d[0] * r[1] - d[1] * r[0]) / den
        if not (-1e-6 <= t <= 1 + 1e-6 and -1e-6 <= u <= 1 + 1e-6): continue
        p = a[m] + r * t
        e, f = edges[i], edges[j]
        si, sj = float(e.cum[k] + lr * t), float(f.cum[l] + ls * u)
        shared = {e.a, e.b} & {f.a, f.b}
        # at (or a hair past) a shared node it is a junction, not a crossing
        if any(math.hypot(p[0] - nodes[v][0], p[1] - nodes[v][1]) < 1.5 for v in shared): continue
        if any((v == e.a and si < 1.5) or (v == e.b and si > e.len - 1.5) for v in shared): continue
        key = (i, j, round(p[0]), round(p[1]))
        if key in seen: continue
        seen.add(key)
        out.append((i, j, float(p[0]), float(p[1]), si, sj, abs(den) / (lr * ls)))
    return out

def strip_crossings(edges, others):
    """Edges against fixed lines (rail, the L): (edge, x, z, s, sine)."""
    tree = STRtree(others)
    geo = shapely.linestrings(np.concatenate([e.pts for e in edges]),
                              indices=np.repeat(np.arange(len(edges)), [len(e.pts) for e in edges]))
    out = []
    for i, j in zip(*(v.tolist() for v in tree.query(geo, predicate="intersects"))):
        e, o = edges[i], others[j]
        for p in points(geo[i].intersection(o)):
            s = float(geo[i].project(p))
            k = min(len(e.pts) - 2, max(0, int(np.searchsorted(e.cum, s)) - 1))
            r = e.pts[k + 1] - e.pts[k]
            c = o.coords
            t = np.subtract(c[-1], c[0])
            sine = abs(r[0] * t[1] - r[1] * t[0]) / max(1e-9, math.hypot(*r) * math.hypot(*t))
            out.append((i, p.x, p.y, s, sine))
    return out

def points(g):
    if g.geom_type == "Point": return [g]
    return [p for h in getattr(g, "geoms", []) for p in points(h)]

def footprint(e, s, half):
    """Samples of e within `half` metres of s along it (at least the two around s)."""
    k = max(0, min(len(e.s) - 2, int(np.searchsorted(e.s, s)) - 1))
    lo = max(0, int(np.searchsorted(e.s, s - half, "right")) - 1)
    hi = min(len(e.s) - 1, int(np.searchsorted(e.s, s + half)))
    return [e.idx[i] for i in range(min(lo, k), max(hi, k + 1) + 1)]


def overlaps(edges, apart):
    """Carriageways of one kind (expressway or street) on one level that lie over each other or side by side without a gap (a ramp by its gore, the two
    directions of a road): (sample, other edge's two samples with the distance to each, edge, other, s on the other).
    apart: pairs of edges that cross one over the other, which are left alone."""
    pts, who = [], []
    for i, e in enumerate(edges):
        k = np.searchsorted(e.cum, e.s, "right").clip(1, len(e.pts) - 1) - 1
        t = ((e.s - e.cum[k]) / np.maximum(1e-9, e.cum[k + 1] - e.cum[k]))[:, None]
        d = e.pts[k + 1] - e.pts[k]
        pts.append(e.pts[k] + d * t)
        who.extend((i, m, float(d[m, 0] / max(1e-9, np.hypot(*d[m]))), float(d[m, 1] / max(1e-9, np.hypot(*d[m])))) for m in range(len(e.s)))
    pts = np.concatenate(pts)
    lines = [LineString(e.pts) for e in edges]
    tree = STRtree(lines)
    wmax = max(e.w for e in edges)
    q, hit = tree.query(shapely.points(pts), predicate="dwithin", distance=wmax)
    half = np.array([e.w / 2 for e in edges]); level = np.array([e.level for e in edges])
    mine = np.array([w[0] for w in who])
    ok = (mine[q] != hit) & (level[mine[q]] == level[hit])
    q, hit = q[ok], hit[ok]
    geo = np.array(lines, dtype=object)[hit]
    P = shapely.points(pts[q])
    ok = shapely.distance(P, geo) <= half[mine[q]] + half[hit] + 0.3
    q, hit, geo, P = q[ok], hit[ok], geo[ok], P[ok]
    foot = shapely.line_locate_point(geo, P)
    out = []
    for n, j, s in zip(q.tolist(), hit.tolist(), foot.tolist()):
        i, m, tx, tz = who[n]
        if (i, j) in apart or (j, i) in apart: continue
        if (edges[i].cls in MOTOR) != (edges[j].cls in MOTOR): continue   # a street beside an expressway is another road
        f = edges[j]
        k = max(0, min(len(f.pts) - 2, int(np.searchsorted(f.cum, s, "right")) - 1))
        d = f.pts[k + 1] - f.pts[k]
        if abs(d[0] * tx + d[1] * tz) < 0.85 * math.hypot(*d): continue   # crossing at an angle: not one surface
        a = max(0, min(len(f.s) - 2, int(np.searchsorted(f.s, s, "right")) - 1))
        out.append((edges[i].idx[m], ((f.idx[a], abs(s - float(f.s[a]))), (f.idx[a + 1], abs(float(f.s[a + 1]) - s))), i, j, s))
    return out

def mismatch(edges, y, pairs):
    """Of the raised places where carriageways overlap, how many differ by more than 0.4 m, and the worst."""
    n = off = 0; worst, at = 0.0, None
    for k, _, i, j, s in pairs:
        f = edges[j]
        other = float(np.interp(s, f.s, [y.get(v, 0.0) for v in f.idx]))
        h = y.get(k, 0.0)
        if max(h, other) < 0.3: continue
        n += 1
        if abs(h - other) > 0.4:
            off += 1
            if abs(h - other) > worst:
                worst = abs(h - other); e = edges[i]; m = e.idx.index(k)
                p = LineString(e.pts).interpolate(float(e.s[m])); at = (round(p.x), round(p.y))
    return dict(samples=n, off=off, worst=round(worst, 2), at=at)


def clashes(edges, y):
    """Raised places where two carriageways' footprints overlap at different heights, however the data has them:
    ((edge, sample), (edge, place along it)), the lower one to be pulled up. A small step (SEAM to STEP_UP) is closed
    wherever the two overlap at all, roads parting from one node too; a large one (to 3.5 m) only between two roads of one
    kind that share no node: a street beside an expressway ramp is another road."""
    lines = np.array([LineString(e.pts) for e in edges], dtype=object)
    tree = STRtree(lines)
    ks, who, pts = [], [], []
    for i, e in enumerate(edges):
        v = [y.get(k, 0.0) for k in e.idx]
        if max(v) <= LEVEL: continue
        for m, h in enumerate(v):
            if h > LEVEL: who.append((i, m, h)); pts.append(e.s[m])
    if not who: return []
    p = shapely.line_interpolate_point(lines[[w[0] for w in who]], np.array(pts))
    half = np.array([e.w / 2 for e in edges])
    q, hit = tree.query(p, predicate="dwithin", distance=float(2 * half.max()))
    mine = np.array([w[0] for w in who])
    apart = shapely.distance(p[q], lines[hit]) - half[mine[q]] - half[hit]
    ok = (mine[q] != hit) & (apart <= -0.4)
    q, hit, apart = q[ok], hit[ok], apart[ok]
    out = []
    for n, j, s, over in zip(q.tolist(), hit.tolist(), shapely.line_locate_point(lines[hit], p[q]).tolist(), apart.tolist()):
        i, m, h = who[n]
        e, f = edges[i], edges[j]
        if e.level != f.level and min(e.level, f.level) >= 1: continue   # a double deck (Lake Shore Drive at the river)
        gap = h - float(np.interp(s, f.s, [y.get(k, 0.0) for k in f.idx]))
        one = (e.cls in MOTOR) == (f.cls in MOTOR) and not {e.a, e.b} & {f.a, f.b} and over <= -1.5
        if SEAM < gap < STEP_UP or one and LEVEL < gap < 3.5: out.append(((i, m), (j, s)))
    return out

# decks over a stretch where the train is on its way down to the ground (x, z, deck height)
CLEAR = [(-432, 5068, 8.9)]

# (x0, x1, z0, z1). S Michigan Ave and the streets west of it lie on the ground there
GROUND = [(-100, 160, 900, 2050)]
# the Grant Park bridges over the Metra tracks: no trains run on them in the game, so the decks are lower than a real
# railway bridge and Michigan Ave is not pulled up to meet them; (x0, x1, z0, z1, deck height)
LOW_DECKS = [(160, 420, 850, 2100, 5.5)]


# ---------------------------------------------------------------- solve
def solve(D, city, root):
    t0 = time.time()
    say = lambda *a: print(*a, f"({time.time() - t0:.0f} s)", file=sys.stderr, flush=True)
    nodes, edges = load(city)
    say("graph", len(nodes), "nodes", len(edges), "edges")
    road, rail = source(D)
    lost = classify(edges, road)
    say("levels read; edges without a source piece:", lost)
    adj, ns = sample(edges, len(nodes))
    X = crossings(nodes, edges)
    say("crossings without a connector:", len(X))

    stat = collections.Counter()
    apart = set()
    pins = {}            # sample -> highest it may be
    same_level = []
    pinned, ramps = [], []   # lower roads that stay on the ground; motorway under motorway, which may rise too
    def pin(keys, v):
        for k in keys: pins[k] = min(v, pins.get(k, TOP))
    reqs = []            # (upper samples, lower samples or None, clearance, crossing id, what, x, z)
    unresolved = []
    for n, (i, j, x, z, si, sj, sine) in enumerate(X):
        e, f = edges[i], edges[j]
        if any(math.hypot(x - a, z - b) < r for a, b, r in PLAZAS):
            stat["lanes crossing in a plaza or a roundabout"] += 1
            same_level.append((i, j, si, sj))
            continue
        if e.level != f.level: up = e.level > f.level
        elif (e.cls in MOTOR) != (f.cls in MOTOR): up = e.cls in MOTOR; stat["same level: expressway put on top"] += 1
        elif e.cls <= 1: up = e.cls < f.cls or e.len >= f.len; stat["same level: two expressways, longer on top"] += 1
        else:
            stat["same level: two streets, no junction in the data"] += 1
            same_level.append((i, j, si, sj))
            unresolved.append((x, z, "both streets on one level with no junction: a gap in the data, left as a junction"))
            continue
        if not up: e, f, si, sj = f, e, sj, si
        apart.add((i, j))
        sine = max(sine, 0.25)
        top = footprint(e, si, (f.w / 2 + 2.0) / sine)
        low = footprint(f, sj, (e.w / 2 + 1.5) / sine)
        stat["road over road"] += 1
        if f.level <= 0 and e.level > f.level or f.level < 0 or (e.level == f.level): (ramps if f.cls in MOTOR and e.cls in MOTOR else pinned).append((n, low))
        reqs.append((top, low, OVER_ROAD, n, "road", x, z))
    up = lines_of_the_L(root)
    if up:   # rail the data has at grade but the game's train runs above is not at grade: the L rules cover it
        ups = STRtree(up)
        gone = set(ups.query(np.array(rail, dtype=object), predicate="dwithin", distance=6.0)[0].tolist())
        split = []
        for i, line in enumerate(rail):
            if i not in gone: split.append(line); continue
            near = shapely.union_all([up[j].buffer(6.0) for j in ups.query(line, predicate="dwithin", distance=6.0).tolist()])
            rest = line.difference(near)
            split.extend(g for g in getattr(rest, "geoms", [rest]) if g.geom_type == "LineString" and g.length > 1)
        rail = split
    for i, x, z, s, sine in strip_crossings(edges, rail):
        e = edges[i]
        if e.level < 1: stat["rail crossings at grade (left)" if e.level == 0 else "road under rail"] += 1; continue
        stat["road over rail"] += 1
        high_enough = next((h for x0, x1, z0, z1, h in LOW_DECKS if x0 < x < x1 and z0 < z < z1), OVER_RAIL)
        reqs.append((footprint(e, s, 5 / max(sine, 0.25)), None, high_enough, len(X) + len(reqs), "rail", x, z))
    for i, x, z, s, sine in strip_crossings(edges, lines_of_the_L(root)):
        e = edges[i]
        if e.level >= 2:
            stat["road over the L"] += 1
            reqs.append((footprint(e, s, 5 / max(sine, 0.25)), None, L_HIGH, len(X) + len(reqs), "L", x, z))
        else:
            stat["road under the L"] += 1
            pin(footprint(e, s, 4 / max(sine, 0.25)), L_LOW)
    for cx, cz, h in CLEAR:
        for e in edges:
            line = LineString(e.pts)
            if e.level >= 1 and e.cls in MOTOR and line.distance(Point(cx, cz)) < 12:
                reqs.append((footprint(e, line.project(Point(cx, cz)), 12), None, h, len(X) + len(reqs), "L", cx, cz))
    say("requirements", len(reqs))
    kept = len(unresolved)
    tops_of = {r[3]: r[0] for r in reqs}
    reqs_by = {r[3]: r[0] for r in reqs}

    water = [p for r in rows(table(f"{D}/d_water.parquet", columns=["class", "names", "geometry", "bbox"])) if is_water(r) for p in polys(r["g"])]
    pieces = []   # in squares: a test against all of Lake Michigan's outline is slow
    todo = list(water)
    while todo:   # halved until small: each cut then works on a small outline
        w = todo.pop()
        x0, z0, x1, z1 = w.bounds
        if max(x1 - x0, z1 - z0) <= 512: pieces.append(w); continue
        xm, zm = (x0 + x1) / 2, (z0 + z1) / 2
        halves = [(x0, z0, xm, z1), (xm, z0, x1, z1)] if x1 - x0 > z1 - z0 else [(x0, z0, x1, zm), (x0, zm, x1, z1)]
        for h in halves:
            todo.extend(q for q in polys(shapely.clip_by_rect(w, *h)))
    wtree = STRtree(pieces)
    def over_water(e):
        """Which samples of e are over water."""
        k = np.searchsorted(e.cum, e.s, "right").clip(1, len(e.pts) - 1) - 1
        t = ((e.s - e.cum[k]) / np.maximum(1e-9, e.cum[k + 1] - e.cum[k]))[:, None]
        p = e.pts[k] + (e.pts[k + 1] - e.pts[k]) * t
        return set(wtree.query(shapely.points(p), predicate="intersects")[0].tolist()), p
    # the river bridges downtown stay where they are (expressway bridges are part of the expressway's height)
    for e in edges:
        if e.cls not in MOTOR and DT[0] < e.pts[0][0] < DT[2] and DT[1] < e.pts[0][1] < DT[3]: pin([e.idx[m] for m in over_water(e)[0]], 0.0)

    for e in edges:
        p = over_water(e)[1]
        for x0, x1, z0, z1 in GROUND:
            pin([e.idx[m] for m in range(len(e.s)) if x0 <= p[m][0] <= x1 and z0 <= p[m][1] <= z1], 0.0)

    # one surface, one height: overlapping carriageways are tied together like a stretch of road
    pairs = overlaps(edges, apart)
    bare = [list(a) for a in adj]   # the roads as connected: the bounds from the pins run along these only
    for k, ends, *_ in pairs:
        for v, d in ends:
            if v != k: adj[k].append((v, d)); adj[v].append((k, d))
    say("overlapping samples", len(pairs))

    # an elevated expressway stays up between its crossings, except over water
    soft = []
    for e in edges:
        if e.level >= 1 and e.cls in MOTOR:
            wet, p = over_water(e)
            soft.extend((e.idx[m], tuple(p[m])) for m in range(len(e.s)) if m not in wet)
    # The Chicago Skyway is on an embankment or a viaduct nearly all the way, which the data marks only at its
    # bridges: it stays up, and the high bridge over the Calumet River stands clear of it
    named = [r["g"] for r in rows(table(f"{D}/d_seg.parquet", columns=["names", "subtype", "geometry"]))
             if r["subtype"] == "road" and r["names"] and "Skyway" in str(r["names"].get("primary"))]
    high = []
    if named:
        stree = STRtree(named)
        for e in edges:
            if e.cls not in MOTOR: continue
            wet, p = over_water(e)
            on = set(stree.query(shapely.points(p), predicate="dwithin", distance=2.0)[0].tolist())
            soft.extend((e.idx[m], tuple(p[m])) for m in on - wet)
            high.extend(e.idx[m] for m in on & wet if p[m][0] > CALUMET_X)
    say("elevated expressway samples", len(soft))
    say("samples of the high bridge", len(high))

    # bounds from the pinned samples, at the limit slope and at the fallback slope
    for n, low in pinned: pin(low, 0.0)
    def close(y):
        """Overlapping carriageways come to the higher one's height, as far as the pins allow. Raising only."""
        stack = [k for k, v in y.items() if v > 0.02]
        while stack:
            a = stack.pop()
            for b, d in adj[a]:
                nv = min(y.get(a, 0.0) - LAST * d, U2.get(b, TOP))
                if nv > y.get(b, 0.0) + 0.02: y[b] = nv; stack.append(b)

    def tie(a, b):
        for p, q in ((a, b), (b, a)):
            adj[p].append((q, 0.0)); bare[p].append((q, 0.0))
    def around(e, s):
        """The two samples either side of s on e."""
        m = max(0, min(len(e.s) - 2, int(np.searchsorted(e.s, s, "right")) - 1))
        return e.idx[m], e.idx[m + 1]
    def at(e, s, y):
        return float(np.interp(s, e.s, [y.get(k, 0.0) for k in e.idx]))
    # What cannot be separated must not cut through: a deck across another road's headroom is made one level
    # junction with it (rail: brought down to the track), and the heights are solved again without that requirement
    flat, every_req = [], list(reqs)
    for i, j, si, sj in same_level:
        for p in around(edges[i], si):
            for q in around(edges[j], sj): tie(p, q)
    for turn_out in range(12):
        held = set()
        for turn in range(6):
            U = cone(bare, pins, STEEP, True)
            U2 = cone(bare, pins, LAST, True)
            y = {}
            failed = set()
            for it in range(8):
                seeds, tight = {}, []
                for top, low, H, n, what, x, z in reqs:
                    base = max((y.get(k, 0.0) for k in low), default=0.0) if low else 0.0
                    want = base + H
                    room = min(U.get(k, TOP) for k in top)
                    if room < want - 0.05:
                        mid = base + min(H, TIGHT_ROAD if what == "road" else H)
                        room2 = min(U2.get(k, TOP) for k in top)
                        if room2 >= mid - 0.05: want = min(mid if room < mid else room, H + base); tight.append(n)
                        else:
                            failed.add(n); continue
                    want = min(want, TOP - 1)
                    for k in top: seeds[k] = max(seeds.get(k, 0.0), want)
                for k, _ in soft:
                    seeds[k] = max(seeds.get(k, 0.0), min(OVER_ROAD, U.get(k, TOP)))
                for k in high: seeds[k] = max(seeds.get(k, 0.0), min(HIGH_BRIDGE, U.get(k, TOP)))
                lift = cone(adj, seeds, EASY, False)
                # where the fallback slope is needed the bound is the looser one
                near = set()
                if tight:
                    tg = set(tight)
                    near = set(cone(adj, {k: TOP - 1 for top, _, _, n, *_ in reqs if n in tg for k in top}, 0.12, False))
                new = {k: min(v, (U2 if k in near else U).get(k, TOP)) for k, v in lift.items()}
                close(new)
                moved = max((abs(new.get(k, 0) - y.get(k, 0)) for k in set(new) | set(y)), default=0)
                y = new
                say("pass", it, "largest change", round(moved, 2))
                if moved < 0.05: break
            # where the two bounds meet the fallback area a step can be left: no slope beyond the fallback one
            for _ in range(4):
                worst = 0
                for a in [k for k, v in y.items() if v > 0.02]:
                    for b, d in bare[a]:
                        over = y.get(a, 0.0) - y.get(b, 0.0) - LAST * d
                        if over > 0.02:
                            worst = max(worst, over)
                            y[a] = y.get(b, 0.0) + LAST * d
                if not worst: break
            close(y)
            # An expressway lifted by the one below it can end up lifting that one in turn and climb for ever, or stand
            # absurdly high: there the lower one is held on the ground again
            climbing = {n for n, low in ramps if n not in held and any(y.get(k, 0.0) > 7.5 for k in low)
                        and max(y.get(k, 0.0) for k in reqs_by[n]) > TALL}
            if not climbing: break
            for n, low in ramps:
                if n in climbing: pin(low, 0.0)
            held |= climbing
            say("held on the ground again", len(climbing))

        # what is actually separated, measured on the finished heights
        done = collections.Counter()
        missed = []
        del unresolved[kept:]
        tightened = set()
        for top, low, H, n, what, x, z in reqs:
            base = max((y.get(k, 0.0) for k in low), default=0.0) if low else 0.0
            got = min(y.get(k, 0.0) for k in top) - base
            if got >= H - 0.15: done[what, "full clearance"] += 1
            elif got >= (TIGHT_ROAD if what == "road" else H - 0.9) - 0.15: done[what, "reduced clearance"] += 1
            else:
                done[what, "not separated"] += 1
                missed.append((n, what, x, z))
                room = min(U2.get(k, TOP) for k in top)
                why = (f"no room: a junction with the road below is too near (room for {room:.1f} m)" if room < TOP
                       else "stacked requirements did not settle")
                unresolved.append((x, z, f"{what}: {why}; got {max(0, got):.1f} of {H} m"))
        made = []
        for n, what, x, z in missed:
            if what == "road":
                i, j, _, _, si, sj, _ = X[n]
                gap = abs(at(edges[i], si, y) - at(edges[j], sj, y))
                if not LEVEL < gap < LOW: continue
                for p in around(edges[i], si):
                    for q in around(edges[j], sj): tie(p, q)
            else:
                top = tops_of[n]
                got = max(y.get(k, 0.0) for k in top)
                if not LEVEL < got < LOW_RAIL: continue
                pin(top, 0.0)
            made.append(n)
        clash = clashes(edges, y) if turn_out < 8 else []
        if not made and not clash: break
        flat.extend(made)
        reqs[:] = [r for r in reqs if r[3] not in made]
        for (i, m), (j, s) in clash:
            for q in around(edges[j], s):
                k = edges[i].idx[m]
                if q != k: adj[k].append((q, 0.0)); adj[q].append((k, 0.0))
        say("made level", len(made), "overlaps pulled together", len(clash))

    # what a player sees where two roads, or a road and a track, cross without a junction
    cuts = []
    for i, j, x, z, si, sj, _ in X:
        gap = abs(at(edges[i], si, y) - at(edges[j], sj, y))
        if LEVEL < gap < LOW: cuts.append((x, z, "road", gap, i, j))
    for i, x, z, s, sine in strip_crossings(edges, rail):
        h = at(edges[i], s, y)
        if edges[i].level >= 1 and LEVEL < h < LOW + 1.0: cuts.append((x, z, "rail", h, i, None))
    return dict(cuts=cuts, reqs=every_req, X=X, overlap=mismatch(edges, y, pairs), nodes=nodes, edges=edges, y=y, crossings=len(X), stat=stat, done=done, unresolved=unresolved, lost=lost, flat=len(flat))


# ---------------------------------------------------------------- output
def profile(e, y):
    """(s, y) breakpoints of one edge, or None if it lies on the ground."""
    v = [y.get(k, 0.0) for k in e.idx]
    if max(v) < 0.05: return None
    pts = list(zip(e.s.tolist(), v))
    keep = {0, len(pts) - 1}
    stack = [(0, len(pts) - 1)]
    while stack:   # Douglas-Peucker on the height
        a, b = stack.pop()
        (s0, y0), (s1, y1) = pts[a], pts[b]
        worst, at = 0.08, None
        for i in range(a + 1, b):
            d = abs(pts[i][1] - (y0 + (y1 - y0) * (pts[i][0] - s0) / (s1 - s0)))
            if d > worst: worst, at = d, i
        if at is not None: keep.add(at); stack += [(a, at), (at, b)]
    return [(pts[i][0], pts[i][1]) for i in sorted(keep)]

def section(edges, y):
    """Words appended to a region file: count of raised edges, then per edge: index, count, (ds, y) pairs, both in 0.1 m."""
    out, n = [], 0
    for e in sorted(edges, key=lambda e: e.local):
        p = profile(e, y)
        if not p: continue
        n += 1
        out += [e.local, len(p)]
        last = 0
        for s, h in p:
            q = round(s * 10)
            out += [q - last, round(h * 10)]; last = q
    return [n] + out

def under_decks(edges, y):
    """Where the ground must lose its asphalt: under raised carriageway with no road on the ground."""
    up, ground = [], []   # (line, width); a road wholly on the ground stays one piece
    for e in edges:
        v = [y.get(k, 0.0) for k in e.idx]
        if max(v) <= 0.15: ground.append((LineString(e.pts), e.w)); continue
        line = LineString(e.pts)
        for i in range(len(v) - 1):
            (up if max(v[i], v[i + 1]) > 0.15 else ground).append((ops.substring(line, e.s[i], e.s[i + 1]), e.w))
    if not up: return Polygon()
    strips = lambda ss, grow: union([s.buffer(w / 2 + grow, cap_style="round", quad_segs=1) for s, w in ss])
    top = strips(up, 0.35)
    if not ground: return top
    near = STRtree([s for s, _ in ground]).query(top, predicate="dwithin", distance=max(w for _, w in ground))
    return diff(top, strips([ground[i] for i in near.tolist()], 0.05)) if len(near) else top

# ---------------------------------------------------------------- what may not stand in a deck
PARAPET, HEADROOM = 0.85, 4.5   # above the deck: the wall at its edge, and room for a truck
SIDE = 0.35                     # the deck is this much wider than the carriageway, each side

def decks(edges, y, near):
    """The raised carriageway round a region as (polygon, lowest y, highest y) per sample step."""
    out = []
    for e in (edges[i] for i in near):
        v = [y.get(k, 0.0) for k in e.idx]
        if max(v) <= 0.3: continue
        line = LineString(e.pts)
        for i in range(len(v) - 1):
            if max(v[i], v[i + 1]) <= 0.3: continue
            seg = ops.substring(line, e.s[i], e.s[i + 1])
            out.append((seg.buffer(e.w / 2 + SIDE, cap_style="round", quad_segs=1), min(v[i], v[i + 1]), max(v[i], v[i + 1])))
    return out

def posts(g, lo, roads):
    """Where a raised roof can stand: up to four places round its edge clear of every carriageway, or none if they would
    not carry it (all on one side, or nowhere)."""
    lines, halves, tree = roads
    ring = g.buffer(-0.35).exterior if g.buffer(-0.35).geom_type == "Polygon" and not g.buffer(-0.35).is_empty else None
    if ring is None: return []
    free = [p for p in (ring.interpolate(d) for d in np.arange(0, ring.length, 1.0))
            if all(lines[j].distance(p) > halves[j] + 0.6 for j in tree.query(p, predicate="dwithin", distance=20))]
    if not free: return []
    span = math.hypot(g.bounds[2] - g.bounds[0], g.bounds[3] - g.bounds[1])
    chosen = [max(free, key=lambda p: p.distance(g.centroid))]
    while len(chosen) < 4:
        p = max(free, key=lambda p: min(p.distance(c) for c in chosen))
        if min(p.distance(c) for c in chosen) < 2: break
        chosen.append(p)
    # they must stand on both sides of the middle
    mid = g.centroid
    sides = [(p.x - mid.x, p.y - mid.y) for p in chosen]
    if not any(a[0] * b[0] + a[1] * b[1] < 0 for a in sides for b in sides): return []
    return chosen

def clear_buildings(records, quads, tree, ox, oz, stat, roads):
    """The tile's buildings with nothing reaching into a deck or the room above it. A building that clears the underside
    stays. One mostly under a high deck is lowered; else the strip is cut out of its outline, or it goes."""
    W = Writer(10, ox, oz); count = 0
    moved = []     # mapped roofs across a deck (toll canopies, station roofs on a bridge): (outline, new lowest y)
    canopy = lambda head: not head[4] & 255 and ((int(head[3]) & 0xFFFF) << 8 | (int(head[4]) & 0xFFFF) >> 8) == 0x8A8C8E
    for head, q in records:
        if not canopy(head) or len(q) < 3: continue
        g = shapely.make_valid(Polygon(q / 10.0 + (ox, oz)))
        lo, hi = head[0] / 10, head[1] / 10
        hit = [quads[j] for j in tree.query(g, predicate="intersects").tolist()]
        inside = sum(g.intersection(h[0]).area for h in hit if lo < h[2] + HEADROOM and hi > h[1] - DECK - 0.2)
        if not (20 < g.area < 600 and inside > 0.3 * g.area): continue
        under, over = min(h[1] for h in hit) - DECK, max(h[2] for h in hit)
        # a deep one that fits underneath belongs there (the Riverwalk's arcade below Lake Shore Drive); else it goes on top
        low = hi - lo >= 2 and under - 0.3 - (hi - lo) >= 2.2
        new = under - 0.3 - (hi - lo) if low else over + HEADROOM
        stand = posts(g, new, roads)
        moved.append((g, new if stand else None, stand, head))
    for head, q in records:
        def keep(h, ring):
            W.put(*(int(v) for v in h)); W.path([(int(a), int(b)) for a, b in ring])
        lo, hi = head[0] / 10, head[1] / 10
        pts = q / 10.0 + (ox, oz)
        g = shapely.make_valid(Polygon(pts)) if len(pts) >= 3 else None
        hit = []
        if canopy(head) and g is not None and g.area < 600:
            mine = [m for m in moved if g.intersects(m[0].buffer(1))]   # its landings move with it
            if any(m[1] is None for m in mine): stat["mapped roofs dropped: nothing could carry them"] += 1; continue
            if mine:
                for o, y1, stand, roof in mine:
                    if roof is head:
                        for p in stand:
                            h = head.copy(); h[0] = 0; h[1] = round(y1 * 10); h[2] = 0
                            keep(h, [W.q(c) for c in ((p.x - .15, p.y - .15), (p.x + .15, p.y - .15), (p.x + .15, p.y + .15), (p.x - .15, p.y + .15))])
                            count += 1; stat["posts"] += 1
                near = [m[1] for m in mine]
                h = head.copy(); h[0] = round(min(near) * 10); h[1] = h[0] + head[1] - head[0]
                keep(h, q); count += 1; stat["mapped roofs moved clear of a deck"] += 1
                continue
        # other structure (style 0: the L's deck, rail bridges, stations) is what the heights were solved against
        for j in (tree.query(g, predicate="intersects").tolist() if g is not None and (head[4] & 255 or canopy(head) and g.area >= 600) else []):
            strip, y0, y1 = quads[j]
            under = y0 - DECK
            # an earth ramp (under 2.5 m) is solid down to the ground
            if lo < y1 + HEADROOM and (y0 < 2.5 or hi > under - 0.2) and g.intersection(strip).area > 0.5: hit.append((strip, under, y0))
        if not hit: keep(head, q); count += 1; continue
        cut = shapely.union_all([h[0] for h in hit])
        rest = [p for p in polys(g.difference(cut)) if p.area > 12]
        room = min(h[1] for h in hit) - 0.3
        if sum(p.area for p in rest) < 0.5 * g.area and lo == 0 and room >= 3.0:
            h = head.copy(); h[1] = math.floor(room * 10); h[2] = 0
            keep(h, q); count += 1; stat["buildings lowered under a deck"] += 1
            continue
        if not rest or sum(p.area for p in rest) < 0.3 * g.area: stat["buildings removed for a deck"] += 1; continue
        stat["buildings cut back from a deck"] += 1
        h = head.copy(); h[2] = 0
        for p in rest:
            for piece in unholed(p):
                ring = list(shapely.geometry.polygon.orient(piece.simplify(0.15), 1).exterior.coords)[:-1]
                if len(ring) >= 3: keep(h, [W.q(c) for c in ring]); count += 1
    return [count] + W.out

def write(res, city, which):
    by = collections.defaultdict(list)
    for e in res["edges"]: by[e.region].append(e)
    y = res["y"]
    raised = [e for e in res["edges"] if any(y.get(k, 0) > 0.15 for k in e.idx)]
    geo = STRtree([LineString(e.pts) for e in raised]) if raised else None
    everything = STRtree([LineString(e.pts) for e in res["edges"]])
    sizes, stat = {}, collections.Counter()
    every = sorted(tuple(map(int, f[2:-5].split("_"))) for f in os.listdir(city) if f.startswith("r_"))
    for rx, rz in (every if which == "all" else which):
        path = f"{city}/r_{rx}_{rz}.json"
        s, meta = read_words(path)
        before = os.path.getsize(path)
        tiles, _, _, tail, end = walk(s)
        if end < len(s): sys.exit(f"{path}: heights are already there; start from a fresh build")
        R = box(*rbox(rx, rz, 20))
        remove = Polygon()
        if geo is not None and len(geo.query(R)):
            remove = under_decks([res["edges"][i] for i in everything.query(R)], y).intersection(R)
        words = s.view("<u2")
        ox, oz = rx * REGION, rz * REGION
        near = everything.query(R)
        quads = decks(res["edges"], y, near)
        qtree = STRtree([q[0] for q in quads]) if quads else None
        swaps = []   # (start, stop, the words that replace them)
        low = [q[0] for q in quads if 0.6 < (q[1] + q[2]) / 2 < DECK + 4.5]   # a train would not fit under these
        low_decks = shapely.union_all(low) if low else None
        if low_decks is not None: shapely.prepare(low_decks)
        close_by = [res["edges"][i] for i in near]
        nl = [LineString(e.pts) for e in close_by]
        carriage = (nl, [e.w / 2 for e in close_by], STRtree(nl))
        if quads:
            for t, tile in enumerate(tiles):
                cell = box(ox + t % 4 * TILE, oz + t // 4 * TILE, ox + (t % 4 + 1) * TILE, oz + (t // 4 + 1) * TILE)
                if not len(qtree.query(cell.buffer(60))): continue
                (a, b), records = tile["buildings"]
                swaps.append((a, b, clear_buildings(records, quads, qtree, ox, oz, stat, carriage)))
                (a, b), rails = tile["rails"]
                if rails and low_decks is not None:
                    W = Writer(10, ox, oz); count = 0; changed = False
                    for q in rails:
                        line = LineString(q / 10.0 + (ox, oz))
                        if not line.intersects(low_decks): W.path([(int(u_), int(v_)) for u_, v_ in q]); count += 1; continue
                        changed = True
                        rest = line.difference(low_decks)
                        for part in getattr(rest, "geoms", [rest]):
                            if part.geom_type == "LineString" and part.length > 0.5: W.path([W.q(c) for c in part.coords]); count += 1
                    if changed: swaps.append((a, b, [count] + W.out)); stat["tiles with track taken out under a low deck"] += 1
                (a, b), trees = tile["trees"]
                if len(trees):
                    p = shapely.points(trees / 10.0 + (ox, oz))
                    low = [j for j, q in enumerate(quads) if q[1] < 12]
                    bad = set()
                    if low: bad = set(STRtree([quads[j][0] for j in low]).query(p, predicate="dwithin", distance=1.5)[0].tolist())
                    stat["trees removed for a deck"] += len(bad)
                    kept = [int(v) for k, xz in enumerate(trees) if k not in bad for v in xz]
                    swaps.append((a, b, [len(kept) // 2] + kept))
        if not remove.is_empty:
            def poly(rings):
                r = [(q / 10.0 + (ox, oz)) for q in rings]
                return poly_only(shapely.make_valid(Polygon(r[0], r[1:])))
            for t, tile in enumerate(tiles):
                (a0, a1, road), (b0, b1, walk_) = tile["layers"][0], tile["layers"][1]
                cell = box(ox + t % 4 * TILE, oz + t // 4 * TILE, ox + (t % 4 + 1) * TILE, oz + (t // 4 + 1) * TILE)
                cut = poly_only(remove.intersection(cell))
                if cut.is_empty: continue
                R0 = union([poly(p) for p in road])
                gone = inter(R0, cut)
                if gone.is_empty or gone.area < 1: continue
                for start, stop, g in ((a0, a1, diff(R0, gone)), (b0, b1, join(union([poly(p) for p in walk_]), gone))):
                    W = Writer(10, ox, oz)
                    ps = [p for p in polys(g) if p.area > 0.3]
                    W.put(len(ps))
                    for p in ps: W.poly(p)
                    swaps.append((start, stop, W.out))
        out, at = [], 0
        for start, stop, new in sorted(swaps, key=lambda v: v[0]):
            out += [words[at:start], (np.array(new, np.int64) & 0xFFFF).astype("<u2")]
            at = stop
        out.append(words[at:])
        if tail < 2: out.append(np.zeros(16 * (2 - tail), "<u2"))   # the reader tells the sections apart by their order
        sec = section(by[rx, rz], y)
        out.append((np.array(sec, np.int64) & 0xFFFF).astype("<u2"))
        save(path, np.concatenate(out).astype("<u2").tobytes(), meta)
        sizes[f"{rx}_{rz}"] = (before, os.path.getsize(path), len(sec) * 2)
    print(json.dumps(dict(stat)), flush=True)
    return sizes


def far_heights(res, city):
    """far.json: the raised major roads' heights. Old readers see the same roads with a few more points on them; the
    heights are in the meta, {"unit": 4, "ry": [[road index, [y per point, 0.1 m]], ...]}, for raised lines only."""
    path = f"{city}/far.json"
    s, meta = read_words(path)
    u, U = s.view("<u2"), meta["unit"]
    i = 0
    def skip(): nonlocal i; i += 2 * int(u[i]) + 1
    for _ in range(2):   # land, parks
        polygons = int(u[i]); i += 1
        for _ in range(polygons):
            rings = int(u[i]); i += 1
            for _ in range(rings): skip()
    start = i
    count = int(u[i]); i += 1
    roads = []
    for _ in range(count):
        cls, n = int(u[i]), int(u[i + 1]); i += 2
        roads.append((cls, np.cumsum(s[i:i + 2 * n].reshape(n, 2).astype(np.int64), axis=0))); i += 2 * n
    end = i
    y, edges = res["y"], res["edges"]
    main = [e for e in edges if e.cls <= 3 and max(y.get(k, 0.0) for k in e.idx) > 0.3]
    lines = np.array([LineString(e.pts) for e in main], dtype=object)
    tree = STRtree(lines)
    out, ry = Writer(1), []
    out.put(count)
    for index, (cls, q) in enumerate(roads):
        pts = q * float(U)
        length = np.hypot(*np.diff(pts, axis=0).T)
        cum = np.concatenate(([0], np.cumsum(length)))
        heights, at = [], np.unique(np.concatenate([cum, np.arange(0, cum[-1], 24.0)]))
        k = np.searchsorted(cum, at, "right").clip(1, len(pts) - 1) - 1
        d = (pts[k + 1] - pts[k]) / np.maximum(1e-9, length[k])[:, None]
        p = pts[k] + d * (at - cum[k])[:, None]
        h = np.zeros(len(at))
        a, b = tree.query(shapely.points(p), predicate="dwithin", distance=7.0)
        best = {}
        for n, j in zip(a.tolist(), b.tolist()):
            e = main[j]
            if e.cls != cls: continue
            point = shapely.points(p[n])
            f = shapely.line_locate_point(lines[j], point)
            m = max(0, min(len(e.pts) - 2, int(np.searchsorted(e.cum, f, "right")) - 1))
            t = e.pts[m + 1] - e.pts[m]
            if abs(float(t @ d[n])) < 0.85 * math.hypot(*t): continue
            far = shapely.distance(point, lines[j])
            if n not in best or far < best[n]:
                best[n] = far; h[n] = np.interp(f, e.s, [y.get(v, 0.0) for v in e.idx])
        if h.max() > 0.5:
            keep = set(np.searchsorted(at, cum).tolist())   # the old points, and where the profile bends
            todo = [(0, len(at) - 1)]
            while todo:
                lo, hi = todo.pop()
                if hi - lo < 2: continue
                off = np.abs(h[lo + 1:hi] - np.interp(at[lo + 1:hi], [at[lo], at[hi]], [h[lo], h[hi]]))
                m = int(off.argmax())
                if off[m] > 0.6: keep.add(lo + 1 + m); todo += [(lo, lo + 1 + m), (lo + 1 + m, hi)]
            path_, ys = [], []
            for n in sorted(keep):
                c = (int(round(p[n, 0] / U)), int(round(p[n, 1] / U)))
                if path_ and c == path_[-1]: continue
                path_.append(c); ys.append(int(round(h[n] * 10)))
            if len(path_) < 2: path_, ys = [tuple(int(v) for v in c) for c in q], [0] * len(q)
            else: ry.append([index, ys])
        else:
            path_ = [(int(a_), int(b_)) for a_, b_ in q]
        out.put(cls); out.path(path_)
    words = np.concatenate([u[:start], (np.array(out.out, np.int64) & 0xFFFF).astype("<u2"), u[end:]])
    before = os.path.getsize(path)
    save(path, words.tobytes(), dict(meta, ry=ry))
    print(f"far.json: {len(ry)} of {count} major road lines raised, {before} -> {os.path.getsize(path)} bytes", flush=True)


def report(res):
    y, edges = res["y"], res["edges"]
    slopes, top = [], 0
    over = collections.Counter()
    for e in edges:
        v = [y.get(k, 0.0) for k in e.idx]
        if max(v) < 0.05: continue
        d = e.len / (len(e.s) - 1)
        g = max(abs(a - b) / max(d, 0.1) for a, b in zip(v, v[1:]))
        slopes.append(g); top = max(top, max(v))
        over["<=5%" if g <= 0.051 else "<=7%" if g <= 0.071 else "<=9%" if g <= 0.091 else ">9%"] += 1
    per = collections.defaultdict(list)
    for e in edges: per[e.region].append(e)
    size = sorted((len(section(v, y)) * 2, k) for k, v in per.items())
    nz = [s for s, _ in size if s > 2]
    return dict(edges=len(edges), raised_edges=len(slopes), steepest=round(max(slopes, default=0), 3), slopes=dict(over), highest=round(top, 1),
                crossings_without_connector=res["crossings"], notes=dict(res["stat"]),
                requirements={f"{a}: {b}": v for (a, b), v in sorted(res["done"].items())},
                unresolved=len(res["unresolved"]), overlapping=res["overlap"], made_level=res["flat"], cutting_through=collections.Counter(c[2] for c in res["cuts"]),
                section_bytes_raw=dict(total=sum(s for s, _ in size), median_raised_region=nz[len(nz) // 2] if nz else 0,
                                       largest=size[-1][0] if size else 0, largest_region=f"{size[-1][1][0]}_{size[-1][1][1]}"))


def main():
    a = sys.argv[1:]
    def opt(name, default=None):
        if name not in a: return default
        i = a.index(name); v = a[i + 1]; del a[i:i + 2]; return v
    city = opt("--city", "public/city")
    rep = opt("--report")
    which = None
    if "--write" in a:
        i = a.index("--write"); w = a[i + 1:]; del a[i:]
        which = "all" if w == ["all"] else [tuple(map(int, v.split(","))) for v in w]
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    res = solve(a[0], city, root)
    r = report(res)
    print(json.dumps(r, indent=1))
    if rep: json.dump(dict(r, list=[(round(x, 1), round(z, 1), w) for x, z, w in res["unresolved"]]), open(rep, "w"))
    if which:
        for k, v in write(res, city, which).items(): print(k, "file bytes", v[0], "->", v[1], "section", v[2])
        if which == "all": far_heights(res, city)

if __name__ == "__main__": main()
