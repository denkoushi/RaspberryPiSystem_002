import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { keepCameraStreamAlive } from './cameraWatchdog';

class FakeTrack {
  stopped = false;
  private listeners = new Set<() => void>();
  addEventListener(type: string, fn: () => void) {
    if (type === 'ended') this.listeners.add(fn);
  }
  removeEventListener(type: string, fn: () => void) {
    if (type === 'ended') this.listeners.delete(fn);
  }
  stop() {
    this.stopped = true;
  }
  fireEnded() {
    [...this.listeners].forEach((fn) => fn());
  }
  get listenerCount() {
    return this.listeners.size;
  }
}

function makeStream() {
  const track = new FakeTrack();
  const stream = {
    getTracks: () => [track],
    getVideoTracks: () => [track],
  } as unknown as MediaStream;
  return { stream, track };
}

type Deferred = { resolve: (s: MediaStream) => void; reject: (e: unknown) => void };

describe('keepCameraStreamAlive', () => {
  let deviceListeners: Set<() => void>;
  let addSpy: ReturnType<typeof vi.fn>;
  let removeSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    deviceListeners = new Set();
    addSpy = vi.fn((_t: string, fn: () => void) => deviceListeners.add(fn));
    removeSpy = vi.fn((_t: string, fn: () => void) => deviceListeners.delete(fn));
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { addEventListener: addSpy, removeEventListener: removeSpy },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const flush = () => vi.advanceTimersByTimeAsync(0);

  it('acquires and calls onStream first', async () => {
    const { stream } = makeStream();
    const onStream = vi.fn();
    keepCameraStreamAlive({ acquire: async () => stream, onStream });
    await flush();
    expect(onStream).toHaveBeenCalledWith(stream);
  });

  it('re-acquires 1000ms after ended and stops old tracks', async () => {
    const a = makeStream();
    const b = makeStream();
    const queue = [a, b];
    const acquire = vi.fn(async () => queue.shift()!.stream);
    const onStream = vi.fn();
    const onRecovering = vi.fn();
    keepCameraStreamAlive({ acquire, onStream, onRecovering });
    await flush();
    a.track.fireEnded();
    expect(a.track.stopped).toBe(true);
    expect(onRecovering).toHaveBeenCalledWith('ended');
    await vi.advanceTimersByTimeAsync(999);
    expect(acquire).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(acquire).toHaveBeenCalledTimes(2);
    expect(onStream).toHaveBeenLastCalledWith(b.stream);
  });

  it('detects stalled frames', async () => {
    const a = makeStream();
    const b = makeStream();
    const queue = [a, b];
    const acquire = vi.fn(async () => queue.shift()!.stream);
    const onRecovering = vi.fn();
    let frames = 0;
    keepCameraStreamAlive({
      acquire,
      onStream: () => {},
      onRecovering,
      getFrameCount: () => frames,
      stallMs: 3000,
      checkIntervalMs: 1000,
    });
    await flush();
    frames = 1;
    await vi.advanceTimersByTimeAsync(1000);
    expect(onRecovering).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000);
    expect(onRecovering).toHaveBeenCalledWith('stalled');
    expect(a.track.stopped).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(acquire).toHaveBeenCalledTimes(2);
  });

  it('progresses backoff on failures and caps at the last value', async () => {
    const acquire = vi.fn(async () => {
      throw new Error('fail');
    });
    const onRecovering = vi.fn();
    keepCameraStreamAlive({ acquire, onStream: () => {}, onRecovering, backoffMs: [100, 200, 500] });
    await flush();
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(onRecovering).toHaveBeenCalledWith('acquire-failed');
    await vi.advanceTimersByTimeAsync(100);
    expect(acquire).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(199);
    expect(acquire).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(acquire).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(500);
    expect(acquire).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(500);
    expect(acquire).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(499);
    expect(acquire).toHaveBeenCalledTimes(5);
  });

  it('resets backoff after a successful acquire when getFrameCount is absent', async () => {
    const fail = new Error('fail');
    const first = makeStream();
    const results: Array<MediaStream | Error> = [fail, first.stream, fail];
    const acquire = vi.fn(async () => {
      const r = results.shift()!;
      if (r instanceof Error) throw r;
      return r;
    });
    keepCameraStreamAlive({ acquire, onStream: () => {}, backoffMs: [100, 200, 500] });
    await flush();
    await vi.advanceTimersByTimeAsync(100);
    expect(acquire).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30000);
    first.track.fireEnded();
    await vi.advanceTimersByTimeAsync(100);
    expect(acquire).toHaveBeenCalledTimes(3);
  });

  it('does not reset backoff on acquire alone when getFrameCount is absent', async () => {
    const first = makeStream();
    const results: Array<MediaStream | Error> = [new Error('fail'), first.stream, new Error('fail')];
    const acquire = vi.fn(async () => {
      const r = results.shift()!;
      if (r instanceof Error) throw r;
      return r;
    });
    keepCameraStreamAlive({ acquire, onStream: () => {}, backoffMs: [100, 200, 500] });
    await flush();
    await vi.advanceTimersByTimeAsync(100);
    first.track.fireEnded();
    await vi.advanceTimersByTimeAsync(100);
    expect(acquire).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(100);
    expect(acquire).toHaveBeenCalledTimes(3);
  });

  it('does not judge stalled during startup grace until first advance or grace elapsed', async () => {
    const a = makeStream();
    const onRecovering = vi.fn();
    keepCameraStreamAlive({
      acquire: async () => a.stream,
      onStream: () => {},
      onRecovering,
      getFrameCount: () => 0,
      stallMs: 3000,
      startupGraceMs: 10000,
    });
    await flush();
    await vi.advanceTimersByTimeAsync(9000);
    expect(onRecovering).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(onRecovering).toHaveBeenCalledWith('stalled');
  });

  it('skips stall judging while hidden and restarts the clock when visible', async () => {
    const a = makeStream();
    const onRecovering = vi.fn();
    let frames = 0;
    let visibility: DocumentVisibilityState = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    keepCameraStreamAlive({
      acquire: async () => a.stream,
      onStream: () => {},
      onRecovering,
      getFrameCount: () => frames,
      stallMs: 3000,
    });
    await flush();
    frames = 1;
    await vi.advanceTimersByTimeAsync(1000);
    visibility = 'hidden';
    await vi.advanceTimersByTimeAsync(10000);
    expect(onRecovering).not.toHaveBeenCalled();
    visibility = 'visible';
    await vi.advanceTimersByTimeAsync(2000);
    expect(onRecovering).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(onRecovering).toHaveBeenCalledWith('stalled');
  });

  it('treats a hung acquire as acquire-failed and discards the late stream', async () => {
    const late = makeStream();
    const resolvers: Array<(s: MediaStream) => void> = [];
    const acquire = vi.fn(() => new Promise<MediaStream>((resolve) => resolvers.push(resolve)));
    const onStream = vi.fn();
    const onRecovering = vi.fn();
    keepCameraStreamAlive({ acquire, onStream, onRecovering, acquireTimeoutMs: 15000, backoffMs: [1000] });
    await flush();
    await vi.advanceTimersByTimeAsync(15000);
    expect(onRecovering).toHaveBeenCalledWith('acquire-failed');
    resolvers[0](late.stream);
    await flush();
    expect(late.track.stopped).toBe(true);
    expect(onStream).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(acquire).toHaveBeenCalledTimes(2);
  });

  it('recovers when onStream throws, and does not leak when stop() is called inside onStream', async () => {
    const a = makeStream();
    const b = makeStream();
    const onRecovering = vi.fn();
    keepCameraStreamAlive({
      acquire: async () => a.stream,
      onStream: () => {
        throw new Error('boom');
      },
      onRecovering,
    });
    await flush();
    expect(onRecovering).toHaveBeenCalledWith('acquire-failed');
    expect(a.track.stopped).toBe(true);

    let stopNow = false;
    const setInterval = vi.fn();
    const w: { stop(): void } = keepCameraStreamAlive({
      acquire: async () => b.stream,
      onStream: () => {
        if (stopNow) w.stop();
      },
      getFrameCount: () => 0,
      timers: {
        setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
        clearTimeout: (h) => globalThis.clearTimeout(h as number),
        setInterval,
        clearInterval: () => {},
        now: () => Date.now(),
      },
    });
    stopNow = true;
    await flush();
    expect(b.track.stopped).toBe(true);
    expect(setInterval).not.toHaveBeenCalled();
  });

  it('stop() during a pending acquire stops the late stream without onStream', async () => {
    const late = makeStream();
    let d!: Deferred;
    const acquire = vi.fn(
      () => new Promise<MediaStream>((resolve, reject) => (d = { resolve, reject }))
    );
    const onStream = vi.fn();
    const w = keepCameraStreamAlive({ acquire, onStream });
    w.stop();
    d.resolve(late.stream);
    await flush();
    expect(late.track.stopped).toBe(true);
    expect(onStream).not.toHaveBeenCalled();
  });

  it('stop() is idempotent, stops tracks and removes the devicechange listener', async () => {
    const a = makeStream();
    const w = keepCameraStreamAlive({ acquire: async () => a.stream, onStream: () => {} });
    await flush();
    expect(deviceListeners.size).toBe(1);
    w.stop();
    w.stop();
    expect(a.track.stopped).toBe(true);
    expect(a.track.listenerCount).toBe(0);
    expect(removeSpy).toHaveBeenCalledTimes(1);
    expect(deviceListeners.size).toBe(0);
  });

  it('devicechange triggers an immediate retry while waiting in backoff (single-flight)', async () => {
    const b = makeStream();
    const results: Array<MediaStream | Error> = [new Error('fail'), b.stream];
    const acquire = vi.fn(async () => {
      const r = results.shift()!;
      if (r instanceof Error) throw r;
      return r;
    });
    const onStream = vi.fn();
    keepCameraStreamAlive({ acquire, onStream, backoffMs: [10000] });
    await flush();
    expect(acquire).toHaveBeenCalledTimes(1);
    deviceListeners.forEach((fn) => fn());
    deviceListeners.forEach((fn) => fn());
    await flush();
    expect(acquire).toHaveBeenCalledTimes(2);
    expect(onStream).toHaveBeenCalledWith(b.stream);
  });
});
