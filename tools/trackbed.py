"""The trains' way through the region files, after a city build (tools/kimball.mjs comes after it too).

    python3 tools/trackbed.py clear          cuts every box and building out of the space the trains ride in
    node tools/audit_track.mjs --json=F      finds where nothing carries the rails
    python3 tools/trackbed.py bed F          puts a deck, or an earth bank below 4 m, under them
"""
import json, math, os, subprocess, sys, collections
import shapely
from shapely.geometry import Polygon, LineString, Point, box
from shapely.strtree import STRtree
from common import *
import levels

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
CITY = os.path.join(ROOT, 'public', 'city')
HALF, LO, HI = 1.5, 0.35, 3.65
HOUSE = 2.5
DECK, BANK = 0x5B4636, 0x6E6858
stat = collections.Counter()


def corridors():
    """[(polygon, lowest rail, highest rail)] along every line out of the tunnels, in pieces of nearly one height."""
    js = "import('%s/src/cta.js').then((m) => process.stdout.write(JSON.stringify(m.LINES)))" % os.path.abspath(ROOT)
    out, seen = [], set()
    for L in json.loads(subprocess.check_output(['node', '-e', js])):
        p, s, run = L['pts'], 0.0, []
        def flush():
            if len(run) > 1:
                line = LineString([(x, z) for x, z, _ in run])
                key = tuple(sorted([(round(run[0][0]), round(run[0][1])), (round(run[-1][0]), round(run[-1][1]))])) + (round(line.length), round(run[0][2]))
                if key not in seen:
                    seen.add(key)
                    out.append((line.buffer(HALF, cap_style='flat', join_style='mitre', mitre_limit=2), min(q[2] for q in run), max(q[2] for q in run)))
            del run[:-1]
        for i in range(len(p) // 2 - 1):
            ax, az, bx, bz = p[2 * i:2 * i + 4]
            l = math.hypot(bx - ax, bz - az)
            n = max(1, math.ceil(l / 2))
            for k in range(n + 1):
                t = k / n
                at, y = s + l * t, L['y'][i] + (L['y'][i + 1] - L['y'][i]) * t
                q = (ax + (bx - ax) * t, az + (bz - az) * t, y)
                if y < -0.2 or any(a - 1 <= at <= b + 1 for a, b in L['tunnel']):
                    flush(); run.clear(); continue
                if run and math.hypot(q[0] - run[-1][0], q[1] - run[-1][1]) < 0.05: continue
                run.append(q)
                if len(run) > 1 and (max(r[2] for r in run) - min(r[2] for r in run) > 0.15 or math.hypot(run[0][0] - q[0], run[0][1] - q[1]) > 24): flush()
            s += l
        flush(); run.clear()
    return out


def rings(g):
    for q in polys(shapely.make_valid(g)):
        for u in unholed(q):
            if u.area >= 0.3: yield list(shapely.geometry.polygon.orient(u, 1).exterior.coords)[:-1]


def rewrite(todo):
    """todo(rx, rz, tile, cell, records) -> the tile's new [(head, [points in metres])] or None to leave it."""
    for f in sorted(os.listdir(CITY)):
        if not f.startswith('r_'): continue
        rx, rz = map(int, f[2:-5].split('_'))
        s, meta = levels.read_words(f'{CITY}/{f}')
        tiles, nodes, edges, _, _ = levels.walk(s)
        ox, oz = rx * REGION, rz * REGION
        roads = [(LineString(q / 10 + (ox, oz)), w / 2) for a, b, c, o, w, q in edges if len(q) > 1]
        tree = STRtree([g for g, _ in roads]) if roads else None
        def street(g, margin=0.45):
            js = tree.query(g.buffer(30), predicate='intersects') if tree else []
            return shapely.union_all([roads[j][0].buffer(roads[j][1] + margin, quad_segs=2) for j in js]) if len(js) else Polygon()
        swaps = []
        for t, tile in enumerate(tiles):
            cell = box(ox + t % 4 * TILE, oz + t // 4 * TILE, ox + (t % 4 + 1) * TILE, oz + (t // 4 + 1) * TILE)
            (a, b), records = tile['buildings']
            new = todo(cell, records, ox, oz, street)
            if new is None: continue
            W, count = Writer(10, ox, oz), 0
            for head, pts in new:
                ring = []
                for c in pts:
                    v = W.q(c)
                    if not ring or v != ring[-1]: ring.append(v)
                if len(ring) > 3 and ring[0] == ring[-1]: ring.pop()
                if len(ring) < 3: continue
                W.put(*(int(v) for v in head)); W.path(ring); count += 1
            swaps.append((a, b, [count] + W.out))
        if not swaps: continue
        words, out, at = s.view('<u2'), [], 0
        for a, b, w in swaps:
            out += [words[at:a], (np.array(w, np.int64) & 0xFFFF).astype('<u2')]; at = b
        out.append(words[at:])
        save(f'{CITY}/{f}', np.concatenate(out).astype('<u2').tobytes(), meta)
        stat['files'] += 1


def kimball(records, ox, oz):
    """The island platform of Kimball (tools/kimball.mjs): no rail along track 2, the bench seats in the middle."""
    out, changed = [], False
    for head, q in records:
        pts = q / 10 + (ox, oz)
        x, z = pts.mean(axis=0)
        lo, hi, col = int(head[0]) / 10, int(head[1]) / 10, (int(head[3]) & 0xFFFF) << 8 | (int(head[4]) & 0xFFFF) >> 8
        if -7232 < x < -7210 and -8800 < z < -8650 and not int(head[4]) & 255:
            if lo == 2.0 and hi == 2.4: changed = True; continue
            if col == 0x8E9496 and lo == 1.3:
                shift = -7227.9 + (z + 8797.07) * 0.0236 + 2.95 - x
                if abs(shift) > 0.06: pts, changed = pts + (shift, 0), True
        out.append((head, pts))
    return out, changed


def clear():
    C = corridors()
    tree = STRtree([c[0] for c in C])
    def todo(cell, records, ox, oz, street):
        records, changed = kimball(records, ox, oz)
        new = []
        for head, pts in records:
            lo, hi, apex = int(head[0]) / 10, int(head[1]) / 10, int(head[2]) / 10
            style = int(head[4]) & 255
            colour = (int(head[3]) & 0xFFFF) << 8 | (int(head[4]) & 0xFFFF) >> 8
            if not style and colour in (0x87776A, 0xD4D8DA) and lo >= 7 and hi - lo <= 0.45:
                new.append((head, pts)); continue   # a station's walkway across a track and its rail: the only way over
            hit, house = [], style == 6
            if len(pts) >= 3:
                g = shapely.make_valid(Polygon(pts))
                near = tree.query(g, predicate='dwithin', distance=HOUSE) if house else tree.query(g, predicate='intersects')
                # a house's porch, deck and fence stand behind it, outside its footprint
                hit = [(C[j][0].buffer(HOUSE, join_style='mitre') if house else C[j][0], C[j][1], C[j][2]) for j in near if lo < C[j][2] + HI and max(hi, apex) > C[j][1] + LO]
                if hit and g.intersection(shapely.union_all([c[0] for c in hit])).area < 0.05: hit = []
            if not hit:
                new.append((head, pts)); continue
            changed = True; stat['cut'] += 1
            structure = style == 0
            if style in (6, 7):
                # a house or a shed is modelled from its whole outline: cut, it is a plain building (style 1) with no yard
                head = tuple(head[:4]) + ((int(head[4]) & ~255) | 1,)
                if house: hit = [(C[j][0], C[j][1], C[j][2]) for j in tree.query(g, predicate='intersects') if lo < C[j][2] + HI and max(hi, apex) > C[j][1] + LO]
            way = shapely.union_all([c[0] for c in hit]) if hit else Polygon()
            rest = g.difference(way)
            for ring in rings(rest): new.append((head, ring))
            # what was under the rails stays as their deck, what was high enough spans them
            for height, part in grouped(g, hit):
                low, high = height
                under = math.floor((low - 0.02) * 10) / 10
                if structure and under - lo >= 0.1:
                    for ring in rings(part): new.append(((head[0], round(under * 10), 0, head[3], head[4]), ring))
                over = math.ceil((high + HI + 0.05) * 10) / 10
                if hi - over >= (0.15 if structure else 2):
                    for ring in rings(part): new.append(((round(over * 10),) + tuple(head[1:]), ring))
        return new if changed else None
    def grouped(g, hit):
        by = collections.defaultdict(list)
        for poly, a, b in hit: by[math.floor(a * 5) / 5, math.ceil(b * 5) / 5].append(poly)
        done = Polygon()
        for h in sorted(by):   # the lowest first, where two levels cross the same spot
            part = g.intersection(shapely.union_all(by[h])).difference(done)
            done = done.union(part)
            yield h, part
    rewrite(todo)


def bed(path):
    pts = json.load(open(path))
    pieces = []
    for x, z, y, dx, dz in pts:
        pieces.append((LineString([(x - dx * 0.55, z - dz * 0.55), (x + dx * 0.55, z + dz * 0.55)]).buffer(HALF, cap_style='flat'), y))
    by = collections.defaultdict(list)
    for poly, y in pieces: by[math.floor((y - 0.01) * 10) / 10].append(poly)
    beds = []
    for top, ps in by.items():
        for p in polys(shapely.union_all(ps).buffer(0.05, join_style='mitre').simplify(0.1)): beds.append((top, p))
    tree = STRtree([p for _, p in beds])
    def todo(cell, records, ox, oz, street):
        add = []
        for j in tree.query(cell):
            top, p = beds[j]
            part = p.intersection(cell)
            if part.area < 0.3: continue
            bank = top < 4
            lo, col = (0, BANK) if bank else (top - 0.5, DECK)
            slabs = [(lo, part)]
            if bank:
                # over a carriageway no earth: a thin slab once the rails are well up, nothing where they cross it low
                road = street(part, -0.3)
                slabs = [(0, part.difference(road))] + ([(top - 0.3, part.intersection(road))] if top >= 1.5 else [])
            for lo, g in slabs:
                for ring in rings(g):
                    add.append(((round(lo * 10), round(top * 10), 0, col >> 8, (col & 255) << 8), ring))
        if not add: return None
        stat['beds'] += len(add)
        return [(head, q / 10 + (ox, oz)) for head, q in records] + add
    rewrite(todo)


if __name__ == '__main__':
    clear() if sys.argv[1] == 'clear' else bed(sys.argv[2])
    print(dict(stat))
