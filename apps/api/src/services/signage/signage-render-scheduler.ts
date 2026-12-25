import { SharpProcess } from './raster/sharp-process.js';
import { signageBusy, withSignageChromium } from './loan-grid/playwright/playwright-browser-pool.js';
import { ScheduledRaster } from './raster/raster.js';
import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SignageRenderer } from './signage.renderer.js';
import { logger } from '../../lib/logger.js';
import { createSerialQueue } from '../../lib/serial-queue.js';
import { env } from '../../config/env.js';
import { SchedulerStepStateAmbiguousError } from '../../bootstrap/scheduler-errors.js';

export const SIGNAGE_RENDER_WORKER_READY = 'signage-render-worker-ready';

/**
 * 描画で使う大きなメモリ(1回で数十MB)を、使い終わったらすぐ OS に返させる glibc の設定。
 * 既定ではしきい値が自動で上がり、返されないまま数百MB たまる(KB-274)。
 */
const WORKER_MALLOC_ENV = {
  MALLOC_MMAP_THRESHOLD_: '131072',
  MALLOC_TRIM_THRESHOLD_: '131072',
} as const;

/**
 * サイネージレンダリングの定期実行を管理するクラス
 */
export class SignageRenderScheduler {
  private sharp?: SharpProcess;
  private readonly raster = new ScheduledRaster();
  private renderer: SignageRenderer;
  private timer: NodeJS.Timeout | null = null;
  private worker: ChildProcess | null = null;
  private workerExited: Promise<void> | null = null;
  private workerReady: Promise<void> | null = null;
  private readonly runDeployOperation = createSerialQueue();
  private readonly defaultIntervalSeconds: number;
  private isRendering = false;
  private skipCount = 0;
  private lastRenderDurationMs: number | null = null;
  private lastRenderTrigger: 'initial' | 'scheduled' | null = null;
  private lastRenderCompletedAtMs: number | null = null;

  /**
   * @param preRenderTask 描画の直前に同じ排他区間で実行する処理（ページ撮影の定期更新など）。
   *   失敗しても描画は続ける。
   */
  constructor(
    renderer: SignageRenderer,
    intervalSeconds: number = 30,
    private readonly preRenderTask?: () => Promise<unknown>,
  ) {
    this.renderer = renderer;
    this.defaultIntervalSeconds = intervalSeconds;
  }

  /**
   * 定期レンダリングジョブを開始
   * 
   * @param intervalSeconds レンダリング間隔（秒）。デフォルトは30秒
   */
  start(intervalSeconds?: number): void {
    const interval = intervalSeconds ?? this.defaultIntervalSeconds;
    
    // 既存のジョブ/worker があれば停止
    this.stop();

    let startedWorker = false;
    if (env.SIGNAGE_RENDER_RUNNER === 'worker') {
      try {
        const workerPath = fileURLToPath(new URL('./signage-render-worker.js', import.meta.url));
        const worker = fork(workerPath, [], {
          stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
          env: {
            ...process.env,
            ...WORKER_MALLOC_ENV,
            // 子プロセス側は自分自身でレンダリング実行するため in_process 固定
            SIGNAGE_RENDER_RUNNER: 'in_process',
            SIGNAGE_RENDER_INTERVAL_SECONDS: String(interval),
          },
        });
        this.worker = worker;
        let resolveWorkerExited: (() => void) | undefined;
        let workerTerminalSettled = false;
        const workerExited = new Promise<void>((resolve) => {
          resolveWorkerExited = resolve;
        });
        const settleWorkerTerminal = () => {
          if (workerTerminalSettled) return;
          workerTerminalSettled = true;
          if (this.worker === worker) {
            this.worker = null;
            this.workerExited = null;
            this.workerReady = null;
          }
          resolveWorkerExited?.();
        };
        worker.on('error', (error) => {
          logger.error({ err: error, pid: worker.pid }, 'Signage render worker process error');
          // Node does not guarantee an `exit` event when spawning fails. In
          // that case `pid` remains undefined, so settle immediately instead
          // of leaving deploy pause blocked on a promise that can never end.
          if (worker.pid === undefined) settleWorkerTerminal();
        });
        worker.once('exit', (code, signal) => {
          logger.warn(
            { code, signal },
            'Signage render worker exited'
          );
          settleWorkerTerminal();
        });
        // `close` follows either normal exit or a spawn error. Keep it as the
        // final fallback while making terminal settlement idempotent.
        worker.once('close', settleWorkerTerminal);
        this.workerExited = workerExited;
        const workerReady = new Promise<void>((resolve, reject) => {
          const cleanup = () => {
            worker.off('message', onMessage);
            worker.off('error', onError);
            worker.off('exit', onExitBeforeReady);
          };
          const onMessage = (message: unknown) => {
            if (
              typeof message !== 'object'
              || message === null
              || (message as { type?: unknown }).type !== SIGNAGE_RENDER_WORKER_READY
            ) {
              return;
            }
            cleanup();
            resolve();
          };
          const onError = (error: Error) => {
            cleanup();
            reject(error);
          };
          const onExitBeforeReady = (code: number | null, signal: NodeJS.Signals | null) => {
            cleanup();
            reject(new Error(
              `Signage render worker exited before readiness (code=${String(code)}, signal=${String(signal)})`
            ));
          };
          worker.on('message', onMessage);
          worker.once('error', onError);
          worker.once('exit', onExitBeforeReady);
        });
        // start() remains a public compatibility method. Keep a rejection
        // observer attached even when a caller does not use the deploy-aware
        // resumeAfterDeploy() readiness contract.
        void workerReady.catch(() => undefined);
        this.workerReady = workerReady;
        logger.info(
          { intervalSeconds: interval, pid: worker.pid },
          'Started signage render worker'
        );
        startedWorker = true;
      } catch (error) {
        logger.error({ err: error }, 'Failed to start signage render worker; falling back to in-process renderer');
        // フォールバック: worker 起動に失敗した場合は従来通り in-process で継続
      }
    }

    if (startedWorker) {
      return;
    }

    this.workerReady = null;

    logger.info({ interval }, 'Starting signage render scheduler');

    this.scheduleNextRender(interval * 1000);

    // 初回レンダリングを即座に実行
    void this.runScheduledRender('initial');
  }

  /**
   * 時計に合わせた次の回(30秒なら毎分0秒と30秒)を1つだけ予約する。
   * node-cron は、API 本体が忙しくてその1秒の確認に遅れると、回を捨てる。ここでは遅れても1回だけ動かし、
   * 過ぎた回はためない。タイマーは少し早く起きることがあるので、1秒足して同じ回を2度動かさない。
   */
  private scheduleNextRender(intervalMs: number): void {
    const now = Date.now();
    const next = (Math.floor((now + 1_000) / intervalMs) + 1) * intervalMs;
    this.timer = setTimeout(() => {
      this.scheduleNextRender(intervalMs);
      void this.runScheduledRender('scheduled');
    }, next - now);
  }

  /**
   * 定期レンダリングジョブを停止
   */
  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
      logger.info('Stopped signage render scheduler');
    }
    if (this.worker) {
      try {
        this.worker.kill('SIGTERM');
      } catch {
        // ignore
      }
      logger.info('Stopped signage render worker');
    }
  }

  /** Stop new work and wait until the current renderer process/job is quiescent. */
  pauseForDeploy(timeoutMs = 120_000): Promise<void> {
    return this.runDeployOperation(() => this.pauseForDeployUnlocked(timeoutMs));
  }

  private async pauseForDeployUnlocked(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    const workerExited = this.workerExited;
    this.stop();
    while ((this.isRendering || signageBusy()) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (this.isRendering || signageBusy()) throw new Error('Timed out waiting for in-process signage rendering to stop');
    if (workerExited) {
      await this.waitForWorkerExit(workerExited, deadline);
    }
  }

  resumeAfterDeploy(timeoutMs = 10_000): Promise<void> {
    return this.runDeployOperation(() => this.resumeAfterDeployUnlocked(timeoutMs));
  }

  private async resumeAfterDeployUnlocked(timeoutMs: number): Promise<void> {
    if (this.isRunning()) {
      const existingWorkerReady = this.workerReady;
      if (existingWorkerReady) {
        try {
          await this.waitForWorkerReadiness(existingWorkerReady, timeoutMs);
        } catch (error) {
          await this.stopAfterReadinessFailure(error, timeoutMs);
        }
      }
      if (!this.isRunning()) {
        throw new Error('Signage render scheduler stopped while confirming readiness');
      }
      return;
    }

    // A synchronous stop marks ChildProcess.killed before the terminal event
    // arrives. Never fork a replacement until that exact worker is gone.
    const stoppingWorkerExited = this.workerExited;
    if (stoppingWorkerExited) {
      await this.waitForWorkerExit(stoppingWorkerExited, Date.now() + timeoutMs);
    }

    this.start();
    const workerReady = this.workerReady;
    if (workerReady) {
      try {
        await this.waitForWorkerReadiness(workerReady, timeoutMs);
      } catch (error) {
        await this.stopAfterReadinessFailure(error, timeoutMs);
      }
    }
    if (!this.isRunning()) {
      throw new Error('Signage render scheduler did not become active');
    }
  }

  private async stopAfterReadinessFailure(readinessError: unknown, timeoutMs: number): Promise<never> {
    try {
      await this.pauseForDeployUnlocked(timeoutMs);
    } catch (cleanupError) {
      throw new SchedulerStepStateAmbiguousError(
        'signage-render',
        [readinessError, cleanupError]
      );
    }
    throw readinessError;
  }

  private async waitForWorkerExit(workerExited: Promise<void>, deadline: number): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('Timed out waiting for signage worker to stop')),
        Math.max(1, deadline - Date.now())
      );
      void workerExited.then(() => {
        clearTimeout(timer);
        resolve();
      }, (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  private async waitForWorkerReadiness(workerReady: Promise<void>, timeoutMs: number): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('Timed out waiting for signage worker readiness')),
        timeoutMs
      );
      void workerReady.then(() => {
        clearTimeout(timer);
        resolve();
      }, (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  /**
   * ジョブが実行中かどうかを確認
   */
  isRunning(): boolean {
    // env だけに依存すると「worker起動失敗→in-processフォールバック」時に不整合が出るため実体で判定する
    return (this.worker !== null && !this.worker.killed) || this.timer !== null;
  }

  getTelemetrySnapshot(): {
    runner: typeof env.SIGNAGE_RENDER_RUNNER;
    isRunning: boolean;
    isRendering: boolean;
    workerPid: number | null;
    skipCount: number;
    lastRenderDurationMs: number | null;
    lastRenderTrigger: 'initial' | 'scheduled' | null;
    lastRenderCompletedAt: string | null;
  } {
    return {
      runner: env.SIGNAGE_RENDER_RUNNER,
      isRunning: this.isRunning(),
      isRendering: this.isRendering,
      workerPid: this.worker?.pid ?? this.sharp?.pid ?? null,
      skipCount: this.skipCount,
      lastRenderDurationMs: this.lastRenderDurationMs,
      lastRenderTrigger: this.lastRenderTrigger,
      lastRenderCompletedAt:
        this.lastRenderCompletedAtMs === null ? null : new Date(this.lastRenderCompletedAtMs).toISOString(),
    };
  }

  private async runScheduledRender(trigger: 'initial' | 'scheduled'): Promise<void> {
    if (this.isRendering) {
      this.skipCount += 1;
      logger.warn(
        { trigger, skipCount: this.skipCount, reason: 'previous render is still running' },
        'Skipped signage render to avoid overlapping execution'
      );
      return;
    }

    this.isRendering = true;
    const startedAt = Date.now();
    const sharp = env.SIGNAGE_RENDER_RUNNER === 'on_demand' ? new SharpProcess(WORKER_MALLOC_ENV) : undefined;
    this.sharp = sharp;
    try {
      const metrics = await withSignageChromium(async () => {
        try {
          logger.info({ trigger }, 'Running scheduled signage render');
          if (this.preRenderTask) {
            try {
              await this.preRenderTask();
            } catch (error) {
              logger.warn({ err: error, trigger }, 'Signage pre-render task failed; continuing with render');
            }
          }
          return await this.raster.measure(() => this.renderer.renderCurrentContent(), sharp?.execute.bind(sharp));
        } finally {
          await sharp?.close();
        }
      });
      const durationMs = Date.now() - startedAt;
      this.lastRenderDurationMs = durationMs;
      this.lastRenderTrigger = trigger;
      this.lastRenderCompletedAtMs = Date.now();
      logger.info({ trigger, durationMs, skipCount: this.skipCount, ...metrics, ...sharp?.metrics }, 'Scheduled signage render completed');
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      this.lastRenderDurationMs = durationMs;
      this.lastRenderTrigger = trigger;
      logger.error({ err: error, ...sharp?.metrics, trigger, durationMs, skipCount: this.skipCount }, 'Failed to run scheduled signage render');
    } finally {
      this.sharp = undefined;
      this.isRendering = false;
    }
  }
}
