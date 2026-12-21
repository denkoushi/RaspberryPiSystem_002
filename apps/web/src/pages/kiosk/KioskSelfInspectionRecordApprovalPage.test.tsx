import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getSelfInspectionRecordApprovalSession } from '../../api/domains/part-measurement';
import { api } from '../../api/http';
import {
  KIOSK_SELF_INSPECTION_LIST_PATH,
  KIOSK_SELF_INSPECTION_REDUCTION_PATH
} from '../../features/part-measurement/selfInspectionRoutes';

import { KioskSelfInspectionRecordApprovalPage } from './KioskSelfInspectionRecordApprovalPage';

const mockNameEnabled = vi.fn();
const mockUseSelfInspectionRegistrationPolicy = vi.fn();
const mockUpdateRegistrationPolicy = vi.fn();
const mockUseSelfInspectionRecordApprovals = vi.fn();
const mockUseSelfInspectionRecordApprovalSession = vi.fn();
const mockUseResolveApprover = vi.fn();
const mockUseApproveRecordApproval = vi.fn();
const mockUseSelfInspectionInvalidations = vi.fn();
const mockUseSelfInspectionInvalidation = vi.fn();
const mockGetResolvedClientKey = vi.fn();

const nfcState: {
  event: { uid: string; timestamp: string } | null;
  enabledCalls: boolean[];
} = { event: null, enabledCalls: [] };

vi.mock('../../api/client', () => ({
  getResolvedClientKey: () => mockGetResolvedClientKey()
}));

vi.mock('../../api/hooks', () => ({
  useKioskConfig: () => ({ data: mockNameEnabled() }),
  useKioskEmployees: () => ({
    data: [{ id: 'employee-1', displayName: '承認者A', department: '製造部', section: '機械課' }]
  }),
  useSelfInspectionRegistrationPolicy: (...args: unknown[]) =>
    mockUseSelfInspectionRegistrationPolicy(...args),
  useUpdateSelfInspectionRegistrationPolicy: () => ({
    isPending: false,
    mutateAsync: mockUpdateRegistrationPolicy
  }),
  useSelfInspectionRecordApprovals: (...args: unknown[]) =>
    mockUseSelfInspectionRecordApprovals(...args),
  useSelfInspectionRecordApprovalSession: (...args: unknown[]) =>
    mockUseSelfInspectionRecordApprovalSession(...args),
  useSelfInspectionInvalidations: (...args: unknown[]) =>
    mockUseSelfInspectionInvalidations(...args),
  useSelfInspectionInvalidation: (...args: unknown[]) =>
    mockUseSelfInspectionInvalidation(...args),
  useResolveSelfInspectionRecordApprovalApprover: () => mockUseResolveApprover(),
  useApproveSelfInspectionRecordApproval: () => mockUseApproveRecordApproval()
}));

vi.mock('../../hooks/useNfcStream', () => ({
  useNfcStream: (enabled: boolean) => {
    nfcState.enabledCalls.push(enabled);
    return enabled ? nfcState.event : null;
  }
}));

function makeSession(
  id: string,
  overrides: Partial<Record<string, unknown>> = {}
) {
  return {
    id,
    sessionBusinessKey: `business-${id}`,
    templateId: 'template-1',
    templateName: '自主検査テンプレート',
    productNo: `ORDER-${id}`,
    fseiban: 'SEIBAN-1',
    fhincd: 'FH-1',
    fhinmei: '確認品',
    processGroup: 'cutting',
    resourceCd: '581',
    scheduleRowId: 'schedule-1',
    machineName: 'Ｌ３００ＫＰ－１０',
    plannedQuantity: 1,
    expectedEntryCount: 1,
    requiredEntryCount: 1,
    completedEntryCount: 1,
    pendingReviewCount: 0,
    participantEmployeeNames: ['作業者A'],
    participantEmployees: [],
    selfInspectionMode: 'all',
    selfInspectionFixedCount: null,
    selfInspectionSampleSize: null,
    status: 'review_pending',
    startedAt: '2026-08-21T00:00:00.000Z',
    completedAt: null,
    recordApprovalRequiredAt: '2026-08-21T00:00:00.000Z',
    recordApprovalWorkflowStartedAt: '2026-08-21T00:00:00.000Z',
    decisionWorkflow: 'LEGACY_RECORD_APPROVAL',
    inspectorRemeasurementRequiredAt: null,
    inspectorMeasurementState: 'not_required',
    inspectorRequiredEntryCount: 0,
    inspectorCompletedRequiredEntryCount: 0,
    inspectorMissingRequiredEntryCount: 0,
    inspectorIncompleteValueEntryCount: 0,
    updatedAt: '2026-08-21T01:02:03.000Z',
    recordApprovalState: 'input_incomplete',
    recordApproval: null,
    completedRequiredEntryCount: 1,
    missingRequiredEntryCount: 0,
    incompleteValueEntryCount: 0,
    incompleteRegistrationEntryCount: 0,
    inspectorIncompleteRegistrationEntryCount: 0,
    ...overrides
  };
}

function makeDetail(session: ReturnType<typeof makeSession>) {
  return { ...session, requiredEntries: [] };
}

function renderPage(
  initialEntry = '/kiosk/part-measurement/self-inspection/record-approvals'
) {
  const client = new QueryClient();
  const page = () => (
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route
          path="/kiosk/part-measurement/self-inspection/record-approvals"
          element={<KioskSelfInspectionRecordApprovalPage />}
        />
        <Route
          path="/kiosk/viewer/self-inspection/record-approvals"
          element={<KioskSelfInspectionRecordApprovalPage />}
        />
        <Route
          path={KIOSK_SELF_INSPECTION_LIST_PATH}
          element={<div>自主検査一覧</div>}
        />
      </Routes>
    </MemoryRouter>
  );
  const view = render(page(), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  });
  return { ...view, rerenderPage: () => view.rerender(page()) };
}

function employeeTag(uid: string) {
  return {
    kind: 'employee',
    employee: { employeeCode: uid, displayName: `承認者${uid}`, nfcTagUid: uid }
  };
}

async function scanApproverTag(view: ReturnType<typeof renderPage>, uid: string) {
  nfcState.event = { uid, timestamp: '2026-08-21T01:00:00.000Z' };
  await act(async () => view.rerenderPage());
}

describe('KioskSelfInspectionRecordApprovalPage', () => {
  beforeEach(() => {
    mockNameEnabled.mockReturnValue(false);
    mockUseSelfInspectionRegistrationPolicy.mockReset();
    mockUpdateRegistrationPolicy.mockReset();
    mockUseSelfInspectionRecordApprovals.mockReset();
    mockUseSelfInspectionRecordApprovalSession.mockReset();
    mockUseResolveApprover.mockReset();
    mockUseApproveRecordApproval.mockReset();
    mockUseSelfInspectionInvalidations.mockReset();
    mockUseSelfInspectionInvalidation.mockReset();
    mockGetResolvedClientKey.mockReset();
    nfcState.event = null;
    nfcState.enabledCalls = [];
    vi.spyOn(window, 'prompt').mockReturnValue(null);

    mockGetResolvedClientKey.mockReturnValue('client-key-test');
    mockUseSelfInspectionRegistrationPolicy.mockReturnValue({
      data: {
        key: 'shared',
        requireMeasuringInstrumentTag: false,
        updatedAt: null,
        updatedBy: null
      },
      isLoading: false
    });
    mockUseSelfInspectionRecordApprovals.mockImplementation((params: { scope?: string }) => ({
      data: {
        sessions: params.scope === 'completed_records' ? [] : [],
        listLimit: 200,
        truncated: false
      },
      isLoading: false
    }));
    mockUseSelfInspectionRecordApprovalSession.mockReturnValue({
      data: null,
      isLoading: false
    });
    mockUseSelfInspectionInvalidations.mockReturnValue({
      data: { invalidations: [], listLimit: 200, truncated: false },
      isLoading: false
    });
    mockUseSelfInspectionInvalidation.mockReturnValue({ data: null, isLoading: false });
    mockUseResolveApprover.mockReturnValue({
      mutateAsync: vi.fn(),
      isPending: false
    });
    mockUseApproveRecordApproval.mockReturnValue({
      mutateAsync: vi.fn(),
      isPending: false
    });
    mockUpdateRegistrationPolicy.mockResolvedValue({
      key: 'shared',
      requireMeasuringInstrumentTag: true,
      updatedAt: '2026-08-21T00:00:00.000Z',
      updatedBy: 'kiosk'
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads readable queries immediately with the resolved client key and never calls the old gate', async () => {
    renderPage();

    await waitFor(() => {
      expect(mockUseSelfInspectionRegistrationPolicy).toHaveBeenCalledWith(
        expect.objectContaining({ enabled: true, clientKey: 'client-key-test' })
      );
      expect(mockUseSelfInspectionRecordApprovals).toHaveBeenCalledWith(
        expect.objectContaining({ state: 'active' }),
        expect.objectContaining({ enabled: true, clientKey: 'client-key-test' })
      );
      expect(mockUseSelfInspectionInvalidations).toHaveBeenCalledWith(
        expect.any(Object),
        expect.objectContaining({ enabled: true, clientKey: 'client-key-test' })
      );
    });
    expect(mockUseSelfInspectionRecordApprovalSession).toHaveBeenCalledWith(
      null,
      expect.objectContaining({ enabled: false, clientKey: 'client-key-test' })
    );
    expect(
      screen.queryByText('作業者・検査員の入力値と、承認・最終判定の進捗を確認します。')
    ).not.toBeInTheDocument();
    expect(window.prompt).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '未完了' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '完了記録' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: '削除履歴' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('provides a canonical return link to the self-inspection list in the header', async () => {
    renderPage();

    const returnLink = screen.getByRole('link', { name: '自主検査画面へ戻る' });
    expect(returnLink).toHaveAttribute('href', KIOSK_SELF_INSPECTION_LIST_PATH);

    fireEvent.click(returnLink);
    expect(await screen.findByText('自主検査一覧')).toBeInTheDocument();
  });

  it('keeps the header on one row and links 詳細 to the reduction insights page', () => {
    renderPage();

    const heading = screen.getByRole('heading', { name: '検査記録確認' });
    expect(heading.parentElement?.className).toContain('flex-wrap');
    expect(screen.queryByText('表示')).not.toBeInTheDocument();
    expect(screen.getByLabelText('製造order')).toHaveAttribute('placeholder', '製造order');
    expect(screen.getByLabelText('資源CD')).toHaveAttribute('placeholder', '資源CD');
    expect(screen.getByRole('link', { name: '詳細' })).toHaveAttribute('href', KIOSK_SELF_INSPECTION_REDUCTION_PATH);
  });

  it('maps completed_records to scope and resets selection/operation state on category changes', async () => {
    const session = makeSession('active-1', { recordApprovalState: 'approvable' });
    mockUseSelfInspectionRecordApprovals.mockImplementation((params: { scope?: string }) => ({
      data: {
        sessions: params.scope === 'completed_records' ? [] : [session],
        listLimit: 200,
        truncated: false
      },
      isLoading: false
    }));
    mockUseSelfInspectionRecordApprovalSession.mockReturnValue({
      data: makeDetail(session),
      isLoading: false
    });

    renderPage();
    await screen.findAllByText('ORDER-active-1');
    fireEvent.click(screen.getByRole('button', { name: '承認を開始' }));
    expect(nfcState.enabledCalls.at(-1)).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '完了記録' }));
    await waitFor(() => {
      expect(mockUseSelfInspectionRecordApprovals).toHaveBeenLastCalledWith(
        expect.objectContaining({ scope: 'completed_records' }),
        expect.objectContaining({ enabled: true })
      );
    });
    expect(screen.getByRole('button', { name: '完了記録' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: 'キャンセル' })).not.toBeInTheDocument();
    expect(nfcState.enabledCalls.at(-1)).toBe(false);
  });

  it('drops the selected record and the URL-opened record when the plant is switched', async () => {
    localStorage.removeItem('kiosk-plant');
    const mishima = makeSession('mishima-1');
    const sendai = makeSession('sendai-1');
    mockUseSelfInspectionRecordApprovals.mockImplementation((params: { plant?: string }) => ({
      data: { sessions: params.plant === 'sendai' ? [sendai] : [mishima], listLimit: 200, truncated: false },
      isLoading: false
    }));
    mockUseSelfInspectionRecordApprovalSession.mockImplementation((id: string | null) => ({
      data: id === sendai.id ? makeDetail(sendai) : id === mishima.id ? makeDetail(mishima) : null,
      isLoading: false
    }));

    renderPage('/kiosk/part-measurement/self-inspection/record-approvals?sessionId=mishima-url');
    expect(mockUseSelfInspectionRecordApprovalSession).toHaveBeenLastCalledWith('mishima-url', expect.anything());

    fireEvent.click(screen.getByRole('button', { name: '三島' }));
    await waitFor(() => {
      expect(mockUseSelfInspectionRecordApprovalSession).toHaveBeenLastCalledWith('sendai-1', expect.anything());
    });
    expect(screen.getByRole('button', { name: '仙台' })).toBeInTheDocument();
    localStorage.removeItem('kiosk-plant');
  });

  it('shows truncation only when the API reports more than 200 records', async () => {
    const session = makeSession('truncated');
    mockUseSelfInspectionRecordApprovals.mockReturnValue({
      data: { sessions: [session], listLimit: 200, truncated: true },
      isLoading: false
    });
    mockUseSelfInspectionRecordApprovalSession.mockReturnValue({
      data: makeDetail(session),
      isLoading: false
    });

    renderPage();
    expect(await screen.findByText(/200件超のため/)).toBeInTheDocument();
  });

  it('uses an operation-time password dialog for one policy PUT and never mutates on cancel or blank input', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '計測機器の使用前点検必須 OFF' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }));
    expect(mockUpdateRegistrationPolicy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '計測機器の使用前点検必須 OFF' }));
    fireEvent.click(screen.getByRole('button', { name: '変更する' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('操作時パスワードを入力してください');
    expect(mockUpdateRegistrationPolicy).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('操作時パスワード'), {
      target: { value: 'operation-secret' }
    });
    fireEvent.click(screen.getByRole('button', { name: '変更する' }));
    await waitFor(() => {
      expect(mockUpdateRegistrationPolicy).toHaveBeenCalledTimes(1);
      expect(mockUpdateRegistrationPolicy).toHaveBeenCalledWith({
        requireMeasuringInstrumentTag: true,
        accessPassword: 'operation-secret'
      });
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('計測機器の使用前点検必須をONにしました。')).toBeInTheDocument();
  });

  it('shows the gauge specification alongside the existing pipe and numeric displays', async () => {
    const session = makeSession('specifications');
    mockUseSelfInspectionRecordApprovals.mockReturnValue({ data: { sessions: [session] } });
    mockUseSelfInspectionRecordApprovalSession.mockReturnValue({
      data: {
        ...session,
        requiredEntries: [{
          entryIndex: 0,
          entrySlotLabel: '単品',
          values: [
            { templateItemId: 'gauge', measurementLabel: '穴径', valueKind: 'judgement',
              nominalValue: '10', lowerLimit: '9.95', upperLimit: '10.1' },
            { templateItemId: 'inner', measurementLabel: '内径', valueKind: 'judgement',
              nominalValue: '12', lowerLimit: null, upperLimit: null },
            { templateItemId: 'pipe', measurementLabel: 'ネジ穴深さ', valueKind: 'judgement',
              nominalValue: null, lowerLimit: null, upperLimit: null },
            { templateItemId: 'numeric', measurementLabel: '幅', valueKind: 'numeric',
              nominalValue: '20', lowerLimit: '19', upperLimit: '21' }
          ]
        }]
      }
    });

    renderPage();

    expect(await screen.findByRole('cell', { name: '基準 10 / -0.05〜+0.1' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '基準 12' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'OK/NG判定' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '19 - 21' })).toBeInTheDocument();
  });

  it.each([
    ['許可端末', '/kiosk/part-measurement/self-inspection/record-approvals', true],
    ['設定取得前のタブレット', '/kiosk/viewer/self-inspection/record-approvals', undefined]
  ] as const)('%sでは名前を選んで社員IDで承認する', async (_, path, enabled) => {
    mockNameEnabled.mockReturnValue(enabled);
    const session = makeSession('approvable', { recordApprovalState: 'approvable' });
    mockUseSelfInspectionRecordApprovals.mockReturnValue({ data: { sessions: [session] } });
    mockUseSelfInspectionRecordApprovalSession.mockReturnValue({ data: makeDetail(session) });
    const approve = vi.fn().mockResolvedValue(undefined);
    mockUseApproveRecordApproval.mockReturnValue({ mutateAsync: approve });

    renderPage(path);
    fireEvent.click(screen.getByRole('button', { name: '承認を開始' }));
    expect(screen.queryByRole('button', { name: '承認を開始' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '承認者A' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '承認して完了' })); });
    expect(nfcState.enabledCalls).not.toContain(true);
    expect(approve).toHaveBeenCalledExactlyOnceWith({
      sessionId: session.id, employeeId: 'employee-1', comment: null
    });
  });

  it('許可のないキオスクでは名簿を出さず社員タグで承認する', async () => {
    const session = makeSession('approvable', { recordApprovalState: 'approvable' });
    mockUseSelfInspectionRecordApprovals.mockReturnValue({ data: { sessions: [session] } });
    mockUseSelfInspectionRecordApprovalSession.mockReturnValue({ data: makeDetail(session) });
    const resolve = vi.fn().mockResolvedValue(employeeTag('A'));
    mockUseResolveApprover.mockReturnValue({ mutateAsync: resolve });
    const approve = vi.fn().mockResolvedValue(undefined);
    mockUseApproveRecordApproval.mockReturnValue({ mutateAsync: approve });

    const view = renderPage();
    fireEvent.click(screen.getByRole('button', { name: '承認を開始' }));
    expect(screen.queryByRole('button', { name: '承認者A' })).toBeNull();
    expect(nfcState.enabledCalls.at(-1)).toBe(true);
    await scanApproverTag(view, 'A');
    expect(resolve).toHaveBeenCalledWith({ uid: 'A' });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '承認して完了' })); });
    expect(approve).toHaveBeenCalledExactlyOnceWith({
      sessionId: session.id, approverEmployeeTagUid: 'A', comment: null
    });
  });

  it('keeps NFC off until approval is explicitly started and disables it while resolving a tag', async () => {
    const session = makeSession('approvable-1', { recordApprovalState: 'approvable' });
    const detail = makeDetail(session);
    mockUseSelfInspectionRecordApprovals.mockReturnValue({
      data: { sessions: [session], listLimit: 200, truncated: false },
      isLoading: false
    });
    mockUseSelfInspectionRecordApprovalSession.mockReturnValue({ data: detail, isLoading: false });
    let resolveApprover: ((value: unknown) => void) | undefined;
    const resolvePromise = new Promise((resolve) => {
      resolveApprover = resolve;
    });
    const mutateApprover = vi.fn(() => resolvePromise);
    mockUseResolveApprover.mockReturnValue({ mutateAsync: mutateApprover, isPending: true });

    const view = renderPage();
    await screen.findAllByText('ORDER-approvable-1');
    expect(nfcState.enabledCalls.at(-1)).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: '承認を開始' }));
    expect(nfcState.enabledCalls.at(-1)).toBe(true);

    nfcState.event = { uid: 'employee-tag', timestamp: '2026-08-21T01:00:00.000Z' };
    await act(async () => {
      view.rerender(
        <MemoryRouter initialEntries={['/kiosk/part-measurement/self-inspection/record-approvals']}>
          <Routes>
            <Route
              path="/kiosk/part-measurement/self-inspection/record-approvals"
              element={<KioskSelfInspectionRecordApprovalPage />}
            />
          </Routes>
        </MemoryRouter>
      );
    });
    await waitFor(() => expect(mutateApprover).toHaveBeenCalledWith({ uid: 'employee-tag' }));
    expect(nfcState.enabledCalls.at(-1)).toBe(false);

    await act(async () => {
      resolveApprover?.({
        kind: 'employee',
        employee: {
          id: 'employee-1',
          employeeCode: 'E001',
          displayName: '承認者A',
          nfcTagUid: 'employee-tag'
        }
      });
      await Promise.resolve();
    });
    expect(await screen.findByText('承認者A を承認者として読み取りました。')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }));
    expect(screen.queryByText('承認者A')).not.toBeInTheDocument();
    expect(nfcState.enabledCalls.at(-1)).toBe(false);
  });

  it.each(['resolved', 'pending'])('U156: resets approval on search auto-selection with a %s tag lookup', async (lookup) => {
    const first = makeSession('first', { recordApprovalState: 'approvable' });
    const second = makeSession('second', { recordApprovalState: 'approvable' });
    mockUseSelfInspectionRecordApprovals.mockImplementation(({ productNo }) => ({
      data: { sessions: productNo === second.productNo ? [second] : [first, second] }
    }));
    mockUseSelfInspectionRecordApprovalSession.mockImplementation((id) => ({
      data: id ? makeDetail(id === first.id ? first : second) : null
    }));
    const delayed = Promise.withResolvers<ReturnType<typeof employeeTag>>();
    const resolve = vi.fn(({ uid }: { uid: string }) =>
      uid === 'A' && lookup === 'pending' ? delayed.promise : Promise.resolve(employeeTag(uid))
    );
    mockUseResolveApprover.mockReturnValue({ mutateAsync: resolve });

    const view = renderPage();
    fireEvent.click(screen.getByRole('button', { name: '承認を開始' }));
    await scanApproverTag(view, 'A');
    expect(resolve).toHaveBeenCalledWith({ uid: 'A' });
    if (lookup === 'resolved') {
      expect(screen.getByRole('button', { name: '承認して完了' })).toBeEnabled();
    }

    fireEvent.change(screen.getByLabelText('製造order'), { target: { value: second.productNo } });
    expect(screen.getByRole('link', { name: '作業者入力へ' })).toHaveAttribute(
      'href', '/kiosk/part-measurement/self-inspection/sessions/second'
    );
    expect(screen.queryByRole('button', { name: '承認して完了' })).not.toBeInTheDocument();
    expect(nfcState.enabledCalls.at(-1)).toBe(false);
    nfcState.event = null;
    fireEvent.click(screen.getByRole('button', { name: '承認を開始' }));
    await scanApproverTag(view, 'B');
    if (lookup === 'pending') {
      await act(async () => delayed.resolve(employeeTag('A')));
    }
    expect(screen.getByText('B 承認者B')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /ORDER-second/ }));
    expect(screen.getByText('B 承認者B')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '承認して完了' })).toBeEnabled();
  });

  it('U157: blocks approval while resolving the next tag and submits with the new approver', async () => {
    const session = makeSession('approvable', { recordApprovalState: 'approvable' });
    mockUseSelfInspectionRecordApprovals.mockReturnValue({ data: { sessions: [session] } });
    mockUseSelfInspectionRecordApprovalSession.mockReturnValue({ data: makeDetail(session) });
    const next = Promise.withResolvers<ReturnType<typeof employeeTag>>();
    const resolve = vi.fn().mockResolvedValueOnce(employeeTag('A')).mockReturnValueOnce(next.promise);
    mockUseResolveApprover.mockReturnValue({ mutateAsync: resolve });
    const approve = vi.fn().mockResolvedValue(undefined);
    mockUseApproveRecordApproval.mockReturnValue({ mutateAsync: approve });

    const view = renderPage();
    fireEvent.click(screen.getByRole('button', { name: '承認を開始' }));
    await scanApproverTag(view, 'A');
    const button = screen.getByRole('button', { name: '承認して完了' });
    expect(button).toBeEnabled();

    await scanApproverTag(view, 'B');
    expect(resolve).toHaveBeenLastCalledWith({ uid: 'B' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(approve).not.toHaveBeenCalled();

    await act(async () => next.resolve(employeeTag('B')));
    expect(button).toBeEnabled();
    await act(async () => { fireEvent.click(button); });
    expect(approve).toHaveBeenCalledExactlyOnceWith({
      sessionId: session.id, approverEmployeeTagUid: 'B', comment: null
    });
  });

  it('keeps the approval result message when the approved record leaves the list', async () => {
    const first = makeSession('first', { recordApprovalState: 'approvable' });
    const second = makeSession('second', { recordApprovalState: 'approvable' });
    let sessions = [first, second];
    mockUseSelfInspectionRecordApprovals.mockImplementation(() => ({ data: { sessions } }));
    mockUseSelfInspectionRecordApprovalSession.mockImplementation((id) => ({
      data: id ? makeDetail(id === first.id ? first : second) : null
    }));
    mockUseResolveApprover.mockReturnValue({ mutateAsync: vi.fn().mockResolvedValue(employeeTag('A')) });
    const approve = vi.fn().mockResolvedValue(undefined);
    mockUseApproveRecordApproval.mockReturnValue({ mutateAsync: approve });

    const view = renderPage();
    fireEvent.click(screen.getByRole('button', { name: '承認を開始' }));
    await scanApproverTag(view, 'A');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '承認して完了' })); });
    expect(approve).toHaveBeenCalledOnce();
    // 承認の後で一覧を取り直すと、承認した記録が一覧から消える
    sessions = [second];
    view.rerenderPage();

    expect(screen.getByRole('link', { name: '作業者入力へ' })).toHaveAttribute(
      'href', '/kiosk/part-measurement/self-inspection/sessions/second'
    );
    expect(screen.getByText('検査記録を承認し、自主検査を完了しました。')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '承認して完了' })).not.toBeInTheDocument();
  });

  it('starts approval without a PIN and displays the same-person approval message', async () => {
    const session = makeSession('confirmation', { recordApprovalState: 'approvable' });
    mockUseSelfInspectionRecordApprovals.mockReturnValue({ data: { sessions: [session] }, isLoading: false });
    mockUseSelfInspectionRecordApprovalSession.mockReturnValue({ data: makeDetail(session), isLoading: false });
    const approve = vi.fn().mockRejectedValue({ isAxiosError: true, response: { status: 403, data: { errorCode: 'RECORD_APPROVAL_SAME_PERSON', message: '同じ人は承認できません' } } });
    mockUseApproveRecordApproval.mockReturnValue({ mutateAsync: approve, isPending: false });
    mockUseResolveApprover.mockReturnValue({ mutateAsync: vi.fn().mockResolvedValue({ kind: 'employee', employee: { employeeCode: 'E001', displayName: '承認者A', nfcTagUid: 'tag' } }), isPending: false });
    const view = renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '承認を開始' }));
    nfcState.event = { uid: 'tag', timestamp: '2026-11-08T01:00:00Z' };
    view.rerender(<MemoryRouter initialEntries={['/kiosk/part-measurement/self-inspection/record-approvals']}><Routes><Route path="/kiosk/part-measurement/self-inspection/record-approvals" element={<KioskSelfInspectionRecordApprovalPage />} /></Routes></MemoryRouter>);
    const button = await screen.findByRole('button', { name: '承認して完了' });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(await screen.findByText('同じ人は承認できません')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '記録確認の暗証番号' })).not.toBeInTheDocument();
    expect(approve).toHaveBeenCalledWith({ sessionId: session.id, approverEmployeeTagUid: 'tag', comment: null });
  });

  it('U116: reports a record list fetch failure without showing the empty state', () => {
    mockUseSelfInspectionRecordApprovals.mockReturnValue({ isLoading: false, isError: true });
    renderPage();
    expect(screen.getByRole('alert')).toHaveTextContent('取得に失敗しました。');
    expect(screen.queryByText('対象の検査記録はありません。')).not.toBeInTheDocument();
  });

  it('U116: settles an old session 404 and leaves the records selectable', async () => {
    vi.spyOn(api, 'get').mockImplementation(async (_url, config) => {
      if (!config?.validateStatus?.(404)) throw new Error('404');
      return { status: 404, data: {} };
    });
    const missing = await getSelfInspectionRecordApprovalSession('old-session');
    const current = makeSession('current');
    mockUseSelfInspectionRecordApprovals.mockReturnValue({ data: { sessions: [current] } });
    mockUseSelfInspectionRecordApprovalSession.mockImplementation((id) => ({
      data: id === 'old-session' ? missing : makeDetail(current),
      isLoading: false
    }));

    renderPage('/kiosk/part-measurement/self-inspection/record-approvals?sessionId=old-session');
    expect(screen.getByText('検査記録を表示できません。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /L300KP-10/ }));
    expect(screen.getByRole('link', { name: '作業者入力へ' })).toHaveAttribute(
      'href', '/kiosk/part-measurement/self-inspection/sessions/current'
    );
  });

  it('U83: shows final judgements alongside measurements in deletion history', async () => {
    const invalidation = {
      id: 'deleted', productNoSnapshot: 'ORDER-DELETED', invalidatedAt: '2026-08-21T01:02:03.000Z',
      sourceState: 'COMPLETED'
    };
    const templateItem = { measurementLabel: '外径', unit: 'mm' };
    mockUseSelfInspectionInvalidations.mockReturnValue({ data: { invalidations: [invalidation] } });
    mockUseSelfInspectionInvalidation.mockReturnValue({
      data: {
        ...invalidation,
        session: {
          recordApproval: null,
          entries: [{ id: 'operator', entryIndex: 0, values: [{ id: 'v1', templateItemId: 'item', templateItem, value: '11' }] }],
          inspectorEntries: [{ entryIndex: 0, values: [{
            templateItemId: 'item', inspectorValue: '10.8', finalJudgementStatus: 'FINAL_NG',
            judgedAt: '2026-08-21T00:00:00.000Z'
          }] }],
          paperReports: []
        }
      }
    });

    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '削除履歴' }));
    expect(await screen.findByRole('cell', { name: '10.8 / 最終NG' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '最終判定' })).toBeInTheDocument();
    expect(screen.queryByText('承認履歴なし')).not.toBeInTheDocument();
  });

  it('keeps inspector-final records read-only and renders deletion history without approval controls', async () => {
    const inspectorSession = makeSession('inspector-final', {
      decisionWorkflow: 'INSPECTOR_FINAL_JUDGEMENT',
      recordApprovalState: 'inspector_measurement_pending'
    });
    mockUseSelfInspectionRecordApprovals.mockReturnValue({
      data: { sessions: [inspectorSession], listLimit: 200, truncated: false },
      isLoading: false
    });
    mockUseSelfInspectionRecordApprovalSession.mockReturnValue({
      data: makeDetail(inspectorSession),
      isLoading: false
    });

    const invalidation = {
      id: 'invalidation-1',
      itemBusinessKey: 'item-1',
      requestId: 'request-1',
      sessionId: null,
      scheduleRowId: 'schedule-1',
      sourceState: 'NOT_STARTED',
      templateIdSnapshot: 'template-1',
      productNoSnapshot: 'ORDER-DELETED',
      processGroupSnapshot: 'CUTTING',
      resourceCdSnapshot: '581',
      fseibanSnapshot: null,
      fhincdSnapshot: 'FH-1',
      fhinmeiSnapshot: '削除品',
      machineNameSnapshot: null,
      plannedQuantitySnapshot: 1,
      expectedEntryCountSnapshot: 1,
      reason: '日程から除外されたため',
      invalidatedByUsernameSnapshot: 'leader',
      invalidatedByClientDeviceId: 'device-1',
      invalidatedByClientDeviceNameSnapshot: 'Kiosk A',
      invalidatedAt: '2026-08-21T01:02:03.000Z',
      createdAt: '2026-08-21T01:02:03.000Z'
    };
    mockUseSelfInspectionInvalidations.mockReturnValue({
      data: { invalidations: [invalidation], listLimit: 200, truncated: false },
      isLoading: false
    });
    mockUseSelfInspectionInvalidation.mockReturnValue({
      data: { ...invalidation, session: null },
      isLoading: false
    });

    renderPage();
    expect(await screen.findByRole('link', { name: '作業者入力へ' })).toHaveAttribute(
      'href',
      '/kiosk/part-measurement/self-inspection/sessions/inspector-final'
    );
    expect(screen.getByRole('link', { name: '検査員測定へ' })).toHaveAttribute(
      'href',
      '/kiosk/part-measurement/self-inspection/sessions/inspector-final/inspector'
    );
    expect(screen.queryByRole('link', { name: '検査員画面' })).not.toBeInTheDocument();
    expect(screen.queryByText('検査員最終判定フロー（閲覧専用）')).not.toBeInTheDocument();
    expect(screen.getAllByText('L300KP-10')).toHaveLength(2);
    expect(screen.getByRole('region', { name: '選択中の検査記録' })).not.toHaveTextContent('機種名');
    expect(screen.queryByRole('button', { name: '承認を開始' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '削除履歴' }));
    expect(await screen.findByText('削除済み・閲覧専用')).toBeInTheDocument();
    expect(screen.getByText('未開始で削除されたため、測定履歴はありません。')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /計測機器の使用前点検必須/ })).not.toBeInTheDocument();
  });
});
