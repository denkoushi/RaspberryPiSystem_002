/** 1920x1080 標準表示で 1 ページに収めるカードの最大数（2 列 × 3 段）。 */
export const SELF_INSPECTION_MACHINE_BOARD_COLUMNS = 2;
export const SELF_INSPECTION_MACHINE_BOARD_MAX_ROWS_PER_PAGE = 3;
export const SUMMARY_PART_ROWS_PER_PAGE =
  SELF_INSPECTION_MACHINE_BOARD_COLUMNS * SELF_INSPECTION_MACHINE_BOARD_MAX_ROWS_PER_PAGE;
export const DEFAULT_SELF_INSPECTION_MACHINE_BOARD_PARTS_PER_PAGE = SUMMARY_PART_ROWS_PER_PAGE;
export const MAX_SELF_INSPECTION_MACHINE_BOARD_PARTS_PER_PAGE = SUMMARY_PART_ROWS_PER_PAGE;

/** カード内資源行の目安。ページングと SVG の高さ計算で共通利用する。 */
/** カード内の製番・品名・機種名・状態バッジを収める固定情報領域。 */
export const SELF_INSPECTION_MACHINE_BOARD_CARD_HEADER_HEIGHT = 96;
export const SELF_INSPECTION_MACHINE_BOARD_RESOURCE_ROW_HEIGHT = 40;
export const SELF_INSPECTION_MACHINE_BOARD_MIN_RESOURCE_ROW_HEIGHT = 36;
export const SELF_INSPECTION_MACHINE_BOARD_CARD_PADDING = 16;
export const SELF_INSPECTION_MACHINE_BOARD_PAGE_BODY_HEIGHT = 900;
export const DEFAULT_SELF_INSPECTION_MACHINE_BOARD_DETAIL_TOP_N = 5;
export const MAX_SELF_INSPECTION_MACHINE_BOARD_DETAIL_TOP_N = 20;
/** 自主検査ボードが 1 回の集約で扱う生産日程行の総件数上限 */
export const MAX_SELF_INSPECTION_MACHINE_BOARD_SCHEDULE_ROWS = 2000;
/** DB 取得時の内部ページサイズ（総件数上限とは別） */
export const SELF_INSPECTION_MACHINE_BOARD_SCHEDULE_FETCH_PAGE_SIZE = 500;
/** 詳細ヒートストリップの横方向セル上限（FULL モード大量 entry 対策） */
export const MAX_HEATSTRIP_ENTRY_COLUMNS = 32;
/** 詳細 1 ページに描画する測定点数上限 */
export const MAX_DETAIL_MEASUREMENT_POINTS = 24;
/** auto モードで連結する機種数の既定 */
export const DEFAULT_SELF_INSPECTION_MACHINE_BOARD_MAX_AUTO_MACHINES = 5;
/** auto モードで連結する機種数の上限 */
export const MAX_SELF_INSPECTION_MACHINE_BOARD_MAX_AUTO_MACHINES = 20;
/** auto 候補抽出時の生産日程行取得上限（順位ボード相当） */
export const MAX_SELF_INSPECTION_MACHINE_TARGET_SELECTOR_ROWS = 2000;
/** auto 候補抽出時の board build 並列度 */
export const SELF_INSPECTION_MACHINE_BOARD_AUTO_BUILD_CONCURRENCY = 2;
/** auto ローテーション ViewModel の render 跨ぎ TTL（候補走査 + 機種別ボード構築の再利用） */
export const SELF_INSPECTION_MACHINE_BOARD_AUTO_ROTATION_VM_CACHE_TTL_MS = 60_000;

/** サイネージ一覧(1部品=1枚の横長カード)の寸法。設計 px は幅 1920。 */
export const SELF_INSPECTION_SIGNAGE_LIST = {
  padX: 56,
  padBottom: 28,
  /** 見出し行の下端 = カード列の上端。 */
  bodyTop: 138,
  cardGap: 8,
  cardPadX: 20,
  /** 上下の内側(余白 9 + ふち 1)。 */
  cardPadY: 10,
  cardRadius: 14,
  /** 品名+機種名の2行分の高さ。 */
  textBlockHeight: 68,
  /** 加工機1段の高さ。 */
  resourceLineHeight: 38,
  columns: { seiban: 165, name: 400, total: 100, status: 130 },
  columnGap: 24,
} as const;

/** 加工機の数からカードの高さを求める。ページ詰めと描画で共通利用する。 */
export function computeSelfInspectionSignageCardHeight(resourceCount: number): number {
  const lines = Math.max(1, Math.ceil(resourceCount / 2));
  const { textBlockHeight, resourceLineHeight, cardPadY } = SELF_INSPECTION_SIGNAGE_LIST;
  return Math.max(textBlockHeight, lines * resourceLineHeight) + cardPadY * 2;
}
