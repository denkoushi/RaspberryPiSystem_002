// 研削の 582・583 は撤去済み。資源マスタに残っていてもボードの機械に出さず、保存先にもしない。
export const RETIRED_PLANNING_BOARD_RESOURCE_CDS: ReadonlySet<string> = new Set(['582', '583']);

// Retired machines stay in the resource master but are not write targets.
export function writableResourceCds(codes: ReadonlySet<string>): Set<string> {
  return new Set([...codes].filter((cd) => !RETIRED_PLANNING_BOARD_RESOURCE_CDS.has(cd)));
}

// A retired machine is refused as a new destination; returning to the row's own machine (undo) or staying put still passes.
export function keepsRetiredResource(candidate: string, original: string, effective: string | null | undefined): boolean {
  return RETIRED_PLANNING_BOARD_RESOURCE_CDS.has(candidate) && (candidate === original || candidate === effective);
}
