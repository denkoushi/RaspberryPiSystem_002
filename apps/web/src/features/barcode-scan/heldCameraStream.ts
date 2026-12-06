import { stopCameraStream } from '../../utils/camera';

/**
 * 読み取りを閉じたあとも背面カメラを少しの間開いたままにし、次の読み取りで使い回す。
 * Android の背面カメラは開くだけで約1.9秒かかるが、開いたままの映像の付け直しは0.1秒以下。
 * 条件(解像度)が違うと付け直しでも作り直しになるため、同じ条件のときだけ使い回す。
 */
/** 票を続けて読む画面で、次の読み取りまでカメラを開いておく時間 */
export const SCAN_CAMERA_HOLD_MS = 20_000;

type HeldStream = { key: string; stream: MediaStream; timer: ReturnType<typeof setTimeout> };

let held: HeldStream | null = null;
let listening = false;

const isLive = (stream: MediaStream) => {
  const tracks = stream.getVideoTracks();
  return tracks.length > 0 && tracks.every(track => track.readyState === 'live' && !track.muted);
};

export function stopHeldCameraStream(): void {
  const current = held;
  held = null;
  if (!current) return;
  clearTimeout(current.timer);
  stopCameraStream(current.stream);
}

const listen = () => {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') stopHeldCameraStream(); });
  window.addEventListener('pagehide', stopHeldCameraStream);
};

export async function openHeldCameraStream(constraints: MediaStreamConstraints): Promise<{ stream: MediaStream; reused: boolean }> {
  const key = JSON.stringify(constraints);
  const current = held;
  if (current && current.key === key && isLive(current.stream)) {
    held = null;
    clearTimeout(current.timer);
    return { stream: current.stream, reused: true };
  }
  stopHeldCameraStream();
  return { stream: await navigator.mediaDevices.getUserMedia(constraints), reused: false };
}

export function releaseHeldCameraStream(stream: MediaStream, constraints: MediaStreamConstraints, holdMs: number): void {
  if (held?.stream !== stream) stopHeldCameraStream();
  else clearTimeout(held.timer);
  if (!isLive(stream) || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) {
    held = null;
    stopCameraStream(stream);
    return;
  }
  listen();
  held = { key: JSON.stringify(constraints), stream, timer: setTimeout(stopHeldCameraStream, holdMs) };
}
