import { describe, expect, it } from 'vitest';

import { orderAssemblyArrivalParts, orderAssemblyArrivalSeibans } from './assemblyArrivalOrder';

import type { AssemblyArrivalPart, AssemblyArrivalSeiban } from '@raspi-system/shared-types';

describe('orderAssemblyArrivalSeibans', () => {
  it('moves checked product numbers to the top while keeping both groups in board order', () => {
    const rows: AssemblyArrivalSeiban[] = ['A04', 'A05', 'A02', 'A03'].map(fseiban => ({
      fseiban,
      machineName: '',
      counts: { received: 0, partial: 0, ordered: 0, unordered: 0 },
      total: 0,
      parts: []
    }));

    expect(orderAssemblyArrivalSeibans(rows, new Set(['A03', 'A05'])).map(row => row.fseiban))
      .toEqual(['A05', 'A03', 'A04', 'A02']);
    expect(orderAssemblyArrivalSeibans(rows, new Set())).toEqual(rows);
  });
});

describe('orderAssemblyArrivalParts', () => {
  it('orders parts by display status and then by part code', () => {
    const entries: Pick<AssemblyArrivalPart, 'code' | 'status'>[] = [
      { code: 'MD05', status: 'received' },
      { code: 'MD04', status: 'ordered' },
      { code: 'MD02', status: 'unordered' },
      { code: 'MD03', status: 'partial' },
      { code: 'MD01', status: 'ordered' }
    ];
    const parts: AssemblyArrivalPart[] = entries.map(entry => ({ ...entry, name: '', isMaterial: false, updatedAt: null }));

    expect(orderAssemblyArrivalParts(parts).map(part => part.code)).toEqual(['MD01', 'MD04', 'MD02', 'MD03', 'MD05']);
    expect(parts[0].code).toBe('MD05');
  });
});
