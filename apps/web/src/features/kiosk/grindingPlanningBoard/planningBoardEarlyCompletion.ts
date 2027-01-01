import { createContext } from 'react';

import type { SeibanShelfColumn } from './gantt/planningBoardSeibanShelfData';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

type Completion = Pick<GrindingPlanningBoardItem, 'isCompleted' | 'completionSource'>;

/** itemId -> the latest completion to draw before the rest of the board catches up. */
export type EarlyCompletion = ReadonlyMap<string, Completion>;

export const NO_EARLY_COMPLETION: EarlyCompletion = new Map();

export const PlanningBoardEarlyCompletionContext = createContext({ early: NO_EARLY_COMPLETION, behind: false });

type Items = readonly (Completion & Pick<GrindingPlanningBoardItem, 'itemId'>)[];

const completionStates = (items: Items, hidden: Items) =>
  new Map([...hidden, ...items].map(item => [item.itemId, item]));

export function earlyCompletion(shown: { items: Items; hidden: Items }, live: { items: Items; hidden: Items }): EarlyCompletion {
  if (shown.items === live.items && shown.hidden === live.hidden) return NO_EARLY_COMPLETION;
  const before = completionStates(shown.items, shown.hidden);
  const changed = new Map<string, Completion>();
  for (const [itemId, { isCompleted, completionSource }] of completionStates(live.items, live.hidden)) {
    const was = before.get(itemId);
    if (was && was.isCompleted !== isCompleted) changed.set(itemId, { isCompleted, completionSource });
  }
  return changed.size ? changed : NO_EARLY_COMPLETION;
}

function mapKeeping<T>(values: T[], change: (value: T) => T): T[] {
  let changed = false;
  const next = values.map(value => {
    const result = change(value);
    changed ||= result !== value;
    return result;
  });
  return changed ? next : values;
}

/** Only the columns holding a changed piece get a new identity. */
export function withEarlyCompletion(columns: readonly SeibanShelfColumn[], early: EarlyCompletion): readonly SeibanShelfColumn[] {
  if (!early.size) return columns;
  return columns.map(column => {
    const parts = mapKeeping(column.parts, part => {
      const units = mapKeeping(part.units, unit => mapKeeping(unit, tile => {
        const latest = early.get(tile.item.itemId);
        if (!latest || latest.isCompleted === tile.item.isCompleted) return tile;
        return { ...tile, item: { ...tile.item, ...latest } };
      }));
      return units === part.units ? part : { ...part, units };
    });
    return parts === column.parts ? column : { ...column, parts };
  });
}

// jsdom has no CSS.escape; these are the characters that could end a quoted CSS string or the style element.
const cssString = (value: string) => value.replace(/[\p{Cc}"\\<>]/gu, character => `\\${character.charCodeAt(0).toString(16)} `);

/** Hides the gantt bars of pieces that were just completed and will leave the board. */
export function earlyHiddenBarStyle(early: EarlyCompletion, liveItems: Items): string | null {
  if (!early.size) return null;
  const kept = new Set(liveItems.map(item => item.itemId));
  const selectors = [...early].filter(([itemId, { isCompleted }]) => isCompleted && !kept.has(itemId))
    .map(([itemId]) => `[data-gantt-track] [data-gantt-bar-item="${cssString(itemId)}"]`);
  return selectors.length ? `${selectors.join(',')}{visibility:hidden}` : null;
}
