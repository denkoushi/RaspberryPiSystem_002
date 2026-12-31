import ExcelJS from 'exceljs';
import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import { parseInternalScheduleMinutesXlsx } from './parse-internal-schedule-minutes.js';

it('only inherits a parts column agreed on by both surrounding headers', async () => {
  await fc.assert(fc.asyncProperty(
    fc.integer({ min: 2, max: 8 }), fc.boolean(), fc.integer({ min: 1, max: 28 }),
    async (parts, shifted, day) => {
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet('0415結果');
      sheet.getCell('B1').value = new Date('2028-04-15Z');
      sheet.getCell('A2').value = '製番';
      sheet.getCell(2, parts).value = '部品';
      sheet.getCell('A3').value = '【外注組立】';
      sheet.getCell('A4').value = 'ZZ000001';
      sheet.getCell(4, parts).value = `4/${day}`;
      sheet.getCell(4, parts + 1).value = '5/1';
      sheet.getCell('A5').value = '製番';
      sheet.getCell(5, shifted ? parts + 1 : parts).value = '部品';
      sheet.getCell('A6').value = 'ZZ000002';

      const result = await parseInternalScheduleMinutesXlsx({
        buffer: Buffer.from(await workbook.xlsx.writeBuffer()), filename: 'fixture.xlsx', receivedAt: null
      });
      if (!result.ok) throw new Error(result.reason);
      const block = result.blocks.find((entry) => entry.seiban === 'ZZ000001');
      if (shifted) expect(block).toBeUndefined();
      else expect(block?.partsCompleteDate).toBe(`2028-04-${String(day).padStart(2, '0')}`);
    }
  ), { numRuns: 20 });
});
