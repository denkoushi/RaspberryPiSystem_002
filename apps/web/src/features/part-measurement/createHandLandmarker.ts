import type { HandLandmarker as HandLandmarkerClass } from '@mediapipe/tasks-vision';

export type HandLandmarkerFiles = { wasmLoaderPath: string; wasmBinaryPath: string };

/**
 * 手は1つだけ読む(2つ読むと手ごとに計算が増える)。GPU が使えない端末では CPU に切り替える。
 * `prepare` は生成のたびに呼ばれ、使う canvas を返せる(Worker 側の OffscreenCanvas 用)。
 * 検出中に GPU が失敗したときの作り直しは `retryCpu` で行う(GPU で作れたときだけ返る)。
 * `stopped` が真なら(画面を閉じた後など)、GPU の失敗後に CPU で作り直さず止める。
 */
export async function createHandLandmarker(
  Landmarker: typeof HandLandmarkerClass,
  files: HandLandmarkerFiles,
  modelAssetPath: string,
  prepare?: () => HTMLCanvasElement | OffscreenCanvas | undefined,
  stopped?: () => boolean
): Promise<{ detector: HandLandmarkerClass; retryCpu: (() => Promise<HandLandmarkerClass>) | undefined }> {
  const create = (delegate: 'GPU' | 'CPU') => Landmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath, delegate },
    canvas: prepare?.(),
    runningMode: 'VIDEO',
    numHands: 1
  });
  try {
    const detector = await create('GPU');
    return { detector, retryCpu: () => create('CPU') };
  } catch (error) {
    if (stopped?.()) throw error;
    return { detector: await create('CPU'), retryCpu: undefined };
  }
}
