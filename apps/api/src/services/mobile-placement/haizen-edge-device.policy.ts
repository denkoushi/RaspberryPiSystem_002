/**
 * Zero2W / haizen エッジ端末の判定。
 * 契約: `ClientDevice.haizenEdgeEnabled === true` のみを対象とする（文字列マッチはマイグレーションでのみ使用）。
 */

export function isHaizenEdgeDevice(device: { haizenEdgeEnabled: boolean }): boolean {
  return device.haizenEdgeEnabled === true;
}

export const GRINDING_EDGE_EVENT_PREFIX = 'grinding-edge:';

/** 研削の着・完スキャンで使える拠点か。共有・既定の拠点では使えない。 */
export function isGrindingScanSiteKey(siteKey: string): boolean {
  const normalized = siteKey.trim().toLowerCase();
  return normalized.length > 0 && !['shared', 'default'].includes(normalized);
}
