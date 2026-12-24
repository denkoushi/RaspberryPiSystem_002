import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

import { logger } from '../../lib/logger.js';

const log = logger.child({ component: 'drawingBaselinePlacementWorker' });
const SCRIPT_NAME = 'scripts/part-measurement/drawing-baseline-placement-worker.py';

function defaultWorkerScriptPath(): string {
  const override = process.env.PART_MEASUREMENT_DRAWING_BASELINE_PLACEMENT_WORKER?.trim();
  if (override) return override;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '../../../../../', SCRIPT_NAME),
    path.resolve(here, '../../../../', SCRIPT_NAME),
    path.resolve(process.cwd(), '../../', SCRIPT_NAME),
    path.resolve(process.cwd(), SCRIPT_NAME),
    `/app/${SCRIPT_NAME}`
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[0]!;
}

function readPythonBin(): string {
  return process.env.PART_MEASUREMENT_DRAWING_BASELINE_PLACEMENT_PYTHON?.trim() || 'python3';
}

// The worker reads a drawing and nothing else, so the API's secrets stay out of its environment.
function workerEnv(folder: string): NodeJS.ProcessEnv {
  const names = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'XDG_CACHE_HOME', 'PYTHONPATH', 'LD_LIBRARY_PATH'];
  return { ...Object.fromEntries(names.map(name => [name, process.env[name]])), TMPDIR: folder };
}

type WorkerCode = 'spawn' | 'timeout' | 'aborted' | 'exit' | 'protocol' | 'worker';

export class BaselineWorkerError extends Error {
  constructor(readonly code: WorkerCode, message: string = code) {
    super(message);
  }
}

type Request = {
  image: Buffer;
  dimensionMap: { image: { width: number; height: number }; dimensions: unknown[] };
  ask: (question: { system: string; text: string; images: Buffer[] }) => Promise<string>;
  timeoutMs: number;
  signal?: AbortSignal;
};

type Result = { proposals: unknown; evidence: unknown };

const questionSchema = z.object({
  system: z.string(), text: z.string(), images: z.array(z.string().base64())
});

async function terminateGroup(pid: number) {
  try {
    process.kill(-pid, 'SIGTERM');
    // The leader may exit first while a descendant still owns a pipe.
    await delay(200);
    process.kill(-pid, 'SIGKILL');
  } catch (error) {
    // Some sandboxes report EPERM even for an already exited process group.
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ESRCH') log.warn({ code }, 'baseline worker group cleanup failed');
  }
}

export class DrawingBaselinePlacementWorkerClient {
  constructor(private readonly python = readPythonBin(), private readonly script = defaultWorkerScriptPath()) {}

  async compute(request: Request): Promise<Result> {
    if (request.signal?.aborted) throw new BaselineWorkerError('aborted');
    // A killed worker cannot clean up after itself, so its temporary files live in a folder owned here.
    const folder = await mkdtemp(path.join(tmpdir(), 'baseline-worker-'));
    try {
      return await this.run(request, folder);
    } finally {
      await rm(folder, { recursive: true, force: true })
        .catch((err: unknown) => log.warn({ err }, 'baseline worker temporary folder cleanup failed'));
    }
  }

  private async run({ image, dimensionMap, ask, timeoutMs, signal }: Request, folder: string): Promise<Result> {
    if (signal?.aborted) throw new BaselineWorkerError('aborted');
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(this.python, ['-u', this.script], {
        detached: true, env: workerEnv(folder)
      });
    } catch {
      throw new BaselineWorkerError('spawn');
    }
    let stderr = '';
    let stopped = false;
    let asking = false;
    let fail!: (error: Error) => void;
    const interrupted = new Promise<never>((_, reject) => { fail = reject; });
    const closed = new Promise<number | null>((resolve) => child.once('close', resolve));
    const abort = () => fail(new BaselineWorkerError('aborted'));
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => fail(new BaselineWorkerError('timeout')), timeoutMs);
    child.on('error', (err) => fail(new BaselineWorkerError('spawn', err.message)));
    child.stdin.on('error', () => fail(new BaselineWorkerError('exit')));
    child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-500); });
    child.once('exit', () => {
      if (asking) fail(new BaselineWorkerError('exit'));
    });

    const exchange = async () => {
      const lines = createInterface({ input: child.stdout });
      lines.on('error', () => fail(new BaselineWorkerError('exit')));
      child.stdin.write(JSON.stringify({ imageBase64: image.toString('base64'), dimensionMap }) + '\n');
      let result: Result | undefined;
      for await (const line of lines) {
        if (result || stopped) throw new BaselineWorkerError('protocol');
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          throw new BaselineWorkerError('protocol');
        }
        switch (message?.type) {
          case 'ask': {
            const parsed = questionSchema.safeParse(message);
            if (!parsed.success) throw new BaselineWorkerError('protocol');
            const { system, text, images } = parsed.data;
            asking = true;
            const content = await ask({ system, text, images: images.map((s) => Buffer.from(s, 'base64')) });
            asking = false;
            if (stopped) throw new BaselineWorkerError('aborted');
            child.stdin.write(JSON.stringify({ content }) + '\n');
            break;
          }
          case 'result':
            result = { proposals: message.proposals, evidence: message.evidence };
            child.stdin.end();
            break;
          case 'error':
            throw new BaselineWorkerError('worker', String(message.error).slice(0, 300));
          default:
            throw new BaselineWorkerError('protocol');
        }
      }
      if (!result || (await closed) !== 0) throw new BaselineWorkerError('exit');
      return result;
    };

    try {
      return await Promise.race([exchange(), interrupted]);
    } catch (error) {
      stopped = true;
      if (child.pid) await terminateGroup(child.pid);
      await closed;
      if (stderr) log.warn({ stderr }, 'baseline worker stderr tail');
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  }
}
