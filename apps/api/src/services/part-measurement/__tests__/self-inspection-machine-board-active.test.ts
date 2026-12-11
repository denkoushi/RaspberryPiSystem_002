import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import {
  compareSelfInspectionMachineBoardActiveCardsByUpdatedAt,
  mapSelfInspectionMachineBoardActiveSessionsToAggregationRows,
  resolveSelfInspectionMachineBoardResourceDisplayName,
} from '../self-inspection-machine-board-active.js';
import { aggregateSelfInspectionMachineBoardCards } from '../self-inspection-machine-board-aggregation.js';
import type { SelfInspectionMachineBoardOutcomeStatus } from '../self-inspection-machine-board.types.js';
import type { SelfInspectionMachineBoardActiveSession } from '../self-inspection-machine-board-active.repository.js';

function session(
  overrides: Partial<SelfInspectionMachineBoardActiveSession> = {}
): SelfInspectionMachineBoardActiveSession {
  return {
    id: 'session-1',
    sessionBusinessKey: 'P1::CUTTING::R1::row-1',
    productNo: 'P1',
    processGroup: 'CUTTING',
    resourceCd: 'r1',
    scheduleRowId: 'row-1',
    fseiban: 'S1',
    fhincd: 'H1',
    fhinmei: '品名',
    machineName: '機種 snapshot',
    plannedQuantity: 2,
    expectedEntryCount: 2,
    completedAt: null,
    updatedAt: new Date('2026-08-25T00:00:00.000Z'),
    template: {
      selfInspectionMode: 'FULL',
      selfInspectionFixedCount: null,
      selfInspectionSampleSize: null,
      items: [{ id: 'item-1' }],
    },
    inspectorRemeasurementRequiredAt: null,
    recordApproval: null,
    entries: [
      {
        entryIndex: 0,
        persistenceStatus: 'CONFIRMED',
        values: [
          {
            templateItemId: 'item-1',
            judgementResult: null,
            reviewStatus: 'NOT_REQUIRED',
            finalReviewStatus: null,
          },
        ],
      },
    ],
    inspectorEntries: [],
    ...overrides,
  };
}

const inspectedAt = new Date('2026-08-25T00:00:00Z');
const firstEntry = session().entries[0]!;
const confirmedEntries = [firstEntry, { ...firstEntry, entryIndex: 1 }];
const firstInspectorEntry = {
  entryIndex: 0,
  values: [{
    templateItemId: 'item-1',
    inspectorValue: new Prisma.Decimal(130.18),
    inspectorJudgementResult: null,
    finalJudgementStatus: null,
  }],
};

const sessionByOutcome: Record<SelfInspectionMachineBoardOutcomeStatus, SelfInspectionMachineBoardActiveSession> = {
  rejected: session({
    entries: [{
      ...firstEntry,
      values: [{ ...firstEntry.values[0]!, judgementResult: 'FAIL', reviewStatus: 'PENDING' }],
    }],
    completedAt: inspectedAt,
  }),
  pending: session({
    entries: [
      { ...firstEntry, values: [{ ...firstEntry.values[0]!, reviewStatus: 'PENDING' }] },
      confirmedEntries[1]!,
    ],
  }),
  measured: session({ entries: confirmedEntries, inspectorRemeasurementRequiredAt: inspectedAt }),
  inspecting: session({
    entries: confirmedEntries,
    inspectorRemeasurementRequiredAt: inspectedAt,
    inspectorEntries: [firstInspectorEntry],
  }),
  in_progress: session(),
  not_started: session({ entries: [] }),
  pass: session({ completedAt: inspectedAt }),
};

describe('self-inspection-machine-board-active', () => {
  it('joins multiple resource master names and falls back to the CD when absent', () => {
    expect(
      resolveSelfInspectionMachineBoardResourceDisplayName('r1', {
        R1: ['旋盤', '複合旋盤', '旋盤'],
      })
    ).toBe('旋盤 / 複合旋盤');
    expect(resolveSelfInspectionMachineBoardResourceDisplayName('r2', {})).toBe('名称未登録');
  });

  it('prefers session machine snapshot and only falls back for missing snapshots', () => {
    const rows = mapSelfInspectionMachineBoardActiveSessionsToAggregationRows(
      [session(), session({ id: 'session-2', fseiban: 'S2', machineName: null })],
      { machineNameByFseiban: { S1: 'fallback-1', S2: 'fallback-2' } }
    );

    expect(rows.map((row) => row.machineName)).toEqual(['機種 snapshot', 'fallback-2']);
  });

  it('keeps DRAFT-only sessions active while excluding their entries from progress', () => {
    const rows = mapSelfInspectionMachineBoardActiveSessionsToAggregationRows([
      session({
        entries: [
          {
            entryIndex: 0,
            persistenceStatus: 'DRAFT',
            values: [
              {
                templateItemId: 'item-1',
                judgementResult: 'FAIL',
                reviewStatus: 'PENDING',
                finalReviewStatus: null,
              },
            ],
          },
        ],
      }),
    ]);
    const cards = aggregateSelfInspectionMachineBoardCards(rows);

    expect(rows[0]).toMatchObject({
      confirmedEntryCount: 0,
      completedEntryCount: 0,
      requiredEntryCount: 2,
    });
    expect(cards[0]).toMatchObject({
      outcome: 'not_started',
      completedEntryCount: 0,
      requiredEntryCount: 2,
    });
  });

  it('does not treat APPROVED as pending and exposes the resource display name', () => {
    const rows = mapSelfInspectionMachineBoardActiveSessionsToAggregationRows(
      [
        session({
          entries: [
            {
              entryIndex: 0,
              persistenceStatus: 'CONFIRMED',
              values: [
                {
                  templateItemId: 'item-1',
                  judgementResult: 'PASS',
                  reviewStatus: 'PENDING',
                  finalReviewStatus: 'APPROVED',
                },
              ],
            },
          ],
        }),
      ],
      { resourceNameMap: { R1: ['旋盤'] } }
    );
    const cards = aggregateSelfInspectionMachineBoardCards(rows);

    expect(cards[0]?.outcome).toBe('in_progress');
    expect(cards[0]?.resources[0]).toMatchObject({
      resourceCd: 'R1',
      resourceDisplayName: '旋盤',
    });
  });

  it('keeps a fully measured active session pending until final confirmation', () => {
    const rows = mapSelfInspectionMachineBoardActiveSessionsToAggregationRows([
      session({
        plannedQuantity: 1,
        expectedEntryCount: 1,
        inspectorRemeasurementRequiredAt: new Date('2026-07-28T11:50:00.000Z'),
        entries: [
          {
            entryIndex: 0,
            persistenceStatus: 'CONFIRMED',
            values: [
              {
                templateItemId: 'item-1',
                judgementResult: 'PASS',
                reviewStatus: 'PENDING',
                finalReviewStatus: 'APPROVED',
              },
            ],
          },
        ],
        inspectorEntries: [
          {
            entryIndex: 0,
            values: [
              {
                templateItemId: 'item-1',
                inspectorValue: new Prisma.Decimal(130.18),
                inspectorJudgementResult: null,
                finalJudgementStatus: null,
              },
            ],
          },
        ],
      }),
    ]);

    expect(aggregateSelfInspectionMachineBoardCards(rows)[0]?.outcome).toBe('pending');
  });

  it('counts only inspector OK/NG failures on the active board', () => {
    const activeSession = session();
    const rows = mapSelfInspectionMachineBoardActiveSessionsToAggregationRows([
      {
        ...activeSession,
        template: { ...activeSession.template, items: [{ id: 'item-1' }, { id: 'item-2' }] },
        inspectorEntries: [{
          entryIndex: 0,
          values: [
            {
              templateItemId: 'item-1',
              inspectorValue: new Prisma.Decimal(132),
              inspectorJudgementResult: null,
              finalJudgementStatus: null,
            },
            {
              templateItemId: 'item-2',
              inspectorValue: null,
              inspectorJudgementResult: 'FAIL',
              finalJudgementStatus: null,
            },
          ],
        }],
      },
    ]);

    expect(rows[0]?.outcome).toBe('rejected');
    expect(aggregateSelfInspectionMachineBoardCards(rows)[0]?.outcome).toBe('rejected');
  });

  it.each(Object.entries(sessionByOutcome))('resolves a single session as %s', (outcome, input) => {
    const rows = mapSelfInspectionMachineBoardActiveSessionsToAggregationRows([input]);
    expect(rows[0]?.outcome).toBe(outcome);
    const [card] = aggregateSelfInspectionMachineBoardCards(rows);
    expect(card?.outcome).toBe(outcome);
    expect(card?.resources[0]?.outcome).toBe(outcome);
  });

  it('marks fully measured sessions without remeasurement as measured', () => {
    const rows = mapSelfInspectionMachineBoardActiveSessionsToAggregationRows([
      session({ entries: confirmedEntries }),
    ]);
    expect(rows[0]?.outcome).toBe('measured');
  });

  it.each<{
    states: SelfInspectionMachineBoardOutcomeStatus[];
    expected: SelfInspectionMachineBoardOutcomeStatus;
  }>([
    { states: ['pending', 'rejected', 'pass'], expected: 'rejected' },
    { states: ['pass', 'pass'], expected: 'pass' },
    { states: ['pass', 'pending'], expected: 'pending' },
    { states: ['pending', 'inspecting'], expected: 'inspecting' },
    { states: ['inspecting', 'measured'], expected: 'measured' },
    { states: ['measured', 'in_progress'], expected: 'in_progress' },
    { states: ['not_started', 'not_started'], expected: 'not_started' },
    { states: ['not_started', 'measured'], expected: 'in_progress' },
    { states: ['not_started', 'pass'], expected: 'in_progress' },
  ])('aggregates $states as $expected both per card and per resource', ({ states, expected }) => {
    const inputs = states.map((status, index) => session({
      ...sessionByOutcome[status],
      id: `session-${index}`,
      scheduleRowId: `row-${index}`,
    }));
    const sameResource = mapSelfInspectionMachineBoardActiveSessionsToAggregationRows(inputs);
    const [card] = aggregateSelfInspectionMachineBoardCards(sameResource);
    expect(card?.outcome).toBe(expected);
    expect(card?.resources[0]?.outcome).toBe(expected);
    const separateResources = mapSelfInspectionMachineBoardActiveSessionsToAggregationRows(
      inputs.map((input, index) => ({ ...input, resourceCd: `R${index}` }))
    );
    expect(aggregateSelfInspectionMachineBoardCards(separateResources)[0]?.outcome).toBe(expected);
  });

  it('uses the latest completion time for both the card and the resource', () => {
    const older = new Date(inspectedAt.getTime() - 60_000);
    const rows = mapSelfInspectionMachineBoardActiveSessionsToAggregationRows([
      session({ completedAt: older }),
      session({ id: 'new', completedAt: inspectedAt, updatedAt: older }),
    ]);
    const [card] = aggregateSelfInspectionMachineBoardCards(rows);
    expect(card?.completedAt).toEqual(inspectedAt);
    expect(card?.resources[0]?.completedAt).toEqual(inspectedAt);
  });

  it('counts complete confirmed slots after completion and record approval', () => {
    const rows = mapSelfInspectionMachineBoardActiveSessionsToAggregationRows([
      session({
        completedAt: inspectedAt,
        inspectorRemeasurementRequiredAt: inspectedAt,
        inspectorEntries: [firstInspectorEntry, { ...firstInspectorEntry, entryIndex: 1 }],
      }),
      session({
        id: 'approved',
        recordApproval: { id: 'approval' },
        inspectorRemeasurementRequiredAt: inspectedAt,
        entries: confirmedEntries,
        inspectorEntries: [firstInspectorEntry, { entryIndex: 1, values: [] }],
      }),
      session({ id: 'not-required', entries: confirmedEntries, inspectorEntries: [firstInspectorEntry] }),
    ]);
    expect(rows.map((row) => row.inspectorProgress)).toEqual([
      { confirmedEntryCount: 1, requiredEntryCount: 2 },
      { confirmedEntryCount: 1, requiredEntryCount: 2 },
      undefined,
    ]);
    const [card] = aggregateSelfInspectionMachineBoardCards(rows);
    expect(card?.resources[0]?.inspectorProgress).toEqual({
      confirmedEntryCount: 2,
      requiredEntryCount: 4,
    });
  });

  it('sorts active cards by newest updatedAt with a stable card-key tie-break', () => {
    const cards = aggregateSelfInspectionMachineBoardCards(
      mapSelfInspectionMachineBoardActiveSessionsToAggregationRows([
        session({ id: 'old', fseiban: 'S2', updatedAt: new Date('2026-08-24T00:00:00Z') }),
        session({ id: 'new-b', fseiban: 'S3', updatedAt: new Date('2026-08-25T00:00:00Z') }),
        session({ id: 'new-a', fseiban: 'S1', updatedAt: new Date('2026-08-25T00:00:00Z') }),
      ])
    );

    cards.sort(compareSelfInspectionMachineBoardActiveCardsByUpdatedAt);

    expect(cards.map((card) => card.fseiban)).toEqual(['S1', 'S3', 'S2']);
  });
});
