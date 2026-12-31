"""Highway crossings that tools/levels.py could not separate (both roads raised to one height): move one road only.
  python3 tools/separate.py crossings.json [--write]
crossings.json: [[x, z, [upper edge's two ends], [lower edge's two ends]], ...]. The lower road is brought down under
the upper one, or else the upper one is lifted over it, at GRADE; a change that would take the other road with it (they
join nearby) or spoil the room at any other crossing is not made. The toll plaza and roundabout of levels.PLAZAS stay
one surface. Run after road_apply.py and before lanes_bake.py; running it again changes nothing."""
import glob, heapq, json, math, os, sys, collections
import numpy as np
import dips, levels

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STEP, GRADE, ROOM, CLEAR = 4.0, 0.068, 4.9, 4.3

def main():
    city = f"{ROOT}/public/city"
    regions, verts, adj, node, edges = [], [], [], {}, []
    def vert(y):
        verts.append(y); adj.append([]); return len(verts) - 1
    for path in sorted(glob.glob(f"{city}/r_*.json")):
        rx, rz = map(int, os.path.basename(path)[2:-5].split("_"))
        R = dips.Region(city, ((rx + 0.5) * 2048, (rz + 0.5) * 2048))
        regions.append(R)
        prof = R.profiles()
        for k, e in enumerate(R.edges):
            pts = np.array(e["pts"], float)
            cum = np.concatenate(([0], np.cumsum(np.hypot(*np.diff(pts, axis=0).T))))
            L = float(cum[-1])
            s0, h0 = zip(*prof[k]) if k in prof else ((0, L), (0, 0))
            n = max(1, math.ceil(L / STEP))
            s = np.linspace(0, L, n + 1)
            ids = []
            for i, v in enumerate(s):
                y = float(np.interp(v, s0, h0))
                if i in (0, n):
                    p = (round(pts[0 if i == 0 else -1][0]), round(pts[0 if i == 0 else -1][1]))
                    if p not in node: node[p] = vert(y)
                    ids.append(node[p])
                else: ids.append(vert(y))
            for i in range(n):
                a, b = ids[i], ids[i + 1]
                adj[a].append((b, L / n)); adj[b].append((a, L / n))
            edges.append(dict(R=R, k=k, pts=pts, cum=cum, s=s, ids=ids, cls=e["cls"], len=L))

    def near(e, x, z):
        best = None
        for i in range(len(e["pts"]) - 1):
            a, b = e["pts"][i], e["pts"][i + 1]; d = b - a; l = float(np.hypot(*d)) or 1
            u = max(0.0, min(l, float(((x, z) - a) @ d) / l))
            q = a + d * u / l
            got = (math.hypot(q[0] - x, q[1] - z), float(e["cum"][i]) + u)
            if best is None or got < best: best = got
        return best
    def around(e, s):
        m = max(0, min(len(e["s"]) - 2, int(np.searchsorted(e["s"], s, "right")) - 1))
        return e["ids"][m], e["ids"][m + 1]
    def height(e, s, y): return float(np.interp(s, e["s"], [y[i] for i in e["ids"]]))

    # every plan crossing of two edges that do not meet there: their room must not get worse
    cells = collections.defaultdict(list)
    for i, e in enumerate(edges):
        for k in range(len(e["pts"]) - 1):
            a, b = e["pts"][k], e["pts"][k + 1]
            for cx in range(int(min(a[0], b[0]) // 64), int(max(a[0], b[0]) // 64) + 1):
                for cz in range(int(min(a[1], b[1]) // 64), int(max(a[1], b[1]) // 64) + 1): cells[cx, cz].append((i, k))
    cross = {}
    for l in cells.values():
        for n, (i, k) in enumerate(l):
            for j, m in l[n + 1:]:
                if i == j or set((edges[i]["ids"][0], edges[i]["ids"][-1])) & set((edges[j]["ids"][0], edges[j]["ids"][-1])): continue
                a, b, c, d = edges[i]["pts"][k], edges[i]["pts"][k + 1], edges[j]["pts"][m], edges[j]["pts"][m + 1]
                r, s = b - a, d - c
                den = r[0] * s[1] - r[1] * s[0]
                if abs(den) < 1e-6: continue
                t = ((c - a)[0] * s[1] - (c - a)[1] * s[0]) / den; u = ((c - a)[0] * r[1] - (c - a)[1] * r[0]) / den
                if 0 <= t <= 1 and 0 <= u <= 1:
                    cross[i, k, j, m] = (i, float(edges[i]["cum"][k] + t * np.hypot(*r)), j, float(edges[j]["cum"][m] + u * np.hypot(*s)))
    cross = list(cross.values())
    by_vert = collections.defaultdict(list)
    for c, (i, si, j, sj) in enumerate(cross):
        for v in (*around(edges[i], si), *around(edges[j], sj)): by_vert[v].append(c)

    def room(y, c):
        i, si, j, sj = cross[c]
        return abs(height(edges[i], si, y) - height(edges[j], sj, y))
    def cone(start, target, y, down):
        """Vertices moved so that none is above (down) or below (up) target +- GRADE * distance from start."""
        new, seen = {}, set()
        heap = [(0.0, v) for v in start]
        heapq.heapify(heap)
        while heap:
            d, v = heapq.heappop(heap)
            if v in seen: continue
            seen.add(v)
            lim = target + GRADE * d if down else target - GRADE * d
            if (y[v] <= lim + 0.05) if down else (y[v] >= lim - 0.05): continue
            new[v] = lim
            if len(new) > 2500: return None
            for w, l in adj[v]:
                if w not in seen: heapq.heappush(heap, (d + l, w))
        return new

    def find(ends):
        a, b = (round(ends[0]), round(ends[1])), (round(ends[2]), round(ends[3]))
        for i, e in enumerate(edges):
            if {e["ids"][0], e["ids"][-1]} == {node.get(a), node.get(b)}: return i

    y = list(verts)
    wanted = json.load(open(sys.argv[1]))
    done, left, changed = [], collections.Counter(), set()
    for x, z, up, low in wanted:
        if any(math.hypot(x - px, z - pz) < r for px, pz, r in levels.PLAZAS): left["a plaza: one surface"] += 1; continue
        u, l = find(up), find(low)
        if u is None or l is None: left["road not found"] += 1; continue
        su, sl = near(edges[u], x, z)[1], near(edges[l], x, z)[1]
        hu, hl = height(edges[u], su, y), height(edges[l], sl, y)
        if hu - hl >= CLEAR: left["already apart"] += 1; continue
        ok = False
        for down in (True, False):
            moving, other = (l, u) if down else (u, l)
            sm = sl if down else su
            target = hu - ROOM if down else hl + ROOM
            if down: target = max(target, 0.0)
            if (hu - target if down else target - hl) < CLEAR: continue
            new = cone(around(edges[moving], sm), target, y, down)
            if new is None: continue
            if set(around(edges[other], su if down else sl)) & set(new): continue   # they join nearby
            trial = list(y)
            for v, h in new.items(): trial[v] = h
            worse = False
            for c in {c for v in new for c in by_vert[v]}:
                was, now = room(y, c), room(trial, c)
                i, si, j, sj = cross[c]
                flipped = (height(edges[i], si, y) - height(edges[j], sj, y)) * (height(edges[i], si, trial) - height(edges[j], sj, trial)) < 0 and was > 1.5
                if flipped or (now < CLEAR and now < was - 0.2 and was > 1.5): worse = True; break
            if worse or height(edges[u], su, trial) - height(edges[l], sl, trial) < CLEAR: continue
            y = trial
            changed |= set(new)
            done.append((round(x), round(z), "lower brought down" if down else "upper lifted", round(hu - hl, 1), len(new)))
            ok = True
            break
        if not ok: left["no single road can move"] += 1
    for d in done: print(" ", d)
    print("separated", len(done), "left", dict(left))
    if "--write" not in sys.argv or not changed: return
    dirty = collections.defaultdict(dict)
    for e in edges:
        if changed & set(e["ids"]):
            prof = [(float(v), y[i]) for v, i in zip(e["s"], e["ids"])]
            out = [prof[0]]   # drop the samples a straight line already says
            for a, b in zip(prof[1:], prof[2:]):
                t = (a[0] - out[-1][0]) / ((b[0] - out[-1][0]) or 1)
                if abs(out[-1][1] + (b[1] - out[-1][1]) * t - a[1]) > 0.02: out.append(a)
            out.append(prof[-1])
            dirty[id(e["R"])][e["k"]] = out
    for R in regions:
        if id(R) not in dirty: continue
        heights = R.profiles()
        for k, p in dirty[id(R)].items():
            if all(abs(h) < 0.02 for _, h in p): heights.pop(k, None)
            else: heights[k] = p
        R.write(R.height_words(heights))
    print("regions written", len(dirty))

if __name__ == "__main__": main()
