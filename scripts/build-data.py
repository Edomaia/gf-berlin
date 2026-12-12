#!/usr/bin/env python3
"""Build public/places.geojson from the Geofabrik Berlin extract (OSM only).

Usage: python3 scripts/build-data.py [--no-download]
Reuses work/berlin.osm.pbf if it exists (set GF_PBF to point elsewhere).
"""
import json, os, subprocess, sys, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORK = os.path.join(ROOT, "work")
PBF = os.environ.get("GF_PBF") or os.path.join(WORK, "berlin.osm.pbf")
DIET = os.path.join(WORK, "diet.osm.pbf")
SEQ = os.path.join(WORK, "diet.geojsonseq")
OUT = os.path.join(ROOT, "public", "places.geojson")
URL = "https://download.geofabrik.de/europe/germany/berlin-latest.osm.pbf"
POS = {"yes", "only", "limited"}
POS2 = {"yes", "only"}
ALLOW = {"restaurant", "cafe", "fast_food", "bakery", "ice_cream", "pub", "bar", "biergarten", "food_court",
         "supermarket", "convenience", "deli", "pastry", "confectionery", "greengrocer", "health_food", "organic",
         "canteen", "tea", "kiosk"}
CUISINE_FIX = {"noodles": "noodle", "italian_pizza": "pizza", "arabic": "middle_eastern", "coffe_shop": "coffee_shop"}
RANK = {"none": 0, "limited": 1, "yes": 2, "only": 3}


def run(*cmd):
    subprocess.run(cmd, check=True)


def fetch():
    os.makedirs(WORK, exist_ok=True)
    if not os.path.exists(PBF):
        print("downloading", URL)
        req = urllib.request.Request(URL, headers={"User-Agent": "gf-berlin-map/1.0"})
        with urllib.request.urlopen(req) as r, open(PBF, "wb") as f:
            while chunk := r.read(1 << 20):
                f.write(chunk)
    run("osmium", "tags-filter", "-O", PBF, "nwr/diet:gluten_free", "nwr/diet:vegan",
        "nwr/diet:lactose_free", "nwr/diet:dairy_free", "-o", DIET)
    run("osmium", "export", "-O", DIET, "-f", "geojsonseq", "--geometry-types=point,polygon",
        "--add-unique-id=type_id", "-o", SEQ)


def centroid(g):
    if g["type"] == "Point":
        return g["coordinates"]
    ring = g["coordinates"][0] if g["type"] == "Polygon" else g["coordinates"][0][0]
    n = len(ring)
    return [sum(p[0] for p in ring) / n, sum(p[1] for p in ring) / n]


def osm_id(raw):
    """osmium type_id: n123 / w123 / r123, or a<area id> for polygons."""
    if not raw:
        return None
    raw = str(raw)
    t, num = raw[0], int(raw[1:])
    if t == "n":
        return f"node/{num}"
    if t == "w":
        return f"way/{num}"
    if t == "r":
        return f"relation/{num}"
    if t == "a":
        return f"way/{num // 2}" if num % 2 == 0 else f"relation/{(num - 1) // 2}"
    return None


def level(v):
    return v if v in POS else "none"


def load_google_ids():
    """data/google-ids.json (from scripts/match-google.py): keep only confident matches."""
    try:
        with open(os.path.join(ROOT, "data", "google-ids.json"), encoding="utf-8") as fh:
            return {k: v["g"] for k, v in json.load(fh).items() if v.get("g") and v.get("conf") == "high"}
    except FileNotFoundError:
        return {}


def norm_name(s):
    import re, unicodedata
    s = unicodedata.normalize("NFD", s.lower().replace("ß", "ss"))
    return re.sub(r"[^a-z0-9]+", "", "".join(ch for ch in s if not unicodedata.combining(ch)))


def meters(a, b):
    import math
    dy = (a[1] - b[1]) * 111320
    dx = (a[0] - b[0]) * 111320 * math.cos(math.radians(a[1]))
    return math.hypot(dx, dy)


def merge_dupes(feats):
    """Same normalised name within 60 m: keep the richest record, take the stronger diet flags."""
    groups = {}
    for f in feats:
        groups.setdefault(norm_name(f["properties"]["name"]), []).append(f)
    out = []
    for fs in groups.values():
        clusters = []
        for f in fs:
            c = f["geometry"]["coordinates"]
            for cl in clusters:
                if meters(c, cl[0]["geometry"]["coordinates"]) <= 60:
                    cl.append(f)
                    break
            else:
                clusters.append([f])
        for cl in clusters:
            best = max(cl, key=lambda f: (len(f["properties"]), f["properties"]["id"].startswith("node/")))
            bp = best["properties"]
            for f in cl:
                if f is best:
                    continue
                o = f["properties"]
                for k in ("gf", "vegan"):
                    if RANK[o[k]] > RANK[bp[k]]:
                        bp[k] = o[k]
                bp["df"] = bp["df"] or o["df"]
                for k, v in o.items():
                    bp.setdefault(k, v)
            bp["gfOnly"] = bp["gf"] == "only"
            bp["veganOnly"] = bp["vegan"] == "only"
            out.append(best)
    return out


def build():
    gids = load_google_ids()
    out = []
    with open(SEQ, encoding="utf-8") as fh:
        for line in fh:
            line = line.replace("\x1e", "").strip()
            if not line:
                continue
            f = json.loads(line)
            p = f["properties"]
            kind = "amenity" if "amenity" in p else "shop" if "shop" in p else None
            if not kind or p[kind] not in ALLOW:
                continue
            gf = level(p.get("diet:gluten_free"))
            vegan = level(p.get("diet:vegan"))
            df = p.get("diet:lactose_free") in POS2 or p.get("diet:dairy_free") in POS2
            if gf == "none" and vegan == "none" and not df:
                continue
            fid = osm_id(f.get("id") or p.get("@id"))
            if not fid:
                continue
            lon, lat = centroid(f["geometry"])
            street = " ".join(x for x in (p.get("addr:street"), p.get("addr:housenumber")) if x)
            pc = p.get("addr:postcode", "")
            address = ", ".join(x for x in (street, pc) if x)
            name = (p.get("name") or p.get("brand") or "").split(";")[0].strip()
            if not name:
                continue
            props = {
                "id": fid,
                "name": name,
                "kind": kind,
                "type": p[kind],
                "gf": gf,
                "df": df,
                "vegan": vegan,
                "gfOnly": gf == "only",
                "veganOnly": vegan == "only",
                "isShop": kind == "shop" and p["shop"] in ("supermarket", "convenience"),
            }
            cuisines = []
            for c in (p.get("cuisine") or "").split(";"):
                c = c.strip().lower().replace(" ", "_")
                c = CUISINE_FIX.get(c, c)
                if c and c not in cuisines:
                    cuisines.append(c)
            if cuisines:
                props["cuisines"] = cuisines
            if fid in gids:
                props["googleId"] = gids[fid]
            for key, val in (
                ("hours", p.get("opening_hours")),
                ("website", p.get("website") or p.get("contact:website") or p.get("url")),
                ("phone", p.get("phone") or p.get("contact:phone")),
                ("address", address),
                ("district", p.get("addr:suburb")),
            ):
                if val:
                    props[key] = val
            out.append({"type": "Feature", "properties": props,
                        "geometry": {"type": "Point", "coordinates": [round(lon, 6), round(lat, 6)]}})
    out = merge_dupes(out)
    out.sort(key=lambda x: x["properties"]["id"])
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump({"type": "FeatureCollection", "features": out}, fh, ensure_ascii=False, separators=(",", ":"))
    n_gf = sum(1 for x in out if x["properties"]["gf"] != "none")
    n_both = sum(1 for x in out if x["properties"]["gf"] != "none" and (x["properties"]["df"] or x["properties"]["vegan"] != "none"))
    print(f"wrote {len(out)} places ({n_gf} GF, {n_both} GF + DF/vegan)")
    with open(os.path.join(WORK, "count.txt"), "w") as fh:
        fh.write(str(len(out)))


if __name__ == "__main__":
    if "--no-download" not in sys.argv:
        fetch()
    build()
