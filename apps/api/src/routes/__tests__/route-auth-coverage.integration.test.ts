import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

/**
 * 認証の付け忘れを止める網羅テスト。
 *
 * 登録された全ルートを、資格(Authorization / x-client-key / 専用トークン)なしで呼び、
 * 401 か 403 が返ることを確かめる。認証はルートごとに付ける作りなので、新しいルートで
 * 付け忘れるとここで落ちる。
 *
 * 認証なしで答えるのが正しいルートは、下の一覧に理由つきで載せる。一覧に載せるのは
 * レビューで理由を確かめてからにする。存在しないルートが一覧に残ると、それも落ちる。
 */

// 認証なしで答えるのが仕様のルート。環境に依存する処理もあるので呼ばない。
const PUBLIC_ROUTES: Record<string, string> = {
  'POST /api/auth/login': 'ログインそのもの',
  'POST /api/auth/refresh': 'リフレッシュトークンで照合する',
  'GET /api/system/health': '死活監視',
  'GET /api/system/metrics': '監視の取得(件数と処理の数値だけ)',
  'GET /api/system/system-info': 'CPU 温度と負荷だけ',
  'GET /api/system/network-mode': '回線の状態だけ',
  'GET /api/system/deploy-status': '鍵が無ければ端末別の情報を返さない',
  'GET /api/system/deploy-readiness/internal': 'ループバック以外は 404',
  'GET /api/backup/config/health/internal': 'ループバック以外は 403',
  'POST /api/system/observability/alerts/api/v2/alerts': 'Docker 内部網の直接接続以外は 404',
  'POST /api/internal/business-hermes/mcp': '専用トークンで照合する(未設定なら 503)',
  'GET /api/kiosk/config': '鍵が無ければ端末に紐づかない既定値だけ',
  'GET /api/signage/content': '鍵が無ければ社員の詳細を外す',
  'GET /api/signage/emergency': 'サイネージの緊急表示',
  'GET /api/storage/pdf-pages/:pdfId/:filename': '<img> で読むため。基準ディレクトリの外は 400',
  'GET /api/storage/pallet-machine-illustrations/*': '<img> で読むため。公開用の接頭辞の外は拒否',
  'GET /api/backup/oauth/callback': 'OAuth の戻り先。state で照合する',
  'GET /api/gmail/oauth/callback': 'OAuth の戻り先。state で照合する',
};

// 資格より先に入力の形を確かめるルート。空の入力では 400 になるので、2xx でないことだけ見る。
// 認証はハンドラか preHandler で行っている(各ルートのテストで確かめている)。
const VALIDATED_BEFORE_AUTH: Record<string, string> = {
  'POST /api/tools/loans/borrow': '端末の鍵を本文の検証の後に照合',
  'POST /api/tools/loans/return': '端末の鍵を本文の検証の後に照合',
  'POST /api/tools/loans/cancel': '端末の鍵を本文の検証の後に照合',
  'POST /api/tools/loans/photo-borrow': '端末の鍵を本文の検証の後に照合',
  'POST /api/torque-wrenches/:id/connection-lease/acquire': '端末の鍵を本文の検証の後に照合',
  'POST /api/torque-wrenches/:id/connection-lease/release': '端末の鍵を本文の検証の後に照合',
  'POST /api/torque-wrenches/:id/connection-lease/renew': '端末の鍵を本文の検証の後に照合',
  'POST /api/torque-wrenches/:id/connection-lease/takeover': '端末の鍵を本文の検証の後に照合',
  'POST /api/assembly/work-sessions/:id/torque-wrench-confirmations': '端末の鍵を本文の検証の後に照合',
  'POST /api/kiosk/tag-desk/verify-access-password': '端末の鍵と暗証を本文の検証の後に照合',
  'POST /api/backup/internal': 'ループバック以外は 403(本文の検証が先)',
  'POST /api/backup': '管理者の確認(preHandler)より schema の検証が先',
  'POST /api/backup/config/targets': '管理者の確認(preHandler)より schema の検証が先',
  'POST /api/backup/config/targets/from-template': '管理者の確認(preHandler)より schema の検証が先',
  'PUT /api/backup/config/targets/:index': '管理者の確認(preHandler)より schema の検証が先',
  'POST /api/backup/restore': '管理者の確認(preHandler)より schema の検証が先',
  'POST /api/backup/restore/dry-run': '管理者の確認(preHandler)より schema の検証が先',
  'POST /api/backup/restore/from-dropbox': '管理者の確認(preHandler)より schema の検証が先',
  'POST /api/backup/dropbox/purge': '管理者の確認(preHandler)より schema の検証が先',
  'POST /api/backup/dropbox/purge-selective': '管理者の確認(preHandler)より schema の検証が先',
};

// WebSocket は接続のあとで鍵を確かめるので、HTTP の呼び出しでは確かめられない。
const WEBSOCKET_ROUTES: Record<string, string> = {
  'GET /api/assembly/procedure-documents/meeting-live': '接続後に端末の鍵を照合して閉じる',
};

type CollectedRoute = { method: string; url: string; websocket: boolean };

const collected = vi.hoisted(() => [] as CollectedRoute[]);

// buildServer の中で作る Fastify に onRoute を付け、プラグインが足すルートも含めて全部集める。
vi.mock('fastify', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fastify')>();
  const factory = ((...args: Parameters<typeof actual.default>) => {
    const instance = actual.default(...args);
    instance.addHook('onRoute', (route) => {
      const methods = Array.isArray(route.method) ? route.method : [route.method];
      for (const method of methods) {
        collected.push({ method: String(method), url: route.url, websocket: Boolean(route.websocket) });
      }
    });
    return instance;
  }) as typeof actual.default;
  return { ...actual, default: factory, fastify: factory };
});

import { buildServer } from '../../app.js';

const SAMPLE_ID = '00000000-0000-4000-8000-000000000000';
const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function routeKey(route: CollectedRoute): string {
  return `${route.method} ${route.url}`;
}

function concreteUrl(url: string): string {
  return url.replace(/:[A-Za-z0-9_]+/g, SAMPLE_ID).replace(/\*/g, 'sample');
}

describe('全ルートの認証の網羅', () => {
  let app: FastifyInstance;
  let routes: CollectedRoute[];

  beforeAll(async () => {
    app = await buildServer();
    await app.ready();
    routes = collected.filter((route) => route.method !== 'HEAD' && route.method !== 'OPTIONS');
  });

  afterAll(async () => {
    await app?.close();
  });

  it('ルートを集められている', () => {
    expect(routes.length).toBeGreaterThan(500);
  });

  it('一覧に載せたルートがすべて存在する', () => {
    const existing = new Set(routes.map(routeKey));
    const listed = [...Object.keys(PUBLIC_ROUTES), ...Object.keys(VALIDATED_BEFORE_AUTH), ...Object.keys(WEBSOCKET_ROUTES)];
    expect(listed.filter((key) => !existing.has(key))).toEqual([]);
  });

  it('WebSocket のルートは一覧に載っている', () => {
    const unlisted = routes.filter((route) => route.websocket && !(routeKey(route) in WEBSOCKET_ROUTES)).map(routeKey);
    expect(unlisted).toEqual([]);
  });

  it('資格なしの呼び出しは 401 か 403 になる', async () => {
    const failures: string[] = [];
    for (const route of routes) {
      const key = routeKey(route);
      if (route.websocket || key in PUBLIC_ROUTES || key in WEBSOCKET_ROUTES) continue;
      const response = await app.inject({
        method: route.method as 'GET',
        url: concreteUrl(route.url),
        ...(BODY_METHODS.has(route.method) ? { payload: {} } : {}),
      });
      const allowed = key in VALIDATED_BEFORE_AUTH ? [400, 401, 403] : [401, 403];
      if (!allowed.includes(response.statusCode)) failures.push(`${response.statusCode} ${key}`);
    }
    expect(failures, '認証が付いていないルートがあります。付けるか、理由を書いて一覧に載せてください').toEqual([]);
  }, 120_000);
});
