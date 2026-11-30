import { describe, expect, it } from 'vitest';

import { ar } from '../src/i18n/ar';
import { en } from '../src/i18n/en';

const PLURAL = /_(zero|one|two|few|many|other)$/;

function flatten(o: object, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(o)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object') Object.assign(out, flatten(v as object, key));
    else out[key] = String(v);
  }
  return out;
}

const base = (k: string) => k.replace(PLURAL, '');
const vars = (s: string) => [...s.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();

describe('i18n', () => {
  const E = flatten(en);
  const A = flatten(ar);

  it('Arabic has every English key (plural keys may use Arabic plural categories)', () => {
    const aBases = new Set(Object.keys(A).map(base));
    const missing = Object.keys(E).filter((k) => !(k in A) && !(PLURAL.test(k) && aBases.has(base(k))));
    expect(missing).toEqual([]);
  });

  it('Arabic has no keys English lacks', () => {
    const eBases = new Set(Object.keys(E).map(base));
    const extra = Object.keys(A).filter((k) => !(k in E) && !(PLURAL.test(k) && eBases.has(base(k))));
    expect(extra).toEqual([]);
  });

  it('every Arabic plural group has the _other form i18next falls back to', () => {
    const groups = new Set(Object.keys(A).filter((k) => PLURAL.test(k)).map(base));
    expect([...groups].filter((g) => !(`${g}_other` in A))).toEqual([]);
  });

  it('interpolation variables match', () => {
    const bad = Object.keys(E).filter((k) => k in A && vars(E[k]!).join() !== vars(A[k]!).join()
      && !(PLURAL.test(k) && vars(A[k]!).every((v) => vars(E[k]!).includes(v))));
    expect(bad).toEqual([]);
  });

  it('no empty strings', () => {
    expect(Object.entries({ ...E, ...A }).filter(([, v]) => !v.trim()).map(([k]) => k)).toEqual([]);
  });
});
