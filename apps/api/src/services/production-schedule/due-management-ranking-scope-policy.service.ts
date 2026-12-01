import { resolveSiteKeyForScopeKey } from '../../lib/site-directory.js';

// 実績基準時間の保存先(actual-hours-location-scope)が使う。全体順位では、この値を返さないための判定にだけ使う。
export const GLOBAL_SHARED_LOCATION_KEY = 'shared-global-rank';
export const LOCAL_TEMPORARY_OVERRIDE_TTL_MINUTES = 8 * 60;

export type RankingScope = 'globalShared' | 'locationScoped' | 'localTemporary';

export type RankingScopePolicy = {
  scope: RankingScope;
  // Storage key. globalShared / localTemporary は siteKey、locationScoped は対象の端末キー。
  // 全体順位は自拠点の siteKey の行だけを読む(`shared-global-rank` は読まない)。
  rankLocationKey: string;
  // Display/target scope for due-management operations.
  targetLocation: string;
  // Actor terminal scope that issued the operation.
  actorLocation: string;
};

export function resolveRankingScopePolicy(params: {
  requestedScope?: string | null;
  actorLocation: string;
  targetLocation: string;
}): RankingScopePolicy {
  const normalizedScope = (params.requestedScope ?? '').trim();
  const siteKey = resolveSiteKeyForScopeKey(params.targetLocation);
  if (normalizedScope === 'locationScoped') {
    return {
      scope: 'locationScoped',
      rankLocationKey: params.targetLocation,
      targetLocation: params.targetLocation,
      actorLocation: params.actorLocation
    };
  }
  if (normalizedScope === 'localTemporary') {
    return {
      scope: 'localTemporary',
      rankLocationKey: siteKey,
      targetLocation: params.targetLocation,
      actorLocation: params.actorLocation
    };
  }
  return {
    scope: 'globalShared',
    rankLocationKey: siteKey,
    targetLocation: params.targetLocation,
    actorLocation: params.actorLocation
  };
}
