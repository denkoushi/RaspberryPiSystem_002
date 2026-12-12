import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useSelfInspectionEntryDrafts } from '../useSelfInspectionEntryDrafts';

import {
  makeSelfInspectionLotEntryForTest,
  makeSelfInspectionSessionDetailForTest,
  makeSelfInspectionTemplateItemForTest
} from './selfInspectionSessionTestFixtures';

import type { SelfInspectionLotEntryDto, SelfInspectionSessionDetailDto } from '../types';

const mutateAsync = vi.hoisted(() => vi.fn());
vi.mock('../../../api/hooks', () => ({
  useUpsertSelfInspectionDraftEntry: () => ({ mutateAsync })
}));

const items = [makeSelfInspectionTemplateItemForTest({ id: 'p1', sortOrder: 0 })];
const savedAt = '2026-06-04T00:00:00.000Z';
const autosavedAt = '2026-06-04T00:00:05.000Z';

function renderDrafts(session: SelfInspectionSessionDetailDto, setActionError = vi.fn()) {
  const onRequestedEntryChange = vi.fn();
  const activeAuth = { id: 'auth-1' };
  const hook = renderHook(() => useSelfInspectionEntryDrafts({
    session,
    routeSessionId: session.id,
    requestedEntryIndex: 0,
    selectedEntryIndex: 0,
    isSessionIdentityReady: true,
    isInspectorMode: false,
    isSessionReadOnly: false,
    sessionEmployeeGateReady: true,
    isSessionPlaceholderData: false,
    isInspectorSessionFetching: false,
    isEntryFreshnessPending: false,
    activeMeasurementActorAuthentication: activeAuth,
    measuringInstrumentTagUid: null,
    onRequestedEntryChange,
    setActionError
  }));
  return { ...hook, setActionError };
}

/** 自動保存を送信中にして、手で解決できる Promise を返す。 */
function startAutosave(result: ReturnType<typeof renderDrafts>['result']) {
  let resolve!: (entry: SelfInspectionLotEntryDto) => void;
  mutateAsync.mockReturnValueOnce(new Promise<SelfInspectionLotEntryDto>((r) => { resolve = r; }));
  act(() => result.current.handleDraftChange(0, { p1: '10.5' }));
  act(() => { vi.advanceTimersByTime(400); });
  expect(mutateAsync).toHaveBeenCalledTimes(1);
  return resolve;
}

describe('useSelfInspectionEntryDrafts 自動保存と保存ボタンの競合', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mutateAsync.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it('送信中の自動保存が終わるまで待ち、保存の版は自動保存が返した updatedAt になる', async () => {
    const entry = makeSelfInspectionLotEntryForTest({
      entryIndex: 0,
      persistenceStatus: 'draft',
      updatedAt: savedAt,
      values: [{ id: 'v1', templateItemId: 'p1', value: '10', reviewStatus: 'NOT_REQUIRED' } as never]
    });
    const session = { ...makeSelfInspectionSessionDetailForTest({ items }), entries: [entry] };
    const { result } = renderDrafts(session);
    const resolve = startAutosave(result);

    let idle = false;
    const waiting = result.current.waitForAutosaveIdle().then(() => { idle = true; });
    await act(async () => { await Promise.resolve(); });
    expect(idle).toBe(false);

    await act(async () => {
      resolve({ ...entry, updatedAt: autosavedAt });
      await waiting;
    });
    expect(idle).toBe(true);
    expect(result.current.getDraftForSave(session, 0)?.revision).toBe(autosavedAt);
  });

  it('検査票データに無い記入でも、自動保存が返した記入を既存として扱う', async () => {
    const session = makeSelfInspectionSessionDetailForTest({ items });
    const { result, setActionError } = renderDrafts(session);
    const resolve = startAutosave(result);
    const created = makeSelfInspectionLotEntryForTest({
      entryIndex: 0, persistenceStatus: 'draft', updatedAt: autosavedAt
    });

    await act(async () => {
      resolve(created);
      await result.current.waitForAutosaveIdle();
    });
    const draftForSave = result.current.getDraftForSave(session, 0);
    expect(draftForSave).not.toBeNull();
    expect(draftForSave?.existing?.id).toBe(created.id);
    expect(draftForSave?.revision).toBe(autosavedAt);
    expect(setActionError).not.toHaveBeenCalled();
  });
});
