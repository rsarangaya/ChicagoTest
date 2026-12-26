"""Harbours, breakwaters and beaches (PLAN 4d) from the map's own data -> src/lakefront_data.js (read by src/lakefront.js
in its worker). Docks: Overture's pier lines over water (build_map.py draws only the pier areas);
breakwaters: those standing in what the game draws as water; beaches: Overture's beach areas. Boats, buoys, chairs and
umbrellas are placed by the rules below, with a fixed seed: where each one stands is not from any source.
Usage: python tools/lakefront.py <data_dir>      needs: pyarrow, shapely 2, numpy"""
import json, math, os, random, sys
import shapely
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import unary_union
from shapely.strtree import STRtree
sys.path.insert(0, os.path.dirname(__file__))
from common import table, rows, polys, lines
from downtown import is_water

D = sys.argv[1]
AREA = (-6000, -13000, 12000, 24000)
load = lambda layer: rows(table(f"{D}/d_{layer}.parquet", AREA, ["names", "class", "subtype", "geometry", "bbox"]))
name = lambda r: (r.get("names") or {}).get("primary") or ""
infra, land, use, water = load("infra"), load("land"), load("landuse"), load("water")

# what the game draws as water (tools/region.py): the water areas less the pier areas
wet = unary_union([shapely.make_valid(r["g"].simplify(0.4)) for r in water if is_water(r)])
decks = unary_union([shapely.make_valid(r["g"]) for r in infra if r["class"] == "pier" and r["g"].geom_type.endswith("Polygon")])
wet = shapely.make_valid(wet.difference(decks))
shapely.prepare(wet)

# where MOVE moors the boats that can be taken (src/vehicles.js, HARBOURS): nothing of ours within 30 m
ll = lambda lon, lat: ((lon + 87.626) * 82873, (41.889 - lat) * 111080)
TAKEN = [(200, 20), (1300, 500)] + [ll(*p) for p in [(-87.612, 41.878), (-87.611, 41.856), (-87.606, 41.839), (-87.576, 41.789),
    (-87.578, 41.783), (-87.636, 41.930), (-87.637, 41.944), (-87.640, 41.963), (-87.527, 41.716)]]
keep = unary_union([Point(p).buffer(30) for p in TAKEN])

r1 = lambda v: round(v * 10) / 10
flat = lambda cs: [r1(v) for c in cs for v in c[:2]]

# site name -> Overture marina name; cans: also boats on moorings in open water (chicagoharbors.info: Montrose, Belmont,
# Monroe, Burnham and Jackson Park have mooring cans; Monroe nothing else)
HARBOURS = [("Montrose Harbor", True), ("Belmont Harbor", True), ("Diversey Harbor", False), ("DuSable Harbor", False),
    ("Monroe Harbor", True), ("Burnham Harbor", True), ("31st Street Harbor", False), ("59th Street Harbor", False),
    ("Jackson Park Inner Harbor", False), ("Calumet Harbor", False)]

SIZES = [(8.6, 2.7), (9.8, 3.0), (7.2, 2.5), (8.6, 2.7)]   # length, beam of the kinds (sail, under a cover, motor, sail on a can)

def rect(x, z, yaw, L, B):
    fx, fz, sx, sz = -math.sin(yaw), -math.cos(yaw), math.cos(yaw), -math.sin(yaw)
    return Polygon([(x + fx * a * L / 2 + sx * b * B / 2, z + fz * a * L / 2 + sz * b * B / 2) for a, b in ((1, 1), (1, -1), (-1, -1), (-1, 1))])

class Field:
    """Boats already placed, in a grid of 20 m cells."""
    def __init__(self): self.g = {}
    def free(self, q):
        x0, z0, x1, z1 = q.bounds
        return not any(q.intersects(o) for i in range(int(x0 // 20), int(x1 // 20) + 1) for j in range(int(z0 // 20), int(z1 // 20) + 1) for o in self.g.get((i, j), ()))
    def add(self, q):
        x0, z0, x1, z1 = q.bounds
        for i in range(int(x0 // 20), int(x1 // 20) + 1):
            for j in range(int(z0 // 20), int(z1 // 20) + 1): self.g.setdefault((i, j), []).append(q)

out = {"harbours": {}, "moles": {}, "beaches": {}, "houses": {}}
for n, cans in HARBOURS:
    rnd = random.Random(n)
    marina = unary_union([shapely.make_valid(r["g"]) for r in use if r["class"] == "marina" and name(r) == n])
    reach = marina.buffer(12)
    shapely.prepare(reach)
    docks = []
    for r in infra:
        if r["class"] != "pier" or r["g"].geom_type != "LineString" or not r["g"].intersects(reach): continue
        for g in lines(r["g"].intersection(wet).intersection(reach).simplify(0.3)):
            if g.length >= 2: docks.append(g)
    everything = unary_union(docks) if docks else LineString()
    hard = unary_union([g.buffer(1.2 if g.length > 22 else 0.6, cap_style="flat") for g in docks]) if docks else Polygon()
    shapely.prepare(hard)
    field, boats = Field(), []
    water_here = shapely.make_valid(wet.intersection(reach))
    shapely.prepare(water_here)

    def put(x, z, yaw, k, gap=0.25):
        L, B = SIZES[k]
        q = rect(x, z, yaw, L + gap * 2, B + gap * 2)
        if not water_here.contains(q) or hard.intersects(q) or keep.intersects(q) or not field.free(q): return False
        field.add(q)
        boats.extend((r1(x), r1(z), round(math.degrees(yaw)), k))
        return True

    # berths along every dock: beside the short ones (fingers), bow or stern to the long ones
    for g in sorted(docks, key=lambda g: g.length):
        c = list(g.coords)
        for (ax, az), (bx, bz) in ((c[i], c[i + 1]) for i in range(len(c) - 1)):
            l = math.hypot(bx - ax, bz - az)
            if l < 3: continue
            ux, uz = (bx - ax) / l, (bz - az) / l
            finger = g.length <= 22
            for side in (1, -1):
                s = 0.5 if finger else 2.0
                while s < l:
                    k = rnd.choice((0, 0, 1, 2, 2))
                    L, B = SIZES[k]
                    if finger:
                        off, mid, yaw = B / 2 + 0.95, min(max(s + L / 2, l / 2), l), math.atan2(-ux, -uz)
                        x, z, step = ax + ux * mid - uz * side * off, az + uz * mid + ux * side * off, l
                    else:
                        off, step = L / 2 + 1.55, B + 1.3
                        x, z = ax + ux * s - uz * side * off, az + uz * s + ux * side * off
                        yaw = math.atan2(uz * side, -ux * side)
                    if rnd.random() < 0.82: put(x, z, yaw, k)   # some berths are empty
                    s += step
    # boats on mooring cans lie head to the south-west wind
    if cans:
        inner = shapely.make_valid(water_here.difference(hard.buffer(16)).buffer(-12))
        x0, z0, x1, z1 = marina.bounds
        z, row = z0 + 14, 0
        while z < z1:
            x = x0 + 14 + (row % 2) * 13
            while x < x1:
                px, pz = x + rnd.uniform(-3, 3), z + rnd.uniform(-3, 3)
                if inner.contains(Point(px, pz)) and rnd.random() < 0.8: put(px, pz, math.radians(135 + rnd.uniform(-7, 7)), rnd.choice((3, 3, 1)), 3)
                x += 27
            z += 25; row += 1
    # gangways: where a dock comes to the shore, a ramp from the quay down to it (x, z at the top, x, z at the foot)
    ramps, tops = [], []
    for g in docks:
        for end, into in ((g.coords[0], g.coords[1]), (g.coords[-1], g.coords[-2])):
            p = Point(end)
            gap = wet.boundary.distance(p)
            if gap > 7 or everything.difference(g).distance(p) < 0.6: continue
            d = math.hypot(into[0] - end[0], into[1] - end[1])
            if d < 4: continue
            top = end
            if gap > 0.6: # the dock stops short of the quay: the ramp comes from the nearest point of the shore
                q = wet.boundary.interpolate(wet.boundary.project(p)); top = (q.x, q.y)
            if any(math.dist(top, t) < 8 for t in tops): continue
            if math.dist(top, (8288, 19956)) < 8: continue   # the game's ground runs under this one (checked against its tiles)
            run = min(d, max(3.0, 11.0 - math.dist(top, end)))
            foot = (end[0] + (into[0] - end[0]) / d * run, end[1] + (into[1] - end[1]) / d * run)
            long = math.dist(top, foot)
            if long < 6: continue
            # open water under the whole ramp beyond the quay's edge, or there is none here
            ux, uz = (foot[0] - top[0]) / long, (foot[1] - top[1]) / long
            if not wet.contains(LineString([(top[0] + ux * 1.5, top[1] + uz * 1.5), foot]).buffer(0.9, cap_style="flat")): continue
            tops.append(top); ramps.extend(flat([top, foot]))
    cx, cz = marina.centroid.x, marina.centroid.y
    x0, z0, x1, z1 = marina.bounds
    out["harbours"][n] = {"at": [round(cx), round(cz)], "r": round(max(x1 - x0, z1 - z0) / 2), "docks": [flat(g.coords) for g in docks], "boats": boats, "ramps": ramps}
    print(f"{n:28} docks {len(docks):4} ({sum(g.length for g in docks):6.0f} m)  boats {len(boats) // 4:4}  gangways {len(ramps) // 4}")

# breakwaters the game does not have: the parts standing in its water
for r in infra:
    if r["class"] != "breakwater": continue
    g = r["g"]
    near = shapely.make_valid(shapely.clip_by_rect(wet, *g.buffer(20).bounds))   # the whole lake at once is far too slow
    if g.geom_type == "LineString":
        ashore = shapely.make_valid(box(*g.buffer(20).bounds).difference(near))
        parts = [p for p in lines(g.difference(ashore.buffer(1.5)).simplify(0.5)) if p.length > 8]
        if parts: out["moles"].setdefault("lines", []).extend(flat(p.coords) for p in parts)
    elif g.intersection(near).area > 0.6 * g.area:
        out["moles"].setdefault("areas", []).extend(flat(p.exterior.coords[:-1]) for p in polys(g.simplify(0.5)) if p.area > 60)
print("breakwaters:", {k: len(v) for k, v in out["moles"].items()})

# beaches: chairs 7 m back from the water, towels and umbrellas over the sand, a line of buoys off shore
solid = unary_union([r["g"].buffer(3) for r in infra if r["class"] == "pier" and r["g"].geom_type == "LineString"])
BEACHES = {}
for r in land:
    if r["class"] == "beach" and r["g"].geom_type.endswith("Polygon") and r["g"].area > 7000:
        g = shapely.make_valid(r["g"])
        n = name(r) or ("South Chicago Beach" if g.centroid.y > 14800 else "")
        if n: BEACHES[n] = unary_union([BEACHES[n], g]) if n in BEACHES else g
lake = wet
VOLLEY = {"North Avenue Beach": 18, "Montrose Beach": 8}   # courts: an estimate
for n, g in BEACHES.items():
    rnd = random.Random(n)
    wet = shapely.make_valid(shapely.clip_by_rect(lake, *g.buffer(120).bounds))
    sand = shapely.make_valid(g.difference(wet))
    edge = sand.boundary.intersection(wet.buffer(1.5))
    inner = sand.buffer(-3)
    chairs, buoys, parasols, nets = [], [], [], []
    for l in lines(shapely.line_merge(edge) if edge.geom_type == "MultiLineString" else edge):
        s = 20.0
        while s < l.length - 5:
            p, q = l.interpolate(s), l.interpolate(s + 3)
            ux, uz = q.x - p.x, q.y - p.y
            d = math.hypot(ux, uz) or 1
            for side in (1, -1):
                x, z = p.x - uz / d * side * 7, p.y + ux / d * side * 7
                if inner.contains(Point(x, z)):
                    yaw = math.atan2(uz * side / d, -ux * side / d) + math.pi   # facing the water
                    if not solid.contains(Point(x, z)) and all(math.hypot(x - a, z - b) > 45 for a, b in zip(chairs[0::3], chairs[1::3])):
                        chairs.extend((r1(x), r1(z), round(math.degrees(math.atan2(-(p.x - x), -(p.y - z))))))
                    bx, bz = p.x + uz / d * side * 35, p.y - ux / d * side * 35
                    if wet.contains(Point(bx, bz).buffer(2)) and not keep.contains(Point(bx, bz)): buoys.extend((r1(bx), r1(bz)))
                    break
            s += 18
    x0, z0, x1, z1 = sand.bounds
    courts = []
    want = VOLLEY.get(n, 0)
    z = z0 + 8
    while z < z1 and len(courts) < want:
        x = x0 + 8
        while x < x1 and len(courts) < want:
            if sand.contains(box(x - 6, z - 10, x + 6, z + 10)) and Point(x, z).distance(wet) > 25:
                courts.append((x, z)); nets.extend((r1(x), r1(z), 0))
            x += 16
        z += 24
    spread = sand.buffer(-5)
    target = min(90, int(sand.area / 350))
    tries = 0
    while len(parasols) // 3 < target and tries < 6000:
        tries += 1
        x, z = rnd.uniform(x0, x1), rnd.uniform(z0, z1)
        p = Point(x, z)
        if spread.contains(p) and 9 < p.distance(wet) and not any(abs(x - a) < 8 and abs(z - b) < 11 for a, b in courts) and all(math.hypot(x - a, z - b) > 5 for a, b in zip(parasols[0::3], parasols[1::3])):
            parasols.extend((r1(x), r1(z), rnd.randrange(6)))
    c = sand.centroid
    out["beaches"][n] = {"at": [round(c.x), round(c.y)], "r": round(max(x1 - x0, z1 - z0) / 2), "chairs": chairs, "parasols": parasols, "nets": nets, "buoys": buoys}
    print(f"{n:36} {c.x:7.0f},{c.y:6.0f} chairs {len(chairs) // 3:3} parasols {len(parasols) // 3:3} nets {len(nets) // 3:2} buoys {len(buoys) // 2}")

wet = lake
# the two beach houses built by hand: the map's outlines
for r in rows(table(f"{D}/d_building.parquet", AREA, ["names", "geometry", "bbox"])):
    if name(r) in ("North Avenue Beach House", "63rd Street Beach Pavilion"):
        out["houses"][name(r)] = flat(max(polys(r["g"]), key=lambda p: p.area).simplify(0.4).exterior.coords[:-1])

dst = os.path.join(os.path.dirname(__file__), "..", "src", "lakefront_data.js")
with open(dst, "w") as f:
    f.write("// Made by tools/lakefront.py from the map's source (Overture Maps: pier lines, breakwaters, marinas, beaches). See\n// src/lakefront.js.\n")
    for k, v in out.items(): f.write(f"export const {k.upper()} = {json.dumps(v, separators=(',', ':'))};\n")
print(os.path.getsize(dst), "bytes")
