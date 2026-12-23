"""public/city/far.json: the whole city, coarse. [base64 gzip int16, {unit}] in 4 m units, absolute world coordinates.
Sections: land polygons (everything else is water), park polygons, major roads (class, line), rail lines (elevated 0/1, line),
buildings at least 25 m high (height * 2.5, colour, style, ring). Ring = count, first point, then deltas; polygon = ring count, rings."""
import os, pickle, random
import shapely, shapely.ops
from shapely.geometry import box, LineString
import pyarrow.compute as pc
from common import *
from downtown import GREEN, isp, is_water
import region

U = 4   # metres per unit

def build(D, C, B, out):
    W = Writer(1 / U)
    x0, z0, x1, z1 = B.bounds
    A = box(x0 - 3000, z0 - 3000, x1 + 3000, z1 + 3000)
    A = A.intersection(box(-26700, -16300, 30000, 29500))   # edge of the downloaded data on the land side
    area = A.bounds
    wat = rows(table(f"{D}/d_water.parquet", area, ["names", "class", "geometry", "bbox"]))
    water = union([shapely.make_valid(r["g"].simplify(8)).intersection(A) for r in wat if is_water(r) and r["g"].area > 4000])
    land = [p for p in polys(diff(A, water)) if p.area > 2000]
    green = [r for n in ("landuse", "land") for r in rows(table(f"{D}/d_{n}.parquet", area, ["class", "geometry", "bbox"], pc.field("class").isin(sorted(GREEN))))]
    park = [p for p in polys(union([shapely.make_valid(r["g"].simplify(8)).intersection(A) for r in green if isp(r) and r["g"].area > 3000])) if p.area > 6000]
    def quant(c):
        q = []
        for a in c:
            a = W.q(a)
            if not q or a != q[-1]: q.append(a)
        return q
    for group in (land, park):
        ps = []
        for p in group:
            p = shapely.geometry.polygon.orient(p.simplify(6), 1)
            if p.geom_type != "Polygon" or p.is_empty: continue
            rs = [quant(list(r.coords)[:-1]) for r in [p.exterior, *p.interiors]]
            if len(rs[0]) >= 3: ps.append([rs[0]] + [r for r in rs[1:] if len(r) >= 3])
        W.put(len(ps))
        for p in ps:
            W.put(len(p))
            for r in p: W.path(r)
    G = pickle.load(open(f"{C}/graph.pkl", "rb"))
    def chains(items):
        ls = [l for l in items if l.length > 0]
        if not ls: return []
        m = shapely.ops.linemerge(ls) if len(ls) > 1 else ls[0]
        return [l for l in lines(m) if l.length > 40]
    for groups in ([(c, [LineString([(x / 10, z / 10) for x, z in e[5]]) for e in G["edges"] if e[2] == c]) for c in range(4)],
                   [(0, G["grade"]), (1, G["elev"])]):
        out_lines = [(k, quant(l.simplify(6).coords)) for k, items in groups for l in chains(items)]
        out_lines = [(k, q) for k, q in out_lines if len(q) > 1]
        W.put(len(out_lines))
        for k, q in out_lines: W.put(k); W.path(q)
    tall = []
    f = (pc.field("height") >= 25) | (pc.field("num_floors") >= 7)
    for r in rows(table(f"{D}/d_building.parquet", area, "id names height num_floors is_underground facade_color geometry bbox".split(), f)):
        h = r["height"] or (r["num_floors"] or 0) * 3.6
        if r["is_underground"] or h < 25: continue
        nm = (r["names"] or {}).get("primary") or ""
        col, st = region.style(nm, h, r["facade_color"], random.Random(r["id"]), True)
        for p in polys(r["g"]):
            q = quant(list(shapely.geometry.polygon.orient(p.simplify(4), 1).exterior.coords)[:-1])
            if len(q) > 3 and q[0] == q[-1]: q.pop()
            if len(q) >= 3: tall.append((h, col, st, q))
    W.put(len(tall))
    for h, col, st, q in tall: W.put(round(h * 2.5)); W.color(col, st); W.path(q)
    save(f"{out}/far.json", W.data(), {"unit": U})
    print("far.json:", len(land), "land", len(park), "parks", len(tall), "tall buildings", os.path.getsize(f"{out}/far.json") // 1000, "KB")
