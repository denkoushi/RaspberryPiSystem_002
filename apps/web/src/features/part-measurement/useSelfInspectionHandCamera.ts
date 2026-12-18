import { useEffectEvent, useLayoutEffect, useRef } from 'react';

import wasmLoader from '../../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js?url';
import wasmBinary from '../../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm?url';
import scalarLoader from '../../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_nosimd_internal.js?url';
import scalarBinary from '../../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_nosimd_internal.wasm?url';
import { getCameraStream, handCameraClosed, stopCameraStream, watchBrowserCamera } from '../../utils/camera';

import { createHandLandmarker } from './createHandLandmarker';

import type { HandCameraInit, HandCameraReply } from './selfInspectionHand.worker';
import type { HandLandmarker, HandLandmarkerResult } from '@mediapipe/tasks-vision';

// 検出の最短間隔(Pi4 の GPU と CPU を休ませる)。
const MIN_DETECTION_INTERVAL_MS = 66;
// Worker の初期化は wasm とモデルの読み込みがあるので、画像の返事より長く待つ。
const WORKER_INIT_TIMEOUT_MS = 15_000;
const WORKER_REPLY_TIMEOUT_MS = 3000;
const AGENT_URL = 'ws://localhost:7074/stream';
const AGENT_TIMEOUT_MS = 1500;
// つながった後はカメラを開いてモデルを読むまで待つ。早く諦めるとカメラの取り合いになる。
const AGENT_FIRST_FRAME_TIMEOUT_MS = 5000;
const AGENT_STALL_MS = 1000;
const unusedHandedness = { handedness: [], handednesses: [] };

// tracker.py は1人分の21点を [x, y, z] の配列で送る。
type AgentPoint = [number, number, number] | { x: number; y: number; z: number };
function agentHand(points: AgentPoint[]) {
  if (points.length === 0) return [];
  if (points.length !== 21) throw new Error('Invalid hand size');
  return [points.map((point) => {
    const [x, y, z] = Array.isArray(point) ? point : [point.x, point.y, point.z];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) throw new Error('Invalid hand point');
    return { x, y, z, visibility: 1 };
  })];
}

export function useSelfInspectionHandCamera(
  onFrame: (result: HandLandmarkerResult & { heightOverWidth?: number; capturedAt?: number }) => void,
  onStop: () => void,
  deviceId?: string
) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frame = useEffectEvent(onFrame);
  const stop = useEffectEvent(onStop);

  useLayoutEffect(() => {
    const video = videoRef.current!;
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext('2d');
    let worker: Worker | undefined;
    let stall = 0;
    let detector: HandLandmarker | undefined;
    let stream: MediaStream | null = null;
    let disposed = false;
    let request = 0;
    let lastTime = -1;
    let lastHandAt = 0;
    let lastDetectionAt = -Infinity;
    let interval = MIN_DETECTION_INTERVAL_MS;
    let retryCpu: (() => Promise<HandLandmarker>) | undefined;
    let socket: WebSocket | undefined;
    let preview: string | undefined;
    let agentTimer = 0;

    function closeAgent() {
      window.clearTimeout(agentTimer);
      if (socket) {
        socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
        socket.close();
        if (opened) handCameraClosed();
        opened = false;
        socket = undefined;
      }
      if (preview) {
        video.removeAttribute('poster');
        URL.revokeObjectURL(preview);
        preview = undefined;
      }
    }

    function dispose() {
      disposed = true;
      unwatch();
      closeAgent();
      cancelAnimationFrame(request);
      window.clearTimeout(stall);
      worker?.terminate();
      worker = undefined;
      stopCameraStream(stream);
      stream = null;
      video.srcObject = null;
      detector?.close();
      detector = undefined;
    }

    function shutdown(reason: unknown) {
      if (disposed) return;
      if (!(reason instanceof Event && reason.type === 'pagehide')) {
        console.warn('[self-inspection finger input] stopped', reason);
      }
      dispose();
      stop();
    }

    function takeFrame(now: number, minInterval: number) {
      const delay = now - lastHandAt >= 1000 ? Math.max(200, minInterval) : minInterval;
      if (video.readyState < 2 || lastTime === video.currentTime || now - lastDetectionAt < delay) return false;
      lastTime = video.currentTime;
      lastDetectionAt = now;
      return true;
    }

    function drawTip(result: HandLandmarkerResult) {
      if (ctx) {
        // 小窓には人差し指の先だけを描く(Pi4 で描画の手間を減らす)。
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const p = result.landmarks[0]?.[8];
        if (p) {
          ctx.fillStyle = '#38bdf8';
          ctx.beginPath();
          ctx.arc(p.x * canvas.width, p.y * canvas.height, 6, 0, 2 * Math.PI);
          ctx.fill();
        }
      }
    }

    function publish(result: HandLandmarkerResult, now: number) {
      if (result.landmarks.length > 0) lastHandAt = now;
      drawTip(result);
      const { videoWidth, videoHeight } = video;
      const heightOverWidth = videoWidth && videoHeight ? videoHeight / videoWidth : undefined;
      frame({ ...result, heightOverWidth });
    }

    async function loop() {
      if (disposed || !detector) return;
      try {
        const now = performance.now();
        if (takeFrame(now, interval)) {
          let result: HandLandmarkerResult;
          try {
            result = detector.detectForVideo(video, now);
          } catch (error) {
            if (!retryCpu) throw error;
            console.warn('[self-inspection finger input] GPU failed, switching to CPU', error);
            const createCpu = retryCpu;
            retryCpu = undefined;
            detector.close();
            detector = undefined;
            const cpu = await createCpu();
            if (disposed) return cpu.close();
            detector = cpu;
            request = requestAnimationFrame(loop);
            return;
          }
          interval = Math.max(MIN_DETECTION_INTERVAL_MS, (performance.now() - now) * 1.5);
          publish(result, now);
        }
        request = requestAnimationFrame(loop);
      } catch (error) {
        shutdown(error);
      }
    }

    async function start() {
      const { FilesetResolver, HandLandmarker } = await import('@mediapipe/tasks-vision');
      const simd = await FilesetResolver.isSimdSupported();
      if (disposed) return;
      const files = {
        wasmLoaderPath: simd ? wasmLoader : scalarLoader,
        wasmBinaryPath: simd ? wasmBinary : scalarBinary
      };
      const modelAssetPath = '/mediapipe/hand_landmarker.task';
      async function initMain() {
        const created = await createHandLandmarker(HandLandmarker, files, modelAssetPath, undefined, () => disposed);
        if (disposed) return created.detector.close();
        detector = created.detector;
        retryCpu = created.retryCpu;
      }

      const useWorker = typeof Worker === 'function' && typeof createImageBitmap === 'function'
        && typeof OffscreenCanvas === 'function';
      if (!useWorker) await initMain();
      if (disposed) return;
      const camera = await getCameraStream(deviceId, { width: 320, height: 240 });
      if (disposed) return stopCameraStream(camera);
      stream = camera;
      for (const track of camera.getVideoTracks()) track.addEventListener('ended', shutdown, { once: true });
      video.srcObject = camera;
      await video.play();
      if (disposed) return;
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      lastHandAt = performance.now();
      if (!useWorker) {
        request = requestAnimationFrame(loop);
        return;
      }

      // Worker がまだ残っているときだけ、メインスレッドの経路へ切り替える。
      const fallbackIfAlive = () => { if (worker) fallback(); };

      function fallback() {
        if (disposed) return;
        cancelAnimationFrame(request);
        window.clearTimeout(stall);
        worker?.terminate();
        worker = undefined;
        void initMain().then(() => {
          if (!disposed) request = requestAnimationFrame(loop);
        }).catch(shutdown);
      }

      // 結果が届くまで次のコマを取らない。推論中の rAF 待ちも不要。
      async function send() {
        if (disposed || !worker) return;
        const now = performance.now();
        // 前と同じく最短 66ms は空け、Pi4 の GPU と CPU を休ませる。
        if (!takeFrame(now, MIN_DETECTION_INTERVAL_MS)) {
          request = requestAnimationFrame(send);
          return;
        }
        let bitmap: ImageBitmap | undefined;
        try {
          bitmap = await createImageBitmap(video);
          if (disposed || !worker) return bitmap.close();
          worker.postMessage({ bitmap, now }, [bitmap]);
          // 例外にならずに返事が途絶えたときも、メインスレッドの経路へ切り替える。
          stall = window.setTimeout(fallbackIfAlive, WORKER_REPLY_TIMEOUT_MS);
        } catch {
          bitmap?.close();
          fallbackIfAlive();
        }
      }

      try {
        worker = new Worker(new URL('./selfInspectionHand.worker.ts', import.meta.url), { type: 'module' });
        worker.onerror = worker.onmessageerror = fallbackIfAlive;
        worker.onmessage = ({ data }: MessageEvent<HandCameraReply>) => {
          if (!worker || disposed) return;
          window.clearTimeout(stall);
          if (data === 'failed') return fallback();
          try {
            if (data !== 'ready') {
              publish(Object.assign(data, unusedHandedness), performance.now());
            }
            void send();
          } catch (error) {
            shutdown(error);
          }
        };
        stall = window.setTimeout(fallbackIfAlive, WORKER_INIT_TIMEOUT_MS);
        worker.postMessage({ files, modelAssetPath } satisfies HandCameraInit);
      } catch {
        fallback();
      }
    }

    let latest: HandLandmarkerResult | undefined;
    let opened = false;
    let browserOnly = false;

    function pauseAgent() {
      closeAgent();
      if (latest) {
        // 切断前のつまみや的を引き継がない。
        publish({ landmarks: [], worldLandmarks: [], ...unusedHandedness }, performance.now());
        latest = undefined;
      }
    }

    function fallBackToBrowser() {
      if (disposed || browserOnly) return;
      browserOnly = true;
      pauseAgent();
      void start().catch(shutdown);
    }

    function receive({ data }: MessageEvent) {
      if (typeof data !== 'string') {
        if (!latest) return;
        if (preview) URL.revokeObjectURL(preview);
        preview = URL.createObjectURL(data);
        video.poster = preview;
        drawTip(latest);
        return;
      }
      let capturedAt: number;
      try {
        const info = JSON.parse(data);
        if (info?.type !== 'hand' || !Number.isFinite(info.capturedAt) || !(info.width > 0 && info.height > 0)) return;
        capturedAt = info.capturedAt;
        const landmarks = agentHand(info.landmarks);
        const worldLandmarks = agentHand(info.worldLandmarks);
        window.clearTimeout(agentTimer);
        agentTimer = window.setTimeout(fallBackToBrowser, AGENT_STALL_MS);
        if (!latest) {
          canvas.width = info.width;
          canvas.height = info.height;
        } else if (!landmarks.length && !latest.landmarks.length) return;
        latest = { landmarks, worldLandmarks, ...unusedHandedness };
      } catch {
        return;
      }
      frame({ ...latest, capturedAt, heightOverWidth: canvas.height / canvas.width });
    }

    const unwatch = watchBrowserCamera((busy) => {
      if (disposed || browserOnly) return;
      if (busy) return pauseAgent();
      try {
        socket = new WebSocket(AGENT_URL);
        agentTimer = window.setTimeout(fallBackToBrowser, AGENT_TIMEOUT_MS);
        socket.onerror = socket.onclose = fallBackToBrowser;
        socket.onopen = () => {
          opened = true;
          window.clearTimeout(agentTimer);
          agentTimer = window.setTimeout(fallBackToBrowser, AGENT_FIRST_FRAME_TIMEOUT_MS);
        };
        socket.onmessage = receive;
      } catch {
        fallBackToBrowser();
      }
    });
    window.addEventListener('pagehide', shutdown);
    return () => {
      window.removeEventListener('pagehide', shutdown);
      dispose();
    };
  // frame と stop は useEffectEvent なので依存配列に入れない。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceId]);

  return { videoRef, canvasRef };
}
