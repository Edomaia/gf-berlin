export type Level = 'yes' | 'only' | 'limited' | 'none';

export interface Place {
  id: string; // node/123, way/45
  name: string;
  kind: 'amenity' | 'shop';
  type: string;
  gf: Level;
  df: boolean;
  vegan: Level;
  gfOnly: boolean;
  veganOnly: boolean;
  isShop: boolean;
  cuisines: string[];
  hours?: string;
  website?: string;
  phone?: string;
  address?: string;
  district?: string;
  googleId?: string;
  lon: number;
  lat: number;
  // derived
  hasGF: boolean;
  hasDF: boolean; // dairy free or vegan
  cat: 'both' | 'gf' | 'df';
  typeGroup: string;
  cuisineGroups: string[];
  hay: Haystack;
}

export interface Haystack {
  name: string;
  nameWords: string[];
  cuisine: string;
  street: string;
  district: string;
  type: string;
  post: string;
}

export type Mode = 'gf' | 'df' | 'both';

export interface Filters {
  mode: Mode;
  dedicated: boolean;
  noShops: boolean;
  openNow: boolean;
  types: Set<string>;
  cuisines: Set<string>;
}
