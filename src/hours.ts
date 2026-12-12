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
  const day = d.toLocaleDateString('en-GB', { weekday: 'short' });
  return `${day} ${hm(d)}`;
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
