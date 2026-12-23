"""Turn Overture layers into public/city.json, the one map file the game loads.
Usage: python tools/build_map.py <data_dir>   needs: pyarrow shapely numpy
World: metres, x = east, z = south, origin at the river by Michigan Ave. Everything is int16, 0.1 m units
(0.4 m in the far ring), then gzip, base64 and wrap in a JSON array (the page host does not serve .bin)."""
import sys, gzip, base64, json, collections, math, random
import cta
import numpy as np, pyarrow.parquet as pq, shapely
from shapely import wkb, ops
from shapely.geometry import Polygon, LineString, Point, box
from shapely.strtree import STRtree

D = sys.argv[1]
LON, LAT, KX, KZ = -87.626, 41.889, 82873.0, 111080.0
TILE, X0, Z0, NX, NZ = 512, -1792, -2560, 7, 10
BOX = box(X0, Z0, X0 + NX * TILE, Z0 + NZ * TILE)
xz = lambda lon, lat: ((lon - LON) * KX, (LAT - lat) * KZ)

def geo(b): return shapely.transform(wkb.loads(b), lambda p: np.column_stack(((p[:, 0] - LON) * KX, (LAT - p[:, 1]) * KZ)))
def load(n, area=BOX):
    x0, z0, x1, z1 = area.bounds
    r = []
    for q in pq.read_table(f"{D}/d_{n}.parquet").to_pylist():
        b = q["bbox"]; ax, az = xz(b["xmin"], b["ymax"]); bx, bz = xz(b["xmax"], b["ymin"])
        if bx > x0 and ax < x1 and bz > z0 and az < z1:
            q["g"] = geo(q["geometry"]); r.append(q)
    return r
def polys(g):
    if g.is_empty: return []
    if g.geom_type == "Polygon": return [g]
    return [p for h in getattr(g, "geoms", []) for p in polys(h)]
def lines(g):
    if g.is_empty: return []
    if g.geom_type in ("LineString", "LinearRing"): return [g]
    return [p for h in getattr(g, "geoms", []) for p in lines(h)]
def poly_only(g):   # overlay results can carry stray lines/points; areas must stay areas
    ps = polys(g)
    return ps[0] if len(ps) == 1 else shapely.MultiPolygon(ps) if ps else Polygon()
snap = lambda g: poly_only(shapely.make_valid(shapely.set_precision(g, 0.1)))
union = lambda gs: snap(shapely.union_all([shapely.make_valid(g) for g in gs], grid_size=0.1)) if gs else Polygon()
diff = lambda a, b: poly_only(shapely.difference(a, b, grid_size=0.1))
inter = lambda a, b: poly_only(shapely.intersection(a, b, grid_size=0.1))
# ---------- roads and rail, cut into pieces wherever a rule or a junction changes ----------
WIDTH = dict(motorway=11, trunk=13, primary=16, secondary=14, tertiary=12, residential=9, unclassified=9,
             living_street=7, service=4.6)
CLS = ["motorway", "trunk", "primary", "secondary", "tertiary", "residential", "unclassified", "living_street"]
segs = load("seg")
def rule(rows, t, key):
    v = None
    for r in rows or []:
        b = r.get("between")
        if not b or b[0] <= t <= b[1]: v = r[key] if v is None or key != "values" else v + r[key]
    return v
def cuts(s, extra=()):
    c = {0.0, 1.0, *extra}
    for k in ("road_flags", "rail_flags", "level_rules"):
        for r in s.get(k) or []:
            if r.get("between"): c |= {min(1, max(0, v)) for v in r["between"] if v is not None}
    c = sorted(c)
    return [(a, b) for a, b in zip(c, c[1:]) if b - a > 1e-6]
def oneway(s):
    f = b = False
    for r in s["access_restrictions"] or []:
        w = r.get("when") or {}
        if r["access_type"] == "denied" and w.get("heading") and not w.get("mode") and not r.get("between"):
            f |= w["heading"] == "forward"; b |= w["heading"] == "backward"
    return 1 if b and not f else -1 if f and not b else 0
use = collections.Counter()
drive = [s for s in segs if s["subtype"] == "road" and s["class"] in CLS]
for s in drive:
    for c in s["connectors"]: use[c["connector_id"]] += 1
SUFFIX = dict(Street="St", Avenue="Ave", Drive="Dr", Boulevard="Blvd", Place="Pl", Court="Ct", Road="Rd", Parkway="Pkwy",
              Lane="Ln", Terrace="Ter", Plaza="Plz", Expressway="Expy", Highway="Hwy")
def street(s):   # "North Michigan Avenue" -> "N Michigan Ave"; ramps and the lower levels get no name
    n = (s["names"] or {}).get("primary") or ""
    if not n or s["subclass"] == "link" or "Lower" in n or "Ramp" in n: return ""
    w = n.replace("Upper ", "").split()
    if len(w) > 2 and w[0] in ("North", "South", "East", "West"): w[0] = w[0][0]
    for i in range(len(w) - 1, 0, -1):
        if w[i] in SUFFIX: w[i] = SUFFIX[w[i]]; break
    return " ".join(w)
surface, edges, elev, grade, paths, nodes = [], [], [], [], [], {}
for s in segs:
    g, L = s["g"], s["g"].length
    if g.geom_type != "LineString" or L < 0.5: continue
    c = s["class"]
    if s["subtype"] == "road":
        if c in ("footway", "path", "cycleway", "pedestrian"):
            if not s["road_flags"] and not s["level_rules"] and s["subclass"] not in ("sidewalk", "crosswalk"): paths.append(g)
            continue
        if c not in WIDTH: continue
    elif s["subtype"] != "rail" or c not in ("subway", "standard_gauge"): continue
    con = {k["at"]: k["connector_id"] for k in s["connectors"] if use[k["connector_id"]] > 1 or k["at"] in (0, 1)} if c in CLS else {}
    ow = oneway(s) if s["subtype"] == "road" else 0
    for a, b in cuts(s, con):
        t = (a + b) / 2
        fl = (rule(s["road_flags"] or s["rail_flags"], t, "values") or [])
        lv = rule(s["level_rules"], t, "value") or 0
        if "is_tunnel" in fl or lv < 0: continue
        p = ops.substring(g, a, b, normalized=True)
        if p.geom_type != "LineString": continue
        if s["subtype"] == "rail":
            (elev if c == "subway" and lv > 0 else grade).extend(q for q in lines(p.intersection(BOX)) if q.length > 0.3); continue
        w = WIDTH[c] * (0.8 if ow and c in ("primary", "secondary", "tertiary") else 1)
        surface.append((p, w))
        if c in CLS:
            q = list(p.simplify(0.4).coords)
            ends = []
            for at, pt in ((a, q[0]), (b, q[-1])):
                k = con.get(at) or f"{s['id']}@{at:.6f}"
                nodes.setdefault(k, pt); ends.append(k)
            if ow == -1: q.reverse(); ends.reverse()
            edges.append((ends[0], ends[1], CLS.index(c), abs(ow), w, q, street(s)))

# ---------- ground ----------
wat = load("water", box(-6000, -6500, 9000, 6500))
dist_to_fountain = lambda g: g.distance(Point(582.5, 1466))
pools = {"fountain", "swimming_pool", "fairway", "drain", "waterfall", "reflecting_pool"}
water = union([r["g"] for r in wat if r["class"] not in pools and "Fountain" not in ((r["names"] or {}).get("primary") or "") and dist_to_fountain(r["g"]) > 45 and r["g"].geom_type.endswith("Polygon") and r["g"].area > 400])
infra = load("infra")
piers = [r["g"] for r in infra if r["class"] == "pier" and r["g"].geom_type.endswith("Polygon")]
water_in = snap(diff(inter(water, BOX), union(piers)).simplify(0.4))
road_all = union([p.buffer(w / 2, quad_segs=3) for p, w in surface]).simplify(0.25)
wide = union([p.buffer(w / 2 + 2.4, quad_segs=2) for p, w in surface if w > 6]).simplify(0.25)
bridge = union([p for p in polys(inter(shapely.union(wide, road_all), water_in)) if p.area > 60])
solid = snap(diff(BOX, diff(water_in, bridge)))
road = inter(snap(road_all), solid)
lu, la = load("landuse"), load("land")
GREEN = {"park", "garden", "grass", "pitch", "playground", "recreation_ground", "dog_park", "flowerbed", "meadow", "green",
         "grassland", "wood", "scrub", "forest", "nature_reserve", "shrub", "wetland", "track", "golf_course", "cemetery"}
isp = lambda r: r["g"].geom_type.endswith("Polygon")
green = union([r["g"].simplify(0.4) for r in lu + la if isp(r) and r["class"] in GREEN])
pave = union([r["g"].simplify(0.4) for r in lu if isp(r) and r["class"] in ("pedestrian", "plaza")] + [p.buffer(1.4, cap_style="flat", join_style="mitre").simplify(0.3) for p in paths])
rest = diff(diff(solid, road), bridge)
sand = inter(union([r["g"] for r in la if isp(r) and r["class"] in ("sand", "beach")]), rest); rest = diff(rest, sand)
rail = inter(union([p.buffer(2.6, cap_style="flat") for p in grade]), rest); rest = diff(rest, rail)
grass = diff(inter(green, rest), pave); rest = diff(rest, grass)
walk = poly_only(shapely.union(rest, diff(bridge, road), grid_size=0.1))
LAYER = [road, walk, grass, sand, rail, bridge]   # bridge = underside of the decks
shore = diff(BOX, water_in).boundary
rails_ = shapely.intersection(bridge.boundary, water_in.buffer(-0.35))

# ---------- the L ----------
deck = union([p.buffer(2.3, cap_style="flat") for p in elev]).simplify(0.4)
# ---------- buildings ----------
random.seed(7)
MASON = [0xA5674B, 0x8F5240, 0xB98A68, 0xC9B79A, 0xD6C8AE, 0xB7A58A, 0x9A8873, 0xC2A27E, 0x7D4A3C, 0xCFC4B4]
GLASSC = [0x6E8FA3, 0x7FA0AE, 0x5C7C92, 0x88A5AC, 0x64808A, 0x93AEBB]
CONC = [0xC8C2B6, 0xB4AFA6, 0xD8D2C6, 0xA8A49C, 0xBFB5A4]
DARK = [0x2E3033, 0x3A3632, 0x26292D]
NAMED = {"Willis Tower": (0x1F2124, 3), "875 N Michigan": (0x2B2C2E, 3), "Aon Center": (0xE6E3DC, 5), "Trump International Hotel": (0x9DB8C6, 2),
         "CNA Center": (0x9B2B25, 3), "Marina": (0xD2C8B6, 4), "Wrigley": (0xF2EDE0, 1), "Tribune Tower": (0xCDC0A4, 1), "Merchandise Mart": (0xD5C6A6, 1),
         "Richard J. Daley": (0x4A342A, 3), "330 North Wabash": (0x1E1F22, 3), "Carbide": (0x2C4038, 1), "Chicago Board of Trade": (0xC4B79E, 1),
         "St. Regis": (0x6FA3B4, 2), "Franklin Center": (0xC9A894, 5), "311 South Wacker": (0xCDA793, 5), "Lake Point Tower": (0x3A3128, 3),
         "Chase Tower": (0xC4BFB4, 5), "Crain Communications": (0xE4E4E0, 4), "Water Tower": (0xDCCB9E, 1), "Two Prudential": (0xA7A6A4, 5)}
par = collections.defaultdict(list)
for r in load("part"): par[r["building_id"]].append(r)
raw = []
for r in load("building"):
    if r["is_underground"]: continue
    nm = (r["names"] or {}).get("primary") or ""
    for g in polys(r["g"]):
        if not BOX.contains(g.centroid) or g.area < 14: continue
        raw.append([r, nm, g, r["height"] or (r["num_floors"] or 0) * 3.6])
known = [q for q in raw if q[3]]
tree = STRtree([q[2].centroid for q in known])
guessed = 0
for q in raw:
    if not q[3]:
        n = tree.query(q[2].centroid.buffer(90)); hs = sorted(known[i][3] for i in n) or [9]
        q[3] = max(4, min(45, hs[len(hs) // 2])) if q[2].area > 90 else 4; guessed += 1
tiles = collections.defaultdict(list)
def style(nm, h, area, color, rnd):
    for k, v in NAMED.items():
        if k in nm: return v
    c = int(color[1:], 16) if color and color[0] == "#" and len(color) == 7 else None
    x = rnd.random()
    if h > 90: st = 2 if x < .45 else 5 if x < .65 else 3 if x < .8 else 1
    elif h > 35: st = 1 if x < .5 else 4 if x < .68 else 2 if x < .85 else 5
    else: st = 1 if x < .85 else 4
    pal = {1: MASON, 2: GLASSC, 3: DARK, 4: CONC, 5: CONC}[st]
    return (c if c is not None else rnd.choice(pal), st)
# src/landmarks.js builds these by hand: the data's boxes go, plain boxes hidden inside the models stay for collision
REPLACED = {"875 N Michigan", "Marina City 1", "Marina City 2", "Chicago Water Tower", "Centennial Wheel"}
HEIGHT = {"Field Museum": 26, "The Art Institute of Chicago": 18,   # real roofs the data has far too low
          "Legal Sea Foods": 5, "Assumption Roman Catholic Church": 20}   # ...or far too high
def narrow(g):
    c = list(g.minimum_rotated_rectangle.exterior.coords)
    return min(math.dist(c[0], c[1]), math.dist(c[1], c[2]))
def sane(r, g, h):   # heights the data (or the neighbour guess) cannot be right about
    cls, floors = r["class"], r["num_floors"]
    if not (r["height"] or floors):
        if cls in ("roof", "shelter", "kiosk", "service", "shed", "garage", "toilets"): return min(h, 5)
        if g.area < 200: return min(h, 6)
    if g.area < 200 and h > 12 and cls in ("roof", "shelter", "kiosk", "service", "shed", "garage", "toilets"): return 4
    if g.area < 150 and h > 12 and h > 6 * narrow(g): return 8                  # needle thin
    if floors and g.area < 500 and h > 30 and h > 9 * floors: return max(6, 4 * floors)
    return h
fixed = []
for q in raw:
    h = 10 if "Bridgehouse" in q[1] else q[3] if q[1] in HEIGHT else sane(q[0], q[2], q[3])
    if h != q[3] and q[3] - h > 10: fixed.append((q[1], q[0]["class"], round(q[2].centroid.x), round(q[2].centroid.y), round(q[3]), round(h)))
    q[3] = h
replaced = [q[2] for q in raw if q[1] in REPLACED]
for q in raw:
    q[3] = HEIGHT.get(q[1], q[3])
    if q[1].startswith(("Willis Tower", "Trump International")):   # antennas as 4 m boxes: landmarks.js has real ones
        par[q[0]["id"]] = [p for p in par.get(q[0]["id"], []) if p["g"].area >= 20]
raw = [q for q in raw if q[1] not in REPLACED]
rails_up = shapely.union_all(elev)
# station canopies and station houses straddling the L in the data give way to ours
raw = [q for q in raw if not (q[0]["class"] in ("shelter", "train_station", "roof") and q[2].distance(rails_up) < 6)]
named = collections.defaultdict(list)
for r in segs:
    if r["subtype"] == "road" and r["g"].geom_type == "LineString" and r["class"] in CLS + ["service"]:
        named[street(r)].append(r["g"])
streets = {n: shapely.union_all(g) for n, g in named.items() if n}
L = cta.build(elev, walk, grass, [q[2] for q in raw], streets)   # also writes src/cta.js
loop, trim = L["loop"], L["trim"]
shapely.prepare(trim)
def put(lo, hi, apex, col, st, p):
    ring = list(shapely.geometry.polygon.orient(p, 1).exterior.coords)[:-1]
    q = []
    for a in ring:
        a = (round(a[0] * 10), round(a[1] * 10))
        if not q or a != q[-1]: q.append(a)
    if len(q) > 3 and q[0] == q[-1]: q.pop()
    if len(q) < 3: return
    c = p.centroid
    k = (min(NX - 1, max(0, int((c.x - X0) // TILE))), min(NZ - 1, max(0, int((c.y - Z0) // TILE))))
    tiles[k].append((round(lo * 10), round(hi * 10), round(apex * 10), col, st, q))
for lo, hi, col, st, p in L["boxes"]: put(lo, hi, 0, col, st, p.simplify(0.05))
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
def add(g, lo, hi, apex, col, st):
    g = g.simplify(0.35)
    if lo < 10.9 and hi > 6.2 and trim.intersects(g): g = shapely.make_valid(g.difference(trim))   # trains and platforms stay clear
    for p in polys(g):
        if p.area >= 3: put(lo, hi, apex, col, st, p)
POINTY = {"pyramidal", "cone", "dome", "onion", "hipped", "round", "gabled"}
nparts = 0
for r, nm, g, h in raw:
    rnd = random.Random(r["id"])
    if r["class"] == "roof" and g.area < 30: continue   # tiny canopies would float as slabs
    ps = [p for p in par.get(r["id"], []) if not p["is_underground"] and (p["height"] or p["num_floors"])]
    top = max([h] + [p["height"] or 0 for p in ps])
    col, st = style(nm, top, g.area, r["facade_color"], rnd)
    if r["class"] == "pavilion" and math.dist((g.centroid.x, g.centroid.y), (340, 615)) < 60: col, st = 0x9AA0A6, 0   # Pritzker stage house
    if (r["class"] == "roof" or r["subtype"] == "transportation") and h < 12 and not ps: add(g, max(3, h - .6), max(3.6, h), 0, 0x8A8C8E, 0); continue
    cover = sum(p["g"].area for p in ps) / g.area if ps else 0
    if cover < 0.7: add(g, r["min_height"] or 0, max(3, h if not ps else min(h, 25)), 0, col, st)
    for p in ps:
        ph = p["height"] or p["num_floors"] * 3.6; lo = p["min_height"] or (p["min_floor"] or 0) * 3.6
        if ph <= lo: continue
        rh = 0
        if p["roof_shape"] in POINTY: rh = min(ph - lo, p["roof_height"] or min(12, ph * .15))
        c2 = p["facade_color"]; c2 = int(c2[1:], 16) if c2 and len(c2) == 7 and c2[0] == "#" else col
        add(p["g"], lo, ph - rh, rh if p["roof_shape"] not in ("gabled", "round") else rh * .7, c2, st if ph - lo > 6 else 0); nparts += 1

# ---------- write ----------
out = []
def pt(p, last, u=10):
    x, z = round(p[0] * u), round(p[1] * u); out.extend((x - last[0], z - last[1])); return (x, z)
def ring(c, u=10):
    c = list(c); out.append(len(c)); last = (0, 0)
    for p in c: last = pt(p, last, u)
def poly(p, u=10):
    p = shapely.geometry.polygon.orient(p, 1); out.append(1 + len(p.interiors))
    ring(list(p.exterior.coords)[:-1], u)
    for h in p.interiors: ring(list(h.coords)[:-1], u)
def color(c, st): out.extend((c >> 8, (c & 255) << 8 | st))
out += [NX, NZ, TILE, X0, Z0]
trees = [r["g"] for r in la if r["class"] == "tree" and r["g"].geom_type == "Point"]
for r in la:
    if r["class"] in ("wood", "forest") and isp(r):
        x0, z0, x1, z1 = r["g"].bounds
        for _ in range(int(r["g"].area / 90)):
            p = Point(random.uniform(x0, x1), random.uniform(z0, z1))
            if r["g"].contains(p): trees.append(p)
bad = shapely.union_all([road, water_in, L["stairs"].buffer(1.5), Point(582.5, 1466).buffer(44), Point(220.5, 701.5).buffer(14), *replaced, shapely.union_all([q[2] for q in raw])]); shapely.prepare(bad)
trees = [t for t in trees if BOX.contains(t) and not bad.contains(t)]
stat = collections.Counter()
deckb = deck.boundary
nodept = STRtree([Point(p) for p in nodes.values()])
for tz in range(NZ):
    for tx in range(NX):
        cell = box(X0 + tx * TILE, Z0 + tz * TILE, X0 + (tx + 1) * TILE, Z0 + (tz + 1) * TILE)
        B = tiles[tx, tz]
        for p in polys(shapely.intersection(deck, cell)): B.append((56, 66, 0, 0x5B4636, 0, [(round(a * 10), round(b * 10)) for a, b in list(shapely.geometry.polygon.orient(p, 1).exterior.coords)[:-1]]))
        for l in lines(shapely.intersection(deckb, cell)):
            for i in range(int(l.length // 15)):
                p = l.interpolate(i * 15 + 7)
                if len(nodept.query(p.buffer(10), predicate="intersects")) or L["stairs"].distance(p) < 0.8: continue
                x, z = round(p.x * 10), round(p.y * 10)
                B.append((0, 56, 0, 0x54402F, 0, [(x - 3, z - 3), (x + 3, z - 3), (x + 3, z + 3), (x - 3, z + 3)]))
        out.append(len(B)); stat["bld"] += len(B)
        for lo, hi, ap, col, st, q in B:
            out.extend((lo, hi, ap)); color(col, st); out.append(len(q)); last = (0, 0)
            for a in q: out.extend((a[0] - last[0], a[1] - last[1])); last = a
        for g in LAYER:
            ps = [p for p in polys(shapely.intersection(g, cell)) if p.area > 0.3]
            out.append(len(ps)); stat["ground"] += len(ps)
            for p in ps: poly(p)
        for g in (shore, rails_):
            ls = [l for l in lines(ops.linemerge(lines(shapely.intersection(g, cell))) if lines(shapely.intersection(g, cell)) else LineString()) if l.length > 0.3]
            out.append(len(ls))
            for l in ls: ring(l.coords)
        T = [t for t in trees if cell.contains(t)]; out.append(len(T)); stat["trees"] += len(T)
        for t in T: out.extend((round(t.x * 10), round(t.y * 10)))
# road graph
edges = [e for e in edges if all(BOX.contains(Point(p)) for p in e[5]) and LineString(e[5]).length > 1]
ids = {}
for e in edges:
    for k in e[:2]: ids.setdefault(k, len(ids))
sig = STRtree([r["g"] for r in infra if r["class"] == "traffic_signals"])
deg = collections.Counter(k for e in edges for k in e[:2])
out.append(len(ids))
for k in ids:
    p = nodes[k]; s = deg[k] > 2 and len(sig.query(Point(p).buffer(22), predicate="intersects")) > 0
    out.extend((round(p[0] * 10), round(p[1] * 10), int(s))); stat["signals"] += s
out.append(len(edges))
for a, b, c, o, w, q, _ in edges:
    out.extend((ids[a], ids[b], c, o, round(w * 10))); ring(q)
ring(loop)
out.append(len(elev))
for p in elev: ring(p.simplify(0.2).coords)
# far ring: coarse skyline and shoreline beyond the playable box
FAR = box(-5900, -6400, 6500, 6400)
far = [p for p in polys(diff(diff(FAR, water), BOX).simplify(6)) if p.area > 5000]
out.append(len(far))
for p in far: poly(p, 2.5)
fb = []
for r in load("building", FAR):
    h = r["height"] or (r["num_floors"] or 0) * 3.6
    c = r["g"].centroid
    if h < 13 or BOX.contains(c): continue
    d = max(abs(c.x) - 1792, abs(c.y) - 2560)
    if d > 2600 or (d > 900 and h < 26): continue
    m = r["g"].minimum_rotated_rectangle
    if m.geom_type != "Polygon": continue
    col, st = style("", h, 0, None, random.Random(r["id"])); fb.append((h, col, st, list(shapely.geometry.polygon.orient(m, 1).exterior.coords)[:-1]))
out.append(len(fb))
for h, col, st, q in fb:
    out.append(round(h * 2.5)); color(col, st); ring(q, 2.5)
a = np.array(out, dtype=np.int64)
assert a.min() >= -32768 and a.max() < 65536, (a.min(), a.max())
data = (a & 0xFFFF).astype("<u2").tobytes()
gz = gzip.compress(data, 9, mtime=0)
names = sorted({e[6] for e in edges} - {""})
nid = {n: i for i, n in enumerate(names)}
with open("public/city.json", "w") as f:
    json.dump([base64.b64encode(gz).decode(), {"names": names, "edges": [nid.get(e[6], -1) for e in edges]}], f, separators=(",", ":"))
print("street names", len(names), "unnamed edges", sum(not e[6] for e in edges), names[:8])
print(dict(stat), "edges", len(edges), "nodes", len(ids), "guessed heights", guessed, "of", len(raw), "parts", nparts, "far", len(fb),
      "loop m", round(LineString(loop).length), "heights cut by >10 m", len(fixed), fixed, "raw KB", len(data) // 1000, "gz KB", len(gz) // 1000)
