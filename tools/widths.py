"""Road widths: the surveyed curbs where they go with the road (curbs.py), else the road class, narrowed where that is
too wide for the gap between facades: an alley or service way as a whole, a street in stretches. Never below one lane
each way."""
import math
import shapely
from shapely.strtree import STRtree
from common import rows, table, polys
from roads import WIDTH, CLS, oneway, pieces
import curbs as curbs_

BIN = 20.0       # streets are measured in stretches of this length
RUN = 40.0       # and no stretch of one width is shorter than this
OVER = -0.5      # a centre line this far inside a footprint runs under or through it: that does not narrow a road
NOT_WALLS = ("roof", "shelter", "bridge_structure")

def usual(s):
    """The width the road class gives."""
    c = s["class"]
    return WIDTH[c] * (0.8 if oneway(s) and c in ("primary", "secondary", "tertiary") else 1)

def floor(s):
    """The narrowest it may be made: a lane each way, or the one lane of a one-way street or an alley."""
    c = s["class"]
    if c == "service": return 3.0
    if c in ("motorway", "trunk"): return 7.0
    return 3.8 if oneway(s) else 6.0

def scan(d):
    """One region's cache directory: {segment id: {bin: nearest facade, metres from the centre line}}."""
    segs = [s for s in rows(table(f"{d}/seg.parquet")) if s["subtype"] == "road" and s["class"] in WIDTH and s["g"].geom_type == "LineString" and s["g"].length >= 0.5]
    walls = [p for b in rows(table(f"{d}/building.parquet")) if not b["is_underground"] and b["class"] not in NOT_WALLS
             for p in polys(b["g"]) if p.area >= 14]
    out = {}
    if not segs or not walls: return out
    tree = STRtree(walls)
    cores = shapely.buffer(walls, OVER, quad_segs=1)
    lines = [s["g"].simplify(0.3) for s in segs]
    half = [usual(s) / 2 for s in segs]
    I, J = tree.query(lines, predicate="dwithin", distance=max(half))
    for i, j in zip(I.tolist(), J.tolist()):
        p, g = lines[i], walls[j]
        d_ = p.distance(g)
        if d_ >= half[i] or p.intersects(cores[j]): continue
        near = g.intersection(p.buffer(half[i], cap_style="flat"))
        if near.is_empty or near.area < 0.3: continue
        ss = [p.project(shapely.Point(v)) for v in shapely.get_coordinates(near)]
        bins = out.setdefault(segs[i]["id"], {})
        for k in range(int(min(ss) // BIN), int(max(ss) // BIN) + 1):
            bins[k] = min(bins.get(k, 99.0), d_)
    return out

def merge(found):
    """The regions' scans as one (a building near a long road is seen by the region it stands in)."""
    all_ = {}
    for f in found:
        for k, bins in f.items():
            a = all_.setdefault(k, {})
            for i, d in bins.items(): a[i] = min(a.get(i, 99.0), d)
    return all_

def surveyed(s, bins):
    """(segment's curb width, pavement half width, {bin: curb width}) from curbs.py's samples, or None."""
    every = [v for b in bins.values() for v in b]
    ws = sorted(w for w, _ in every if w is not None)
    if len(ws) < max(1, 0.5 * len(every)): return None   # the curbs do not go with this road
    mid = lambda v: v[len(v) // 2]
    lo, hi = floor(s), max(24.0, 2.2 * usual(s))
    if not lo - 1 <= mid(ws) <= hi: return None
    fit = lambda w: min(hi, max(lo, math.floor(w * 2 + 0.5) / 2))
    out = fit(mid(ws))
    per = {}
    for k, b in bins.items():
        v = sorted(w for w, _ in b if w is not None)
        if len(v) >= max(1, 0.5 * len(b)) and abs(mid(v) - out) > 1.6: per[k] = fit(mid(v))   # it does widen or narrow here
    edges = sorted(o for _, o in every if o is not None)
    pave = mid(edges) if len(edges) >= 0.3 * len(ws) else out / 2 + 0.3   # no sidewalk surveyed: a bare kerb
    return out, round(max(pave, out / 2 + 0.3), 1), per

def runs(s, bins, curb=None):
    """[(from, to, width, pavement half width or None)] in fractions of the segment, or None where nothing is measured
    and the road keeps its usual width."""
    w0, lo = usual(s), floor(s)
    fit = lambda d: min(w0, max(lo, math.floor((2 * d - 0.1) * 2) / 2))
    m = surveyed(s, curb) if curb else None
    if s["class"] == "service":   # one width for the whole way: stretches would only add corners
        w = fit(min(bins.values())) if bins else w0
        return [(0.0, 1.0, w, None)] if w < w0 - 0.05 else None
    base, pave = (m[0], m[1]) if m else (w0, None)
    L = s["g"].simplify(0.3).length
    n = max(1, round(L / BIN))
    ws = [base] * n
    if m:   # surveyed: the curbs say
        for k, w in m[2].items(): ws[min(n - 1, int(k * BIN / L * n))] = w
    else:   # not surveyed: fitted to the facades
        for k, d in (bins or {}).items():
            i = min(n - 1, int(k * BIN / L * n))
            ws[i] = min(ws[i], fit(d))
    for i in range(1, n - 1):   # one odd stretch between two alike is not worth two more corners
        if ws[i - 1] == ws[i + 1]: ws[i] = ws[i - 1]
    out = []
    for i, w in enumerate(ws):
        a, b = i / n, (i + 1) / n
        if out and out[-1][2] == w: out[-1][1] = b
        else: out.append([a, b, w])
    while len(out) > 1:   # short runs join a neighbour, at the narrower width
        i = min(range(len(out)), key=lambda i: out[i][1] - out[i][0])
        if (out[i][1] - out[i][0]) * L >= RUN - 0.1: break
        j = i - 1 if i and (i == len(out) - 1 or abs(out[i - 1][2] - out[i][2]) <= abs(out[i + 1][2] - out[i][2])) else i + 1
        a, b = sorted((i, j))
        out[a:b + 1] = [[out[a][0], out[b][1], min(out[a][2], out[b][2])]]
    if not m and all(r[2] >= w0 - 0.05 for r in out): return None
    return [(a, b, w, pave if pave is None else round(max(pave, w / 2 + 0.3), 1)) for a, b, w in out]

def build(segs, found, curbs=()):
    """{segment id: runs} for the ones that are not simply their class width."""
    bins, curb = merge(found), curbs_.merge(curbs)
    out = {}
    for s in segs:
        if s["id"] in bins or s["id"] in curb:
            r = runs(s, bins.get(s["id"]), curb.get(s["id"]))
            if r: out[s["id"]] = r
    return out

def parts(s, fitted, extra=()):
    """roads.pieces() with each part's width and pavement half width: (a, b, level, line, width, pave or None)."""
    r = fitted.get(s["id"])
    w0 = usual(s)
    cut = set(extra) | {x for a, b, *_ in r or [] for x in (a, b)}
    for a, b, lv, p in pieces(s, cut):
        t = (a + b) / 2
        w, pave = next(((w, pv) for c, d, w, pv in r if c <= t <= d), (w0, None)) if r else (w0, None)
        yield a, b, lv, p, w, pave
