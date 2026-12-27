"""Which side of its street an address is on, from the City of Chicago's street centre lines (data.cityofchicago.org,
pr57-gg9e: per block the address range and the parity, odd or even, of each side)."""
import collections, json, math, re
from audit_oneway import W, squash, CELL

ADDRESS = re.compile(r"^\s*(\d+)(?:-\d+)?\s+(North|South|East|West|N|S|E|W)\b\.?\s+(.+)", re.I)
KINDS = {"ST", "STREET", "AVE", "AV", "AVENUE", "RD", "ROAD", "DR", "DRIVE", "BLVD", "BOULEVARD", "PL", "PLACE", "CT", "COURT",
         "PKWY", "PARKWAY", "HWY", "HIGHWAY", "LN", "LANE", "TER", "TERRACE", "PLZ", "PLAZA", "SQ", "WAY"}

class Streets:
    def __init__(self, path):
        self.blocks = collections.defaultdict(list)   # (direction, name) -> (lo, hi, side (+1 right of the line), points)
        for r in json.load(open(path)):
            if r.get("status") != "N" or not r.get("street_nam") or not r.get("pre_dir"): continue
            pts = [W(*p[:2]) for part in r["the_geom"]["coordinates"] for p in part]
            for side, k in ((-1, "l"), (1, "r")):
                lo, hi = int(r.get(f"{k}_f_add") or 0), int(r.get(f"{k}_t_add") or 0)
                if hi and r.get(f"{k}_parity") in ("E", "O"):
                    self.blocks[r["pre_dir"], squash(r["street_nam"])].append((min(lo, hi), max(lo, hi), side, 0 if r[f"{k}_parity"] == "E" else 1, pts))

    def parse(self, address):
        """(number, direction, street key) of an address such as "1234 N Clark St, Chicago", or None."""
        m = ADDRESS.match(address or "")
        if not m: return None
        words = re.split(r"[,#]", m[3])[0].replace(".", " ").upper().split()
        for i, w in enumerate(words):   # the name ends at its kind ("Clark St Suite 2"); Broadway has none
            if i and w in KINDS: words = words[:i]; break
        key = squash(" ".join(words))
        d = m[2][0].upper()
        while (d, key) not in self.blocks and len(words) > 1: words = words[:-1]; key = squash(" ".join(words))
        return (int(m[1]), d, key) if (d, key) in self.blocks else None

    def locate(self, address, x, z):
        """For a point near the block its address names: (metres from the centre line, signed: positive on the address's
        side, negative across the street; foot of the point on the line x, z; unit normal towards the address's side)."""
        a = self.parse(address)
        if not a: return None
        number, d, key = a
        best = None
        for lo, hi, side, odd, pts in self.blocks[d, key]:
            if not lo <= number <= hi or number % 2 != odd: continue
            for (ax, az), (bx, bz) in zip(pts, pts[1:]):
                l = math.hypot(bx - ax, bz - az)
                if l < 0.3: continue
                ux, uz = (bx - ax) / l, (bz - az) / l
                u = max(0.0, min(l, (x - ax) * ux + (z - az) * uz))
                fx, fz = ax + ux * u, az + uz * u
                far = math.hypot(x - fx, z - fz)
                if best is None or far < best[0]:
                    nx, nz = -uz * side, ux * side   # right of the way the line runs (x east, z south) is (-uz, ux)
                    best = far, (x - fx) * nx + (z - fz) * nz, fx, fz, nx, nz
        return best
