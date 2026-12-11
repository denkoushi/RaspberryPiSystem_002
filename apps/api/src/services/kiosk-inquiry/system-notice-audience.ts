import type { Prisma } from '@prisma/client';

type KeyMatch = { startsWith: string; endsWith?: string };

/**
 * 保守向けの知らせ(人が現場でできることが無く、保守側が直すもの)。
 * スレッドは一覧に残すが、端末の未読の数には入れない。ここに無いキーは人向け。
 * 新しい知らせは人向けで始まるので、黙って見えなくなることはない。
 */
export const MAINTENANCE_NOTICE_KEYS: readonly KeyMatch[] = [
  { startsWith: 'status:', endsWith: ':clock-skew' },
  { startsWith: 'status:', endsWith: ':temperature' },
  { startsWith: 'status:', endsWith: ':disk' },
  { startsWith: '["kiosk_ui_error",' },
  { startsWith: '["os_update_health",' },
  { startsWith: '["storage_health",', endsWith: ',"storage_write_rate_high"]' },
  { startsWith: '["storage_health",', endsWith: ',"root_inode_usage_high"]' },
  { startsWith: 'alerts-inbox:' },
  { startsWith: 'file:pi5-scheduled-job-failed:' },
  // 失敗直後の知らせ。人向けは pi5-backup:*:stale(36時間)の側。
  // storage-backup-pi4-sd-failed は36時間の側が無いので人向けのまま。
  { startsWith: 'file:storage-backup-google-drive-dr-failed' },
  { startsWith: 'file:storage-backup-oracle-dr-copy-failed' },
  { startsWith: 'file:storage-backup-verify-failed' },
  { startsWith: 'file:storage-maintenance-failed' },
  { startsWith: 'file:jpcert-advisory-fetch-error' },
  { startsWith: 'file:pi5-watchdog-recovered' },
  { startsWith: 'pi5-backup:verify-' },
  { startsWith: 'dgx-backup:' },
  { startsWith: 'pi5:https:' },
  { startsWith: 'pi5-power:' },
];

export function isMaintenanceNoticeKey(key: string | null | undefined): boolean {
  if (!key) return false;
  return MAINTENANCE_NOTICE_KEYS.some((m) => key.startsWith(m.startsWith) && (!m.endsWith || key.endsWith(m.endsWith)));
}

/** 人向けの知らせだけに絞る条件(未読の数に使う)。 */
// SQL の NOT は空のキーを落とすので、キーの無いスレッドは別に残す。
export const peopleNoticeWhere: Prisma.KioskInquiryThreadWhereInput = {
  OR: [
    { noticeKey: null },
    { NOT: { OR: MAINTENANCE_NOTICE_KEYS.map(({ startsWith, endsWith }) => ({ noticeKey: { startsWith, ...(endsWith ? { endsWith } : {}) } })) } },
  ],
};
