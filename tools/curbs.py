"""Road and pavement widths measured on the city's survey: from points along each road, the first curb line to either
side, and how far the sidewalk reaches beyond it. A measurement counts only where the curbs sit evenly about the road
as Overture has it: where a road was rebuilt since the survey (2010) they do not, and the road keeps its class width."""
import os
import numpy as np, shapely
from shapely.strtree import STRtree
from common import rows, table, polys, rbox
from roads import WIDTH

STEP, BIN, END = 8.0, 20.0, 11.0   # sample spacing; as widths.BIN; keep clear of junctions
REACH, AWRY = 24.0, 3.0            # ray length; how unevenly the two curbs may lie about the centre line

def first(tree, geoms, origin, rays):
    """Per ray: the distance from its origin to the nearest of geoms it meets (inf if none)."""
    out = np.full(len(rays), np.inf)
    i, j = tree.query(rays, predicate="intersects")
    if len(i):
        hit = shapely.intersection(rays[i], geoms[j])
        d = shapely.distance(origin[i], hit)
        np.minimum.at(out, i, d)
    return out

def scan(args):
    """One region: {segment id: {bin: [(curb to curb or None, outer edge of the pavement or None), ...]}} for the sample
    points that stand in the region."""
    d, k = args
    if not os.path.exists(f"{d}/curb.parquet"): return {}
    x0, z0, x1, z1 = rbox(*k)
    curbs = np.array([r["g"] for r in rows(table(f"{d}/curb.parquet"))], object)
    if not len(curbs): return {}
    segs = [s for s in rows(table(f"{d}/seg.parquet")) if s["subtype"] == "road" and s["class"] in WIDTH and s["class"] != "service"
            and s["g"].geom_type == "LineString" and s["g"].length >= 8]
    who, pos, pt, nm = [], [], [], []
    for n, s in enumerate(segs):
        line = s["g"].simplify(0.3); L = line.length
        lo = min(END, L / 3)
        for t in np.arange(lo, L - lo + 0.1, STEP):
            p, q = line.interpolate(t), line.interpolate(min(L, t + 1)) if t + 1 <= L else line.interpolate(t)
            if t + 1 > L: p, q = line.interpolate(t - 1), p
            if not (x0 <= p.x < x1 and z0 <= p.y < z1): continue
            dx, dz = q.x - p.x, q.y - p.y
            h = (dx * dx + dz * dz) ** 0.5
            if not h: continue
            who.append(n); pos.append(int(t // BIN)); pt.append((p.x, p.y)); nm.append((-dz / h, dx / h))
    if not who: return {}
    pt, nm = np.array(pt), np.array(nm)
    origin = shapely.points(pt)
    tc = STRtree(curbs)
    side = []
    walks = np.array([r["g"] for r in rows(table(f"{d}/walk.parquet")) if not r["hole"]], object)
    tw = STRtree(walks) if len(walks) else None
    for sign in (1, -1):
        rays = shapely.linestrings(np.stack([pt, pt + nm * sign * REACH], 1))
        c = first(tc, curbs, origin, rays)
        outer = np.full(len(pt), 0.0)
        if tw is not None:
            i, j = tw.query(rays, predicate="intersects")
            if len(i):
                hit = shapely.intersection(rays[i], walks[j])
                near = shapely.distance(origin[i], hit)
                far = shapely.hausdorff_distance(origin[i], hit)
                ok = (near >= c[i] - 1.0) & (near <= c[i] + 8.0)   # the sidewalk of this street: just behind its curb
                np.maximum.at(outer, i[ok], far[ok])
        side.append((c, outer))
    (cl, ol), (cr, or_) = side
    good = np.isfinite(cl) & np.isfinite(cr) & (cl > 1.2) & (cr > 1.2) & (np.abs(cl - cr) <= AWRY)
    out = {}
    for n, b, g, w, o in zip(who, pos, good.tolist(), (cl + cr).tolist(), np.maximum(ol, or_).tolist()):
        out.setdefault(segs[n]["id"], {}).setdefault(b, []).append((round(w, 2) if g else None, round(o, 2) if g and o else None))
    return out

def merge(found):
    all_ = {}
    for f in found:
        for k, bins in f.items():
            a = all_.setdefault(k, {})
            for i, v in bins.items(): a.setdefault(i, []).extend(v)
    return all_
