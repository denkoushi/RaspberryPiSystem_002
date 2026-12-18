import { useEffectEvent, useLayoutEffect, useRef } from 'react';

import wasmLoader from '../../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js?url';
import wasmBinary from '../../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm?url';
import scalarLoader from '../../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_nosimd_internal.js?url';
import scalarBinary from '../../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_nosimd_internal.wasm?url';
import { getCameraStream, stopCameraStream } from '../../utils/camera';

import type { HandCameraInit, HandCameraReply } from './selfInspectionHand.worker';
import type { HandLandmarker, HandLandmarkerResult } from '@mediapipe/tasks-vision';

export function useSelfInspectionHandCamera(
  onFrame: (result: HandLandmarkerResult) => void,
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
    let interval = 66;
    let retryCpu: (() => Promise<HandLandmarker>) | undefined;

    function dispose() {
      disposed = true;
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

    function publish(result: HandLandmarkerResult, now: number) {
      if (result.landmarks.length > 0) lastHandAt = now;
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
      frame(result);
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
          interval = Math.max(66, (performance.now() - now) * 1.5);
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
      // 手は1つだけ読む(2つ読むと手ごとに計算が増える)。GPU が使えない端末では CPU に切り替える。
      const create = (delegate: 'GPU' | 'CPU') => HandLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath, delegate },
        runningMode: 'VIDEO',
        numHands: 1
      });
      async function initMain() {
        let hand: HandLandmarker;
        try {
          hand = await create('GPU');
          retryCpu = () => create('CPU');
        } catch {
          if (disposed) return;
          hand = await create('CPU');
        }
        if (disposed) return hand.close();
        detector = hand;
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
        if (!takeFrame(now, 66)) {
          request = requestAnimationFrame(send);
          return;
        }
        let bitmap: ImageBitmap | undefined;
        try {
          bitmap = await createImageBitmap(video);
          if (disposed || !worker) return bitmap.close();
          worker.postMessage({ bitmap, now }, [bitmap]);
          // 例外にならずに返事が途絶えたときも、メインスレッドの経路へ切り替える。
          stall = window.setTimeout(() => { if (worker) fallback(); }, 3000);
        } catch {
          bitmap?.close();
          if (worker) fallback();
        }
      }

      try {
        worker = new Worker(new URL('./selfInspectionHand.worker.ts', import.meta.url), { type: 'module' });
        const unusedHandedness = { handedness: [], handednesses: [] };
        worker.onerror = worker.onmessageerror = () => { if (worker) fallback(); };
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
        worker.postMessage({ files, modelAssetPath } satisfies HandCameraInit);
      } catch {
        fallback();
      }
    }

    void start().catch(shutdown);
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
