import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { buildServer } from '../../app.js';

// 権限の確認を付け忘れたルートのハンドラが動いても、外へ影響を出さない。
const blockChildProcess = vi.hoisted(() => async (load: () => Promise<Record<string, unknown>>) => {
  const blocked = () => {
    throw new Error('child_process is disabled in this test');
  };
  const names = ['exec', 'execFile', 'execSync', 'execFileSync', 'spawn', 'spawnSync', 'fork'];
  const replaced = { ...(await load()), ...Object.fromEntries(names.map((name) => [name, blocked])) };
  return { ...replaced, default: replaced };
});
vi.mock('node:child_process', blockChildProcess);
vi.mock('child_process', blockChildProcess);

/** ログインも端末キーもなしで応答してよい窓口。足すときは理由を書く。 */
const OPEN_ROUTES: Record<string, string> = {
  'GET /api/system/health': '死活確認',
  'GET /api/system/metrics': '監視用の集計値',
  'POST /api/system/observability/alerts/api/v2/alerts': '監視(vmalert)からの通知。Docker 内部の直接接続だけを受け付ける',
  'GET /api/system/deploy-status': '端末の更新中表示',
  'GET /api/system/deploy-readiness/internal': '更新前の確認。内部の接続元だけを受け付ける',
  'GET /api/system/system-info': '端末画面の温度と負荷の表示',
  'GET /api/system/network-mode': '端末画面の接続状態の表示',
  'GET /api/signage/content': 'サイネージの表示',
  'GET /api/signage/emergency': 'サイネージの緊急表示',
  'GET /api/storage/pdf-pages/:pdfId/:filename': 'サイネージの PDF 表示',
  'GET /api/kiosk/config': '端末の起動時設定',
  'GET /api/backup/oauth/callback': '外部サービスから戻る先。state を確認する',
  'GET /api/gmail/oauth/callback': '外部サービスから戻る先。state を確認する',
  'POST /api/auth/login': 'ログインの入口',
  'POST /api/auth/refresh': 'リフレッシュトークンを確認する',
  'POST /api/internal/business-hermes/mcp': '専用の鍵を確認する。未設定なら 503',
  'GET /api/assembly/procedure-documents/meeting-live': 'WebSocket 専用。接続時に鍵を確認する',
  'GET /api/webrtc/signaling': 'WebSocket 専用。接続時に鍵を確認する'
};

const lease = { sessionId: randomUUID(), confirmationId: randomUUID(), requestId: 'r' };
const leaseToken = { sessionId: randomUUID(), leaseId: randomUUID(), generation: 1 };
const backupTarget = { kind: 'csv', source: 'x' };

/** 本文の形を先に見るルート。空の本文では権限の確認まで届かないので、正しい形の本文を送る。 */
const VALID_BODIES: Record<string, unknown> = {
  'POST /api/assembly/work-sessions/:id/torque-wrench-confirmations': {
    expectedTemplateBoltId: randomUUID(),
    torqueWrenchProfileId: randomUUID(),
    physicalDisplayConfirmed: true
  },
  'POST /api/torque-wrenches/:id/connection-lease/acquire': lease,
  'POST /api/torque-wrenches/:id/connection-lease/takeover': { ...lease, physicalWrenchPresent: true, reason: 'x' },
  'POST /api/torque-wrenches/:id/connection-lease/renew': leaseToken,
  'POST /api/torque-wrenches/:id/connection-lease/release': leaseToken,
  'POST /api/tools/loans/borrow': { itemTagUid: 'xxxx', employeeTagUid: 'xxxx', clientId: randomUUID() },
  'POST /api/tools/loans/return': { loanId: randomUUID(), clientId: randomUUID() },
  'POST /api/tools/loans/photo-borrow': { employeeTagUid: 'xxxx', clientId: randomUUID(), photoData: 'AAAA' },
  'POST /api/tools/loans/cancel': { loanId: randomUUID(), clientId: randomUUID() },
  'POST /api/kiosk/tag-desk/verify-access-password': { password: '1234' },
  'POST /api/backup': backupTarget,
  'POST /api/backup/config/targets': backupTarget,
  'PUT /api/backup/config/targets/:index': backupTarget,
  'POST /api/backup/config/targets/from-template': { templateId: 'csv-employees' },
  'POST /api/backup/restore': { backupPath: 'x' },
  'POST /api/backup/restore/dry-run': { backupPath: 'x' },
  'POST /api/backup/restore/from-dropbox': { backupPath: 'x', targetKind: 'csv' },
  'POST /api/backup/dropbox/purge': { confirmText: 'x' },
  'POST /api/backup/dropbox/purge-selective': { confirmText: 'x', targetKind: 'csv', keepLatest: 1 }
};

/** `printRoutes` の木から、登録済みの全ルートを取り出す。 */
function listRoutes(app: FastifyInstance): string[] {
  const routes: string[] = [];
  const segments: string[] = [];
  for (const line of app.printRoutes({ commonPrefix: false }).split('\n')) {
    const indent = line.search(/[├└]── /);
    if (indent < 0) continue;
    const [, segment, methods] = line.slice(indent + 4).match(/^(.*?)(?: \(([A-Z, ]+)\))?$/)!;
    segments.length = indent / 4;
    segments.push(segment);
    for (const method of methods?.split(', ') ?? []) {
      if (method !== 'HEAD' && method !== 'OPTIONS') routes.push(`${method} ${segments.join('')}`);
    }
  }
  return routes;
}

let app: FastifyInstance;

beforeAll(async () => {
  // 設定で無効なままだと、登録されないルートや、権限を見る前に 403 になるルートを調べられない。
  vi.stubEnv('WEBRTC_ENABLED', 'true');
  vi.stubEnv('HERMES_KNOWLEDGE_ENABLED', 'true');
  vi.stubGlobal('fetch', async () => {
    throw new Error('fetch is disabled in this test');
  });
  app = await buildServer();
  await app.ready();
}, 60_000);

afterAll(async () => {
  await app?.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('ログインも端末キーもない要求には、一覧の窓口だけが応答する', async () => {
  const routes = listRoutes(app);
  // 一覧の取り出しが壊れて素通りになるのを防ぐ。
  expect(routes.length).toBeGreaterThan(800);

  const open: string[] = [];
  for (const [index, route] of routes.entries()) {
    const [method, path] = route.split(' ') as ['GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', string];
    const hasBody = method === 'POST' || method === 'PUT' || method === 'PATCH';
    const response = await app.inject({
      method,
      url: path
        .replace(/:index\b/g, '0')
        .replace(/:[A-Za-z]+(\([^)]*\))?/g, () => randomUUID())
        .replace(/\/?\*$/, '/x'),
      // 要求元ごとの回数制限に当てない。
      remoteAddress: `10.0.${index >> 8}.${index & 255}`,
      ...(hasBody
        ? { headers: { 'content-type': 'application/json' }, payload: JSON.stringify(VALID_BODIES[route] ?? {}) }
        : {})
    });
    if (response.statusCode === 401 || response.statusCode === 403) continue;
    open.push(route);
    if (!(route in OPEN_ROUTES)) {
      console.error(`${route} -> ${response.statusCode}: 権限の確認を付ける。本文の形で 400 なら VALID_BODIES に足す`);
    }
  }

  expect(open.sort()).toEqual(Object.keys(OPEN_ROUTES).sort());
  expect(routes).toEqual(expect.arrayContaining(Object.keys(VALID_BODIES)));
}, 120_000);
