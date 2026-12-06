import { stopCameraStream } from '../../utils/camera';

/**
 * 読み取りを閉じたあとも背面カメラを少しの間開いたままにし、次の読み取りで使い回す。
 * Android の背面カメラは開くだけで約1.9秒かかるが、開いたままの映像の付け直しは0.1秒以下。
 * 条件(解像度)が違うと付け直しでも作り直しになるため、同じ条件のときだけ使い回す。
 */
/** 票を続けて読む画面で、次の読み取りまでカメラを開いておく時間 */
export const SCAN_CAMERA_HOLD_MS = 20_000;

type HeldStream = { key: string; stream: MediaStream; timer: ReturnType<typeof setTimeout> | null };

let held: HeldStream | null = null;
let listening = false;
/** 棚卸の中など、画面を離れるまでカメラを開いておく間の条件(印が無ければ null) */
let pinned: (() => MediaStreamConstraints) | null = null;
let pending: { key: string; done: Promise<void> } | null = null;
/** 読み取りや写真に渡して使用中のカメラ。使用中に先開きして二重に開かないため */
let lent: MediaStream | null = null;

const isLive = (stream: MediaStream) => {
  const tracks = stream.getVideoTracks();
  return tracks.length > 0 && tracks.every(track => track.readyState === 'live' && !track.muted);
};

const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

export function stopHeldCameraStream(): void {
  const current = held;
  held = null;
  if (!current) return;
  if (current.timer) clearTimeout(current.timer);
  stopCameraStream(current.stream);
}

const listen = () => {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  document.addEventListener('visibilitychange', () => {
    if (isHidden()) stopHeldCameraStream();
    else if (pinned) preopenHeldCameraStream(pinned);
  });
  window.addEventListener('pagehide', stopHeldCameraStream);
};

/** 棚卸の間は閉じた読み取りのあとも止めず、先に開いたカメラを待たせておく。何度呼んでもよい */
export function preopenHeldCameraStream(makeConstraints: () => MediaStreamConstraints): void {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return;
  pinned = makeConstraints;
  const constraints = makeConstraints();
  listen();
  if (lent && isLive(lent)) return;
  const key = JSON.stringify(constraints);
  if (held && held.key === key && isLive(held.stream)) {
    if (held.timer) clearTimeout(held.timer);
    held.timer = null;
    return;
  }
  if (pending?.key === key) return;
  stopHeldCameraStream();
  const entry: { key: string; done: Promise<void> } = { key, done: Promise.resolve() };
  entry.done = navigator.mediaDevices.getUserMedia(constraints).then(stream => {
    if (pending === entry) pending = null;
    if (pinned === null || isHidden() || pending !== null) {
      stopCameraStream(stream);
      return;
    }
    stopHeldCameraStream();
    held = { key, stream, timer: null };
  }, () => {
    if (pending === entry) pending = null;
  });
  pending = entry;
}

/** 棚卸を離れたら、持っているカメラを holdMs 後に止める。何度呼んでもよい */
export function unpinHeldCameraStream(holdMs: number): void {
  pinned = null;
  if (!held) return;
  if (held.timer) clearTimeout(held.timer);
  held.timer = setTimeout(stopHeldCameraStream, holdMs);
}

export async function openHeldCameraStream(constraints: MediaStreamConstraints): Promise<{ stream: MediaStream; reused: boolean }> {
  if (pending) await pending.done;
  const key = JSON.stringify(constraints);
  const current = held;
  if (current && current.key === key && isLive(current.stream)) {
    held = null;
    if (current.timer) clearTimeout(current.timer);
    lent = current.stream;
    return { stream: current.stream, reused: true };
  }
  stopHeldCameraStream();
  const stream = await navigator.mediaDevices.getUserMedia(constraints);
  lent = stream;
  return { stream, reused: false };
}

export function releaseHeldCameraStream(stream: MediaStream, constraints: MediaStreamConstraints, holdMs: number): void {
  if (lent === stream) lent = null;
  if (held?.stream !== stream) stopHeldCameraStream();
  else if (held.timer) clearTimeout(held.timer);
  if (!isLive(stream) || isHidden()) {
    held = null;
    stopCameraStream(stream);
    return;
  }
  listen();
  held = { key: JSON.stringify(constraints), stream, timer: pinned ? null : setTimeout(stopHeldCameraStream, holdMs) };
}
