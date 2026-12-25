"""Businesses for the map, from Overture places: tools/places.json, by region of public/city/index.json.
Usage: python tools/places.py <data_dir>      (reads <data_dir>/d_place.parquet; needs pyarrow shapely numpy)
Then: node tools/bake_shops.mjs, which places them on the map and writes the files the game loads.

A region is {"b": [[brand, x, z]], "s": [[x, z, name]]}: whole metres from the region's corner. b are the brands of
src/brands.json and unbranded gas stations ("gas"); s are other shops with a shop front. Only businesses:
no offices, salons, practitioners or home services, so no private people's names.
Sources of the Overture records: see public/city/PLACES-LICENSE.txt."""
import collections, json, math, os, re, sys
import numpy as np, pyarrow.parquet as pq, shapely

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

def main(data):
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
    found.sort(key=lambda f: -f[0])
    seen = collections.defaultdict(list)   # 40 m cells
    out = {r: {"b": [], "s": []} for r in regions}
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
        rx, rz = math.floor(x / REGION), math.floor(z / REGION)
        lx, lz = min(REGION - 1, round(x - rx * REGION)), min(REGION - 1, round(z - rz * REGION))
        if key: out[rx, rz]["b"].append([key, lx, lz])
        elif name: out[rx, rz]["s"].append([lx, lz, name])
        counts[key or "(shop)"] += 1
    for d in out.values():
        for k in d: d[k].sort(key=lambda v: (v[-1] if k == "s" else v[2], v[1]))
    path = os.path.join(ROOT, "tools/places.json")
    with open(path, "w") as f:
        f.write("{\n" + ",\n".join(f'"{rx}_{rz}":' + json.dumps(out[rx, rz], separators=(",", ":"), ensure_ascii=False) for rx, rz in sorted(out)) + "\n}\n")
    total = os.path.getsize(path)
    print(dict(counts.most_common()))
    print("gas stations", sum(counts[k] for k in gas_keys), "brands", sum(v for k, v in counts.items() if k not in ("(shop)", "gas")),
          "shops", counts["(shop)"], "regions", len(out), "KB", total // 1000)

if __name__ == "__main__":
    main(sys.argv[1])
