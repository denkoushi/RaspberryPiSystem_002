import { describe, expect, it } from 'vitest';

import {
  areSelfInspectionEntryDraftsEqual,
  buildSelfInspectionEntryDraft,
  findSelfInspectionEntry,
  isSelfInspectionEntryDraftDirty,
  listDirtySelfInspectionEntryIndices,
  selfInspectionEntryPageCountForSession,
  selfInspectionEntryPageForEntryIndex,
  selfInspectionEntrySlotsForPage
} from '../selfInspectionEntryDraft';
import { listSelfInspectionEntrySlots } from '../selfInspectionEntrySlots';

import type { SelfInspectionSessionDetailDto } from '../types';

function sessionFixture(expectedEntryCount: number): SelfInspectionSessionDetailDto {
  return {
    id: 'session-1',
    sessionBusinessKey: 'k',
    templateId: 'tpl-1',
    templateName: 't',
    productNo: 'PN',
    fseiban: 'FS',
    fhincd: 'H',
    fhinmei: '名',
    processGroup: 'cutting',
    resourceCd: 'R',
    scheduleRowId: 'row-1',
    machineName: null,
    plannedQuantity: expectedEntryCount,
    expectedEntryCount,
    requiredEntryCount: expectedEntryCount,
    completedEntryCount: 0,
    selfInspectionMode: 'full',
    selfInspectionFixedCount: null,
    selfInspectionSampleSize: null,
    status: 'not_started',
    startedAt: null,
    completedAt: null,
    updatedAt: new Date().toISOString(),
    template: {
      id: 'tpl-1',
      name: 't',
      fhincd: 'H',
      processGroup: 'cutting',
      resourceCd: 'R',
      items: [
        {
          id: 'item-1',
          sortOrder: 0,
          datumSurface: 'A',
          measurementPoint: 'P',
          measurementLabel: 'L',
          displayMarker: '1',
          unit: null,
          allowNegative: false,
          decimalPlaces: 2,
          markerXRatio: 0.1,
          markerYRatio: 0.2,
          nominalValue: '10',
          lowerLimit: '9',
          upperLimit: '11'
        }
      ],
      visualTemplate: null
    },
    entries: [
      {
        id: 'entry-0',
        entryIndex: 99,
        entrySlotKind: 'fixed',
        entrySlotLabel: '100',
        persistenceStatus: 'confirmed',
        createdByEmployeeId: null,
        createdByEmployeeNameSnapshot: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        values: []
      }
    ],
    focusedEntry: {
      id: 'entry-0',
      entryIndex: 99,
      entrySlotKind: 'fixed',
      entrySlotLabel: '100',
      persistenceStatus: 'confirmed',
      createdByEmployeeId: null,
      createdByEmployeeNameSnapshot: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      values: [{ id: 'v1', templateItemId: 'item-1', value: '10.01' }]
    }
  } as SelfInspectionSessionDetailDto;
}

describe('selfInspectionEntryDraft', () => {
  it('builds draft only for the requested entry index', () => {
    const session = sessionFixture(200);
    const draft = buildSelfInspectionEntryDraft(session, 99);
    expect(draft['item-1']).toBe('10.01');
    const empty = buildSelfInspectionEntryDraft(session, 0);
    expect(empty['item-1']).toBe('');
  });

  it('prefers focusedEntry over entries for the same entry index, then falls back to entries', () => {
    const session = sessionFixture(200);
    expect(findSelfInspectionEntry(session, 99)).toBe(session.focusedEntry);
    session.focusedEntry = null;
    expect(findSelfInspectionEntry(session, 99)).toBe(session.entries[0]);
    expect(findSelfInspectionEntry(session, 0)).toBeUndefined();
  });

  it('restores a pipe-thread judgement result as the OK/NG draft value', () => {
    const session = sessionFixture(1);
    session.template.items[0] = {
      ...session.template.items[0]!,
      measurementLabel: 'ネジ穴深さ',
      measurementPoint: 'ネジ穴深さ 管用',
      valueKind: 'judgement',
      nominalValue: null,
      lowerLimit: null,
      upperLimit: null
    };
    session.focusedEntry!.values = [
      { id: 'v-pipe', templateItemId: 'item-1', value: null, judgementResult: 'FAIL' }
    ];

    expect(buildSelfInspectionEntryDraft(session, 99)['item-1']).toBe('FAIL');
  });

  it('pages entry slots for full mode', () => {
    const session = sessionFixture(100);
    const slots = listSelfInspectionEntrySlots(session);
    expect(selfInspectionEntryPageCountForSession(session)).toBe(3);
    expect(selfInspectionEntrySlotsForPage(session, 0).map((s) => s.entryIndex)).toEqual(
      slots.slice(0, 48).map((s) => s.entryIndex)
    );
    expect(selfInspectionEntrySlotsForPage(session, 2).map((s) => s.entryIndex)).toEqual([96, 97, 98, 99]);
  });

  it('detects dirty draft against saved snapshot', () => {
    const session = sessionFixture(200);
    const saved = buildSelfInspectionEntryDraft(session, 99);
    expect(isSelfInspectionEntryDraftDirty(session, 99, saved, saved)).toBe(false);
    expect(
      isSelfInspectionEntryDraftDirty(session, 99, { ...saved, 'item-1': '10.02' }, saved)
    ).toBe(true);
    expect(areSelfInspectionEntryDraftsEqual(saved, { ...saved, 'item-1': ' 10.01 ' }, ['item-1'])).toBe(true);
  });

  it('lists dirty entry indices across visited drafts', () => {
    const session = sessionFixture(200);
    const saved = buildSelfInspectionEntryDraft(session, 99);
    const dirty = listDirtySelfInspectionEntryIndices(
      session,
      {
        0: { 'item-1': '' },
        99: { ...saved, 'item-1': '11.00' }
      },
      {
        0: { 'item-1': '' },
        99: saved
      }
    );
    expect(dirty).toEqual([99]);
  });

  it('exposes entry index 49 on page 2 when required count is 49', () => {
    const session = sessionFixture(49);
    expect(selfInspectionEntryPageCountForSession(session)).toBe(2);
    expect(selfInspectionEntrySlotsForPage(session, 0).map((s) => s.entryIndex)).toEqual(
      Array.from({ length: 48 }, (_, index) => index)
    );
    expect(selfInspectionEntrySlotsForPage(session, 1).map((s) => s.entryIndex)).toEqual([48]);
  });

  it('first_last slots use first and last indices', () => {
    const session = {
      ...sessionFixture(5),
      selfInspectionMode: 'first_last' as const,
      plannedQuantity: 5,
      expectedEntryCount: 2,
      requiredEntryCount: 2
    };
    const slots = listSelfInspectionEntrySlots(session);
    expect(slots).toEqual([
      { entryIndex: 0, entrySlotKind: 'first', entrySlotLabel: '最初' },
      { entryIndex: 4, entrySlotKind: 'last', entrySlotLabel: '最終' }
    ]);
    expect(selfInspectionEntryPageForEntryIndex(session, 4)).toBe(0);
    expect(selfInspectionEntryPageCountForSession(session)).toBe(1);
  });
});
