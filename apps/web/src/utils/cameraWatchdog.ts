/**
 * カメラストリームの常時監視と自動復旧。
 * 'ended'（USB抜け）とフレーム停止（stalled）を検知し、バックオフ付きで再取得する。
 */

export type CameraRecoveryReason = 'ended' | 'stalled' | 'acquire-failed';

export type WatchdogTimers = {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
  now: () => number;
};

export type KeepCameraStreamAliveOptions = {
  acquire: () => Promise<MediaStream>;
  onStream: (stream: MediaStream) => void;
  onRecovering?: (reason: CameraRecoveryReason) => void;
  getFrameCount?: () => number;
  stallMs?: number;
  checkIntervalMs?: number;
  backoffMs?: number[];
  timers?: WatchdogTimers;
};

const DEFAULT_BACKOFF_MS = [1000, 2000, 5000, 10000, 30000];
const HEALTHY_RESET_MS = 30000;

const defaultTimers: WatchdogTimers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
  clearInterval: (h) => globalThis.clearInterval(h as ReturnType<typeof setInterval>),
  now: () => Date.now(),
};

export function keepCameraStreamAlive(options: KeepCameraStreamAliveOptions): { stop(): void } {
  const { acquire, onStream, onRecovering, getFrameCount } = options;
  const stallMs = options.stallMs ?? 3000;
  const checkIntervalMs = options.checkIntervalMs ?? 1000;
  const backoff = options.backoffMs && options.backoffMs.length > 0 ? options.backoffMs : DEFAULT_BACKOFF_MS;
  const timers = options.timers ?? defaultTimers;

  let stopped = false;
  let acquiring = false;
  let stream: MediaStream | null = null;
  let track: MediaStreamTrack | undefined;
  let retryHandle: unknown = null;
  let checkHandle: unknown = null;
  let backoffIndex = 0;
  let streamStartedAt = 0;
  let lastCount = 0;
  let lastAdvanceAt = 0;

  const mediaDevices: MediaDevices | undefined =
    typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;

  const stopStream = (s: MediaStream) => {
    s.getTracks().forEach((t) => t.stop());
  };

  const detach = () => {
    if (checkHandle !== null) {
      timers.clearInterval(checkHandle);
      checkHandle = null;
    }
    if (track) {
      track.removeEventListener('ended', onEnded);
      track = undefined;
    }
    if (stream) {
      stopStream(stream);
      stream = null;
    }
  };

  const clearRetry = () => {
    if (retryHandle !== null) {
      timers.clearTimeout(retryHandle);
      retryHandle = null;
    }
  };

  const scheduleRetry = () => {
    if (stopped || acquiring || retryHandle !== null) return;
    const delay = backoff[Math.min(backoffIndex, backoff.length - 1)];
    backoffIndex += 1;
    retryHandle = timers.setTimeout(() => {
      retryHandle = null;
      void attempt();
    }, delay);
  };

  const recover = (reason: CameraRecoveryReason) => {
    if (stopped) return;
    detach();
    console.warn(`[camera-watchdog] recovering: ${reason}`);
    onRecovering?.(reason);
    scheduleRetry();
  };

  function onEnded() {
    recover('ended');
  }

  const check = () => {
    if (stopped || !stream || !getFrameCount) return;
    const now = timers.now();
    const count = getFrameCount();
    if (count !== lastCount) {
      lastCount = count;
      lastAdvanceAt = now;
      if (now - streamStartedAt >= HEALTHY_RESET_MS) backoffIndex = 0;
    } else if (now - lastAdvanceAt >= stallMs) {
      recover('stalled');
    }
  };

  async function attempt(): Promise<void> {
    if (stopped || acquiring) return;
    acquiring = true;
    let acquired: MediaStream;
    try {
      acquired = await acquire();
    } catch {
      acquiring = false;
      if (stopped) return;
      console.warn('[camera-watchdog] recovering: acquire-failed');
      onRecovering?.('acquire-failed');
      scheduleRetry();
      return;
    }
    acquiring = false;
    if (stopped) {
      stopStream(acquired);
      return;
    }
    stream = acquired;
    track = acquired.getVideoTracks()[0];
    track?.addEventListener('ended', onEnded);
    streamStartedAt = timers.now();
    onStream(acquired);
    if (getFrameCount) {
      lastCount = getFrameCount();
      lastAdvanceAt = streamStartedAt;
      checkHandle = timers.setInterval(check, checkIntervalMs);
    } else {
      backoffIndex = 0;
    }
  }

  const onDeviceChange = () => {
    // バックオフ待ちの間だけ即時再試行する
    if (stopped || acquiring || retryHandle === null) return;
    clearRetry();
    void attempt();
  };
  mediaDevices?.addEventListener?.('devicechange', onDeviceChange);

  void attempt();

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      clearRetry();
      detach();
      mediaDevices?.removeEventListener?.('devicechange', onDeviceChange);
    },
  };
}
