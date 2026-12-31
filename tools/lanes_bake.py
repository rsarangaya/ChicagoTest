"""Lane counts from OpenStreetMap onto the roads of the built map: python3 tools/lanes_bake.py <data_dir>
The counts are in tools/osm_lanes.tsv (tools/osm_lanes.py makes it: source road, the part of it, lanes, forward,
backward, both ways). One word per edge goes at the end of every public/city/r_*.json: lanes with the edge's points |
lanes against them << 4, 0 = the game's width rule (src/lanes.js). A main street with no count takes the one of its own
street carrying straight on; a two-way tertiary with none has one lane each way. Run it last of the road tools
(they drop the words); running it again is safe."""
import csv, collections, glob, json, math, os, sys
import numpy as np, shapely, pyarrow.parquet as pq, pyarrow.compute as pc
from shapely.strtree import STRtree
from common import save, to_m
import road_apply as R

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

def counts(row, oneway, turned):
    """(with the edge, against it) from one way's tags; turned: the edge runs against the way."""
    total, f, b, mid = (int(row[k] or 0) for k in ("lanes", "forward", "backward", "both"))
    if oneway: return (min(15, max(1, total - mid)) if total else f or b), 0
    if not (f and b):
        if not total: return 0, 0
        half = max(1, (total - mid) // 2)
        f, b = f or half, b or half
    if turned: f, b = b, f
    return min(15, f), min(15, b)

def main():
    data = sys.argv[1]
    rows = collections.defaultdict(list)
    for r in csv.DictReader(open(f"{ROOT}/tools/osm_lanes.tsv"), delimiter="\t"):
        rows[r["id"]].append((float(r["from"]), float(r["to"]), r))
    t = pq.read_table(f"{data}/d_seg.parquet", columns=["id", "subtype", "geometry"], filters=pc.field("subtype") == "road")
    ids = t.column("id").to_pylist()
    keep = [i for i, s in enumerate(ids) if s in rows]
    segs = to_m(shapely.from_wkb(t.column("geometry").to_numpy(zero_copy_only=False)))[keep]
    ids = [ids[i] for i in keep]
    tree = STRtree(segs)

    files = sorted(glob.glob(f"{ROOT}/public/city/r_*.json"))
    edges, per_file = [], []
    for path in files:
        rx, rz = map(int, os.path.basename(path)[2:-5].split("_"))
        w = R.Words(path)
        _, _, es, _ = R.parse(w)
        end = w.i
        first = len(edges)
        for e in es:
            p = np.array(e["pts"], float) / 10 + (rx * 2048, rz * 2048)
            edges.append(dict(p=p, o=e["o"], cls=e["cls"], n=(0, 0), src=None))
        per_file.append((path, w, end, first, len(es), w.has_heights))

    mids = []
    for e in edges:
        line = shapely.linestrings(e["p"])
        h = line.length / 2
        a, b = line.interpolate(max(0, h - 2)), line.interpolate(min(line.length, h + 2))
        e["mid"], e["dir"] = line.interpolate(h), (b.x - a.x, b.y - a.y)
        mids.append(e["mid"])
    q, hit = tree.query(np.array(mids), predicate="dwithin", distance=2.0)
    near = collections.defaultdict(list)
    for i, j in zip(q.tolist(), hit.tolist()): near[i].append(j)
    for i, e in enumerate(edges):
        best = None
        for j in near.get(i, ()):
            g = segs[j]
            s = g.project(e["mid"])
            a, b = g.interpolate(max(0, s - 2)), g.interpolate(min(g.length, s + 2))
            v = (b.x - a.x, b.y - a.y)
            cos = (e["dir"][0] * v[0] + e["dir"][1] * v[1]) / ((math.hypot(*e["dir"]) * math.hypot(*v)) or 1)
            d = g.distance(e["mid"])
            if abs(cos) > 0.9 and (best is None or d < best[0]): best = (d, j, cos < 0, s / (g.length or 1))
        if not best: continue
        _, j, turned, at = best
        for lo, hi, row in rows[ids[j]]:
            if lo - 1e-3 <= at <= hi + 1e-3:
                n = counts(row, e["o"], turned)
                if n[0]: e["n"], e["src"] = n, "tag"
                break

    # the same street carrying straight on (nodes are shared to the decimetre)
    at = collections.defaultdict(list)
    for i, e in enumerate(edges):
        for end in (0, 1): at[tuple(np.round(e["p"][-end] * 2).astype(int))].append((i, end))
    def away(i, end):
        p = edges[i]["p"]
        a, b = (p[0], p[1]) if end == 0 else (p[-1], p[-2])
        d = b - a
        return d / (np.linalg.norm(d) or 1)
    main_st = [i for i, e in enumerate(edges) if e["cls"] <= 4]
    for _ in range(12):
        new = {}
        for i in main_st:
            e = edges[i]
            if e["src"]: continue
            best = None
            for end in (0, 1):
                u = away(i, end)
                for j, je in at[tuple(np.round(e["p"][-end] * 2).astype(int))]:
                    f = edges[j]
                    if j == i or not f["src"] or f["o"] != e["o"] or f["cls"] != e["cls"]: continue
                    d = float(u @ away(j, je))
                    if d < -0.9 and (best is None or d < best[0]): best = (d, j, end == je)
            if best:
                n = edges[best[1]]["n"]
                new[i] = (n[1], n[0]) if best[2] and not e["o"] else n
        if not new: break
        for i, n in new.items(): edges[i]["n"], edges[i]["src"] = n, "street"
    for i in main_st:
        e = edges[i]
        if not e["src"] and e["cls"] == 4 and not e["o"]: e["n"], e["src"] = (1, 1), "default"

    for path, w, end, first, count, has_heights in per_file:
        words = [w.u[:end]]
        if not has_heights: words.append(np.array([0]))
        words.append(np.array([e["n"][0] | e["n"][1] << 4 for e in edges[first:first + count]], np.int64))
        save(path, (np.concatenate(words) & 0xFFFF).astype("<u2").tobytes(), w.meta)
    print("edges", len(edges), dict(collections.Counter(e["src"] for e in edges)))
    print("lanes with the edge's points:", dict(sorted(collections.Counter(e["n"][0] for e in edges).items())))

if __name__ == "__main__": main()
