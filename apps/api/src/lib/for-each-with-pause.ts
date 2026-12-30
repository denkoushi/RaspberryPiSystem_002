import { performance } from 'node:perf_hooks';
import { setImmediate } from 'node:timers/promises';

const CHECK_EVERY = 256;
const MAX_BUSY_MS = 8;
// 呼び出しをまたいで数える(短い繰り返しが続いても、止まる時間が積み上がらないように)。
let pausedAt = performance.now();

/** 件数の多い同期の繰り返しの途中で、ほかの処理に順番を譲る。visit は同期。 */
export async function forEachWithPause<T>(items: Iterable<T>, visit: (item: T) => void): Promise<void> {
  let count = 0;
  for (const item of items) {
    visit(item);
    if (++count % CHECK_EVERY === 0 && performance.now() - pausedAt > MAX_BUSY_MS) {
      await setImmediate();
      pausedAt = performance.now();
    }
  }
}
