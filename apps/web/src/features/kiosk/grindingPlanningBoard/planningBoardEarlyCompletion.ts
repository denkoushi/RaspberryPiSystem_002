import { createContext } from 'react';

import type { SeibanShelfColumn } from './gantt/planningBoardSeibanShelfData';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

/** itemId -> the completion state to draw before the rest of the board catches up. */
export type EarlyCompletion = ReadonlyMap<string, boolean>;

export const NO_EARLY_COMPLETION: EarlyCompletion = new Map();

export const PlanningBoardEarlyCompletionContext = createContext({ early: NO_EARLY_COMPLETION, behind: false });

type Items = readonly Pick<GrindingPlanningBoardItem, 'itemId' | 'isCompleted'>[];

const completionStates = (items: Items, hidden: Items) =>
  new Map([...hidden, ...items].map(item => [item.itemId, item.isCompleted]));

export function earlyCompletion(shown: { items: Items; hidden: Items }, live: { items: Items; hidden: Items }): EarlyCompletion {
  if (shown.items === live.items && shown.hidden === live.hidden) return NO_EARLY_COMPLETION;
  const before = completionStates(shown.items, shown.hidden);
  const changed = new Map<string, boolean>();
  for (const [itemId, completed] of completionStates(live.items, live.hidden)) {
    const was = before.get(itemId);
    if (was !== undefined && was !== completed) changed.set(itemId, completed);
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
        const completed = early.get(tile.item.itemId);
        if (completed === undefined || completed === tile.item.isCompleted) return tile;
        return { ...tile, item: { ...tile.item, isCompleted: completed, completionSource: completed ? 'manual' as const : null } };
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
  const selectors = [...early].filter(([itemId, completed]) => completed && !kept.has(itemId))
    .map(([itemId]) => `[data-gantt-track] [data-gantt-bar-item="${cssString(itemId)}"]`);
  return selectors.length ? `${selectors.join(',')}{visibility:hidden}` : null;
}
