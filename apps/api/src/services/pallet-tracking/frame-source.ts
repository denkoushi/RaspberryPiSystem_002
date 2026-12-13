import { spawn } from 'node:child_process';

import sharp from 'sharp';

export type FrameErrorCode = 'timeout' | 'connect_failed' | 'no_frame' | 'invalid_image';

/** 住所や ffmpeg の出力を含めないため、message は短い符号だけにする。 */
export class FrameSourceError extends Error {
  constructor(readonly code: FrameErrorCode) {
    super(code);
    this.name = 'FrameSourceError';
  }
}

export interface FrameSource {
  grab(signal?: AbortSignal): Promise<Buffer>;
}

export const GRAB_TIMEOUT_MS = 15_000;
const MAX_FRAME_BYTES = 20 * 1024 * 1024;
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

type Listener = (...args: never[]) => void;
export type SpawnedProcess = {
  stdout: { on(event: 'data', listener: (chunk: Buffer) => void): unknown };
  stderr: { on(event: 'data', listener: (chunk: Buffer) => void): unknown } | null;
  on(event: 'close', listener: (code: number | null) => void): unknown;
  on(event: 'error', listener: Listener): unknown;
  kill(signal?: NodeJS.Signals): unknown;
};
export type Spawner = (command: string, args: string[]) => SpawnedProcess;

const defaultSpawner: Spawner = (command, args) =>
  spawn(command, args, { stdio: ['ignore', 'pipe', 'ignore'] }) as unknown as SpawnedProcess;

export function ffmpegArgs(url: string): string[] {
  return ['-nostdin', '-loglevel', 'error', '-rtsp_transport', 'tcp', '-i', url,
    '-frames:v', '1', '-f', 'image2', '-vcodec', 'mjpeg', '-q:v', '3', 'pipe:1'];
}

export class RtspFrameSource implements FrameSource {
  constructor(
    private readonly url: string,
    private readonly spawner: Spawner = defaultSpawner,
    private readonly timeoutMs = GRAB_TIMEOUT_MS,
  ) {}

  grab(signal?: AbortSignal): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let settled = false;
      let child: SpawnedProcess;
      const finish = (error: FrameSourceError | null, value?: Buffer) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (error) {
          try { child?.kill('SIGKILL'); } catch { /* already gone */ }
          reject(error);
        } else resolve(value as Buffer);
      };
      const onAbort = () => finish(new FrameSourceError('timeout'));
      const timer = setTimeout(() => finish(new FrameSourceError('timeout')), this.timeoutMs);
      try {
        child = this.spawner('ffmpeg', ffmpegArgs(this.url));
      } catch {
        finish(new FrameSourceError('connect_failed'));
        return;
      }
      if (signal?.aborted) { onAbort(); return; }
      signal?.addEventListener('abort', onAbort, { once: true });
      child.stdout.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_FRAME_BYTES) finish(new FrameSourceError('no_frame'));
        else chunks.push(chunk);
      });
      child.stderr?.on('data', () => { /* 出力は読まずに捨てる */ });
      child.on('error', () => finish(new FrameSourceError('connect_failed')));
      child.on('close', (code) => {
        if (code !== 0) finish(new FrameSourceError('connect_failed'));
        else if (!size) finish(new FrameSourceError('no_frame'));
        else finish(null, Buffer.concat(chunks));
      });
    });
  }
}

export class HttpJpegFrameSource implements FrameSource {
  constructor(private readonly url: string, private readonly timeoutMs = GRAB_TIMEOUT_MS) {}

  async grab(signal?: AbortSignal): Promise<Buffer> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await fetch(this.url, { signal: controller.signal, redirect: 'error' });
      if (!res.ok) throw new FrameSourceError('connect_failed');
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length > MAX_FRAME_BYTES || !bytes.subarray(0, 3).equals(JPEG_MAGIC)) throw new FrameSourceError('no_frame');
      return bytes;
    } catch (error) {
      if (error instanceof FrameSourceError) throw error;
      throw new FrameSourceError(controller.signal.aborted ? 'timeout' : 'connect_failed');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
}

export function createFrameSource(kind: 'rtsp' | 'http_jpeg', address: string): FrameSource {
  return kind === 'rtsp' ? new RtspFrameSource(address) : new HttpJpegFrameSource(address);
}

export type NormalizedFrame = { bytes: Buffer; width: number; height: number };

/** EXIF の向きを直し、長辺 1280px 以下・JPEG 品質 80 にそろえる。 */
export async function normalizeFrame(input: Buffer): Promise<NormalizedFrame> {
  try {
    const { data, info } = await sharp(input)
      .rotate()
      .resize({ width: 1280, height: 1280, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 80 })
      .toBuffer({ resolveWithObject: true });
    return { bytes: data, width: info.width, height: info.height };
  } catch {
    throw new FrameSourceError('invalid_image');
  }
}
