"""Storeys and year built from the City of Chicago's building footprints, for the Overture buildings with no height or floors.

    python tools/heights.py <data_dir> [--check]

Reads <data_dir>/d_cityfoot.parquet (tools/survey.py downloads it once, data.cityofchicago.org syp8-uezg; it is fetched here
only if missing) and d_building.parquet, matches them by overlap and writes <data_dir>/d_heights.parquet: id, stories,
year_built. --check reports how surveyed storeys compare with the heights and floor counts Overture already knows.

Call from region.py (with `import heights` at the top), in place of `for r in load("building"):` under `raw = []`:

    for r in heights.apply(load("building"), f"{cache}/../d_heights.parquet"):

and likewise for the rows far.py reads. It gives a "height" (metres) to rows that have neither height nor num_floors, so
region.py's own guess is used only where the city knows nothing either; the surveyed ones also inform that guess.
Overture's extract already carries the city's floor counts, so this fills few buildings (530 of 114,453 at the time of writing).
(needs pyarrow, shapely, numpy)
"""
import os, sys
import numpy as np
import pyarrow as pa, pyarrow.compute as pc, pyarrow.parquet as pq
import shapely

# metres to the roof for n storeys, a + b * n, fitted by --check against Overture's known heights
HOUSE = {"house", "detached", "semidetached_house", "terrace", "bungalow", "residential"}
FLATS = {"apartments", "dormitory", "hotel"}
WORKS = {"industrial", "warehouse", "manufacture", "factory"}
FIT = {"house": (2.5, 2.8), "flats": (2.5, 2.9), "works": (3.5, 2.6), "other": (2.5, 2.7)}
TALL = 3.4   # per storey above the sixth: the fit above is made almost wholly of low buildings

def group(r):
    cls, sub = r.get("class"), r.get("subtype")
    if cls in FLATS: return "flats"
    if cls in WORKS or sub == "industrial": return "works"
    if cls in HOUSE or (not cls and sub in (None, "residential")): return "house"
    return "other"

def metres(stories, r):
    a, b = FIT[group(r)]
    return round(a + b * min(stories, 6) + TALL * max(stories - 6, 0), 1)

def apply(rows, path):
    """rows: building dicts as common.rows() gives them. Fills "height" where Overture has neither height nor floors."""
    bare = [r for r in rows if not r.get("height") and not r.get("num_floors")]
    if not bare or not os.path.exists(path): return rows
    t = pq.read_table(path, columns=["id", "stories"], filters=pc.field("id").isin([r["id"] for r in bare]))
    have = {i: s for i, s in zip(t["id"].to_pylist(), t["stories"].to_pylist()) if s}
    for r in bare:
        if r["id"] in have: r["height"] = metres(have[r["id"]], r)
    return rows

def footprints(data):
    path = f"{data}/d_cityfoot.parquet"
    if not os.path.exists(path):
        import survey   # one download for both uses
        survey.footprints(data)
    t = pq.read_table(path, columns=["geometry", "stories", "year_built"])
    stories, year = t["stories"].to_numpy(), t["year_built"].to_numpy()
    keep = (stories > 0) & (stories <= 110)
    g = shapely.make_valid(shapely.from_wkb(t["geometry"].to_numpy(zero_copy_only=False)[keep]))
    return g, stories[keep], year[keep]

def build(data):
    out = f"{data}/d_heights.parquet"
    foot, stories, year = footprints(data)
    tree = shapely.STRtree(foot)
    area = shapely.area(foot)
    ids, st, yr = [], [], []
    for batch in pq.ParquetFile(f"{data}/d_building.parquet").iter_batches(100000, columns=["id", "geometry"]):
        g = shapely.make_valid(shapely.from_wkb(batch["geometry"].to_numpy(zero_copy_only=False)))
        i, j = tree.query(g, predicate="intersects")
        common = shapely.area(shapely.intersection(g[i], foot[j]))
        own = shapely.area(g)[i]
        # the two outlines are of the same building: most of the smaller one is shared, and a fair part of ours
        ok = (common > 0.5 * np.minimum(own, area[j])) & (common > 0.3 * own)
        i, j, common = i[ok], j[ok], common[ok]
        order = np.lexsort((-common, i))   # per building the footprint sharing most comes first
        i, j = i[order], j[order]
        first = np.ones(len(i), bool)
        first[1:] = i[1:] != i[:-1]
        names = batch["id"].to_numpy(zero_copy_only=False)
        ids.append(names[i[first]]); st.append(stories[j[first]]); yr.append(year[j[first]])
        print(sum(map(len, ids)), "matched", flush=True)
    pq.write_table(pa.table({"id": pa.array(np.concatenate(ids), pa.string()), "stories": pa.array(np.concatenate(st), pa.int16()),
                             "year_built": pa.array(np.concatenate(yr), pa.int16())}), out + ".part", compression="zstd")
    os.replace(out + ".part", out)
    print(os.path.basename(out), os.path.getsize(out), "bytes", flush=True)

def check(data):
    h = pq.read_table(f"{data}/d_heights.parquet")
    cols = ["id", "class", "subtype", "height", "num_floors"]
    b = pq.read_table(f"{data}/d_building.parquet", columns=cols)
    total = b.num_rows
    bare = pc.and_(pc.is_null(b["height"]), pc.is_null(b["num_floors"]))
    n_bare = pc.sum(bare).as_py()
    filled = pc.sum(pc.is_in(b.filter(bare)["id"], value_set=h["id"].combine_chunks())).as_py()
    print(f"buildings {total}, without height or floors {n_bare}, of which the survey gives storeys to {filled}")
    k = b.join(h, "id", join_type="inner").to_pylist()
    for what in ("num_floors", "height"):
        rows = [r for r in k if r[what] and (what == "num_floors" or r[what] > 2)]
        print(f"\nknown {what}: {len(rows)}")
        for name in FIT:
            g = [r for r in rows if group(r) == name]
            if len(g) < 5: continue
            s = np.array([r["stories"] for r in g], float)
            v = np.array([r[what] for r in g], float)
            if what == "num_floors":
                d = s - v
                print(f"  {name:6} n={len(g)} same {np.mean(d == 0):.0%}, within one {np.mean(abs(d) <= 1):.0%}, mean difference {d.mean():+.2f}")
                continue
            per = np.median(v / s)
            a, m = FIT[name]
            err = abs(np.array([metres(int(x), g[0]) for x in s]) - v)
            # least absolute error line, by search: outliers do not move it
            best = min((float(np.median(abs(x + y * s - v))), x, y) for x in np.arange(0, 4.1, 0.5) for y in np.arange(2.6, 5.01, 0.1))
            print(f"  {name:6} n={len(g)} median metres per storey {per:.2f}; used {a}+{m}n: median error {np.median(err):.2f} m,"
                  f" 80% within {np.percentile(err, 80):.1f} m; best fit {best[1]:.1f}+{best[2]:.1f}n ({best[0]:.2f} m);"
                  f" one median for all: {np.median(abs(np.median(v) - v)):.2f} m")

if __name__ == "__main__":
    data = sys.argv[1]
    if "--check" not in sys.argv or not os.path.exists(f"{data}/d_heights.parquet"): build(data)
    if "--check" in sys.argv: check(data)
