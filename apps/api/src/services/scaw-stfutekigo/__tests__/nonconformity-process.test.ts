import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { nonconformityTextSha256, resolveNonconformityProcesses } from '../nonconformity-process.js';

vi.mock('../../../lib/prisma.js', () => ({ prisma: {} }));
vi.mock('../../production-schedule/policies/resource-category-policy.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../production-schedule/policies/resource-category-policy.service.js')>()),
  getResourceCategoryPolicy: vi.fn(async () => ({ grindingResourceCds: ['305', '581'], cuttingExcludedResourceCds: ['10', 'MSZ'] }))
}));

const FIXED_TEXT = '  ＡＢＣ１２３　ドリル\n\n  径が   違う ';
const FIXED_HASH = '990d1d15d36c6219d02b5f410eed28d996e89a60b2e0224d658bff2aac0c69af';
const item = (id: string, no: string | null, content: string | null = `fixture-${id}`) => ({ id, manufacturingOrderNo: no, nonconformityContent: content });

describe('resolveNonconformityProcesses', () => {
  let dir: string;
  let storePath: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'nc-process-'));
    storePath = path.join(dir, 'retrieval-process.jsonl');
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));
  const clientOf = (rows: Array<{ productNo: string; resourceCd: string }>) => ({ $queryRaw: vi.fn().mockResolvedValue(rows) }) as never;

  it('hashes the same normalized text as the offline classifier', () => {
    expect(nonconformityTextSha256(FIXED_TEXT)).toBe(FIXED_HASH);
  });

  it('decides by routing: grinding only, cutting only; mixed, excluded-only and missing fall through', async () => {
    const client = clientOf([
      { productNo: 'O1', resourceCd: '305' }, { productNo: 'O1', resourceCd: '581' },
      { productNo: 'O2', resourceCd: '401' }, { productNo: 'O2', resourceCd: '10' },
      { productNo: 'O3', resourceCd: '305' }, { productNo: 'O3', resourceCd: '401' },
      { productNo: 'O4', resourceCd: '10' }, { productNo: 'O4', resourceCd: 'MSZ' }
    ]);
    const result = await resolveNonconformityProcesses(
      [item('a', 'O1'), item('b', ' O2 '), item('c', 'O3'), item('d', 'O4'), item('e', 'O5'), item('f', null)],
      { client, storePath }
    );
    expect(Object.fromEntries(result)).toEqual({ a: 'grinding', b: 'cutting', c: 'unknown', d: 'unknown', e: 'unknown', f: 'unknown' });
  });

  it('falls back to the stored classification by content hash and skips broken lines', async () => {
    const row = (textSha256: string, categoryId: string) => JSON.stringify({ schema: 'hermes-retrieval-process/v1', textSha256, categoryId, promptSha256: '0'.repeat(64), classifiedAt: 'x' });
    await writeFile(storePath, `broken\n${row(FIXED_HASH, 'cutting')}\n${row(nonconformityTextSha256('fixture-z'), 'nope')}\n`);
    const query = vi.fn();
    const result = await resolveNonconformityProcesses(
      [item('a', null, FIXED_TEXT), item('z', null, 'fixture-z'), item('n', null, null)],
      { client: { $queryRaw: query } as never, storePath }
    );
    expect(Object.fromEntries(result)).toEqual({ a: 'cutting', z: 'unknown', n: 'unknown' });
    expect(query).not.toHaveBeenCalled();
  });

  it('returns unknown without throwing when the store is missing', async () => {
    const result = await resolveNonconformityProcesses([item('a', null)], { client: clientOf([]), storePath });
    expect(result.get('a')).toBe('unknown');
  });

  it('skips the routing step when the query fails and still uses the store', async () => {
    await writeFile(storePath, `${JSON.stringify({ schema: 'hermes-retrieval-process/v1', textSha256: FIXED_HASH, categoryId: 'grinding', promptSha256: '0'.repeat(64), classifiedAt: 'x' })}\n`);
    const client = { $queryRaw: vi.fn().mockRejectedValue(new Error('db down')) } as never;
    const result = await resolveNonconformityProcesses([item('a', 'O1', FIXED_TEXT)], { client, storePath });
    expect(result.get('a')).toBe('grinding');
  });
});
