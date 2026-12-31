"""The lower streets downtown (Lower Wacker and its neighbours): one level DEPTH under the ground, entered by the sunk
ramps that tools/mouths.py ended in closed mouths. Writes their roads into the region files, their floor, walls,
columns, lamps and paint into src/lower_data.js (drawn by src/lower.js), and marks the opened mouths in src/portals.js.

    python3 tools/lower.py <data_dir>          needs d_seg.parquet, d_water.parquet

Once only (it says so and stops the second time). Then run tools/lanes_bake.py, as after anything that rewrites roads.
Left out: everything over the river (the bridges' lower decks would stand in the boats' way), service drives, parts no
ramp reaches, and the three levels the data has around Randolph are one level here."""
import os, sys, math, re, json, collections
import numpy as np, shapely
from shapely import ops
from shapely.geometry import LineString, Point, Polygon, box
from shapely.strtree import STRtree
from common import *
from roads import CLS, rule, cuts, SUFFIX, UNDER_VIADUCTS
from downtown import is_water
import dips, mouths, levels

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CITY, DEPTH = f'{ROOT}/public/city', 4.9
AREA = box(-1800, -600, 1200, 2000)
SIDE = 0.7                # wall off the lane edge
INSIDE = 7.0               # how far in from a mouth the lower streets there meet
STUB = 30                 # a dead end shorter than this is left out
SNAP = 14                 # a data piece ends this near the mouth it is entered by
WIDTH = dict(trunk=10.0, primary=10.0, secondary=9.0, tertiary=8.0, residential=7.5, unclassified=7.0, living_street=7.0)


def name_of(s):
    n = (s['names'] or {}).get('primary') or ''
    if not n or s['subclass'] == 'link': return None
    w = n.replace('Lower Lower ', '').split()
    if 'Lower' not in w: w.insert(1 if w and w[0] in ('North', 'South', 'East', 'West') else 0, 'Lower')
    if len(w) > 2 and w[0] in ('North', 'South', 'East', 'West'): w[0] = w[0][0]
    for i in range(len(w) - 1, 0, -1):
        if w[i] in SUFFIX: w[i] = SUFFIX[w[i]]; break
    return ' '.join(w)


def water_near(D):
    return shapely.union_all([r['g'] for r in rows(table(f'{D}/d_water.parquet', (-2500, -1500, 2000, 2500))) if is_water(r)])


def source(D):
    """Data pieces below ground, cut at their connectors and off the water: [end key, end key, class, one-way, name, line]."""
    import pyarrow.compute as pc
    water = water_near(D).buffer(1.5)
    t = table(f'{D}/d_seg.parquet', columns='id class subclass subtype names connectors road_flags level_rules access_restrictions geometry'.split(),
              extra=pc.field('class').isin(CLS))
    out = []
    from roads import oneway
    for s in rows(t):
        g = s['g']
        if s['subtype'] != 'road' or s['class'] == 'motorway' or (s['names'] or {}).get('primary') in UNDER_VIADUCTS or g.geom_type != 'LineString' or not g.intersects(AREA): continue
        con = [(k['at'], k['connector_id']) for k in s['connectors']]
        ow = oneway(s)
        for a, b in cuts(s, [at for at, _ in con]):
            if (rule(s['level_rules'], (a + b) / 2, 'value') or 0) >= 0: continue
            p = ops.substring(g, a, b, normalized=True)
            if p.geom_type != 'LineString' or p.length < 0.5 or not p.within(AREA) or p.intersection(water).length > 1: continue
            keys = []
            for at, pt in ((a, p.coords[0]), (b, p.coords[-1])):
                hit = [c for v, c in con if abs(v - at) < 1e-6]
                keys.append(hit[0] if hit else (round(pt[0]), round(pt[1])))
            q = list(p.coords)
            if ow == -1: q.reverse(); keys.reverse()
            out.append([keys[0], keys[1], CLS.index(s['class']), abs(ow), name_of(s), q, s['class']])
    return out


def existing():
    """Every road already in the game: (region, edge, profile)."""
    out = []
    for f in sorted(os.listdir(CITY)):
        if not f.startswith('r_'): continue
        rx, rz = map(int, f[2:-5].split('_'))
        if not box(*rbox(rx, rz)).intersects(AREA): continue
        R = dips.Region(CITY, ((rx + 0.5) * REGION, (rz + 0.5) * REGION))
        prof = R.profiles()
        out += [((rx, rz), e, prof.get(k)) for k, e in enumerate(R.edges)]
    return out


def mouths_of(roads):
    """The low ends of the sunk ramps listed in src/portals.js: [point of the road's end, way out of the mouth, depth]."""
    text = open(f'{ROOT}/src/portals.js').read()
    body = re.search(r'export const RAMPS = (\[.*?\]);', text, re.S).group(1)
    ramps = json.loads(re.sub(r',\s*\]', ']', body))
    out = []
    for n, (px, pz, dx, dz, depth, *_) in enumerate(ramps):
        if not AREA.contains(Point(px, pz)): continue
        hit = []
        for _, e, prof in roads:
            if not prof: continue
            for end in (0, -1):
                if prof[end][1] < -2 and math.dist(e['pts'][end], (px, pz)) < 1.5: hit.append((math.dist(e['pts'][end], (px, pz)), e['pts'][end], end, e['o']))
        assert hit, ('no road at the mouth', px, pz)
        _, p, end, oneway = min(hit, key=lambda h: h[0])
        out.append(dict(n=n, p=tuple(float(v) for v in p), d=np.array((dx, dz)), depth=depth, end=end, oneway=oneway))
    return out, ramps, text


def network(pieces, mouths):
    """Ends joined to the mouths, stubs and unreachable parts taken away."""
    at = {}
    for a, b, *_, q, _c in pieces: at.setdefault(a, q[0]); at.setdefault(b, q[-1])
    node = {}
    for m in mouths:
        near = sorted((math.dist(p, m['p']), str(k), k) for k, p in at.items() if k not in node)
        if near and near[0][0] < SNAP: node[near[0][2]] = m
        else: print('  no lower street at the mouth', np.round(m['p']), 'nearest', round(near[0][0]) if near else None)
    # a few metres of road from a mouth round to the side are the data's, not the ramp's: enter past them
    for k, m in list(node.items()):
        while True:
            here = [e for e in pieces if k in e[:2]]
            if len(here) != 1 or LineString(here[0][5]).length > 14: break
            far = here[0][1] if here[0][0] == k else here[0][0]
            if far in node: break
            pieces = [e for e in pieces if e is not here[0]]
            del node[k]; node[far] = m; k = far
        at[k] = m['p']
    # where lower streets meet at a mouth, they meet INSIDE it: the cross lanes would otherwise cut the ramp's walls
    stubs = []
    for k, m in list(node.items()):
        here = [e for e in pieces if k in e[:2]]
        if len(here) < 2: at[k] = m['p']; continue
        at[k] = tuple(float(v) for v in np.array(m['p']) + m['d'] * INSIDE)
        mouth = ('mouth', m['n'])
        ends = [mouth, k] if m['end'] == -1 else [k, mouth]   # driven down into it, or up out of it
        at[mouth] = m['p']
        like = max(here, key=lambda e: WIDTH[e[6]])
        stubs.append([*ends, like[2], int(m['oneway']), like[4], [at[ends[0]], at[ends[1]]], like[6]])
        del node[k]; node[mouth] = m
    for e in pieces:
        q = e[5][1:-1]
        for end, key in ((0, e[0]), (-1, e[1])):   # no hook back to a node that moved
            while q and math.dist(q[end], at[key]) < INSIDE: q.pop(end)
        e[5] = [at[e[0]], *q, at[e[1]]]
    pieces += stubs
    pieces = [e for e in pieces if e[0] != e[1]]
    while True:
        deg = collections.defaultdict(list)
        for i, e in enumerate(pieces): deg[e[0]].append(i); deg[e[1]].append(i)
        drop = set()
        for k, l in deg.items():
            if len(l) != 1 or k in node: continue
            i, here, length, chain = l[0], k, 0.0, []
            while True:
                chain.append(i); length += LineString(pieces[i][5]).length
                far = pieces[i][1] if pieces[i][0] == here else pieces[i][0]
                if len(deg[far]) != 2 or far in node: break
                i, here = next(j for j in deg[far] if j != i), far
            if length < STUB: drop.update(chain)
        if not drop: break
        pieces = [e for i, e in enumerate(pieces) if i not in drop]
    reached = set(node)
    while True:
        more = {k for e in pieces for k in e[:2] if (e[0] in reached or e[1] in reached) and k not in reached}
        if not more: break
        reached |= more
    lost = [e for e in pieces if e[0] not in reached]
    print(f'  unreachable, left out: {sum(LineString(e[5]).length for e in lost):.0f} m', sorted({e[4] for e in lost if e[4]}))
    return [e for e in pieces if e[0] in reached], node


def part(pieces, ms, roads):
    """Lower carriageways move aside for a ramp that comes down among them."""
    ramps = []
    for m in ms:
        hit = [(e, prof) for _, e, prof in roads if prof and any(math.dist(e['pts'][k], m['p']) < 1.5 and prof[k][1] < -2 for k in (0, -1))]
        for e, _ in hit: ramps.append((LineString(e['pts']), m['w'] / 2 + 0.5))
    def aside(p, hw):
        # past a mouth there is no ramp to make way for
        if any(math.dist(p, m['p']) < 4 or math.dist(p, m['p']) < 14 and (np.array(p) - m['p']) @ m['d'] > 2 for m in ms): return p
        for line, half in ramps:
            s = line.project(Point(*p))
            q = line.interpolate(s); d, need = math.dist(p, (q.x, q.y)), half + hw + 1.0
            if d >= need or (s <= 0.1 or s >= line.length - 0.1) and d > half + hw: continue
            a, b = line.interpolate(max(0, s - 1)), line.interpolate(min(line.length, s + 1))
            n = np.array((a.y - b.y, b.x - a.x)); n /= np.linalg.norm(n) or 1
            side = 1 if (np.array(p) - (q.x, q.y)) @ n >= 0 else -1
            p = tuple(np.array((q.x, q.y)) + n * side * need)
        return (float(p[0]), float(p[1]))
    for e in pieces:
        hw = WIDTH[e[6]] / 2 + (0 if e[3] else 0.5)
        line = LineString(e[5])
        if all(line.distance(r) >= half + hw + 1.0 for r, half in ramps): continue
        at = sorted({line.project(Point(*c)) for c in line.coords} | set(np.arange(0, line.length, 5.0).tolist()))
        e[5] = [aside((q.x, q.y), hw) for q in (line.interpolate(s) for s in at)]


def write_roads(pieces, roads, ms):
    taken = {(round(float(p[0]), 1), round(float(p[1]), 1)) for _, e, _ in roads for p in (e['pts'][0], e['pts'][-1])}
    for f in sorted(os.listdir(CITY)):
        if not f.startswith('r_'): continue
        rx, rz = map(int, f[2:-5].split('_'))
        if not box(*rbox(rx, rz)).intersects(AREA): continue
        s, _ = levels.read_words(f'{CITY}/{f}')
        taken |= {(round(x / 10 + rx * REGION, 1), round(z / 10 + rz * REGION, 1)) for x, z, _ in levels.walk(s)[1]}
    taken -= {(round(m['p'][0], 1), round(m['p'][1], 1)) for m in ms}
    moved = {}
    def clear_of(p):
        k = (round(float(p[0]), 1), round(float(p[1]), 1))
        if k not in moved:
            x, z = k
            while any((round(x + a, 1), round(z + b, 1)) in taken for a in (-0.1, 0, 0.1) for b in (-0.1, 0, 0.1)): x += 0.4
            moved[k] = (round(x, 1), z)
        return moved[k]
    add = collections.defaultdict(list)
    geo = [LineString(e[5]) for e in pieces]
    tree = STRtree(geo)
    def heading(g, s):
        a, b = g.interpolate(max(0, s - 1)), g.interpolate(min(g.length, s + 1))
        v = np.array((b.x - a.x, b.y - a.y)); return v / (np.linalg.norm(v) or 1)
    def beside(i):   # how near a carriageway the other way runs
        g, near = geo[i], 99.0
        for u in (0.25, 0.5, 0.75):
            p = g.interpolate(u, normalized=True); way = heading(g, g.project(p))
            for j in tree.query(p, predicate='dwithin', distance=12):
                if j != i and pieces[j][3] and way @ heading(geo[j], geo[j].project(p)) < -0.9: near = min(near, geo[j].distance(p))
        return near
    for n, (a, b, cls, ow, name, q, c) in enumerate(pieces):
        line = LineString(q).simplify(0.4)
        w = WIDTH[c] + (0 if ow else 1.0)
        if ow: w = min(w, max(5.0, round(beside(n) - 0.4, 1)))
        pts = np.round(np.array(line.coords), 1)
        pts[0], pts[-1] = clear_of(pts[0]), clear_of(pts[-1])
        L = float(np.hypot(*np.diff(pts, axis=0).T).sum())
        if L < 1: continue
        # no wider at a mouth than the ramp it comes down by
        w = min([w] + [m['w'] for m in ms if min(math.dist(m['p'], pts[0]), math.dist(m['p'], pts[-1])) < 1])
        m = line.interpolate(0.5, normalized=True)
        add[(int(m.x // REGION), int(m.y // REGION))].append((pts[0], pts[-1], dict(cls=cls, o=ow, w=w, name=name), pts, [(0.0, -DEPTH), (L, -DEPTH)]))
    mouths.rebuild(CITY, {}, add)
    return [dict(pts=p, w=like['w'], o=like['o']) for l in add.values() for _, _, like, p, _ in l]


# ---------------------------------------------------------------- what is drawn
def flat(c): return [int(round(float(v) * 10)) for p in c for v in p]   # decimetres


def deepen(ms, used):
    """The ramps too short for the whole way down (the two at Congress) go all of it, steeper."""
    for m in ms:
        if m['n'] not in used or m['depth'] >= DEPTH: continue
        for f in sorted(os.listdir(CITY)):
            if not f.startswith('r_'): continue
            rx, rz = map(int, f[2:-5].split('_'))
            if not box(*rbox(rx, rz, 300)).contains(Point(*m['p'])): continue
            R = dips.Region(CITY, ((rx + 0.5) * REGION, (rz + 0.5) * REGION))
            prof = R.profiles()
            hit = [k for k, v in prof.items() for end in (0, -1) if math.dist(R.edges[k]['pts'][end], m['p']) < 1.5 and v[end][1] < -2]
            if not hit: continue
            for k in hit: prof[k] = [(s, round(h * DEPTH / m['depth'], 1)) for s, h in prof[k]]
            R.write(R.height_words(prof))
            print(f"  ramp at {np.round(m['p'])} deepened to {DEPTH} m over {R.edges[hit[0]]['len']:.0f} m")


def shape(roads, mouths, sunk, used, water):
    area = shapely.union_all([LineString(e['pts']).buffer(e['w'] / 2 + SIDE, quad_segs=3) for e in roads])
    # nothing in the open part of a ramp
    area = area.difference(shapely.union_all([LineString(e['pts']).buffer(e['w'] / 2 + 0.5, cap_style='flat') for e in sunk]))
    # the river's walls run from the river bed to the street: the lower level stops short of them
    area = area.difference(water.buffer(0.6))
    area = shapely.unary_union([q for q in polys(area.simplify(0.25)) if q.area > 40])
    tiles = collections.defaultdict(lambda: dict(f=[], c=[], l=[], p=[]))
    key = lambda x, z: f'{int(x // TILE)}_{int(z // TILE)}'
    x0, z0, x1, z1 = area.bounds
    for tx in range(int(x0 // TILE), int(x1 // TILE) + 1):
        for tz in range(int(z0 // TILE), int(z1 // TILE) + 1):
            for q in polys(area.intersection(box(tx * TILE, tz * TILE, (tx + 1) * TILE, (tz + 1) * TILE))):
                if q.area < 0.5: continue
                q = shapely.geometry.polygon.orient(q, 1)
                tiles[f'{tx}_{tz}']['f'].append([flat(list(r.coords)[:-1]) for r in [q.exterior, *q.interiors]])
    geo = [LineString(e['pts']) for e in roads]
    tree = STRtree(geo)
    inside = area.buffer(-0.15)
    def clear(p, i, margin):   # not in the lane of any road but i
        return all(j == i or geo[j].distance(p) > roads[j]['w'] / 2 + margin for j in tree.query(p, predicate='dwithin', distance=12))
    cols, lamps = [], []
    for i, e in enumerate(roads):
        g, hw = geo[i], e['w'] / 2
        def at(s, off):
            a, b = g.interpolate(max(0, s - 0.5)), g.interpolate(min(g.length, s + 0.5))
            dx, dz = b.x - a.x, b.y - a.y; l = math.hypot(dx, dz) or 1
            p = g.interpolate(s)
            return Point(p.x - dz / l * off, p.y + dx / l * off), dx / l, dz / l
        # columns both sides, where they stand in no lane
        for s in np.arange(4.5, g.length, 9.0):
            for side in (-1, 1):
                p, _, _ = at(s, side * (hw + 0.3))
                if inside.contains(p) and clear(p, i, 0.7) and g.distance(p) > hw + 0.25 and all(math.dist((p.x, p.y), c) > 3 for c in cols) \
                        and all(math.dist((p.x, p.y), m['p']) > 9 for m in mouths):
                    cols.append((p.x, p.y)); tiles[key(p.x, p.y)]['c'] += flat([(p.x, p.y)])
        for s in np.arange(min(7.0, g.length / 2), g.length, 14.0):
            p, tx, tz = at(s, 0)
            if inside.contains(p) and all(math.dist((p.x, p.y), c) > 7 for c in lamps):
                lamps.append((p.x, p.y)); tiles[key(p.x, p.y)]['l'] += flat([(p.x, p.y)]) + [int(round(tx * 100)), int(round(tz * 100))]
        # paint: edge lines (0), and the middle one: yellow where both ways run (1), broken white where one does (2)
        others = shapely.union_all([geo[j].buffer(roads[j]['w'] / 2 - 0.1) for j in tree.query(g, predicate='dwithin', distance=12) if j != i])
        for off, colour in [(-(hw - 0.35), 0), (hw - 0.35, 0), (0, 2 if e['o'] else 1)]:
            line = g.offset_curve(off) if off else g
            for part in lines(line.difference(others).intersection(inside).simplify(0.1)):
                for piece in [part] if part.length < 100 else [ops.substring(part, s, s + 100) for s in np.arange(0, part.length, 100)]:
                    if piece.length < 2: continue
                    m = piece.interpolate(0.5, normalized=True)
                    tiles[key(m.x, m.y)]['p'].append([colour] + flat(piece.coords))
    wet = area.intersection(water).area
    print(f'  floor {area.area:.0f} m2 ({wet:.0f} over water), {len(cols)} columns, {len(lamps)} lamps, {len(tiles)} tiles')
    return dict(tiles)


def main(D):
    out = f'{ROOT}/src/lower_data.js'
    if os.path.exists(out): return print('lower streets already built (src/lower_data.js)')
    roads = existing()
    ms, ramps, text = mouths_of(roads)
    pieces, node = network(source(D), ms)
    used = {m['n'] for k, m in node.items() if any(k in e[:2] for e in pieces)}
    for m in ms: m['w'] = ramps[m['n']][5]
    print(f'{len(pieces)} pieces, {sum(LineString(e[5]).length for e in pieces):.0f} m, {len(used)} of {len(ms)} mouths opened')
    sunk = [e for _, e, prof in roads if prof and any(h < -0.05 for _, h in prof) and AREA.intersects(Point(*e['pts'][0]))]
    deepen(ms, used)
    roads = existing()
    part(pieces, ms, roads)
    added = write_roads(pieces, roads, ms)
    data = shape(added, ms, sunk, used, water_near(D))
    for n in used:
        ramps[n] = ramps[n][:10] + [1]
        ramps[n][4] = DEPTH
    text = re.sub(r'export const RAMPS = \[.*?\];', 'export const RAMPS = ' + json.dumps(ramps, separators=(',', ':')) + ';', text, flags=re.S)
    open(f'{ROOT}/src/portals.js', 'w').write(text)
    open(out, 'w').write('// The lower streets (tools/lower.py), per tile, in decimetres: f floor polygons (rings of x,z), c columns (x,z),\n'
                         '// l lamps (x,z, direction in hundredths), p paint lines (colour, x,z,..). Loaded by the worker only.\n'
                         'export const LOWER = ' + json.dumps(data, separators=(',', ':')) + ';\n')


if __name__ == '__main__':
    main(sys.argv[1])
