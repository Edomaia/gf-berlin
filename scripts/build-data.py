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
            if not kind:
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
            name = p.get("name") or p.get("brand") or ""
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
            cuisines = [c.strip().lower().replace(" ", "_") for c in (p.get("cuisine") or "").split(";") if c.strip()]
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
