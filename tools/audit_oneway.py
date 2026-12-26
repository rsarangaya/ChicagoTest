"""One-way streets of the game's map against the City of Chicago's street centre lines (data.cityofchicago.org, pr57-gg9e,
dir_travel: F = along the line, T = against it, B = both ways).
  curl -s "https://data.cityofchicago.org/resource/pr57-gg9e.json?$limit=100000" -o centerlines.json
  node tools/dump_roads.mjs roads.json
  python3 tools/audit_oneway.py roads.json centerlines.json [--list out.tsv] [--source d_seg.parquet]
Each named road of the game is sampled every 15 m and matched to the nearest city line of the same street running along
it; a road gets the verdict of most of its samples. Expressways and their ramps are left out (no names on ramps)."""
import sys, json, math, collections

LON, LAT, KX, KZ = -87.626, 41.889, 82873.0, 111080.0
CELL = 64
W = lambda lon, lat: ((lon - LON) * KX, (LAT - lat) * KZ)
TYPES = {"St", "Ave", "Dr", "Blvd", "Pl", "Ct", "Rd", "Pkwy", "Ln", "Ter", "Plz", "Expy", "Hwy", "Way", "Sq", "Row"}

def squash(n):   # one spelling for both sides: "La Salle" / "LaSalle", "Ave O" / "AVENUE O", the outer drive's two names
    n = n.upper().replace("'", "").replace(".", "").replace("AVE ", "AVENUE ").replace("DUSABLE LAKE SHORE", "LAKE SHORE")
    if "MARTIN LUTHER KING" in n: n = "KING"
    return n.replace(" ", "")

def key(name):   # "N Drake Ave" -> "DRAKE"
    w = name.split()
    if len(w) > 1 and w[0] in ("N", "S", "E", "W", "North", "South", "East", "West"): w = w[1:]
    if len(w) > 1 and w[-1] in TYPES: w = w[:-1]
    return squash(" ".join(w))

def city(path):
    grid = collections.defaultdict(list)
    for r in json.load(open(path)):
        if r.get("status") != "N" or not r.get("dir_travel") or not r.get("street_nam"): continue
        n = squash(r["street_nam"])
        flow = {"F": 1, "T": -1, "B": 0}[r["dir_travel"]]
        for part in r["the_geom"]["coordinates"]:
            pts = [W(*p[:2]) for p in part]
            for (ax, az), (bx, bz) in zip(pts, pts[1:]):
                l = math.hypot(bx - ax, bz - az)
                if l < 0.3: continue
                s = (ax, az, (bx - ax) / l, (bz - az) / l, l, flow, n, r.get("class"))
                for i in range(int(min(ax, bx) - 25) // CELL, int(max(ax, bx) + 25) // CELL + 1):
                    for j in range(int(min(az, bz) - 25) // CELL, int(max(az, bz) + 25) // CELL + 1): grid[i, j].append(s)
    return grid

def samples(p, step=15.0):
    pts = list(zip(p[0::2], p[1::2]))
    seg = [(a, b, math.dist(a, b)) for a, b in zip(pts, pts[1:])]
    L = sum(s[2] for s in seg)
    n = max(1, int(L // step))
    out, k, run = [], 0, 0.0
    for i in range(n):
        t = (i + 0.5) * L / n
        while k < len(seg) - 1 and run + seg[k][2] < t: run += seg[k][2]; k += 1
        a, b, l = seg[k]
        u = (t - run) / l if l else 0
        out.append((a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, (b[0] - a[0]) / (l or 1), (b[1] - a[1]) / (l or 1)))
    return out, L

def judge(e, grid):
    """(verdict, length, matched share): agree, opposite, only_game, only_city, unmatched."""
    pts, L = samples(e["p"])
    nm = key(e["name"])
    votes = collections.Counter()
    for x, z, tx, tz in pts:
        best, bd = None, 22.0
        for ax, az, ux, uz, l, flow, n, _ in grid.get((int(x) // CELL, int(z) // CELL), ()):
            if n != nm: continue
            cos = tx * ux + tz * uz
            if abs(cos) < 0.9: continue
            u = max(0.0, min(l, (x - ax) * ux + (z - az) * uz))
            d = math.hypot(x - ax - ux * u, z - az - uz * u)
            if d < bd: bd, best = d, (flow, 1 if cos > 0 else -1)
        if best is None: votes["unmatched"] += 1; continue
        flow, along = best
        if e["o"]: votes["only_game" if not flow else "agree" if flow * along > 0 else "opposite"] += 1
        else: votes["agree" if not flow else "only_city"] += 1
    matched = len(pts) - votes["unmatched"]
    if matched < max(1, 0.5 * len(pts)): return "unmatched", L
    del votes["unmatched"]
    return votes.most_common(1)[0][0], L

def paired(edges):
    """Game roads that are one side of a divided street: a same-named one-way road runs the other way within 45 m."""
    grid = collections.defaultdict(list)
    for i, e in enumerate(edges):
        if e["o"]:
            for x, z, tx, tz in samples(e["p"], 10.0)[0]: grid[int(x) // CELL, int(z) // CELL].append((x, z, tx, tz, i, e["name"]))
    out = set()
    for i, e in enumerate(edges):
        if not e["o"]: continue
        pts = samples(e["p"])[0]
        x, z, tx, tz = pts[len(pts) // 2]
        cx, cz = int(x) // CELL, int(z) // CELL
        if any(j != i and n == e["name"] and tx * ux + tz * uz < -0.8 and math.hypot(x - a, z - b) < 45
               for di in (-1, 0, 1) for dj in (-1, 0, 1) for a, b, ux, uz, j, n in grid.get((cx + di, cz + dj), ())): out.add(i)
    return out

def against_source(edges, segfile):
    """The game's roads against the source data's own one-way rules (whole and part-length): roads by verdict."""
    import shapely
    from shapely.strtree import STRtree
    from common import table, rows
    import roads
    segs = [s for s in rows(table(segfile, columns="subtype class access_restrictions geometry".split())) if s["subtype"] == "road" and s["class"] in roads.CLS]
    tree = STRtree([s["g"] for s in segs])
    count = collections.Counter()
    for e in edges:
        pts, _ = samples(e["p"])
        x, z, tx, tz = pts[len(pts) // 2]
        p = shapely.Point(x, z)
        near = sorted((segs[k]["g"].distance(p), k) for k in tree.query(p, predicate="dwithin", distance=2.0).tolist())
        for _, k in near:
            g = segs[k]["g"]; t = g.project(p)
            a, b = g.interpolate(max(0, t - 2)), g.interpolate(min(g.length, t + 2))
            cos = (tx * (b.x - a.x) + tz * (b.y - a.y)) / (math.hypot(b.x - a.x, b.y - a.y) or 1)
            if abs(cos) < 0.9: continue
            want = roads.oneway(segs[k])
            for r in segs[k]["access_restrictions"] or []:
                w = r.get("when") or {}
                if r["access_type"] == "denied" and w.get("heading") and not w.get("mode") and r.get("between") and r["between"][0] <= t / g.length <= r["between"][1]:
                    want = 1 if w["heading"] == "backward" else -1
            want *= 1 if cos > 0 else -1
            have = 1 if e["o"] else 0
            count["same" if want == have else "other way round" if want and have else "one-way only in the game" if have else "one-way only in the source"] += 1
            break
        else: count["no source road found"] += 1
    return count

def main():
    a = sys.argv[1:]
    out = None
    if "--list" in a:
        i = a.index("--list"); out = a[i + 1]; del a[i:i + 2]
    source = None
    if "--source" in a:
        i = a.index("--source"); source = a[i + 1]; del a[i:i + 2]
    edges = json.load(open(a[0]))["edges"]
    if source: print("against the source data (all roads):", dict(against_source(edges, source)))
    grid = city(a[1])
    two = paired(edges)
    count, length, rows = collections.Counter(), collections.Counter(), []
    for i, e in enumerate(edges):
        if not e["name"] or e["cls"] == 0: continue
        v, L = judge(e, grid)
        if v in ("only_game", "opposite") and i in two: v = "divided"   # the city draws one line down most such streets
        if v == "only_city" and L < 0: v = "agree"
        count[v] += 1; length[v] += L
        if v in ("opposite", "only_game", "only_city"): rows.append((v, e["name"], e["cls"], round(L), e["p"][0], e["p"][1], e["p"][-2], e["p"][-1], e["r"]))
    print("named roads against the city's centre lines (roads, km):")
    for v, what in (("agree", "same as the city"), ("opposite", "one-way the WRONG way round"), ("only_game", "one-way here, two-way in the city"),
                    ("only_city", "two-way here, one-way in the city"), ("divided", "one side of a divided street (city: one line)"), ("unmatched", "no city line to compare")):
        print(f"  {what:52} {count[v]:6} {length[v] / 1000:8.1f}")
    if out:
        with open(out, "w") as f:
            f.write("verdict\tname\tclass\tlength_m\tx0\tz0\tx1\tz1\n")
            for r in sorted(rows, key=lambda r: (r[0], -r[3])): f.write("\t".join(map(str, r[:8])) + "\n")

if __name__ == "__main__": main()
