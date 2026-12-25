"""tools/exits.json: where a ramp leaves a motorway or trunk road, and what the sign there should say.
Usage: python tools/exits.py <data_dir>     needs d_seg.parquet with its "destinations" column (tools/fetch.py)

One entry per branch: {x, z (the gore), dx, dz (travel on the main road), edge: [x, z] (the ramp's first node past the
gore), side: 1 right | -1 left, route: ["I 55 South"], to: ["St Louis"], street: ["Damen Ave"]}. No exit numbers: the
data has none."""
import collections, json, math, os, re, sys
from shapely import ops
from shapely.geometry import LineString
from common import *
from roads import SUFFIX

BIG = ("motorway", "trunk")
WAY = set(SUFFIX) | set(SUFFIX.values()) | {"Way", "Tollway", "Freeway", "Bypass", "Skyway"}


def clean(v):
    """A label as street names are written, or "" if it is no use on a sign."""
    v = re.sub(r"\s*\([^)]*\)", "", v or "").split(";")[0].strip(" .-")
    w = v.split()
    if not w or not any(c.isalpha() for c in v): return ""
    if w[0] == "Saint": w[0] = "St"
    if len(w) > 2 and w[0] in ("North", "South", "East", "West") and any(x in WAY for x in w[1:]): w[0] = w[0][0]
    for i in range(len(w) - 1, 0, -1):
        if w[i] in SUFFIX: w[i] = SUFFIX[w[i]]; break
    v = " ".join(w)
    return v if len(v) <= 26 else ""


def is_street(v): return any(x in WAY for x in v.split()[1:])


def along(line, d):
    p = line.interpolate(min(d, line.length))
    return p.x, p.y


def unit(a, b):
    l = math.hypot(b[0] - a[0], b[1] - a[1]) or 1
    return (b[0] - a[0]) / l, (b[1] - a[1]) / l


def main(D):
    segs = [r for r in rows(table(f"{D}/d_seg.parquet", columns="id class subclass subtype connectors destinations geometry".split()))
            if r["subtype"] == "road" and r["g"].geom_type == "LineString"]
    by = {r["id"]: r for r in segs}
    at = collections.defaultdict(list)   # connector -> (segment, its place along the segment 0..1)
    for r in segs:
        for c in r["connectors"] or []: at[c["connector_id"]].append((r, c["at"]))
    signs = collections.defaultdict(list)   # (gore connector, target segment) -> destination records
    for r in segs:
        for d in r["destinations"] or []:
            if d["to_segment_id"] != d.get("from_connector_id"): signs[d["from_connector_id"], d["to_segment_id"]].append(d)

    def onward(r, t):
        """The line that leaves place t of r in its direction of travel (motorways and ramps are drawn that way)."""
        if t > 0.999: return None
        g = r["g"]
        return ops.substring(g, t * g.length, g.length)

    out, stat = [], collections.Counter()
    for c in sorted({c for c, _ in signs}):
        here = at.get(c, [])
        coming = [(r, t) for r, t in here if t > 0.001 and r["class"] in BIG and r["subclass"] != "link"]
        if not coming: continue
        main_, t = coming[0]
        g = main_["g"]
        end = t * g.length
        gore = along(g, end)
        d = unit(along(g, max(0, end - 25)), gore) if end > 1 else unit(gore, along(g, 25))
        leaving = [(r, onward(r, u)) for r, u in here if r["class"] in BIG and onward(r, u) is not None]
        branches = [(r, l) for r, l in leaving if (c, r["id"]) in signs]
        ramps = [b for b in branches if b[0]["subclass"] == "link"]
        through = [(r, l) for r, l in leaving if r["subclass"] != "link"]
        split = [b for b in branches if b[0]["subclass"] != "link"]
        if len(through) < 2: split = []   # one road going on is not a split
        for r, line in ramps + split:
            route, to, street = [], [], []
            for rec in signs[c, r["id"]]:
                for lab in rec["labels"] or []:
                    v = clean(lab["value"])
                    if not v: continue
                    into = route if lab["type"] in ("route_ref", "toward_route_ref") else street if lab["type"] == "street" or is_street(v) else to
                    if v not in route + to + street: into.append(v)
            # "I 90" says nothing beside "I 90 West"
            route = [v for v in route if not any(o.startswith(v + " ") for o in route)][:2]
            street = street[:2]
            to = to[:2 - len(street)]
            if not (route or to or street): stat["no readable label"] += 1; continue
            others = [l for q, l in through if q["id"] != r["id"]]
            for reach in (60, 150, 300):
                p = along(line, reach)
                q = along(others[0], reach) if others else (gore[0] + d[0] * reach, gore[1] + d[1] * reach)
                off = (p[0] - q[0]) * -d[1] + (p[1] - q[1]) * d[0]   # right of (dx, dz) is (-dz, dx)
                if abs(off) > 3: break
            after = [k["at"] for k in r["connectors"] if (k["connector_id"] != c) and k["at"] > next(u for q, u in here if q["id"] == r["id"]) + 1e-6]
            node = along(r["g"], min(after, default=1.0) * r["g"].length)
            e = dict(x=round(gore[0], 1), z=round(gore[1], 1), dx=round(d[0], 3), dz=round(d[1], 3), edge=[round(node[0], 1), round(node[1], 1)],
                     side=1 if off > 0 else -1, route=route, to=to, street=street)
            twin = next((o for o in out if math.hypot(o["x"] - e["x"], o["z"] - e["z"]) < 30 and o["side"] == e["side"]
                         and (o["route"], o["to"], o["street"]) == (route, to, street)), None)
            if twin: stat["duplicates merged"] += 1; continue
            out.append(e)
            stat["right" if off > 0 else "left"] += 1
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "exits.json")
    with open(path, "w") as f: f.write("[\n" + ",\n".join(json.dumps(e, separators=(",", ":")) for e in out) + "\n]\n")
    print(len(out), "exit signs", dict(stat), os.path.getsize(path) // 1000, "KB")


if __name__ == "__main__": main(sys.argv[1])
