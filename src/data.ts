import type { Filters, Place } from './types';
import { norm } from './search';

export const TYPE_GROUPS: { key: string; label: string; types: string[] }[] = [
  { key: 'restaurant', label: 'Restaurant', types: ['restaurant'] },
  { key: 'cafe', label: 'Café', types: ['cafe'] },
  { key: 'fast_food', label: 'Fast food', types: ['fast_food', 'food_court'] },
  { key: 'bakery', label: 'Bakery', types: ['bakery', 'pastry', 'confectionery'] },
  { key: 'ice_cream', label: 'Ice cream', types: ['ice_cream'] },
  { key: 'supermarket', label: 'Supermarket', types: ['supermarket', 'convenience'] },
  { key: 'bar', label: 'Bar & pub', types: ['bar', 'pub', 'biergarten'] },
  { key: 'other', label: 'Other', types: [] },
];

export const CUISINE_GROUPS: { key: string; label: string; match: string[] }[] = [
  { key: 'italian', label: 'Italian', match: ['italian', 'pasta'] },
  { key: 'pizza', label: 'Pizza', match: ['pizza'] },
  { key: 'burger', label: 'Burger', match: ['burger'] },
  { key: 'vietnamese', label: 'Vietnamese', match: ['vietnamese'] },
  { key: 'japanese', label: 'Japanese / sushi', match: ['japanese', 'sushi', 'ramen'] },
  { key: 'asian', label: 'Asian', match: ['asian', 'chinese', 'korean', 'noodle', 'bowl'] },
  { key: 'indian', label: 'Indian', match: ['indian'] },
  { key: 'thai', label: 'Thai', match: ['thai'] },
  {
    key: 'middle_eastern',
    label: 'Middle Eastern',
    match: ['middle_eastern', 'arab', 'lebanese', 'falafel', 'kebab', 'turkish', 'syrian', 'israeli', 'oriental', 'sudanese'],
  },
  { key: 'coffee_shop', label: 'Coffee', match: ['coffee_shop', 'coffee', 'tea'] },
  { key: 'breakfast', label: 'Breakfast', match: ['breakfast', 'brunch'] },
  { key: 'cake', label: 'Cake & sweets', match: ['cake', 'dessert', 'donut', 'pastry', 'patisserie'] },
  { key: 'ice_cream', label: 'Ice cream', match: ['ice_cream', 'gelato'] },
];
export const MORE_KEY = 'more';

const cuisineIndex = new Map<string, string>();
for (const g of CUISINE_GROUPS) for (const m of g.match) cuisineIndex.set(m, g.key);
const typeIndex = new Map<string, string>();
for (const g of TYPE_GROUPS) for (const t of g.types) typeIndex.set(t, g.key);

export function cuisineLabel(c: string): string {
  const s = c.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function typeLabel(t: string): string {
  const g = TYPE_GROUPS.find((x) => x.types.includes(t));
  if (g && g.key !== 'other') return g.label;
  return cuisineLabel(t);
}

export async function loadPlaces(): Promise<Place[]> {
  const res = await fetch('/places.geojson', { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`places ${res.status}`);
  const json = await res.json();
  return json.features.map((f: any): Place => {
    const p = f.properties;
    const hasGF = p.gf !== 'none';
    const hasDF = p.df || p.vegan !== 'none';
    const cuisines: string[] = p.cuisines ?? [];
    const groups = new Set<string>();
    for (const c of cuisines) groups.add(cuisineIndex.get(c) ?? MORE_KEY);
    const district = p.district ?? '';
    const street = (p.address ?? '').replace(/\d.*$/, '');
    return {
      ...p,
      cuisines,
      lon: f.geometry.coordinates[0],
      lat: f.geometry.coordinates[1],
      hasGF,
      hasDF,
      cat: hasGF && hasDF ? 'both' : hasGF ? 'gf' : 'df',
      typeGroup: typeIndex.get(p.type) ?? 'other',
      cuisineGroups: [...groups],
      hay: {
        name: norm(p.name),
        nameWords: norm(p.name).split(' ').filter(Boolean),
        cuisine: norm(cuisines.join(' ')),
        street: norm(street),
        district: norm(district),
        type: norm(typeLabel(p.type)),
        post: /\b\d{5}\b/.exec(p.address ?? '')?.[0] ?? '',
      },
    };
  });
}

export function defaultFilters(): Filters {
  return { mode: 'gf', dedicated: false, noShops: false, openNow: false, types: new Set(), cuisines: new Set() };
}

export function activeFilterCount(f: Filters): number {
  return f.types.size + f.cuisines.size + (f.openNow ? 1 : 0);
}

type Skip = 'types' | 'cuisines' | null;

export function matches(p: Place, f: Filters, open: Map<string, boolean> | null, skip: Skip = null): boolean {
  if (f.mode === 'gf' && !p.hasGF) return false;
  if (f.mode === 'df' && !p.hasDF) return false;
  if (f.mode === 'both' && !(p.hasGF && p.hasDF)) return false;
  if (f.dedicated) {
    const ok = f.mode === 'gf' ? p.gfOnly : f.mode === 'df' ? p.veganOnly : p.gfOnly || p.veganOnly;
    if (!ok) return false;
  }
  if (f.noShops && p.isShop) return false;
  if (f.openNow && !(open && open.get(p.id))) return false;
  if (skip !== 'types' && f.types.size && !f.types.has(p.typeGroup)) return false;
  if (skip !== 'cuisines' && f.cuisines.size && !p.cuisineGroups.some((g) => f.cuisines.has(g))) return false;
  return true;
}

export function facetCounts(places: Place[], f: Filters, open: Map<string, boolean> | null) {
  const types = new Map<string, number>();
  const cuisines = new Map<string, number>();
  for (const p of places) {
    if (matches(p, f, open, 'types')) types.set(p.typeGroup, (types.get(p.typeGroup) ?? 0) + 1);
    if (matches(p, f, open, 'cuisines')) for (const g of p.cuisineGroups) cuisines.set(g, (cuisines.get(g) ?? 0) + 1);
  }
  return { types, cuisines };
}

export function distanceKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const r = Math.PI / 180;
  const dLat = (bLat - aLat) * r;
  const dLon = (bLon - aLon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

export function fmtDistance(km: number): string {
  const m = Math.max(10, Math.round((km * 1000) / 10) * 10);
  if (m < 1000) return `${m} m`;
  const k = m / 1000;
  return `${k.toFixed(k < 10 ? 1 : 0)} km`;
}

export function badges(p: Place): { text: string; cls: 'gf' | 'df' }[] {
  const b: { text: string; cls: 'gf' | 'df' }[] = [];
  if (p.gf === 'only') b.push({ text: '100% GF', cls: 'gf' });
  else if (p.gf === 'limited') b.push({ text: 'GF limited', cls: 'gf' });
  else if (p.gf === 'yes') b.push({ text: 'GF', cls: 'gf' });
  if (p.vegan === 'only') b.push({ text: '100% vegan', cls: 'df' });
  else if (p.vegan === 'limited') b.push({ text: 'Some vegan', cls: 'df' });
  else if (p.vegan === 'yes') b.push({ text: 'Vegan', cls: 'df' });
  if (p.df) b.push({ text: 'Lactose free', cls: 'df' });
  return b;
}
