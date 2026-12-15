import { describe, expect, it } from 'vitest';

import { prisma } from '../../lib/prisma.js';

process.env.DATABASE_URL ??= 'postgresql://postgres:postgres@localhost:5432/borrow_return';

// 品質記録は親の行を消しても黙って一緒に消えてはいけない(ON DELETE RESTRICT)。
const QUALITY_RECORD_FOREIGN_KEYS = [
  'AssemblyTorqueRecord_sessionId_fkey',
  'AssemblyTorqueWrenchConfirmation_sessionId_fkey',
  'AssemblyTorqueAgentEvent_torqueRecordId_fkey',
  'AssemblyCheckRecord_sessionId_fkey',
  'AssemblyAreaRestartLog_sessionId_fkey',
  'AssemblyWorkSessionApproval_sessionId_fkey',
  'InspectionRecord_employeeId_fkey',
  'RiggingInspectionRecord_employeeId_fkey',
  'InspectionRecord_measuringInstrumentId_fkey',
  'InspectionRecord_inspectionItemId_fkey',
  'RiggingInspectionRecord_riggingGearId_fkey',
  'PartMeasurementResult_sheetId_fkey'
];

describe('品質記録の外部キー', () => {
  it('親の削除で品質記録が連鎖して消えない', async () => {
    const rows = await prisma.$queryRaw<{ conname: string; confdeltype: string }[]>`
      SELECT conname, confdeltype::text AS confdeltype FROM pg_constraint
      WHERE contype = 'f' AND conname = ANY(${QUALITY_RECORD_FOREIGN_KEYS})
    `;
    const actions = Object.fromEntries(rows.map((row) => [row.conname, row.confdeltype]));
    expect(actions).toEqual(Object.fromEntries(QUALITY_RECORD_FOREIGN_KEYS.map((name) => [name, 'r'])));
  });
});
