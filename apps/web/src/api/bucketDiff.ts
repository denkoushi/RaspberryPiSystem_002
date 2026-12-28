import { useQuery, useQueryClient } from '@tanstack/react-query';

export type BucketDiff<T> = {
  full?: boolean;
  changes: { index: number; version: string; items: T[] }[];
  order?: [number, number][];
  orderVersion?: string;
};

type Snapshot<T> = {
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

export function useBucketQuery<T>(
  queryKey: string[], fetchDiff: (versions: string[]) => Promise<BucketDiff<T>>, enabled: boolean
) {
  const client = useQueryClient();
  return useQuery({
    queryKey, enabled, refetchInterval: 60_000,
    // 行が移動しても位置による再比較で参照を置き換えない。
    structuralSharing: false,
    queryFn: async () => {
      const previous = client.getQueryData<Snapshot<T>>(queryKey);
      return applyBucketDiff(previous, await fetchDiff(previous?.versions ?? []));
    },
    select: snapshot => snapshot.items
  });
}
