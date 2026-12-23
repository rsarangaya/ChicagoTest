"""Solid, walkable parts of the elevated stations (platforms, railings, posts, stairs, houses, transfer bridges)
as building boxes for city.json, plus the measurements src/stations.js needs to draw the rest.
Station by station; facts and sources are in docs/stations.md."""
import math, collections
import shapely
from shapely.geometry import Polygon, LineString, Point

FLOOR, IN, RUN = 7.6, 1.6, 0.42     # platform top, inner edge from track centre, stair tread
WOOD, DECK, PALE = 0x8A6E52, 0x8F8A80, 0xB4B0A8

# len: platform length (from the Overture platform outlines; State/Lake is assumed)
# cover: share of the length under the canopy. posts: post colour, None where the canopy stands on the outer edge
# at: cross streets the stairs should be near. rail: railing colour. w: platform width
def S(length, cover, posts, rail, floor, at, w=3.2): return dict(len=length, cover=cover, posts=posts, rail=rail, floor=floor, at=at, w=w)
SPEC = {
    "Sedgwick":                  S(130, .60, 0x4A5B4A, 0x3E4A3E, WOOD, ["N Sedgwick St"]),
    "Chicago":                   S(140, .65, 0x44524C, 0x39423E, WOOD, ["W Chicago Ave"]),
    "Merchandise Mart":          S(145, .80, None,     0xE4E6E6, WOOD, ["W Kinzie St"]),
    "Clinton":                   S(133, .85, 0x3E6B50, 0xE8ECE8, WOOD, ["N Clinton St"]),
    "Clark/Lake":                S(137, .95, None,     0x8E959A, DECK, ["N Clark St", "N LaSalle St"], 3.6),
    "State/Lake":                S(120, .40, 0x4E4A40, 0x5A554A, WOOD, ["N State St"]),
    "Washington/Wabash":         S(130, .92, None,     0xC9D2D4, PALE, ["E Washington St", "E Madison St"], 3.8),
    "Adams/Wabash":              S(140, .85, 0x5C5A48, 0x6A6654, WOOD, ["E Adams St"]),
    "Harold Washington Library": S(132, .75, None,     0x2F5A45, DECK, ["S State St", "S Dearborn St"]),
    "LaSalle/Van Buren":         S(128, .50, 0xDAD6C8, 0xF0EEE6, WOOD, ["S LaSalle St"]),
    "Quincy":                    S(128, .60, 0x35503F, 0x2F4A3A, WOOD, ["W Quincy St", "S Wells St"]),
    "Washington/Wells":          S(138, .72, None,     0xC4C9CC, WOOD, ["W Washington St", "W Madison St"]),
    "Roosevelt":                 S(135, .90, 0x2E7C78, 0xAEB6BA, DECK, ["E Roosevelt Rd"]),
}
CREAM, BRICK = 0xD8CBA4, 0x96503A
# houses: (where along the platform pair, level, length, depth, y0, y1, colour, wall style, kind)
# "west" = the western end; None = at the first cross street
HOUSES = {
    "Quincy":            [(None, "platform", 11, 3.6, 6.2, 10.3, CREAM, 0, "quincy")],
    "LaSalle/Van Buren": [("west", "platform", 10, 3.4, 6.2, 10.0, 0xCFC6AA, 0, "lasalle")],
    "Chicago":           [(None, "platform", 10, 3.4, 3.8, 10.4, 0x8E4A38, 1, "chicago")],
    "State/Lake":        [("mid", "platform", 6, 2.6, 6.2, 9.8, 0x7A7460, 0, "peak")],
    "Sedgwick":          [(None, "street", 13, 8.0, 0, 5.2, BRICK, 1, "sedgwick")],
    "Harold Washington Library": [(None, "street", 12, 4.5, 0, 4.6, BRICK, 1, "library")],
    "Washington/Wabash": [(None, "street", 3, 3, 0, 10.2, 0x9FC4CC, 2, "lift")],
}
BRIDGES = {"Clark/Lake": (1, -1), "Adams/Wabash": (1,)}   # directions the stairs run down, on each platform


def frame(line, s):
    a, b = line.interpolate(max(0, s - 1.5)), line.interpolate(min(line.length, s + 1.5))
    d = math.dist((a.x, a.y), (b.x, b.y))
    p = line.interpolate(s)
    return p.x, p.y, (b.x - a.x) / d, (b.y - a.y) / d


def strip(line, s0, s1, o0, o1):
    """Polygon covering distance s0..s1 along the line, o0..o1 metres to the right of travel (numbers or f(s))."""
    n = max(1, math.ceil((s1 - s0) / 6))
    fr = [(s0 + (s1 - s0) * i / n,) for i in range(n + 1)]
    fr = [(s, *frame(line, s)) for s, in fr]
    side = lambda o: [(x - tz * v, z + tx * v) for s, x, z, tx, tz in fr for v in [o(s) if callable(o) else o]]
    return Polygon(side(o0) + side(o1)[::-1])


class Platform:
    def __init__(self, si, name, line, s, side):
        self.si, self.name, self.line, self.s, self.side = si, name, line, s, side
        self.spec = SPEC[name]
        self.len, self.w = self.spec["len"], self.spec["w"]
        self.taken = []      # s ranges (from the centre) without posts
        self.open = []       # s ranges without outer railing
        self.holes, self.stairs = [], []

    def at(self, a, o):      # world point: a along from the centre, o metres from the track towards the platform
        x, z, tx, tz = frame(self.line, self.s + a)
        o *= self.side
        return (x - tz * o, z + tx * o)

    def strip(self, a0, a1, o0, o1):
        S_, k = self.s, self.side
        f = lambda o: (lambda s: k * o(s - S_)) if callable(o) else k * o
        return strip(self.line, S_ + a0, S_ + a1, f(o0), f(o1))

    def along(self, p):      # distance from the centre of the point of the track nearest to p
        return self.line.project(Point(p)) - self.s


def build(plats, stations, track, walk, grass, footprints, streets):
    """plats: Platform list. streets: {name: geometry}. Returns boxes, platform polygons, stair feet areas."""
    boxes, stair_area, missing = [], [], []
    def box_(lo, hi, col, g, st=0):
        for p in getattr(g, "geoms", [g]):
            if p.geom_type == "Polygon" and p.area > 0.02: boxes.append((lo, hi, col, st, p))
    clear = track.buffer(IN - 0.05)

    # measurements: half the distance to the other track, and the platform outline
    for p in plats:
        def gap(a, p=p):
            x, z = p.at(a, 0); qx, qz = p.at(a, 1)
            hit = LineString([(x + (qx - x) * 2, z + (qz - z) * 2), (x + (qx - x) * 14, z + (qz - z) * 14)]).intersection(track)
            return min((math.dist((x, z), (g.x, g.y)) for g in getattr(hit, "geoms", [hit]) if not g.is_empty and g.geom_type == "Point"), default=9) / 2
        p.island = p.name == "Roosevelt"
        if p.island:
            p.half = lambda a, p=p, gap=gap: max(IN + 0.3, gap(a))
            p.mid, p.poly = p.half(0), p.strip(-p.len / 2, p.len / 2, IN, p.half)
        else:   # the other track is on the far side from the platform
            x, z = p.at(0, 0); qx, qz = p.at(0, -1)
            hit = LineString([(x + (qx - x) * 2, z + (qz - z) * 2), (x + (qx - x) * 12, z + (qz - z) * 12)]).intersection(track)
            p.mid = min((math.dist((x, z), (g.x, g.y)) for g in getattr(hit, "geoms", [hit]) if not g.is_empty and g.geom_type == "Point"), default=3.8) / 2
            p.poly = p.strip(-p.len / 2, p.len / 2, IN, IN + p.w)
        p.poly = shapely.make_valid(p.poly).difference(clear)
    platform_area = shapely.union_all([p.poly for p in plats])
    deck = track.buffer(2.45)
    solid = shapely.union_all(footprints)
    ground = shapely.union(walk, grass)
    free = ground.difference(shapely.union_all([solid.buffer(0.3), deck, platform_area.buffer(0.3)]))
    under = ground.difference(shapely.union_all([solid.buffer(0.3), deck]))   # stairs up to an island platform
    for g in (free, under, solid): shapely.prepare(g)
    taken = []

    def targets(p):
        out = []
        for nm in p.spec["at"]:
            g = streets.get(nm)
            if g is None: continue
            hit = p.line.intersection(g.buffer(1))
            parts = [h for h in getattr(hit, "geoms", [hit]) if not h.is_empty]
            a = [p.line.project(h.centroid) - p.s for h in parts]
            a = [v for v in a if abs(v) < p.len / 2 + 40]
            if a: out.append(max(-p.len / 2, min(p.len / 2, min(a, key=abs))))
        return out

    # station houses
    for p in plats:
        for where, level, length, depth, y0, y1, col, st, kind in HOUSES.get(p.name, []):
            if level == "street" and stations[p.si]["houses"]: continue   # one per station, either side
            if where == "west": a = min((-p.len / 2 + length / 2, p.len / 2 - length / 2), key=lambda v: p.at(v, 0)[0])
            elif where == "mid": a = 0
            else: a = (targets(p) or [0])[0]
            a = max(-p.len / 2 + length / 2, min(p.len / 2 - length / 2, a))
            done = False
            for shift in sorted(range(-40, 41, 3), key=abs):
                b = a + shift
                if abs(b) > p.len / 2 - length / 2 or done: continue
                for d, length in ((depth, length), (depth * .75, length), (depth * .55, length * .8), (3, 7)):
                    if level == "platform":
                        g = p.strip(b - length / 2, b + length / 2, IN + p.w, IN + p.w + d)
                        ok = not (solid.intersects(g) or g.intersects(clear) or any(t.intersects(g) for t in taken))
                    else:
                        g = None
                        for o in range(4, 30):
                            c = p.strip(b - length / 2, b + length / 2, o, o + d)
                            if free.contains(c) and not any(t.intersects(c) for t in taken): g = c; break
                        ok = g is not None
                    if not ok: continue
                    taken.append(g); box_(y0, y1, col, g, st)
                    q = list(g.minimum_rotated_rectangle.exterior.coords)
                    c = g.centroid
                    front = p.at(b, IN + p.w - 1)
                    nx, nz = front[0] - c.x, front[1] - c.y
                    x, z, tx, tz = frame(p.line, p.s + b)
                    s_ = 1 if (-tz * nx + tx * nz) > 0 else -1
                    stations[p.si]["houses"].append(dict(kind=kind, x=round(c.x, 1), z=round(c.y, 1), nx=round(-tz * s_, 3), nz=round(tx * s_, 3),
                                                        w=length, d=round(d, 1), y0=y0, y1=y1))
                    if level == "platform":
                        p.open.append((b - 1.2, b + 1.2)); p.taken.append((b - length / 2, b + length / 2))
                    done = True
                    break

    # transfer bridges, with a stair up from each platform
    for name, ways in BRIDGES.items():
        a_, b_ = [p for p in plats if p.name == name][:2]
        ab = 8 if name == "Adams/Wabash" else 0
        bb = b_.along(a_.at(ab, 0))
        def quad(o, s0, s1):   # a band across the tracks between distance o on both platforms
            return Polygon([a_.at(ab + s0, o), a_.at(ab + s1, o), b_.at(bb - s1, o), b_.at(bb - s0, o)])
        outer, inner = IN + a_.w, IN + a_.w - 1.5
        box_(11.0, 11.4, 0x6E7478, quad(outer, -1.2, 1.2))
        for s0 in (-1.3, 1.18): box_(12.15, 12.55, a_.spec["rail"], quad(inner, s0, s0 + .12))
        for p, c in ((a_, ab), (b_, bb)):
            box_(12.15, 12.55, p.spec["rail"], p.strip(c - 1.2, c + 1.2, outer - .12, outer))
            lo, hi = c, c
            for w in ways:
                for i in range(10):
                    s0, s1 = sorted((c + w * (1.2 + RUN * (9 - i)), c + w * (1.2 + RUN * (10 - i))))
                    box_(FLOOR, round(FLOOR + 3.8 * (i + 1) / 10, 1), 0x6E6A64, p.strip(s0, s1, inner, outer))
                lo, hi = min(lo, c + w * 5.4), max(hi, c + w * 5.4)
                p.stairs.append((p.at(c + w * 5.4, (inner + outer) / 2), p.at(c + w * 1.2, (inner + outer) / 2), 1.5, FLOOR, 11.4))
            p.taken.append((lo - .5, hi + .5))
        stations[a_.si]["bridge"] = [round(v, 1) for v in (*a_.at(ab, outer), *b_.at(bb, outer))]

    def flight(p, top, ux, uz, width):
        """20 treads climbing along (ux, uz) to `top`; thin slabs, open underneath."""
        px, pz = top
        def rect(u0, u1, v0=-width / 2, v1=width / 2):
            return Polygon([(px + ux * u - uz * v, pz + uz * u + ux * v) for u, v in ((u0, v0), (u1, v0), (u1, v1), (u0, v1))])
        for i in range(20):
            h = round(0.12 + (FLOOR - 0.12) * (i + 1) / 20, 1)
            box_(round(h - 0.5, 1) if h > 1.3 else 0, h, 0x6E6A64, rect(RUN * (i - 20), RUN * (i - 19)))
        foot = (px - ux * RUN * 20, pz - uz * RUN * 20)
        p.stairs.append((foot, top, width, 0.12, FLOOR))
        stations[p.si]["stairs"].append(dict(x=round(foot[0] - ux * .6, 1), z=round(foot[1] - uz * .6, 1)))
        return rect

    # stairs from the street, as near the real cross streets as the pavement allows
    for p in plats:
        half = p.len / 2
        goals = targets(p)
        if len(goals) < 2: goals = (goals or [0]) + [(-.3 if not goals or goals[0] > 0 else .3) * p.len]
        if abs(goals[0] - goals[1]) < 30: goals[1] = goals[0] + (-34 if goals[0] > 0 else 34)
        if p.island:
            for goal in (-32, 30):
                for a, way in sorted(((a, w) for a in range(-int(half) + 12, int(half) - 11, 2) for w in (1, -1)), key=lambda c: abs(c[0] - goal)):
                    top = p.at(a, p.half(a) - .02)
                    x, z, tx, tz = frame(p.line, p.s + a)
                    ux, uz = tx * way, tz * way
                    rect = lambda u0, u1, v: Polygon([(top[0] + ux * u - uz * w, top[1] + uz * u + ux * w) for u, w in ((u0, -v), (u1, -v), (u1, v), (u0, v))])
                    foot = rect(-RUN * 20 - 1.2, 0, 1.0)
                    if p.half(a) < 2.6 or p.half(a - way * 8) < 2.6 or not under.contains(foot) or any(t.intersects(foot) for t in taken): continue
                    # one stair serves both halves of the island: the other half just gets the same hole
                    taken.append(foot); stair_area.append(foot)
                    flight(p, top, ux, uz, 2.0)
                    hole = rect(-RUN * 10, 0, 1.1)
                    for q in plats:
                        if q.name == p.name and q.poly.intersects(hole):
                            q.poly = q.poly.difference(hole)
                            q.taken.append((q.along(top) - 6, q.along(top) + 2)); q.holes.append(hole)
                    for v0, v1 in ((-1.22, -1.1), (1.1, 1.22)):
                        box_(8.35, 8.75, p.spec["rail"], Polygon([(top[0] + ux * u - uz * v, top[1] + uz * u + ux * v) for u, v in ((-4.3, v0), (0, v0), (0, v1), (-4.3, v1))]))
                    box_(8.35, 8.75, p.spec["rail"], Polygon([(top[0] + ux * u - uz * v, top[1] + uz * u + ux * v) for u, v in ((-4.32, -1.2), (-4.2, -1.2), (-4.2, 1.2), (-4.32, 1.2))]))
                    break
            continue
        gaps = []
        for goal in goals[:2]:
            cand = [(abs(a - goal) + d * 1.5 + (15 if way == 0 else 0), d / 2, a, way)
                    for d in range(48) for a in range(-int(half) + 1, int(half), 2) for way in (1, -1, 0)]
            for _, d, a, way in sorted(cand):
                if any(abs(a - g[0]) < 24 for g in gaps): continue
                sa = p.s + a
                g0, g1 = sorted((a, a + way * 2.2)) if way else (a - 1.1, a + 1.1)
                if g0 < -half + 0.3 or g1 > half - 0.3 or sa - 12 < 0 or sa + 12 > p.line.length: continue
                if any(g0 < t1 and g1 > t0 for t0, t1 in p.taken): continue
                fx, fz, tx_, tz_ = frame(p.line, sa)
                lat = IN + p.w + d + (1 if way else 0)
                ux, uz = (tx_ * way, tz_ * way) if way else (tz_, -tx_)
                px, pz = fx - tz_ * lat, fz + tx_ * lat
                def rect(u0, u1, v0=-1.0, v1=1.0, px=px, pz=pz, ux=ux, uz=uz):
                    return Polygon([(px + ux * u - uz * v, pz + uz * u + ux * v) for u, v in ((u0, v0), (u1, v0), (u1, v1), (u0, v1))])
                foot = rect(-RUN * 20 - 1.2, 0)
                over = strip(p.line, p.s + g0, p.s + g1, IN + p.w - 0.05, lat + (1 if way else 0.05))
                if way: over = shapely.union(over, rect(0, 2.2))
                if not free.contains(foot) or solid.intersects(over) or over.intersects(clear) or any(t.intersects(shapely.union(foot, over)) for t in taken):
                    continue
                taken.append(shapely.union(foot, over)); stair_area.append(foot); gaps.append((g0, g1))
                flight(p, (px, pz), ux, uz, 2.0)
                box_(7.2, FLOOR, DECK, over)
                if way:   # rails on the two closed sides of the landing
                    box_(8.35, 8.75, p.spec["rail"], rect(2.2, 2.35))
                    box_(8.35, 8.75, p.spec["rail"], rect(0, 2.2, way - 0.08, way + 0.08))
                break
        p.open += gaps; p.taken += gaps
        if not gaps: missing.append(p.name)

    # platforms, edge strip, railing tops and canopy posts
    for p in plats:
        half = p.len / 2
        box_(6.2, FLOOR, p.spec["floor"], p.poly)
        box_(FLOOR, FLOOR + 0.02, 0xC9A227, p.strip(-half, half, IN, IN + 0.45))
        rails, at = [], -half
        for g0, g1 in sorted(p.open) + [(half, half)]:
            if g0 - at > 0.3: rails.append((at, g0))
            at = max(at, g1)
        if p.island: rails = []
        for a0, a1 in rails: box_(8.35, 8.75, p.spec["rail"], p.strip(a0, a1, IN + p.w - 0.14, IN + p.w))
        if p.name == "Harold Washington Library":   # the shed stands on brick walls
            for a0, a1 in rails: box_(FLOOR, 10.4, BRICK, p.strip(a0, a1, IN + p.w, IN + p.w + 0.3), 1)
        if p.island:     # end rails
            for a0, a1 in ((-half, -half + .15), (half - .15, half)): box_(8.35, 8.75, p.spec["rail"], p.strip(a0, a1, IN, p.half))
        c = p.spec["cover"] * half
        if p.spec["posts"] is not None:
            a = -c + 1.5
            while a < c - 1:
                if not any(t0 - 0.4 < a < t1 + 0.4 for t0, t1 in p.taken):
                    o = p.half(a) - .16 if p.island else IN + p.w / 2
                    if not any(h.distance(Point(p.at(a, o))) < .5 for h in p.holes):
                        top = 11.2 if p.name != "Roosevelt" else 11.0
                        box_(FLOOR, top, p.spec["posts"], p.strip(a - .12, a + .12, o - .12, o + .12))
                a += 9 if not p.island else 12

        axis = [p.at(-half + p.len * i / 20, 0) for i in range(21)]
        x, z = p.at(0, IN + 1.6 if p.island else IN + p.w / 2)
        tx, tz = frame(p.line, p.s)[2:]
        edge = lambda a, p=p: p.half(a) if p.island else IN + p.w
        signs = []
        for a in (-half * .55, -half * .1, half * .45):
            sx, sz = p.at(a, edge(a) - .22)
            qx, qz = p.at(a, 0)
            signs.append(dict(x=round(sx, 2), y=FLOOR + 2.1, z=round(sz, 2), yaw=round(math.atan2(qx - sx, qz - sz), 3)))
        stations[p.si]["platforms"].append(dict(
            x=round(x, 1), z=round(z, 1), dirx=round(tx, 3), dirz=round(tz, 3), len=p.len, side=p.side, island=int(p.island),
            w=p.w, mid=round(p.mid, 2), cover=round(c, 1), axis=[round(v, 2) for q in axis for v in q],
            edge=[round(edge(-half + p.len * i / 20), 2) for i in range(21)],
            rails=[[round(a, 1), round(b, 1)] for a, b in rails],
            taken=[[round(a, 1), round(b, 1)] for a, b in p.taken],
            flights=[[round(v, 2) for v in (*f, *t, wd, y0, y1)] for f, t, wd, y0, y1 in p.stairs],
            signs=signs))
    print("platforms", len(plats), "stairs", len(stair_area), "platforms without stairs", missing,
          "houses", sum(len(s["houses"]) for s in stations), "of", 2 * len(HOUSES))
    return boxes, platform_area, shapely.union_all(stair_area + taken)
