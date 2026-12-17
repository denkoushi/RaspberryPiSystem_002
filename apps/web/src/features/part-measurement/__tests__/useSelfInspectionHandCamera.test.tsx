import { act, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { useSelfInspectionHandCamera } from '../useSelfInspectionHandCamera';

const close = vi.hoisted(() => vi.fn());
const detectForVideo = vi.hoisted(() => vi.fn());
vi.mock('@mediapipe/tasks-vision', () => ({
  FilesetResolver: { isSimdSupported: async () => true },
  HandLandmarker: { createFromOptions: async () => ({ close, detectForVideo }) }
}));
const getUserMedia = vi.fn();
Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });

function Camera() {
  const { videoRef, canvasRef } = useSelfInspectionHandCamera(vi.fn(), vi.fn());
  return <><video ref={videoRef} /><canvas ref={canvasRef} /></>;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it.each([true, false])('releases tracks and detector on unmount (acquisition pending: %s)', async (pending) => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const track = { stop: vi.fn(), addEventListener: vi.fn() };
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream;
  let resolve!: (camera: MediaStream) => void;
  getUserMedia.mockReturnValue(new Promise((done) => { resolve = done; }));
  const { unmount } = render(<Camera />);
  await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
  if (pending) unmount();
  await act(async () => { resolve(stream); });
  if (!pending) unmount();
  expect(close).toHaveBeenCalledOnce();
  expect(track.stop).toHaveBeenCalledOnce();
});

it('checks every 200 ms after a second without a hand and resumes every frame on detection', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  getUserMedia.mockResolvedValue({ getTracks: () => [], getVideoTracks: () => [] });
  let nextFrame!: FrameRequestCallback;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    nextFrame = callback;
    return 1;
  });
  const { container, unmount } = render(<Camera />);
  await vi.waitFor(() => expect(nextFrame).toBeDefined());
  const video = container.querySelector('video')!;
  Object.defineProperty(video, 'readyState', { value: 2 });
  const now = vi.spyOn(performance, 'now');
  function advance(ms: number, hand = false) {
    now.mockReturnValue(ms);
    video.currentTime = ms / 1000;
    detectForVideo.mockReturnValue({ landmarks: hand ? [[]] : [] });
    nextFrame(ms);
  }

  advance(500, true);
  advance(1460);
  advance(1500);
  advance(1540);
  advance(1699);
  advance(1700);
  advance(1899);
  advance(1900, true);
  advance(1940, true);
  expect(detectForVideo.mock.calls.map(([, time]) => time)).toEqual([500, 1460, 1500, 1700, 1900, 1940]);
  unmount();
});
