import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openHeldCameraStream, preopenHeldCameraStream, releaseHeldCameraStream, stopHeldCameraStream, unpinHeldCameraStream } from '../heldCameraStream';

const opened: Array<{ stop: () => void }> = [];
const makeStream = () => {
  const track = { readyState: 'live', muted: false, stop: vi.fn(() => { track.readyState = 'ended'; }) };
  opened.push(track);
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
    unpinHeldCameraStream(0);
    stopHeldCameraStream();
    opened.splice(0).forEach(track => track.stop());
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

  it('先に開いたカメラを読み取りが使い回す', async () => {
    const first = makeStream();
    getUserMedia.mockResolvedValueOnce(first.stream);
    preopenHeldCameraStream(() => scan);
    expect(await openHeldCameraStream(scan)).toEqual({ stream: first.stream, reused: true });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it('開いている最中に open されても getUserMedia は1回', async () => {
    const first = makeStream();
    let resolve!: (stream: MediaStream) => void;
    getUserMedia.mockReturnValueOnce(new Promise<MediaStream>(r => { resolve = r; }));
    preopenHeldCameraStream(() => scan);
    preopenHeldCameraStream(() => scan);
    const opening = openHeldCameraStream(scan);
    resolve(first.stream);
    expect(await opening).toEqual({ stream: first.stream, reused: true });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it('印が立っている間は release から20秒たっても止めず、unpin で20秒後に止める', async () => {
    const first = makeStream();
    getUserMedia.mockResolvedValueOnce(first.stream);
    preopenHeldCameraStream(() => scan);
    const opened = await openHeldCameraStream(scan);
    releaseHeldCameraStream(opened.stream, scan, 20_000);
    vi.advanceTimersByTime(30_000);
    expect(first.track.stop).not.toHaveBeenCalled();
    unpinHeldCameraStream(20_000);
    vi.advanceTimersByTime(19_999);
    expect(first.track.stop).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(first.track.stop).toHaveBeenCalled();
  });

  it('開いている最中に unpin したら開き終わりで止める', async () => {
    const first = makeStream();
    let resolve!: (stream: MediaStream) => void;
    getUserMedia.mockReturnValueOnce(new Promise<MediaStream>(r => { resolve = r; }));
    preopenHeldCameraStream(() => scan);
    unpinHeldCameraStream(20_000);
    resolve(first.stream);
    await vi.advanceTimersByTimeAsync(0);
    expect(first.track.stop).toHaveBeenCalled();
  });

  it('印が立ったまま hidden から visible に戻るともう一度開く', async () => {
    const first = makeStream();
    const second = makeStream();
    getUserMedia.mockResolvedValueOnce(first.stream).mockResolvedValueOnce(second.stream);
    preopenHeldCameraStream(() => scan);
    await vi.advanceTimersByTimeAsync(0);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(first.track.stop).toHaveBeenCalled();
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(await openHeldCameraStream(scan)).toEqual({ stream: second.stream, reused: true });
  });

  it('読み取りや写真でカメラを使っている間は、先開きで2本目を開かない', async () => {
    const first = makeStream();
    getUserMedia.mockResolvedValueOnce(first.stream);
    const using = await openHeldCameraStream(scan);
    preopenHeldCameraStream(() => scan);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    releaseHeldCameraStream(using.stream, scan, 20_000);
    vi.advanceTimersByTime(20_000);
    expect(first.track.stop).not.toHaveBeenCalled();
  });
});
