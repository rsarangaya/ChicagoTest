"""Download the map layers used by build_map.py from Overture Maps (public S3, no key).
Usage: python tools/fetch.py <data_dir>      needs: pyarrow"""
import os, sys
from concurrent.futures import ThreadPoolExecutor
import pyarrow.compute as pc, pyarrow.dataset as ds, pyarrow.fs as fs, pyarrow.parquet as pq

RELEASE = "overturemaps-us-west-2/release/2026-12-16.0/"
W, E, S, N = -87.70, -87.52, 41.83, 41.95
LAYERS = dict(building="buildings/type=building", part="buildings/type=building_part",
              seg="transportation/type=segment", water="base/type=water", landuse="base/type=land_use",
              land="base/type=land", infra="base/type=infrastructure")
out = sys.argv[1]
os.makedirs(out, exist_ok=True)
opts = dict(anonymous=True, region="us-west-2")
if os.environ.get("HTTPS_PROXY"): opts["proxy_options"] = os.environ["HTTPS_PROXY"]
if os.environ.get("SSL_CERT_FILE"): opts["tls_ca_file_path"] = os.environ["SSL_CERT_FILE"]
s3 = fs.S3FileSystem(**opts)
f = lambda a: pc.field("bbox", a)
box = (f("xmax") > W) & (f("xmin") < E) & (f("ymax") > S) & (f("ymin") < N)

def get(item):
    name, path = item
    t = ds.dataset(f"{RELEASE}theme={path}/", filesystem=s3, format="parquet").to_table(filter=box)
    pq.write_table(t, f"{out}/d_{name}.parquet", compression="zstd")
    print(name, t.num_rows, flush=True)

with ThreadPoolExecutor(7) as ex: list(ex.map(get, LAYERS.items()))
