#!/usr/bin/env python3
"""Match OSM places to Google place IDs (Places API New, Text Search, IDs Only SKU).

Field mask is strictly `places.id` (free, unlimited). Anything else makes it a paid SKU,
so the script refuses to run with any other mask.

Usage: python3 scripts/match-google.py [--gf-only] [--limit N]
Key: VITE_GOOGLE_MAPS_KEY from .env.local or env. The key is referrer-restricted to localhost,
so we send a Referer header. Results go to data/google-ids.json (place IDs may be stored).
"""
import json, os, sys, time, urllib.request, urllib.error

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "google-ids.json")
FIELD_MASK = "places.id"
assert FIELD_MASK == "places.id", "only the IDs Only field mask is allowed"
DAILY_CAP = 2400  # SearchText cap is 2500/day, keep a margin


def key():
    k = os.environ.get("VITE_GOOGLE_MAPS_KEY")
    if not k:
        for line in open(os.path.join(ROOT, ".env.local")):
            if line.startswith("VITE_GOOGLE_MAPS_KEY="):
                k = line.split("=", 1)[1].strip()
    if not k:
        sys.exit("no key")
    return k


def search(k, p):
    lon, lat = p["geometry"]["coordinates"]
    street = (p["properties"].get("address") or "").split(",")[0]
    body = {
        "textQuery": f'{p["properties"]["name"]} {street} Berlin'.replace("  ", " "),
        "locationBias": {"circle": {"center": {"latitude": lat, "longitude": lon}, "radius": 150.0}},
        "maxResultCount": 3,
    }
    req = urllib.request.Request(
        "https://places.googleapis.com/v1/places:searchText",
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json", "X-Goog-Api-Key": k, "X-Goog-FieldMask": FIELD_MASK, "Referer": "http://localhost/"},
    )
    with urllib.request.urlopen(req, timeout=20) as r:
        return [x["id"] for x in json.load(r).get("places", [])]


def main():
    gf_only = "--gf-only" in sys.argv
    limit = int(sys.argv[sys.argv.index("--limit") + 1]) if "--limit" in sys.argv else None
    feats = json.load(open(os.path.join(ROOT, "public", "places.geojson")))["features"]
    if gf_only:
        feats = [f for f in feats if f["properties"]["gf"] != "none"]
    try:
        db = json.load(open(OUT))
    except FileNotFoundError:
        db = {}
    todo = [f for f in feats if f["properties"]["id"] not in db][:limit]
    calls = 0
    for f in todo:
        if calls >= DAILY_CAP:
            print("daily cap margin reached, stop; rerun tomorrow")
            break
        try:
            ids = search(key(), f)
        except urllib.error.HTTPError as e:
            print("HTTP", e.code, e.read()[:200])
            break
        calls += 1
        db[f["properties"]["id"]] = {
            "g": ids[0] if ids else None,
            "conf": "none" if not ids else "high" if len(ids) == 1 else "low",
        }
        time.sleep(0.05)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    json.dump(db, open(OUT, "w"), indent=0, sort_keys=True, ensure_ascii=False)
    from collections import Counter
    print(f"calls {calls}; total {len(db)};", Counter(v["conf"] for v in db.values()))


if __name__ == "__main__":
    main()
