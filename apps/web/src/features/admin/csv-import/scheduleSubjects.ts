import { FIXED_GMAIL_SUBJECT_BY_TARGET_TYPE, ITEM_INVENTORY_GMAIL_SUBJECT_TOKENS } from '../../../api/backup';

import type { CsvImportSchedule, CsvImportSubjectPattern } from '../../../api/backup';
import type { CsvDashboard } from '../../../api/domains/csv-visualization';

/**
 * スケジュールが取り込む Gmail の件名を、API の取込と同じ順で並べる。
 * - csvDashboards: 件名パターン（有効・そのダッシュボード）→ ダッシュボードの件名
 * - 件名が固定の種別: その件名
 * - マスタ系: Gmail のときだけ、件名パターン（有効・その種別）→ スケジュールに書かれた件名
 */
export function scheduleGmailSubjects(
  schedule: Pick<CsvImportSchedule, 'provider' | 'targets'>,
  patterns: CsvImportSubjectPattern[],
  dashboards: Pick<CsvDashboard, 'id' | 'gmailSubjectPattern'>[]
): string[] {
  const subjects: string[] = [];
  const add = (subject: string | null | undefined) => {
    const trimmed = subject?.trim();
    if (trimmed && !subjects.includes(trimmed)) subjects.push(trimmed);
  };
  const enabledPatterns = (match: (pattern: CsvImportSubjectPattern) => boolean) =>
    patterns.filter((pattern) => pattern.enabled && match(pattern)).forEach((pattern) => add(pattern.pattern));

  for (const target of schedule.targets ?? []) {
    if (target.type === 'csvDashboards') {
      enabledPatterns((p) => p.importType === 'csvDashboards' && p.dashboardId === target.source);
      add(dashboards.find((dashboard) => dashboard.id === target.source)?.gmailSubjectPattern);
    } else if (target.type === 'itemInventoryGmail') {
      ITEM_INVENTORY_GMAIL_SUBJECT_TOKENS.forEach(add);
    } else if (target.type === 'dScheduleMinutesGmail') {
      add(target.source);
    } else if (FIXED_GMAIL_SUBJECT_BY_TARGET_TYPE[target.type]) {
      add(FIXED_GMAIL_SUBJECT_BY_TARGET_TYPE[target.type]);
    } else if (schedule.provider === 'gmail') {
      enabledPatterns((p) => p.importType === target.type);
      add(target.source);
    }
  }
  return subjects;
}
