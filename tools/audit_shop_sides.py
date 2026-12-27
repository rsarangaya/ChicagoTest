"""Businesses on the wrong side of the road, checked apart from the code that places them.
  node tools/bake_shops.mjs --where where.json
  node tools/dump_roads.mjs roads.json
  python3 tools/audit_shop_sides.py where.json roads.json centerlines.json <data_dir>
1  a street between the mapped point and the sign (both from where.json, roads from roads.json);
2  the sign across the street from the business's own address (the city's odd and even sides)."""
import collections, json, math, sys
import numpy as np, pyarrow.parquet as pq, shapely
from shapely.strtree import STRtree
from address_side import Streets
from audit_oneway import LON, LAT, KX, KZ

def main(where, dump, centre, data):
    W = json.load(open(where))
    lines = [shapely.LineString(np.reshape(e["p"], (-1, 2))) for e in json.load(open(dump))["edges"] if e["cls"] >= 2]
    tree = STRtree(lines)
    across = 0
    for w in W:
        p, path = shapely.Point(w["x"], w["z"]), shapely.LineString([(w["x"], w["z"]), (w["sx"], w["sz"])])
        across += any(lines[k].distance(p) > 2.05 for k in tree.query(path, predicate="crosses").tolist())

    streets = Streets(centre)
    T = pq.read_table(f"{data}/d_place.parquet", columns=["addresses", "geometry"])
    g = shapely.from_wkb(T["geometry"].to_numpy(zero_copy_only=False))
    X, Z = (shapely.get_x(g) - LON) * KX, (LAT - shapely.get_y(g)) * KZ
    at = collections.defaultdict(list)   # by whole metre: where a place is, as mapped or as mirrored
    for x, z, a in zip(X.tolist(), Z.tolist(), T["addresses"].to_pylist()):
        text = ((a or [{}])[0] or {}).get("freeform")
        r = streets.locate(text, x, z)
        if not r or r[0] > 60: continue
        at[round(x), round(z)].append(text)
        if r[1] < 0: at[round(x - 2 * r[1] * r[4]), round(z - 2 * r[1] * r[5])].append(text)
    seen = wrong = 0
    for w in W:
        near = [t for i in (-1, 0, 1) for j in (-1, 0, 1) for t in at.get((int(w["x"]) + i, int(w["z"]) + j), ())]
        if len(set(near)) != 1: continue   # two addresses on one spot: not told apart
        r = streets.locate(near[0], w["sx"], w["sz"])
        if not r or r[0] > 80: continue
        seen += 1
        wrong += r[1] < -4
    print(f"businesses placed: {len(W)}")
    print(f"  a street between the mapped point and the sign:            {across}")
    print(f"  sign across the street from the address (of {seen} checkable): {wrong}")

if __name__ == "__main__": main(*sys.argv[1:5])
