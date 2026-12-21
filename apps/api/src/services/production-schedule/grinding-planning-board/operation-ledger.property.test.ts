import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import { operationHash } from './operation-ledger.js';

it('ignores insertion order for JSON objects inside arrays', () => {
  fc.assert(fc.property(fc.dictionary(fc.string(), fc.jsonValue()), object => {
    const hash = (item: unknown) => operationHash({ method: 'PUT', operationType: 'rank', routePath: '/rank', body: [item] });
    expect(hash(object)).toBe(hash(Object.fromEntries(Object.entries(object).reverse())));
  }));
});
