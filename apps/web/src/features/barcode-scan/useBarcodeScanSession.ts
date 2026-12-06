import { useCallback, useEffect, useRef, useState } from 'react';

import { getCameraStream, stopCameraStream } from '../../utils/camera';

import { createNativeBarcodeDetector } from './barcodeDetector';
import { reduceBarcodeStability } from './barcodeReadStability';
import { openHeldCameraStream, releaseHeldCameraStream, stopHeldCameraStream } from './heldCameraStream';
import { captureScanFrame, readScanCamera, resultPointsBox, type ScanFrameCapture, type ScanCropBox } from './scanFrameCapture';
import { createBrowserMultiFormatReader } from './zxingVideoReader';

import type { BarcodeStabilityConfig, BarcodeStabilityState } from './barcodeReadStability';
import type { BarcodeReaderTimingOptions } from './zxingVideoReader';
import type { BarcodeFormat, BrowserMultiFormatReader } from '@zxing/library';


const NATIVE_DETECT_INTERVAL_MS = 120;
/** 開いたままのカメラを使い回した直後は、前の読み取りと同じ票を読み直さない(まだ画角に残っているため) */
const HELD_REREAD_GUARD_MS = 1500;
let lastHeldDecode: string | null = null;

export type UseBarcodeScanSessionOptions = {
  /** false ならカメラ・デコードを行わない */
  active: boolean;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  formats: BarcodeFormat[];
  readerOptions?: BarcodeReaderTimingOptions;
  engine?: 'zxing' | 'auto-native';
  nativeCameraResolution?: { width: number; height: number };
  /** 標準読み取りのとき、閉じたあとこの時間カメラを開いたままにして次の読み取りで使い回す */
  holdCameraMs?: number;
  /** 渡したとき、ネイティブ読み取りのカメラ条件にこれを使う(他の画面とカメラを使い回すため) */
  cameraConstraints?: () => MediaStreamConstraints;
  stabilityConfig?: BarcodeStabilityConfig;
  /** 未検出のままこの時間で打ち切り */
  idleTimeoutMs: number;
  onFrameCaptured?: (capture: ScanFrameCapture) => void;
  onSuccess: (text: string) => void;
  /** キャンセル・タイムアウト・またはカメラエラー画面を閉じたとき */
  onAbort: () => void;
};

/**
 * 既定は ZXing。opt-in 時は対応形式を確認してネイティブ読取を優先する。
 */
export function useBarcodeScanSession({
  active,
  videoRef,
  formats,
  readerOptions,
  engine = 'zxing',
  nativeCameraResolution,
  holdCameraMs,
  cameraConstraints,
  stabilityConfig,
  idleTimeoutMs,
  onSuccess,
  onAbort,
  onFrameCaptured,
}: UseBarcodeScanSessionOptions): {
  cameraError: string | null;
  clearCameraError: () => void;
  requestCancel: () => void;
} {
  const [cameraError, setCameraError] = useState<string | null>(null);
  const onSuccessRef = useRef(onSuccess);
  const onAbortRef = useRef(onAbort);
  const onFrameCapturedRef = useRef(onFrameCaptured);
  onFrameCapturedRef.current = onFrameCaptured;
  const readerRef = useRef<BrowserMultiFormatReader | null>(null);
  const stopNativeRef = useRef<(() => void) | null>(null);
  const disposedRef = useRef(true);
  const timeoutIdRef = useRef<ReturnType<typeof window.setTimeout> | undefined>(undefined);
  const acquiredStreamRef = useRef<MediaStream | null>(null);
  const heldRef = useRef<{ constraints: MediaStreamConstraints; holdMs: number } | null>(null);

  onSuccessRef.current = onSuccess;
  onAbortRef.current = onAbort;

  const clearCameraError = useCallback(() => setCameraError(null), []);

  const teardownReader = useCallback(() => {
    stopNativeRef.current?.();
    stopNativeRef.current = null;
    if (timeoutIdRef.current !== undefined) {
      window.clearTimeout(timeoutIdRef.current);
      timeoutIdRef.current = undefined;
    }
    const reader = readerRef.current;
    readerRef.current = null;
    if (!reader) {
      return;
    }
    try {
      reader.stopContinuousDecode();
    } catch {
      /* noop */
    }
    try {
      reader.reset();
    } catch {
      /* noop */
    }
  }, []);

  const stopAcquiredStream = useCallback(() => {
    const s = acquiredStreamRef.current;
    const hold = heldRef.current;
    acquiredStreamRef.current = null;
    heldRef.current = null;
    if (s && hold) releaseHeldCameraStream(s, hold.constraints, hold.holdMs);
    else if (s) stopCameraStream(s);
  }, []);

  const requestCancel = useCallback(() => {
    if (disposedRef.current) {
      return;
    }
    disposedRef.current = true;
    stopAcquiredStream();
    teardownReader();
    onAbortRef.current();
  }, [stopAcquiredStream, teardownReader]);

  useEffect(() => {
    if (!active) {
      disposedRef.current = true;
      stopAcquiredStream();
      teardownReader();
      setCameraError(null);
      return;
    }

    const video = videoRef.current;
    if (!video) {
      return;
    }

    disposedRef.current = false;
    setCameraError(null);

    let cancelled = false;
    const isDisposed = () => cancelled || disposedRef.current;

    const captureEnabled = Boolean(onFrameCapturedRef.current);
    let startedAt = 0;
    let retryCount = 0;
    let camera: Record<string, unknown> = {};
    let captureEngine: 'native' | 'zxing' = 'zxing';
    const capture = (outcome: 'decoded' | 'timeout', decodedValue: string | null, cropBox: ScanCropBox | null) => {
      if (!captureEnabled) return;
      try {
        const frame = captureScanFrame(video, {
          outcome, decodedValue, cropBox, decodeMs: Math.round(performance.now() - startedAt), retryCount,
          engine: captureEngine, camera, torchOn: typeof camera.torch === 'boolean' ? camera.torch : undefined,
          zoom: typeof camera.zoom === 'number' ? camera.zoom : undefined
        });
        if (frame) onFrameCapturedRef.current?.(frame);
      } catch { /* Frame collection must never interrupt a scan. */ }
    };
    let stabilityState: BarcodeStabilityState | null = null;
    let reusedAt: number | null = null;

    const finishSuccess = (text: string, cropBox: ScanCropBox | null) => {
      if (isDisposed()) {
        return;
      }
      capture('decoded', text, cropBox);
      if (heldRef.current) lastHeldDecode = text;
      disposedRef.current = true;
      stopAcquiredStream();
      teardownReader();
      onSuccessRef.current(text);
    };

    const finishAbort = () => {
      if (isDisposed()) {
        return;
      }
      capture('timeout', null, null);
      disposedRef.current = true;
      heldRef.current = null;
      stopAcquiredStream();
      teardownReader();
      onAbortRef.current();
    };

    const onDecoded = (raw: string | undefined, cropBox: ScanCropBox | null = null) => {
      if (isDisposed()) return;
      const text = raw?.trim() ?? '';
      if (!text) return;
      if (reusedAt !== null && text === lastHeldDecode && performance.now() - reusedAt < HELD_REREAD_GUARD_MS) return;
      if (stabilityConfig == null) {
        finishSuccess(text, cropBox);
        return;
      }
      const { next, shouldConfirm } = reduceBarcodeStability(stabilityState, text, Date.now(), stabilityConfig);
      stabilityState = next;
      if (shouldConfirm && next != null) finishSuccess(next.value, cropBox);
    };

    void (async () => {
      let loadingReader = false;
      try {
        const detector = engine === 'auto-native' ? await createNativeBarcodeDetector(formats) : null;
        if (isDisposed()) return;
        loadingReader = !detector;
        const reader = detector ? null : await createBrowserMultiFormatReader(formats, readerOptions);
        loadingReader = false;
        if (isDisposed()) {
          reader?.reset();
          return;
        }
        const nativeConstraints: MediaStreamConstraints = cameraConstraints?.() ?? {
          audio: false,
          video: {
            facingMode: 'environment',
            width: { ideal: nativeCameraResolution?.width ?? 1280 },
            height: { ideal: nativeCameraResolution?.height ?? 720 },
          },
        };
        const hold = detector && holdCameraMs ? { constraints: nativeConstraints, holdMs: holdCameraMs } : null;
        if (!hold) stopHeldCameraStream();
        const opened = hold ? await openHeldCameraStream(nativeConstraints) : null;
        const stream = opened
          ? opened.stream
          : detector
            ? await navigator.mediaDevices.getUserMedia(nativeConstraints)
            : await getCameraStream();
        if (isDisposed()) {
          stopCameraStream(stream);
          return;
        }
        reusedAt = opened?.reused ? performance.now() : null;
        acquiredStreamRef.current = stream;
        heldRef.current = hold;
        startedAt = captureEnabled ? performance.now() : 0;
        if (captureEnabled) {
          captureEngine = detector ? 'native' : 'zxing';
          try { camera = readScanCamera(stream); } catch { /* Metadata is best effort. */ }
        }
        timeoutIdRef.current = window.setTimeout(finishAbort, idleTimeoutMs);

        if (detector) {
          let nextDetectId: number | undefined;
          stopNativeRef.current = () => {
            if (nextDetectId !== undefined) window.clearTimeout(nextDetectId);
            video.srcObject = null;
          };
          video.srcObject = stream;
          await video.play();
          const decodeFrame = async () => {
            if (isDisposed()) return;
            const startedAtMs = performance.now();
            if (video.readyState >= 2) {
              try {
                const results = await detector.detect(video);
                if (captureEnabled && !isDisposed() && results.length === 0) retryCount += 1;
                onDecoded(results[0]?.rawValue, captureEnabled ? results[0]?.boundingBox ?? null : null);
              } catch {
                // A frame may be temporarily unavailable; try the next frame.
              }
            }
            if (!isDisposed()) {
              const wait = Math.max(0, NATIVE_DETECT_INTERVAL_MS - (performance.now() - startedAtMs));
              nextDetectId = window.setTimeout(() => { void decodeFrame(); }, wait);
            }
          };
          if (!isDisposed()) void decodeFrame();
        } else {
          readerRef.current = reader;
          await reader!.decodeFromStream(stream, video, (result, error) => {
            if (isDisposed()) return;
            if (captureEnabled && error) retryCount += 1;
            onDecoded(result?.getText(), captureEnabled && result ? resultPointsBox(result.getResultPoints() ?? []) : null);
          });
        }
      } catch {
        if (isDisposed()) {
          return;
        }
        disposedRef.current = true;
        heldRef.current = null;
        stopAcquiredStream();
        teardownReader();
        setCameraError(loadingReader ? 'バーコード読取機能を読み込めません' : 'カメラを使えません');
      }
    })();

    return () => {
      cancelled = true;
      disposedRef.current = true;
      stopAcquiredStream();
      teardownReader();
    };
  }, [
    active,
    engine,
    nativeCameraResolution,
    holdCameraMs,
    cameraConstraints,
    formats,
    idleTimeoutMs,
    readerOptions,
    stabilityConfig,
    stopAcquiredStream,
    teardownReader,
    videoRef,
  ]);

  return { cameraError, clearCameraError, requestCancel };
}
