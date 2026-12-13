import { EventEmitter } from 'node:events';

import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';

import { FrameSourceError, HttpJpegFrameSource, normalizeFrame, RtspFrameSource } from '../frame-source.js';
import type { SpawnedProcess } from '../frame-source.js';

function fakeProcess(script: (p: { out: EventEmitter; proc: EventEmitter }) => void) {
  const out = new EventEmitter();
  const proc = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: ReturnType<typeof vi.fn> };
  proc.stdout = out;
  proc.stderr = new EventEmitter();
  proc.kill = vi.fn();
  setImmediate(() => script({ out, proc }));
  return proc as unknown as SpawnedProcess & { kill: ReturnType<typeof vi.fn> };
}
const codeOf = async (promise: Promise<unknown>) => {
  try { await promise; } catch (error) { return error instanceof FrameSourceError ? error.code : 'other'; }
  return 'none';
};

describe('RtspFrameSource', () => {
  it('returns the bytes ffmpeg writes', async () => {
    const source = new RtspFrameSource('rtsp://secret/stream', () => fakeProcess(({ out, proc }) => {
      out.emit('data', Buffer.from([0xff, 0xd8])); out.emit('data', Buffer.from([0xff])); proc.emit('close', 0);
    }));
    expect(await source.grab()).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  });
  it('maps failures to short codes without the address', async () => {
    const failing = new RtspFrameSource('rtsp://secret/stream', () => fakeProcess(({ proc }) => proc.emit('close', 1)));
    expect(await codeOf(failing.grab())).toBe('connect_failed');
    const empty = new RtspFrameSource('rtsp://secret/stream', () => fakeProcess(({ proc }) => proc.emit('close', 0)));
    expect(await codeOf(empty.grab())).toBe('no_frame');
    const missing = new RtspFrameSource('rtsp://secret/stream', () => fakeProcess(({ proc }) => proc.emit('error', new Error('spawn rtsp://secret ENOENT'))));
    const error = await missing.grab().catch((e: Error) => e);
    expect((error as Error).message).toBe('connect_failed');
  });
  it('kills the process on timeout', async () => {
    const proc = fakeProcess(() => { /* never finishes */ });
    const source = new RtspFrameSource('rtsp://secret/stream', () => proc, 20);
    expect(await codeOf(source.grab())).toBe('timeout');
    expect(proc.kill).toHaveBeenCalled();
  });
});

describe('HttpJpegFrameSource', () => {
  it('accepts JPEG bytes and rejects other content', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(Buffer.from([0xff, 0xd8, 0xff, 1]), { status: 200 }))
      .mockResolvedValueOnce(new Response('<html>', { status: 200 }))
      .mockResolvedValueOnce(new Response('x', { status: 500 }));
    vi.stubGlobal('fetch', fetchMock);
    const source = new HttpJpegFrameSource('http://cam.invalid/a.jpg');
    expect((await source.grab()).length).toBe(4);
    expect(await codeOf(source.grab())).toBe('no_frame');
    expect(await codeOf(source.grab())).toBe('connect_failed');
    vi.unstubAllGlobals();
  });
  it('stops reading and fails with invalid_image once the body exceeds 8 MB', async () => {
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) { pulled += 1; controller.enqueue(new Uint8Array(1024 * 1024).fill(1)); },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(endless, { status: 200 })));
    expect(await codeOf(new HttpJpegFrameSource('http://cam.invalid/stream').grab())).toBe('invalid_image');
    expect(pulled).toBeLessThan(20);
    vi.unstubAllGlobals();
  });
});

describe('normalizeFrame', () => {
  it('limits the long side to 1280 and outputs JPEG', async () => {
    const input = await sharp({ create: { width: 2560, height: 1440, channels: 3, background: '#888' } }).jpeg().toBuffer();
    const out = await normalizeFrame(input);
    expect([out.width, out.height]).toEqual([1280, 720]);
    expect(out.bytes.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    expect(await codeOf(normalizeFrame(Buffer.from('nope')))).toBe('invalid_image');
  });
});
