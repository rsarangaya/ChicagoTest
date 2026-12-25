"""Footpaths that lead somewhere: scraps joined to no street and too short to be a walk of their own are left out, and
a path that stops just short of another is joined to it."""
import collections
import shapely
from shapely.geometry import LineString, Point
from shapely.strtree import STRtree
from roads import FOOT

WALK = 150.0   # a network of paths this long stands on its own (a loop in a park)
NEAR = 4.0     # an end this close to another path was meant to meet it

def tidy(segs):
    """segs: the rows of every footway and street. Returns (ids of footways to leave out, joining lines)."""
    par, anchored, length = {}, set(), collections.Counter()
    def find(k):
        while par.setdefault(k, k) != k:
            par[k] = par[par[k]]; k = par[k]
        return k
    feet = [s for s in segs if s["subtype"] == "road" and s["class"] in FOOT and s["g"].geom_type == "LineString"]
    use = collections.Counter()
    for s in segs:
        if s["subtype"] != "road": continue
        ids = [c["connector_id"] for c in s["connectors"] or []] or [s["id"]]
        for c in ids: use[c] += 1
        for c in ids[1:]:
            a, b = find(ids[0]), find(c)
            if a != b: par[a] = b
    for s in segs:
        if s["subtype"] != "road": continue
        k = find(((s["connectors"] or [{}])[0]).get("connector_id") or s["id"])
        if s["class"] in FOOT: length[k] += s["g"].length
        else: anchored.add(k)
    comp = {s["id"]: find(((s["connectors"] or [{}])[0]).get("connector_id") or s["id"]) for s in feet}
    # loose ends that nearly meet something
    lines = [s["g"] for s in feet]
    tree = STRtree(lines) if lines else None
    links = []
    for n, s in enumerate(feet):
        for c in s["connectors"] or []:
            if c["at"] not in (0, 1) or use[c["connector_id"]] > 1: continue
            p = Point(s["g"].coords[0 if c["at"] == 0 else -1])
            near = [(lines[j].distance(p), j) for j in tree.query(p.buffer(NEAR), predicate="intersects") if j != n]
            if not near: continue
            d, j = min(near)
            if d < 0.3 or d > NEAR: continue
            links.append(LineString([p, lines[j].interpolate(lines[j].project(p))]))
            a, b = find(comp[s["id"]]), find(comp[feet[j]["id"]])
            if a != b:
                par[a] = b
                length[b] += length.pop(a, 0)
                if a in anchored: anchored.add(b)
    drop = set()
    for s in feet:
        k = find(comp[s["id"]])
        if k not in anchored and length[k] < WALK: drop.add(s["id"])
    return drop, links
