// Google Places UI Kit (Place Details element) for rating + reviews only.
// Legal next to a non-Google map: the UI Kit elements (Essentials "Places UI Kit Query" SKU).
// Never call the Places web service for ratings. Never hide or restyle Google's attribution.
declare const google: any;

const KEY = import.meta.env.VITE_GOOGLE_MAPS_KEY as string | undefined;
const DAILY_BUDGET = 280; // project cap is 330 lookups/day; stay under and fall back to the link
let loader: Promise<void> | null = null;

export const googleEnabled = !!KEY;

function budgetOk(): boolean {
  const day = new Date().toISOString().slice(0, 10);
  const k = `gf-berlin:g:${day}`;
  try {
    const n = Number(localStorage.getItem(k) ?? 0);
    if (n >= DAILY_BUDGET) return false;
    localStorage.setItem(k, String(n + 1));
  } catch {
    /* private mode: allow */
  }
  return true;
}

function load(): Promise<void> {
  return (loader ??= new Promise<void>((resolve, reject) => {
    const cb = '__gfGoogleReady';
    const timer = setTimeout(() => { loader = null; reject(new Error('timeout')); }, 10000);
    (window as any)[cb] = () => {
      google.maps.importLibrary('places').then(() => { clearTimeout(timer); resolve(); }, (e: unknown) => { loader = null; reject(e); });
    };
    const s = document.createElement('script');
    s.src = `https://maps.googleapis.com/maps/api/js?key=${KEY}&loading=async&v=weekly&callback=${cb}`;
    s.async = true;
    s.onerror = () => { loader = null; clearTimeout(timer); reject(new Error('script')); };
    document.head.append(s);
  }));
}

const cache = new Map<string, HTMLElement>();

function el(tag: string, attrs: Record<string, string> = {}) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

/** Resolves with a rendered element, or rejects so the caller can fall back to a plain link. */
async function build(kind: 'rating' | 'reviews', placeId: string, host: HTMLElement): Promise<HTMLElement> {
  const ck = `${kind}:${placeId}`;
  const hit = cache.get(ck);
  if (hit) { host.replaceChildren(hit); return hit; }
  if (!KEY || !budgetOk()) throw new Error('unavailable');
  await load();
  const root = kind === 'rating'
    ? el('gmp-place-details-compact', { orientation: 'horizontal', 'truncation-preferred': '' })
    : el('gmp-place-details');
  root.style.colorScheme = 'light dark';
  root.append(el('gmp-place-details-place-request', { place: placeId }));
  if (kind === 'rating') root.append(el('gmp-place-media', { 'lightbox-preferred': '' })); // one photo, same compact element = one query
  root.append(el(kind === 'rating' ? 'gmp-place-rating' : 'gmp-place-reviews'));
  root.append(el('gmp-place-attribution', { 'light-scheme-color': 'gray', 'dark-scheme-color': 'white' }));
  if (kind === 'reviews') { root.style.width = '100%'; root.style.height = '340px'; }
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), 12000);
    root.addEventListener('gmp-load', () => { clearTimeout(t); resolve(); }, { once: true });
    root.addEventListener('gmp-error', () => { clearTimeout(t); reject(new Error('gmp-error')); }, { once: true });
    host.replaceChildren(root); // must be in the visible DOM to start loading
  }).catch((e) => { root.remove(); throw e; });
  cache.set(ck, root);
  return root;
}

export const googleRating = (id: string, host: HTMLElement) => build('rating', id, host);
export const googleReviews = (id: string, host: HTMLElement) => build('reviews', id, host);
