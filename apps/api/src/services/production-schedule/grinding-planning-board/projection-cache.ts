import { isDeepStrictEqual } from 'node:util';
import type { GrindingPlanningBoardItem as Item } from '@raspi-system/shared-types';
import type {
  GrindingPlanningBoardProjectionInput as Input, GrindingPlanningBoardProjectionRow as Row
} from '../grinding-planning-board-projection-input.types.js';

// The process holds one entry per row of every warm board, more than 100,000 in total, so keep it flat.
type Entry = { inputs: readonly unknown[]; items: readonly Item[] };

export class ProjectionCache {
  private settings?: readonly unknown[];
  private rows = new WeakMap<Row, Entry>();

  prepare(input: Input) {
    const settings = [input.category, input.resourceMinutes, input.resourceCapacity, input.dueSource,
      input.includePieces, input.placementOnly, input.includeMovePreviewMinutes];
    if (!isDeepStrictEqual(this.settings, settings)) {
      this.settings = settings;
      this.rows = new WeakMap();
    }
    return this.rows;
  }
}

// Each stage starts from the undecorated input so removed marks cannot leak into later snapshots.
export function itemDecorator() {
  const previous = new WeakMap<Item, { fields: Partial<Item>; result: Item }>();
  return (item: Item, fields: Partial<Item>) => {
    const before = previous.get(item);
    if (before && isDeepStrictEqual(before.fields, fields)) return before.result;
    const next = { ...item, ...fields };
    previous.set(item, { fields, result: next });
    return next;
  };
}
