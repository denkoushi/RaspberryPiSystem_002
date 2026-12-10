/**
 * 持出・点検可視化カードのレイアウト設計値（1920×1080 基準の設計 px）。
 */

/** 氏名・件数行のベースライン（カード上端からの Y オフセット、設計 px） */
export const LOAN_INSPECTION_NAME_HEADER_BASELINE_YPX = 30;

/** 旧カードの帯・ギャップ値。UI の表示契約でも参照する。 */
export const LOAN_INSPECTION_HEADER_BAND_END_YPX = 50;
export const LOAN_INSPECTION_HEADER_TO_BODY_GAP_YPX = 10;
export const LOAN_INSPECTION_BODY_FIRST_LINE_LEADIN_YPX = 16;

/** ダークカードの本文上端。 */
export const LOAN_INSPECTION_NAMES_START_YPX = 44;
export const LOAN_INSPECTION_CARD_INNER_PAD_PX = 14;
export const LOAN_INSPECTION_CARD_BOTTOM_PAD_PX = 12;
export const LOAN_INSPECTION_CARD_CORNER_RADIUS_PX = 14;

/** 貸出ありカード帯: warning 22% + infoContainer 相当 */
export const LOAN_INSPECTION_ACTIVE_BAND_WARNING_MIX = 0.22;

export function scaleDesignPx(designYpx: number, scale: number): number {
  return Math.round(designYpx * scale);
}

export function getHeaderBodyGapCssPixels(): number {
  return LOAN_INSPECTION_HEADER_TO_BODY_GAP_YPX;
}
