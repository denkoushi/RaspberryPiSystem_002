import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';


type Segment = { start: number; end: number };
export type OpSegment = Segment & { opNo: number; completed: boolean };
/** Slice cumulative working time so breaks and folded windows keep operation boundaries. */
export function buildUnitSegments(item: GrindingPlanningBoardItem, segments: Segment[], setupMinutes: number) {
  const total = setupMinutes + item.unitRequiredMinutes!;
  const duration = segments.reduce((sum, segment) => sum + segment.end - segment.start, 0);
  const slice = (from: number, to: number): Segment[] => {
    let elapsed = 0;
    const result: Segment[] = [];
    for (const segment of segments) {
      const length = segment.end - segment.start;
      const start = Math.max(0, duration * from / total - elapsed);
      const end = Math.min(length, duration * to / total - elapsed);
      if (end > start + 1e-10) result.push({ start: segment.start + start, end: segment.start + end });
      elapsed += length;
    }
    return result;
  };
  const setupSegments = setupMinutes > 0 ? slice(0, setupMinutes) : [];
  const ops = [...(item.ops ?? [])].sort((a, b) => a.opNo - b.opNo);
  const sum = ops.reduce((sum, op) => sum + Math.max(0, op.minutes), 0);
  const completed = new Set(item.completedOpNos);
  let cursor = setupMinutes;
  const opSegments: OpSegment[] = [];
  for (const op of ops) {
    const end = cursor + (sum > 0 ? item.unitRequiredMinutes! * Math.max(0, op.minutes) / sum : 0);
    for (const segment of slice(cursor, end)) opSegments.push({ ...segment, opNo: op.opNo, completed: completed.has(op.opNo) });
    cursor = end;
  }
  return { setupSegments, opSegments };
}
