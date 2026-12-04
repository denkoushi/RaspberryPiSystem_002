import type { AssemblyArrivalPart, AssemblyArrivalSeiban, MaterialArrivalStatus } from '@raspi-system/shared-types';

const DETAIL_STATUS_ORDER: readonly MaterialArrivalStatus[] = ['ordered', 'unordered', 'partial', 'received'];

export function orderAssemblyArrivalSeibans(rows: readonly AssemblyArrivalSeiban[], picked: ReadonlySet<string>) {
  return [...rows.filter(row => picked.has(row.fseiban)), ...rows.filter(row => !picked.has(row.fseiban))];
}

export function orderAssemblyArrivalParts(parts: readonly AssemblyArrivalPart[]) {
  return [...parts].sort((a, b) =>
    DETAIL_STATUS_ORDER.indexOf(a.status) - DETAIL_STATUS_ORDER.indexOf(b.status) || a.code.localeCompare(b.code)
  );
}
