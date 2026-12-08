import { describe, expect, it, vi } from 'vitest';

import {
  findByTemplateFkojunPreference,
  isTemplateFkojunUsableForSchedule,
  pickByTemplateFkojunPreference,
  templateFkojunLookupOrder
} from '../template-fkojun-preference.js';

describe('templateFkojunLookupOrder', () => {
  it('工順が空・null・空白だけなら共通版だけ', () => {
    expect(templateFkojunLookupOrder('')).toEqual(['']);
    expect(templateFkojunLookupOrder(null)).toEqual(['']);
    expect(templateFkojunLookupOrder(undefined)).toEqual(['']);
    expect(templateFkojunLookupOrder('  ')).toEqual(['']);
  });
  it('工順があれば専用版→共通版', () => {
    expect(templateFkojunLookupOrder(' 10 ')).toEqual(['10', '']);
  });
});

describe('isTemplateFkojunUsableForSchedule', () => {
  it('空・null・同じ工順は使える', () => {
    expect(isTemplateFkojunUsableForSchedule('', '10')).toBe(true);
    expect(isTemplateFkojunUsableForSchedule(null, '10')).toBe(true);
    expect(isTemplateFkojunUsableForSchedule('10', '10')).toBe(true);
    expect(isTemplateFkojunUsableForSchedule(' 10 ', '10 ')).toBe(true);
  });
  it('違う工順は使えない', () => {
    expect(isTemplateFkojunUsableForSchedule('20', '10')).toBe(false);
    expect(isTemplateFkojunUsableForSchedule('20', '')).toBe(false);
  });
});

describe('pickByTemplateFkojunPreference', () => {
  const map = (entries: Record<string, string>) => (fk: string) => entries[fk];
  it('専用版と共通版があれば専用版', () => {
    expect(pickByTemplateFkojunPreference('10', map({ '10': 'dedicated', '': 'common' }))).toBe('dedicated');
  });
  it('共通版だけなら共通版', () => {
    expect(pickByTemplateFkojunPreference('10', map({ '': 'common' }))).toBe('common');
  });
  it('専用版だけで共通版が無くても専用版', () => {
    expect(pickByTemplateFkojunPreference('10', map({ '10': 'dedicated' }))).toBe('dedicated');
  });
  it('工順が空なら共通版だけを見る', () => {
    expect(pickByTemplateFkojunPreference(null, map({ '10': 'dedicated', '': 'common' }))).toBe('common');
    expect(pickByTemplateFkojunPreference('  ', map({ '10': 'dedicated' }))).toBeUndefined();
  });
});

describe('findByTemplateFkojunPreference', () => {
  it('専用版が見つかったら共通版を問い合わせない', async () => {
    const find = vi.fn(async (fk: string) => (fk === '10' ? 'dedicated' : 'common'));
    await expect(findByTemplateFkojunPreference('10', find)).resolves.toBe('dedicated');
    expect(find).toHaveBeenCalledTimes(1);
    expect(find).not.toHaveBeenCalledWith('');
  });
  it('専用版が無ければ共通版を順に問い合わせる', async () => {
    const find = vi.fn(async (fk: string) => (fk === '' ? 'common' : null));
    await expect(findByTemplateFkojunPreference('10', find)).resolves.toBe('common');
    expect(find.mock.calls.map((c) => c[0])).toEqual(['10', '']);
  });
  it('工順が空なら共通版だけ問い合わせ、無ければ null', async () => {
    const find = vi.fn(async () => null);
    await expect(findByTemplateFkojunPreference(undefined, find)).resolves.toBeNull();
    expect(find.mock.calls.map((c) => c[0])).toEqual(['']);
  });
});
