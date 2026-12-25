import { fork, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import type { SharpJob } from './sharp-executor.js';

type Reply = { id: number; buffer: Buffer } | { id: number; error: string } | { maxRSS: number };

/** The child died, hung or could not start. Keep the terminal's previous image instead of drawing without the lost part. */
export class SharpProcessError extends Error {}

// One instance per scheduled update. A failed child owns only its own pending requests.
export class SharpProcess {
  private active?: ReturnType<SharpProcess['start']>;
  private readonly exits: Promise<void>[] = [];
  private closed = false;
  readonly metrics = { sharpProcessStarts: 0, sharpMaxRssKiB: 0 };

  constructor(private readonly mallocEnv: NodeJS.ProcessEnv) {}

  get pid() {
    return this.active?.child.pid ?? null;
  }

  async execute(job: SharpJob): Promise<Buffer> {
    if (this.closed) throw new SharpProcessError('Sharp update already finished');
    this.active ??= this.start();
    return this.active.send(job);
  }

  async close() {
    this.closed = true;
    const active = this.active;
    const timer = active && setTimeout(() => active.abort(new SharpProcessError('Sharp shutdown timed out')), 5000);
    try {
      if (active?.child.connected) active.child.send('stop', active.onSend);
    } catch (error) {
      active?.abort(error as Error);
    } finally {
      await Promise.all(this.exits);
      clearTimeout(timer);
    }
  }

  private start() {
    const source = import.meta.url.endsWith('.ts');
    const child: ChildProcess = fork(new URL(source ? './sharp-child.ts' : './sharp-child.js', import.meta.url), [], {
      serialization: 'advanced',
      // Never pass secrets. fontconfig keeps its font index under HOME / XDG_CACHE_HOME.
      env: {
        ...this.mallocEnv,
        LANG: process.env.LANG,
        HOME: process.env.HOME,
        XDG_CACHE_HOME: process.env.XDG_CACHE_HOME,
      },
      execArgv: source ? ['--import', createRequire(import.meta.url).resolve('tsx')] : [],
    });
    this.metrics.sharpProcessStarts++;
    let sequence = 0;
    const pending = new Map<number, {
      resolve: (value: Buffer) => void;
      reject: (error: Error) => void;
      timer: NodeJS.Timeout;
    }>();
    const fail = (error: Error) => {
      if (this.active?.child === child) this.active = undefined;
      const reason = error instanceof SharpProcessError ? error : new SharpProcessError(error.message, { cause: error });
      for (const task of pending.values()) {
        clearTimeout(task.timer);
        task.reject(reason);
      }
      pending.clear();
    };
    const abort = (error: Error) => {
      fail(error);
      if (child.pid && !child.killed && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    };
    const onSend = (error: Error | null) => {
      if (error) abort(error);
    };
    this.exits.push(new Promise<void>((resolve) => {
      child.on('error', (error) => {
        abort(error);
        // A failed spawn may emit neither `exit` nor `close`; do not wait for a process that never existed.
        if (child.pid === undefined) resolve();
      });
      child.once('exit', () => {
        fail(new SharpProcessError('Sharp child exited'));
        resolve();
      });
      child.once('close', () => {
        fail(new SharpProcessError('Sharp child closed'));
        resolve();
      });
    }));
    child.on('message', (reply: Reply) => {
      if ('maxRSS' in reply) {
        this.metrics.sharpMaxRssKiB = Math.max(this.metrics.sharpMaxRssKiB, reply.maxRSS);
        return;
      }
      const task = pending.get(reply.id);
      if (!task) return;
      clearTimeout(task.timer);
      pending.delete(reply.id);
      if ('error' in reply) task.reject(new Error(reply.error));
      else task.resolve(reply.buffer);
    });
    const send = (job: SharpJob) => new Promise<Buffer>((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => abort(new SharpProcessError('Sharp job timed out')), 60_000);
      pending.set(id, { resolve, reject, timer });
      try {
        child.send({ id, job }, onSend);
      } catch (error) {
        abort(error as Error);
      }
    });
    return { child, send, abort, onSend };
  }
}
