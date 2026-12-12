# GF Berlin

A free, public map of gluten free and dairy free places in Berlin. Mobile first, no accounts, no tracking, no paid services.

## Stack
Vite, vanilla TypeScript, MapLibre GL, OpenFreeMap tiles, data from OpenStreetMap (Geofabrik extract + osmium). Hosted on Cloudflare Workers static assets.

## Develop
```
brew install osmium-tool        # or apt-get install osmium-tool
npm install
npm run data                    # downloads Geofabrik Berlin (~100 MB, cached in work/) and writes public/places.geojson
npm run dev                     # or: npm run build && npm run preview
```
`public/places.geojson` is generated and gitignored. Overpass is never used.

## Deploy (Cloudflare)
`.github/workflows/daily.yml` rebuilds the data daily (04:17 UTC), on push to main, and on demand, then deploys with wrangler. It needs two repository secrets: `CLOUDFLARE_API_TOKEN` (Edit Cloudflare Workers template) and `CLOUDFLARE_ACCOUNT_ID`. A guard fails the run if the place count drops more than 30% vs `data/last-count.txt`. Bump that file now and then.

## Data and licence
Place data (c) OpenStreetMap contributors, available under the [Open Database Licence (ODbL)](https://www.openstreetmap.org/copyright). Map tiles by [OpenFreeMap](https://openfreemap.org), (c) [OpenMapTiles](https://openmaptiles.org). Address search by [Photon](https://photon.komoot.io) (Komoot), also OSM data. Code is yours to license as you like.

Dietary tags are community sourced and can be out of date. Always confirm with staff, especially for coeliac needs. Fix a place with "Fix on OpenStreetMap" in the app.

## Privacy
Saved places live in your browser (localStorage). Location is only requested when you tap the locate button and is never stored or sent anywhere. Address search sends your query to Photon.
