import type { Place } from './types';

export function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Bounded edit distance (Damerau-ish, transposition counts 1).
function within(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  const prev2: number[] = [];
  let prev: number[] = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
    }
    prev2.length = 0;
    prev2.push(...prev);
    prev = cur;
  }
  return prev[b.length] <= max;
}

function wordScore(tok: string, words: string[], w: number): number {
  let best = 0;
  for (const word of words) {
    let s = 0;
    if (word === tok) s = w;
    else if (word.startsWith(tok)) s = w * 0.85;
    else if (tok.length >= 3 && word.includes(tok)) s = w * 0.5;
    else if (tok.length >= 4) {
      const max = tok.length >= 7 ? 2 : 1;
      // compare typo against same-length prefix of the word too, so "kreuzbrg" finds "kreuzberg"
      if (within(tok, word, max) || (word.length > tok.length && within(tok, word.slice(0, tok.length), max))) s = w * 0.4;
    }
    if (s > best) best = s;
  }
  return best;
}

export interface Scored {
  place: Place;
  score: number;
}

// The app's own words: matched against diet tags instead of names.
const GF_WORDS = /\b(gluten free|glutenfrei|gluten|gf|zoliakie|coeliac|celiac)\b/g;
const DF_WORDS = /\b(dairy free|dairyfree|laktosefrei|lactose free|lactose|laktose|vegan|df)\b/g;

export function searchPlaces(places: Place[], query: string, limit = 8, boost: (p: Place) => number = () => 0): Place[] {
  let q = norm(query);
  if (!q) return [];
  let wantGF = false, wantDF = false;
  q = q.replace(GF_WORDS, () => ((wantGF = true), ' ')).replace(DF_WORDS, () => ((wantDF = true), ' ')).replace(/\bfree\b/g, ' ').replace(/\s+/g, ' ').trim();
  const toks = q ? q.split(' ') : [];
  const out: Scored[] = [];
  for (const p of places) {
    const h = p.hay;
    if (wantGF && p.gf === 'none') continue;
    if (wantDF && !p.hasDF) continue;
    let total = (wantGF && p.gfOnly ? 20 : 0) + (wantDF && p.veganOnly ? 20 : 0) + (wantGF || wantDF ? 1 : 0);
    let ok = true;
    for (const t of toks) {
      if (/^\d{3,5}$/.test(t)) {
        if (h.post.startsWith(t)) { total += 60; continue; }
      }
      const s = Math.max(
        wordScore(t, h.nameWords, 100),
        wordScore(t, h.cuisine.split(' '), 45),
        wordScore(t, h.district.split(' '), 50),
        wordScore(t, h.street.split(' '), 40),
        wordScore(t, h.type.split(' '), 35),
      );
      if (s === 0) {
        ok = false;
        break;
      }
      total += s;
    }
    if (!ok) continue;
    if (h.name === q) total += 60;
    else if (h.name.startsWith(q)) total += 30;
    if (p.hasGF) total += 4;
    if (p.cat === 'both') total += 2;
    out.push({ place: p, score: total + boost(p) });
  }
  out.sort((a, b) => b.score - a.score || a.place.name.localeCompare(b.place.name));
  return out.slice(0, limit).map((x) => x.place);
}

export const looksLikeAddress = (q: string) => /\d|(str\b|stra(ß|ss)e|platz|damm|allee|weg\b|ufer|chaussee|brücke|bruecke|ring\b)/i.test(q);

export interface Geo {
  name: string;
  detail: string;
  lon: number;
  lat: number;
}

export async function photon(q: string, signal: AbortSignal): Promise<Geo[]> {
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&bbox=13.088,52.338,13.761,52.676&layer=house&layer=street&layer=locality&layer=district&limit=8`;
  const res = await fetch(url, { signal });
  if (!res.ok) return [];
  const json = await res.json();
  return (json.features ?? []).filter((f: any) => {
    const [lo, la] = f.geometry?.coordinates ?? [0, 0];
    return lo >= 13.088 && lo <= 13.761 && la >= 52.338 && la <= 52.676 && (!f.properties?.state || f.properties.state === 'Berlin');
  }).map((f: any) => {
    const p = f.properties;
    const line1 = p.name ?? [p.street, p.housenumber].filter(Boolean).join(' ');
    const street = p.name && p.street ? [p.street, p.housenumber].filter(Boolean).join(' ') : '';
    const detail = [street, p.district ?? p.locality, p.postcode, p.city].filter(Boolean).join(', ');
    return { name: line1 || detail, detail, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] };
  });
}
