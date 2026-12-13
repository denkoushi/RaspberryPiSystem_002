import { postUiTelemetryKeepalive } from '../api/domains/telemetry';
import { api, getResolvedClientKey } from '../api/http';

import { utf8ByteLength } from './utf8';

export type UiTelemetryEventType = 'page_view' | 'ui_action' | 'ui_error';
export type UiTelemetryMetaValue = string | number | boolean | null;

export type UiTelemetryEvent = {
  type: UiTelemetryEventType;
  screen: string;
  action?: string;
  ts: number;
  meta?: Record<string, UiTelemetryMetaValue>;
};

export const UI_TELEMETRY_FLUSH_INTERVAL_MS = 30_000;
export const UI_TELEMETRY_BUFFER_LIMIT = 20;
const MAX_BATCH_SIZE = 50;
const MAX_SCREEN_LENGTH = 120;
const MAX_ACTION_LENGTH = 80;
const MAX_META_KEYS = 8;
const MAX_META_KEY_LENGTH = 40;
const MAX_META_VALUE_LENGTH = 120;

const DYNAMIC_SEGMENT_PATTERN =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d+|(?=.*\d)[a-zA-Z0-9_-]{6,})$/i;

/** クエリ・フラグメントを落とし、UUID・数値・ID セグメントを `:id` に正規化する。 */
export function sanitizeScreen(raw: string): string {
  const path = raw.split(/[?#]/, 1)[0] || '/';
  const normalized = path
    .split('/')
    .map((segment) => (segment && DYNAMIC_SEGMENT_PATTERN.test(segment) ? ':id' : segment))
    .join('/');
  return normalized.slice(0, MAX_SCREEN_LENGTH);
}

function sanitizeMeta(meta: Record<string, unknown> | undefined): Record<string, UiTelemetryMetaValue> | undefined {
  if (!meta) return undefined;
  const entries: Array<[string, UiTelemetryMetaValue]> = [];
  for (const [key, value] of Object.entries(meta)) {
    if (entries.length >= MAX_META_KEYS) break;
    if (typeof value === 'string') entries.push([key.slice(0, MAX_META_KEY_LENGTH), value.slice(0, MAX_META_VALUE_LENGTH)]);
    else if (typeof value === 'number' && Number.isFinite(value)) entries.push([key.slice(0, MAX_META_KEY_LENGTH), value]);
    else if (typeof value === 'boolean' || value === null) entries.push([key.slice(0, MAX_META_KEY_LENGTH), value]);
  }
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

export type UiTelemetryOptions = {
  send: (events: UiTelemetryEvent[]) => Promise<unknown>;
  enabled?: boolean;
  now?: () => number;
};

export type UiTelemetryTrackInput = {
  screen: string;
  action?: string;
  meta?: Record<string, unknown>;
};

/** 軽量 UI 操作テレメトリ。バッファに溜めて一括送信し、失敗は再送せず捨てる。 */
export function createUiTelemetry({ send, enabled = true, now = Date.now }: UiTelemetryOptions) {
  let buffer: UiTelemetryEvent[] = [];
  let timer: ReturnType<typeof setInterval> | undefined;
  let inFlight = false;
  let listening = false;

  const flush = (): void => {
    if (inFlight || buffer.length === 0) return;
    const batch = buffer.slice(0, MAX_BATCH_SIZE);
    buffer = buffer.slice(batch.length);
    inFlight = true;
    try {
      void Promise.resolve(send(batch)).catch(() => undefined).finally(() => { inFlight = false; });
    } catch {
      inFlight = false;
    }
  };

  const onVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') flush();
  };

  const start = () => {
    if (!timer) timer = setInterval(flush, UI_TELEMETRY_FLUSH_INTERVAL_MS);
    if (!listening && typeof document !== 'undefined' && typeof window !== 'undefined') {
      listening = true;
      document.addEventListener('visibilitychange', onVisibilityChange);
      window.addEventListener('pagehide', flush);
    }
  };

  const stop = () => {
    if (timer) clearInterval(timer);
    timer = undefined;
    if (listening) {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', flush);
      listening = false;
    }
    buffer = [];
  };

  const track = (type: UiTelemetryEventType, input: UiTelemetryTrackInput): void => {
    if (!enabled) return;
    try {
      const meta = sanitizeMeta(input.meta);
      buffer.push({
        type,
        screen: sanitizeScreen(input.screen),
        ...(input.action ? { action: input.action.slice(0, MAX_ACTION_LENGTH) } : {}),
        ts: now(),
        ...(meta ? { meta } : {})
      });
      // 送信が詰まっても無限に溜めない
      if (buffer.length > MAX_BATCH_SIZE) buffer = buffer.slice(-MAX_BATCH_SIZE);
      start();
      if (buffer.length >= UI_TELEMETRY_BUFFER_LIMIT) flush();
    } catch {
      // テレメトリの失敗で画面を巻き込まない
    }
  };

  return {
    trackPageView: (screen: string) => track('page_view', { screen }),
    trackUiAction: (input: UiTelemetryTrackInput) => track('ui_action', input),
    trackUiError: (input: UiTelemetryTrackInput) => track('ui_error', input),
    flush,
    stop
  };
}

const MAX_BODY_BYTES = 16 * 1024;

/**
 * 共通 Axios(401 で更新・強制ログアウトが走り得る)を使わず fetch で送る。
 * keepalive はページ離脱時の送信用。認証情報が無ければ破棄し、失敗は再送もログアウトもしない。
 */
export async function sendUiTelemetryBatch(events: UiTelemetryEvent[]): Promise<void> {
  try {
    const authorization = api.defaults.headers.common['Authorization'];
    const clientKey = getResolvedClientKey();
    if (!authorization && !clientKey) return;
    let batch = events;
    let body = JSON.stringify({ events: batch });
    while (utf8ByteLength(body) > MAX_BODY_BYTES && batch.length > 1) {
      batch = batch.slice(0, Math.floor(batch.length / 2));
      body = JSON.stringify({ events: batch });
    }
    if (utf8ByteLength(body) > MAX_BODY_BYTES) return;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (typeof authorization === 'string' && authorization) headers['Authorization'] = authorization;
    if (clientKey) headers['x-client-key'] = clientKey;
    await postUiTelemetryKeepalive(body, headers);
  } catch {
    // テレメトリの失敗は握りつぶす
  }
}

export const uiTelemetry = createUiTelemetry({
  enabled: typeof window !== 'undefined' && !('__vitest_worker__' in globalThis),
  send: sendUiTelemetryBatch
});
