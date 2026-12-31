"""Applies tools/road_fixes.json (tools/road_fixes.py) to public/city/r_*.json: python3 tools/road_apply.py
Edge words are changed where they stand (direction, one-way flag, width, and the heights of a turned edge); a region
with no fix is not rewritten. For a widened block the asphalt is also widened, over pavement and verge only. Safe to run
again: a fix whose road already reads as fixed is skipped. Part of the build, after slope.mjs and before bake_shops.mjs."""
import base64, gzip, json, math, os, sys
import numpy as np, shapely
from shapely.geometry import LineString, Polygon, box
from common import save, polys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TILE = 512
ROAD, WALK, GRASS, SAND = 0, 1, 2, 3   # the ground layers

class Words:
    def __init__(self, path):
        b64, self.meta = json.load(open(path))
        self.u = np.frombuffer(gzip.decompress(base64.b64decode(b64)), "<u2").astype(np.int64)
        self.i = 0
    def n(self): v = int(self.u[self.i]); self.i += 1; return v
    def s(self): v = self.n(); return v - 65536 if v > 32767 else v
    def path(self):   # absolute points, in the file's units
        out, x, z = [], 0, 0
        for _ in range(self.n()):
            x += self.s(); z += self.s(); out.append((x, z))
        return out
    def poly(self): return [self.path() for _ in range(self.n())]
    def list(self, f): return [f() for _ in range(self.n())]

def path_words(q):
    out, last = [len(q)], (0, 0)
    for a in q: out += [a[0] - last[0], a[1] - last[1]]; last = a
    return out

def parse(w):
    """Where things are: per tile the span of the ground layers and trees; per edge its record; the raised edges."""
    head = [w.n(), w.n(), w.n(), w.s(), w.s()]
    assert head[:3] == [4, 4, TILE]
    tiles = []
    for _ in range(16):
        w.list(lambda: ([w.n() for _ in range(5)], w.path()))
        a = w.i
        layers = [w.list(w.poly) for _ in range(6)]
        b = w.i
        w.list(w.path); w.list(w.path)
        c = w.i
        trees = [(w.s(), w.s()) for _ in range(w.n())]
        tiles.append(dict(layers=layers, span=(a, b), trees=trees, tspan=(c, w.i)))
    nodes = [(w.s(), w.s(), w.n()) for _ in range(w.n())]
    edges = []
    for _ in range(w.n()):
        at = w.i
        a, b, cls, ow, width = (w.n() for _ in range(5))
        edges.append(dict(at=at, a=a, b=b, cls=cls, o=ow, w=width, pts=w.path(), end=w.i))
    w.path(); w.list(w.path); w.list(w.poly)
    w.list(lambda: ([w.n() for _ in range(3)], w.path()))
    for _ in range(32):   # lots, then zones: (bearing or kind, polygon)
        if w.i < len(w.u): w.list(lambda: (w.n(), w.poly()))
    heights = {}
    w.has_heights = w.i < len(w.u)
    if w.has_heights:
        for _ in range(w.n()):
            k, m = w.n(), w.n()
            heights[k] = (w.i, m)
            w.i += 2 * m
    assert w.i <= len(w.u)
    return tiles, nodes, edges, heights

def shape(rings):
    g = shapely.make_valid(Polygon([(x / 10, z / 10) for x, z in rings[0]], [[(x / 10, z / 10) for x, z in r] for r in rings[1:]]))
    return shapely.MultiPolygon(polys(g))   # a repair can leave stray lines; areas stay areas

def poly_words(p):
    p = shapely.geometry.polygon.orient(p, 1)
    out = [1 + len(p.interiors)]
    for r in (p.exterior, *p.interiors): out += path_words([(round(x * 10), round(z * 10)) for x, z in list(r.coords)[:-1]])
    return out

def widen(tiles, pts, width):
    """New words for the tiles the wider roadway reaches: {(start, end): words}."""
    out = {}
    band = LineString([(x / 10, z / 10) for x, z in pts]).buffer(width / 2, cap_style="flat", join_style="mitre")
    for ti, t in enumerate(tiles):
        cell = box(ti % 4 * TILE, ti // 4 * TILE, (ti % 4 + 1) * TILE, (ti // 4 + 1) * TILE)
        area = band.intersection(cell)
        if area.area < 0.5: continue
        have = [[shape(r) for r in t["layers"][k]] for k in (ROAD, WALK, GRASS, SAND)]
        area = shapely.MultiPolygon(polys(area))
        ground = shapely.MultiPolygon(polys(shapely.union_all([g for k in have for g in k], grid_size=0.1)))
        road = shapely.MultiPolygon(polys(shapely.union_all(have[ROAD], grid_size=0.1)))
        new = shapely.MultiPolygon(polys(shapely.intersection(area, ground, grid_size=0.1)))
        if shapely.difference(new, road, grid_size=0.1).area < 1: continue
        layers = [[rings for rings in t["layers"][k]] for k in range(6)]
        words = []
        for k in range(6):
            if k == ROAD: ps = polys(shapely.union(road, new, grid_size=0.1))
            elif k in (WALK, GRASS, SAND) and any(g.intersects(new) for g in have[k]):
                ps = [p for g in have[k] for p in polys(shapely.difference(g, new, grid_size=0.1) if g.intersects(new) else g)]
            else:
                words.append(len(layers[k]))
                for rings in layers[k]:
                    words.append(len(rings))
                    for r in rings: words += path_words(r)
                continue
            ps = [p for p in ps if p.area > 0.3]
            words.append(len(ps))
            for p in ps: words += poly_words(p)
        out[t["span"]] = words
        left = [p for p in t["trees"] if not new.buffer(0.4).intersects(shapely.Point(p[0] / 10, p[1] / 10))]
        if len(left) != len(t["trees"]): out[t["tspan"]] = [len(left)] + [v for p in left for v in p]
    return out

def apply(path, rx, rz, fixes):
    w = Words(path)
    tiles, nodes, edges, heights = parse(w)
    ox, oz = rx * 2048 * 10, rz * 2048 * 10
    ends = {}
    for k, e in enumerate(edges):
        (ax, az), (bx, bz) = e["pts"][0], e["pts"][-1]
        ends[ax + ox, az + oz, bx + ox, bz + oz] = k
    done, splice, changed = 0, {}, False
    u = w.u
    for f in fixes:
        x0, z0, x1, z1 = (round(v * 10) for v in f["at"])
        k = ends.get((x0, z0, x1, z1))
        back = ends.get((x1, z1, x0, z0))
        width = round(f["w"] * 10)
        if f["reverse"] and back is not None and edges[back]["o"] == f["oneway"]: continue   # applied before
        if k is None: raise SystemExit(f"r_{rx}_{rz}: no road at {f['at']} ({f['name']})")
        e = edges[k]
        if not f["reverse"] and e["o"] == f["oneway"] and e["w"] == width: continue
        done += 1; changed = True
        at = e["at"]
        u[at + 3], u[at + 4] = f["oneway"], width
        if f["reverse"]:
            u[at], u[at + 1] = e["b"], e["a"]
            u[at + 5:e["end"]] = path_words(e["pts"][::-1])
            if k in heights:   # (distance along, height) points, mirrored
                i, m = heights[k]
                p = e["pts"]
                total = round(sum(math.dist(a, b) for a, b in zip(p, p[1:])))
                s, pts = 0, []
                for j in range(m):
                    s += int(u[i + 2 * j]); pts.append((s, int(u[i + 2 * j + 1])))
                s = 0
                for j, (d, h) in enumerate(reversed(pts)):
                    t = max(s, total - d)
                    u[i + 2 * j], u[i + 2 * j + 1] = t - s, h
                    s = t
        if f["why"] == "width" and k not in heights: splice.update(widen(tiles, e["pts"], f["w"]))
    if not changed: return 0
    out, last = [], 0
    for (a, b), words in sorted(splice.items()):
        out += [u[last:a], np.array(words, np.int64)]; last = b
    out.append(u[last:])
    save(path, (np.concatenate(out) & 0xFFFF).astype("<u2").tobytes(), w.meta)
    return done

def main():
    fixes = json.load(open(f"{ROOT}/tools/road_fixes.json"))
    by = {}
    for f in fixes: by.setdefault(tuple(f["r"]), []).append(f)
    n = sum(apply(f"{ROOT}/public/city/r_{rx}_{rz}.json", rx, rz, fs) for (rx, rz), fs in sorted(by.items()))
    print(n, "of", len(fixes), "road fixes applied")

if __name__ == "__main__": main()
