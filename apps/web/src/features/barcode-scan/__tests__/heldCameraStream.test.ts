import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openHeldCameraStream, releaseHeldCameraStream, stopHeldCameraStream } from '../heldCameraStream';

const makeStream = () => {
  const track = { readyState: 'live', muted: false, stop: vi.fn(() => { track.readyState = 'ended'; }) };
  return { stream: { getVideoTracks: () => [track], getTracks: () => [track] } as unknown as MediaStream, track };
};

const scan: MediaStreamConstraints = { audio: false, video: { facingMode: 'environment', width: { ideal: 1280 } } };
const other: MediaStreamConstraints = { audio: false, video: { facingMode: 'environment', width: { ideal: 640 } } };

describe('heldCameraStream', () => {
  const getUserMedia = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers();
    getUserMedia.mockReset();
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
  });
  afterEach(() => {
    stopHeldCameraStream();
    vi.useRealTimers();
  });

  it('同じ条件なら閉じたあとのカメラを開き直さずに使う', async () => {
    const first = makeStream();
    getUserMedia.mockResolvedValueOnce(first.stream);
    const opened = await openHeldCameraStream(scan);
    expect(opened.reused).toBe(false);
    releaseHeldCameraStream(opened.stream, scan, 20_000);
    expect(await openHeldCameraStream(scan)).toEqual({ stream: first.stream, reused: true });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(first.track.stop).not.toHaveBeenCalled();
  });

  it('条件が違えば止めて開き直す', async () => {
    const first = makeStream();
    const second = makeStream();
    getUserMedia.mockResolvedValueOnce(first.stream).mockResolvedValueOnce(second.stream);
    releaseHeldCameraStream((await openHeldCameraStream(scan)).stream, scan, 20_000);
    expect((await openHeldCameraStream(other)).stream).toBe(second.stream);
    expect(first.track.stop).toHaveBeenCalled();
  });

  it('時間が過ぎたら止め、次は開き直す', async () => {
    const first = makeStream();
    const second = makeStream();
    getUserMedia.mockResolvedValueOnce(first.stream).mockResolvedValueOnce(second.stream);
    releaseHeldCameraStream((await openHeldCameraStream(scan)).stream, scan, 20_000);
    vi.advanceTimersByTime(20_000);
    expect(first.track.stop).toHaveBeenCalled();
    expect((await openHeldCameraStream(scan)).stream).toBe(second.stream);
  });

  it('映像が止まっている(muted)カメラは使い回さない', async () => {
    const first = makeStream();
    const second = makeStream();
    getUserMedia.mockResolvedValueOnce(first.stream).mockResolvedValueOnce(second.stream);
    releaseHeldCameraStream((await openHeldCameraStream(scan)).stream, scan, 20_000);
    first.track.muted = true;
    expect(await openHeldCameraStream(scan)).toEqual({ stream: second.stream, reused: false });
    expect(first.track.stop).toHaveBeenCalled();
  });

  it('画面が隠れたら止める', async () => {
    const first = makeStream();
    getUserMedia.mockResolvedValueOnce(first.stream);
    releaseHeldCameraStream((await openHeldCameraStream(scan)).stream, scan, 20_000);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    expect(first.track.stop).toHaveBeenCalled();
  });
});
