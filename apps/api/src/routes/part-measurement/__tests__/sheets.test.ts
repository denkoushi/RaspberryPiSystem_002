import { expect, it } from 'vitest';

import { listFinalizedSheetsQuerySchema } from '../sheets.js';

it.each([false, true])('U109 parses finalized-list query flags with includeCancelled=%s', (includeCancelled) => {
  const includeInvalidated = !includeCancelled;
  expect(listFinalizedSheetsQuerySchema.parse({
    includeCancelled: String(includeCancelled),
    includeInvalidated: String(includeInvalidated)
  })).toMatchObject({ includeCancelled, includeInvalidated });
});
