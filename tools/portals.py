"""The closed road ends for src/dips.js to draw: the mouths, ramps and raised ends of tools/mouths.py, and the streets
that simply stop on open ground. Runs after tools/drives.py and writes src/portals.js.

    python3 tools/portals.py <data_dir> [--city public/city]"""
import os, sys, math, json, collections
import numpy as np, shapely, pyarrow.compute as pc
from shapely.geometry import LineString, Point
from shapely.strtree import STRtree
from common import *
from roads import CLS
import levels

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')


def main(D, city):
    mouths = json.load(open(os.path.join(ROOT, 'tools', 'mouths.json')))
    _, edges = levels.load(city)
    arms = collections.defaultdict(list)
    for e in edges:
        for k, p in ((0, e.pts[0]), (1, e.pts[-1])): arms[int(p[0]), int(p[1])].append((e, k, p))
    dead = []
    for (x, z), here in arms.items():
        for e, k, p in here:
            near = [1 for dx in (-1, 0, 1) for dz in (-1, 0, 1) for _, _, q in arms.get((x + dx, z + dz), ()) if math.dist(p, q) < 0.45]
            if len(near) == 1: dead.append((e, k, p))
    walls = []   # building outlines that come down to the street
    for f in sorted(os.listdir(city)):
        if not f.startswith('r_'): continue
        rx, rz = map(int, f[2:-5].split('_'))
        for tile in levels.walk(levels.read_words(f'{city}/{f}')[0])[0]:
            walls += [shapely.make_valid(shapely.Polygon(r / 10 + (rx * REGION, rz * REGION))) for h, r in tile['buildings'][1] if len(r) > 2 and h[0] < 30]
    taken = [(v[9], v[10]) for v in mouths['A']] + [(v[0], v[1]) for v in mouths['B'] + mouths['R']]
    ends = street_ends(D, city, dead, taken, city_limits(D).buffer(-40), STRtree(walls), walls)
    # none beside a ramp (its pavement would lie over the way down)
    ramps = [LineString([(v[0], v[1]), (v[6], v[7])]).buffer(v[5] / 2 + 0.5, cap_style='flat') for v in mouths['B']]
    ends = [v for v in ends if not any(r.distance(Point(v[0], v[1])) < v[4] / 2 + 3 for r in ramps)]
    with open(os.path.join(ROOT, 'src', 'portals.js'), 'w') as f:
        f.write('// Written by tools/portals.py from tools/mouths.json (tools/mouths.py). Mouths in a building face:\n')
        f.write('// [x, z of the face, out of it x, z, along it x, z, width each way, height, x, z where the road ends, its width].\n')
        f.write('export const PORTALS = [\n' + ''.join(f'  {json.dumps(v)},\n' for v in mouths['A']) + '];\n')
        f.write('// Ramps: [x, z of the low end, way in x, z, depth, width, x, z of the top, way down x, z].\n')
        f.write('export const RAMPS = [\n' + ''.join(f'  {json.dumps(v)},\n' for v in mouths['B']) + '];\n')
        f.write('// Raised roads that stop: [x, z, height, way out x, z, width].\n')
        f.write('export const RAISED = [\n' + ''.join(f'  {json.dumps(v)},\n' for v in mouths['R']) + '];\n')
        f.write('// Streets that stop on open ground: [x, z of the asphalt\'s end, way out x, z, width].\n')
        f.write('export const ENDS = [\n' + ''.join(f'  {json.dumps(v)},\n' for v in ends) + '];\n')
    print(f"{len(mouths['A'])} mouths in a face, {len(mouths['B'])} ramps, {len(mouths['R'])} raised ends, {len(ends)} streets ending on open ground")


def street_ends(D, city, dead, mouths, boundary, wtree, walls):
    """Dead ends of streets with nothing beyond: no other asphalt, building, car park or way in. Where their asphalt ends."""
    black = []
    for f in sorted(os.listdir(city)):
        if not f.startswith('r_'): continue
        rx, rz = map(int, f[2:-5].split('_'))
        for tile in levels.walk(levels.read_words(f'{city}/{f}')[0])[0]:
            black += [shapely.make_valid(shapely.Polygon(r[0] / 10 + (rx * REGION, rz * REGION), [q / 10 + (rx * REGION, rz * REGION) for q in r[1:]]))
                      for r in tile['layers'][0][2]]
    black_t = STRtree(black)
    t = table(f'{D}/d_seg.parquet', columns='class subtype geometry'.split(), extra=pc.field('class') == 'service')
    service = STRtree([s['g'] for s in rows(t) if s['g'].geom_type == 'LineString'])
    lots = STRtree([r['g'] for r in rows(table(f'{D}/d_infra.parquet', columns=['class', 'geometry'])) if r['class'] == 'parking'])
    have = {tuple(map(int, f[2:-5].split('_'))) for f in os.listdir(city) if f.startswith('r_')}
    shut = STRtree([Point(*v) for v in mouths])
    out = []
    for e, k, p in dead:
        P = Point(*p)
        if e.cls <= 1 or len(shut.query(P, predicate='dwithin', distance=1.0)) or not boundary.contains(P): continue
        if any((int((p[0] + dx) // REGION), int((p[1] + dz) // REGION)) not in have for dx in (-60, 60) for dz in (-60, 60)): continue
        if len(service.query(P, predicate='dwithin', distance=4)) or len(lots.query(P, predicate='dwithin', distance=6)): continue
        d = p - (e.pts[1] if k == 0 else e.pts[-2]); d = d / np.linalg.norm(d)
        # how far the asphalt goes on past the node
        far = 0.0
        while far < e.w / 2 + 3 and len(black_t.query(Point(*(p + d * (far + 0.25))), predicate='intersects')): far += 0.25
        if far >= e.w / 2 + 3: continue   # it runs on into something paved
        q = p + d * far
        ahead = LineString([q, q + d * 4]).buffer(e.w / 2, cap_style='flat')
        if any(walls[j].intersects(ahead) for j in wtree.query(ahead)): continue
        side = np.array((-d[1], d[0])) * e.w / 4
        if any(len(black_t.query(Point(*(q + d * 2 + side * s)), predicate='intersects')) for s in (-1, 0, 1)): continue
        out.append([round(float(q[0]), 1), round(float(q[1]), 1), round(float(d[0]), 3), round(float(d[1]), 3), round(e.w, 1)])
    out.sort()
    return out


def city_limits(D):
    g = [r['g'] for r in rows(table(f'{D}/d_division.parquet', columns=['subtype', 'names', 'geometry']))
         if r['subtype'] == 'locality' and (r['names'] or {}).get('primary') == 'Chicago']
    return shapely.union_all(g)


if __name__ == '__main__':
    city = sys.argv[sys.argv.index('--city') + 1] if '--city' in sys.argv else os.path.join(ROOT, 'public', 'city')
    main(sys.argv[1], city)
