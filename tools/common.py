"""Shared by the map build: coordinates, data loading, geometry helpers and the int16 writer."""
import gzip, base64, json
import numpy as np, pyarrow.compute as pc, pyarrow.parquet as pq, shapely
from shapely.geometry import Polygon, box

LON, LAT, KX, KZ = -87.626, 41.889, 82873.0, 111080.0
REGION, TILE = 2048, 512
# today's downtown: the old city.json box. Inside it everything is built by the old rules.
DT = (-1792, -2560, 1792, 2560)
in_dt = lambda x, z: DT[0] <= x < DT[2] and DT[1] <= z < DT[3]
rbox = lambda rx, rz, m=0: (rx * REGION - m, rz * REGION - m, (rx + 1) * REGION + m, (rz + 1) * REGION + m)

def to_m(g): return shapely.transform(g, lambda p: np.column_stack(((p[:, 0] - LON) * KX, (LAT - p[:, 1]) * KZ)))
def lonlat(area):   # (x0, z0, x1, z1) metres -> (west, south, east, north)
    x0, z0, x1, z1 = area
    return x0 / KX + LON, LAT - z1 / KZ, x1 / KX + LON, LAT - z0 / KZ

def table(path, area=None, columns=None, extra=None):
    expr = None
    if area:
        w, s, e, n = lonlat(area)
        f = lambda a: pc.field("bbox", a)
        expr = (f("xmax") > w) & (f("xmin") < e) & (f("ymax") > s) & (f("ymin") < n)
    if extra is not None: expr = extra if expr is None else expr & extra
    if columns:
        have = pq.read_schema(path).names
        columns = [c for c in columns if c in have]
    return pq.read_table(path, filters=expr, columns=columns)

def rows(t):
    """Table -> list of dicts, each with its geometry in metres as "g"."""
    if not t.num_rows: return []
    g = to_m(shapely.from_wkb(t.column("geometry").to_numpy(zero_copy_only=False)))
    r = t.drop_columns([c for c in ("geometry", "bbox") if c in t.column_names]).to_pylist()
    for q, h in zip(r, g): q["g"] = h
    return r

def polys(g):
    if g.is_empty: return []
    if g.geom_type == "Polygon": return [g]
    return [p for h in getattr(g, "geoms", []) for p in polys(h)]
def unholed(p):   # a box is one outline: a hole in its middle means cutting it in two
    if not p.interiors: yield p; return
    x = p.interiors[0].centroid.x
    x0, z0, x1, z1 = p.bounds
    for half in (box(x0, z0, x, z1), box(x, z0, x1, z1)):
        for q in polys(p.intersection(half)): yield from unholed(q)
def lines(g):
    if g.is_empty: return []
    if g.geom_type in ("LineString", "LinearRing"): return [g]
    return [p for h in getattr(g, "geoms", []) for p in lines(h)]
def poly_only(g):   # overlay results can carry stray lines/points; areas must stay areas
    ps = polys(g)
    return ps[0] if len(ps) == 1 else shapely.MultiPolygon(ps) if ps else Polygon()
snap = lambda g: poly_only(shapely.make_valid(shapely.set_precision(g, 0.1)))
union = lambda gs: snap(shapely.union_all([shapely.make_valid(g) for g in gs], grid_size=0.1)) if gs else Polygon()
diff = lambda a, b: poly_only(shapely.difference(a, b, grid_size=0.1))
inter = lambda a, b: poly_only(shapely.intersection(a, b, grid_size=0.1))
join = lambda a, b: poly_only(shapely.union(a, b, grid_size=0.1))


class Writer:
    """int16 words. Coordinates are rounded in world units first, then made relative to the corner (ox, oz),
    so the same world point gets the same value in every file."""
    def __init__(self, unit, ox=0, oz=0):
        self.out, self.u, self.ox, self.oz = [], unit, round(ox * unit), round(oz * unit)
    def q(self, p): return (round(p[0] * self.u) - self.ox, round(p[1] * self.u) - self.oz)
    def put(self, *v): self.out.extend(v)
    def path(self, q):   # already quantised points: count, first absolute, then deltas
        self.out.append(len(q)); last = (0, 0)
        for a in q: self.out.extend((a[0] - last[0], a[1] - last[1])); last = a
    def ring(self, c): self.path([self.q(p) for p in c])
    def poly(self, p):
        p = shapely.geometry.polygon.orient(p, 1); self.out.append(1 + len(p.interiors))
        self.ring(list(p.exterior.coords)[:-1])
        for h in p.interiors: self.ring(list(h.coords)[:-1])
    def color(self, c, st): self.out.extend((c >> 8, (c & 255) << 8 | st))
    def data(self):
        a = np.array(self.out, dtype=np.int64)
        assert not len(a) or (a.min() >= -32768 and a.max() < 65536), (a.min(), a.max())
        return (a & 0xFFFF).astype("<u2").tobytes()

def save(path, data, meta):   # [base64 of gzip, meta]; the page host does not serve .bin
    gz = gzip.compress(data, 9, mtime=0)
    with open(path, "w") as f:
        json.dump([base64.b64encode(gz).decode(), meta], f, separators=(",", ":"))
