import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { Place } from './types';

const STYLE_LIGHT = 'https://tiles.openfreemap.org/styles/positron';
const STYLE_DARK = 'https://tiles.openfreemap.org/styles/dark';
export const COLORS = { both: '#12a150', gf: '#f59e0b', df: '#7c5cff' };

const EMPTY = { type: 'FeatureCollection', features: [] } as GeoJSON.FeatureCollection;

export interface MapApi {
  map: maplibregl.Map | null;
  setPlaces(places: Place[], saved: Set<string>, mode?: 'gf' | 'df' | 'both'): void;
  setSelected(p: Place | null): void;
  setGeo(p: { lon: number; lat: number } | null): void;
  setUser(p: { lon: number; lat: number; acc: number } | null): void;
  isDark(): boolean;
}

function circlePoly(lon: number, lat: number, meters: number): GeoJSON.Feature {
  const pts: number[][] = [];
  const dLat = meters / 111320;
  const dLon = meters / (111320 * Math.cos((lat * Math.PI) / 180));
  for (let i = 0; i <= 48; i++) {
    const a = (i / 48) * Math.PI * 2;
    pts.push([lon + Math.cos(a) * dLon, lat + Math.sin(a) * dLat]);
  }
  return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [pts] } };
}

export function createMap(
  container: string,
  onPick: (id: string) => void,
  onError: (kind: 'webgl' | 'tiles') => void,
): MapApi {
  const mq = matchMedia('(prefers-color-scheme: dark)');
  let map: maplibregl.Map;
  try {
    map = new maplibregl.Map({
    container,
    style: mq.matches ? STYLE_DARK : STYLE_LIGHT,
    center: [13.405, 52.515],
    zoom: 11.2,
    minZoom: 9,
    maxBounds: [[12.6, 52.1], [14.1, 52.9]],
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    fadeDuration: 100,
    });
  } catch {
    const noop = () => {};
    onError('webgl');
    return { map: null, isDark: () => mq.matches, setPlaces: noop, setSelected: noop, setGeo: noop, setUser: noop };
  }
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');

  let data: GeoJSON.FeatureCollection = EMPTY;
  let sel: GeoJSON.FeatureCollection = EMPTY;
  let geo: GeoJSON.FeatureCollection = EMPTY;
  let acc: GeoJSON.FeatureCollection = EMPTY;
  let userMarker: maplibregl.Marker | null = null;

  const colorExpr: any = ['match', ['get', 'cat'], 'both', COLORS.both, 'gf', COLORS.gf, COLORS.df];

  function addLayers() {
    const dark = mq.matches;
    const ink = dark ? '#f2f3f5' : '#0d0f13';
    const ring = dark ? '#0b0c0f' : '#ffffff';
    const add = (id: string, d: GeoJSON.FeatureCollection, extra: any = {}) => {
      if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: d, ...extra });
    };
    add('places', data, { cluster: true, clusterRadius: 44, clusterMaxZoom: 14 });
    add('sel', sel);
    add('geo', geo);
    add('acc', acc);
    map.addLayer({ id: 'acc-fill', type: 'fill', source: 'acc', paint: { 'fill-color': '#2f7bff', 'fill-opacity': 0.14 } });
    map.addLayer({ id: 'acc-line', type: 'line', source: 'acc', paint: { 'line-color': '#2f7bff', 'line-opacity': 0.35, 'line-width': 1 } });
    map.addLayer({
      id: 'clusters', type: 'circle', source: 'places', filter: ['has', 'point_count'],
      paint: {
        'circle-color': ink, 'circle-opacity': 0.92,
        'circle-radius': ['step', ['coalesce', ['get', 'point_count'], 0], 15, 10, 18, 50, 22, 200, 27],
        'circle-stroke-width': 3, 'circle-stroke-color': ring, 'circle-stroke-opacity': 0.9,
      },
    });
    map.addLayer({
      id: 'cluster-count', type: 'symbol', source: 'places', filter: ['has', 'point_count'],
      layout: { 'text-field': '{point_count_abbreviated}', 'text-font': ['Noto Sans Bold'], 'text-size': 12, 'text-allow-overlap': true },
      paint: { 'text-color': dark ? '#0b0c0f' : '#ffffff' },
    });
    map.addLayer({
      id: 'points', type: 'circle', source: 'places', filter: ['!', ['has', 'point_count']],
      paint: {
        'circle-color': colorExpr,
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, ['case', ['==', ['get', 'ded'], 1], 5.5, 4], 15, ['case', ['==', ['get', 'ded'], 1], 10, 8], 18, ['case', ['==', ['get', 'ded'], 1], 13, 11]],
        'circle-stroke-width': ['case', ['==', ['get', 'saved'], 1], 3, 2],
        'circle-stroke-color': ['case', ['==', ['get', 'saved'], 1], ink, ring],
      },
    });
    map.addLayer({
      id: 'sel-halo', type: 'circle', source: 'sel',
      paint: { 'circle-radius': 18, 'circle-color': colorExpr, 'circle-opacity': 0.25, 'circle-stroke-width': 2, 'circle-stroke-color': ink },
    });
    map.addLayer({
      id: 'sel-dot', type: 'circle', source: 'sel',
      paint: { 'circle-radius': 9, 'circle-color': colorExpr, 'circle-stroke-width': 3, 'circle-stroke-color': ring },
    });
    map.addLayer({
      id: 'geo-dot', type: 'circle', source: 'geo',
      paint: { 'circle-radius': 7, 'circle-color': ring, 'circle-stroke-width': 3, 'circle-stroke-color': ink },
    });
  }

  map.on('style.load', addLayers);
  map.on('error', (e) => { if ((e.error as any)?.name !== 'AbortError') onError('tiles'); });
  mq.addEventListener('change', () => map.setStyle(mq.matches ? STYLE_DARK : STYLE_LIGHT));

  map.on('click', (e) => {
    const r = 14;
    const box: [maplibregl.PointLike, maplibregl.PointLike] = [[e.point.x - r, e.point.y - r], [e.point.x + r, e.point.y + r]];
    const hits = map.queryRenderedFeatures(box, { layers: ['clusters', 'points'] });
    if (!hits.length) return;
    // nearest to the tap
    const f = hits.sort((a, b) => dist(a, e.point) - dist(b, e.point))[0];
    if (f.properties?.cluster_id !== undefined) {
      const src = map.getSource('places') as maplibregl.GeoJSONSource;
      src.getClusterExpansionZoom(f.properties.cluster_id).then((z) => {
        map.easeTo({ center: (f.geometry as any).coordinates, zoom: Math.min(z + 0.5, 18), duration: 450 });
      });
    } else onPick(f.properties!.id);
  });
  function dist(f: any, pt: maplibregl.Point) {
    const p = map.project(f.geometry.coordinates);
    return (p.x - pt.x) ** 2 + (p.y - pt.y) ** 2;
  }
  map.on('mousemove', (e) => {
    map.getCanvas().style.cursor = map.queryRenderedFeatures(e.point, { layers: ['clusters', 'points'] }).length ? 'pointer' : '';
  });

  const set = (id: string, d: GeoJSON.FeatureCollection) => (map.getSource(id) as maplibregl.GeoJSONSource | undefined)?.setData(d);

  return {
    map,
    isDark: () => mq.matches,
    setPlaces(places, saved, mode = 'gf') {
      data = {
        type: 'FeatureCollection',
        features: places.map((p) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
          properties: { id: p.id, cat: p.cat, ded: (mode === 'gf' ? p.gfOnly : mode === 'df' ? p.veganOnly : p.gfOnly || p.veganOnly) ? 1 : 0, saved: saved.has(p.id) ? 1 : 0 },
        })),
      };
      set('places', data);
    },
    setSelected(p) {
      sel = p
        ? { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lon, p.lat] }, properties: { cat: p.cat } }] }
        : EMPTY;
      set('sel', sel);
    },
    setGeo(p) {
      geo = p ? { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lon, p.lat] }, properties: {} }] } : EMPTY;
      set('geo', geo);
    },
    setUser(p) {
      userMarker?.remove();
      userMarker = null;
      acc = p ? { type: 'FeatureCollection', features: [circlePoly(p.lon, p.lat, Math.max(p.acc, 15))] } : EMPTY;
      set('acc', acc);
      if (p) {
        const el = document.createElement('div');
        el.className = 'me';
        el.innerHTML = '<i></i><b></b>';
        userMarker = new maplibregl.Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(map);
      }
    },
  };
}
