import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { productionFixture } from './__perf__/fixture';
import { PlanningBoardBulkEditDialog } from './PlanningBoardBulkEditDialog';

const [baseItem] = productionFixture(1).items;

describe('bulk edit destination load', () => {
  it.each([
    { choice: '306', minutes: 30, original: null, own: { '306': 60 }, expected: '移動後負荷: 80分 + 不明1件' },
    { choice: '306', minutes: 30, original: null, own: undefined, expected: '移動後負荷: 20分 + 不明2件' },
    { choice: '306', minutes: null, original: null, own: { '306': 60 }, expected: '移動後負荷: 80分 + 不明1件' },
    { choice: '306', minutes: 30, original: 40, own: undefined, expected: '移動後負荷: 60分 + 不明1件' },
    { choice: 'restore', minutes: 30, original: 40, own: { '306': 60 }, expected: '復帰後負荷: 306 80分 + 不明1件' },
    { choice: '306', minutes: 30, original: null, own: undefined, split: true, expected: '移動後負荷: 50分 + 不明1件' }
  ])('shows $expected (current minutes: $minutes, split: $split)', ({ choice, minutes, original, own, split, expected }) => {
    const item = { ...baseItem!, isCompleted: false, originalResourceCd: '306', effectiveResourceCd: '305',
      requiredMinutesKnown: minutes !== null, requiredMinutes: minutes, originalRequiredMinutes: original,
      ownRequiredMinutesByResource: own, ...(split ? { kind: 'piece' as const, opRange: { fromOpNo: 1, toOpNo: 2 } } : {}) };
    const noop = vi.fn();
    render(<PlanningBoardBulkEditDialog editorOpen editorPending={false} setEditorOpen={noop}
      editorItems={[item]} editorError={null} allocation="alternate" writeBlocked={false}
      editorSnapshot={{ resources: ['306'] }} canMoveResource={() => true} data={undefined}
      resourceChoice={choice} setResourceChoice={noop}
      loadQuery={{ data: { load: [{ resourceCd: '306', originalItemCount: 2, alternateItemCount: 2,
        originalRequiredMinutes: 20, alternateRequiredMinutes: 20, unfinishedItemCount: 2, requiredMinutes: 20,
        unknownItemCount: 1, originalUnknownItemCount: 1, alternateUnknownItemCount: 1 }], unknownRequiredMinutesCount: 1 } }}
      dueMode="none" setDueMode={noop} dueDate="" setDueDate={noop} offsetDays="" setOffsetDays={noop}
      applyEditor={vi.fn().mockResolvedValue(undefined)} />);
    expect(screen.getByText(expected)).toBeVisible();
  });
});
