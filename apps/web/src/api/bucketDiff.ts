export type BucketDiff<T> = {
  full?: boolean;
  changes: { index: number; version: string; items: T[] }[];
  order?: [number, number][];
  orderVersion?: string;
};

export type Snapshot<T> = {
  buckets: T[][];
  versions: string[];
  order: [number, number][];
  items: T[];
};

export function applyBucketDiff<T>(previous: Snapshot<T> | undefined, diff: BucketDiff<T>): Snapshot<T> {
  if (previous && !diff.changes.length && !diff.order) return previous;
  const { full } = diff;
  const buckets = full ? [] : previous?.buckets.slice() ?? [];
  const versions = full ? [] : previous?.versions.slice(0, -1) ?? [];
  for (const change of diff.changes) {
    buckets[change.index] = change.items;
    versions[change.index] = change.version;
  }
  const order = diff.order ?? previous?.order;
  const orderVersion = diff.orderVersion ?? previous?.versions.at(-1);
  if (!order || !orderVersion) throw new Error('Missing bucket order');
  versions.push(orderVersion);
  const offsets = buckets.map(() => 0);
  const items: T[] = [];
  for (const [index, count] of order) {
    for (let i = 0; i < count; i++) items.push(buckets[index][offsets[index]++]);
  }
  return { buckets, versions, order, items };
}
