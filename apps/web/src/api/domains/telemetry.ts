import { apiBase } from '../http';

const UI_TELEMETRY_TIMEOUT_MS = 10_000;

/**
 * 共通 Axios(401 で更新・強制ログアウトが走り得る)を使わず fetch(keepalive) で送る。
 * 失敗は再送もログアウトもせず呼び出し元へ任せる。
 */
export async function postUiTelemetryKeepalive(
  body: string,
  headers: Record<string, string>
): Promise<void> {
  const signal =
    typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal
      ? AbortSignal.timeout(UI_TELEMETRY_TIMEOUT_MS)
      : undefined;
  await fetch(`${apiBase.replace(/\/$/, '')}/telemetry/ui-events`, {
    method: 'POST',
    headers,
    body,
    keepalive: true,
    signal
  });
}
