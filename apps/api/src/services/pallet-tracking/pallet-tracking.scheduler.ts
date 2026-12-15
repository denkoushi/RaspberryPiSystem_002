import { randomUUID } from 'node:crypto';

import cron from 'node-cron';

import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { getFileStorageRuntime } from '../file-storage/file-storage-runtime.js';
import { getInferenceRuntime } from '../inference/inference-runtime.js';
import { InferenceDeferredError } from '../inference/ports/text-completion.port.js';

import { decryptCameraAddress } from './camera-address-crypto.js';
import { createFrameSource, FrameSourceError, GRAB_TIMEOUT_MS, normalizeFrame } from './frame-source.js';
import type { FrameSource } from './frame-source.js';
import { PalletVisionError } from './http-pallet-vision.adapter.js';
import { createLlmBoxesPalletVisionAdapter } from './llm-boxes-pallet-vision.adapter.js';
import {
  PalletDetectionNotInHouseError, PalletDetectionParseError, PalletDetectionUnavailableError, PalletDetectionUnconfiguredError,
} from './llm-pallet-detector.js';
import { applyAnalysis, pickNextPendingFrame } from './pallet-tracking-analysis.js';
import { palletFrameKey } from './pallet-tracking-storage.js';
import { PalletTrackingCapacity } from './pallet-tracking-capacity.js';
import { prunePalletTracking, pruneOldestPalletFrames } from './pallet-tracking-retention.js';
import type { PalletVisionPort } from './pallet-vision.port.js';

const WARN_INTERVAL_MS = 60_000;
const ANALYSIS_BACKOFF_MS = 30_000;
/** 業務 LLM が後回し・使えないのは混雑による一時的なもの。短く待ってやり直す */
const ANALYSIS_BUSY_BACKOFF_MS = 5_000;
const ANALYSIS_IDLE_MS = 1_000;

function visionFailureCode(error: unknown): string {
  if (error instanceof PalletVisionError) return error.code;
  if (error instanceof PalletDetectionUnconfiguredError) return 'llm_unconfigured';
  if (error instanceof InferenceDeferredError) return 'llm_deferred';
  if (error instanceof PalletDetectionUnavailableError) return 'llm_unavailable';
  if (error instanceof PalletDetectionParseError) return 'llm_unreadable';
  if (error instanceof PalletDetectionNotInHouseError) return 'llm_not_in_house';
  return 'unknown';
}

type CameraRow = { id: string; sourceKind: 'rtsp' | 'http_jpeg'; addressCiphertext: string; intervalSec: number; lastCaptureAt: Date | null };

export class PalletTrackingScheduler {
  private timer: NodeJS.Timeout | null = null;
  private retention: cron.ScheduledTask | null = null;
  private running = false;
  private stopController: AbortController | null = null;
  private capturing = false;
  private readonly grabbing = new Set<string>();
  private readonly lastAttemptAt = new Map<string, number>();
  private readonly lastWarnAt = new Map<string, number>();
  private inFlight = new Set<Promise<unknown>>();
  private analysisLoop: Promise<void> | null = null;
  private wake: (() => void) | null = null;
  private busyFailure = false;
  private retentionRun: Promise<void> | null = null;
  private readonly capacity = new PalletTrackingCapacity({
    now: () => Date.now(), maxBytes: env.PALLET_TRACKING_MAX_BYTES,
    // byteSize の合計は 2^31 を超えうるので bigint で受けて数にする
    aggregate: async () => {
      const [row] = await prisma.$queryRaw<{ total: bigint }[]>`SELECT COALESCE(SUM("byteSize"), 0)::bigint AS total FROM pallet_tracking_frames`;
      return Number(row?.total ?? 0);
    },
    pruneOldest: pruneOldestPalletFrames,
    warn: (message) => logger.warn(message),
  });

  constructor(private readonly deps: {
    vision?: PalletVisionPort | null;
    createSource?: (kind: 'rtsp' | 'http_jpeg', address: string) => FrameSource;
  } = {}) {}

  start(): void {
    if (this.running) return;
    const vision = this.deps.vision === undefined ? createLlmBoxesPalletVisionAdapter() : this.deps.vision;
    if (!vision) {
      logger.warn('Pallet tracking is enabled but PALLET_VISION_URL is missing or not an in-house host; scheduler not started');
      return;
    }
    if (this.deps.vision === undefined && !getInferenceRuntime().isPhotoLabelInferenceConfigured()) {
      logger.warn('Pallet tracking is enabled but the business LLM (photo_label) is not configured; scheduler not started');
      return;
    }
    this.running = true;
    this.stopController = new AbortController();
    this.timer = setInterval(() => void this.captureTick(), 1000);
    this.analysisLoop = this.runAnalysisLoop(vision);
    this.retention = cron.schedule('50 3 * * *', () => void this.runRetention(), { timezone: 'Asia/Tokyo' });
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.retention?.stop();
    this.retention = null;
    this.stopController?.abort();
    this.wake?.();
    await Promise.allSettled([...this.inFlight, this.analysisLoop, this.retentionRun]);
    this.analysisLoop = null;
    this.stopController = null;
  }

  private warnLimited(key: string, message: string, fields: Record<string, unknown>): void {
    const now = Date.now();
    if (now - (this.lastWarnAt.get(key) ?? -Infinity) < WARN_INTERVAL_MS) return;
    this.lastWarnAt.set(key, now);
    logger.warn(fields, message);
  }

  // ---- 取り込み ----

  async captureTick(): Promise<void> {
    if (!this.running || this.capturing) return;
    this.capturing = true;
    try {
      const cameras = await prisma.palletTrackingCamera.findMany({
        where: { enabled: true },
        select: { id: true, sourceKind: true, addressCiphertext: true, intervalSec: true, lastCaptureAt: true },
      });
      const now = Date.now();
      for (const camera of cameras) {
        if (this.grabbing.has(camera.id)) continue;
        const last = Math.max(camera.lastCaptureAt?.getTime() ?? 0, this.lastAttemptAt.get(camera.id) ?? 0);
        if (now - last < camera.intervalSec * 1000) continue;
        this.grabbing.add(camera.id);
        this.lastAttemptAt.set(camera.id, now);
        const task = this.captureOne(camera).finally(() => { this.grabbing.delete(camera.id); this.inFlight.delete(task); });
        this.inFlight.add(task);
      }
    } catch (error) {
      this.warnLimited('tick', 'Pallet tracking capture tick failed', { errorName: error instanceof Error ? error.name : 'UnknownError' });
    } finally {
      this.capturing = false;
    }
  }

  private async recordCaptureError(cameraId: string, code: string): Promise<void> {
    this.warnLimited(`capture:${cameraId}`, 'Pallet tracking capture failed', { cameraId, code });
    await prisma.palletTrackingCamera.updateMany({ where: { id: cameraId }, data: { lastErrorCode: code, lastErrorAt: new Date() } })
      .catch(() => undefined);
  }

  private async captureOne(camera: CameraRow): Promise<void> {
    try {
      const address = decryptCameraAddress(camera.addressCiphertext);
      if (address === null) { await this.recordCaptureError(camera.id, 'address_unreadable'); return; }
      const source = (this.deps.createSource ?? createFrameSource)(camera.sourceKind, address);
      const signal = AbortSignal.any([this.stopController?.signal ?? new AbortController().signal, AbortSignal.timeout(GRAB_TIMEOUT_MS + 5000)]);
      const frame = await normalizeFrame(await source.grab(signal));
      const capturedAt = new Date();
      if (!await this.capacity.reserve(frame.bytes.length)) { await this.recordCaptureError(camera.id, 'capacity_full'); return; }
      const id = randomUUID();
      const fileKey = palletFrameKey(capturedAt, id);
      const store = getFileStorageRuntime().store;
      try {
        await store.writeBatch([{ key: fileKey, data: frame.bytes, mode: 'create', integrity: true }]);
        try {
          await prisma.palletTrackingFrame.create({ data: {
            id, cameraId: camera.id, capturedAt, fileKey, byteSize: frame.bytes.length, width: frame.width, height: frame.height,
          } });
        } catch (error) {
          await Promise.allSettled([store.delete(fileKey, { integrity: true })]);
          throw error;
        }
      } catch (error) {
        this.capacity.release(frame.bytes.length);
        throw error;
      }
      await prisma.palletTrackingCamera.updateMany({
        where: { id: camera.id }, data: { lastCaptureAt: capturedAt, lastErrorCode: null, lastErrorAt: null },
      });
    } catch (error) {
      if (!this.running) return;
      await this.recordCaptureError(camera.id, error instanceof FrameSourceError ? error.code : 'save_failed');
    }
  }

  // ---- 解析と追跡(同時に1枚だけ) ----

  private async runAnalysisLoop(vision: PalletVisionPort): Promise<void> {
    while (this.running) {
      let delay = ANALYSIS_IDLE_MS;
      try {
        const outcome = await this.analyzeNext(vision);
        if (outcome === 'worked') delay = 0;
        else if (outcome === 'failed') delay = this.busyFailure ? ANALYSIS_BUSY_BACKOFF_MS : ANALYSIS_BACKOFF_MS;
      } catch (error) {
        if (!this.running) break;
        this.warnLimited('analysis', 'Pallet tracking analysis step failed', { errorName: error instanceof Error ? error.name : 'UnknownError' });
        delay = ANALYSIS_BACKOFF_MS;
      }
      if (delay > 0 && this.running) await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, delay);
        this.wake = () => { clearTimeout(timer); resolve(); };
      });
      this.wake = null;
    }
  }

  async analyzeNext(vision: PalletVisionPort): Promise<'idle' | 'worked' | 'failed'> {
    // 安全網: 長く放置された未解析のコマは解析せず skipped にする
    const cutoff = new Date(Date.now() - env.PALLET_TRACKING_MAX_LAG_SEC * 1000);
    await prisma.palletTrackingFrame.updateMany({ where: { status: 'pending', capturedAt: { lt: cutoff } }, data: { status: 'skipped' } });
    // 各カメラの最も新しい未解析のコマを解析し、そのカメラの古い未解析のコマは skipped にする
    const frame = await pickNextPendingFrame();
    if (!frame) return 'idle';
    const markFailed = () => prisma.palletTrackingFrame.updateMany({ where: { id: frame.id, status: 'pending' }, data: { status: 'failed', analyzedAt: new Date() } });
    let bytes: Buffer;
    try {
      bytes = await getFileStorageRuntime().store.read(frame.fileKey, { verifyIntegrity: true });
    } catch {
      await markFailed();
      return 'worked';
    }
    let result;
    try {
      result = await vision.analyze(bytes, this.stopController?.signal, { cameraId: frame.cameraId });
    } catch (error) {
      if (!this.running) return 'idle';
      await markFailed();
      this.busyFailure = error instanceof InferenceDeferredError || error instanceof PalletDetectionUnavailableError;
      this.warnLimited('vision', 'Pallet tracking vision call failed', { code: visionFailureCode(error) });
      return 'failed';
    }
    try {
      await applyAnalysis(frame, result, bytes);
    } catch (error) {
      // 保存できなかった結果は使い回さない(次のコマで解析し直して、新しい物を作れるようにする)
      vision.forget?.(frame.cameraId);
      throw error;
    }
    return 'worked';
  }

  // ---- 保存期間 ----

  async runRetention(): Promise<void> {
    if (this.retentionRun) return;
    this.retentionRun = (async () => {
      try {
        logger.info(await prunePalletTracking(), '[PalletTrackingScheduler] Cleanup completed');
      } catch (error) {
        logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, '[PalletTrackingScheduler] Cleanup failed');
      }
    })().finally(() => { this.retentionRun = null; });
    await this.retentionRun;
  }
}

const scheduler = new PalletTrackingScheduler();
export const getPalletTrackingScheduler = () => scheduler;
