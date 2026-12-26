"""Download the map layers used by build_map.py from Overture Maps (public S3, no key) for the whole city.
Usage: python tools/fetch.py <data_dir> [layer ...]      needs: pyarrow
The City of Chicago's curbs, sidewalks and footprints follow (tools/survey.py); "survey" asks for those alone.
Each layer is streamed to <data_dir>/d_<layer>.parquet; layers already there are skipped, so it can be re-run."""
import os, sys
from concurrent.futures import ThreadPoolExecutor
import pyarrow.compute as pc, pyarrow.dataset as ds, pyarrow.fs as fs, pyarrow.parquet as pq

RELEASE = "overturemaps-us-west-2/release/2026-12-16.0/"
W, E, S, N = -87.95, -87.52, 41.64, 42.03
# layer: (path, columns)
LAYERS = dict(
    division=("divisions/type=division_area", "id names subtype country region geometry bbox"),
    hood=("divisions/type=division", "id names subtype country region geometry bbox"),
    hoodarea=("divisions/type=division_area", "id division_id names subtype country region geometry bbox"),
    building=("buildings/type=building", "id names class subtype height num_floors min_height min_floor is_underground facade_color roof_shape roof_height has_parts geometry bbox"),
    part=("buildings/type=building_part", "id building_id names height num_floors min_height min_floor is_underground facade_color roof_shape roof_height geometry bbox"),
    seg=("transportation/type=segment", "id names class subclass subtype connectors road_flags rail_flags level_rules access_restrictions destinations routes speed_limits geometry bbox"),
    water=("base/type=water", "id names class subtype geometry bbox"),
    landuse=("base/type=land_use", "id names class subtype geometry bbox"),
    land=("base/type=land", "id names class subtype geometry bbox"),
    infra=("base/type=infrastructure", "id names class subtype geometry bbox"),
    parking=("base/type=infrastructure", "id class geometry bbox level source_tags"))


def main():
    out = sys.argv[1]
    os.makedirs(out, exist_ok=True)
    opts = dict(anonymous=True, region="us-west-2")
    if os.environ.get("HTTPS_PROXY"): opts["proxy_options"] = os.environ["HTTPS_PROXY"]
    if os.environ.get("SSL_CERT_FILE"): opts["tls_ca_file_path"] = os.environ["SSL_CERT_FILE"]
    s3 = fs.S3FileSystem(**opts)
    f = lambda a: pc.field("bbox", a)
    box = (f("xmax") > W) & (f("xmin") < E) & (f("ymax") > S) & (f("ymin") < N)

    def get(name):
        path, cols = LAYERS[name]
        final = f"{out}/d_{name}.parquet"
        if os.path.exists(final): return print(name, "already there", flush=True)
        d = ds.dataset(f"{RELEASE}theme={path}/", filesystem=s3, format="parquet")
        cols = [c for c in cols.split() if c in d.schema.names]
        keep = box
        if name == "division": keep = box & (pc.field("subtype") == "locality")
        if name == "parking": keep = box & (pc.field("class") == "parking")
        if name.startswith("hood"): keep = box & pc.field("subtype").isin(["neighborhood", "macrohood", "microhood"])
        scan = d.scanner(columns=cols, filter=keep, batch_size=20000, batch_readahead=4, fragment_readahead=2)
        n = 0
        with pq.ParquetWriter(final + ".part", scan.projected_schema, compression="zstd") as w:
            for b in scan.to_batches():
                if b.num_rows: w.write_batch(b); n += b.num_rows
        os.replace(final + ".part", final)
        print(name, n, flush=True)

    want = sys.argv[2:] or [*LAYERS, "survey"]
    with ThreadPoolExecutor(3) as ex: list(ex.map(get, [n for n in want if n != "survey"]))
    if "survey" in want:
        import survey
        survey.fetch(out)


if __name__ == "__main__": main()
