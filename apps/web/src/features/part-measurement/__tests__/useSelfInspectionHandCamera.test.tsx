import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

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

const onFrame = vi.fn();
function Camera({ deviceId = 'usb' }: { deviceId?: string }) {
  const { videoRef, canvasRef } = useSelfInspectionHandCamera(onFrame, vi.fn(), deviceId);
  return <><video ref={videoRef} /><canvas ref={canvasRef} /></>;
}

function mockCamera() {
  const track = { stop: vi.fn(), addEventListener: vi.fn() };
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream;
  return { track, stream };
}

beforeEach(() => {
  vi.stubGlobal('WebSocket', undefined);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function mockAgent() {
  const ws = {
    onmessage: null as ((event: { data: string | Blob }) => void) | null,
    onclose: null as (() => void) | null,
    close: vi.fn()
  };
  const connect = vi.fn(function () { return ws; });
  vi.stubGlobal('WebSocket', connect);
  const send = (data: string | Blob) => ws.onmessage?.({ data });
  return { ws, connect, send };
}

it.each(['timeout', 'disconnect'])('starts browser detection once on agent %s', async (reason) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { ws, connect, send } = mockAgent();
  getUserMedia.mockResolvedValue(mockCamera().stream);
  const view = render(<Camera />);
  expect(connect).toHaveBeenCalledWith('ws://localhost:7074/stream');
  send(JSON.stringify({ type: 'status' }));
  await vi.advanceTimersByTimeAsync(1499);
  expect(getUserMedia).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
  if (reason === 'disconnect') {
    send(JSON.stringify({ type: 'hand', width: 320, height: 240, landmarks: [], worldLandmarks: [] }));
    await vi.advanceTimersByTimeAsync(1500);
    expect(onFrame).toHaveBeenCalledWith(expect.objectContaining({ landmarks: [], worldLandmarks: [] }));
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    ws.onclose!();
  } else {
    await vi.advanceTimersByTimeAsync(1);
  }
  expect(ws.close).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
  await vi.advanceTimersByTimeAsync(3000);
  expect(create).toHaveBeenCalledOnce();
  expect(connect).toHaveBeenCalledOnce();
  view.unmount();
});

it('converts agent coordinates and releases each JPEG and the socket without starting browser detection', () => {
  const { ws, send } = mockAgent();
  const revoke = vi.fn();
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn().mockReturnValueOnce('blob:first').mockReturnValueOnce('blob:second');
    static revokeObjectURL = revoke;
  });
  const view = render(<Camera />);
  const video = view.container.querySelector('video')!;
  const points = Array(21).fill([0.2, 0.3, -0.1]);
  const world = Array(21).fill([0.01, 0.02, -0.03]);
  const packet = JSON.stringify({ type: 'hand', width: 320, height: 240, landmarks: points, worldLandmarks: world });
  send(packet);
  const result = onFrame.mock.calls[0][0];
  expect(result.landmarks[0][8]).toMatchObject({ x: 0.2, y: 0.3, z: -0.1 });
  expect(result.worldLandmarks[0][8]).toMatchObject({ x: 0.01, y: 0.02, z: -0.03 });
  expect(result.heightOverWidth).toBe(0.75);
  send(new Blob());
  expect(video.poster).toBe('blob:first');
  send(packet);
  send(new Blob());
  expect(video.poster).toBe('blob:second');
  expect(revoke).toHaveBeenCalledWith('blob:first');
  view.unmount();
  expect(revoke).toHaveBeenCalledWith('blob:second');
  expect(ws.close).toHaveBeenCalledOnce();
  expect(getUserMedia).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});

it.each(['pagehide', 'ended', 'deviceId'])('transfers one bitmap at a time and closes a late capture on %s', async (reason) => {
  const track = Object.assign(new EventTarget(), { stop: vi.fn() });
  getUserMedia.mockResolvedValue({ getTracks: () => [track], getVideoTracks: () => [track] });
  const postMessage = vi.fn();
  const terminate = vi.fn();
  let reply!: (data: unknown) => void;
  vi.stubGlobal('Worker', class {
    postMessage = postMessage;
    terminate = terminate;
    onmessage!: (event: { data: unknown }) => void;
    constructor() { reply = (data) => this.onmessage({ data }); }
  });
  vi.stubGlobal('OffscreenCanvas', class {});
  const first = { close: vi.fn() };
  const late = { close: vi.fn() };
  let resolve!: (bitmap: typeof late) => void;
  const capture = vi.fn().mockResolvedValueOnce(first)
    .mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  vi.stubGlobal('createImageBitmap', capture);
  const view = render(<Camera />);
  await vi.waitFor(() => expect(postMessage).toHaveBeenCalledOnce());
  expect(postMessage.mock.calls[0][0]).toMatchObject({
    files: { wasmLoaderPath: expect.any(String), wasmBinaryPath: expect.any(String) },
    modelAssetPath: '/mediapipe/hand_landmarker.task'
  });
  const video = view.container.querySelector('video')!;
  Object.defineProperty(video, 'readyState', { value: 2 });
  const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
  await act(async () => reply('ready'));
  expect(postMessage).toHaveBeenLastCalledWith({ bitmap: first, now: 1000 }, [first]);
  video.currentTime = 0.13;
  now.mockReturnValue(1130);
  expect(capture).toHaveBeenCalledOnce();
  const result = { landmarks: [[]], worldLandmarks: [[]] };
  reply(result);
  expect(onFrame).toHaveBeenCalledWith(expect.objectContaining(result));
  expect(capture).toHaveBeenCalledTimes(2);
  expect(create).not.toHaveBeenCalled();

  if (reason === 'deviceId') view.rerender(<Camera deviceId="other" />);
  else if (reason === 'ended') track.dispatchEvent(new Event('ended'));
  else window.dispatchEvent(new Event('pagehide'));
  expect(terminate).toHaveBeenCalledOnce();
  expect(track.stop).toHaveBeenCalledOnce();
  await act(async () => resolve(late));
  expect(late.close).toHaveBeenCalledOnce();
  view.unmount();
  // カメラを替えたときは新しい Worker が初期化を送るので、遅れた画像を送っていないことだけを見る。
  expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ bitmap: late }), expect.anything());
});

it.each([true, false])('releases tracks and detector on unmount (acquisition pending: %s)', async (pending) => {
  const { track, stream } = mockCamera();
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
  const { track, stream } = mockCamera();
  getUserMedia.mockResolvedValue(stream);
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

it('falls back to the main thread when the worker never answers its initialization', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    getUserMedia.mockResolvedValue(mockCamera().stream);
    const terminate = vi.fn();
    vi.stubGlobal('Worker', class {
      postMessage = vi.fn();
      terminate = terminate;
    });
    vi.stubGlobal('OffscreenCanvas', class {});
    vi.stubGlobal('createImageBitmap', vi.fn());
    const { unmount } = render(<Camera />);
    await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(14_000);
    expect(terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(terminate).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
    unmount();
  } finally {
    vi.useRealTimers();
  }
});
