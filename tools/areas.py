"""public/city/areas.json: neighbourhood names (LIFE's HUD and city map). Plain JSON, whole world metres."""
import json, os
import shapely
from common import *

def build(D, B, out):
    inside = B.buffer(100)
    def named(layer):
        for r in rows(table(f"{D}/d_{layer}.parquet", columns=["names", "subtype", "geometry", "bbox"])):
            nm = (r["names"] or {}).get("primary")
            if nm and r["subtype"] in ("neighborhood", "macrohood") and not nm.startswith("Beat ") and not nm.endswith(("Subdivision", "District Historic", "Historic District")) and inside.contains(r["g"].representative_point()): yield nm, r["g"]
    areas = {}
    for nm, g in named("hoodarea"):
        ps = polys(g)
        if not ps: continue
        c = max(ps, key=lambda p: p.area).representative_point()
        rings = [[round(v) for q in list(p.exterior.coords)[:-1] for v in q] for p in (p.simplify(30) for p in ps) if p.area > 20000]
        if rings: areas[nm] = dict(name=nm, x=round(c.x), z=round(c.y), rings=rings)
    for nm, g in named("hood"):
        if nm not in areas: areas[nm] = dict(name=nm, x=round(g.centroid.x), z=round(g.centroid.y))
    with open(f"{out}/areas.json", "w") as f: json.dump(dict(version=1, areas=sorted(areas.values(), key=lambda a: a["name"])), f, separators=(",", ":"), ensure_ascii=False)
    print("areas.json:", len(areas), "names", sum("rings" in a for a in areas.values()), "with outlines", os.path.getsize(f"{out}/areas.json") // 1000, "KB", flush=True)
