import { describe, expect, it } from 'vitest';

import { readProductionScheduleRowKeyFields } from '../production-schedule-snapshot-fields.js';

describe('readProductionScheduleRowKeyFields', () => {
  it('returns raw values without trimming or string conversion', () => {
    expect(
      readProductionScheduleRowKeyFields({
        ProductNo: 1234,
        FSEIBAN: ' FS-1 ',
        FHINCD: 'PART-1',
        FHINMEI: '品名',
        FSIGENCD: '',
        FKOJUN: 20,
      })
    ).toEqual({
      manufacturingOrderNo: 1234,
      seiban: ' FS-1 ',
      partCode: 'PART-1',
      partName: '品名',
      resourceCode: '',
      processOrder: 20,
    });
  });

  it('returns null for missing keys, JSON null values and null rowData', () => {
    const allNull = {
      manufacturingOrderNo: null,
      seiban: null,
      partCode: null,
      partName: null,
      resourceCode: null,
      processOrder: null,
    };
    expect(readProductionScheduleRowKeyFields({ FKOJUN: null })).toEqual(allNull);
    expect(readProductionScheduleRowKeyFields(null)).toEqual(allNull);
    expect(readProductionScheduleRowKeyFields(undefined)).toEqual(allNull);
  });
});
