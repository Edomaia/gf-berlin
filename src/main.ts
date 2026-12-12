import './style.css';
import { h, icon } from './dom';
import { createMap, COLORS, type MapApi } from './map';
import {
  CUISINE_GROUPS, MORE_KEY, TYPE_GROUPS, activeFilterCount, badges, cuisineLabel, defaultFilters,
  distanceKm, facetCounts, fmtDistance, loadPlaces, matches, typeLabel,
} from './data';
import { looksLikeAddress, norm, photon, searchPlaces, type Geo } from './search';
import { decodeIds, encodeIds, loadSaved, persistSaved } from './store';
import { computeOpenMap, hoursInfo, weekHours, type WeekHours } from './hours';
import { googleEnabled, googleRating, googleReviews } from './google';
import type { Filters, Mode, Place } from './types';

const $ = <T extends HTMLElement>(s: string) => document.querySelector(s) as T;
let lastInputKeyboard = false;
addEventListener('keydown', (e) => { if (e.key === 'Tab' || e.key === 'Enter' || e.key === 'Escape') lastInputKeyboard = true; }, true);
addEventListener('pointerdown', () => { lastInputKeyboard = false; }, true);
const SUGGEST_URL = 'https://www.openstreetmap.org/'; // TODO: swap for the GitHub issue form URL once the repo exists
const PAGE = 80;

type View = 'list' | 'saved' | 'place';
type SheetState = 'peek' | 'half' | 'full';
interface Origin { lat: number; lon: number; label: string; acc?: number }

let places: Place[] = [];
const byId = new Map<string, Place>();
const filters: Filters = defaultFilters();
let saved: string[] = loadSaved();
let view: View = 'list';
let prevView: 'list' | 'saved' = 'list';
let selectedId: string | null = null;
let origin: Origin | null = null; // session only, never stored
let sortByDistance = false;
let openMap: Map<string, boolean> | null = null;
let openAt = 0;
let shown = PAGE;
let sheetState: SheetState = 'peek';
let api: MapApi;
let visible: Place[] = [];

const desktop = () => matchMedia('(min-width: 900px)').matches;
const sheet = $('#sheet'), head = $('#sheetHead'), body = $('#sheetBody'), probe = $('#probe');
const app = $('#app');

/* ---------- filtering + lists ---------- */
function modeLabel(m: Mode) {
  return m === 'gf' ? 'Gluten free' : m === 'df' ? 'Dairy free / vegan' : 'Both';
}
function applyFilters() {
  visible = places.filter((p) => matches(p, filters, openMap));
  api?.setPlaces(visible, new Set(saved), filters.mode);
}
function ranked(list: Place[]): Place[] {
  const rank = (p: Place) => {
    const ded = filters.mode === 'df' ? p.veganOnly : p.gfOnly || (filters.mode === 'both' && p.veganOnly);
    return (ded ? 0 : 2) + (p.cat === 'both' ? 0 : 1);
  };
  const arr = [...list];
  if (sortByDistance && origin) arr.sort((a, b) => dist(a) - dist(b));
  else arr.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  return arr;
}
function dist(p: Place): number {
  return origin ? distanceKm(origin.lat, origin.lon, p.lat, p.lon) : 0;
}
const walkMin = (km: number) => Math.max(1, Math.round((km / 4.8) * 60));

/* ---------- chips ---------- */
function renderChips() {
  const el = $('#chips');
  const chip = (label: string, on: boolean, fn: () => void, dot?: string) =>
    h('button', { class: 'chip', 'aria-pressed': String(on), onclick: fn }, dot ? h('span', { class: 'dot', style: `background:${dot}` }) : null, label);
  el.replaceChildren(
    chip('Gluten free', filters.mode === 'gf', () => setMode('gf'), COLORS.gf),
    chip('Dairy free / vegan', filters.mode === 'df', () => setMode('df'), COLORS.df),
    chip('Both', filters.mode === 'both', () => setMode('both'), COLORS.both),
    h('span', { class: 'chip-sep' }),
    chip('100% dedicated', filters.dedicated, () => change(() => (filters.dedicated = !filters.dedicated))),
    chip('Open now', filters.openNow, () => toggleOpen()),
    chip('No supermarkets', filters.noShops, () => change(() => (filters.noShops = !filters.noShops))),
  );
}
function resetFilters() {
  listQuery = null;
  change(() => { Object.assign(filters, { dedicated: false, noShops: false, openNow: false }); filters.types.clear(); filters.cuisines.clear(); });
}
function setMode(m: Mode) {
  change(() => (filters.mode = m));
}
function change(fn: () => void) {
  fn();
  shown = PAGE;
  applyFilters();
  renderChips();
  renderSheet();
  if (!$('#dialog').hidden) renderDialog();
}
async function toggleOpen() {
  if (filters.openNow) return change(() => (filters.openNow = false));
  await ensureOpen();
  change(() => (filters.openNow = true));
}
async function ensureOpen() {
  if (openMap && Date.now() - openAt < 5 * 60e3) return;
  openMap = await computeOpenMap(places);
  openAt = Date.now();
}

/* ---------- sheet ---------- */
function metrics() {
  const hgt = sheet.offsetHeight;
  const peek = Math.min(hgt, head.offsetHeight + probe.offsetHeight + 2);
  return { hgt, peek, half: Math.min(hgt, Math.max(peek, Math.min(Math.round(innerHeight * (view === 'place' ? 0.62 : 0.52)), innerHeight - 250))), full: hgt };
}
function vis(state: SheetState) {
  return metrics()[state];
}
function setSheet(state: SheetState) {
  sheetState = state;
  sheet.dataset.state = state;
  app.classList.toggle('sheet-full', state === 'full' && !desktop());
  layoutSheet();
}
function layoutSheet() {
  if (desktop()) {
    sheet.style.removeProperty('--y');
    app.style.setProperty('--vis', '0px');
    return;
  }
  const m = metrics();
  sheet.style.setProperty('--y', `${m.hgt - m[sheetState]}px`);
  app.style.setProperty('--vis', `${m[sheetState]}px`);
}
function wireDrag() {
  let d: { y0: number; off0: number; moved: boolean; v: number; ly: number; lt: number; el: HTMLElement } | null = null;
  const down = (e: PointerEvent) => {
    if (desktop() || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (e.currentTarget === body && sheetState === 'full') return;
    const m = metrics();
    d = { y0: e.clientY, off0: m.hgt - m[sheetState], moved: false, v: 0, ly: e.clientY, lt: e.timeStamp, el: e.currentTarget as HTMLElement };
  };
  const move = (e: PointerEvent) => {
    if (!d) return;
    const dy = e.clientY - d.y0;
    if (!d.moved) {
      if (Math.abs(dy) < 8) return;
      d.moved = true;
      sheet.classList.add('dragging');
      d.el.setPointerCapture(e.pointerId);
    }
    const m = metrics();
    const off = Math.min(Math.max(d.off0 + dy, 0), m.hgt - m.peek);
    sheet.style.setProperty('--y', `${off}px`);
    app.style.setProperty('--vis', `${m.hgt - off}px`);
    const dt = e.timeStamp - d.lt;
    if (dt > 0) d.v = (e.clientY - d.ly) / dt;
    d.ly = e.clientY;
    d.lt = e.timeStamp;
  };
  const up = () => {
    if (!d) return;
    const cur = d;
    d = null;
    if (!cur.moved) return;
    sheet.classList.remove('dragging');
    const m = metrics();
    const curOff = parseFloat(sheet.style.getPropertyValue('--y')) || 0;
    const target = curOff + cur.v * 180;
    const snaps = (['peek', 'half', 'full'] as SheetState[]).map((s) => ({ s, off: m.hgt - m[s] }));
    snaps.sort((a, b) => Math.abs(a.off - target) - Math.abs(b.off - target));
    setSheet(snaps[0].s);
    const stop = (ev: Event) => ev.stopPropagation();
    sheet.addEventListener('click', stop, { capture: true, once: true });
    setTimeout(() => sheet.removeEventListener('click', stop, true), 50);
  };
  for (const el of [head, body]) {
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  }
}

function aboutBlock() {
  return h('div', { class: 'about' },
    'Data from OpenStreetMap, community sourced. Always confirm with staff, especially for coeliac needs.',
    h('div', { class: 'credit' }, 'Map © ', h('a', { href: 'https://www.openstreetmap.org/copyright', target: '_blank', rel: 'noopener' }, 'OpenStreetMap contributors'), ', ', h('a', { href: 'https://openfreemap.org', target: '_blank', rel: 'noopener' }, 'OpenFreeMap'), ', ', h('a', { href: 'https://openmaptiles.org', target: '_blank', rel: 'noopener' }, 'OpenMapTiles'), '.'),
    h('div', { class: 'links' },
      h('a', { href: SUGGEST_URL, target: '_blank', rel: 'noopener' }, 'Suggest a place'),
      h('a', { href: 'https://www.openstreetmap.org/copyright', target: '_blank', rel: 'noopener' }, 'Data licence (ODbL)'),
    ),
  );
}

function starBtn(id: string) {
  const on = saved.includes(id);
  const b = h('button', {
    class: 'star', 'aria-pressed': String(on), 'aria-label': on ? 'Remove from saved' : 'Save place',
    onclick: (e: Event) => { e.stopPropagation(); toggleSave(id); },
  }, icon('star'));
  return b;
}
function toggleSave(id: string) {
  saved = saved.includes(id) ? saved.filter((x) => x !== id) : [id, ...saved];
  persistSaved(saved);
  api.setPlaces(visible, new Set(saved), filters.mode);
  renderSheet();
}

function subline(p: Place) {
  return [typeLabel(p.type), p.district, p.cuisines.slice(0, 2).map(cuisineLabel).join(', ')].filter(Boolean).join(' · ');
}

function renderSheet() {
  if (view === 'place' && selectedId) renderPlace(byId.get(selectedId)!);
  else renderList();
  requestAnimationFrame(layoutSheet);
}

function renderList() {
  const isSaved = view === 'saved';
  const searching = !isSaved && !!listQuery;
  const list = isSaved ? saved.map((id) => byId.get(id)).filter(Boolean) as Place[] : searching ? searchPlaces(places, listQuery!, 2000, (p) => (matches(p, filters, openMap) ? 1000 : 0)) : visible;
  const rows = isSaved ? (sortByDistance && origin ? [...list].sort((a, b) => dist(a) - dist(b)) : list) : searching ? (sortByDistance && origin ? [...list].sort((a, b) => dist(a) - dist(b)) : list) : ranked(list);
  const fc = activeFilterCount(filters);
  const title = isSaved ? `Saved` : searching ? `${list.length} for “${listQuery}”` : `${list.length} ${list.length === 1 ? 'place' : 'places'}`;
  head.replaceChildren(
    h('button', { class: 'grabber', 'aria-label': 'Resize list', onclick: cycle }),
    h('div', { class: 'head-row' },
      h('div', { class: 'head-title' }, title, !isSaved && h('small', {}, modeLabel(filters.mode))),
      searching && h('button', { class: 'text-btn strong', onclick: () => { listQuery = null; q.value = ''; shown = PAGE; clearBtn.hidden = true; renderSheet(); } }, 'Clear'),
      !isSaved && !searching && h('div', { class: 'legend' },
        h('span', {}, h('i', { style: `background:${COLORS.both}` }), 'GF + DF'),
        h('span', {}, h('i', { style: `background:${COLORS.gf}` }), 'GF'),
        h('span', {}, h('i', { style: `background:${COLORS.df}` }), 'DF'),
      ),
    ),
    h('div', { class: 'actions' },
      h('button', { class: 'btn soft', onclick: openDialog }, icon('sliders'), 'Filters', fc > 0 && h('span', { class: 'count-badge' }, String(fc))),
      h('button', { class: 'btn soft', 'aria-pressed': String(isSaved), onclick: () => { view = isSaved ? 'list' : 'saved'; renderSheet(); setSheet(sheetState === 'peek' ? 'half' : sheetState); } },
        icon('star'), isSaved ? 'All places' : `Saved${saved.length ? ' ' + saved.length : ''}`),
      origin && h('button', { class: 'btn soft', 'aria-pressed': String(sortByDistance), onclick: () => { sortByDistance = !sortByDistance; shown = PAGE; renderSheet(); } }, 'Nearest'),
    ),
  );
  const content: (Node | null)[] = [];
  if (isSaved && saved.length) {
    content.push(h('div', { class: 'head-sub', style: 'padding-top:10px' }, h('span', { class: 'grow' }, `${saved.length} on this device`), shareBtn()));
  }
  if (!rows.length) {
    content.push(h('div', { class: 'empty' },
      h('strong', {}, isSaved ? 'Nothing saved yet' : 'No places match'),
      isSaved ? 'Tap the star on a place to keep it here. No account needed.' : 'Try removing a filter.',
      !isSaved && h('button', { class: 'btn soft', style: 'margin-top:12px', onclick: resetFilters }, 'Reset filters')));
  } else {
    content.push(h('ul', { class: 'list' }, rows.slice(0, shown).map(rowItem)));
    if (rows.length > shown) content.push(h('div', { class: 'more' }, h('button', { class: 'text-btn strong', onclick: () => { shown += PAGE; renderSheet(); } }, `Show ${Math.min(PAGE, rows.length - shown)} more`)));
  }
  content.push(aboutBlock());
  body.replaceChildren(...(content.filter(Boolean) as Node[]));
}

function hoursRow(w: WeekHours) {
  if (w.kind === 'season') return h('div', { class: 'fact' }, h('span', { class: 'k' }, 'Hours'), h('span', { class: 'v' }, w.text));
  if (w.kind === 'raw') {
    return h('div', { class: 'fact' }, h('span', { class: 'k' }, 'Hours'), h('span', { class: 'v' },
      h('span', { class: 'raw-hours' }, w.raw), h('span', { class: 'hours-note' }, 'Hours from OpenStreetMap')));
  }
  const tableWrap = h('div', { class: 'hours-table' }, h('div', { class: 'hours-inner' },
    w.days.map((d) => h('div', { class: `hday${d.today ? ' today' : ''}` }, h('span', {}, d.label), h('span', { class: 't' }, d.text)))));
  const btn = h('button', { class: 'fact hours-toggle', 'aria-expanded': 'false', onclick: () => {
    const o = btn.getAttribute('aria-expanded') !== 'true';
    btn.setAttribute('aria-expanded', String(o));
    tableWrap.classList.toggle('open', o);
  } }, h('span', { class: 'k' }, 'Hours'), h('span', { class: 'v' }, w.todayText === 'Open 24 hours' ? w.todayText : w.todayText === 'Closed' ? 'Closed today' : `Today ${w.todayText}`), icon('chev'));
  return h('div', { class: 'hours-wrap' }, btn, tableWrap);
}

function rowItem(p: Place) {
  const km = origin ? dist(p) : null;
  return h('li', { class: 'item' },
    h('button', { class: 'row', 'data-id': p.id, onclick: () => select(p.id, { fly: true }) },
      h('span', { class: 'pin', style: `background:${COLORS[p.cat]}` }),
      h('span', { class: 'main' },
        h('div', { class: 't' }, p.name),
        h('div', { class: 's' }, subline(p)),
        h('div', { class: 'badges' }, badges(p).map((b) => h('span', { class: `badge ${b.cls}` }, b.text))),
      ),
      km !== null && h('span', { class: 'dist' }, fmtDistance(km)),
    ),
    starBtn(p.id),
  );
}

function shareBtn() {
  const b = h('button', { class: 'text-btn strong' }, 'Share my list');
  b.addEventListener('click', async () => {
    const url = `${location.origin}${location.pathname}#saved=${encodeIds(saved)}`;
    try {
      if (navigator.share && matchMedia('(pointer: coarse)').matches) await navigator.share({ title: 'My gluten free Berlin list', url });
      else {
        await navigator.clipboard.writeText(url);
        b.textContent = 'Link copied';
        setTimeout(() => (b.textContent = 'Share my list'), 2200);
      }
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') return; // user closed the share sheet
      b.textContent = 'Share my list';
      // No browser dialogs: show the link as selectable text in the banner instead.
      showBanner(`Copy this link: ${url}`, [{ label: 'Done', fn: clearBanner }]);
      (bannerEl.querySelector('.msg') as HTMLElement | null)?.style.setProperty('user-select', 'all');
    }
  });
  return b;
}

function cycle() {
  if (desktop()) return;
  setSheet(sheetState === 'peek' ? 'half' : sheetState === 'half' ? 'full' : 'peek');
}

function ext(u: string) {
  return /^https?:\/\//i.test(u) ? u : `https://${u}`;
}

function renderPlace(p: Place) {
  const addr = [p.address, p.district && !p.address?.includes(p.district) ? p.district : '', 'Berlin'].filter(Boolean).join(', ');
  const q = encodeURIComponent([p.name, p.address?.replace(/, \d{5}$/, ''), 'Berlin'].filter(Boolean).join(' '));
  const km = origin ? dist(p) : null;
  head.replaceChildren(
    h('button', { class: 'grabber', 'aria-label': 'Resize', onclick: cycle }),
    h('div', { class: 'head-row' },
      h('button', { class: 'icon-btn', 'aria-label': 'Back', onclick: closePlace, style: 'margin-left:-10px' }, icon('back')),
      h('div', { class: 'head-title', style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, p.name),
      starBtn(p.id),
    ),
    h('div', { class: 'head-sub' },
      h('span', { class: 'grow' }, [typeLabel(p.type), p.district, p.cuisines.slice(0, 2).map(cuisineLabel).join(', ')].filter(Boolean).join(' · ')),
    ),
    // Google rating lands here (UI Kit element, rendered by Google). Empty until it loads; no ratings are fetched or stored by us.
    h('div', { class: 'rating-slot', id: 'ratingSlot' }),
  );
  const reviewsLink = h('a', { class: 'text-btn', href: `https://www.google.com/maps/search/?api=1&query=${q}`, target: '_blank', rel: 'noopener' }, 'Reviews on Google');
  const reviewsHost = h('div', { class: 'reviews-host' });
  const actionSlot = h('span', { class: 'g-actions' }, reviewsLink);
  if (googleEnabled && p.googleId) {
    const gid = p.googleId;
    const slot = $('#ratingSlot');
    googleRating(gid, slot).then(() => {
      if (selectedId !== p.id) return;
      slot.classList.add('on');
      let open = false;
      const btn = h('button', { class: 'text-btn', onclick: async () => {
        if (open) { open = false; reviewsHost.replaceChildren(); btn.textContent = 'Read reviews'; return; }
        open = true; btn.textContent = 'Hide reviews';
        try { await googleReviews(gid, reviewsHost); }
        catch { open = false; reviewsHost.replaceChildren(); btn.replaceWith(reviewsLink); }
      } }, 'Read reviews');
      actionSlot.replaceChildren(btn, h('a', { class: 'text-btn', href: reviewsLink.href, target: '_blank', rel: 'noopener' }, 'Open in Google Maps'));
    }).catch(() => { /* keep the plain link */ });
  }
  const status = h('div', { class: 'status' }, h('i'), h('span', {}, 'Checking hours'));
  hoursInfo(p.hours).then((info) => {
    status.className = `status ${info.state}`;
    status.lastChild!.textContent = info.text;
  });
  const hoursSlot = h('div', { class: 'hours-slot' });
  if (p.hours) weekHours(p.hours).then((w) => { if (selectedId === p.id) hoursSlot.replaceChildren(hoursRow(w)); });
  const facts = h('div', { class: 'facts' },
    hoursSlot,
    h('div', { class: 'fact' }, h('span', { class: 'k' }, 'Address'), h('span', { class: 'v' }, addr)),
    km !== null && h('div', { class: 'fact' }, h('span', { class: 'k' }, 'Distance'), h('span', { class: 'v' }, fmtDistance(km), h('span', { class: 'walk' }, ` · ${walkMin(km)} min walk`))),
    p.website && h('a', { class: 'fact', href: ext(p.website), target: '_blank', rel: 'noopener' }, h('span', { class: 'k' }, 'Website'), h('span', { class: 'v' }, p.website.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, ''))),
    ...(p.phone ? p.phone.split(';').map((x) => x.trim()).filter(Boolean) : []).map((num, i) => h('a', { class: 'fact', href: `tel:${num.replace(/[^+\d]/g, '')}` }, h('span', { class: 'k' }, i ? '' : 'Phone'), h('span', { class: 'v' }, num))),
  );
  body.replaceChildren(
    h('div', { class: 'place' },
      h('div', { class: 'badges' }, badges(p).map((b) => h('span', { class: `badge ${b.cls}` }, b.text))),
      status,
      facts,
      h('a', { class: 'btn primary block', href: `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lon}`, target: '_blank', rel: 'noopener' }, 'Directions'),
      h('div', { class: 'text-actions' },
        actionSlot,
      ),
      reviewsHost,
      h('div', { class: 'fineprint' }, 'Community sourced from OpenStreetMap. Always confirm with staff, especially for coeliac needs.'),
    ),
  );
  body.scrollTop = 0;
}

/* ---------- selection ---------- */
function mapPadding() {
  return desktop() ? { top: 40, bottom: 40, left: 440, right: 40 } : { top: innerHeight < 500 ? 120 : 130, bottom: metrics().half, left: 20, right: 20 };
}
function select(id: string, opt: { fly?: boolean; push?: boolean } = {}) {
  const p = byId.get(id);
  if (!p) return;
  const opening = view !== 'place';
  if (opening) prevView = view === 'saved' ? 'saved' : 'list';
  selectedId = id;
  view = 'place';
  if (opening && opt.push !== false) history.pushState({ place: 1 }, '', `#place=${id}`);
  else history.replaceState(history.state, '', `#place=${id}`);
  api.setSelected(p);
  closeResults();
  renderSheet();
  setSheet(desktop() ? 'full' : sheetState === 'full' ? 'full' : 'half');
  // Keyboard users get a visible ring on Back; taps and deep links don't (focusVisible is ignored where unsupported).
  (head.querySelector('[aria-label="Back"]') as HTMLElement | null)?.focus({ preventScroll: true, focusVisible: lastInputKeyboard } as FocusOptions);
  if (opt.fly !== false) api.map?.flyTo({ center: [p.lon, p.lat], zoom: Math.max(api.map.getZoom(), 15.5), padding: mapPadding(), duration: 700, essential: true });
}
function closePlace() {
  if (history.state?.place) history.back(); // popstate closes the view, so system Back behaves the same
  else closePlaceView();
}
function closePlaceView() {
  const was = selectedId;
  selectedId = null;
  view = prevView;
  history.replaceState(null, '', location.pathname + location.search);
  api.setSelected(null);
  renderSheet();
  if (was) (body.querySelector(`.row[data-id="${CSS.escape(was)}"]`) as HTMLElement | null)?.focus({ preventScroll: true });
  api.map?.easeTo({ padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 300 });
}

/* ---------- search ---------- */
const q = $<HTMLInputElement>('#q');
const resultsEl = $('#results');
const clearBtn = $('#qclear');
let items: ({ kind: 'place'; p: Place } | { kind: 'geo'; g: Geo })[] = [];
let active = 0;
let geoResults: Geo[] = [];
let geoTimer: number | undefined;
let geoCtl: AbortController | undefined;
let listQuery: string | null = null;
let geoState: 'idle' | 'loading' | 'done' = 'idle';

function closeResults() {
  resultsEl.hidden = true;
  q.setAttribute('aria-expanded', 'false');
  q.blur();
}
function mark(text: string, query: string) {
  const nq = norm(query).split(' ').filter(Boolean);
  const nt = norm(text);
  // highlight only when the normalised text maps 1:1 to the original characters
  if (nt.length !== text.length || !nq.length) return document.createTextNode(text);
  const frag = document.createDocumentFragment();
  const re = new RegExp(`(${nq.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'g');
  let last = 0;
  for (const m of nt.matchAll(re)) {
    frag.append(text.slice(last, m.index), h('mark', {}, text.slice(m.index!, m.index! + m[0].length)));
    last = m.index! + m[0].length;
  }
  frag.append(text.slice(last));
  return frag;
}
function renderResults() {
  const text = q.value;
  clearBtn.hidden = !text;
  if (document.activeElement !== q && resultsEl.hidden) return;
  resultsEl.hidden = false;
  q.setAttribute('aria-expanded', 'true');
  const nodes: Node[] = [];
  items = [];
  if (!norm(text)) {
    nodes.push(h('div', { class: 'group' }, 'Try'));
    nodes.push(h('div', { class: 'suggest' }, ['pizza', 'bakery', 'Kreuzberg', 'ice cream', 'vegan', 'Neukölln'].map((s) =>
      h('button', { onpointerdown: (e: Event) => e.preventDefault(), onclick: () => { q.value = s; onInput(); q.focus(); } }, s))));
    resultsEl.replaceChildren(...nodes);
    return;
  }
  const all = searchPlaces(places, text, 5000, (p) => (matches(p, filters, openMap) ? 1000 : 0));
  const inF = all.filter((p) => matches(p, filters, openMap));
  const outF = all.filter((p) => !matches(p, filters, openMap));
  const found = [...inF.slice(0, 5), ...outF.slice(0, inF.length >= 5 ? 0 : Math.min(3, 5 - inF.length))];
  const outStart = Math.min(inF.length, 5);
  for (const p of found) items.push({ kind: 'place', p });
  found.forEach((p, i) => {
    if (i === 0) nodes.push(h('div', { class: 'group' }, outStart === 0 ? 'Outside your filter' : 'Places'));
    else if (i === outStart) nodes.push(h('div', { class: 'group' }, 'Outside your filter'));
    nodes.push(h('button', {
      class: 'res', role: 'option', id: `r${i}`, 'aria-selected': String(i === active),
      onpointerdown: (e: Event) => e.preventDefault(), onclick: () => select(p.id, { fly: true }),
      onpointermove: () => setActive(i),
    },
      h('span', { class: 'pin', style: `background:${COLORS[p.cat]}` }),
      h('span', { class: 'main' },
        h('div', { class: 't' }, mark(p.name, text)),
        h('div', { class: 's' }, subline(p)),
        h('div', { class: 'badges', style: 'margin-top:4px' }, badges(p).map((b) => h('span', { class: `badge ${b.cls}` }, b.text))),
      )));
  });
  if (all.length > found.length) {
    nodes.push(h('button', { class: 'res see-all', onpointerdown: (e: Event) => e.preventDefault(), onclick: () => showAll(text) }, h('span', { class: 'main' }, h('div', { class: 't' }, `See all ${all.length} results`))));
  }
  if (norm(text).length >= 3) {
    if (geoResults.length) nodes.push(h('div', { class: 'group' }, 'Locations'));
    geoResults.forEach((g) => {
      const i = items.length;
      items.push({ kind: 'geo', g });
      nodes.push(h('button', {
        class: 'res', role: 'option', id: `r${i}`, 'aria-selected': String(i === active),
        onpointerdown: (e: Event) => e.preventDefault(), onclick: () => pickGeo(g), onpointermove: () => setActive(i),
      },
        h('span', { class: 'pin loc' }),
        h('span', { class: 'main' }, h('div', { class: 't' }, g.name), h('div', { class: 's' }, g.detail || 'Location'))));
    });
    if (geoState === 'loading' && !geoResults.length) nodes.push(h('div', { class: 'hint' }, 'Looking up addresses'));
  }
  if (!items.length && geoState !== 'loading') nodes.push(h('div', { class: 'hint' }, 'No matches. Try a street, area or cuisine.'));
  if (active >= items.length) active = Math.max(0, items.length - 1);
  resultsEl.replaceChildren(...nodes);
}
function showAll(text: string) {
  listQuery = text;
  shown = PAGE;
  if (view === 'place') closePlaceView();
  view = 'list';
  closeResults();
  renderSheet();
  setSheet(desktop() ? 'full' : 'half');
}
function setActive(i: number) {
  if (i === active) return;
  active = i;
  resultsEl.querySelectorAll('.res').forEach((el, k) => el.setAttribute('aria-selected', String(k === i)));
}
function onInput() {
  active = 0;
  geoResults = [];
  geoCtl?.abort();
  clearTimeout(geoTimer);
  const text = q.value.trim();
  if (!text && origin && origin.label !== 'you') clearGeoMode();
  if (!text && listQuery) { listQuery = null; shown = PAGE; renderSheet(); }
  const localCount = text ? searchPlaces(places, text, 6, (p) => (matches(p, filters, openMap) ? 1000 : 0)).length : 0;
  if (norm(text).length >= 3 && (looksLikeAddress(text) || localCount < 3)) {
    geoState = 'loading';
    geoTimer = window.setTimeout(async () => {
      const ctl = (geoCtl = new AbortController());
      let timedOut = false;
      const to = setTimeout(() => { timedOut = true; ctl.abort(); }, 5000);
      try {
        geoResults = await photon(text, ctl.signal);
      } catch {
        if (ctl.signal.aborted && !timedOut) return; // superseded by newer input
        geoResults = []; // offline, failed or slow: stop the spinner, place results stay
      } finally {
        clearTimeout(to);
      }
      geoResults = dedupeGeo(geoResults);
      geoState = 'done';
      if (q.value.trim() === text) renderResults();
    }, 320);
  } else geoState = 'idle';
  renderResults();
}
function dedupeGeo(list: Geo[]): Geo[] {
  const out: Geo[] = [];
  for (const g of list) {
    const key = norm(g.name);
    const same = (lat: number, lon: number, name: string) => norm(name) === key && distanceKm(g.lat, g.lon, lat, lon) < 0.05;
    if (out.some((o) => same(o.lat, o.lon, o.name))) continue;
    if (places.some((p) => same(p.lat, p.lon, p.name))) continue;
    out.push(g);
  }
  return out.slice(0, 4);
}
function clearGeoMode() {
  origin = null; sortByDistance = false; api.setGeo(null); clearBanner(); renderSheet();
}
function pickGeo(g: Geo) {
  q.value = g.name;
  closeResults();
  origin = { lat: g.lat, lon: g.lon, label: g.name };
  sortByDistance = true;
  api.setGeo(g);
  api.map?.flyTo({ center: [g.lon, g.lat], zoom: 15, padding: mapPadding(), duration: 700 });
  if (view === 'place') closePlaceView();
  showBanner(`Nearest places to ${g.name}`, [{ label: 'Clear', fn: () => { q.value = ''; clearGeoMode(); } }]);
  renderSheet();
  setSheet(desktop() ? 'full' : 'half');
}
q.addEventListener('input', onInput);
q.addEventListener('focus', () => { q.select(); renderResults(); });
q.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== q) { resultsEl.hidden = true; q.setAttribute('aria-expanded', 'false'); } }, 120));
clearBtn.addEventListener('click', () => { q.value = ''; onInput(); q.focus(); });
q.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); setActive(Math.min(active + 1, items.length - 1)); resultsEl.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(Math.max(active - 1, 0)); resultsEl.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }); }
  else if (e.key === 'Enter') {
    const it = items[active];
    if (it) { e.preventDefault(); it.kind === 'place' ? select(it.p.id, { fly: true }) : pickGeo(it.g); }
  } else if (e.key === 'Escape') { if (q.value) { q.value = ''; onInput(); } else closeResults(); }
});
addEventListener('keydown', (e) => {
  const tag = (e.target as HTMLElement)?.tagName;
  const typing = tag === 'INPUT' || tag === 'TEXTAREA';
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); q.focus(); }
  else if (e.key === '/' && !typing) { e.preventDefault(); q.focus(); }
  else if (e.key === 'Escape' && !$('#dialog').hidden) closeDialog();
  else if (e.key === 'Escape' && view === 'place' && !typing) closePlace();
});
$('#kbd').textContent = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K';
// while typing (mobile keyboard up) the peek sheet, locate and credits would float mid-screen: tuck them away
q.addEventListener('focus', () => app.classList.add('searching'));
q.addEventListener('blur', () => app.classList.remove('searching'));
const attribEl = $('#attrib'), attribBtn = attribEl.querySelector('.attrib-i') as HTMLButtonElement;
attribBtn.addEventListener('click', () => { const o = attribEl.classList.toggle('open'); attribBtn.setAttribute('aria-expanded', String(o)); });
// keep the results panel inside the visible area when the iOS keyboard is up
visualViewport?.addEventListener('resize', () => {
  resultsEl.style.maxHeight = `${Math.max(180, (visualViewport?.height ?? innerHeight) - 130)}px`;
});

/* ---------- banner ---------- */
const bannerEl = $('#banner');
function showBanner(text: string, actions: { label: string; primary?: boolean; fn: () => void }[] = [], autoHide = 0) {
  bannerEl.hidden = false;
  bannerEl.className = 'banner glass';
  bannerEl.replaceChildren(
    h('span', { class: 'msg' }, text),
    ...actions.map((a) => h('button', { class: a.primary ? 'btn primary' : 'text-btn strong', style: a.primary ? 'height:40px' : '', onclick: a.fn }, a.label)),
  );
  if (autoHide) setTimeout(() => { if (bannerEl.textContent?.includes(text)) clearBanner(); }, autoHide);
}
function clearBanner() {
  bannerEl.hidden = true;
}

/* ---------- locate (only on tap, never stored) ---------- */
const locateBtn = h('button', { class: 'locate glass', 'aria-label': 'Show my location', 'aria-pressed': 'false', onclick: locate }, icon('locate'));
app.append(locateBtn);
function locate() {
  if (!navigator.geolocation) return showBanner('Location is not available on this device.', [{ label: 'OK', fn: clearBanner }], 5000);
  locateBtn.classList.add('busy');
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      locateBtn.classList.remove('busy');
      const { latitude: la, longitude: lo } = pos.coords;
      if (lo < 13.088 || lo > 13.761 || la < 52.338 || la > 52.676) {
        locateBtn.setAttribute('aria-pressed', 'false');
        showBanner("You're outside Berlin, showing the city.", [{ label: 'OK', fn: clearBanner }], 6000);
        return;
      }
      locateBtn.setAttribute('aria-pressed', 'true');
      origin = { lat: pos.coords.latitude, lon: pos.coords.longitude, label: 'you', acc: pos.coords.accuracy };
      sortByDistance = true;
      api.setGeo(null);
      api.setUser({ lon: origin.lon, lat: origin.lat, acc: pos.coords.accuracy });
      api.map?.flyTo({ center: [origin.lon, origin.lat], zoom: 15, padding: mapPadding(), duration: 800 });
      clearBanner();
      shown = PAGE;
      renderSheet();
    },
    () => {
      locateBtn.classList.remove('busy');
      showBanner('Could not get your location. Allow location access in your browser to sort by distance.', [{ label: 'OK', fn: clearBanner }], 7000);
    },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 },
  );
}

/* ---------- filters dialog ---------- */
const dialog = $('#dialog'), panel = $('#dialogPanel');
let lastFocus: HTMLElement | null = null;
function openDialog() {
  lastFocus = document.activeElement as HTMLElement;
  dialog.hidden = false;
  setBackgroundInert(true);
  renderDialog();
  panel.focus();
}
function setBackgroundInert(on: boolean) {
  for (const el of Array.from(app.children)) if (el !== dialog) (el as HTMLElement).inert = on;
}
function closeDialog() {
  dialog.hidden = true;
  setBackgroundInert(false);
  lastFocus?.focus?.();
}
$('#dialogBackdrop').addEventListener('click', closeDialog);
function renderDialog() {
  const { types, cuisines } = facetCounts(places, filters, openMap);
  const opt = (label: string, count: number, on: boolean, fn: () => void) =>
    h('button', { class: `opt${count === 0 ? ' zero' : ''}`, 'aria-pressed': String(on), onclick: fn }, label, h('small', {}, String(count)));
  const toggle = (set: Set<string>, k: string) => () => change(() => (set.has(k) ? set.delete(k) : set.add(k)));
  const scroll = panel.querySelector('.dlg-body')?.scrollTop ?? 0;
  panel.replaceChildren(
    h('div', { class: 'dlg-head' }, h('h2', {}, 'Filters'),
      h('button', { class: 'text-btn', onclick: () => change(() => { filters.types.clear(); filters.cuisines.clear(); filters.openNow = false; }) }, 'Reset'),
      h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: closeDialog }, icon('close'))),
    h('div', { class: 'dlg-body' },
      h('button', { class: 'switch-row', role: 'switch', 'aria-checked': String(filters.openNow), onclick: toggleOpen }, h('span', {}, 'Open now'), h('span', { class: 'switch' })),
      h('h3', {}, 'Place type'),
      h('div', { class: 'wrap' }, TYPE_GROUPS.map((g) => opt(g.label, types.get(g.key) ?? 0, filters.types.has(g.key), toggle(filters.types, g.key)))),
      h('h3', {}, 'Cuisine'),
      h('div', { class: 'wrap' },
        [...CUISINE_GROUPS.map((g) => [g.key, g.label] as const), [MORE_KEY, 'Other cuisines'] as const]
          .map(([k, l]) => opt(l, cuisines.get(k) ?? 0, filters.cuisines.has(k), toggle(filters.cuisines, k)))),
    ),
    h('div', { class: 'dlg-foot' }, h('button', { class: 'btn primary block', onclick: closeDialog }, `Show ${visible.length} ${visible.length === 1 ? 'place' : 'places'}`)),
  );
  const nb = panel.querySelector('.dlg-body');
  if (nb) nb.scrollTop = scroll;
}

/* ---------- hash routing ---------- */
function handleHash() {
  let hash = '';
  try { hash = decodeURIComponent(location.hash.slice(1)); } catch { return; }
  if (hash.startsWith('place=')) {
    const id = hash.slice(6);
    if (byId.has(id)) { if (id !== selectedId) select(id, { fly: true, push: false }); }
    else {
      history.replaceState(null, '', location.pathname + location.search);
      showBanner('Place not found. It may have been removed from the map.', [{ label: 'OK', fn: clearBanner }], 6000);
    }
  } else if (hash.startsWith('saved=')) {
    const ids = decodeIds(hash.slice(6)).filter((id) => byId.has(id));
    history.replaceState(null, '', location.pathname + location.search);
    const fresh = ids.filter((id) => !saved.includes(id));
    if (!ids.length) return;
    if (!fresh.length) return showBanner('Everything in this shared list is already saved.', [{ label: 'OK', fn: clearBanner }], 5000);
    showBanner(`Someone shared ${ids.length} ${ids.length === 1 ? 'place' : 'places'} with you. Add ${fresh.length} to your saved list?`, [
      { label: 'Not now', fn: clearBanner },
      { label: 'Add', primary: true, fn: () => {
        saved = [...fresh, ...saved];
        persistSaved(saved);
        view = 'saved';
        api.setPlaces(visible, new Set(saved), filters.mode);
        clearBanner();
        renderSheet();
        setSheet('half');
      } },
    ]);
  }
}
addEventListener('hashchange', handleHash);
addEventListener('popstate', () => { if (view === 'place' && !location.hash.startsWith('#place=')) closePlaceView(); });

/* ---------- boot ---------- */
renderChips();
wireDrag();
addEventListener('resize', layoutSheet);
let tilesWarned = false;
function mapError(kind: 'webgl' | 'tiles') {
  if (kind === 'tiles') {
    if (tilesWarned) return;
    tilesWarned = true;
    showBanner('Map tiles unavailable. The list and search still work.', [{ label: 'OK', fn: clearBanner }], 8000);
  } else showBanner('The map needs WebGL, which this browser has turned off. The list and search still work.', [{ label: 'OK', fn: clearBanner }]);
}
api = createMap('map', (id) => select(id, { fly: true }), mapError);
async function boot() {
  clearBanner();
  head.replaceChildren(h('div', { class: 'head-row' }, h('div', { class: 'head-title' }, 'Loading places')));
  body.replaceChildren();
  setSheet(desktop() ? 'full' : 'peek');
  try {
    places = await loadPlaces();
  } catch {
    head.replaceChildren(h('div', { class: 'head-row' }, h('div', { class: 'head-title' }, 'Places did not load')));
    showBanner('Could not load the places. Check your connection and try again.', [{ label: 'Retry', primary: true, fn: boot }]);
    return;
  }
  for (const p of places) byId.set(p.id, p);
  const kept = [...new Set(saved)].filter((id) => byId.has(id));
  if (kept.length !== saved.length) { saved = kept; persistSaved(saved); }
  applyFilters();
  renderSheet();
  setSheet(desktop() ? 'full' : 'peek');
  handleHash();
}
boot();
