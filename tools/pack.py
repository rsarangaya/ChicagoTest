# Compacts src/cta.js (the last step of cta_city.build): track and platform-edge coordinates as small differences,
# unpacked by a few lines appended to the module. python3 tools/pack.py src/cta.js
import json, sys

UNPACK = """// the coordinates above are packed (tools/pack.py): differences in decimetres, and second differences in centimetres
for (const l of LINES) {
  const p = l.pts;
  for (let i = 2; i < p.length; i++) p[i] += p[i - 2];
  for (let i = 0; i < p.length; i++) p[i] /= 10;
}
for (const s of STATIONS) for (const pl of s.platforms) {
  const q = pl.axis;
  for (let i = 2; i < q.length; i++) q[i] += i < 4 ? q[i - 2] : 2 * q[i - 2] - q[i - 4];
  for (let i = 0; i < q.length; i++) q[i] /= 100;
  if (typeof pl.edge === 'number') pl.edge = Array(q.length / 2).fill(pl.edge);
}
"""

def diff(v, k):
    return [x - (v[i - k] if i >= k else 0) for i, x in enumerate(v)]

def pack(path):
    text = open(path).read()
    if "tools/pack.py" in text: return
    out = []
    for line in text.split("\n"):
        if line.startswith("  {"):
            o = json.loads(line.rstrip(","))
            if "pts" in o:
                o["pts"] = diff([round(v * 10) for v in o["pts"]], 2)
            for p in o.get("platforms", []):
                q = [round(v * 100) for v in p["axis"]]
                d = diff(q, 2)
                p["axis"] = d[:4] + diff(d[2:], 2)[2:]
                if len(set(p.get("edge", []))) == 1: p["edge"] = p["edge"][0]
            line = "  " + json.dumps(o, separators=(",", ":"), ensure_ascii=False) + ","
        out.append(line)
    open(path, "w").write("\n".join(out).rstrip("\n") + "\n" + UNPACK)

if __name__ == "__main__":
    pack(sys.argv[1])
