"""The City of Chicago's own surveys, from its open data portal (data.cityofchicago.org, no key): curb lines (2010),
sidewalks (2011) and building footprints (storeys, year built). Called by fetch.py; needs pyarrow, shapely, pyshp, pyproj.
The downloads are kept in <data_dir>/raw/ and turned into d_curb, d_walk and d_cityfoot.parquet (lon/lat)."""
import json, os, shutil, sys, tempfile, time, urllib.request, zipfile
import pyarrow as pa, pyarrow.parquet as pq
import shapely

PORTAL = "https://data.cityofchicago.org"
ZIPS = dict(curb=("5gv8-ktcg", "A_RxNjSuXC1kIFbyvDqZS09NXsAUBhCxvd7tqvSvNtA"), walk=("77cn-6x4c", "g5qbOi33sDCVdhnb0mMAOowodgYTP7HYLT8Ymypxw1c"))
FOOT = "syp8-uezg"
PAGE = 40000

def get(url, path):
    for go in range(4):
        try:
            with urllib.request.urlopen(url, timeout=600) as r, open(path + ".part", "wb") as f: shutil.copyfileobj(r, f)
            return os.replace(path + ".part", path)
        except OSError as e:
            if go == 3: raise
            print("retrying", e, flush=True); time.sleep(5 * (go + 1))

def write(path, geoms, **cols):
    b = shapely.bounds(geoms)
    bbox = pa.StructArray.from_arrays([pa.array(b[:, i]) for i in (0, 2, 1, 3)], ["xmin", "xmax", "ymin", "ymax"])
    pq.write_table(pa.table(dict(geometry=pa.array(shapely.to_wkb(geoms), pa.binary()), bbox=bbox, **cols)), path + ".part", compression="zstd", row_group_size=20000)
    os.replace(path + ".part", path)
    print(os.path.basename(path), len(geoms), flush=True)

def shapes(out, name):
    """One of the zipped shapefiles (Illinois East, US feet) as lon/lat geometry."""
    final = f"{out}/d_{name}.parquet"
    if os.path.exists(final): return print(name, "already there", flush=True)
    import numpy as np, pyproj, shapefile
    raw = f"{out}/raw"; os.makedirs(raw, exist_ok=True)
    z = f"{raw}/{name}.zip"
    ident, blob = ZIPS[name]
    if not os.path.exists(z): get(f"{PORTAL}/api/views/{ident}/files/{blob}?download=true", z)
    T = pyproj.Transformer.from_crs(3435, 4326, always_xy=True)
    with tempfile.TemporaryDirectory(dir=raw) as d:
        with zipfile.ZipFile(z) as f:
            base = next(n for n in f.namelist() if n.lower().endswith(".shp"))[:-4]
            for ext in ("shp", "shx", "dbf"):
                with f.open(f"{base}.{ext}") as src, open(f"{d}/a.{ext}", "wb") as dst: shutil.copyfileobj(src, dst)
        coords, sizes, owner = [], [], []
        with shapefile.Reader(f"{d}/a") as r:
            for k, s in enumerate(r.iterShapes()):
                ends = [*s.parts, len(s.points)]
                for i, j in zip(ends, ends[1:]):
                    if j - i >= (4 if name == "walk" else 2):
                        coords.extend(p[:2] for p in s.points[i:j]); sizes.append(j - i); owner.append(k)
    xy = np.array(coords)
    xy = np.column_stack(T.transform(xy[:, 0], xy[:, 1]))
    idx = np.repeat(np.arange(len(sizes)), sizes)
    if name == "walk":   # rings; a hole runs the other way round and is kept as its own polygon, flagged
        rings = shapely.linearrings(xy, indices=idx)
        write(final, shapely.polygons(rings), hole=pa.array(shapely.is_ccw(rings)))
    else: write(final, shapely.linestrings(xy, indices=idx))

def footprints(out):
    final = f"{out}/d_cityfoot.parquet"
    if os.path.exists(final): return print("cityfoot already there", flush=True)
    raw = f"{out}/raw/foot"; os.makedirs(raw, exist_ok=True)
    geoms, stories, year = [], [], []
    for page in range(100):
        path = f"{raw}/{page:02d}.json"
        if not os.path.exists(path):
            get(f"{PORTAL}/resource/{FOOT}.json?$select=the_geom,stories,year_built&$order=:id&$limit={PAGE}&$offset={page * PAGE}", path)
        rows = json.load(open(path))
        for r in rows:
            g = r.get("the_geom")
            if not g: continue
            polys = g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]
            for p in polys:
                if len(p[0]) >= 4:
                    geoms.append(shapely.Polygon(p[0])); stories.append(int(float(r.get("stories") or 0))); year.append(int(float(r.get("year_built") or 0)))
        print("footprints page", page, len(rows), flush=True)
        if len(rows) < PAGE: break
    write(final, geoms, stories=pa.array(stories, pa.int16()), year_built=pa.array(year, pa.int16()))

def fetch(out):
    shapes(out, "curb"); shapes(out, "walk"); footprints(out)

if __name__ == "__main__": fetch(sys.argv[1])
