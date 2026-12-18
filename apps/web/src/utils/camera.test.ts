import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getCameraStream } from './camera';

describe('getCameraStream retry', () => {
  const getUserMedia = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    getUserMedia.mockReset();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('retries once after 1000ms on NotReadableError', async () => {
    const stream = {} as MediaStream;
    getUserMedia
      .mockRejectedValueOnce(new DOMException('busy', 'NotReadableError'))
      .mockResolvedValueOnce(stream);
    const p = getCameraStream();
    await vi.advanceTimersByTimeAsync(999);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(p).resolves.toBe(stream);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  it('throws the formatted error if the retry also fails', async () => {
    getUserMedia.mockRejectedValue(new DOMException('busy', 'AbortError'));
    const p = getCameraStream();
    const assertion = expect(p).rejects.toThrow('カメラへのアクセスに失敗しました');
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  it('does not retry on NotAllowedError', async () => {
    getUserMedia.mockRejectedValue(new DOMException('denied', 'NotAllowedError'));
    await expect(getCameraStream()).rejects.toThrow('カメラへのアクセスに失敗しました');
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });
});
