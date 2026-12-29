import { sha256Hex } from './sha256.js';

const COUNT = 256;
const version = (value: unknown) => sha256Hex(JSON.stringify(value)).slice(0, 24);

export function bucketDiff<T>(rows: readonly T[], key: (row: T) => string, body: unknown) {
  const known = (body as { versions?: unknown } | null)?.versions;
  const versions = Array.isArray(known) && known.length === COUNT + 1 &&
    known.every(v => typeof v === 'string' && /^[a-f0-9]{24}$/.test(v)) ? known : [];
  const buckets = Array.from({ length: COUNT }, (): T[] => []);
  // 連続する行を [bucket, 件数] にまとめる。途中の削除で後続の bucket の版を変えない。
  const order: [number, number][] = [];
  const indexes = new Map<string, number>();
  for (const row of rows) {
    const id = key(row);
    let index = indexes.get(id);
    if (index === undefined) {
      index = parseInt(sha256Hex(id).slice(0, 2), 16);
      indexes.set(id, index);
    }
    buckets[index].push(row);
    const last = order.at(-1);
    if (last && last[0] === index) last[1]++;
    else order.push([index, 1]);
  }
  const changes = buckets.flatMap((items, index) => {
    const hash = version(items);
    return versions[index] === hash ? [] : [{ index, version: hash, items }];
  });
  const orderVersion = version(order);
  if (!versions.length) return { full: true, changes, order, orderVersion };
  return versions[COUNT] === orderVersion ? { changes } : { changes, order, orderVersion };
}
