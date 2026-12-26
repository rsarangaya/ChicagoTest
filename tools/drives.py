"""Service roads, which are drawn on the ground but are not in the road graph. Short dead-end stubs that lead to nothing
are taken up, and drives through parks are paved in the colour of the park paths. Runs after tools/dips.py; running it
again changes nothing.

    python3 tools/drives.py <data_dir> [--city public/city] [--report file.json]"""
import os, sys, json, math, collections
import numpy as np, shapely, pyarrow.compute as pc
from shapely import ops
from shapely.geometry import LineString, Point, box
from shapely.strtree import STRtree
from common import *
from downtown import DT
from roads import WIDTH
import levels, dips

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
ALSO = [(-871, -5594)]   # the Lincoln Park turnaround loops beside Lake Shore Drive, in no mapped park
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


def main(D, city):
    t = table(f'{D}/d_seg.parquet', columns='class subclass subtype geometry'.split(), extra=pc.field('subtype') == 'road')
    segs = [s for s in rows(t) if s['class'] in WIDTH and s['g'].geom_type == 'LineString' and s['g'].length > 0.5]
    lines = [s['g'] for s in segs]; tree = STRtree(lines)
    drawn = [not (s['subclass'] in ('driveway', 'parking_aisle') and not s['g'].intersects(box(*DT))) for s in segs]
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
    # drives are judged as whole runs: segments that meet end to end stand or fall together, by the greater length
    mine = [i for i, s in enumerate(segs) if s['class'] == 'service' and drawn[i] and s['subclass'] not in ('alley', 'parking_aisle')]
    group = {i: i for i in mine}
    def root(i):
        while group[i] != i: group[i] = i = group[group[i]]
        return i
    met = collections.defaultdict(list)
    for i in mine:
        for k in (0, -1): met[tuple(np.round(lines[i].coords[k], 0))].append(i)
    for here in met.values():
        for i in here[1:]: group[root(i)] = root(here[0])
    length, parkly = collections.Counter(), collections.Counter()
    for i in mine:
        g = lines[i]
        here = park_t.query(g, predicate='intersects')
        inside = g.intersection(shapely.union_all([parks[j] for j in here])).length if len(here) else 0
        length[root(i)] += g.length
        if inside > 0.6 * g.length or lawned(g): parkly[root(i)] += g.length
    named = {root(i) for i in mine for p in ALSO if lines[i].distance(Point(*p)) < 3}
    drives = [i for i in mine if parkly[root(i)] > 0.5 * length[root(i)] or root(i) in named]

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
    for i in drives:
        if i in gone: continue
        a = lines[i].buffer(WIDTH['service'] / 2 + 0.4, cap_style='round', quad_segs=2)
        a = a.difference(streets(a))
        lot = [lots[j] for j in lot_t.query(a, predicate='intersects')]
        if lot: a = a.difference(shapely.union_all(lot))
        if a.area > 1: work.append((a, 1))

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
            add, off = collections.defaultdict(list), []
            for a, layer in here:
                took = a.intersection(asphalt)
                took = shapely.union_all([p for p in polys(shapely.make_valid(took)) if p.area > 4])
                if took.is_empty: continue
                if layer is None:
                    ring = took.buffer(0.4).difference(took)
                    layer = 2 if ring.intersection(beside[2]).area >= ring.intersection(beside[1]).area else 1
                add[layer].append(took); off.append(took); done['stub' if layer is None else layer] += took.area
            if not off: continue
            off = shapely.union_all(off)
            def cut(pg):
                if pg is None or pg.intersection(off).area < 0.5: return None
                return [q for q in polys(pg.difference(off)) if q.area >= 0.5]
            R.reground(tn, 0, cut)
            for layer, shapes in add.items():
                new = [q for q in polys(shapely.union_all(shapes)) if q.area >= 0.5]
                R.reground(tn, layer, lambda pg: new if pg is None else None)
        R.write()
    info = dict(service=sum(1 for i, s in enumerate(segs) if s['class'] == 'service' and drawn[i]), loose_ends=loose,
                stubs=len(stubs), park_drives=len(drives), m2_to_pavement=round(done[1]), m2_to_grass=round(done[2]))
    print(info)
    if '--report' in sys.argv:
        json.dump(dict(info, stub_at=[[round(v) for v in p.interpolate(0.5, normalized=True).coords[0]] for _, p in stubs]),
                  open(sys.argv[sys.argv.index('--report') + 1], 'w'))


if __name__ == '__main__':
    city = sys.argv[sys.argv.index('--city') + 1] if '--city' in sys.argv else os.path.join(ROOT, 'public', 'city')
    main(sys.argv[1], city)
