"""Corrections to the roads of the built map, written to tools/road_fixes.json and applied by tools/road_fixes.mjs.
  node tools/dump_roads.mjs roads.json       (of the map before the fixes)
  python3 tools/road_fixes.py roads.json centerlines.json d_seg.parquet
(centerlines.json: see tools/audit_oneway.py.) One-way changes:
  part   the source data's one-way rule covers only part of a segment (roads.oneway() dropped those)
  flip   the block runs head-on into the next block of its own street, and the city's centre line agrees with that one
  gap    two-way here, one-way in the city, and the adjoining block of the street is one-way the same way in both
  city   a side or residential street the source leaves two-way, or runs against the city, takes the city's direction
         (not where that would put it head-on with its own street)
Nothing may cut a street off. What is left as it was: see tools/audit_oneway.py --list.
  both   one-way here, two-way in the city, and head-on into the next block of its own street: made two-way
  width  a main street pinched to under 9.5 m between stretches of 13 m or more (the survey measured a median island
         or a refuge, not the roadway) takes the narrower neighbour's width: an estimate from the street either side"""
import sys, json, math, collections, os
import audit_oneway as A

PINCH, WIDE, RUN = 9.5, 13.0, 220.0
HERE = os.path.dirname(os.path.abspath(__file__))

def length(p): return sum(math.dist(p[i:i + 2], p[i + 2:i + 4]) for i in range(0, len(p) - 2, 2))
def node(p, end): return (round(p[0 if end == 0 else -2] * 10), round(p[1 if end == 0 else -1] * 10))
def away(p, end):   # unit vector from the node at this end into the road
    a, b = (p[0:2], p[2:4]) if end == 0 else (p[-2:], p[-4:-2])
    l = math.dist(a, b) or 1
    return ((b[0] - a[0]) / l, (b[1] - a[1]) / l)

def ends(edges):
    at = collections.defaultdict(list)
    for i, e in enumerate(edges):
        at[node(e["p"], 0)].append((i, 0)); at[node(e["p"], 1)].append((i, 1))
    return at

def onward(edges, at, i, end):
    """The same street carrying on straight at this end: (edge, its end at the node), the straightest."""
    e, best = edges[i], None
    u = away(e["p"], end)
    for j, je in at[node(e["p"], end)]:
        if j == i or edges[j]["name"] != e["name"]: continue
        v = away(edges[j]["p"], je)
        d = u[0] * v[0] + u[1] * v[1]
        if d < -0.8 and (best is None or d < best[0]): best = (d, j, je)
    return best and best[1:]

def into(e, end): return (e["o"] and end == 1)   # traffic on e arrives at the node at this end

def main_net(edges):
    """The junctions from which the rest of the city's streets can be reached and got back from (the largest strongly
    connected part of the directed graph), and which part every other junction is in."""
    g, r = collections.defaultdict(list), collections.defaultdict(list)
    for e in edges:
        a, b = node(e["p"], 0), node(e["p"], 1)
        g[a].append(b); r[b].append(a)
        if not e["o"]: g[b].append(a); r[a].append(b)
    seen, order = set(), []
    for s in list(g) + list(r):
        if s in seen: continue
        seen.add(s); st = [(s, iter(g.get(s, ())))]
        while st:
            v, it = st[-1]
            for w in it:
                if w not in seen: seen.add(w); st.append((w, iter(g.get(w, ())))); break
            else: st.pop(); order.append(v)
    seen, best = set(), set()
    for s in reversed(order):
        if s in seen: continue
        seen.add(s); st, part = [s], set()
        while st:
            v = st.pop(); part.add(v)
            for w in r.get(v, ()):
                if w not in seen: seen.add(w); st.append(w)
        if len(part) > len(best): best = part
    return best

def verdicts(edges, grid):
    two = A.paired(edges)
    out = {}
    for i, e in enumerate(edges):
        if not e["name"] or e["cls"] == 0: continue
        v, _ = A.judge(e, grid)
        if v in ("only_game", "opposite") and i in two: v = "divided"
        out[i] = v
    return out

def city_way(e, grid):
    """The city's one direction along this block, relative to the block's own points: 1, -1, or 0 (two-way or unclear)."""
    flows = collections.Counter()
    for x, z, tx, tz in A.samples(e["p"])[0]:
        near = [(math.hypot(x - ax - ux * u, z - az - uz * u), flow * (1 if tx * ux + tz * uz > 0 else -1))
                for ax, az, ux, uz, l, flow, nm, _ in grid.get((int(x) // A.CELL, int(z) // A.CELL), ())
                if nm == A.key(e["name"]) and abs(tx * ux + tz * uz) >= 0.9
                for u in (max(0.0, min(l, (x - ax) * ux + (z - az) * uz)),)]
        near = [n for n in near if n[0] < 22]
        if near: flows[min(near)[1]] += 1
    return next(iter(flows)) if len(flows) == 1 else 0

def head_on(edges, at, i):
    """This one-way block and the next block of its street both run into, or both out of, the junction they share."""
    for end in (0, 1):
        n = onward(edges, at, i, end)
        if n and edges[n[0]]["o"] and into(edges[n[0]], n[1]) == into(edges[i], end): return True
    return False

def flip(e): e["p"] = [c for k in range(len(e["p"]) - 2, -1, -2) for c in e["p"][k:k + 2]]

def partial(edges, segfile):
    """The part-length one-way rules of the source, onto the two-way roads that lie along them."""
    import shapely
    from shapely.strtree import STRtree
    from common import table, rows
    import roads
    found = []
    for s in rows(table(segfile, columns="id subtype class access_restrictions geometry".split())):
        if s["subtype"] != "road" or s["class"] not in roads.CLS or roads.oneway(s): continue
        for r in s["access_restrictions"] or []:
            w = r.get("when") or {}
            if r["access_type"] == "denied" and w.get("heading") and not w.get("mode") and r.get("between"):
                found.append((s["g"], r["between"], 1 if w["heading"] == "backward" else -1))
    tree = STRtree([f[0] for f in found])
    out, short = {}, 0
    for i, e in enumerate(edges):
        if e["o"]: continue
        pts, _ = A.samples(e["p"], 8.0)
        votes = collections.Counter()
        for x, z, tx, tz in pts:
            p = shapely.Point(x, z)
            here = set()
            for k in tree.query(p, predicate="dwithin", distance=1.5).tolist():
                g, (a, b), ow = found[k]
                t = g.project(p, normalized=True)
                if not a - 1e-6 <= t <= b + 1e-6: continue
                q, r = g.interpolate(max(0, t * g.length - 2)), g.interpolate(min(g.length, t * g.length + 2))
                cos = (tx * (r.x - q.x) + tz * (r.y - q.y)) / (math.hypot(r.x - q.x, r.y - q.y) or 1)
                if abs(cos) > 0.9: here.add(ow if cos > 0 else -ow)
            if len(here) == 1: votes[here.pop()] += 1
        if not votes: continue
        way, n = votes.most_common(1)[0]
        if n >= 0.8 * len(pts): out[i] = way
        else: short += 1
    return out, short, len(found)

def main():
    dump, centre, segfile = sys.argv[1:4]
    edges = json.load(open(dump))["edges"]
    grid = A.city(centre)
    orig = [(e["r"], list(e["p"]), e["o"], e["w"]) for e in edges]
    why = {}

    part, short, rules = partial(edges, segfile)
    for i, way in part.items():
        if way < 0: flip(edges[i])
        edges[i]["o"] = 1; why[i] = "part"
    print(f"part-length rules in the source: {rules}; roads made one-way: {len(part)}; partly covered and left: {short}")

    at = ends(edges)
    V = verdicts(edges, grid)
    seeds = []
    for i, e in enumerate(edges):
        if V.get(i) != "opposite": continue
        for end in (0, 1):
            n = onward(edges, at, i, end)
            if not n: continue
            j, je = n
            if edges[j]["o"] and into(edges[j], je) == into(e, end) and V.get(j) == "agree": seeds.append(i); break
    turned = set()
    while seeds:   # and the blocks of the same wrong run beyond it
        i = seeds.pop()
        if i in turned: continue
        turned.add(i)
        for end in (0, 1):
            n = onward(edges, at, i, end)
            if n and edges[n[0]]["o"] and V.get(n[0]) == "opposite" and into(edges[n[0]], n[1]) != into(edges[i], end): seeds.append(n[0])
    for i in turned: flip(edges[i]); why[i] = "flip"
    print("blocks turned round:", len(turned))

    at = ends(edges)
    filled = 0
    while True:
        V = verdicts(edges, grid)
        more = []
        for i, e in enumerate(edges):
            if V.get(i) != "only_city" or e["o"] or e["cls"] < 5: continue
            way = city_way(e, grid)
            if not way: continue
            ok = bad = False
            for end in (0, 1):
                n = onward(edges, at, i, end)
                if not n or not edges[n[0]]["o"]: continue
                arrives = (end == 1) if way > 0 else (end == 0)   # would this block's traffic arrive at this node
                if into(edges[n[0]], n[1]) == arrives: bad = True
                elif V.get(n[0]) == "agree": ok = True
            if ok and not bad: more.append((i, way))
        if not more: break
        for i, way in more:
            if way < 0: flip(edges[i])
            edges[i]["o"] = 1; why[i] = "gap"
        filled += len(more)
    print("gaps filled:", filled)

    at = ends(edges)
    V = verdicts(edges, grid)
    open_ = []
    for i, e in enumerate(edges):
        if V.get(i) != "only_game": continue
        for end in (0, 1):
            n = onward(edges, at, i, end)
            if n and edges[n[0]]["o"] and into(edges[n[0]], n[1]) == into(e, end) and V.get(n[0]) == "agree": open_.append(i); break
    for i in open_: edges[i]["o"] = 0; why[i] = "both"
    print("head-on blocks made two-way:", len(open_))

    # where the source says nothing, or runs the wrong way, the city's own direction (side and residential streets)
    at = ends(edges)
    V = verdicts(edges, grid)
    taken = {}
    for i, e in enumerate(edges):
        if e["cls"] < 4 or i in why or V.get(i) not in ("only_city", "opposite") or (V[i] == "only_city" and e["o"]): continue
        way = city_way(e, grid)
        if way: taken[i] = (way, list(e["p"]), e["o"])
    for i, (way, p, o) in taken.items():
        if way < 0: flip(edges[i])
        edges[i]["o"] = 1; why[i] = "city"
    at = ends(edges)
    while True:   # a block left head-on with its own street goes back to how it was
        bad = [i for i in taken if why.get(i) == "city" and head_on(edges, at, i)]
        if not bad: break
        for i in bad:
            edges[i]["p"], edges[i]["o"] = list(taken[i][1]), taken[i][2]; del why[i]
        at = ends(edges)
    print("blocks given the city's direction:", sum(1 for k in why.values() if k == "city"), "of", len(taken))

    at = ends(edges)
    narrow = lambda j: not edges[j]["o"] and edges[j]["w"] < WIDE
    wider = {}
    for i, e in enumerate(edges):
        if e["o"] or not e["name"] or not 2 <= e["cls"] <= 4 or e["w"] >= PINCH: continue
        total, sides = length(e["p"]), []
        for end in (0, 1):
            cur, ce, seen = i, end, 0
            while seen < 8:
                n = onward(edges, at, cur, ce)
                if not n: break
                j, je = n
                if not narrow(j):
                    if not edges[j]["o"]: sides.append(edges[j]["w"])
                    break
                total += length(edges[j]["p"]); cur, ce = j, 1 - je; seen += 1
        if len(sides) == 2 and total <= RUN: wider[i] = min(sides)
    for i, w in wider.items():
        edges[i]["w"] = w; why.setdefault(i, "width")
    print("pinched blocks widened:", len(wider))

    # no correction may leave traffic somewhere it cannot drive back from: withdraw those that would
    before = main_net([dict(p=p, o=o) for _, p, o, _ in orig])
    withdrawn = collections.Counter()
    while True:
        lost = before - main_net(edges)
        if not lost: break
        near = [i for i, k in why.items() if k != "width" and (node(edges[i]["p"], 0) in lost or node(edges[i]["p"], 1) in lost)]
        if not near: break
        for i in near:
            r, p, o, w = orig[i]
            edges[i]["p"], edges[i]["o"] = list(p), o
            withdrawn[why.pop(i)] += 1
    print("withdrawn (they would have cut streets off):", dict(withdrawn), "junctions still cut off:", len(before - main_net(edges)))

    fixes = []
    for i, k in sorted(why.items()):
        r, p, o, w = orig[i]
        e = edges[i]
        if e["p"][:2] == p[:2] and e["o"] == o and e["w"] == w: continue
        fixes.append(dict(r=r, at=[p[0], p[1], p[-2], p[-1]], why=k, name=e["name"], reverse=int(e["p"][:2] != p[:2]), oneway=e["o"], w=e["w"], was=[o, w]))
    ends_of = lambda x: (tuple(x["r"]), frozenset((tuple(x["at"][:2]), tuple(x["at"][2:]))))
    kept = {ends_of(x): x for x in (json.load(open(f"{HERE}/road_fixes.json")) if os.path.exists(f"{HERE}/road_fixes.json") else [])}
    for x in fixes:
        old = kept.get(ends_of(x))
        if old: x.update(at=old["at"], was=old["was"], reverse=old["reverse"] ^ x["reverse"])
        if old and old["why"] == "width": x["why"] = "width"   # road_apply widens the asphalt for these
        kept[ends_of(x)] = x
    fixes = list(kept.values())
    with open(f"{HERE}/road_fixes.json", "w") as f:
        f.write("[\n" + ",\n".join(json.dumps(x, separators=(",", ":")) for x in fixes) + "\n]\n")
    print(len(fixes), "fixes,", len({tuple(x["r"]) for x in fixes}), "regions, by kind", dict(collections.Counter(x["why"] for x in fixes)))

if __name__ == "__main__": main()
