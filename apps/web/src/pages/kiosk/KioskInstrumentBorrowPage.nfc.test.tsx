import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const borrowMeasuringInstrumentMock = vi.fn();
const getMeasuringInstrumentInspectionProfileMock = vi.fn();
const recordPreUseInspectionMock = vi.fn().mockResolvedValue(undefined);
const recordInspectorPreUseInspectionMock = vi.fn().mockResolvedValue(undefined);

/** useNfcStream のモックが参照する可変状態（factory より前に hoisted） */
const nfcStreamState = vi.hoisted(() => ({
  event: null as { uid: string; timestamp: string } | null
}));

vi.mock('../../hooks/useNfcStream', () => ({
  useNfcStream: (enabled: boolean) => (enabled ? nfcStreamState.event : null)
}));

vi.mock('../../api/hooks', () => ({
  useMeasuringInstruments: () => ({
    data: [{ id: 'inst-1', name: 'ノギス', managementNumber: 'M-1', status: 'AVAILABLE', createdAt: '', updatedAt: '' }],
    isLoading: false
  }),
  useKioskConfig: () => ({
    data: { defaultMode: 'TAG' }
  })
}));

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return {
    ...actual,
    getResolvedClientKey: () => undefined,
    borrowMeasuringInstrument: (...args: unknown[]) => borrowMeasuringInstrumentMock(...args),
    recordSelfInspectionInstrumentPreUseInspection: (...args: unknown[]) => recordPreUseInspectionMock(...args),
    recordSelfInspectionInspectorInstrumentPreUseInspection: (...args: unknown[]) => recordInspectorPreUseInspectionMock(...args),
    getMeasuringInstrumentByTagUid: vi.fn().mockResolvedValue({
      id: 'inst-1',
      name: 'ノギス',
      managementNumber: 'M-1',
      status: 'AVAILABLE',
      createdAt: '',
      updatedAt: ''
    }),
    getMeasuringInstrumentTags: vi.fn().mockResolvedValue({ tags: [{ rfidTagUid: 'inst-rfid-1' }] }),
    getMeasuringInstrumentInspectionProfile: (...args: unknown[]) => getMeasuringInstrumentInspectionProfileMock(...args),
    postClientLogs: vi.fn().mockResolvedValue(undefined)
  };
});

import { KioskInstrumentBorrowPage } from './KioskInstrumentBorrowPage';

function ReturnedScreen() {
  return <div data-testid="returned-state">{JSON.stringify(useLocation().state)}</div>;
}

function handoffState(overrides: Record<string, string> = {}) {
  return {
    selfInspectionActorHandoff: {
      authenticationId: 'auth-1', employeeDisplayName: '検査 太郎', employeeTagUid: 'employee-nfc-uid-99',
      sessionId: 'session-1', mode: 'operator', ...overrides
    }
  };
}

function Harness({
  nfc,
  mode,
  state
}: {
  nfc: { uid: string; timestamp: string } | null;
  mode?: 'operator' | 'inspector';
  state?: unknown;
}) {
  nfcStreamState.event = nfc;
  const selfInspectionQuery = mode
    ? `&selfInspectionSessionId=session-1&selfInspectionEntryIndex=2&selfInspectionMode=${mode}&measurementActorAuthenticationId=auth-1`
    : '';
  return (
    <MemoryRouter initialEntries={[{ pathname: '/kiosk/instruments/borrow', search: `?tagUid=inst-rfid-1${selfInspectionQuery}`, state }]}>
      <Routes>
        <Route path="/kiosk/instruments/borrow" element={<KioskInstrumentBorrowPage />} />
        <Route path="/kiosk/tag" element={<div>kiosk-tag</div>} />
        <Route path="/kiosk/part-measurement/self-inspection/*" element={<ReturnedScreen />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('KioskInstrumentBorrowPage NFC', () => {
  beforeEach(() => {
    borrowMeasuringInstrumentMock.mockReset();
    getMeasuringInstrumentInspectionProfileMock.mockReset();
    borrowMeasuringInstrumentMock.mockResolvedValue({
      id: 'loan-1',
      employee: { id: 'emp-db-1', displayName: '試験' }
    });
    getMeasuringInstrumentInspectionProfileMock.mockResolvedValue({
      genre: {
        id: 'g1',
        name: '長さ',
        imageUrlPrimary: 'https://example.com/a.png',
        imageUrlSecondary: null
      },
      inspectionItems: []
    });
    nfcStreamState.event = null;
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ['operator', recordPreUseInspectionMock],
    ['inspector', recordInspectorPreUseInspectionMock]
  ] as const)('sends the scanned employee tag for %s pre-use inspection', async (mode, record) => {
    getMeasuringInstrumentInspectionProfileMock.mockResolvedValueOnce({
      genre: { id: 'g1', imageUrlPrimary: 'https://example.com/a.png' },
      inspectionItems: [{ id: 'insp-1', name: '外観確認' }]
    });
    const { rerender } = render(<Harness nfc={null} mode={mode} />);
    await screen.findByText('外観確認');

    rerender(<Harness nfc={{ uid: 'employee-nfc-uid-99', timestamp: new Date().toISOString() }} mode={mode} />);

    await waitFor(() => expect(record).toHaveBeenCalledExactlyOnceWith('session-1', 2, {
      instrumentTagUid: 'inst-rfid-1',
      employeeTagUid: 'employee-nfc-uid-99',
      measurementActorAuthenticationId: 'auth-1',
      inspectionItemIds: ['insp-1']
    }, undefined));
  });

  it.each(['operator', 'inspector'] as const)(
    'disables registration after a retryable inspection profile error (%s)',
    async (mode) => {
      getMeasuringInstrumentInspectionProfileMock.mockRejectedValueOnce({
        isAxiosError: true,
        response: { status: 503 }
      });
      const { rerender } = render(<Harness nfc={null} mode={mode} />);
      await screen.findByText('点検項目/ジャンル設定の取得に失敗しました。計測機器を確認してください。');
      expect(screen.getByRole('button', { name: '持出登録' })).toBeDisabled();

      rerender(<Harness nfc={{ uid: 'employee-nfc', timestamp: new Date().toISOString() }} mode={mode} />);
      expect(borrowMeasuringInstrumentMock).not.toHaveBeenCalled();
      expect(recordPreUseInspectionMock).not.toHaveBeenCalled();
      expect(recordInspectorPreUseInspectionMock).not.toHaveBeenCalled();
    }
  );

  it('allows a regular borrow after a retryable inspection profile error', async () => {
    getMeasuringInstrumentInspectionProfileMock.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 503 }
    });
    const { rerender } = render(<Harness nfc={null} />);
    await screen.findByText('点検項目/ジャンル設定の取得に失敗しました。計測機器を確認してください。');
    expect(screen.getByRole('button', { name: '持出登録' })).toBeEnabled();

    const timestamp = new Date().toISOString();
    rerender(<Harness nfc={{ uid: 'employee-nfc', timestamp }} />);
    await waitFor(() => expect(borrowMeasuringInstrumentMock).toHaveBeenCalledExactlyOnceWith({
      instrumentTagUid: 'inst-rfid-1',
      employeeTagUid: 'employee-nfc',
      inspectionItemIds: [],
      eventKey: expect.any(String),
      readAt: timestamp
    }, undefined));
  });

  it('2枚目の氏名NFCで borrow にイベントUIDが渡る（setState直後の handleSubmit で空UIDにならない）', async () => {
    const { rerender } = render(<Harness nfc={null} />);

    await waitFor(
      () => {
        expect(screen.getByRole('combobox')).toHaveValue('inst-1');
      },
      { timeout: 5000 }
    );
    // ジャンル/点検プロファイル取得後に genreReady となりボタンが有効になる
    await waitFor(
      () => {
        expect(screen.getByRole('button', { name: '持出登録' })).not.toBeDisabled();
      },
      { timeout: 5000 }
    );

    rerender(<Harness nfc={{ uid: 'employee-nfc-uid-99', timestamp: new Date().toISOString() }} />);

    await waitFor(() => {
      expect(borrowMeasuringInstrumentMock).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeTagUid: 'employee-nfc-uid-99',
          instrumentTagUid: 'inst-rfid-1',
          inspectionItemIds: [],
          eventKey: expect.any(String),
          readAt: expect.any(String)
        }),
        undefined
      );
    });
  });

  it('点検項目を含む貸出が401で失敗すると持出完了遷移しない', async () => {
    getMeasuringInstrumentInspectionProfileMock.mockResolvedValueOnce({
      genre: {
        id: 'g1',
        name: '長さ',
        imageUrlPrimary: 'https://example.com/a.png',
        imageUrlSecondary: null
      },
      inspectionItems: [
        { id: 'insp-1', name: '外観確認', order: 1, createdAt: '', updatedAt: '', genreId: 'g1' }
      ]
    });
    borrowMeasuringInstrumentMock.mockRejectedValueOnce({
      response: { status: 401, data: { message: '認証トークンが必要です' } },
      message: 'Request failed with status code 401'
    });

    const { rerender } = render(<Harness nfc={null} />);

    await waitFor(
      () => {
        expect(screen.getByRole('combobox')).toHaveValue('inst-1');
      },
      { timeout: 5000 }
    );

    rerender(<Harness nfc={{ uid: 'employee-nfc-uid-401', timestamp: new Date().toISOString() }} />);

    await waitFor(() => {
      expect(borrowMeasuringInstrumentMock).toHaveBeenCalledWith(
        expect.objectContaining({ inspectionItemIds: ['insp-1'] }), undefined
      );
    });
    await waitFor(() => {
      expect(screen.queryByText('kiosk-tag')).not.toBeInTheDocument();
    });
  });
  describe('actor handoff back to the measurement screen', () => {
    async function scanEmployee(mode: 'operator' | 'inspector', uid: string, state: unknown) {
      getMeasuringInstrumentInspectionProfileMock.mockResolvedValueOnce({
        genre: { id: 'g1', imageUrlPrimary: 'https://example.com/a.png' },
        inspectionItems: [{ id: 'insp-1', name: '外観確認' }]
      });
      const { rerender } = render(<Harness nfc={null} mode={mode} state={state} />);
      await screen.findByText('外観確認');
      rerender(<Harness nfc={{ uid, timestamp: new Date().toISOString() }} mode={mode} state={state} />);
      return screen.findByTestId('returned-state');
    }

    it.each(['operator', 'inspector'] as const)('hands the %s back when the same employee tag is scanned', async (mode) => {
      const returned = await scanEmployee(mode, ' employee-nfc-uid-99 ', handoffState({ mode }));
      expect(JSON.parse(returned.textContent ?? '')).toEqual(handoffState({ mode }));
    });

    it('hands back when the tag was scanned before the inspection items arrived', async () => {
      let arrive = (_profile: unknown) => {};
      getMeasuringInstrumentInspectionProfileMock.mockReturnValueOnce(new Promise((resolve) => { arrive = resolve; }));
      const { rerender } = render(<Harness nfc={null} mode="operator" state={handoffState()} />);
      await waitFor(() => expect(getMeasuringInstrumentInspectionProfileMock).toHaveBeenCalled());
      rerender(<Harness nfc={{ uid: 'employee-nfc-uid-99', timestamp: new Date().toISOString() }} mode="operator" state={handoffState()} />);
      arrive({
        genre: { id: 'g1', imageUrlPrimary: 'https://example.com/a.png' },
        inspectionItems: [{ id: 'insp-1', name: '外観確認' }]
      });
      const returned = await screen.findByTestId('returned-state', {}, { timeout: 5000 });
      expect(JSON.parse(returned.textContent ?? '')).toEqual(handoffState());
    });

    it('does not hand back when the employee tag number is typed in', async () => {
      getMeasuringInstrumentInspectionProfileMock.mockResolvedValueOnce({
        genre: { id: 'g1', imageUrlPrimary: 'https://example.com/a.png' },
        inspectionItems: [{ id: 'insp-1', name: '外観確認' }]
      });
      render(<Harness nfc={null} mode="operator" state={handoffState()} />);
      await screen.findByText('外観確認');
      const input = screen.getByLabelText(/氏名タグ/);
      fireEvent.change(input, { target: { value: 'employee-nfc-uid-99' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect((await screen.findByTestId('returned-state')).textContent).toBe('null');
    });

    it.each([
      ['another employee', 'someone-else', handoffState()],
      ['another inspection', 'employee-nfc-uid-99', handoffState({ sessionId: 'session-9' })],
      ['another mode', 'employee-nfc-uid-99', handoffState({ mode: 'inspector' })],
      ['another sign-in', 'employee-nfc-uid-99', handoffState({ authenticationId: 'auth-9' })],
      ['no state', 'employee-nfc-uid-99', undefined]
    ] as const)('does not hand back for %s', async (_label, uid, state) => {
      const returned = await scanEmployee('operator', uid, state);
      expect(returned.textContent).toBe('null');
    });
  });
});
