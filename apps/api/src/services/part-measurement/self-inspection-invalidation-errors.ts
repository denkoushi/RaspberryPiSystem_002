import { ApiError } from '../../lib/errors.js';

export const SELF_INSPECTION_INVALIDATION_CONFLICT =
  'SELF_INSPECTION_ITEM_INVALIDATION_CONFLICT';

export function selfInspectionInvalidationConflict(message: string): ApiError {
  return new ApiError(
    409,
    message,
    undefined,
    SELF_INSPECTION_INVALIDATION_CONFLICT
  );
}

export const activeSelfInspectionSessionWhere = { invalidatedAt: null, supersededAt: null } as const;

export function assertSelfInspectionSessionActive(session: {
  invalidatedAt: Date | null;
  supersededAt: Date | null;
}): void {
  // リセット前のIDは従来の物理削除時と同じ扱いにする。
  if (session.supersededAt) {
    throw new ApiError(404, '自主検査セッションが見つかりません');
  }
  if (session.invalidatedAt) {
    throw selfInspectionInvalidationConflict(
      'この自主検査アイテムは削除済みのため操作できません'
    );
  }
}
