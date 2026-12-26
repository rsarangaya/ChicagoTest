"""One way, one surface: at every joint where a road goes on in line from one piece into the next (tools/drives.py),
the drawn ground 4 m to either side is the same, asphalt or paving. Counts the joints where it is not.

    python3 tools/audit_drives.py <data_dir> [--city public/city] [--list]"""
import os, sys, collections
import numpy as np, shapely
from shapely.geometry import Point, Polygon
from shapely.strtree import STRtree
from common import *
import levels, drives

city = sys.argv[sys.argv.index('--city') + 1] if '--city' in sys.argv else os.path.join(drives.ROOT, 'public', 'city')
segs = drives.roads_drawn(sys.argv[1])
mere, junction, count = drives.mismatched(city, segs)
print(f'mere joints of two pieces in line: {count[0]}, {len(mere)} change surface there')
print(f'in line through a junction: {count[1]}, {len(junction)} change surface within 4 m of it')
if '--list' in sys.argv:
    for (i, a), (j, b) in mere[:40]: print('  ', np.round(segs[i]['g'].coords[0]), a, b)
