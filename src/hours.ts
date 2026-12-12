// opening_hours is heavy: only loaded when the sheet opens or "Open now" is used.
let lib: Promise<any> | null = null;
const NOM = { address: { country_code: 'de', state: 'Berlin' }, lat: 52.52, lon: 13.4 };

export function loadHoursLib() {
  return (lib ??= import('opening_hours').then((m: any) => m.default ?? m));
}

/** A Date whose local fields show Europe/Berlin wall-clock time, whatever the viewer's timezone. */
export function berlinNow(): Date {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(new Date());
  const g = (t: string) => Number(parts.find((x) => x.type === t)!.value);
  return new Date(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second'));
}

function pad(n: number) {
  return String(n).padStart(2, '0');
}
function hm(d: Date) {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function when(d: Date, now: Date) {
  if (d.toDateString() === now.toDateString()) return hm(d);
  // More than ~6 days away (e.g. seasonal places): show the date, a bare weekday would read as "this week".
  if (d.getTime() - now.getTime() > 6 * 864e5) return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const day = d.toLocaleDateString('en-GB', { weekday: 'short' });
  return `${day} ${hm(d)}`;
}
export function untilLabel(d: Date) {
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

export interface HoursInfo {
  state: 'open' | 'closed' | 'unknown' | 'none';
  text: string;
}

export async function hoursInfo(hours: string | undefined): Promise<HoursInfo> {
  if (!hours) return { state: 'none', text: 'No hours listed' };
  try {
    const OH = await loadHoursLib();
    const oh = new OH(hours, NOM, { locale: 'en' });
    const now = berlinNow();
    const next = oh.getNextChange(now);
    if (oh.getUnknown(now)) return { state: 'unknown', text: 'Hours vary, check ahead' };
    if (oh.getState(now)) {
      return { state: 'open', text: next && next.getTime() - now.getTime() < 7 * 864e5 ? `Open now, closes ${when(next, now)}` : 'Open now' };
    }
    return { state: 'closed', text: next ? `Closed, opens ${when(next, now)}` : 'Closed' };
  } catch {
    return { state: 'unknown', text: 'Hours listed' };
  }
}

export async function computeOpenMap(items: { id: string; hours?: string }[]): Promise<Map<string, boolean>> {
  const OH = await loadHoursLib();
  const now = berlinNow();
  const out = new Map<string, boolean>();
  for (const it of items) {
    if (!it.hours) continue;
    try {
      const oh = new OH(it.hours, NOM, { locale: 'en' });
      out.set(it.id, !!oh.getState(now));
    } catch {
      /* invalid tag */
    }
  }
  return out;
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export interface WeekDay { label: string; text: string; today: boolean }
export type WeekHours = { kind: 'table'; days: WeekDay[]; todayText: string } | { kind: 'raw'; raw: string } | { kind: 'season'; text: string };

/** This week's real opening times (Europe/Berlin), Mon..Sun, seasonal rules already resolved. */
export async function weekHours(hours: string): Promise<WeekHours> {
  const raw: WeekHours = { kind: 'raw', raw: hours };
  try {
    const OH = await loadHoursLib();
    const oh = new OH(hours, NOM, { locale: 'en' });
    const now = berlinNow();
    const mon = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
    const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
    const end = addDays(mon, 7);
    const ivs: [Date, Date, boolean][] = oh.getOpenIntervals(addDays(mon, -1), addDays(end, 1)).map((i: any[]) => [i[0], i[1], !!i[2]]);
    if (ivs.some((i) => i[2]) || oh.getUnknown(now)) return raw;
    const segs: { s: number; e: number }[][] = Array.from({ length: 7 }, () => []); // minutes within day, e up to 1440
    for (let d = 0; d < 7; d++) {
      const d0 = addDays(mon, d).getTime(), d1 = addDays(mon, d + 1).getTime();
      for (const [a, b] of ivs) {
        const s = Math.max(a.getTime(), d0), e = Math.min(b.getTime(), d1);
        if (e > s) segs[d].push({ s: Math.round((s - d0) / 6e4), e: d1 - d0 === e - d0 ? 1440 : Math.round((e - d0) / 6e4) });
      }
    }
    // overnight: yesterday ends at 24:00 and today starts at 00:00 -> show it on yesterday's row
    const texts: string[][] = segs.map(() => []);
    const skipFirst = new Set<number>();
    for (let d = 0; d < 7; d++) {
      const f = (m: number) => `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`;
      const list = segs[d].map((x, k) => ({ ...x, k })).filter((x) => !(k0(skipFirst, d) && x.k === 0 && x.s === 0));
      for (const x of list) {
        let e = x.e;
        if (x.e === 1440 && x.s !== 0 && d < 6 && segs[d + 1][0]?.s === 0) { e = segs[d + 1][0].e; skipFirst.add(d + 1); }
        texts[d].push(x.s === 0 && x.e === 1440 ? 'Open 24 hours' : `${f(x.s)}–${f(e)}`);
      }
    }
    const today = (now.getDay() + 6) % 7;
    const days = DAYS.map((label, d) => ({ label, text: texts[d].join(', ') || 'Closed', today: d === today }));
    if (days.every((x) => x.text === 'Closed')) {
      // Whole week closed (seasonal or long break): one line with the reopening date instead of 7 "Closed" rows.
      const next = oh.getNextChange(now);
      return { kind: 'season', text: next ? `Closed until ${untilLabel(next)}` : 'Closed' };
    }
    if (days.every((x) => x.text === 'Open 24 hours')) return { kind: 'table', days, todayText: 'Open 24 hours' };
    return { kind: 'table', days, todayText: days[today].text };
  } catch {
    return raw;
  }
}
const k0 = (s: Set<number>, d: number) => s.has(d);
