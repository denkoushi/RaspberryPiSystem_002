import { useEffectEvent, useLayoutEffect, useRef } from 'react';

import wasmLoader from '../../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js?url';
import wasmBinary from '../../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm?url';
import scalarLoader from '../../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_nosimd_internal.js?url';
import scalarBinary from '../../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_nosimd_internal.wasm?url';
import { stopCameraStream } from '../../utils/camera';

import type { HandLandmarker, HandLandmarkerResult } from '@mediapipe/tasks-vision';

export function useSelfInspectionHandCamera(
  onFrame: (result: HandLandmarkerResult) => void,
  onStop: () => void
) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frame = useEffectEvent(onFrame);
  const stop = useEffectEvent(onStop);

  useLayoutEffect(() => {
    const video = videoRef.current!;
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext('2d');
    let detector: HandLandmarker | undefined;
    let stream: MediaStream | null = null;
    let disposed = false;
    let request = 0;
    let lastTime = -1;
    let lastHandAt = 0;
    let lastDetectionAt = 0;

    function dispose() {
      disposed = true;
      cancelAnimationFrame(request);
      stopCameraStream(stream);
      stream = null;
      video.srcObject = null;
      detector?.close();
      detector = undefined;
    }

    function shutdown() {
      if (disposed) return;
      dispose();
      stop();
    }

    function loop() {
      if (disposed || !detector) return;
      try {
        const now = performance.now();
        const idle = now - lastHandAt > 1000;
        if (video.readyState >= 2 && lastTime !== video.currentTime && (!idle || now - lastDetectionAt >= 200)) {
          lastTime = video.currentTime;
          lastDetectionAt = now;
          const result = detector.detectForVideo(video, now);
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
        request = requestAnimationFrame(loop);
      } catch {
        shutdown();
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
      // 手は1つだけ読む(2つ読むと手ごとに計算が増える)。GPU が使えない端末では CPU に切り替える。
      const create = (delegate: 'GPU' | 'CPU') => HandLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath: '/mediapipe/hand_landmarker.task', delegate },
        runningMode: 'VIDEO',
        numHands: 1
      });
      const hand = await create('GPU').catch(() => create('CPU'));
      if (disposed) return hand.close();
      detector = hand;
      // 手の読み取りは内部で 224px 程度に縮めるので、320x240 で足りる。コマ数は増やして反応を速くする。
      const camera = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 30 } },
        audio: false
      });
      if (disposed) return stopCameraStream(camera);
      stream = camera;
      for (const track of camera.getVideoTracks()) track.addEventListener('ended', shutdown, { once: true });
      video.srcObject = camera;
      await video.play();
      if (disposed) return;
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      lastHandAt = performance.now();
      request = requestAnimationFrame(loop);
    }

    void start().catch(shutdown);
    window.addEventListener('pagehide', shutdown);
    return () => {
      window.removeEventListener('pagehide', shutdown);
      dispose();
    };
  // frame と stop は useEffectEvent なので依存配列に入れない。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { videoRef, canvasRef };
}
