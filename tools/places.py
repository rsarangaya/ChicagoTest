"""Businesses for the map, from Overture places: tools/places.json, by region of public/city/index.json.
Usage: python tools/places.py <data_dir> <centerlines.json>   (reads <data_dir>/d_place.parquet; needs pyarrow shapely numpy)
centerlines.json is the City of Chicago's street centre lines (see tools/audit_oneway.py). A point mapped across the
street from its own address (the city's odd and even sides, tools/address_side.py) is mirrored to the address's side:
the same distance from the centre line, so where along the block it stands is the source's, the side the address's.
Then: node tools/bake_shops.mjs, which places them on the map and writes the files the game loads.

A region is {"b": [[brand, x, z]], "s": [[x, z, name]]}: whole metres from the region's corner. b are the brands of
src/brands.json and unbranded gas stations ("gas"); s are other shops with a shop front. Only businesses:
no offices, salons, practitioners or home services, so no private people's names.
Sources of the Overture records: see public/city/PLACES-LICENSE.txt."""
import collections, json, math, os, re, sys
import numpy as np, pyarrow.parquet as pq, shapely
from address_side import Streets

# a point this near the centre line is on the roadway and says nothing about a side; one this far off belongs to
# something else than the block its address names (an airport terminal, a mall)
ON_ROAD, TOO_FAR = 4.0, 35.0

LON, LAT, KX, KZ, REGION = -87.626, 41.889, 82873.0, 111080.0, 2048
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
FOOD = {"restaurant", "casual_eatery", "fast_food_restaurant", "coffee_shop", "cafe", "food_service", "smoothie_juice_bar"}
RETAIL = {"food_and_beverage_store", "convenience_store", "pharmacy_and_drug_store", "discount_store", "department_store",
          "hardware_home_and_garden_store", "vehicle_parts_store", "warehouse_club_store", "shopping", "specialty_store",
          "electronics_store", "fashion_and_apparel_store", "office_supply_store"}
CATEGORIES = {"gas": {"gas_station", "fueling_station", "truck_gas_station"}, "food": FOOD, "store": RETAIL,
              "bank": {"bank_or_credit_union"}, "mail": {"shipping_or_delivery_service", "printing_service"}}
# other shops: what has a shop front, and what is named after a business rather than a person
SHOPS = FOOD | {"bar", "food_and_beverage_store", "convenience_store", "pharmacy_and_drug_store", "bank_or_credit_union",
                "hardware_home_and_garden_store", "books_music_and_video_store", "discount_store", "department_store",
                "office_supply_store", "animal_and_pet_store", "second_hand_store", "sporting_goods_store", "laundry_service",
                "movie_theater", "brewery", "auto_dealer", "vehicle_parts_store", "musical_instrument_and_pro_audio_store"}
PERSON = re.compile(r"\b(dds|dmd|md|phd|esq|cpa|lcsw|realtor|consultant|by [A-Z]\w+)\b", re.I)
SHOP_CONFIDENCE, BRAND_CONFIDENCE = 0.93, 0.6

def clean(name):
    name = re.split(r" [-|@] |, | \(", name.strip())[0]
    return name if len(name) <= 24 else name[:24].rsplit(" ", 1)[0].rstrip(" &-")

# Hospitals with inpatient or emergency care in and just around the city, one per campus: the name on the sign,
# a point in the main building (x east, z south, m), the mapped emergency entrance if there is one, and whether blue
# H road signs lead to it (not to the second of two neighbours). Curated from Overture places (hospital categories)
# and the mapped hospital buildings and grounds; closed ones are left out (Weiss, West Suburban, St. Elizabeth,
# Chicago Lakeshore, Kindred Lakeshore). Institutions only: never a person's practice.
HOSPITALS = [
    ("Northwestern Memorial Hospital", (397, -623), None, True),
    ("Lurie Children's Hospital", (342, -807), None, False),
    ("Shirley Ryan AbilityLab", (649, -717), None, False),
    ("Insight Hospital", (389, 4682), (316, 4679), True),
    ("Rush University Medical Center", (-3448, 1587), None, True),
    ("Stroger Hospital of Cook County", (-3968, 1864), None, False),
    ("UI Health", (-3690, 2143), None, True),
    ("Jesse Brown VA Medical Center", (-4290, 2078), None, False),
    ("Mount Sinai Hospital", (-5602, 3022), None, True),
    ("Schwab Rehabilitation Hospital", (-5730, 2970), None, False),
    ("Saint Anthony Hospital", (-5956, 3760), None, True),
    ("Advocate Illinois Masonic", (-2186, -5216), (-2166, -5267), True),
    ("Saint Joseph Hospital", (-945, -4986), None, True),
    ("Thorek Memorial Hospital", (-2125, -7331), None, True),
    ("Thorek Andersonville", (-3697, -9325), None, True),
    ("Swedish Hospital", (-5982, -9566), (-5959, -9592), True),
    ("Kindred Hospital North", (-5550, -8059), None, True),
    ("Kindred Hospital Central", (-8479, -5692), None, True),
    ("Community First Medical Center", (-11747, -6271), None, True),
    ("Chicago-Read Mental Health Center", (-14397, -7341), None, True),
    ("Resurrection Medical Center", (-15507, -10948), None, True),
    ("Shriners Children's Chicago", (-13840, -3440), None, True),
    ("Saint Mary of Nazareth Hospital", (-4742, -1491), (-4748, -1521), True),
    ("Humboldt Park Health", (-6075, -1308), None, True),
    ("Garfield Park Behavioral Hospital", (-7806, -213), None, True),
    ("Hartgrove Behavioral Health", (-11720, 2532), None, True),
    ("Loretto Hospital", (-11398, 1877), None, True),
    ("RML Specialty Hospital", (-7150, 1558), None, True),
    ("Rush Oak Park Hospital", (-14674, 1120), None, True),
    ("Saint Francis Hospital", (-4755, -15078), None, True),
    ("University of Chicago Medical Center", (1746, 10883), None, True),
    ("Comer Children's Hospital", (1775, 10965), None, False),
    ("Provident Hospital of Cook County", (1048, 9586), None, True),
    ("Saint Bernard Hospital", (-584, 12264), None, True),
    ("La Rabida Children's Hospital", (4531, 12395), None, True),
    ("Holy Cross Hospital", (-5524, 13330), None, True),
    ("Jackson Park Hospital", (3384, 14588), None, True),
    ("South Shore Hospital", (4706, 15500), None, True),
    ("Trinity Hospital", (4877, 18039), None, True),
    ("Little Company of Mary Hospital", (-5544, 18474), None, True),
    ("Roseland Community Hospital", (39, 21848), None, True),
]

# no emergency department: the name only, no EMERGENCY entrance and no H road signs
NO_EMERGENCY = {"Shirley Ryan AbilityLab", "Schwab Rehabilitation Hospital", "Kindred Hospital North", "Kindred Hospital Central",
                "RML Specialty Hospital", "Chicago-Read Mental Health Center", "Hartgrove Behavioral Health",
                "Garfield Park Behavioral Hospital", "Shriners Children's Chicago", "La Rabida Children's Hospital"}


def main(data, centre):
    streets = Streets(centre)
    moved = collections.Counter()
    brands = [(b[0], re.compile(b[5], re.I), CATEGORIES[b[6]]) for b in json.load(open(os.path.join(ROOT, "src/brands.json")))]
    index = json.load(open(os.path.join(ROOT, "public/city/index.json")))
    regions = {(r[0], r[1]) for r in index["regions"]}
    T = pq.read_table(os.path.join(data, "d_place.parquet"),
                      columns=["names", "brand", "basic_category", "confidence", "operating_status", "addresses", "geometry"])
    g = shapely.from_wkb(T["geometry"].to_numpy(zero_copy_only=False))
    X, Z = (shapely.get_x(g) - LON) * KX, (LAT - shapely.get_y(g)) * KZ
    rows = T.drop_columns(["geometry"]).to_pylist()
    found = []   # (priority, brand or "", name, x, z)
    for i, r in enumerate(rows):
        conf, cat, status = r["confidence"] or 0, r["basic_category"], r["operating_status"]
        if status in ("permanently_closed", "temporarily_closed") or conf < BRAND_CONFIDENCE: continue
        x, z = float(X[i]), float(Z[i])
        at = streets.locate(((r["addresses"] or [{}])[0] or {}).get("freeform"), x, z)
        turned = bool(at) and -TOO_FAR <= at[1] <= -ON_ROAD and at[0] <= TOO_FAR
        if turned: x, z = x - 2 * at[1] * at[4], z - 2 * at[1] * at[5]
        if (math.floor(x / REGION), math.floor(z / REGION)) not in regions: continue
        name = ((r["names"] or {}).get("primary") or "").strip()
        brand = (((r["brand"] or {}).get("names") or {}).get("primary") or "")
        if not name: continue
        key = next((k for k, rx, cats in brands if cat in cats and (rx.search(name) or (brand and rx.search(brand)))), "")
        if not key and cat in CATEGORIES["gas"]: key = "gas"
        if not key:
            address = ((r["addresses"] or [{}])[0] or {}).get("freeform") or ""
            if (cat not in SHOPS or conf < SHOP_CONFIDENCE or status != "open" or not re.match(r"\d", address)
                    or re.search(r"\bapt\b", address, re.I) or PERSON.search(name)): continue
        # named gas stations before "gas", brands before other shops, then by confidence
        found.append(((3 if key and key != "gas" else 2 if key else 1) + conf, key, clean(name), x, z))
        if turned: moved[x, z] = 1
    found.sort(key=lambda f: -f[0])
    seen = collections.defaultdict(list)   # 40 m cells
    out = {r: {"b": [], "s": []} for r in regions}
    for name, (x, z), er, signed in HOSPITALS:
        r = math.floor(x / REGION), math.floor(z / REGION)
        if r not in regions:
            print("hospital off the map:", name)
            continue
        ox, oz = r[0] * REGION, r[1] * REGION
        out[r].setdefault("h", []).append([x - ox, z - oz, name, er[0] - ox if er else None, er[1] - oz if er else None, int(signed and name not in NO_EMERGENCY), int(name not in NO_EMERGENCY)])
    counts = collections.Counter()
    gas_keys = {b[0] for b in json.load(open(os.path.join(ROOT, "src/brands.json"))) if b[6] == "gas"} | {"gas"}
    for _, key, name, x, z in found:
        if key in gas_keys: ident, reach = "gas", 60
        elif key: ident, reach = key, 40
        else: ident, reach = re.sub(r"\W", "", name.lower())[:10], 40
        cx, cz = int(x // 64), int(z // 64)
        if any(o == ident and math.hypot(x - a, z - b) < reach
               for i in (-1, 0, 1) for j in (-1, 0, 1) for o, a, b in seen.get((cx + i, cz + j), ())): continue
        seen[cx, cz].append((ident, x, z))
        moved["kept"] += moved[x, z] if (x, z) in moved else 0
        rx, rz = math.floor(x / REGION), math.floor(z / REGION)
        lx, lz = min(REGION - 1, round(x - rx * REGION)), min(REGION - 1, round(z - rz * REGION))
        if key: out[rx, rz]["b"].append([key, lx, lz])
        elif name: out[rx, rz]["s"].append([lx, lz, name])
        counts[key or "(shop)"] += 1
    for d in out.values():
        for k in ("b", "s"): d[k].sort(key=lambda v: (v[-1] if k == "s" else v[2], v[1]))
    path = os.path.join(ROOT, "tools/places.json")
    with open(path, "w") as f:
        f.write("{\n" + ",\n".join(f'"{rx}_{rz}":' + json.dumps(out[rx, rz], separators=(",", ":"), ensure_ascii=False) for rx, rz in sorted(out)) + "\n}\n")
    total = os.path.getsize(path)
    print(dict(counts.most_common()))
    print("moved to their address's side of the street:", moved["kept"])
    print("gas stations", sum(counts[k] for k in gas_keys), "brands", sum(v for k, v in counts.items() if k not in ("(shop)", "gas")),
          "shops", counts["(shop)"], "regions", len(out), "KB", total // 1000)

if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
