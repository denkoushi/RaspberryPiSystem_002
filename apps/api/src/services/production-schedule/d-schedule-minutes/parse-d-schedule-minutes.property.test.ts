import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import { buildWorkbook } from './__fixtures__/workbook.js';
import { parseDScheduleMinutesXlsx } from './parse-d-schedule-minutes.js';

it('reads a circle as the first row only when the other three numbers and all four keys agree', async () => {
  await fc.assert(fc.asyncProperty(
    fc.constantFrom('●', '〇', '○', '◯'), fc.integer({ min: 0, max: 3 }), fc.integer({ min: 0, max: 3 }),
    async (mark, wrongNumber, wrongKey) => {
      const { workbook, sheet, start } = buildWorkbook();
      sheet.getCell(start, 1).value = mark;
      if (wrongNumber) sheet.getCell(start + wrongNumber, 1).value = 9;
      if (wrongKey) sheet.getCell(start + wrongKey, 2).value = 'ZZZZ9999';

      const result = await parseDScheduleMinutesXlsx({
        buffer: Buffer.from(await workbook.xlsx.writeBuffer()), filename: '20260515.xlsx', receivedAt: null
      });
      if (!result.ok) throw new Error(result.reason);
      expect(result.blocks.some((block) => block.sourceRow === start)).toBe(!wrongNumber && !wrongKey);
    }
  ), { numRuns: 20 });
});
