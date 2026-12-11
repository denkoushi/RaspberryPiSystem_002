export const WEEKLY_SUMMARY_KINDS = ['default', 'procedure-manuals'] as const;
export type WeeklySummaryKind = typeof WEEKLY_SUMMARY_KINDS[number];

export const WEEKLY_SUMMARY_ATTACHMENT_LIMIT = 14_000_000;

/** 加工機日常点検の CSV ダッシュボード（固定 ID） */
export const MACHINE_DAILY_INSPECTION_DASHBOARD_ID = '7d193f27-52f2-4c5f-be96-071a7208ac4a';

export function assertWeeklySummarySendDate(date: string): void {
  const at = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== date) {
    throw new Error('--date は YYYY-MM-DD で指定してください');
  }
}

export const MACHINE_CLASS_ORDER: readonly string[] = [
  'マシニングセンター',
  'CNC旋盤',
  '普通旋盤',
  '高速精密旋盤',
  '倣旋盤',
  'フライス盤',
  '平面研削盤',
  'ラジアルボール盤',
  'タッピングボール盤',
  '卓上ボール盤',
  '精密卓上ボール盤',
  '立型帯鋸盤',
  'アルミ切断機',
  '門型三次元測定機',
  '非接触式三次元測定機',
];

export const RIGGING_LOCATION_ORDER: readonly string[] = [
  'HS北',
  'MPE北',
  'FJV',
  'HN80C',
  '7号機裏',
  'MCR北',
  'N7東',
  '岡本NC',
  '森精機',
  '塗装場',
];

/** 部品の加工・検査の状況表に出す機種(生産日程の製番→機種名と全角のまま完全一致)。表の並び順。 */
export const WEEKLY_SUMMARY_MACHINES: readonly string[] = [
  'ＤＦＬ７１６１ＸＹ（高精度２）－３５０３９９８',
  'ＤＡＤ３３５１ＸＹＺ－３７２４３４３',
  'ＤＡＤ３３５０ＸＹＺＧ－３０００６５４',
];

/** 部品の状況表の対象にする製番の下限(初回取込日、JST)。それより前の製番は図面も検査も今の運用と違う。 */
export const WEEKLY_SUMMARY_SERIAL_SINCE = '2026-04-22';

/** 下限より前の取込でも出す製番。見本で63製番のままと決めた分。 */
export const WEEKLY_SUMMARY_EXTRA_SERIALS: readonly string[] = [
  'BA1S7301', 'BA1S7321', 'BA1S7322', 'BA1S7345', 'BA1S7346',
  'BA1S8306', 'BA1S8307', 'BA1S8308', 'BA1S8309',
  'BA1S8320', 'BA1S8321', 'BA1S8322', 'BA1S8323',
];
