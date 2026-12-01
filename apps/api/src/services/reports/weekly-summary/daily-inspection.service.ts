import { DAY_MS } from '../../../lib/jst-date.js';
import { prisma } from '../../../lib/prisma.js';
import { MEASURING_INSTRUMENT_LOANS_DASHBOARD_ID } from '../../measuring-instruments/constants.js';
import { RIGGING_SLINGS_INSPECTION_POWERAPPS_DASHBOARD_ID } from '../../rigging/constants.js';
import { resolveJstDayRange } from '../../visualization/data-sources/_shared/data-source-utils.js';
import {
  aggregateInstrumentLoans,
  aggregateMachineInspections,
  aggregateRiggingInspections,
  resolveWeeklySummaryDays,
  type InstrumentLoanSummary,
  type MachineInspectionSummary,
  type RiggingInspectionSummary,
} from './daily-inspection.js';
import { MACHINE_DAILY_INSPECTION_DASHBOARD_ID } from './weekly-summary.config.js';

export type DailyInspections = {
  days: string[];
  machines: MachineInspectionSummary[];
  riggings: RiggingInspectionSummary[];
  instruments: InstrumentLoanSummary[];
};

/** 日常点検3種の30日分の集計(読み取り専用)。createdBefore は過去時点の再現用。 */
export async function loadDailyInspections(
  sendDateYmd: string,
  options?: { createdBefore?: Date },
): Promise<DailyInspections> {
  const days = resolveWeeklySummaryDays(sendDateYmd);
  const first = resolveJstDayRange(days[0]!).start;
  const from = new Date(first.getTime() - 3 * DAY_MS);
  const riggingFrom = new Date(resolveJstDayRange(days[days.length - 1]!).start.getTime() - 92 * DAY_MS);
  const createdAt = options?.createdBefore ? { createdAt: { lt: options.createdBefore } } : {};
  // 終わりでは絞らない。日付の列を読めない行の occurredAt は取り込み時刻になる。日の判定は集計側で行う。
  const readRows = (csvDashboardId: string, gte: Date) =>
    prisma.csvDashboardRow.findMany({
      where: { csvDashboardId, occurredAt: { gte }, ...createdAt },
      select: { id: true, rowData: true },
    });
  const [machineRows, riggingRows, instrumentRows, machines, gears] = await Promise.all([
    readRows(MACHINE_DAILY_INSPECTION_DASHBOARD_ID, from),
    readRows(RIGGING_SLINGS_INSPECTION_POWERAPPS_DASHBOARD_ID, riggingFrom),
    readRows(MEASURING_INSTRUMENT_LOANS_DASHBOARD_ID, from),
    prisma.machine.findMany({
      where: { operatingStatus: '稼働中' },
      select: { equipmentManagementNumber: true, name: true, classification: true },
    }),
    prisma.riggingGear.findMany({
      select: { managementNumber: true, idNum: true, name: true, storageLocation: true },
    }),
  ]);
  return {
    days,
    machines: aggregateMachineInspections(machines, machineRows, days),
    riggings: aggregateRiggingInspections(gears, riggingRows, days),
    instruments: aggregateInstrumentLoans(instrumentRows, days),
  };
}
