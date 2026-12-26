"""Where a road runs into the ground and the game does not draw what comes after (the lower streets downtown, the
service tunnels of McCormick Place, long tunnels): a closed tunnel mouth, so that it does not read as a cut road.
Runs after tools/dips.py and writes src/portals.js, which src/dips.js draws.

    python3 tools/portals.py <data_dir> [--city public/city]"""
import os, sys, math, json, collections
import numpy as np, shapely, pyarrow.compute as pc
from shapely.geometry import LineString, Point
from shapely.strtree import STRtree
from common import *
from roads import CLS
import levels

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
LONG, SHORT = 9.0, 0.4   # how far the dark inside goes back


def main(D, city):
    nodes, edges = levels.load(city)
    heights = {}
    for f in sorted(os.listdir(city)):
        if not f.startswith('r_'): continue
        rx, rz = map(int, f[2:-5].split('_'))
        s, _ = levels.read_words(f'{city}/{f}')
        i = levels.walk(s)[4]; u = s.view('<u2')
        if i >= len(u): continue
        n = int(u[i]); i += 1
        for _ in range(n):
            k, m = int(u[i]), int(u[i + 1]); i += 2
            v = s[i:i + 2 * m].astype(float).reshape(m, 2) / 10; i += 2 * m
            heights[(rx, rz), k] = (v[0, 1], v[-1, 1])
    arms = collections.defaultdict(list)
    for e in edges:
        for k, p in ((0, e.pts[0]), (1, e.pts[-1])): arms[int(p[0]), int(p[1])].append((e, k, p))
    dead = []
    for (x, z), here in arms.items():
        for e, k, p in here:
            near = [1 for dx in (-1, 0, 1) for dz in (-1, 0, 1) for _, _, q in arms.get((x + dx, z + dz), ()) if math.dist(p, q) < 0.45]
            if len(near) == 1: dead.append((e, k, p))
    lines = [LineString(e.pts) for e in edges]; tree = STRtree(lines)
    t = table(f'{D}/d_seg.parquet', columns='class subtype geometry'.split(), extra=pc.field('class').isin(CLS))
    src = [s['g'] for s in rows(t) if s['subtype'] == 'road' and s['g'].geom_type == 'LineString']
    stree = STRtree(src)
    boundary = city_limits(D).buffer(-40)
    walls = []   # building outlines that come down to the street
    for f in sorted(os.listdir(city)):
        if not f.startswith('r_'): continue
        rx, rz = map(int, f[2:-5].split('_'))
        for tile in levels.walk(levels.read_words(f'{city}/{f}')[0])[0]:
            walls += [shapely.make_valid(shapely.Polygon(r / 10 + (rx * REGION, rz * REGION))) for h, r in tile['buildings'][1] if len(r) > 2 and h[0] < 30]
    wtree = STRtree(walls)
    out = []
    for e, k, p in dead:
        P = Point(*p)
        if not boundary.contains(P): continue
        d = p - (e.pts[1] if k == 0 else e.pts[-2]); d = d / np.linalg.norm(d)
        goes_on = False
        for j in stree.query(P, predicate='dwithin', distance=4):
            l = src[j]; s = l.project(P)
            for sign in (1, -1):
                q = l.interpolate(min(max(s + sign * 12, 0), l.length)); v = np.array((q.x, q.y)) - p; L = np.linalg.norm(v)
                if L > 6 and v @ d / L > 0.7 and lines[tree.nearest(q)].distance(q) > 3: goes_on = True
        if not goes_on: continue
        y = heights.get((e.region, e.local), (0, 0))[k]
        if y < -0.3: continue
        w = e.w
        # a building face at the very end: the mouth stands in front of it
        side = np.array((-d[1], d[0])) * (w / 2 + 0.3)
        for _ in range(8):
            front = LineString([p + d * SHORT - side, p + d * SHORT + side])
            if not any(walls[j].intersects(front) for j in wtree.query(front)): break
            p = p - d * 0.5
        # the inside goes back as far as no other road at this height is in its way
        deep = 0.0
        while deep < LONG:
            a, b = p + d * deep, p + d * (deep + 1)
            box_ = LineString([a, b]).buffer(w / 2 + 0.7, cap_style='flat')
            if any(edges[j] is not e and lines[j].distance(box_) < edges[j].w / 2 and abs(max(heights.get((edges[j].region, edges[j].local), (0, 0)), key=abs) - y) < 4
                   for j in tree.query(box_, predicate='dwithin', distance=12)): break
            if any(walls[j].intersection(box_).area > 1.5 for j in wtree.query(box_, predicate='intersects')): break
            deep += 1
        out.append([round(float(p[0]), 1), round(float(p[1]), 1), round(float(y), 1), round(float(d[0]), 3), round(float(d[1]), 3), round(w, 1), max(deep, SHORT)])
    out.sort()
    ends = street_ends(D, city, dead, out, boundary, wtree, walls)
    with open(os.path.join(ROOT, 'src', 'portals.js'), 'w') as f:
        f.write('// Written by tools/portals.py: closed tunnel mouths, each [x, z, road height, way in x, z, road width, depth].\n')
        f.write('export const PORTALS = [\n' + ''.join(f'  {json.dumps(v)},\n' for v in out) + '];\n')
        f.write('// Streets that stop on open ground: [x, z of the asphalt\'s end, way out x, z, width].\n')
        f.write('export const ENDS = [\n' + ''.join(f'  {json.dumps(v)},\n' for v in ends) + '];\n')
    print(f'{len(dead)} road ends, {len(out)} closed with a tunnel mouth ({sum(v[6] < 3 for v in out)} shallow), {len(ends)} streets ending on open ground')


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
    shut = {(v[0], v[1]) for v in mouths}
    out = []
    for e, k, p in dead:
        P = Point(*p)
        if e.cls <= 1 or (round(float(p[0]), 1), round(float(p[1]), 1)) in shut or not boundary.contains(P): continue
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
