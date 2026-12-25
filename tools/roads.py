"""Road and rail rules, and the one graph for the whole city (built in one go, then split by region)."""
import collections, math
import shapely
from shapely import ops
from shapely.geometry import LineString, Point
from shapely.strtree import STRtree
from common import lines, REGION, DT

WIDTH = dict(motorway=11, trunk=13, primary=16, secondary=14, tertiary=12, residential=9, unclassified=9,
             living_street=7, service=4.6)
CLS = ["motorway", "trunk", "primary", "secondary", "tertiary", "residential", "unclassified", "living_street"]
UNDERPASS = 300   # metres
# main streets the data puts below ground where they only pass under railway viaducts at street level (the Kennedy in
# Hubbard's Cave among them): downtown, or too long together for the rule in pieces(), and the street would end there
UNDER_VIADUCTS = ("Kennedy Expressway", "West Washington Street", "West 51st Street", "South Damen Avenue", "South Clark Street")
FOOT = ("footway", "path", "cycleway", "pedestrian")
SUFFIX = dict(Street="St", Avenue="Ave", Drive="Dr", Boulevard="Blvd", Place="Pl", Court="Ct", Road="Rd", Parkway="Pkwy",
              Lane="Ln", Terrace="Ter", Plaza="Plz", Expressway="Expy", Highway="Hwy")

def rule(rs, t, key):
    v = None
    for r in rs or []:
        b = r.get("between")
        if not b or b[0] <= t <= b[1]: v = r[key] if v is None or key != "values" else v + r[key]
    return v
def cuts(s, extra=()):
    c = {0.0, 1.0, *extra}
    for k in ("road_flags", "rail_flags", "level_rules"):
        for r in s.get(k) or []:
            if r.get("between"): c |= {min(1, max(0, v)) for v in r["between"] if v is not None}
    c = sorted(c)
    return [(a, b) for a, b in zip(c, c[1:]) if b - a > 1e-6]
def oneway(s):
    f = b = False
    for r in s["access_restrictions"] or []:
        w = r.get("when") or {}
        if r["access_type"] == "denied" and w.get("heading") and not w.get("mode") and not r.get("between"):
            f |= w["heading"] == "forward"; b |= w["heading"] == "backward"
    return 1 if b and not f else -1 if f and not b else 0
def street(s):   # "North Michigan Avenue" -> "N Michigan Ave"; ramps and the lower levels get no name
    n = (s["names"] or {}).get("primary") or ""
    if not n or s["subclass"] == "link" or "Lower" in n or "Ramp" in n: return ""
    w = n.replace("Upper ", "").split()
    if len(w) > 2 and w[0] in ("North", "South", "East", "West"): w[0] = w[0][0]
    for i in range(len(w) - 1, 0, -1):
        if w[i] in SUFFIX: w[i] = SUFFIX[w[i]]; break
    return " ".join(w)

def pieces(s, extra=()):
    """The surface parts of one segment (no tunnels), cut where a rule changes: (a, b, level, line)."""
    g = s["g"]
    if g.geom_type != "LineString" or g.length < 0.5: return
    parts = [(a, b, "is_tunnel" in (rule(s.get("road_flags") or s.get("rail_flags"), (a + b) / 2, "values") or []),
              rule(s.get("level_rules"), (a + b) / 2, "value") or 0) for a, b in cuts(s, extra)]
    # a street's short dip under a railway or through a building is drawn on the ground like the rest of it, or the street
    # would stop there; long tunnels, and everything underground downtown (where streets lie over one another), are left out
    under = sum(b - a for a, b, tunnel, lv in parts if tunnel or lv < 0) * g.length
    short = s.get("subtype") == "road" and s.get("class") in CLS and s.get("class") != "unclassified" and under < UNDERPASS and not g.intersects(shapely.box(*DT)) and "Lower" not in ((s.get("names") or {}).get("primary") or "")
    main = s.get("subtype") == "road" and s.get("class") in CLS[:4]
    for a, b, tunnel, lv in parts:
        # a main road tagged as a tunnel but not below ground runs through or under a building (the Eisenhower under the
        # Old Post Office): it is drawn, or the road would end there. On the expressway that stretch is part of the deck
        if tunnel and lv == 0 and main and not short: lv = 1 if s["class"] == "motorway" else 0
        elif (tunnel or lv < 0) and main and not short and s.get("subclass") != "link" and (s.get("names") or {}).get("primary") in UNDER_VIADUCTS: lv = 0
        elif (tunnel or lv < 0) and not short: continue
        p = ops.substring(g, a, b, normalized=True)
        if p.geom_type == "LineString": yield a, b, lv, p

def rails(segs):
    """(elevated, at grade) track lines."""
    elev, grade = [], []
    for s in segs:
        if s["subtype"] != "rail" or s["class"] not in ("subway", "standard_gauge"): continue
        for a, b, lv, p in pieces(s):
            (elev if s["class"] == "subway" and lv > 0 else grade).append(p)
    return elev, grade


def graph(segs, signals, narrowed={}, longest=800):
    """Returns nodes [(x, z, signal)] and edges [(a, b, cls, oneway, width, pts, name)], positions on the 0.1 m grid."""
    import widths
    drive = [s for s in segs if s["subtype"] == "road" and s["class"] in CLS]
    use = collections.Counter(c["connector_id"] for s in drive for c in s["connectors"])
    P = lambda p: (round(p[0] * 10), round(p[1] * 10))
    raw = []
    for s in drive:
        c = s["class"]
        con = {k["at"]: k["connector_id"] for k in s["connectors"] if use[k["connector_id"]] > 1 or k["at"] in (0, 1)}
        ow, name = oneway(s), street(s)
        ends = {k["at"]: k["connector_id"] for k in s["connectors"]}
        for a, b, lv, p, w, _ in widths.parts(s, narrowed, con):
            keys = [ends.get(at) or con.get(at) or f"{s['id']}@{at:.6f}" for at in (a, b)]
            q = list(p.simplify(0.4).coords)
            if ow == -1: q.reverse(); keys.reverse()
            raw.append((keys[0], keys[1], CLS.index(c), abs(ow), w, q, name))
    # one position per connector; nodes closer than a metre apart along an edge become one
    at = {}
    for a, b, *_, q, _n in raw: at.setdefault(a, P(q[0])); at.setdefault(b, P(q[-1]))
    par = {}
    def find(k):
        while par.get(k, k) != k:
            par[k] = par.get(par[k], par[k]); k = par[k]
        return k
    def merge(a, b):
        a, b = find(a), find(b)
        if a != b: par[max(a, b)] = min(a, b)
    for k, p in at.items(): merge(p, p)
    for a, b, c, o, w, q, _ in raw:
        if LineString(q).length <= 1: merge(at[a], at[b])
    nodes, ids, edges = [], {}, []
    def node(p):
        p = find(p)
        if p not in ids: ids[p] = len(nodes); nodes.append(p)
        return ids[p]
    for a, b, c, o, w, q, name in raw:
        l = LineString(q)
        if l.length <= 1: continue
        n = max(1, math.ceil(l.length / longest))   # keeps every edge near its midpoint's region (int16 range)
        for i in range(n):
            h = ops.substring(l, i / n, (i + 1) / n, normalized=True) if n > 1 else l
            pts = [P(v) for v in h.coords]
            na = node(at[a] if i == 0 else pts[0]); nb = node(at[b] if i == n - 1 else pts[-1])
            pts[0], pts[-1] = nodes[na], nodes[nb]
            pts = [v for j, v in enumerate(pts) if j == 0 or v != pts[j - 1]]
            if len(pts) > 1: edges.append((na, nb, c, o, w, pts, name))
    deg = collections.Counter(k for e in edges for k in e[:2])
    sig = STRtree(signals) if signals else None
    out = [(x, z, int(sig is not None and deg[i] > 2 and len(sig.query(Point(x / 10, z / 10).buffer(22), predicate="intersects")) > 0))
           for i, (x, z) in enumerate(nodes)]
    return out, edges

def mid_region(pts):   # region holding the middle of a quantised line
    l = LineString(pts); p = l.interpolate(l.length / 2)
    return (int(p.x // (REGION * 10)), int(p.y // (REGION * 10)))

def components(n, edges):
    par = list(range(n))
    def find(i):
        while par[i] != i: par[i] = par[par[i]]; i = par[i]
        return i
    for e in edges:
        a, b = find(e[0]), find(e[1])
        if a != b: par[a] = b
    c = collections.Counter(find(i) for i in range(n))
    return [v for _, v in c.most_common()]
