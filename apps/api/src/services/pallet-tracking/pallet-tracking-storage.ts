/**
 * パレット追跡のコマの保存先。写真のバックアップ(photos/・thumbnails/)に入らないよう、専用の名前空間 pallet-tracking/ に置く。
 * Pi5 では専用ボリュームを割り当ててあり、どのバックアップの対象にも入れない。
 */
export const PALLET_FRAME_KEY_PREFIX = 'pallet-tracking';

export function palletFrameKey(capturedAt: Date, id: string): string {
  return `${PALLET_FRAME_KEY_PREFIX}/${capturedAt.toISOString().slice(0, 10).replaceAll('-', '/')}/${id}.jpg`;
}
