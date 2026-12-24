import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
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
// Upper bound of the peak of the worker, its subprocesses and its temporary files together, measured with the production
// image on a Mac: 959 MB at 16 MP, 1892 MB at 62 MP and 3117 MB at 124 MP when whole-sheet colour images were built.
// The views are now cropped (824, 1392 and 2160 MB), but a view that fills its sheet still needs the full amount.
// The start margin is well above the running floor, so that a drawing admitted with just enough memory is not stopped
// by its own peak. The rest is headroom left for the API.
const BASE_MEMORY_MB = 700;
const MEMORY_MB_PER_MEGAPIXEL = 20;
const START_MARGIN_MB = 700;
const MIN_RUNNING_AVAILABLE_MB = 450;
const MEMORY_CHECK_MS = 2000;

// Null where /proc/meminfo cannot be read (macOS etc.), which turns the memory guard off.
export function readMemAvailableMb(): number | null {
  try {
    const match = /^MemAvailable:\s+(\d+) kB$/m.exec(readFileSync('/proc/meminfo', 'utf8'));
    return match ? Number(match[1]) / 1024 : null;
  } catch {
    return null;
  }
}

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

type WorkerCode = 'spawn' | 'timeout' | 'aborted' | 'exit' | 'protocol' | 'worker'
  | 'memory' // this drawing does not fit now, a smaller one may
  | 'memory-none' // no drawing fits now
  | 'memory-running'; // stopped after the start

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
  constructor(
    private readonly python = readPythonBin(),
    private readonly script = defaultWorkerScriptPath(),
    private readonly readAvailableMb = readMemAvailableMb
  ) {}

  async compute(request: Request): Promise<Result> {
    if (request.signal?.aborted) throw new BaselineWorkerError('aborted');
    const { width, height } = request.dimensionMap.image;
    const requiredMb = BASE_MEMORY_MB + START_MARGIN_MB + MEMORY_MB_PER_MEGAPIXEL * (width * height / 1_000_000);
    const availableMb = this.readAvailableMb();
    if (availableMb !== null && availableMb < requiredMb) {
      throw new BaselineWorkerError(availableMb < BASE_MEMORY_MB + START_MARGIN_MB ? 'memory-none' : 'memory',
        `needs ${Math.round(requiredMb)} MB, ${Math.round(availableMb)} MB available`);
    }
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
    const memoryTimer = setInterval(() => {
      const availableMb = this.readAvailableMb();
      if (availableMb !== null && availableMb < MIN_RUNNING_AVAILABLE_MB) {
        fail(new BaselineWorkerError('memory-running', `stopped with ${Math.round(availableMb)} MB available`));
      }
    }, MEMORY_CHECK_MS);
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
      clearInterval(memoryTimer);
      signal?.removeEventListener('abort', abort);
    }
  }
}
