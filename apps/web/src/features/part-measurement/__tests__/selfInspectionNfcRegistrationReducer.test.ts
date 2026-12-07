import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import {
  INITIAL_NFC_REGISTRATION_STATE,
  reduceSelfInspectionNfcRegistrationState,
  useSelfInspectionNfcRegistration
} from '../useSelfInspectionNfcRegistration';

const resolveTag = vi.hoisted(() => vi.fn());

vi.mock('../../../api/client', () => ({
  resolveSelfInspectionNfcTagUid: resolveTag
}));

it('routes a retained instrument scan only to its original entry', async () => {
  const instrument = { id: 'inst-1', name: 'ノギス', managementNumber: 'M-1', tagUid: 'tag-1' };
  resolveTag.mockResolvedValue({ kind: 'instrument', instrument });
  const recordPreUse = vi.fn();
  const event = { uid: instrument.tagUid, timestamp: '2026-12-08T00:00:00Z', eventId: 1 };
  const { rerender } = renderHook(
    ({ entryIndex, nfcEvent }) => useSelfInspectionNfcRegistration({
      session: undefined,
      selectedEntryIndex: entryIndex,
      nfcEvent,
      enabled: true,
      requireMeasuringInstrumentTag: true,
      onInstrumentTagResolved: (resolved) => {
        recordPreUse(entryIndex, resolved);
        return true;
      }
    }),
    { initialProps: { entryIndex: 0, nfcEvent: event } }
  );
  await waitFor(() => expect(recordPreUse).toHaveBeenCalledExactlyOnceWith(0, instrument));

  await act(async () => rerender({ entryIndex: 1, nfcEvent: event }));
  expect(recordPreUse).toHaveBeenCalledTimes(1);

  rerender({ entryIndex: 1, nfcEvent: { ...event, eventId: 2, timestamp: '2026-12-08T00:00:01Z' } });
  await waitFor(() => expect(recordPreUse).toHaveBeenLastCalledWith(1, instrument));
  expect(recordPreUse).toHaveBeenCalledTimes(2);
});

const emptySaved = {
  employeeTagUid: null,
  employeeDisplayName: null,
  measuringInstrumentTagUid: null,
  measuringInstrumentDisplayName: null
};

const savedEntryWithEmployee = {
  createdByEmployeeId: 'emp-1',
  measuringInstrumentId: null,
  instrumentUsages: [],
  createdByEmployeeNameSnapshot: 'Alice',
  measuringInstrumentNameSnapshot: null,
  measuringInstrumentManagementNumberSnapshot: null
};

const savedRegistrationWithEmployee = {
  employeeTagUid: null,
  employeeDisplayName: 'Alice',
  measuringInstrumentTagUid: null,
  measuringInstrumentDisplayName: null
};

describe('reduceSelfInspectionNfcRegistrationState', () => {
  it('updates draft and clears error on successful resolve', () => {
    const next = reduceSelfInspectionNfcRegistrationState(
      { ...INITIAL_NFC_REGISTRATION_STATE, errorStatus: 'resolving' },
      {
        type: 'resolve_result',
        entryIndex: 0,
        savedRegistration: emptySaved,
        savedEntry: null,
        result: {
          kind: 'employee',
          employee: { nfcTagUid: 'emp-tag', displayName: 'Alice' }
        }
      }
    );

    expect(next.errorStatus).toBeNull();
    expect(next.message).toBeNull();
    expect(next.draftByEntryIndex[0]).toEqual({
      employeeTagUid: 'emp-tag',
      employeeDisplayName: 'Alice',
      measuringInstrumentTagUid: null,
      measuringInstrumentDisplayName: null
    });
  });

  it('keeps draft and sets error on failed resolve', () => {
    const next = reduceSelfInspectionNfcRegistrationState(
      { ...INITIAL_NFC_REGISTRATION_STATE, errorStatus: 'resolving' },
      {
        type: 'resolve_result',
        entryIndex: 0,
        savedRegistration: emptySaved,
        savedEntry: null,
        result: { kind: 'unknown' }
      }
    );

    expect(next.errorStatus).toBe('unknown');
    expect(next.message).toBe('未登録のNFCタグです。');
    expect(next.draftByEntryIndex[0]).toBeUndefined();
  });

  it('merges consecutive resolves for the same entry', () => {
    const afterEmployee = reduceSelfInspectionNfcRegistrationState(
      INITIAL_NFC_REGISTRATION_STATE,
      {
        type: 'resolve_result',
        entryIndex: 0,
        savedRegistration: emptySaved,
        savedEntry: null,
        result: {
          kind: 'employee',
          employee: { nfcTagUid: 'emp-tag', displayName: 'Alice' }
        }
      }
    );

    const afterInstrument = reduceSelfInspectionNfcRegistrationState(afterEmployee, {
      type: 'resolve_result',
      entryIndex: 0,
      savedRegistration: emptySaved,
      savedEntry: null,
      result: {
        kind: 'instrument',
        instrument: {
          tagUid: 'inst-tag',
          managementNumber: 'MI-001',
          name: 'Caliper'
        }
      }
    });

    expect(afterInstrument.draftByEntryIndex[0]).toEqual({
      employeeTagUid: 'emp-tag',
      employeeDisplayName: 'Alice',
      measuringInstrumentTagUid: 'inst-tag',
      measuringInstrumentDisplayName: 'MI-001 Caliper'
    });
  });

  it('rejects employee scan when employee is already persisted on the entry', () => {
    const next = reduceSelfInspectionNfcRegistrationState(INITIAL_NFC_REGISTRATION_STATE, {
      type: 'resolve_result',
      entryIndex: 0,
      savedRegistration: savedRegistrationWithEmployee,
      savedEntry: savedEntryWithEmployee,
      result: {
        kind: 'employee',
        employee: { nfcTagUid: 'wrong-tag', displayName: 'Bob' }
      }
    });

    expect(next.errorStatus).toBe('error');
    expect(next.message).toBe('測定者は既に登録済みです。別の社員タグは不要です。');
    expect(next.draftByEntryIndex[0]).toBeUndefined();
  });

  it('clears all drafts when session context resets', () => {
    const withDraft = reduceSelfInspectionNfcRegistrationState(INITIAL_NFC_REGISTRATION_STATE, {
      type: 'resolve_result',
      entryIndex: 0,
      savedRegistration: emptySaved,
      savedEntry: null,
      result: {
        kind: 'employee',
        employee: { nfcTagUid: 'emp-tag', displayName: 'Alice' }
      }
    });

    expect(reduceSelfInspectionNfcRegistrationState(withDraft, { type: 'reset_context', clearDrafts: true }))
      .toEqual(INITIAL_NFC_REGISTRATION_STATE);
  });

  it('keeps drafts when only entry context resets', () => {
    const withDraft = reduceSelfInspectionNfcRegistrationState(INITIAL_NFC_REGISTRATION_STATE, {
      type: 'resolve_result',
      entryIndex: 0,
      savedRegistration: emptySaved,
      savedEntry: null,
      result: {
        kind: 'employee',
        employee: { nfcTagUid: 'emp-tag', displayName: 'Alice' }
      }
    });

    const next = reduceSelfInspectionNfcRegistrationState(withDraft, { type: 'reset_context' });
    expect(next.draftByEntryIndex[0]).toEqual(withDraft.draftByEntryIndex[0]);
    expect(next.errorStatus).toBeNull();
  });
});
