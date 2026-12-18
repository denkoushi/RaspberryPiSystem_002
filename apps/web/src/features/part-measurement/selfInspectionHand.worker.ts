import { HandLandmarker } from '@mediapipe/tasks-vision';

import { readStaticText } from '../../api/staticAsset';

import type { HandLandmarkerResult } from '@mediapipe/tasks-vision';

export type HandCameraInit = {
  files: { wasmLoaderPath: string; wasmBinaryPath: string };
  modelAssetPath: string;
};
export type HandCameraReply = 'ready' | 'failed' | Pick<HandLandmarkerResult, 'landmarks' | 'worldLandmarks'>;

type Frame = { bitmap: ImageBitmap; now: number };
let detector: HandLandmarker;
let retryCpu: (() => Promise<HandLandmarker>) | undefined;

// tasks-vision 0.10.14 の importScripts は module Worker では使えない。ローダーは classic script 前提
// (strict mode の module として読むと custom_dbg が見えず失敗する)なので、間接 eval で大域に読み、
// 生成の都度 MediaPipe に factory を渡す。
async function initialize({ files, modelAssetPath }: HandCameraInit) {
  (0, eval)(await readStaticText(files.wasmLoaderPath));
  const ModuleFactory = (self as unknown as { ModuleFactory: unknown }).ModuleFactory;
  const create = (delegate: 'GPU' | 'CPU') => {
    Object.assign(self, { ModuleFactory });
    return HandLandmarker.createFromOptions({ ...files, wasmLoaderPath: '' }, {
      baseOptions: { modelAssetPath, delegate },
      canvas: new OffscreenCanvas(1, 1),
      runningMode: 'VIDEO',
      numHands: 1
    });
  };
  try {
    detector = await create('GPU');
    retryCpu = () => create('CPU');
  } catch {
    detector = await create('CPU');
  }
}

async function detect({ bitmap, now }: Frame) {
  try {
    try {
      return detector.detectForVideo(bitmap, now);
    } catch (error) {
      if (!retryCpu) throw error;
      detector.close();
      detector = await retryCpu();
      retryCpu = undefined;
      return detector.detectForVideo(bitmap, now);
    }
  } finally {
    bitmap.close();
  }
}

self.onmessage = async ({ data }: MessageEvent<HandCameraInit | Frame>) => {
  try {
    if ('bitmap' in data) {
      const { landmarks, worldLandmarks } = await detect(data);
      self.postMessage({ landmarks, worldLandmarks } satisfies HandCameraReply);
    } else {
      await initialize(data);
      self.postMessage('ready');
    }
  } catch (error) {
    console.warn('[self-inspection finger input] worker failed', error);
    self.postMessage('failed');
  }
};
