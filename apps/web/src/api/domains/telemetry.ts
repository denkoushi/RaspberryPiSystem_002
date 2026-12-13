import { apiBase } from '../http';

/**
 * 共通 Axios(401 で更新・強制ログアウトが走り得る)を使わず fetch(keepalive) で送る。
 * 失敗は再送もログアウトもせず呼び出し元へ任せる。
 */
export async function postUiTelemetryKeepalive(
  body: string,
  headers: Record<string, string>
): Promise<void> {
  await fetch(`${apiBase.replace(/\/$/, '')}/telemetry/ui-events`, {
    method: 'POST',
    headers,
    body,
    keepalive: true
  });
}
