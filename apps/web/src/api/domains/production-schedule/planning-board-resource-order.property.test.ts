import fc from 'fast-check';
import { expect, it } from 'vitest';

import { resourceOrderBody } from './planning-board-resource-order';

const items = Array.from({ length: 3100 }, (_, i) => ({
  itemId: 'row:' + 'x'.repeat(80) + i, itemRevision: String(i).padStart(64, '0'), overrideVersion: i
}));
const request = { resourceCd: '021', laneCategory: 'cutting' as const, sourceRevision: 'board',
  laneRevisions: { '021': 'a'.repeat(64) }, items };

it('leaves old requests untouched through 2000 or without a guard', () => {
  for (const body of [{ ...request, items: items.slice(0, 2000) }, { ...request, laneRevisions: undefined }]) {
    expect(resourceOrderBody(body)).toBe(body);
  }
});

it('preserves the full movement hint without retransmitting the list', () => {
  const body = resourceOrderBody({ ...request, movedIds: items.map(i => i.itemId) });
  expect(body).toMatchObject({ movedIds: 'all', itemChecks: [] });
  expect(JSON.stringify(body).length).toBeLessThan(400000);
});

it('preserves every slot, pin flag and manual revision deterministically', () => {
  fc.assert(fc.property(fc.integer({ min: 0, max: 3099 }), fc.integer({ min: 0, max: 3099 }), fc.boolean(), (moved, pin, orderPinned) => {
    const refs = [...items];
    refs[pin] = { ...items[pin], ...{ orderPinned } };
    const input = { ...request, items: refs, movedIds: [refs[moved].itemId] };
    const body = resourceOrderBody(input);
    expect(body).not.toHaveProperty('items');
    expect(body).toEqual(expect.objectContaining({ itemIds: items.map(i => i.itemId), itemRevisionTags: items.map(i => i.itemRevision.slice(0, 12)),
      itemChecks: refs.filter((_, i) => i === moved || i === pin), movedIds: input.movedIds }));
    expect(JSON.stringify(resourceOrderBody(input))).toBe(JSON.stringify(body));
    expect(input.items).toBe(refs);
  }), { numRuns: 20 });
});
