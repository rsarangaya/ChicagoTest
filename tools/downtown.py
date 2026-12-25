"""The elevated CTA downtown: the ground it stands on, computed exactly as the old one-box build did (so stations,
stairs and src/cta.js come out the same), then cta.build. Cached for the region builders."""
import collections
import shapely
from shapely.geometry import box, Point
from common import *
from roads import WIDTH, CLS, FOOT, rails, street
import widths
import cta

POOLS = {"fountain", "swimming_pool", "fairway", "drain", "waterfall", "reflecting_pool"}
GREEN = {"park", "garden", "grass", "pitch", "playground", "recreation_ground", "dog_park", "flowerbed", "meadow", "green",
         "grassland", "wood", "scrub", "forest", "nature_reserve", "shrub", "wetland", "track", "golf_course", "cemetery"}
isp = lambda r: r["g"].geom_type.endswith("Polygon")
fountain = Point(582.5, 1466)
def is_water(r):
    return (r["class"] not in POOLS and "Fountain" not in ((r["names"] or {}).get("primary") or "") and r["g"].distance(fountain) > 45
            and isp(r) and r["g"].area > 400)


def build(D, fitted={}):
    """fitted: the measured road widths (widths.py), so that stairs and houses stand clear of the roads as drawn."""
    BOX = box(*DT)
    load = lambda n, area=DT: rows(table(f"{D}/d_{n}.parquet", area))
    segs = load("seg")
    surface, elev, paths = [], [], []
    for s in segs:
        g, c = s["g"], s["class"]
        if g.geom_type != "LineString" or g.length < 0.5: continue
        if s["subtype"] == "road":
            if c in FOOT:
                if not s["road_flags"] and not s["level_rules"] and s["subclass"] not in ("sidewalk", "crosswalk"): paths.append(g)
                continue
            if c not in WIDTH: continue
            for a, b, lv, p, w, _ in widths.parts(s, fitted):
                surface.append((p, w))
    elev = [q for p in rails(segs)[0] for q in lines(p.intersection(BOX)) if q.length > 0.3]
    wat = load("water", (-6000, -6500, 9000, 6500))
    water = union([r["g"] for r in wat if is_water(r)])
    piers = [r["g"] for r in load("infra") if r["class"] == "pier" and isp(r)]
    water_in = snap(diff(inter(water, BOX), union(piers)).simplify(0.4))
    # walk and grass only say where stairs and station houses may stand: 0.6 m back from the kerb, for their own size
    road_all = union([p.buffer(w / 2 + 0.6, quad_segs=3) for p, w in surface]).simplify(0.25)
    wide = union([p.buffer(w / 2 + 2.4, quad_segs=2) for p, w in surface if w > 6]).simplify(0.25)
    bridge = union([p for p in polys(inter(shapely.union(wide, road_all), water_in)) if p.area > 60])
    solid = snap(diff(BOX, diff(water_in, bridge)))
    road = inter(snap(road_all), solid)
    lu, la = load("landuse"), load("land")
    green = union([r["g"].simplify(0.4) for r in lu + la if isp(r) and r["class"] in GREEN])
    pave = union([r["g"].simplify(0.4) for r in lu if isp(r) and r["class"] in ("pedestrian", "plaza")] + [p.buffer(1.4, cap_style="flat", join_style="mitre").simplify(0.3) for p in paths])
    rest = diff(diff(solid, road), bridge)
    sand = inter(union([r["g"] for r in la if isp(r) and r["class"] in ("sand", "beach")]), rest); rest = diff(rest, sand)
    grass = diff(inter(green, rest), pave); rest = diff(rest, grass)
    walk = poly_only(shapely.union(rest, diff(bridge, road), grid_size=0.1))

    footprints = [g for r in load("building") if not r["is_underground"] for g in polys(r["g"])
                  if BOX.contains(g.centroid) and g.area >= 14 and (r["names"] or {}).get("primary") not in REPLACED]
    rails_up = shapely.union_all(elev)
    shapely.prepare(rails_up)
    canopy = canopies(load("building"), rails_up)
    footprints = [g for g in footprints if g.wkb not in canopy]
    named = collections.defaultdict(list)
    for r in segs:
        if r["subtype"] == "road" and r["g"].geom_type == "LineString" and r["class"] in CLS + ["service"]:
            named[street(r)].append(r["g"])
    streets = {n: shapely.union_all(g) for n, g in named.items() if n}
    return cta.build(elev, walk, grass, footprints, streets)   # also writes src/cta.js

# src/landmarks.js builds these by hand: the data's boxes go, plain boxes hidden inside the models stay for collision
REPLACED = {"875 N Michigan", "Marina City 1", "Marina City 2", "Chicago Water Tower", "Centennial Wheel"}

def canopies(buildings, rails_up):   # station canopies and houses straddling the L in the data give way to ours
    return {g.wkb for r in buildings if r["class"] in ("shelter", "train_station", "roof")
            for g in polys(r["g"]) if g.distance(rails_up) < 6}
