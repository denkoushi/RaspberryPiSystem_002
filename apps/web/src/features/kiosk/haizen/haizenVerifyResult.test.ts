import { describe, expect, it } from 'vitest';

import { filterVerifyRecordsByResult } from './haizenVerifyResult';

const rec = (id: string, verifiedAt: string, result: 'match' | 'mismatch', recheckOutcome: 'match' | 'mismatch' | null = null) => ({ id, verifiedAt, result, recheckOutcome });

describe('filterVerifyRecordsByResult', () => {
  const records = [rec('a', '2026-01-01', 'match'), rec('b', '2026-01-03', 'mismatch', 'match'), rec('c', '2026-01-02', 'mismatch')];
  it('keeps everything for all, newest first', () => {
    expect(filterVerifyRecordsByResult(records, 'all').map(r => r.id)).toEqual(['b', 'c', 'a']);
  });
  it('filters by the effective result', () => {
    expect(filterVerifyRecordsByResult(records, 'match').map(r => r.id)).toEqual(['b', 'a']);
    expect(filterVerifyRecordsByResult(records, 'mismatch').map(r => r.id)).toEqual(['c']);
  });
});
