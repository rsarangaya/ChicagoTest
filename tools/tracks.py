"""Freight and Metra centre lines, and the real level crossings, into the region files, for the rails (src/tracks.js).
Adds "rails" and "xings" to each file's meta and leaves the words alone; running it again writes the same. Run after a city build
(levels.py keeps the meta): python tools/tracks.py <d_seg.parquet> [public/city]"""
import collections, json, os, sys
import shapely
from common import table, rows, lines, REGION, TILE
from roads import pieces

def tracks(segs):
    """{(rx, rz): [[x, z, dx, dz, ...], ...]} in decimetres from the region corner, each line inside one tile.
    CTA tracks are left out: the game draws those from the lines its trains run on."""
    ground = [p for s in segs if s["subtype"] == "rail" and s["class"] == "standard_gauge" for _a, _b, _lv, p in pieces(s)]
    joined = lines(shapely.line_merge(shapely.MultiLineString(ground)))
    # short lengths left between the carriageways of an expressway that cuts a track are dropped
    wide = [p for s in segs if s["subtype"] == "road" and s["class"] in ("motorway", "trunk") for _a, _b, lv, p in pieces(s) if lv == 0]
    cut = shapely.union_all(shapely.buffer(wide, 6.5, cap_style="flat"))
    shapely.prepare(cut)
    kept = []
    for line in joined:
        if not cut.intersects(line): kept.append(line); continue
        ends = shapely.points([line.coords[0], line.coords[-1]])
        for p in lines(line.difference(cut)):
            if p.length >= 15 or shapely.distance(p, ends).min() < 0.1: kept.append(p)
    joined = kept
    cells = collections.defaultdict(list)
    for line in joined:
        x0, z0, x1, z1 = (int(v // TILE) for v in line.bounds)
        for tx in range(x0, x1 + 1):
            for tz in range(z0, z1 + 1):
                box = shapely.box(tx * TILE, tz * TILE, (tx + 1) * TILE, (tz + 1) * TILE)
                for p in lines(line.intersection(box)): cells[tx, tz].append(p.simplify(0.15))
    out = collections.defaultdict(list)
    for (tx, tz), found in sorted(cells.items()):
        rx, rz = tx * TILE // REGION, tz * TILE // REGION
        for p in found:
            q = [(round((x - rx * REGION) * 10), round((z - rz * REGION) * 10)) for x, z in p.coords]
            if len(q) < 2 or p.length < 1: continue
            last, flat = (0, 0), []
            for a in q: flat += [int(a[0] - last[0]), int(a[1] - last[1])]; last = a
            out[rx, rz].append(flat)
    return out

ROADS = ("motorway", "trunk", "primary", "secondary", "tertiary", "residential", "unclassified", "living_street", "service")

def crossings(segs):
    """{(rx, rz): [x, z, ...]} in decimetres from the region corner: where a track and a road really meet on the ground
    (both on level 0, neither on a bridge). Anywhere else a street over a track is a bridge or an underpass."""
    def ground(kind, classes):
        out = []
        for s in segs:
            if s["subtype"] != kind or s["class"] not in classes: continue
            flags = s.get("rail_flags" if kind == "rail" else "road_flags")
            for a, b, lv, p in pieces(s):
                bridge = any("is_bridge" in (r.get("values") or []) and (not r.get("between") or r["between"][0] <= (a + b) / 2 <= r["between"][1]) for r in flags or [])
                if lv == 0 and not bridge: out.append(p)
        return out
    road, track = ground("road", ROADS), ground("rail", ("subway", "standard_gauge"))
    pairs = shapely.STRtree(road).query(track, predicate="intersects")
    points = set()
    for i, j in pairs.T.tolist():
        meet = track[i].intersection(road[j])
        for p in getattr(meet, "geoms", [meet]):
            c = p.centroid
            points.add((round(c.x * 10), round(c.y * 10)))
    out = collections.defaultdict(list)
    for x, z in sorted(points):
        rx, rz = x // (REGION * 10), z // (REGION * 10)
        out[rx, rz] += [x - rx * REGION * 10, z - rz * REGION * 10]
    return out

def write(found, over, city):
    added = 0
    for name in sorted(os.listdir(city)):
        if not (name.startswith("r_") and name.endswith(".json")): continue
        path = f"{city}/{name}"
        with open(path) as f: data, meta = json.load(f)
        key = tuple(map(int, name[2:-5].split("_")))
        extra = {k: v for k, v in (("rails", found.get(key)), ("xings", over.get(key))) if v}
        if not extra: continue
        before = os.path.getsize(path)
        with open(path, "w") as f: json.dump([data, dict(meta, **extra)], f, separators=(",", ":"))
        added += os.path.getsize(path) - before
    return added

if __name__ == "__main__":
    segs = rows(table(sys.argv[1], columns=["geometry", "subtype", "class", "rail_flags", "road_flags", "level_rules"]))
    found, over = tracks(segs), crossings(segs)
    city = sys.argv[2] if len(sys.argv) > 2 else "public/city"
    print(f"{sum(map(len, found.values()))} lines in {len(found)} regions, {sum(map(len, over.values())) // 2} level crossings, {write(found, over, city)} bytes added")
