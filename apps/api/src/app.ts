import { createGrindingPlanningBoardStartupWarmup } from './services/production-schedule/grinding-planning-board/startup-warmup.js';
import { leaderboardShellSnapshotStore } from './services/production-schedule/leaderboard/kiosk-leaderboard-snapshot-store.js';
import Fastify from 'fastify';
import { trustImmediateProxy } from './lib/trust-proxy.js';
import compress from '@fastify/compress';
import multipart from '@fastify/multipart';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import { websocketOptions } from './lib/websocket-options.js';
import type { FastifyInstance } from 'fastify';
import { env } from './config/env.js';
import { registerErrorHandler } from './plugins/error-handler.js';
import { registerRateLimit } from './plugins/rate-limit.js';
import { registerSecurityHeaders } from './plugins/security-headers.js';
import { registerRequestLogger } from './plugins/request-logger.js';
import { registerLocalLlmGateway } from './plugins/local-llm-gateway.js';
import { registerRoutes } from './routes/index.js';
import { initializeCsvImporters } from './services/imports/index.js';
import { initializeVisualizationModules } from './services/visualization/index.js';
import { initializeFileStorageRuntime } from './services/file-storage/file-storage-runtime.js';
import { SignageRenderScheduler } from './services/signage/signage-render-scheduler.js';
import { SignageRenderer } from './services/signage/signage.renderer.js';
import { SignageService } from './services/signage/index.js';
import { getSignageWebCaptureService } from './services/signage/web-capture/signage-web-capture.service.js';
import { probePlaywrightChromiumAvailability } from './services/signage/loan-grid/playwright/playwright-chromium-availability.js';
import { isCandidateValidationMode } from './bootstrap/candidate-validation.js';
import { createSchedulerRuntimeState } from './bootstrap/scheduler-runtime-state.js';
import { createDeployReadinessObservability } from './services/system/deploy-readiness-observability.js';
import { prisma } from './lib/prisma.js';
import { serializeRequestForLog } from './lib/log-url.js';
import { PINO_REDACT_OPTIONS } from './lib/log-redaction.js';
import { ensureProcedureManualProcesses } from './services/assembly/procedure-manual-reference-data.js';
import { enableSiteDirectoryFailClosed, ensureSiteDirectoryFresh, refreshSiteDirectory } from './lib/site-directory.js';

export async function buildServer(): Promise<FastifyInstance> {
  const app = Fastify({ trustProxy: trustImmediateProxy, disableRequestLogging: true, logger: { level: env.LOG_LEVEL, redact: PINO_REDACT_OPTIONS, serializers: { req: serializeRequestForLog } } });
  registerErrorHandler(app);
  registerRequestLogger(app);
  // Declare the expected scheduler before listen so startup cannot appear ready.
  const schedulerEnabled = process.env['PI5_SCHEDULER_LEADER_ENABLED'] === '1' && !isCandidateValidationMode();
  app.decorate('planningBoardWarmup', createGrindingPlanningBoardStartupWarmup({
    enabled: env.GRINDING_PLANNING_BOARD_STARTUP_WARMUP_ENABLED,
    delayMs: env.GRINDING_PLANNING_BOARD_STARTUP_WARMUP_DELAY_MS,
    snapshotStore: leaderboardShellSnapshotStore
  }));
  app.decorate('schedulerRuntimeState', createSchedulerRuntimeState(schedulerEnabled));
  app.decorate('deployReadinessObservability', createDeployReadinessObservability());

  // NOTE:
  // - 本番は基本的に同一オリジン（リバプロ経由）で運用するため、CORSは不要。
  // - CI/E2Eでは Web(4173) → API(8080) のクロスオリジンになり、Authorization付きリクエストで
  //   preflight(OPTIONS)が発生する。CORS未設定だとOPTIONSが404になりブラウザが本リクエストをブロックする。
  // - そのため development/test のみ CORS を有効化する。
  if (env.NODE_ENV !== 'production') {
    await app.register(cors, {
      origin: true,
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      // Web側はapi clientで x-client-key をデフォルト付与するため、preflightで許可が必要
      allowedHeaders: ['Authorization', 'Content-Type', 'Content-Encoding', 'x-client-key', 'Idempotency-Key', 'x-due-management-token', 'x-signage-switch-token', 'If-None-Match', 'Cache-Control', 'Pragma', 'X-Planning-Board-Conditional', 'x-planning-board-operation-id', 'x-planning-board-operated-at'],
      exposedHeaders: ['ETag', 'X-Planning-Board-Snapshot-Id', 'Date']
    });
  }

  // レート制限はここで全体に登録し、必要なルートのみ個別に除外する。
  await registerRateLimit(app);
  await registerSecurityHeaders(app);
  await app.register(compress, {
    global: true,
    threshold: 1024,
    encodings: ['gzip', 'br']
  });
  await app.register(websocket, websocketOptions);
  await app.register(multipart, {
    limits: {
      fileSize: 50 * 1024 * 1024, // 50MB per file (PDF対応)
      files: 10
    }
  });
  
  try {
    const fileStorage = await initializeFileStorageRuntime();
    const snapshot = fileStorage.health.snapshot();
    if (snapshot.status === 'error' && env.NODE_ENV === 'production') {
      throw new Error(`File storage startup check failed: ${snapshot.reason ?? 'unavailable'}`);
    }
    app.log.info(
      {
        status: snapshot.status,
        reason: snapshot.reason,
        usagePercent: snapshot.usagePercent,
      },
      'File storage initialized'
    );
  } catch (error) {
    if (env.NODE_ENV === 'production') {
      throw error;
    }
    app.log.warn({ err: error }, 'File storage startup check failed outside production');
  }

  const playwrightAvailability = await probePlaywrightChromiumAvailability();
  if (playwrightAvailability.available) {
    app.log.info(
      { browserVersion: playwrightAvailability.browserVersion },
      'Playwright headless Chromium is available'
    );
  } else {
    app.log.warn(playwrightAvailability.message);
  }
  
  // サイネージレンダリングスケジューラーを作成（ルートからアクセス可能にするため）
  const signageService = new SignageService();
  const signageRenderer = new SignageRenderer(signageService);
  const scheduler = new SignageRenderScheduler(signageRenderer, env.SIGNAGE_RENDER_INTERVAL_SECONDS, () =>
    getSignageWebCaptureService().runDueCaptures(),
  );
  
  // アプリケーションコンテキストにスケジューラーを保存
  app.decorate('signageRenderScheduler', scheduler);
  await registerLocalLlmGateway(app);
  
  // CSVインポータを初期化
  initializeCsvImporters();
  initializeVisualizationModules();
  app.log.info('CSV importers initialized');

  // 端末の明示拠点の対応表（docs/plans/explicit-site-scope-execplan.md）。
  // 読み込むまでは拠点の解決だけを 503 で止める（拠点を使わない処理・ヘルスチェックは止めない）。
  enableSiteDirectoryFailClosed();
  try {
    await refreshSiteDirectory(prisma);
  } catch (err) {
    app.log.warn({ err }, 'Site directory could not be loaded yet; site resolution returns 503 until a request-time reload succeeds');
  }
  app.addHook('onRequest', async (request) => {
    try {
      await ensureSiteDirectoryFresh(prisma);
    } catch (err) {
      request.log.warn({ err }, 'Site directory refresh failed; keeping the previous directory');
    }
  });

  try {
    await ensureProcedureManualProcesses(prisma);
  } catch (err) {
    app.log.warn({ err }, 'Procedure manual processes could not be initialized');
  }

  // ルートを登録
  await registerRoutes(app);
  return app;
}
