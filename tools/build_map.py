"""Turn Overture layers into the map the game streams: public/city/r_<rx>_<rz>.json, index.json and far.json.
Usage: python tools/build_map.py <data_dir> [cache_dir] [--only rx,rz ...] [--force]     needs: pyarrow shapely numpy
World: metres, x = east, z = south, origin at the river by Michigan Ave. Format: see PLAN.md and region.py.
Stages are cached in cache_dir, so an interrupted run carries on where it stopped (--force starts again)."""
import sys, os, json, time, pickle, math, shutil, collections
from multiprocessing import Pool
import numpy as np, pyarrow.parquet as pq, pyarrow.compute as pc, shapely
from shapely.geometry import box, LineString, Point, Polygon
from shapely.strtree import STRtree
from common import *
import roads, downtown, region, far, widths, curbs, paths

OUT = "public/city"
NEXT = None   # --next DIR: the Phase 4c build (all CTA lines), written to DIR/city and DIR/src/cta.js instead of into the tree

def boundary(D):
    for r in rows(table(f"{D}/d_division.parquet")):
        if (r["names"] or {}).get("primary") == "Chicago" and r["region"] == "US-IL":
            return max(polys(r["g"]), key=lambda p: p.area)
    raise SystemExit("no Chicago boundary in d_division.parquet")

def split_layers(D, C, todo):
    """Each region's slice (with margin) of each layer, as small parquet files."""
    area = (min(rbox(*k, region.M)[0] for k in todo), min(rbox(*k, region.M)[1] for k in todo),
            max(rbox(*k, region.M)[2] for k in todo), max(rbox(*k, region.M)[3] for k in todo))
    cols = dict(building="id names class subtype height num_floors min_height is_underground facade_color roof_shape roof_height geometry bbox",
                part="building_id height num_floors min_height min_floor is_underground facade_color roof_shape roof_height geometry bbox",
                seg="id names class subclass subtype connectors road_flags rail_flags level_rules access_restrictions geometry bbox",
                water="names class geometry bbox", landuse="class geometry bbox", land="id class geometry bbox", infra="id class geometry bbox" if NEXT else "class geometry bbox")
    cols.update(curb="geometry bbox", walk="geometry bbox hole")   # the city's survey (tools/survey.py)
    for name, c in cols.items():
        if name in ("curb", "walk") and not os.path.exists(f"{D}/d_{name}.parquet"): continue
        t0 = time.time()
        extra = None
        if name == "infra": extra = pc.field("class").isin(["pier", "traffic_signals", "runway", "taxiway", "apron"] + (["parking"] if NEXT else []))
        t = table(f"{D}/d_{name}.parquet", area, c.split(), extra)
        b = t.column("bbox").combine_chunks()
        f = {k: b.field(k).to_numpy(zero_copy_only=False) for k in ("xmin", "xmax", "ymin", "ymax")}
        for k in todo:
            w, s, e, n = lonlat(rbox(*k, max(region.M, 450) if name == "seg" else region.M))   # a huge building reaches far past the margin
            i = np.nonzero((f["xmax"] > w) & (f["xmin"] < e) & (f["ymax"] > s) & (f["ymin"] < n))[0]
            d = f"{C}/{k[0]}_{k[1]}"
            os.makedirs(d, exist_ok=True)
            pq.write_table(t.take(i), f"{d}/{name}.parquet", compression="zstd")
        print("split", name, t.num_rows, "rows", round(time.time() - t0), "s", flush=True)
        del t

def shared(D, C, todo):
    """Things that have to be worked out once for all regions: road graph, the L, downtown stations."""
    area = (min(rbox(*k, 1000)[0] for k in todo), min(rbox(*k, 1000)[1] for k in todo),
            max(rbox(*k, 1000)[2] for k in todo), max(rbox(*k, 1000)[3] for k in todo))
    t0 = time.time()
    seg = table(f"{D}/d_seg.parquet", area, "id names class subclass subtype connectors road_flags rail_flags level_rules access_restrictions geometry bbox".split(),
                pc.field("class").isin(roads.CLS + ["subway", "standard_gauge"]))
    segs = rows(seg); del seg
    every = rows(table(f"{D}/d_seg.parquet", area, "id class subclass subtype access_restrictions geometry bbox".split(), pc.field("class").isin(list(roads.WIDTH))))
    with Pool(2) as p:
        found = p.map(widths.scan, [f"{C}/{k[0]}_{k[1]}" for k in todo], chunksize=2)
        curbed = p.map(curbs.scan, [(f"{C}/{k[0]}_{k[1]}", k) for k in todo], chunksize=2)
    narrowed = widths.build([s for s in every if s["subtype"] == "road" and s["g"].geom_type == "LineString"], found, curbed)
    print("narrowed", len(narrowed), "road segments", round(time.time() - t0), "s", flush=True)
    ways = [(p.simplify(0.3), w / 2) for s in every if s["subtype"] == "road" and s["g"].geom_type == "LineString" and s["g"].length >= 0.5
            and (s["subclass"] not in ("driveway", "parking_aisle") or s["g"].intersects(box(*DT))) for a, b, lv, p, w, _ in widths.parts(s, narrowed)]
    drop, links = paths.tidy(rows(table(f"{D}/d_seg.parquet", area, "id class subtype connectors geometry bbox".split(), pc.field("class").isin(list(roads.WIDTH) + list(roads.FOOT)))))
    print("paths: left out", len(drop), "joined", len(links), flush=True)
    link_t = STRtree(links)
    signals = [r["g"] for r in rows(table(f"{D}/d_infra.parquet", area, extra=pc.field("class") == "traffic_signals"))]
    nodes, edges = roads.graph(segs, signals, narrowed)
    elev, grade = roads.rails(segs)
    comp = roads.components(len(nodes), edges)
    print("graph", len(nodes), "nodes", len(edges), "edges; largest component", comp[0], f"({100 * comp[0] / len(nodes):.1f} %)", round(time.time() - t0), "s", flush=True)
    L = downtown.build(D, narrowed)
    lp = L["loop"]
    X = None
    if NEXT:
        import cta_city
        X = cta_city.build(D, segs, L, f"{NEXT}/src/cta.js", ways)
        L = dict(L, boxes=L["boxes"] + X["boxes"], stairs=shapely.union(L["stairs"], X["stairs"]))
    garages = set()   # "parking" that is not a lot on the ground: garages, underground, rooftops, bays along the street
    if NEXT and os.path.exists(f"{D}/d_parking.parquet"):
        for r in table(f"{D}/d_parking.parquet").to_pylist():
            tags = dict(r.get("source_tags") or [])
            if (r.get("level") or 0) or tags.get("building") not in (None, "no") or tags.get("covered") == "yes" or tags.get("layer", "0") != "0" \
                    or tags.get("parking") in ("multi-storey", "underground", "rooftop", "lane", "street_side", "layby") or tags.get("location") == "underground":
                garages.add(r["id"])
    BOX = box(*DT)
    buildings = rows(table(f"{D}/d_building.parquet", DT, ["class", "geometry", "bbox"], pc.field("class").isin(["shelter", "train_station", "roof"])))
    canopy = downtown.canopies(buildings, shapely.union_all([p for p in elev if p.intersects(BOX)]))
    # the L deck and its columns, once, so they are the same whichever region draws them
    # with 4c the structure outside today's box comes from cta_city, at its real height
    low = [q for p in elev for q in lines(p.intersection(BOX))] if X else elev
    deck = polys(union([p.buffer(2.3, cap_style="flat") for p in low]).simplify(0.4)) if low else []
    nodept = STRtree([Point(x / 10, z / 10) for x, z, _ in nodes])
    columns = []
    for p in deck:
        for ring in [p.exterior, *p.interiors]:
            for i in range(int(ring.length // 15)):
                q = ring.interpolate(i * 15 + 7)
                if len(nodept.query(q.buffer(10), predicate="intersects")) or L["stairs"].distance(q) < 0.8: continue
                columns.append((q.x, q.y))
    # no column in a roadway: it moves to the kerb and a beam above the traffic carries the deck
    way_t = STRtree([g for g, _ in ways])
    beams, kept = [], []
    for x, z in columns:
        q = Point(x, z)
        near_ = [ways[j] for j in way_t.query(q.buffer(20), predicate="intersects")]
        street = shapely.union_all([g.buffer(h + 0.45, quad_segs=2) for g, h in near_])
        if not street.contains(q): kept.append((x, z)); continue
        k = shapely.ops.nearest_points(street.boundary, q)[0]
        d = q.distance(k)
        if d > 11 or L["stairs"].distance(k) < 0.8: continue
        k = Point(k.x + (k.x - x) / d * 0.1, k.y + (k.y - z) / d * 0.1)
        kept.append((k.x, k.y)); beams.append(LineString([(x, z), (k.x, k.y)]).buffer(0.25, cap_style="square"))
    print("columns", len(columns), "in a roadway, moved to the kerb", len(beams), "given up", len(columns) - len(kept), flush=True)
    columns = kept
    trim = shapely.union(L["trim"], union(X["trim"] if X else [p.buffer(1.7) for p in elev if not p.within(BOX)]))
    trim_low = union(X["trim_low"]) if X else Polygon()
    lc = (np.mean([p[0] for p in lp]), np.mean([p[1] for p in lp]))
    narrowed_in, scraps_in = {}, {}
    for k in todo:   # each region gets the widths of the segments it has
        ids = pq.read_table(f"{C}/{k[0]}_{k[1]}/seg.parquet", columns=["id"]).column("id").to_pylist()
        narrowed_in[k] = {i: narrowed[i] for i in ids if i in narrowed}
        scraps_in[k] = drop.intersection(ids)
    by = collections.defaultdict(list)
    for e in edges: by[roads.mid_region(e[5])].append(e)
    parts = [(t, t.bounds) for t in polys(trim)]
    low_parts = polys(trim_low)
    def near(items, a): return [g for g in items if g.intersects(a)]
    tree_e, tree_g = STRtree(elev), STRtree(grade)
    deck_t = STRtree(deck)
    for k in todo:
        R = box(*rbox(*k)); A = box(*rbox(*k, region.M))
        mine = by[k]
        used = {i for e in mine for i in e[:2]}
        G = dict(narrowed=narrowed_in[k], scraps=scraps_in[k], links=[links[j] for j in link_t.query(A)], edges=mine, nodes={i: nodes[i] for i in used},
                 deck=[deck[i] for i in deck_t.query(R)],
                 beams=[b for b in beams if rbox(*k)[0] <= b.centroid.x < rbox(*k)[2] and rbox(*k)[1] <= b.centroid.y < rbox(*k)[3]],
                 columns=[c for c in columns if rbox(*k)[0] <= c[0] < rbox(*k)[2] and rbox(*k)[1] <= c[1] < rbox(*k)[3]],
                 grade=[grade[i] for i in tree_g.query(A)],
                 elev=[q.simplify(0.2) for i in tree_e.query(R) for q in lines(elev[i].intersection(R)) if q.length > 0.3],
                 cta4c=bool(X), skip=X["skip"] if X else set(), canopy_ids=X["canopy_ids"] if X else set(), garages=garages, platforms=X["platforms"].intersection(A) if X else Polygon(), stairs4c=X["stairs"] if X else Polygon(), downtown=L, trim=shapely.MultiPolygon([t for t, _ in parts if t.intersects(A)]), canopy=canopy,
                 trim_low=shapely.MultiPolygon([t for t in low_parts if t.intersects(A)]),
                 loop=lp if (int(lc[0] // REGION), int(lc[1] // REGION)) == k else [])
        pickle.dump(G, open(f"{C}/r_{k[0]}_{k[1]}.pkl", "wb"))
    pickle.dump(dict(nodes=nodes, edges=edges, elev=elev, grade=grade), open(f"{C}/graph.pkl", "wb"))
    print("shared done", round(time.time() - t0), "s", flush=True)

def one(a):
    k, C = a
    t = time.time()
    r = region.build(*k, C, OUT)
    json.dump(r, open(f"{C}/done_{k[0]}_{k[1]}.json", "w"))
    r["s"] = round(time.time() - t, 1)
    return r

def index(B, C):
    regs = []
    for f in sorted(os.listdir(OUT)):
        if f.startswith("r_"):
            rx, rz = map(int, f[2:-5].split("_"))
            regs.append([rx, rz, os.path.getsize(f"{OUT}/{f}")])
    ring = [round(v) for p in B.simplify(20).exterior.coords for v in p]
    json.dump(dict(version=1, regions=regs, bounds=[math.floor(B.bounds[0]), math.floor(B.bounds[1]), math.ceil(B.bounds[2]), math.ceil(B.bounds[3])],
                   boundary=[ring]), open(f"{OUT}/index.json", "w"), separators=(",", ":"))
    s = sorted(r[2] for r in regs)
    print("index:", len(regs), "regions, total", round(sum(s) / 1e6, 1), "MB, median file", s[len(s) // 2] // 1000, "KB, largest", s[-1] // 1000, "KB")

def main():
    a = sys.argv[1:]
    only = []
    while "--only" in a:
        i = a.index("--only"); only.append(tuple(map(int, a[i + 1].split(",")))); del a[i:i + 2]
    force = "--force" in a
    a = [x for x in a if x != "--force"]
    global OUT, NEXT
    if "--next" in a:
        i = a.index("--next"); NEXT = a[i + 1]; del a[i:i + 2]
        OUT = f"{NEXT}/city"
        os.makedirs(f"{NEXT}/src", exist_ok=True)
        import cta
        cta.OUT_JS = f"{NEXT}/src/cta.js"
    D = a[0]; C = a[1] if len(a) > 1 else f"{D}/cache"
    if force: shutil.rmtree(C, ignore_errors=True)
    os.makedirs(C, exist_ok=True); os.makedirs(OUT, exist_ok=True)
    B = boundary(D)
    x0, z0, x1, z1 = B.bounds
    shapely.prepare(B)
    todo = only or [(rx, rz) for rz in range(int(z0 // REGION), int(z1 // REGION) + 1) for rx in range(int(x0 // REGION), int(x1 // REGION) + 1)
                    if B.intersects(box(*rbox(rx, rz)))]
    if NEXT and not only:   # the lines run on to Oak Park, Cicero, Rosemont and Skokie
        import cta_city
        todo += sorted({(int((x + dx) // REGION), int((z + dz) // REGION)) for x, z in cta_city.corridor() for dx in (-500, 500) for dz in (-500, 500)} - set(todo))
    print(len(todo), "regions", flush=True)
    stamp = f"{C}/prepared.json"
    if not os.path.exists(stamp) or json.load(open(stamp)) != [list(k) for k in todo]:
        split_layers(D, C, todo)
        shared(D, C, todo)
        json.dump(todo, open(stamp, "w"))
    left = [k for k in todo if not (os.path.exists(f"{C}/done_{k[0]}_{k[1]}.json") and os.path.exists(f"{OUT}/r_{k[0]}_{k[1]}.json"))]
    with Pool(2, maxtasksperchild=8) as p:
        for i, r in enumerate(p.imap_unordered(one, [(k, C) for k in left])):
            r.pop("dropped", None)
            print(f"{i + 1}/{len(left)}", r, flush=True)
    if not only:
        lost = sorted((d for k in todo for d in json.load(open(f"{C}/done_{k[0]}_{k[1]}.json"))["dropped"]), key=lambda d: (d[6], d[7], -d[4]))
        with open(f"{NEXT or '.'}/dropped-buildings.tsv", "w") as f:
            f.write("x\tz\tclass\tname\tarea_m2\tlost_m2\taction\treason\n")
            for d in lost: f.write("\t".join(str(v).replace("\t", " ") for v in d) + "\n")
        print("dropped or mostly cut away:", len(lost))
    index(B, C)
    far.build(D, C, B, OUT)
    if NEXT and os.path.exists(f"{D}/d_hoodarea.parquet"):
        import areas
        areas.build(D, B, OUT)

if __name__ == "__main__": main()
