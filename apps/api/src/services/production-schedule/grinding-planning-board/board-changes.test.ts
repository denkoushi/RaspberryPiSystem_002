import type { GrindingPlanningBoardFields, GrindingPlanningBoardItem as Item } from '@raspi-system/shared-types';
import { expect, it } from 'vitest';
import { sha256Hex } from '../../../lib/sha256.js';
import { boardChanges } from './board-changes.js';

const board = { siteKey: 'A', category: 'cutting', loadDeferred: undefined } as GrindingPlanningBoardFields;
const item = (itemId: string, fseiban = itemId) => ({ itemId, fseiban } as Item);
const enrich = async (page: Item[]) => page.map(() => ({ arrived: true }));
const index = (key: string) => parseInt(sha256Hex(key).slice(0, 8), 16) % 256;
const empty = (): string[] => Array(256).fill('');

it('groups by seiban with itemId fallback, ignores wrong length versions and omits undefined fields', async () => {
  const items = [item('a', 'A'), item('b', 'A'), item('c', '')];
  const result = await boardChanges(items, board, enrich, { chunkVersions: ['old'] });
  expect(result.chunks.map(c => c.index)).toEqual([index('A'), index('c')].sort((a, b) => a - b));
  expect(result.chunks.find(c => c.index === index('A'))!.items).toHaveLength(2);
  expect(Object.keys(result.fields)).toEqual(['siteKey', 'category']);
  expect(Object.keys(result.fieldVersions)).toEqual(Object.keys(result.fields));
  const wrong = empty();
  for (const c of result.chunks) wrong[c.index] = c.version;
  expect(await boardChanges(items, board, enrich, { chunkVersions: [...wrong, ''] })).toEqual(result);
});

it('stops only after a whole chunk and sends empty replacements', async () => {
  const items = [item('a', 'A'), item('b', 'A')];
  const chunkVersions = empty();
  chunkVersions[255] = 'old';
  const first = await boardChanges(items, board, enrich, { chunkVersions, maxItems: 1 });
  expect(first.complete).toBe(false);
  expect(first).not.toHaveProperty('version');
  expect(first.chunks).toHaveLength(1);
  expect(first.chunks[0]!.items).toHaveLength(2);
  chunkVersions[index('A')] = first.chunks[0]!.version;
  const last = await boardChanges(items, board, enrich, { chunkVersions, maxItems: 1 });
  expect(last.chunks).toEqual([{ index: 255, version: '', items: [] }]);
  expect(last.complete).toBe(true);
  expect(last.fields).toEqual(first.fields);
});

it('limits the answer without maxItems and reads nothing past the limit', async () => {
  const items = Array.from({ length: 9000 }, (_, i) => item(String(i)));
  let read = 0;
  const result = await boardChanges(items, board, page => { read += page.length; return enrich(page); }, {});
  const sent = result.chunks.reduce((sum, chunk) => sum + chunk.items.length, 0);
  expect(result.complete).toBe(false);
  expect(sent).toBeGreaterThanOrEqual(3840);
  expect(sent).toBeLessThan(3840 + 100);
  expect(read).toBeLessThan(9000);
});

it('converges under edits, insertions, removals and changing limits, independent of order', async () => {
  const chunkVersions = empty();
  const local = new Map<number, Item[]>();
  const rows = new Map<string, Item>();
  let seed = 123;
  const random = (n: number) => (seed = seed * 16807 % 2147483647) % n;
  const sorted = (items: Item[]) => items.sort((a, b) => a.itemId.localeCompare(b.itemId));
  for (let round = 0; round < 40; round++) {
    for (let i = 0; i < 10; i++) {
      const id = String(random(50));
      if (random(3)) rows.set(id, { ...item(id, String(random(15))), version: round });
      else rows.delete(id);
    }
    const items = [...rows.values()];
    const full = await boardChanges(items, board, enrich, {});
    let complete = false;
    for (let attempt = 0; attempt <= 256 && !complete; attempt++) {
      const delta = await boardChanges(items.reverse(), board, enrich, { chunkVersions, maxItems: random(6) + 1 });
      for (const c of delta.chunks) {
        chunkVersions[c.index] = c.version;
        local.set(c.index, c.items);
      }
      complete = delta.complete;
      if (!complete) continue;
      expect(delta.version).toBe(full.version);
      expect(sorted([...local.values()].flat())).toEqual(sorted(items.map(i => ({ ...i, arrived: true }))));
    }
    expect(complete).toBe(true);
    expect((await boardChanges(items, board, enrich, { chunkVersions })).chunks).toEqual([]);
  }
});
