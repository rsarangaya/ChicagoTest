"""What the grass is, for the park trees that src/parks.js generates: a trailing section of each region file.

Call from region.py, as the last thing inside the `if G.get("cta4c"):` block that writes the parking lots (before
`data = W.data()`):

        parks.write_zones(W, lu, la, infra, grass, ox, oz, TILE)     # and `import parks` at the top

Per tile, in the same order as the tiles: count, then per zone `kind`, `polygon` (as the ground layers).
Only zones that touch the grass layer are kept (about 2 KB per region).
"""
import shapely
from shapely.geometry import box
from common import polys, inter

OPEN, WOOD, CEMETERY, GOLF, PARK = 1, 2, 3, 4, 5
# no trees: playing fields, the played parts of golf courses, meadows and marsh, airfields, parking
KINDS = {
    **dict.fromkeys(("pitch", "playground", "track", "recreation_ground", "stadium", "dog_park", "flowerbed",
                     "fairway", "green", "tee", "bunker", "driving_range", "water_hazard", "lateral_water_hazard",
                     "meadow", "grassland", "wetland", "sand", "beach", "farmland", "aerodrome",
                     "international_airport", "apron", "runway", "helipad", "heliport", "parking", "marina"), OPEN),
    "wood": WOOD, "forest": WOOD, "cemetery": CEMETERY, "golf_course": GOLF,
    "park": PARK, "garden": PARK, "nature_reserve": PARK,
}

def zones(lu, la, infra):
    """(kind, polygon) from the rows of the region's landuse, land and infrastructure (metres, as region.py has them)."""
    out = []
    for r in lu + la + infra:
        kind = KINDS.get(r["class"])
        g = r["g"]
        if kind and g.geom_type.endswith("Polygon"):
            out.append((kind, shapely.make_valid(g.simplify(2.0))))
    return out

def write_zones(W, lu, la, infra, grass, ox, oz, TILE):
    src = zones(lu, la, infra)
    tree = shapely.STRtree([g for _, g in src]) if src else None
    for tz in range(4):
        for tx in range(4):
            cell = box(ox + tx * TILE, oz + tz * TILE, ox + (tx + 1) * TILE, oz + (tz + 1) * TILE)
            found = []
            lawn = inter(grass, cell)
            shapely.prepare(lawn)
            for j in (sorted(tree.query(cell, predicate="intersects")) if tree else []):
                kind, g = src[j]
                cut = shapely.intersection(g, cell, grid_size=0.1)
                # parking lots are cut out of the pavement only, so most of them never meet grass
                found += [(kind, p) for p in polys(cut) if p.area > 100 and lawn.intersects(p)
                          and inter(lawn, p).area > 40]
            W.put(len(found))
            for kind, p in found:
                W.put(kind)
                W.poly(p)
