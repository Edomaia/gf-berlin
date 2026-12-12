const KEY = 'gf-berlin:saved';
const SHORT: Record<string, string> = { node: 'n', way: 'w', relation: 'r' };
const LONG: Record<string, string> = { n: 'node', w: 'way', r: 'relation' };

export function loadSaved(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function persistSaved(ids: string[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(ids));
  } catch {
    /* private mode */
  }
}

export function encodeIds(ids: string[]): string {
  return ids.map((id) => {
    const [t, n] = id.split('/');
    return (SHORT[t] ?? 'n') + n;
  }).join(',');
}

export function decodeIds(s: string): string[] {
  return [...new Set(s
    .split(',')
    .map((x) => {
      const m = /^([nwr])(\d+)$/.exec(x.trim());
      return m ? `${LONG[m[1]]}/${m[2]}` : '';
    })
    .filter(Boolean))];
}
