import { AsyncLocalStorage } from 'node:async_hooks';
import { stat } from 'node:fs/promises';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { sha256Hex } from '../../../lib/sha256.js';
import { executeSharp, type SharpJob } from './sharp-executor.js';
import type { HtmlJob } from '../loan-grid/playwright/render-html.js';

type Job = SharpJob | HtmlJob;
type Scope = { run?: (job: Job) => Promise<Buffer> };
const scope = new AsyncLocalStorage<Scope>();

async function execute(job: Job, onIncomplete?: () => void, sharp = executeSharp): Promise<Buffer> {
  if ('html' in job) {
    const { renderHtml } = await import('../loan-grid/playwright/render-html.js');
    const { png, complete } = await renderHtml(job);
    if (!complete) onIncomplete?.();
    return png;
  }
  return sharp(job);
}

export function drawRaster(job: Job): Promise<Buffer> {
  return (scope.getStore()?.run ?? execute)(job);
}

// Hash binary inputs directly, without expanding Buffer.toJSON() into byte arrays.
async function keyFor(job: Job): Promise<string> {
  if ('html' in job) return sha256Hex(JSON.stringify(['html', job.width, job.height, job.deviceScaleFactor, sha256Hex(job.html)]));
  let source;
  if ('path' in job) {
    const { mtimeMs, size } = await stat(job.path);
    source = ['path', job.path, mtimeMs, size];
  } else {
    source = 'svg' in job ? ['svg', job.density, sha256Hex(job.svg)] : ['buffer', sha256Hex(job.buffer)];
  }
  const r = job.resize;
  return sha256Hex(JSON.stringify([
    source, r && [r.width, r.height, r.fit, r.background],
    job.composite?.map(({ left, top, input }) => [left, top, sha256Hex(input)]),
    job.format === 'png' ? ['png'] : ['jpeg', job.quality, job.mozjpeg],
  ]));
}

function readThreadCpu(previous?: NodeJS.CpuUsage) {
  const runtime = process as NodeJS.Process & { threadCpuUsage?: typeof process.cpuUsage };
  try {
    return runtime.threadCpuUsage?.(previous);
  } catch {
    return undefined;
  }
}

// One scheduler runs at most one update at a time.
export class ScheduledRaster {
  private previous = new Map<string, Promise<Buffer>>();

  async measure(render: () => Promise<unknown>, sharp = executeSharp) {
    const current = new Map<string, Promise<Buffer>>();
    const incomplete = new Set<string>();
    const metrics = { rasterCount: 0, rasterReuseCount: 0, rasterDurationMs: 0 };
    const delay = monitorEventLoopDelay({ resolution: 10 });
    const cpu = readThreadCpu();
    const context: Scope = {
      run: async (job: Job) => {
        const key = await keyFor(job);
        let result = current.get(key) ?? this.previous.get(key);
        if (result) {
          metrics.rasterReuseCount++;
        } else {
          metrics.rasterCount++;
          const start = performance.now();
          result = execute(job, () => incomplete.add(key), sharp).catch((error) => {
            current.delete(key);
            throw error;
          }).finally(() => {
            metrics.rasterDurationMs += performance.now() - start;
          });
        }
        current.set(key, result);
        return result;
      },
    };
    delay.enable();
    try {
      await scope.run(context, render);
      const usage = cpu && readThreadCpu(cpu);
      const keys = [...current.keys()];
      const kept = await Promise.allSettled(current.values());
      return {
        ...metrics,
        rasterIncompleteCount: incomplete.size,
        rasterKeptBytes: kept.reduce((sum, item, index) =>
          item.status === 'fulfilled' && !incomplete.has(keys[index]) ? sum + item.value.length : sum, 0),
        ...(usage && { threadCpuMs: (usage.user + usage.system) / 1000 }),
        eventLoopDelayMaxMs: delay.max / 1e6,
      };
    } finally {
      delay.disable();
      // Long-lived async resources (e.g. Chromium) may inherit this store.
      delete context.run;
      // Redraw images with missing photos on the next update instead of keeping them.
      for (const key of incomplete) current.delete(key);
      this.previous = current;
    }
  }
}
