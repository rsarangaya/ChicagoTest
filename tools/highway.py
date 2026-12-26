"""tools/highway.json: what stands on the expressways besides the exit signs, as places asked for; tools/highway_place.mjs
finds the spot. Usage: python tools/highway.py <data_dir>   needs d_seg.parquet with "routes", "speed_limits" and
"destinations" (tools/fetch.py).

One entry per sign: {k: kind, x, z, dx, dz (the way its readers travel), ...}. Route numbers and names come from the
data; where it has none there is no sign. The signed direction follows each road's way across Chicago."""
import collections, json, math, os, re, sys
from shapely import ops
from common import *

# the shields: interstates, and US 41 where it is Lake Shore Drive
I = ("90", "94", "55", "290", "57", "190", "490", "294", "88")
NS = ("55", "57", "41", "490", "294")
ORDER = ("90", "94", "55", "57", "190", "290", "294", "490", "88", "41")


def routes(r):
    name = (r["names"] or {}).get("primary") or ""
    out = []
    for q in r["routes"] or []:
        if q["network"] == "US:I" and q["ref"] in I: out.append(q["ref"])
        if q["network"] == "US:US" and q["ref"] == "41" and "Lake Shore" in name: out.append("41")
    return tuple(sorted(set(out), key=ORDER.index))


def direction(rt, dx, dz):
    if rt[0] in NS: return "NORTH" if dz < 0 else "SOUTH"
    # the Kennedy goes "west" to the north west, the Dan Ryan and the Skyway "east" to the south and south east
    return "WEST" if -0.6 * dx - 0.8 * dz > 0 else "EAST"


def title(name):
    """The name a sign gives an expressway."""
    for key, out in (("Kennedy Express", "Kennedy Expressway"), ("Kennedy", "Kennedy Expressway"), ("Dan Ryan", "Dan Ryan Expressway"),
                     ("Eisenhower", "Eisenhower Expressway"), ("Stevenson", "Stevenson Expressway"), ("Edens", "Edens Expressway"),
                     ("Bishop Ford", "Bishop Ford Freeway"), ("Lake Shore", "Lake Shore Drive"), ("Skyway", "Chicago Skyway")):
        if key in name: return out
    return ""


def control(rt, way, z, x):
    """The town a guide sign names (those the city's own signs use)."""
    a = rt[0]
    if a in ("90", "94") and way == "WEST": return "Wisconsin" if "90" in rt and "94" in rt else "O'Hare" if a == "90" else "Milwaukee"
    if a in ("90", "94") and way == "EAST": return "Indiana" if z > -1000 else "Chicago"
    if a == "55": return "St Louis" if way == "SOUTH" else "Chicago"
    if a == "57": return "Memphis" if way == "SOUTH" else "Chicago"
    if a == "290": return ("Iowa" if x > -15000 else "West Suburbs") if way == "WEST" else "Chicago"
    if a == "190": return "O'Hare" if way == "WEST" else "Chicago"
    return ""


def unit(a, b):
    l = math.hypot(b[0] - a[0], b[1] - a[1]) or 1
    return (b[0] - a[0]) / l, (b[1] - a[1]) / l


def pt(g, d):
    p = g.interpolate(max(0, min(g.length, d)))
    return p.x, p.y


def heading(g, d, span=60):
    return unit(pt(g, d - span), pt(g, d + span))


def main(D):
    all_ = [r for r in rows(table(f"{D}/d_seg.parquet", columns="id names class subclass subtype connectors destinations routes speed_limits geometry".split()))
            if r["subtype"] == "road" and r["g"].geom_type == "LineString"]
    big = [r for r in all_ if r["class"] == "motorway" or (r["class"] == "trunk" and routes(r))]
    streets = set()   # connectors of roads one gets onto a ramp from
    for r in all_:
        if r["class"] not in ("motorway",) and r["class"] not in ("footway", "path", "cycleway", "pedestrian", "steps"):
            if r["class"] != "trunk" or not routes(r):
                for c in r["connectors"] or []: streets.add(c["connector_id"])
    # the pieces of every big road between its connectors, in the direction of travel
    out_of, into = collections.defaultdict(list), collections.defaultdict(list)
    pieces = []
    for r in big:
        cs = sorted(r["connectors"] or [], key=lambda c: c["at"])
        for a, b in zip(cs, cs[1:]):
            if b["at"] - a["at"] < 1e-6: continue
            g = ops.substring(r["g"], a["at"] * r["g"].length, b["at"] * r["g"].length)
            if g.length < 0.5: continue
            p = dict(r=r, g=g, a=a["connector_id"], b=b["connector_id"], link=r["subclass"] == "link", rt=routes(r),
                     name=(r["names"] or {}).get("primary") or "", len=g.length)
            pieces.append(p); out_of[p["a"]].append(p); into[p["b"]].append(p)

    def leads_to(p, seen=None, depth=0):
        """The first mainline pieces reached from a ramp."""
        seen = set() if seen is None else seen
        if not p["link"] and p["rt"]: return [p]
        if depth > 40 or id(p) in seen: return []
        seen.add(id(p))
        return [q for n in out_of[p["b"]] for q in leads_to(n, seen, depth + 1)]

    def onward(p, d):
        """(piece, place on it) d metres further along the road's own way."""
        while d > p["len"]:
            d -= p["len"]
            nxt = [q for q in out_of[p["b"]] if q["link"] == p["link"]]
            if not nxt: return None
            h = unit(pt(p["g"], p["len"] - 10), pt(p["g"], p["len"]))
            p = max(nxt, key=lambda q: sum(a * b for a, b in zip(h, unit(pt(q["g"], 0), pt(q["g"], 10)))))
        return p, d

    def back(p, d):
        """d metres before the end of p, staying on the road."""
        while d > p["len"]:
            d -= p["len"]
            prv = [q for q in into[p["a"]] if q["link"] == p["link"]]
            if not prv: return p, 0
            h = unit(pt(p["g"], 0), pt(p["g"], 10))
            p = max(prv, key=lambda q: sum(a * b for a, b in zip(h, unit(pt(q["g"], q["len"] - 10), pt(q["g"], q["len"])))))
        return p, p["len"] - d

    out = []

    def put(k, p, d, rev=False, **more):
        x, z = pt(p["g"], d)
        dx, dz = heading(p["g"], d, 15)
        if rev: dx, dz = -dx, -dz
        out.append(dict(k=k, x=round(x, 1), z=round(z, 1), dx=round(dx, 3), dz=round(dz, 3), **more))

    def apart(k, x, z, dx, dz, r, key=None):
        return all(o["k"] != k or (key is not None and o.get("key") != key) or math.hypot(o["x"] - x, o["z"] - z) > r
                   or o["dx"] * dx + o["dz"] * dz < 0.3 for o in out)

    def way(p, d):
        return direction(p["rt"], *heading(p["g"], d, 250))

    mains = sorted((p for p in pieces if not p["link"] and p["rt"]), key=lambda p: p["g"].coords[0])

    def every(step, first, k, r, make):
        """One sign about every step metres of mainline, none within r of its like."""
        for p in mains:
            d = first
            while d < p["len"]:
                x, z = pt(p["g"], d)
                dx, dz = heading(p["g"], d, 15)
                m = make(p, d)
                if m and apart(k, x, z, dx, dz, r, m.get("key")): put(k, p, d, **m)
                d += step

    def marker(p, d):
        w = way(p, d)
        return dict(rt=list(p["rt"]), dir=w, key=f"{p['rt']}{w}")

    # after each on-ramp
    for p in mains:
        if any(q["link"] for q in into[p["a"]]):
            at = onward(p, 220)
            if not at or not at[0]["rt"]: continue
            q, d = at
            x, z = pt(q["g"], d)
            m = marker(q, d)
            if apart("marker", x, z, *heading(q["g"], d, 15), 700, m["key"]): put("marker", q, d, **m)
    every(400, 390, "marker", 1500, marker)

    # names
    every(400, 200, "name", 3200, lambda p, d: title(p["name"]) and dict(text=title(p["name"]), key=title(p["name"])))

    # speed limits, where the data has one
    def speed(p, d):
        for s in p["r"]["speed_limits"] or []:
            v = s.get("max_speed") or {}
            if v.get("unit") == "mph" and v.get("value") in (30, 35, 40, 45, 50, 55): return dict(v=v["value"], key=None)
    every(400, 100, "speed", 1600, speed)

    stat = collections.Counter()
    # guide signs before the splits
    splits = []
    for p in mains:
        nxt = out_of[p["b"]]
        if len(nxt) < 2: continue
        h = unit(pt(p["g"], p["len"] - 20), pt(p["g"], p["len"]))
        branches = []
        for q in nxt:
            to = leads_to(q)
            labels = [l["value"] for d in q["r"]["destinations"] or [] for l in d["labels"] or []]
            ax, az = pt(q["g"], 0)
            ohio = q["link"] and any(l.startswith("Ohio") for l in labels) and -3500 < ax < -500 and -2500 < az < 800   # Ohio St itself
            rt = to[0]["rt"] if to else ()
            ahead = unit(pt(q["g"], 0), pt(q["g"], min(q["len"], 120)))
            side = h[0] * ahead[1] - h[1] * ahead[0]     # > 0: to the right of travel (x east, z south)
            w = None
            if to:
                t = to[0]
                w = direction(rt, *heading(t["g"], min(t["len"], 300), 250))
            branches.append(dict(q=q, rt=rt, way=w, ohio=ohio, side=side, link=q["link"], to=to))
        through = [b for b in branches if not b["link"]]
        keep = []
        own = (p["rt"], way(p, max(0, p["len"] - 100)))
        for b in branches:
            if b["ohio"]: keep.append(dict(rt=[], way=None, text="Ohio St", side=b["side"], q=b["q"]))
            elif b["rt"] and (b["rt"], b["way"]) != own and set(b["rt"]) != set(p["rt"]):
                keep.append(dict(rt=list(b["rt"]), way=b["way"], text=control(b["rt"], b["way"], pt(p["g"], p["len"])[1], pt(p["g"], p["len"])[0]), side=b["side"], q=b["q"]))
        if not keep: continue
        ex = keep[0]
        # what goes straight on: the other main road at a fork, else the road itself
        others = [b for b in through if b["rt"] and b["q"] is not ex["q"]]
        same = [b for b in branches if b["rt"] == p["rt"] and b["q"] is not ex["q"]]
        if not others and not same: continue
        on = max(others or same, key=lambda b: len(set(b["rt"]) & set(p["rt"])))
        if ex["rt"] and set(ex["rt"]) <= set(on["rt"]): continue   # express and local lanes of the same road
        x, z = pt(p["g"], p["len"])
        w = on["way"] if on["rt"] != p["rt"] else own[1]
        splits.append(dict(p=p, through=dict(rt=list(on["rt"]), way=w, text=control(on["rt"], w, z, x)),
                           exit=dict(rt=ex["rt"], way=ex["way"], text=ex["text"]), right=ex["side"] > on["side"]))
    for s in splits:
        for ahead in (350,):
            q, d = back(s["p"], ahead)
            x, z = pt(q["g"], d)
            dx, dz = heading(q["g"], d, 15)
            if not apart("guide", x, z, dx, dz, 320): stat["guide: too close to another"] += 1; continue
            put("guide", q, d, through=s["through"], exit=s["exit"], right=s["right"])

    # entrances from the street, and the wrong way up an exit
    for p in pieces:
        if not p["link"]: continue
        if p["a"] in streets and not into[p["a"]]:
            to = leads_to(p)
            if not to: stat["entrance: ramp leads to no numbered road"] += 1; continue
            t = to[0]
            w = direction(t["rt"], *heading(t["g"], min(t["len"], 300), 250))
            d = min(p["len"], 14)
            x, z = pt(p["g"], d)
            if apart("entrance", x, z, *heading(p["g"], d, 8), 80): put("entrance", p, d, rt=list(t["rt"]), dir=w, text=title(t["name"]))
        if p["b"] in streets and not out_of[p["b"]] and into[p["a"]]:
            d = max(0, p["len"] - 14)
            x, z = pt(p["g"], d)
            dx, dz = heading(p["g"], d, 8)
            if apart("wrong", x, z, -dx, -dz, 50): put("wrong", p, d, rev=True)
        elif p["b"] in streets and not out_of[p["b"]]:
            q, d = back(p, 14)
            x, z = pt(q["g"], d)
            dx, dz = heading(q["g"], d, 8)
            if apart("wrong", x, z, -dx, -dz, 50): put("wrong", q, d, rev=True)

    # merging traffic, on the main road before the ramp joins
    for p in mains:
        if any(q["link"] for q in into[p["b"]]) and any(not q["link"] for q in into[p["b"]]):
            q, d = back(p, 130)
            x, z = pt(q["g"], d)
            if apart("merge", x, z, *heading(q["g"], d, 15), 500): put("merge", q, d)

    # ramps that turn hard: the speed to take them at, from the radius
    for p in pieces:
        if not p["link"] or p["len"] < 60: continue
        turn, at_, radius = 0, None, 1e9
        for d in range(20, int(p["len"]) - 19, 10):
            a, b = heading(p["g"], d - 10, 10), heading(p["g"], d + 10, 10)
            t = math.acos(max(-1, min(1, a[0] * b[0] + a[1] * b[1])))
            if t > 0.25:
                if at_ is None: at_ = d
                turn += t / 2; radius = min(radius, 20 / t)
        if at_ is None or turn < 1.0 or radius > 70: continue
        q, d = back(p, p["len"] - max(0, at_ - 50))
        x, z = pt(q["g"], d)
        dx, dz = heading(q["g"], d, 10)
        if not apart("curve", x, z, dx, dz, 150): continue
        cross = heading(p["g"], at_ - 10, 10), heading(p["g"], min(p["len"], at_ + 40), 10)
        right = cross[0][0] * cross[1][1] - cross[0][1] * cross[1][0] > 0
        put("curve", q, d, v=20 if radius < 35 else 25 if radius < 55 else 30, right=right)

    # the Kennedy's reversible lanes
    for p in pieces:
        if re.search("Revers", p["name"]) and not p["link"]:
            d = min(p["len"], 40)
            x, z = pt(p["g"], d)
            if apart("express", x, z, *heading(p["g"], d, 15), 900): put("express", p, d)

    # a few boards with travel times: minutes at an easy 40 mph to where the road goes
    ENDS = {("Kennedy Expressway", "WEST"): ("O'HARE", (-22000, -10500)), ("Kennedy Expressway", "EAST"): ("THE LOOP", (-700, 700)),
            ("Dan Ryan Expressway", "WEST"): ("THE LOOP", (-700, 700)), ("Dan Ryan Expressway", "EAST"): ("95TH ST", (400, 18500)),
            ("Eisenhower Expressway", "WEST"): ("MANNHEIM RD", (-21000, 2000)), ("Eisenhower Expressway", "EAST"): ("THE LOOP", (-700, 700)),
            ("Stevenson Expressway", "SOUTH"): ("CICERO AVE", (-10000, 9000)), ("Edens Expressway", "WEST"): ("OLD ORCHARD", (-11000, -19000))}
    for (name, w), (where, end) in ENDS.items():
        cand = [p for p in mains if title(p["name"]) == name and p["len"] > 120 and way(p, p["len"] / 2) == w]
        cand = [p for p in cand if 3000 < math.dist(pt(p["g"], p["len"] / 2), end) < 14000]
        if not cand: stat[f"board: none for {name} {w}"] += 1; continue
        p = min(cand, key=lambda p: abs(math.dist(pt(p["g"], p["len"] / 2), end) - 7000))
        mins = round(math.dist(pt(p["g"], p["len"] / 2), end) * 1.15 / 17.9 / 60)
        put("board", p, p["len"] / 2, where=where, mins=mins)

    for o in out: o.pop("key", None)
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "highway.json")
    with open(path, "w") as f: f.write("[\n" + ",\n".join(json.dumps(e, separators=(",", ":")) for e in out) + "\n]\n")
    stat.update(o["k"] for o in out)
    print(len(out), "asked for", dict(stat), os.path.getsize(path) // 1000, "KB")
    # how the direction rule agrees with what the data writes on its own ramps
    same = other = 0
    for p in mains:
        for d in (x for r in [p["r"]] for x in r["destinations"] or []):
            for l in d["labels"] or []:
                m = re.match(r"I (\d+)(?: Toll)? (North|South|East|West)", l["value"])
                if m and m.group(1) in p["rt"]:
                    want = m.group(2).upper()
                    w = way(p, p["len"] / 2)
                    same += w == want; other += w != want
    print("direction rule against the data's own labels:", same, "agree,", other, "differ")


if __name__ == "__main__": main(sys.argv[1])
