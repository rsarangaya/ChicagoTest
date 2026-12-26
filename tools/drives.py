"""Service roads, which are drawn on the ground but are not in the road graph. Short dead-end stubs that lead to nothing
are taken up, and drives through parks are paved in the colour of the park paths. Runs after tools/dips.py; running it
again would widen it a little, so it runs once, on the converter's output.

    python3 tools/drives.py <data_dir> [--city public/city] [--report file.json]"""
import os, sys, json, math, collections
import numpy as np, shapely, pyarrow.compute as pc
from shapely import ops
from shapely.geometry import LineString, Point, Polygon, box
from shapely.strtree import STRtree
from common import *
from downtown import DT
from roads import WIDTH
import levels, dips

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
KERBED, KERB = [(-871, -5594), (-846, -5572)], 0.45
STUB, PARK = 25.0, ('park', 'garden', 'nature_reserve', 'protected_landscape_seascape', 'golf_course', 'cemetery', 'zoo')


def game_parks(city):
    """The park, wood and golf course polygons the region files carry after the parking lots."""
    out = []
    for f in sorted(os.listdir(city)):
        if not f.startswith('r_'): continue
        rx, rz = map(int, f[2:-5].split('_'))
        s, _ = levels.read_words(f'{city}/{f}')
        u = s.view('<u2'); end = levels.walk(s)
        i = end[0][-1]['trees'][0][1]
        def n():
            nonlocal i; v = int(u[i]); i += 1; return v
        def ring():
            nonlocal i
            c = n(); a = np.cumsum(s[i:i + 2 * c].reshape(c, 2).astype(np.int64), 0); i += 2 * c; return a
        nn = n(); i += 3 * nn
        for _ in range(n()): i += 5; ring()
        ring()
        for _ in range(n()): ring()
        for _ in range(n()):
            for _ in range(n()): ring()
        for _ in range(n()): i += 3; ring()
        for zone in (False, True):
            for _ in range(16):
                for _ in range(n()):
                    kind = n(); rings = [ring() / 10 + (rx * REGION, rz * REGION) for _ in range(n())]
                    if zone and kind in (2, 4, 5): out.append(shapely.make_valid(shapely.Polygon(rings[0], rings[1:])))
    return out


def roads_drawn(D):
    """Every road the converter draws, service roads and streets alike."""
    t = table(f'{D}/d_seg.parquet', columns='class subclass subtype names geometry'.split(), extra=pc.field('subtype') == 'road')
    return [s for s in rows(t) if s['class'] in WIDTH and s['g'].geom_type == 'LineString' and s['g'].length > 0.5]


def is_drawn(s):   # driveways and aisles are drawn downtown only; elsewhere they are still ways in
    return not (s['subclass'] in ('driveway', 'parking_aisle') and not s['g'].intersects(box(*DT)))


def name_of(s): return (s['names'] or {}).get('primary')


def joints(segs):
    """(i, end of i, j, end of j) where one way goes on from one piece into the next: the two that leave a point in
    line (within 35 degrees), each the other's straightest."""
    at = collections.defaultdict(list)
    for i, s in enumerate(segs):
        if not is_drawn(s): continue
        c = np.array(s['g'].coords)
        for k, p, q in ((0, c[0], c[1]), (-1, c[-1], c[-2])):
            d = (q - p) / (np.linalg.norm(q - p) or 1)
            at[tuple(np.round(p, 0))].append((i, k, d))
    out = []
    for here in at.values():
        best = {}
        for a, (i, k, d) in enumerate(here):
            got = [(float(d @ e), b) for b, (j, _, e) in enumerate(here) if j != i]
            if got and min(got)[0] < -math.cos(math.radians(35)): best[a] = min(got)[1]
        out += [(*here[a][:2], *here[b][:2]) for a, b in best.items() if best.get(b) == a and a < b]
    return out


def ground(city):
    """Trees of the asphalt and paving polygons of all regions."""
    out = ([], [])
    for f in sorted(os.listdir(city)):
        if not f.startswith('r_'): continue
        rx, rz = map(int, f[2:-5].split('_'))
        for tile in levels.walk(levels.read_words(f'{city}/{f}')[0])[0]:
            for layer in (0, 1):
                out[layer].extend(shapely.make_valid(Polygon(r[0] / 10 + (rx * REGION, rz * REGION), [q / 10 + (rx * REGION, rz * REGION) for q in r[1:]]))
                                  for r in tile['layers'][layer][2])
    return [STRtree(g) for g in out]


def mismatched(city, segs):
    """Joints in line with a service road whose ground differs 4 m to either side: ([mere joints], [at junctions]), each
    ((i, surface), (j, surface)) with 0 asphalt and 1 paving; and how many joints of each kind there are."""
    trees = ground(city)
    _, edges = levels.load(city)
    graph = [LineString(e.pts) for e in edges]; graph_t = STRtree(graph)
    def surface(p):
        # on a street's own width the asphalt is the street's, not the drive's
        if any(graph[j].distance(p) < edges[j].w / 2 + 0.2 for j in graph_t.query(p, predicate='dwithin', distance=15)): return None
        for layer in (0, 1):
            if len(trees[layer].query(p, predicate='intersects')): return layer
    meet = collections.Counter(tuple(np.round(s['g'].coords[k], 0)) for s in segs if is_drawn(s) for k in (0, -1))
    count, bad = [0, 0], [[], []]
    for i, ki, j, kj in joints(segs):
        if 'service' not in (segs[i]['class'], segs[j]['class']): continue
        got = []
        for s, k in ((i, ki), (j, kj)):
            g = segs[s]['g']; d = min(4.0, g.length * 0.7)
            got.append(surface(g.interpolate(d if k == 0 else g.length - d)))
        if None in got: continue
        at = int(meet[tuple(np.round(segs[i]['g'].coords[ki], 0))] > 2)
        count[at] += 1
        if got[0] != got[1]: bad[at].append(((i, got[0]), (j, got[1])))
    return bad[0], bad[1], count


def lay(city, work):
    """[(shape, layer)]: moves the ground under each shape. 1 or 2 (or None: what lies round it) takes it off the asphalt
    into paving or grass, 0 puts paving back on the asphalt, 'kerb' lays paving over grass."""
    by_region = collections.defaultdict(list)
    for a, layer in work:
        x0, z0, x1, z1 = a.bounds
        for rx in range(int(x0 // REGION), int(x1 // REGION) + 1):
            for rz in range(int(z0 // REGION), int(z1 // REGION) + 1):
                if os.path.exists(f'{city}/r_{rx}_{rz}.json'): by_region[rx, rz].append((a, layer))
    done = collections.Counter()
    for (rx, rz), todo in sorted(by_region.items()):
        R = dips.Region(city, ((rx + 0.5) * REGION, (rz + 0.5) * REGION))
        for tn, tile in enumerate(R.tiles):
            x, z = R.origin + (tn % 4 * TILE, tn // 4 * TILE)
            cell = box(x, z, x + TILE, z + TILE)
            here = [(a.intersection(cell), layer) for a, layer in todo if a.intersects(cell)]
            if not here: continue
            asphalt = shapely.union_all([shapely.make_valid(shapely.Polygon(r[0] / 10 + R.origin, [q / 10 + R.origin for q in r[1:]]))
                                         for r in tile['layers'][0][2]])
            beside = {l: shapely.union_all([shapely.make_valid(shapely.Polygon(r[0] / 10 + R.origin, [q / 10 + R.origin for q in r[1:]]))
                                            for r in tile['layers'][l][2]]) for l in (1, 2)}
            add, off, grassless = collections.defaultdict(list), [], []
            for a, layer in here:
                if layer == 'kerb':   # over the grass: a strip of paving round the edge
                    took = a.intersection(beside[2])
                    if took.area > 1:
                        add[1].append(took); grassless.append(took); done['kerb'] += took.area
                    continue
                took = a.intersection(beside[1] if layer == 0 else asphalt)
                took = shapely.union_all([p for p in polys(shapely.make_valid(took)) if p.area > 4])
                if took.is_empty: continue
                if layer is None:
                    ring = took.buffer(0.4).difference(took)
                    layer = 2 if ring.intersection(beside[2]).area >= ring.intersection(beside[1]).area else 1
                add[layer].append(took); off.append(took); done['stub' if layer is None else layer] += took.area
            if grassless:
                g_off = shapely.union_all(grassless)
                R.reground(tn, 2, lambda pg: None if pg is None or pg.intersection(g_off).area < 0.5 else [q for q in polys(pg.difference(g_off)) if q.area >= 0.5])
            if not add: continue
            off = shapely.union_all(off) if off else Polygon()
            back = add.get(0)
            def cut(pg):
                if pg is None or pg.intersection(off).area < 0.5: return None
                return [q for q in polys(pg.difference(off)) if q.area >= 0.5]
            if back:   # paving that becomes asphalt again
                back = shapely.union_all(back)
                R.reground(tn, 1, lambda pg: None if pg is None or pg.intersection(back).area < 0.5 else [q for q in polys(pg.difference(back)) if q.area >= 0.5])
            else:
                R.reground(tn, 0, cut)
            for layer, shapes in add.items():
                new = [q for q in polys(shapely.union_all(shapes)) if q.area >= 0.5]
                R.reground(tn, layer, lambda pg: new if pg is None else None)
        R.write()
    return done


def main(D, city):
    segs = roads_drawn(D)
    lines = [s['g'] for s in segs]; tree = STRtree(lines)
    drawn = [is_drawn(s) for s in segs]
    def polygons(name, test):
        t = table(f'{D}/{name}.parquet', columns=['class', 'subtype', 'geometry'])
        return [r['g'] for r in rows(t) if r['g'].geom_type in ('Polygon', 'MultiPolygon') and test(r)]
    lots = polygons('d_infra', lambda r: r['class'] == 'parking'); lot_t = STRtree(lots)
    houses = table(f'{D}/d_building.parquet', columns=['geometry'])
    houses = to_m(shapely.from_wkb(houses.column('geometry').to_numpy(zero_copy_only=False))); house_t = STRtree(houses)
    parks = polygons('d_landuse', lambda r: r['class'] in PARK); park_t = STRtree(parks)

    # the parks as the game has them (tools/parks.py: park, wood and golf zones of each tile), besides the land use
    parks += game_parks(city); park_t = STRtree(parks)

    # and where no park is mapped: a drive with grass along both its sides and no building by it runs through one
    lawns = []
    for f in sorted(os.listdir(city)):
        if not f.startswith('r_'): continue
        rx, rz = map(int, f[2:-5].split('_'))
        for tile in levels.walk(levels.read_words(f'{city}/{f}')[0])[0]:
            lawns += [shapely.make_valid(shapely.Polygon(r[0] / 10 + (rx * REGION, rz * REGION), [q / 10 + (rx * REGION, rz * REGION) for q in r[1:]]))
                      for r in tile['layers'][2][2]]
    lawn_t = STRtree(lawns)
    def lawned(g):
        pts = []
        for x in np.arange(5, g.length, 10) if g.length > 10 else [g.length / 2]:
            a, b = g.interpolate(max(0, x - 1)), g.interpolate(min(g.length, x + 1))
            dx, dz = b.x - a.x, b.y - a.y; l = math.hypot(dx, dz) or 1
            pts += [Point((a.x + b.x) / 2 - dz / l * k, (a.y + b.y) / 2 + dx / l * k) for k in (-5, 5)]
        green = set(lawn_t.query(pts, predicate='intersects')[0])
        built = set(house_t.query(pts, predicate='dwithin', distance=10)[0])
        return len(green - built) > 0.75 * len(pts)

    loose, stubs, drives = 0, [], []
    for i, s in enumerate(segs):
        if s['class'] != 'service' or not drawn[i]: continue
        g = s['g']
        near = [j for j in tree.query(g, predicate='dwithin', distance=1.0) if j != i]
        def attached(p): return any(lines[j].distance(p) < 1.0 for j in near)
        ends = [(Point(g.coords[k]), k) for k in (0, -1)]
        for p, k in ends:
            if attached(p): continue
            loose += 1
            # serves something: a building, a car park, or a way in that is not drawn (a driveway, an aisle)
            if len(house_t.query(p, predicate='dwithin', distance=8)) or len(lot_t.query(p, predicate='dwithin', distance=5)): continue
            # up to the first place along it where another road joins
            joins = []
            for j in near:
                x = shapely.shortest_line(g, lines[j])
                if x.length < 1.0:
                    at = g.project(Point(x.coords[0])); joins.append(at if k == 0 else g.length - at)
            if not joins or min(joins) >= STUB or min(joins) < 1: continue
            a = min(joins)
            piece = ops.substring(g, 0, a) if k == 0 else ops.substring(g, g.length - a, g.length)
            if piece.geom_type == 'LineString': stubs.append((i, piece))
    # One drive has one surface from end to end: pieces that go on into one another, or carry the same name from a
    # shared point, stand or fall together. A way with a name is a street people drive (W Montrose Harbor Dr) and one
    # that runs on into a street, an alley or a car park is part of it: those stay asphalt.
    group = list(range(len(segs)))
    def root(i):
        while group[i] != i: group[i] = i = group[group[i]]
        return i
    service = lambda i: segs[i]['class'] == 'service' and drawn[i]
    met, paved = collections.defaultdict(list), set()
    for i, k, j, _ in joints(segs):
        if service(i) and service(j): group[root(i)] = root(j)
        elif service(i): paved.add(i)
        elif service(j): paved.add(j)
    for i, s in enumerate(segs):
        if not service(i): continue
        for k in (0, -1): met[tuple(np.round(lines[i].coords[k], 0))].append(i)
    for here in met.values():
        for i in here:
            for j in here:
                if name_of(segs[i]) and name_of(segs[i]) == name_of(segs[j]): group[root(i)] = root(j)
    length, parkly, hard = collections.Counter(), collections.Counter(), set()
    for i, s in enumerate(segs):
        if not service(i): continue
        g, r = lines[i], root(i)
        here = park_t.query(g, predicate='intersects')
        inside = g.intersection(shapely.union_all([parks[j] for j in here])).length if len(here) else 0
        lot = lot_t.query(g, predicate='intersects')
        length[r] += g.length
        if inside > 0.6 * g.length or lawned(g): parkly[r] += g.length
        if (name_of(s) or s['subclass'] in ('alley', 'parking_aisle') or i in paved
                or len(lot) and g.intersection(shapely.union_all([lots[j] for j in lot])).length > 6): hard.add(r)
    drives = [i for i in range(len(segs)) if service(i) and root(i) not in hard and parkly[root(i)] > 0.5 * length[root(i)]]

    gone = {i for i, _ in stubs}
    nodes, edges = levels.load(city)
    graph = [LineString(e.pts) for e in edges]; graph_t = STRtree(graph)
    def streets(area):
        return shapely.union_all([graph[j].buffer(edges[j].w / 2 + 0.2, quad_segs=2) for j in graph_t.query(area, predicate='dwithin', distance=15)])
    def others(area, skip):
        return shapely.union_all([lines[j].buffer(WIDTH[segs[j]['class']] / 2, cap_style='flat', quad_segs=2)
                                  for j in tree.query(area, predicate='dwithin', distance=12) if j not in skip and drawn[j]])

    # what is to be taken off the asphalt: (shape, the layer it goes to or None for whichever lies round it)
    work = []
    for i, piece in stubs:
        a = piece.buffer(WIDTH['service'] / 2 + 0.8, cap_style='square', quad_segs=2)
        a = a.difference(shapely.union_all([streets(a), others(a, {i})]))
        if a.area > 1: work.append((a, None))
    parkset = set(drives)
    for i in drives:
        if i in gone: continue
        a = lines[i].buffer(WIDTH['service'] / 2 + 0.4, cap_style='round', quad_segs=2)
        a = a.difference(shapely.union_all([streets(a), others(a, parkset)]))
        if a.area > 1: work.append((a, 1))

    # the turnarounds at the end of N Belmont Harbor Dr (one-way loops in the data): a kerb round them
    loops = [i for i, x in enumerate(segs) if x['class'] == 'service' and drawn[i] and x['g'].length < 35
             and min(x['g'].distance(Point(*p)) for p in KERBED) < 1]
    for i in loops:
        a = lines[i].buffer(WIDTH['service'] / 2 + KERB, quad_segs=2)
        a = a.difference(shapely.union_all([lines[j].buffer(WIDTH['service'] / 2, quad_segs=2)
                                            for j in tree.query(a, predicate='dwithin', distance=5) if drawn[j]] + [streets(a)]))
        if a.area > 1: work.append((a, 'kerb'))

    done = lay(city, work)
    healed = 0
    for _ in range(3):   # what is left of two surfaces on one way (lots, plazas laid over it): the way wins
        bad = [m for m in mismatched(city, segs)[0]]
        if not bad: break
        more = []
        for (i, si), (j, sj) in bad:
            pale, black = (i, j) if si == 1 else (j, i)
            to, k = (1, black) if i in parkset and j in parkset else (0, pale)
            a = lines[k].buffer(WIDTH['service'] / 2 + 0.4, quad_segs=2)
            more.append((a.difference(streets(a)) if to else a, to))
        healed += len(more)
        lay(city, more)
    info = dict(service=sum(1 for i, s in enumerate(segs) if s['class'] == 'service' and drawn[i]), loose_ends=loose,
                stubs=len(stubs), park_drives=len(drives), m2_to_pavement=round(done[1]), m2_to_grass=round(done[2]), m2_kerb=round(done['kerb']), joints_healed=healed)
    print(info)
    if '--report' in sys.argv:
        json.dump(dict(info, drive_ids=[int(i) for i in drives], stub_at=[[round(v) for v in p.interpolate(0.5, normalized=True).coords[0]] for _, p in stubs]),
                  open(sys.argv[sys.argv.index('--report') + 1], 'w'))


if __name__ == '__main__':
    city = sys.argv[sys.argv.index('--city') + 1] if '--city' in sys.argv else os.path.join(ROOT, 'public', 'city')
    main(sys.argv[1], city)
