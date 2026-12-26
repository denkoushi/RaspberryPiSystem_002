import { isDeepStrictEqual } from 'node:util';
import type { GrindingPlanningBoardItem as Item } from '@raspi-system/shared-types';
import type {
  GrindingPlanningBoardProjectionInput as Input, GrindingPlanningBoardProjectionRow as Row
} from '../grinding-planning-board-projection-input.types.js';

// The process holds one entry per row of every warm board, more than 100,000 in total, so keep it flat.
type Entry = { inputs: readonly unknown[]; items: readonly Item[] };

export class ProjectionCache {
  private categories = new Map<Input['category'], { settings: readonly unknown[]; rows: WeakMap<Row, Entry> }>();

  prepare(input: Input) {
    const settings = [input.resourceMinutes, input.resourceCapacity, input.dueSource,
      input.includePieces, input.placementOnly, input.includeMovePreviewMinutes];
    const category = input.category;
    let current = this.categories.get(category);
    if (!current || !isDeepStrictEqual(current.settings, settings)) {
      current = { settings, rows: new WeakMap() };
      this.categories.set(category, current);
    }
    // Keep each category's last result when progress or another input differs.
    const own = current.rows;
    const peers = [...this.categories].flatMap(([kind, peer]) =>
      (kind === 'all') !== (category === 'all') && isDeepStrictEqual(peer.settings, settings) ? [peer.rows] : []);
    return {
      get(row: Row, inputs?: (bars: Entry['items']) => Entry['inputs']) {
        const previous = own.get(row);
        if (!inputs) return previous;
        for (const entry of [previous, ...peers.map(peer => peer.get(row))]) {
          if (!entry) continue;
          const now = inputs(entry.items);
          const changed = now.some((value, i) => value !== entry.inputs[i]);
          if (changed && !isDeepStrictEqual(now, entry.inputs)) continue;
          // Keep the current objects, or an equal old one would stay alive and be compared in depth on every read.
          const current = changed ? { inputs: now, items: entry.items } : entry;
          if (current !== previous) own.set(row, current);
          return current;
        }
      },
      set: (row: Row, entry: Entry) => own.set(row, entry)
    };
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
