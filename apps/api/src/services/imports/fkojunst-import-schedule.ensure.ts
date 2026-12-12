import type { BackupConfig } from '../backup/backup-config.js';
import { BackupConfigLoader } from '../backup/backup-config.loader.js';
import { ensureCustomerScawCsvImportSchedule } from './customer-scaw-import-schedule.policy.js';
import { ensureFkobainoCsvImportSchedule } from './fkobaino-import-schedule.policy.js';
import { ensureFkojunstCsvImportSchedule } from './fkojunst-import-schedule.policy.js';
import { ensureFkojunstStatusMailCsvImportSchedule } from './fkojunst-status-mail-import-schedule.policy.js';
import { ensureSeibanMachineNameSupplementCsvImportSchedule } from './seiban-machine-name-supplement-import-schedule.policy.js';
import { ensureRiggingSlingsInspectionCsvImportSchedule } from './slings-inspection-import-schedule.policy.js';
import { ensureScawStfutekigoCsvImportSchedule } from './scaw-stfutekigo-import-schedule.policy.js';
import { ensureItemInventoryGmailCsvImportSchedule } from './item-inventory-import-schedule.policy.js';
import { ensureProcedureMaterialGmailCsvImportSchedule } from './procedure-material-import-schedule.policy.js';
import { ensureMachineSignalGmailCsvImportSchedule } from '../machine-signal/machine-signal-import-schedule.policy.js';

import { buildDefaultDScheduleMinutesImportSchedule, D_SCHEDULE_MINUTES_SCHEDULE_ID } from './system-csv-import-schedule-builtin-rows.js';

export function ensureProductionScheduleCsvImportSchedules(config: BackupConfig): {
  config: BackupConfig;
  repaired: boolean;
} {
  const fkojunstEnsured = ensureFkojunstCsvImportSchedule(config);
  const fkojunstStatusMailEnsured = ensureFkojunstStatusMailCsvImportSchedule(fkojunstEnsured.config);
  const seibanEnsured = ensureSeibanMachineNameSupplementCsvImportSchedule(fkojunstStatusMailEnsured.config);
  const customerScawEnsured = ensureCustomerScawCsvImportSchedule(seibanEnsured.config);
  const fkobainoEnsured = ensureFkobainoCsvImportSchedule(customerScawEnsured.config);
  const riggingSlingsEnsured = ensureRiggingSlingsInspectionCsvImportSchedule(fkobainoEnsured.config);
  const scawStfutekigoEnsured = ensureScawStfutekigoCsvImportSchedule(riggingSlingsEnsured.config);
  const itemInventoryEnsured = ensureItemInventoryGmailCsvImportSchedule(scawStfutekigoEnsured.config);
  const machineSignalEnsured = ensureMachineSignalGmailCsvImportSchedule(itemInventoryEnsured.config);
  const procedureMaterialEnsured = ensureProcedureMaterialGmailCsvImportSchedule(machineSignalEnsured.config);
  const schedules = procedureMaterialEnsured.config.csvImports ?? [];
  const addedMinutes = !schedules.some((row) => row.id === D_SCHEDULE_MINUTES_SCHEDULE_ID || row.targets?.some((target) => target.type === 'dScheduleMinutesGmail'));
  return {
    config: addedMinutes ? { ...procedureMaterialEnsured.config, csvImports: [...schedules, buildDefaultDScheduleMinutesImportSchedule()] } : procedureMaterialEnsured.config,
    repaired:
      fkojunstEnsured.repaired ||
      fkojunstStatusMailEnsured.repaired ||
      seibanEnsured.repaired ||
      customerScawEnsured.repaired ||
      fkobainoEnsured.repaired ||
      riggingSlingsEnsured.repaired ||
      scawStfutekigoEnsured.repaired ||
      itemInventoryEnsured.repaired ||
      machineSignalEnsured.repaired ||
      procedureMaterialEnsured.repaired || addedMinutes,
  };
}

/**
 * backup.json 読み込み後に生産日程系の固定 Gmail スケジュールを保証し、必要ならディスクへ保存する。
 */
export async function loadBackupConfigWithFkojunstImportScheduleEnsured(): Promise<{
  config: BackupConfig;
  repaired: boolean;
}> {
  const config = await BackupConfigLoader.load();
  const { config: next, repaired } = ensureProductionScheduleCsvImportSchedules(config);
  if (repaired && typeof (BackupConfigLoader as { save?: (config: BackupConfig) => Promise<void> }).save === 'function') {
    await BackupConfigLoader.save(next);
  }
  return { config: next, repaired };
}
