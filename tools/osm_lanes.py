"""tools/osm_lanes.tsv from OpenStreetMap (ODbL), through the planet file on the AWS Open Data registry:
  python3 tools/osm_lanes.py <sources.parquet> <tags.json>
sources.parquet: id and sources of the Overture road segments; tags.json: {way id: tags} of those ways (read with
`osmium getid` from the planet file's ways section)."""
import csv, json, os, sys
import pyarrow.parquet as pq

def num(v):
    try: return max(0, int(float(v.split(";")[0])))
    except (ValueError, AttributeError): return ""

def main():
    tags = json.load(open(sys.argv[2]))
    t = pq.read_table(sys.argv[1])
    out = csv.writer(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "osm_lanes.tsv"), "w"), delimiter="\t", lineterminator="\n")
    out.writerow("id from to lanes forward backward both".split())
    n = 0
    for sid, sources in zip(t.column("id").to_pylist(), t.column("sources").to_pylist()):
        for s in sources or []:
            r = s.get("record_id") or ""
            if not r.startswith("w"): continue
            g = tags.get(r[1:].split("@")[0])
            if not g or not any(k in g for k in ("lanes", "lanes:forward", "lanes:backward")): continue
            a, b = s.get("between") or (0, 1)
            out.writerow([sid, round(a, 4), round(b, 4)] + [num(g[k]) if k in g else "" for k in ("lanes", "lanes:forward", "lanes:backward", "lanes:both_ways")])
            n += 1
    print(n, "rows")

if __name__ == "__main__": main()
