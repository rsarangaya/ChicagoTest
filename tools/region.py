"""One 2048 m region: ground, buildings, trees, the L, and its share of the road graph."""
import math, random, pickle, collections, os
import numpy as np, shapely
from shapely import ops
from shapely.geometry import LineString, Point, box, Polygon
from shapely.strtree import STRtree
from common import *
from roads import WIDTH, FOOT, mid_region
import widths
import parks
from downtown import POOLS, GREEN, isp, is_water, REPLACED
from widths import NOT_WALLS

M = 160   # margin read around a region, so geometry joins
LAWN = ("park", "garden", "zoo", "cemetery", "golf_course", "nature_reserve", "protected_landscape_seascape")
CLEAR = 4.5   # headroom over a roadway: what stands higher may span it
MASON = [0xA5674B, 0x8F5240, 0xB98A68, 0xC9B79A, 0xD6C8AE, 0xB7A58A, 0x9A8873, 0xC2A27E, 0x7D4A3C, 0xCFC4B4]
GLASSC = [0x6E8FA3, 0x7FA0AE, 0x5C7C92, 0x88A5AC, 0x64808A, 0x93AEBB]
CONC = [0xC8C2B6, 0xB4AFA6, 0xD8D2C6, 0xA8A49C, 0xBFB5A4]
DARK = [0x2E3033, 0x3A3632, 0x26292D]
HOUSEC = [0x9C5B43, 0x8A4B39, 0xAE7052, 0x7A4034, 0xB98A68, 0xC9B79A, 0xD8CFBC, 0xA9B0B0, 0x8E9AA2, 0xC7BCA0]
INDC = [0xA8A49C, 0xBFB5A4, 0x9A8873, 0x8F5240, 0xB4AFA6, 0x8C9296]
GARAGEC = [0xC8C2B6, 0x9A8873, 0xD8D2C6, 0x8F5240, 0x8E9AA2]
NAMED = {"Willis Tower": (0x1F2124, 3), "875 N Michigan": (0x2B2C2E, 3), "Aon Center": (0xE6E3DC, 5), "Trump International Hotel": (0x9DB8C6, 2),
         "CNA Center": (0x9B2B25, 3), "Marina": (0xD2C8B6, 4), "Wrigley": (0xF2EDE0, 1), "Tribune Tower": (0xCDC0A4, 1), "Merchandise Mart": (0xD5C6A6, 1),
         "Richard J. Daley": (0x4A342A, 3), "330 North Wabash": (0x1E1F22, 3), "Carbide": (0x2C4038, 1), "Chicago Board of Trade": (0xC4B79E, 1),
         "St. Regis": (0x6FA3B4, 2), "Franklin Center": (0xC9A894, 5), "311 South Wacker": (0xCDA793, 5), "Lake Point Tower": (0x3A3128, 3),
         "Chase Tower": (0xC4BFB4, 5), "Crain Communications": (0xE4E4E0, 4), "Water Tower": (0xDCCB9E, 1), "Two Prudential": (0xA7A6A4, 5)}
HEIGHT = {"Field Museum": 26, "The Art Institute of Chicago": 18,   # real roofs the data has far too low
          "Legal Sea Foods": 5, "Assumption Roman Catholic Church": 20}   # ...or far too high
SMALL = ("roof", "shelter", "kiosk", "service", "shed", "garage", "toilets")
HOMES = {"house", "detached", "semidetached_house", "terrace", "residential", "apartments", "bungalow", "dwelling_house", "semi"}
GARAGE = {"garage", "garages", "shed", "carport"}
WORKS = {"industrial", "warehouse", "manufacture", "hangar", "factory"}
POINTY = {"pyramidal", "cone", "dome", "onion", "hipped", "round", "gabled"}
AIR = dict(runway=45, taxiway=23, apron=20)

def color_of(c, d): return int(c[1:], 16) if c and len(c) == 7 and c[0] == "#" else d

def style(nm, h, color, rnd, named):
    if named:
        for k, v in NAMED.items():
            if k in nm: return v
    x = rnd.random()
    if h > 90: st = 2 if x < .45 else 5 if x < .65 else 3 if x < .8 else 1
    elif h > 35: st = 1 if x < .5 else 4 if x < .68 else 2 if x < .85 else 5
    else: st = 1 if x < .85 else 4
    pal = {1: MASON, 2: GLASSC, 3: DARK, 4: CONC, 5: CONC}[st]
    return (color_of(color, rnd.choice(pal)), st)

def narrow(g):
    c = list(g.minimum_rotated_rectangle.exterior.coords)
    return min(math.dist(c[0], c[1]), math.dist(c[1], c[2]))
def sane(r, g, h):   # heights the data (or the neighbour guess) cannot be right about
    cls, floors = r["class"], r["num_floors"]
    if not (r["height"] or floors):
        if cls in SMALL: return min(h, 5)
        if g.area < 200: return min(h, 6)
    if g.area < 200 and h > 12 and cls in SMALL: return 4
    if g.area < 150 and h > 12 and h > 6 * narrow(g): return 8                  # needle thin
    if floors and g.area < 500 and h > 30 and h > 9 * floors: return max(6, 4 * floors)
    return h


def kerb_strips(surface):
    """The roadway of each piece: square ends (a side street's rounded end would reach past the far kerb), and where
    pieces meet, a disc no wider than the second widest of them, so that bends and corners stay whole."""
    meet = collections.defaultdict(list)
    for i, (p, w, *_) in enumerate(surface):
        for x, z in (p.coords[0], p.coords[-1]): meet[round(x), round(z)].append((w, i, x, z))
    out = [p.buffer(w / 2, quad_segs=3 if w0 > 6 else 1, cap_style="flat") for p, w, w0, _ in surface]
    for ends in meet.values():
        if len(ends) < 2: continue
        ends.sort(reverse=True)
        w, i, x, z = ends[1]
        out[i] = out[i].union(Point(x, z).buffer(w / 2, quad_segs=3 if w > 6 else 1))
    return out


def build(rx, rz, cache, out):
    R = rbox(rx, rz); area = rbox(rx, rz, M); AREA = box(*area)
    ox, oz = R[0], R[1]
    mine = lambda x, z: R[0] <= x < R[2] and R[1] <= z < R[3]
    dir_ = f"{cache}/{rx}_{rz}"
    load = lambda n: rows(table(f"{dir_}/{n}.parquet")) if os.path.exists(f"{dir_}/{n}.parquet") else []
    G = pickle.load(open(f"{cache}/r_{rx}_{rz}.pkl", "rb"))   # this region's share of the global things
    DTB = box(*DT)
    clip = lambda g: shapely.make_valid(g).intersection(AREA) if not AREA.contains(g) else g
    segs, lu, la, infra = load("seg"), load("landuse"), load("land"), load("infra")

    # ---------- ground ----------
    surface, paths, aisles, raised_road, express = [], [], [], set(), set()
    for s in segs:
        g, c = s["g"], s["class"]
        if s["subtype"] != "road" or g.geom_type != "LineString" or g.length < 0.5: continue
        if c in FOOT:
            if not s["road_flags"] and not s["level_rules"] and s["subclass"] not in ("sidewalk", "crosswalk") and s["id"] not in G["scraps"]: paths.append(g)
            continue
        if c not in WIDTH: continue
        if s["subclass"] == "parking_aisle" and G.get("cta4c") and not s["level_rules"] and not s["road_flags"]: aisles.append(g.simplify(0.5))
        if s["subclass"] in ("driveway", "parking_aisle") and not g.intersects(DTB): continue
        fast = c in ("motorway", "trunk")
        for a, b, lv, p, w, pave in widths.parts(s, G["narrowed"]):
            if lv > 0: raised_road.add(len(surface))   # an overpass: it crosses above, though the game draws it on the ground
            w0 = widths.usual(s)
            if fast: pave = None; express.add(len(surface))   # no pavement along an expressway: its verge is grass
            elif pave is None and w0 > 6: pave = max(w0 / 2 + 2.4, w / 2 + 1.5)
            surface.append((p.simplify(0.3), w, w0, pave))
    paths += G["links"]   # paths that nearly meet are joined
    strips = kerb_strips(surface)
    street_t = STRtree(strips[:len(surface)])
    for r in infra:
        if r["class"] in AIR:
            g = r["g"]
            strips.append(shapely.simplify(g, 0.5) if isp(r) else g.simplify(0.5).buffer(AIR[r["class"]] / 2, cap_style="flat") if g.geom_type == "LineString" else Polygon())
    road_all = union([g for g in strips if g.intersects(AREA)])
    # pavement reaches as far as the surveyed sidewalks, elsewhere a usual width
    wide = union([p.buffer(pave, quad_segs=2) for p, w, w0, pave in surface if pave and p.distance(AREA) < 30])
    water = union([clip(r["g"].simplify(0.4)) for r in load("water") if is_water(r)])
    piers = union([clip(r["g"]) for r in infra if r["class"] == "pier" and isp(r)])
    water_in = diff(inter(water, AREA), piers)
    bridge = union([p for p in polys(inter(join(wide, road_all), water_in)) if p.area > 60])
    solid = diff(AREA, diff(water_in, bridge))
    road = inter(road_all, solid)
    flat = lambda rs, test, tol: union([clip(r["g"].simplify(tol)) for r in rs if isp(r) and test(r)])
    green = flat(lu + la, lambda r: r["class"] in GREEN or r["class"] in LAWN, 0.5)
    green = join(green, flat(lu, lambda r: r["class"] == "aerodrome", 1))
    homes_all = flat(lu, lambda r: r["class"] == "residential", 1)
    # front and back yards: residential land away from downtown, leaving a pavement along the streets
    yards = diff(diff(homes_all, wide), DTB)
    green = join(green, yards)
    pave = union([clip(r["g"].simplify(0.4)) for r in lu if isp(r) and r["class"] in ("pedestrian", "plaza")] +
                 [p.buffer(1.4, cap_style="flat", join_style="mitre") for p in (q.simplify(0.3) for q in paths) if p.distance(AREA) < 2])
    rest = diff(diff(solid, road), bridge)
    sand = inter(flat(la, lambda r: r["class"] in ("sand", "beach"), 0.5), rest); rest = diff(rest, sand)
    rail = inter(union([p.simplify(0.3).buffer(2.6, cap_style="flat") for p in G["grade"]]), rest); rest = diff(rest, rail)
    grass = diff(inter(green, rest), pave); rest = diff(rest, grass)
    # Ground nothing is mapped on: pavement only along streets and downtown; asphalt lots behind shops and industry;
    # otherwise grass (verges, vacant lots, yards)
    paved_band = union([inter(wide, AREA), inter(pave, AREA), inter(DTB, AREA)])
    walk = join(inter(rest, paved_band), diff(bridge, road))
    bare = diff(rest, paved_band)
    # parking lots (4c): mapped parking areas and the ground along parking aisles, taken out of pavement and grass
    lots, lot_src = Polygon(), []
    hard = inter(flat(lu, lambda r: r["class"] in ("commercial", "retail", "industrial"), 1), bare) if G.get("cta4c") else Polygon()
    if G.get("cta4c"):
        lot_src = [shapely.make_valid(r["g"].simplify(0.5)) for r in infra if r["class"] == "parking" and isp(r) and r["g"].area > 60 and r["id"] not in G["garages"]]
        lot_src = [g for g in lot_src if g.intersects(AREA)]
        ways = [a.buffer(4.5, cap_style="flat", join_style="mitre") for a in aisles if a.distance(AREA) < 5]
        if lot_src or ways or not hard.is_empty:
            paved = join(walk, bare)   # not out of parks and lawns: garages lie under them
            lots = union([p for p in polys(union([inter(union(lot_src + ways), paved), hard])) if p.area > 60])
            walk, bare = diff(walk, lots), diff(bare, lots)
    grass = join(grass, bare)
    lot_tree = STRtree(lot_src) if lot_src else None
    def bearing(p):   # direction of the longest side of the lot (degrees from east towards south, 0..179): stall rows follow it
        if lot_tree is not None:
            near = lot_tree.query(p, predicate="intersects")
            if len(near): p = max((lot_src[j] for j in near), key=lambda g: g.intersection(p).area)
        r = p.minimum_rotated_rectangle
        if r.geom_type != "Polygon": return 0
        c = list(r.exterior.coords)
        a, b = max(((c[0], c[1]), (c[1], c[2])), key=lambda e: math.dist(*e))
        return round(math.degrees(math.atan2(b[1] - a[1], b[0] - a[0]))) % 180
    LAYER = [road, walk, grass, sand, rail, bridge]
    shore = diff(AREA, water_in).boundary
    railings = shapely.intersection(bridge.boundary, water_in.buffer(-0.35))

    # ---------- buildings ----------
    par = collections.defaultdict(list)
    for r in load("part"): par[r["building_id"]].append(r)
    raw = []
    for r in load("building"):
        if r["is_underground"] or r["id"] in G.get("skip", ()): continue
        nm = (r["names"] or {}).get("primary") or ""
        for g in polys(r["g"]):
            if g.area < 14: continue
            c = g.centroid
            raw.append([r, nm, g, r["height"] or (r["num_floors"] or 0) * 3.6, c, in_dt(c.x, c.y)])
    use = [(r["class"], clip(r["g"])) for r in lu if isp(r) and r["class"] in ("residential", "industrial", "commercial", "retail")]
    usetree = STRtree([g for _, g in use])
    hit = collections.defaultdict(set)
    if raw and use:
        for i, j in zip(*usetree.query([q[4] for q in raw], predicate="within")): hit[int(i)].add(use[int(j)][0])
    known = [q for q in raw if q[3]]
    tree = STRtree([q[4] for q in known]) if known else None
    # what kind of building each one is, away from downtown: 6 house, 7 industrial; garages by the alley
    kind = []
    for i, q in enumerate(raw):
        r, nm, g, h, c, dt = q
        cls, sub, a, land = r["class"], r.get("subtype"), g.area, hit.get(i, set())
        k = None
        if not dt:
            if cls in GARAGE or (a <= 70 and (not h or h <= 5) and cls not in ("roof", "kiosk", "shelter")): k = "garage"
            elif cls in WORKS or sub == "industrial" or ("industrial" in land and a > 250): k = "works"
            elif a <= 340 and (not h or h <= 11.5) and (cls in HOMES or sub == "residential" or "residential" in land
                    or (not cls and not sub and a <= 240 and not land & {"commercial", "retail", "industrial"})): k = "house"
        kind.append(k)
    guessed = 0
    for i, q in enumerate(raw):
        if q[3]: continue
        guessed += mine(q[4].x, q[4].y)
        rnd = random.Random(q[0]["id"])
        if kind[i] == "garage": q[3] = 3.2
        elif kind[i] == "house": q[3] = rnd.choice((5.5, 6.5, 6.5, 8, 9.5))
        else:
            n = tree.query(q[4].buffer(90)) if tree else []
            hs = sorted(known[j][3] for j in n) or [9]
            q[3] = max(4, min(45, hs[len(hs) // 2])) if q[2].area > 90 else 4
    # The same building twice (two sources), and footprints wholly inside a taller solid one, which nobody can see
    doubled = {}
    if raw:
        geo = [shapely.make_valid(q[2]) for q in raw]
        tree_ = STRtree(geo)
        solid_one = lambda i: (raw[i][0]["class"] not in NOT_WALLS and not raw[i][0]["min_height"] and raw[i][0]["id"] not in par
                               and raw[i][0]["id"] not in G.get("canopy_ids", ()) and not raw[i][0]["is_underground"])
        rank = lambda i: (raw[i][1] in HEIGHT, raw[i][0]["id"] in par, bool(raw[i][0]["height"]), bool(raw[i][1]), geo[i].area, raw[i][0]["id"])
        pairs = sorted(zip(*(a.tolist() for a in tree_.query(geo, predicate="intersects"))), key=lambda p: rank(p[0]), reverse=True)
        for i, j in pairs:
            if i == j or i in doubled or j in doubled or rank(i) < rank(j) and geo[i].area >= geo[j].area: continue
            big, small = geo[i], geo[j]
            if small.area > big.area or small.area < 14: continue
            if big.intersection(small).area < 0.85 * small.area: continue
            r, nm = raw[j][0], raw[j][1]
            if nm in HEIGHT or r["id"] in par: continue
            same = small.area > 0.7 * big.area
            if not same and not (solid_one(i) and raw[j][3] <= raw[i][3] + 0.5 and not r["min_height"]): continue
            if same and (r["class"] in NOT_WALLS) != (raw[i][0]["class"] in NOT_WALLS) and r["class"] not in NOT_WALLS: continue
            doubled[j] = "the same building twice" if same else "hidden inside a taller footprint"
    L = G["downtown"]
    trim = G["trim"]
    shapely.prepare(trim)
    trim_low = G.get("trim_low", Polygon())
    shapely.prepare(trim_low)
    flights = G.get("stairs4c", Polygon())   # 4c stairs: headroom up to the platforms
    shapely.prepare(flights)
    boxes = collections.defaultdict(list)   # tile -> (lo, hi, apex, colour, style byte, ring)
    W = Writer(10, ox, oz)
    def put(lo, hi, apex, col, st, p):
        c = p.centroid
        if not mine(c.x, c.y): return
        ring = list(shapely.geometry.polygon.orient(p, 1).exterior.coords)[:-1]
        q = []
        for a in ring:
            a = W.q(a)
            if not q or a != q[-1]: q.append(a)
        if len(q) > 3 and q[0] == q[-1]: q.pop()
        if len(q) < 3: return
        k = (int((c.x - ox) // TILE), int((c.y - oz) // TILE))
        boxes[k].append((round(lo * 10), round(hi * 10), round(apex * 10), col, st, q))
    # station structures, the embankment and the L's ramps: what would stand in a roadway is opened up to the clearance
    for lo, hi, col, st, p in L["boxes"]:
        p = p.simplify(0.05)
        js = street_t.query(p, predicate="intersects") if lo < CLEAR else ()
        if col == 0xA9A59C:   # a platform between the carriageways of an expressway, or under an overpass, stays whole
            js = [j for j in js if j not in express and j not in raised_road]
        if len(js):
            road_here = shapely.union_all([strips[j] for j in js])
            if p.intersection(road_here).area > 0.02:
                for part, lo_ in ((p.difference(road_here), lo), (p.intersection(road_here), CLEAR)):
                    if hi - lo_ < 0.15: continue
                    for q in polys(shapely.make_valid(part)):
                        for u in unholed(q):
                            if u.area > 0.05: put(lo_, hi, 0, col, st, u)
                continue
        put(lo, hi, 0, col, st, p)
    def block(lo, hi, col, x, z, hx, hz=None):   # hz None: a round block of radius hx
        put(lo, hi, 0, col, 0, box(x - hx, z - hz, x + hx, z + hz) if hz else Point(x, z).buffer(hx, quad_segs=4))
    for i in range(12):   # 875 N Michigan: steps inside the taper (same numbers as landmarks.js)
        f = (i + 1) / 12
        block(344 * i / 12, 344 * f, 0x2B2C2E, 240.8, -1090.8, 41.2 - 16.2 * f - 0.6, 26.4 - 10.9 * f - 0.6)
    for x, z in ((-260.2, 115.8), (-206.1, 88.0)):   # Marina City
        block(0, 55, 0x8E877A, x, z, 15.6); block(55, 168, 0xB9B1A0, x, z, 17)
    block(0, 10, 0xD8C9A0, 129.6, -907.6, 7.2, 7.2); block(10, 18, 0xD8C9A0, 129.6, -907.6, 4.6, 4.6); block(18, 40, 0xD8C9A0, 129.6, -907.6, 3)
    for dz in (-7.2, 7.2): block(0, 0.9, 0x9AA4AC, 220.5, 701.5 + dz, 1.5, 0.6)   # Cloud Gate: two feet and the belly
    block(4.6, 8, 0x9AA4AC, 220.5, 701.5, 3.5, 3.5)
    for i, r in enumerate((12, 7, 3)): block(2.5 * i, 2.5 * i + 2.5, 0xC9A58F, 582.5, 1466, r)   # Buckingham Fountain
    for dx in (-5, 5):
        for dz in (-11, 11): block(0, 5, 0xE8E8EA, 1535 + dx, -300 + dz, 0.8, 0.8)   # Centennial Wheel legs

    wet = water_in
    shapely.prepare(wet)
    dropped, cut_ids, raised_ids = {}, set(), set()
    def add(g, lo, hi, apex, col, st, tol, who):
        if "Gate" in who[1] or "Arch" in who[1].split(): hi = max(hi, CLEAR + 2.5)   # a gateway spans its street
        g = g.simplify(tol)
        if lo < 10.9 and hi > 6.2 and trim.intersects(g): g = shapely.make_valid(g.difference(trim))   # trains and platforms stay clear
        if lo < 4.5 and hi > 0.5 and trim_low.intersects(g): g = shapely.make_valid(g.difference(trim_low))   # ground-level tracks, stairs
        if lo < 9.5 and hi > 0.5 and flights.intersects(g): g = shapely.make_valid(g.difference(flights))
        # station shells mapped as one flat roof would hide the platforms under a grey sheet; the platforms have their own canopies
        if col == 0x8A8C8E and lo > 2 and G.get("platforms") is not None and G["platforms"].intersects(g):
            g = shapely.make_valid(g.difference(G["platforms"].buffer(3)))
        r, nm = who
        whole, levels, why = g, [(g, lo, hi, apex)], None
        # nothing solid in water (the Michigan Avenue bridgehouses stand on their piers)
        if lo < 1 and "Bridgehouse" not in nm and wet.intersects(g) and g.intersection(wet).area > 0.5:
            g = shapely.make_valid(g.difference(wet)); levels, why = [(g, lo, hi, apex)], "in the water"
        # nothing solid in a roadway: what spans a road stays above the clearance, the rest is cut back to the kerb
        if lo < CLEAR:
            js = street_t.query(g, predicate="intersects")
            if len(js):
                road_here = shapely.union_all([strips[j] for j in js])
                if g.intersection(road_here).area > 0.25:
                    off = shapely.make_valid(g.difference(road_here))
                    core = g.buffer(-0.5)
                    spans = hi - CLEAR >= 0.4 and any(surface[j][0].intersects(core) for j in js)
                    # a small thing of no kind and no height across an expressway is a mapping leftover, not a building over it
                    if spans and not (r["class"] or r["height"] or r["num_floors"]) and whole.area < 500 and any(j in express and surface[j][0].intersects(core) for j in js): spans = False
                    if spans:
                        if "Sky Bridge" in nm or "Skybridge" in nm: hi = min(hi, CLEAR + 4)   # a footbridge, not a block
                        levels = [(off, lo, CLEAR, 0), (g, CLEAR, hi, apex)]
                        raised_ids.add(r["id"])
                    else:
                        levels, why = [(off, lo, hi, apex)], "in the roadway"
                        cut_ids.add(r["id"])
        left = 0
        for g_, lo_, hi_, ap in levels:
            for p in polys(g_):
                for q in (unholed(p) if G.get("cta4c") else (p,)):
                    if q.area >= 3: left += q.area; put(lo_, hi_, ap, col, st, q)
        c = whole.centroid
        if why and left < 0.4 * whole.area and mine(c.x, c.y):
            cls = r["class"] or r.get("subtype") or "unclassed"
            kind_ = "canopy or shelter" if cls in NOT_WALLS or (hi - lo) <= 0.6 else "shed or garage" if whole.area < 60 else "mostly " + why
            dropped[r["id"]] = (round(c.x), round(c.y), cls, nm, round(whole.area), round(whole.area - left), "dropped" if left < 3 else "cut back", f"{kind_}, {why}")
    for i, (r, nm, g, h, c, dt) in enumerate(raw):
        if i in doubled:
            if mine(c.x, c.y): dropped[f"{r['id']}/{i}"] = (round(c.x), round(c.y), r["class"] or r.get("subtype") or "unclassed", nm, round(g.area), round(g.area), "dropped", doubled[i])
            continue
        if dt:
            h = 10 if "Bridgehouse" in nm else h if nm in HEIGHT else sane(r, g, h)
            h = HEIGHT.get(nm, h)
            if nm in REPLACED: continue
            if g.wkb in G["canopy"]: continue
        rnd = random.Random(r["id"])
        if r["class"] == "roof" and g.area < 30: continue   # tiny canopies would float as slabs
        k = kind[i]
        ps = [p for p in par.get(r["id"], []) if not p["is_underground"] and (p["height"] or p["num_floors"])]
        if dt and nm.startswith(("Willis Tower", "Trump International")):   # antennas as 4 m boxes: landmarks.js has real ones
            ps = [p for p in ps if p["g"].area >= 20]
        if not dt: h = sane(r, g, h)
        top = max([h] + [p["height"] or 0 for p in ps])
        col, st = style(nm, top, r["facade_color"], rnd, dt)
        tol = 0.35 if dt else 0.6
        apex = 0
        if k and not ps:
            shape = r.get("roof_shape")
            if k == "works": st, col = 7, color_of(r["facade_color"], rnd.choice(INDC))
            else:
                st = 6
                col = color_of(r["facade_color"], rnd.choice(GARAGEC if k == "garage" else HOUSEC))
                # a street block leans one way: brick flats with flat roofs, or pitched cottages
                lean = random.Random(int(c.x // 400) * 7919 + int(c.y // 400)).random()
                x = rnd.random()
                roof = 1 if shape == "gabled" else 2 if shape in ("hipped", "pyramidal", "half_hipped") else 0 if shape == "flat" else None
                if k == "garage":
                    h = min(h, 4)
                    if roof is None: roof = 1 if x < 0.45 else 0
                elif roof is None:
                    flats = 0.15 + 0.6 * lean + (0.25 if h > 8 else 0) + (0.3 if g.area > 220 else 0)
                    roof = 0 if x < flats else 1 if x < flats + (1 - flats) * 0.65 else 2
                if roof:
                    rise = r.get("roof_height") or (0.9 if k == "garage" else min(2.8, 0.32 * narrow(g)))
                    rise = max(0.6, min(rise, h - 2.3))
                    if rise >= 0.6: apex, h = (rise if roof == 1 else -rise), h - rise   # + gable, - hip
        if (r["class"] == "pavilion") and math.dist((c.x, c.y), (340, 615)) < 60: col, st = 0x9AA0A6, 0   # Pritzker stage house
        if r["id"] in G.get("canopy_ids", ()): add(g, 2.4, 2.7, 0, 0x8A8C8E, 0, tol, (r, nm)); continue
        if (r["class"] == "roof" or r.get("subtype") == "transportation") and h < 12 and not ps:
            add(g, max(3, h - .6) if dt else max(2.4, h - .6), max(3.6 if dt else 3, h), 0, 0x8A8C8E, 0, tol, (r, nm)); continue
        cover = sum(p["g"].area for p in ps) / g.area if ps else 0
        if cover < 0.7:
            add(g, r["min_height"] or 0, max(2.4 if k else 3, h if not ps else min(h, 25)), apex, col, st, tol, (r, nm))
        for p in ps:
            ph = p["height"] or p["num_floors"] * 3.6; lo = p["min_height"] or (p["min_floor"] or 0) * 3.6
            # a large part twice as tall as its whole building is a mistake in the data (McCormick Place's Lakeside Center)
            H = r["height"]
            if H and ph > 2 * H and p["g"].area > 0.3 * g.area:
                ph = H
                if lo >= H: lo = H - 4
            if ph <= lo: continue
            rh = 0
            if p["roof_shape"] in POINTY: rh = min(ph - lo, p["roof_height"] or min(12, ph * .15))
            c2 = color_of(p["facade_color"], col)
            add(p["g"], lo, ph - rh, rh if p["roof_shape"] not in ("gabled", "round") else rh * .7, c2, st if ph - lo > 6 else 0, tol, (r, nm))

    # ---------- trees ----------
    trees = [r["g"] for r in la if r["class"] == "tree" and r["g"].geom_type == "Point"]
    for r in la:
        if r["class"] in ("wood", "forest") and isp(r):
            rnd = random.Random(r["id"])
            x0, z0, x1, z1 = r["g"].bounds
            shapely.prepare(r["g"])
            per = 90 if r["g"].intersects(DTB) else 260
            for _ in range(int(r["g"].area / per)):
                x, z = rnd.uniform(x0, x1), rnd.uniform(z0, z1)
                if mine(x, z) and r["g"].contains(Point(x, z)): trees.append(Point(x, z))
    trees = [t for t in trees if mine(t.x, t.y)]
    if trees:
        bad = [road, lots, water_in, L["stairs"].buffer(1.5), trim_low, Point(582.5, 1466).buffer(44), Point(220.5, 701.5).buffer(14), *[q[2] for q in raw]]
        pts = shapely.points([(t.x, t.y) for t in trees])
        inside = set(STRtree(bad).query(pts, predicate="within")[0].tolist())
        trees = [t for i, t in enumerate(trees) if i not in inside]
    tcell = collections.defaultdict(list)
    for t in trees: tcell[(int((t.x - ox) // TILE), int((t.y - oz) // TILE))].append(t)

    # ---------- the L ----------
    deck = G["deck"]

    # ---------- write ----------
    W.put(4, 4, TILE, 0, 0)
    stat = collections.Counter()
    for tz in range(4):
        for tx in range(4):
            cell = box(ox + tx * TILE, oz + tz * TILE, ox + (tx + 1) * TILE, oz + (tz + 1) * TILE)
            B = boxes[tx, tz]
            for d in deck:
                if not d.intersects(cell): continue
                for p in polys(shapely.intersection(d, cell)):
                    if p.area > 0.3: B.append((56, 66, 0, 0x5B4636, 0, [W.q(a) for a in list(shapely.geometry.polygon.orient(p, 1).exterior.coords)[:-1]]))
            for b in G["beams"]:
                c = b.centroid
                if ox + tx * TILE <= c.x < ox + (tx + 1) * TILE and oz + tz * TILE <= c.y < oz + (tz + 1) * TILE:
                    B.append((50, 56, 0, 0x54402F, 0, [W.q(a) for a in list(shapely.geometry.polygon.orient(b, 1).exterior.coords)[:-1]]))
            for x, z in G["columns"]:
                if ox + tx * TILE <= x < ox + (tx + 1) * TILE and oz + tz * TILE <= z < oz + (tz + 1) * TILE:
                    u, v = W.q((x, z))
                    B.append((0, 56, 0, 0x54402F, 0, [(u - 3, v - 3), (u + 3, v - 3), (u + 3, v + 3), (u - 3, v + 3)]))
            W.put(len(B)); stat["bld"] += len(B)
            for lo, hi, ap, col, st, q in B:
                W.put(lo, hi, ap); W.color(col, st); W.path(q)
            for g in LAYER:
                ps = [p for p in polys(shapely.intersection(g, cell, grid_size=0.1)) if p.area > 0.3]
                W.put(len(ps)); stat["ground"] += len(ps)
                for p in ps: W.poly(p)
            for g in (shore, railings):
                cut = lines(shapely.intersection(g, cell))
                ls = [l for l in lines(ops.linemerge(cut) if len(cut) > 1 else cut[0] if cut else LineString()) if l.length > 0.3]
                W.put(len(ls))
                for l in ls: W.ring(l.coords)
            T = tcell[tx, tz]
            if len(T) > 700 and not cell.intersects(DTB): T = random.Random(tx * 31 + tz).sample(T, 700)
            W.put(len(T)); stat["trees"] += len(T)
            for t in T: W.put(*W.q((t.x, t.y)))
    nodes, edges = G["nodes"], G["edges"]
    ids = {}
    for e in edges:
        for k in e[:2]: ids.setdefault(k, len(ids))
    W.put(len(ids))
    for k in ids:
        x, z, s = nodes[k]; W.put(x - W.ox, z - W.oz, s); stat["signals"] += s
    W.put(len(edges))
    for a, b, c, o, w, pts, _ in edges:
        W.put(ids[a], ids[b], c, o, round(w * 10)); W.path([(x - W.ox, z - W.oz) for x, z in pts])
    W.ring(G["loop"])
    W.put(len(G["elev"]))
    for l in G["elev"]: W.ring(l.coords)
    W.put(0, 0)   # far land and far buildings live in far.json
    if G.get("cta4c"):   # trailing section: parking lots, per tile in the same order: count, then (stall bearing, polygon)
        for tz in range(4):
            for tx in range(4):
                cell = box(ox + tx * TILE, oz + tz * TILE, ox + (tx + 1) * TILE, oz + (tz + 1) * TILE)
                ps = [p for p in polys(shapely.intersection(lots, cell, grid_size=0.1)) if p.area > 20]
                W.put(len(ps)); stat["lots"] += len(ps)
                for p in ps: W.put(bearing(p)); W.poly(p)
        parks.write_zones(W, lu, la, infra, grass, ox, oz, TILE)
    data = W.data()
    names = sorted({e[6] for e in edges} - {""})
    nid = {n: i for i, n in enumerate(names)}
    save(f"{out}/r_{rx}_{rz}.json", data, {"names": names, "edges": [nid.get(e[6], -1) for e in edges]})
    size = os.path.getsize(f"{out}/r_{rx}_{rz}.json")
    stat["cut"] = len(cut_ids); stat["raised"] = len(raised_ids)
    return dict(rx=rx, rz=rz, dropped=list(dropped.values()), bytes=size, raw=len(data), edges=len(edges), guessed=guessed, **stat)
