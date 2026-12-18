import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';

import { FingerPointerProvider, useFingerInput } from '../../kiosk/finger-pointer/FingerPointer';
import { SelfInspectionFingerInput } from '../SelfInspectionFingerInput';
import { useSelfInspectionHandCamera } from '../useSelfInspectionHandCamera';

const create = vi.hoisted(() => vi.fn());
const close = vi.hoisted(() => vi.fn());
const detectForVideo = vi.hoisted(() => vi.fn());
vi.mock('@mediapipe/tasks-vision', () => ({
  FilesetResolver: { isSimdSupported: async () => true },
  HandLandmarker: { createFromOptions: async (_files: unknown, options: unknown) => { create(options); return { close, detectForVideo }; } }
}));
const getUserMedia = vi.fn();
Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia, enumerateDevices: async () => [{ kind: 'videoinput', deviceId: 'usb' }] } });

function Camera() {
  const { videoRef, canvasRef } = useSelfInspectionHandCamera(vi.fn(), vi.fn(), 'usb');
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
  expect(getUserMedia).toHaveBeenCalledWith({
    video: {
      deviceId: { exact: 'usb' }, width: { ideal: 320, max: 320 }, height: { ideal: 240, max: 240 },
      frameRate: { ideal: 15, max: 15 }
    }, audio: false
  });
  if (pending) unmount();
  await act(async () => { resolve(stream); });
  if (!pending) unmount();
  expect(close).toHaveBeenCalledOnce();
  expect(track.stop).toHaveBeenCalledOnce();
});

it('checks every 200 ms after a second without a hand and adapts to detection cost', async () => {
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
  advance(1659);
  advance(1660);
  advance(1700);
  advance(1859);
  detectForVideo.mockImplementationOnce(() => {
    now.mockReturnValue(2000);
    return { landmarks: [[]] };
  });
  advance(1900, true);
  advance(1940, true);
  advance(2049, true);
  advance(2050, true);
  advance(2115, true);
  advance(2116, true);
  expect(detectForVideo.mock.calls.map(([, time]) => time)).toEqual([500, 1460, 1660, 1900, 2050, 2116]);
  unmount();
});

it('retains the stream and detector across temporary input blocks', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const track = { stop: vi.fn(), addEventListener: vi.fn() };
  getUserMedia.mockResolvedValue({ getTracks: () => [track], getVideoTracks: () => [track] });
  function Enable() {
    const finger = useFingerInput()!;
    return <button onClick={() => finger.setEnabled(true)}>ON</button>;
  }
  const tree = (blocked: boolean, scopeKey = 's:0') => (
    <MemoryRouter><FingerPointerProvider>
      <Enable />
      <SelfInspectionFingerInput scopeKey={scopeKey} onCommit={vi.fn()} blocked={blocked} />
    </FingerPointerProvider></MemoryRouter>
  );
  const view = render(tree(false));
  fireEvent.click(screen.getByText('ON'));
  await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
  view.rerender(tree(true));
  view.rerender(tree(false, 's:1'));
  expect(track.stop).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(create).toHaveBeenCalledOnce();
  view.unmount();
  expect(track.stop).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});

it('retries GPU detection on CPU once and logs the final failure', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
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
  const now = vi.spyOn(performance, 'now').mockReturnValue(100);
  const failure = new Error('read error');
  detectForVideo.mockImplementation(() => { throw failure; });
  await nextFrame(100);
  expect(create.mock.calls.map(([options]) => options.baseOptions.delegate)).toEqual(['GPU', 'CPU']);
  expect(close).toHaveBeenCalledOnce();
  video.currentTime = 0.2;
  now.mockReturnValue(300);
  await nextFrame(300);
  expect(create).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledTimes(2);
  expect(warn).toHaveBeenLastCalledWith(expect.stringContaining('stopped'), failure);
  unmount();
});
