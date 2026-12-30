import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { selfInspectionQueryKeys } from '../../api/queryKeys/selfInspection';
import { KioskHeader } from '../../components/kiosk/KioskHeader';
import { FingerPointerProvider, useFingerInput } from '../../features/kiosk/finger-pointer/FingerPointer';
import { handLandmarks } from '../../features/part-measurement/__tests__/handLandmarksFixture';
import { templateItemToDrawingPoint } from '../../features/part-measurement/inspection-drawing/markerNumbering';
import { SelfInspectionFingerInput } from '../../features/part-measurement/SelfInspectionFingerInput';

import { KioskSelfInspectionPage } from './KioskSelfInspectionPage';
import { KioskSelfInspectionSessionPage } from './KioskSelfInspectionSessionPage';

import type {
  PartMeasurementTemplateItemDto,
  SelfInspectionEntryValuePayload,
  SelfInspectionLotEntryDto,
  SelfInspectionSessionDetailDto
} from '../../features/part-measurement/types';
import type { NfcEvent } from '../../hooks/useNfcStream';

type Api = typeof import('../../api/client');
const apiMocks = vi.hoisted(() => ({
  nameEnabled: vi.fn(),
  post: vi.fn(),
  getSession: vi.fn<Api['getSelfInspectionSession']>(),
  getInspectorSession: vi.fn<Api['getSelfInspectionInspectorMeasurementSession']>(),
  resolveSession: vi.fn<Api['resolveOrCreateSelfInspectionSession']>(),
  resolveTag: vi.fn<Api['resolveSelfInspectionNfcTagUid']>(),
  authenticate: vi.fn<Api['authenticateSelfInspectionMeasurementActor']>(),
  getPolicy: vi.fn<Api['getSelfInspectionRegistrationPolicy']>(),
  createEntry: vi.fn<Api['createSelfInspectionEntry']>(),
  updateEntry: vi.fn<Api['updateSelfInspectionEntry']>(),
  upsertDraft: vi.fn<Api['upsertSelfInspectionDraftEntry']>(),
  createInspectorEntry: vi.fn<Api['createSelfInspectionInspectorEntry']>(),
  updateInspectorEntry: vi.fn<Api['updateSelfInspectionInspectorEntry']>(),
  saveJudgements: vi.fn<Api['saveSelfInspectionInspectorJudgements']>(),
  complete: vi.fn<Api['completeSelfInspectionSession']>(),
  reset: vi.fn<Api['resetSelfInspectionSession']>()
}));
const nfc = vi.hoisted(() => ({ event: null as NfcEvent | null }));
const handCamera = vi.hoisted(() => vi.fn());
const drawing = vi.hoisted(() => ({ url: null as string | null }));
vi.mock('../../features/part-measurement/useSelfInspectionHandCamera', () => ({
  useSelfInspectionHandCamera: handCamera
}));

vi.mock('../../api/client', async () => {
  const actual = await vi.importActual<Api>('../../api/client');
  return {
    ...actual,
    getResolvedClientKey: () => 'tablet',
    api: { ...actual.api, post: apiMocks.post },
    getSelfInspectionSession: apiMocks.getSession,
    getKioskProductionScheduleResources: async () => ({ resources: [], resourceNameMap: {} }),
    listSelfInspectionSessions: async () => ({ sessions: [], truncated: false, listLimit: 200 }),
    getSelfInspectionInspectorMeasurementSession: apiMocks.getInspectorSession,
    resolveOrCreateSelfInspectionSession: apiMocks.resolveSession,
    resolveSelfInspectionNfcTagUid: apiMocks.resolveTag,
    authenticateSelfInspectionMeasurementActor: apiMocks.authenticate,
    getSelfInspectionRegistrationPolicy: apiMocks.getPolicy,
    createSelfInspectionEntry: apiMocks.createEntry,
    updateSelfInspectionEntry: apiMocks.updateEntry,
    upsertSelfInspectionDraftEntry: apiMocks.upsertDraft,
    createSelfInspectionInspectorEntry: apiMocks.createInspectorEntry,
    updateSelfInspectionInspectorEntry: apiMocks.updateInspectorEntry,
    saveSelfInspectionInspectorJudgements: apiMocks.saveJudgements,
    completeSelfInspectionSession: apiMocks.complete,
    resetSelfInspectionSession: apiMocks.reset
  };
});

vi.mock('../../api/hooks', async () => {
  const actual = await vi.importActual<typeof import('../../api/hooks')>('../../api/hooks');
  return {
    ...actual,
    useKioskConfig: () => ({ data: apiMocks.nameEnabled() }),
    useKioskEmployees: () => ({ data: [
      { id: 'employee-1', displayName: '検査 太郎', department: '製造部', section: '機械課' },
      { id: 'employee-2', displayName: '別拠点', department: '仙台 製造部', section: '機械課' },
      { id: 'employee-3', displayName: '別部署', department: '製造部', section: '組立課' }
    ] }),
    useSelfInspectionRegistrationPolicy: () =>
      actual.useSelfInspectionRegistrationPolicy({ refetchIntervalMs: false })
  };
});
vi.mock('../../hooks/useNfcStream', () => ({
  useNfcStream: (enabled: boolean) => enabled ? nfc.event : null
}));
vi.mock('../../features/part-measurement/usePartMeasurementDrawingBlobUrl', async () => {
  const actual = await vi.importActual<
    typeof import('../../features/part-measurement/usePartMeasurementDrawingBlobUrl')
  >('../../features/part-measurement/usePartMeasurementDrawingBlobUrl');
  return { ...actual, usePartMeasurementDrawingBlobUrl: () => ({ blobUrl: drawing.url, error: null }) };
});

const timestamp = '2026-10-01T00:00:00.000Z';
const numericItem: PartMeasurementTemplateItemDto = {
  id: 'diameter', sortOrder: 0, datumSurface: 'A', measurementPoint: '外径',
  measurementLabel: '外径', displayMarker: '1', unit: 'mm', allowNegative: false,
  decimalPlaces: 2, markerXRatio: null, markerYRatio: null,
  nominalValue: '10', lowerLimit: '9.90', upperLimit: '10.10', valueKind: 'numeric'
};
const judgementItem: PartMeasurementTemplateItemDto = {
  ...numericItem, id: 'thread', sortOrder: 1, measurementPoint: '管用ネジ',
  measurementLabel: '管用ネジ', displayMarker: '2', valueKind: 'judgement',
  nominalValue: null, lowerLimit: null, upperLimit: null
};

function buildEntry(value = '10.00', judgement: 'PASS' | 'FAIL' = 'PASS'): SelfInspectionLotEntryDto {
  return {
    id: 'entry-1', entryIndex: 0, entrySlotKind: 'single', entrySlotLabel: '1',
    persistenceStatus: 'confirmed', createdByEmployeeId: 'employee-1',
    createdByEmployeeNameSnapshot: '検査 太郎', measuringInstrumentId: null,
    measuringInstrumentManagementNumberSnapshot: null, measuringInstrumentNameSnapshot: null,
    measuringInstrumentTagUidSnapshot: null, instrumentUsages: [],
    createdAt: timestamp, updatedAt: timestamp,
    values: [
      { templateItemId: 'diameter', value },
      { templateItemId: 'thread', value: null, judgementResult: judgement }
    ].map((row, index) => ({
      ...row, id: `value-${index}`, reviewStatus: 'NOT_REQUIRED',
      outOfToleranceAcknowledgedAt: null, approvedAt: null,
      approvedByUserId: null, approvedByUsername: null, approvalComment: null
    }))
  };
}

function buildSession(entry?: SelfInspectionLotEntryDto): SelfInspectionSessionDetailDto {
  return {
    id: 'session-1', sessionBusinessKey: 'business-1', templateId: 'template-1',
    templateName: '軸検査', productNo: 'ORDER-100', fseiban: 'SERIAL-100',
    fhincd: 'PART-100', fhinmei: '主軸', processGroup: 'cutting', resourceCd: 'R001',
    scheduleRowId: 'schedule-1', machineName: '旋盤', plannedQuantity: 1,
    expectedEntryCount: 1, requiredEntryCount: 1, completedEntryCount: entry ? 1 : 0,
    pendingReviewCount: 0, participantEmployeeNames: entry ? ['検査 太郎'] : [],
    selfInspectionMode: 'single', selfInspectionFixedCount: null, selfInspectionSampleSize: null,
    status: entry ? 'in_progress' : 'not_started', startedAt: timestamp, completedAt: null,
    recordApprovalRequiredAt: null, recordApprovalWorkflowStartedAt: null,
    decisionWorkflow: 'LEGACY_RECORD_APPROVAL', inspectorRemeasurementRequiredAt: null,
    inspectorMeasurementState: 'not_required', inspectorRequiredEntryCount: 0,
    inspectorCompletedRequiredEntryCount: 0, inspectorMissingRequiredEntryCount: 0,
    inspectorIncompleteValueEntryCount: 0, updatedAt: timestamp, recordApproval: null,
    template: {
      id: 'template-1', fhincd: 'PART-100', resourceCd: 'R001', processGroup: 'cutting',
      templateScope: 'three_key', candidateFhinmei: null, name: '軸検査', version: 1,
      isActive: true, selfInspectionMode: 'single', selfInspectionFixedCount: null,
      selfInspectionSampleSize: null, visualTemplateId: null, visualTemplate: null,
      siblingGroupId: null, siblingGroup: null, items: [numericItem, judgementItem]
    },
    entries: entry ? [{ ...entry, values: [] }] : [], focusedEntry: entry ?? null
  };
}

function measurementValues(value: string, judgement: 'PASS' | 'FAIL' = 'PASS'): SelfInspectionEntryValuePayload[] {
  return [
    { templateItemId: 'diameter', value, outOfToleranceAcknowledged: undefined },
    { templateItemId: 'thread', judgementResult: judgement }
  ];
}

const basePath = '/kiosk/part-measurement/self-inspection';
const locationSpy: { state: unknown } = { state: null };
function LocationSpy() {
  locationSpy.state = useLocation().state;
  return null;
}
// 使用前点検の画面の代わり。点検後に「同じ人で戻った」ときの、画面の移動に付く状態をそのまま持ち回る。
function BorrowStub() {
  const { state } = useLocation();
  return <>
    <Link to={`${basePath}/sessions/session-1/inspector`}>使用前点検から戻る</Link>
    <Link to={`${basePath}/sessions/session-2/inspector`}>別の検査を開く</Link>
    <Link to={basePath}>自主検査一覧に戻る</Link>
    <Link to={`${basePath}/sessions/session-1`} state={state}>同じ人で作業者の画面へ戻る</Link>
    <Link to={`${basePath}/sessions/session-1/inspector`} state={state}>同じ人で検査員の画面へ戻る</Link>
    <Link to={`${basePath}/sessions/session-2/inspector`} state={state}>同じ人で別の検査へ</Link>
  </>;
}
let serverSession: SelfInspectionSessionDetailDto;
let queryClient: QueryClient;

function pageTree(path = `${basePath}/sessions/session-1`, dock = false, nameAuthDevice?: boolean) {
  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <FingerPointerProvider>
          {dock && <KioskHeader clientKey="test" clientId="id" pathname={path} navTabOrder={[]} />}
        <LocationSpy />
        <Routes>
          <Route path="/kiosk/instruments/borrow" element={<BorrowStub />} />
          <Route path={basePath} element={<>
            <KioskSelfInspectionPage />
            <Link to={`${basePath}/sessions/session-1/inspector`}>元の検査を開く</Link>
          </>} />
          <Route path={`${basePath}/start`} element={<KioskSelfInspectionSessionPage />} />
          <Route path={`${basePath}/sessions/:sessionId`} element={<KioskSelfInspectionSessionPage />} />
          <Route path={`${basePath}/sessions/:sessionId/inspector`} element={<>
            <KioskSelfInspectionSessionPage mode="inspector" nameAuthDevice={nameAuthDevice} />
            <Link to={`${basePath}/sessions/session-1/inspector`}>元の検査を開く</Link>
          </>} />
        </Routes>
        </FingerPointerProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function renderPage(path?: string) {
  return render(pageTree(path));
}

// Flush query/mutation notifications and their React effects, without reaching the 400 ms autosave.
async function settle() {
  for (let step = 0; step < 4; step += 1) {
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  }
}

async function openAuthenticated(mode: 'operator' | 'inspector' = 'operator') {
  nfc.event = { uid: 'employee-tag', timestamp };
  renderPage(`${basePath}/sessions/session-1${mode === 'inspector' ? '/inspector' : ''}`);
  await settle();
  expect(screen.getByText(`現在の${mode === 'inspector' ? '検査員' : '測定者'}: 検査 太郎`)).toBeInTheDocument();
  expect(apiMocks.authenticate).toHaveBeenCalledWith('session-1', {
    employeeTagUid: 'employee-tag', measurementMode: mode
  });
}

function enterMeasurements(value = '10.05', judgement: 'OK' | 'NG' = 'OK') {
  fireEvent.change(screen.getByRole('textbox', { name: /測定値/ }), { target: { value } });
  fireEvent.click(within(screen.getByRole('list', { name: '測定点一覧' })).getByRole('button', { name: /管用ネジ/ }));
  fireEvent.click(within(screen.getByRole('group', { name: '管用ネジの判定' })).getByRole('button', { name: judgement }));
}

async function enterInspectorBorrow(entry?: SelfInspectionLotEntryDto) {
  serverSession = {
    ...buildSession(entry), decisionWorkflow: 'INSPECTOR_FINAL_JUDGEMENT',
    inspectorSlotStates: [{ entryIndex: 0, operatorState: 'confirmed', inspectorState: 'in_progress' }]
  };
  nfc.event = { uid: 'employee-tag', timestamp };
  const path = `${basePath}/sessions/session-1/inspector`;
  const view = renderPage(path);
  await settle();
  enterMeasurements('10.06');
  apiMocks.resolveTag.mockResolvedValueOnce({
    kind: 'instrument', instrument: {
      id: 'instrument-1', tagUid: 'instrument-tag', name: 'マイクロメータ', managementNumber: 'M001'
    }
  });
  nfc.event = { uid: 'instrument-tag', timestamp };
  view.rerender(pageTree(path));
  await settle();
  nfc.event = { uid: 'employee-tag', timestamp };
}

describe('KioskSelfInspectionSessionPage characterization', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('navigator', Object.create(navigator, {
      mediaDevices: { value: { enumerateDevices: vi.fn().mockResolvedValue([{ kind: 'videoinput', deviceId: 'usb' }]) } }
    }));
    vi.useFakeTimers();
    vi.setSystemTime(new Date(timestamp));
    nfc.event = null;
    drawing.url = null;
    serverSession = buildSession();
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: Infinity, refetchOnWindowFocus: false },
        mutations: { retry: false, gcTime: Infinity }
      }
    });
    apiMocks.getSession.mockImplementation(async () => serverSession);
    apiMocks.getInspectorSession.mockImplementation(async (id) => ({ ...serverSession, id }));
    apiMocks.getPolicy.mockResolvedValue({
      key: 'default', requireMeasuringInstrumentTag: false, updatedAt: null, updatedBy: null
    });
    apiMocks.resolveTag.mockResolvedValue({
      kind: 'employee', employee: { id: 'employee-1', displayName: '検査 太郎', nfcTagUid: 'employee-tag' }
    });
    apiMocks.authenticate.mockImplementation(async (_id, body) => ({
      id: 'auth-1', measurementMode: body.measurementMode,
      employee: { id: 'employee-1', employeeCode: 'E001', displayName: '検査 太郎' },
      authenticatedAt: timestamp
    }));
    apiMocks.createEntry.mockResolvedValue(buildEntry('10.05'));
    apiMocks.updateEntry.mockResolvedValue(buildEntry('10.05'));
    apiMocks.upsertDraft.mockResolvedValue({ ...buildEntry(), persistenceStatus: 'draft' });
  });

  afterEach(() => {
    cleanup();
    queryClient.clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  describe('finger input', () => {
    const hit = vi.fn();
    const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');

    beforeEach(() => {
      handCamera.mockReturnValue({});
      vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
      Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: hit });
    });
    afterEach(() => {
      vi.mocked(performance.now).mockRestore();
      if (original) Object.defineProperty(document, 'elementFromPoint', original);
      else Reflect.deleteProperty(document, 'elementFromPoint');
    });

    function frame(target: Element | null, ratio = 1, x = 0.5, fist = false) {
      const joints: Record<number, { x: number; y: number }> = { 5: { x: 0.4, y: 0.65 }, 17: { x: 0.6, y: 0.65 }, 9: { x: 0.5, y: 0.6 } };
      for (const i of [8, 12, 16, 20]) {
        joints[i - 2] = { x: 0.5, y: 0.6 };
        joints[i] = { x: 0.5, y: fist ? 0.7 : 0.4 };
      }
      joints[8] = { x, y: fist || ratio < 0.22 ? 0.7 : 0.4 };
      joints[4] = { x: x + 0.2 * ratio, y: joints[8].y };
      // つまむと親指の先は人差し指の第2関節の近くに来る。
      if (ratio < 0.22) joints[6] = { x, y: 0.65 };
      const hand = handLandmarks({ x: 0.5, y: 0.8 }, joints);
      if (target) target.getBoundingClientRect = () => new DOMRect(450, 300, 100, 60);
      hit.mockReturnValue(target);
      // 同じ形が2コマ続いたときだけ切り替わるので、1回の指定で2コマ与える。
      for (let i = 0; i < 2; i += 1) {
        act(() => {
          handCamera.mock.lastCall![0]({ landmarks: [hand], handedness: [[{ categoryName: 'Left' }]] });
        });
      }
    }

    function fistThenPalm(delay = 301) {
      frame(null, 1, 0.5, true);
      expect(document.querySelector('[data-finger-value]')).toBeNull();
      act(() => { vi.advanceTimersByTime(1000); });
      frame(null);
      expect(document.querySelector('[data-finger-value]')).not.toBeNull();
      act(() => { vi.advanceTimersByTime(delay); });
    }

    async function openBoard(delay = 301) {
      await openAuthenticated();
      expect(handCamera).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: '指で入力 OFF' }));
      const field = screen.getByRole('textbox', { name: /測定値/ });
      fistThenPalm(delay);
      expect(hit).toHaveBeenCalled();
      return field;
    }

    it('shares one camera and switch between the dock and session, including workbench exclusion', async () => {
      nfc.event = { uid: 'employee-tag', timestamp };
      render(pageTree(undefined, true));
      await settle();
      const [dock, session] = screen.getAllByRole('button', { name: '指で入力 OFF' });
      fireEvent.click(screen.getByRole('button', { name: '手元カメラ OFF' }));
      fireEvent.click(dock);
      expect(screen.getByRole('button', { name: '手元カメラ OFF' })).toHaveAttribute('aria-pressed', 'false');
      expect(session).toHaveAttribute('aria-pressed', 'true');
      expect(document.querySelectorAll('video')).toHaveLength(1);
      fireEvent.click(session);
      expect(dock).toHaveAttribute('aria-pressed', 'false');
      fireEvent.click(session);
      expect(dock).toHaveTextContent('指で入力 ON');
      fireEvent.click(dock);
      expect(session).toHaveTextContent('指で入力 OFF');
      expect(document.querySelector('video')).toBeNull();
    });

    it('keeps general clicks outside the open board from reaching the page', async () => {
      await openBoard();
      const reset = screen.getByRole('button', { name: '初期化' });
      frame(reset);
      frame(reset, 0.15);
      expect(screen.queryByRole('dialog')).toBeNull();
      frame(null, 1, 0.5, true);
      expect(document.querySelector('[data-finger-value]')).toBeNull();
      frame(reset);
      frame(reset, 0.15);
      expect(screen.queryByRole('dialog')).toBeNull();
      frame(reset);
      frame(reset, 0.15);
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('hides the toggle when there is only audio input', async () => {
      vi.mocked(navigator.mediaDevices.enumerateDevices).mockResolvedValue([{ kind: 'audioinput' } as MediaDeviceInfo]);
      nfc.event = { uid: 'employee-tag', timestamp };
      render(pageTree(undefined, true));
      await settle();
      expect(screen.getByRole('button', { name: '手元カメラ OFF' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /指で入力/ })).toBeNull();
    });

    it.each(['lost', 'expired', 'moved'])('disarms the first red pinch when %s', async (reason) => {
      await openBoard();
      const low = document.querySelector('[data-finger-value="9.88"]')!;
      frame(low, 0.15);
      expect(low).toHaveClass('outline');
      if (reason === 'lost') {
        act(() => { handCamera.mock.lastCall![0]({ landmarks: [] }); });
        act(() => { vi.advanceTimersByTime(500); });
        frame(low, 0.15);
      } else if (reason === 'expired') {
        frame(low);
        act(() => { vi.advanceTimersByTime(3000); });
      } else {
        frame(document.querySelector('[data-finger-value="10.00"]'));
      }
      expect(low).not.toHaveClass('outline');
      frame(low);
      frame(low, 0.15);
      expect(low).toHaveClass('outline');
      expect(screen.getByRole('textbox', { name: /測定値/ })).toHaveValue('');
    });

    it('ignores a grip starting within 300 ms after fist and palm, then closes on a fist', async () => {
      await openBoard(300);
      const nominal = document.querySelector('[data-finger-value="10.00"]')!;
      frame(nominal, 0.15);
      act(() => { vi.advanceTimersByTime(500); });
      frame(nominal, 0.15);
      expect(nominal).toBeInTheDocument();
      expect(screen.getByRole('textbox', { name: /測定値/ })).toHaveValue('');
      frame(null, 1, 0.5, true);
      expect(nominal).not.toBeInTheDocument();
    });

    it.each(['session', 'entry', 'point', 'blocked', 'missing'])('clears board and gesture on %s without remounting video', async (change) => {
      const point = templateItemToDrawingPoint(numericItem);
      const props = {
        scopeKey: 's:0', blocked: false, point, item: numericItem, onOpen: vi.fn(), onCommit: vi.fn()
      };
      const changed = {
        ...props,
        scopeKey: change === 'session' ? 't:0' : change === 'entry' ? 's:1' : 's:0',
        blocked: change === 'blocked',
        point: change === 'missing' ? null : change === 'point' ? { ...point, id: 'other' } : point
      };
      function Enable() {
        const finger = useFingerInput()!;
        return <button onClick={() => finger.setEnabled(true)}>ON</button>;
      }
      const tree = (input: typeof changed) => (
        <MemoryRouter><FingerPointerProvider><Enable /><SelfInspectionFingerInput {...input} /></FingerPointerProvider></MemoryRouter>
      );
      const view = render(tree(props));
      await settle();
      fireEvent.click(screen.getByText('ON'));
      const video = view.container.querySelector('video');
      fistThenPalm();
      expect(props.onOpen).toHaveBeenCalledTimes(1);
      frame(document.querySelector('[data-finger-value="9.88"]'), 0.15);
      view.rerender(tree(changed));
      expect(view.container.querySelector('video')).toBe(video);
      expect(document.querySelector('[data-finger-value]')).toBeNull();
      frame(null, 1, 0.5, true);
      view.rerender(tree(props));
      frame(null);
      expect(document.querySelector('[data-finger-value]')).toBeNull();
      fistThenPalm();
      frame(document.querySelector('[data-finger-value="9.88"]'), 0.15);
      expect(props.onCommit).not.toHaveBeenCalled();
    });

    it('keeps the camera mounted and ignores gestures during reset confirmation', async () => {
      await openBoard();
      const video = document.querySelector('video');
      expect(video).not.toBeNull();
      fireEvent.click(screen.getByRole('button', { name: '初期化' }));
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      frame(null, 1, 0.5, true);
      frame(null);
      expect(document.querySelector('[data-finger-value]')).toBeNull();
      expect(document.querySelector('video')).toBe(video);
    });

    it('selects a range before committing an exact value', async () => {
      serverSession.template.items[0] = { ...numericItem, lowerLimit: '9.50', upperLimit: '10.50' };
      await openBoard();
      const ranges = document.querySelectorAll('[data-finger-value]');
      expect(ranges).toHaveLength(3);
      frame(ranges[1], 0.15);
      const nominal = document.querySelector('[data-finger-value="10.00"]')!;
      expect(nominal).toBeInTheDocument();
      frame(nominal);
      act(() => { vi.advanceTimersByTime(301); });
      frame(nominal, 0.15);
      expect(screen.getByRole('group', { name: '管用ネジの判定' })).toBeInTheDocument();
    });

    it('holds the aim while pinching, requires two distinct pinches of the same red value and advances via the guide', async () => {
      const field = await openBoard();
      const low = document.querySelector('[data-finger-value="9.88"]')!;
      const high = document.querySelector('[data-finger-value="10.12"]')!;
      frame(low);
      frame(low, 0.15);
      const before = hit.mock.lastCall;
      frame(low, 0.15, 0.2);
      expect(hit.mock.lastCall).toEqual(before);
      frame(high);
      frame(high, 0.15);
      frame(high, 0.15);
      expect(field).toHaveValue('');
      frame(high, 0.3);
      frame(high, 0.2);
      expect(field).toHaveValue('');
      frame(high, 0.42);
      frame(high, 0.15);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(screen.getByRole('group', { name: '管用ネジの判定' })).toBeInTheDocument();
      fireEvent.click(within(screen.getByRole('list', { name: '測定点一覧' })).getByRole('button', { name: /外径/ }));
      expect(screen.getByRole('textbox', { name: /測定値/ })).toHaveValue('10.12');
      expect(screen.getByText('公差外で確認済み')).toBeInTheDocument();
    });

    it('closes after four seconds without a hand and switches cameras exclusively', async () => {
      await openBoard();
      act(() => { vi.advanceTimersByTime(4000); });
      expect(document.querySelector('[data-finger-value]')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: '手元カメラ OFF' }));
      expect(screen.getByRole('button', { name: '手元カメラ ON' })).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(screen.getByRole('button', { name: '指で入力 OFF' }));
      expect(screen.getByRole('button', { name: '手元カメラ OFF' })).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByRole('button', { name: '指で入力 ON' })).toHaveAttribute('aria-pressed', 'true');
    });

    it('commits with a bent index finger and opens the next guided point for NG', async () => {
      serverSession.template.items.push({ ...numericItem, id: 'last', sortOrder: 2, displayMarker: '3' });
      await openBoard();
      const nominal = document.querySelector('[data-finger-value="10.00"]')!;
      frame(nominal);
      frame(nominal, 0.2);
      expect(screen.getByRole('group', { name: '管用ネジの判定' })).toBeInTheDocument();
      fistThenPalm();
      const ng = document.querySelector('[data-finger-value="FAIL"]');
      expect(ng).toHaveTextContent('NG');
      frame(ng!, 0.1);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(screen.getByRole('textbox', { name: /測定値/ })).toBeInTheDocument();
    });
  });

  it('loads the default operator route and shows the item list and NFC-gated actions', async () => {
    serverSession = {
      ...serverSession, selfInspectionMode: 'full', plannedQuantity: 3,
      expectedEntryCount: 3, requiredEntryCount: 3,
      template: { ...serverSession.template, selfInspectionMode: 'full' }
    };
    let resolveSession!: (session: SelfInspectionSessionDetailDto) => void;
    apiMocks.getSession.mockReturnValue(new Promise((resolve) => { resolveSession = resolve; }));
    renderPage(`${basePath}/sessions/session-1?entryIndex=2`);
    expect(screen.getByText('読込中…')).toBeInTheDocument();
    await act(async () => { resolveSession(serverSession); });
    await settle();

    expect(apiMocks.getSession).toHaveBeenCalledWith('session-1', { entryIndex: 2 });
    expect(apiMocks.getInspectorSession).not.toHaveBeenCalled();
    expect(screen.getByText('製造order: ORDER-100')).toBeInTheDocument();
    expect(screen.getByText('FHINCD: PART-100')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '測定者NFCタグをスキャン' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '指で入力 OFF' })).toBeDisabled();
    const list = screen.getByRole('list', { name: '測定点一覧' });
    expect(within(list).getAllByRole('button')).toHaveLength(2);
    expect(within(list).getByRole('button', { name: /外径/ })).toBeDisabled();
    expect(within(list).getByRole('button', { name: /管用ネジ/ })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: /測定値/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: '入力を保存' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '自主検査を完了' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '初期化' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '一覧へ' })).toBeEnabled();
    expect(screen.getByText('図面がありません。')).toBeInTheDocument();
  });

  it.each([404, 500])('U116: shows an initial session request failure (%i) and allows returning to the list', async (status) => {
    apiMocks.getSession.mockRejectedValue({ response: { status } });
    renderPage();
    await settle();
    expect(queryClient.getQueryState(selfInspectionQueryKeys.session('session-1', 0))?.status).toBe('error');
    expect(apiMocks.getSession).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert')).toHaveTextContent('検査記録を表示できません。');
    expect(screen.queryByText('読込中…')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '入力を保存' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '一覧へ' }));
    expect(screen.getByRole('heading', { name: '自主検査' })).toBeInTheDocument();
  });

  it('shows a start API error after resolving the URL start parameters', async () => {
    apiMocks.resolveSession.mockRejectedValue({ isAxiosError: true, response: { data: { message: '開始できません' } } });
    const params = new URLSearchParams({
      templateId: 'template-1', productNo: 'ORDER-100', resourceCd: 'R001',
      fhincd: 'PART-100', fhinmei: '主軸', scheduleRowId: 'schedule-1',
      fseiban: 'SERIAL-100', processGroup: 'grinding', machineName: '研削盤'
    });
    renderPage(`${basePath}/start?${params}`);
    await settle();
    expect(apiMocks.resolveSession).toHaveBeenCalledWith(Object.fromEntries(params));
    expect(screen.getByText('開始できません')).toBeInTheDocument();
    expect(apiMocks.getSession).not.toHaveBeenCalled();
  });

  it('入力欄に触れた後に図面の用意ができても、表示中の測定点が変わらない', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const originalScrollTo = Element.prototype.scrollTo;
    Element.prototype.scrollTo = () => {};
    serverSession.template.visualTemplate = {
      drawingImageRelativePath: 'drawing.png'
    } as SelfInspectionSessionDetailDto['template']['visualTemplate'];
    nfc.event = { uid: 'employee-tag', timestamp };
    const view = renderPage();
    await settle();
    const input = screen.getByRole('textbox', { name: /測定値/ });
    fireEvent.pointerDown(input);
    fireEvent.change(input, { target: { value: '10.05' } });
    drawing.url = 'blob:drawing';
    view.rerender(pageTree());
    await settle();
    expect(document.querySelector('img[src="blob:drawing"]')).not.toBeNull();
    expect(screen.getByRole('textbox', { name: /測定値/ })).toHaveValue('10.05');
    expect(screen.queryByRole('group', { name: '管用ネジの判定' })).toBeNull();
    Element.prototype.scrollTo = originalScrollTo;
  });

  it('creates an entry with numeric text and a PASS judgement, then disables save', async () => {
    await openAuthenticated();
    enterMeasurements();
    expect(screen.getByRole('button', { name: '入力を保存' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '入力を保存' }));
    await settle();
    expect(apiMocks.createEntry).toHaveBeenCalledExactlyOnceWith('session-1', {
      entryIndex: 0, measurementActorAuthenticationId: 'auth-1',
      measuringInstrumentTagUid: null, values: measurementValues('10.05')
    });
    expect(apiMocks.updateEntry).not.toHaveBeenCalled();
    expect(apiMocks.upsertDraft).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '入力を保存' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '自主検査を完了' })).toBeEnabled();
    expect(within(screen.getByRole('list', { name: '測定点一覧' })).getByRole('button', { name: /外径/ })).toHaveTextContent('10.05');
  });

  it('updates a saved entry using its timestamp and a FAIL judgement', async () => {
    serverSession = buildSession(buildEntry());
    apiMocks.updateEntry.mockResolvedValue(buildEntry('10.05', 'FAIL'));
    await openAuthenticated();
    expect(screen.getByRole('textbox', { name: /測定値/ })).toHaveValue('10.00');
    enterMeasurements('10.05', 'NG');
    fireEvent.click(screen.getByRole('button', { name: '入力を保存' }));
    await settle();
    expect(apiMocks.updateEntry).toHaveBeenCalledExactlyOnceWith('session-1', 'entry-1', {
      measurementActorAuthenticationId: 'auth-1', measuringInstrumentTagUid: null,
      ifUnmodifiedSince: timestamp, values: measurementValues('10.05', 'FAIL')
    });
    expect(apiMocks.createEntry).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '入力を保存' })).toBeDisabled();
  });

  it('flushes an unsent autosave when leaving the session', async () => {
    await openAuthenticated();
    enterMeasurements();
    expect(apiMocks.upsertDraft).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '一覧へ' }));
    await settle();
    expect(screen.getByRole('heading', { name: '自主検査', exact: true })).toBeInTheDocument();
    expect(apiMocks.upsertDraft).toHaveBeenCalledExactlyOnceWith('session-1', expect.objectContaining({
      values: measurementValues('10.05')
    }));
  });

  it('does not autosave an existing draft just because an employee authenticated', async () => {
    serverSession = buildSession({ ...buildEntry(), persistenceStatus: 'draft' });
    await openAuthenticated();
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(apiMocks.upsertDraft).not.toHaveBeenCalled();
  });

  it('shows an unsynced correction after an autosaved entry is confirmed', async () => {
    await openAuthenticated();
    enterMeasurements();
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    await settle();
    fireEvent.click(screen.getByRole('button', { name: '入力を保存' }));
    await settle();
    fireEvent.click(within(screen.getByRole('list', { name: '測定点一覧' })).getByRole('button', { name: /外径/ }));
    enterMeasurements('10.06');
    expect(screen.getByText('下書き 未同期')).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(apiMocks.upsertDraft).toHaveBeenCalledTimes(1);
  });

  it('keeps the latest employee when an older authentication responds last', async () => {
    const authentication = apiMocks.authenticate.getMockImplementation()!;
    let release!: () => void;
    apiMocks.authenticate.mockImplementationOnce(async (id, body) => {
      await new Promise<void>((resolve) => { release = resolve; });
      return authentication(id, body);
    });
    apiMocks.authenticate.mockResolvedValueOnce({
      id: 'auth-2', measurementMode: 'operator', authenticatedAt: timestamp,
      employee: { id: 'employee-2', employeeCode: 'E002', displayName: '検査 次郎' }
    });
    nfc.event = { uid: 'employee-tag', timestamp };
    const view = renderPage();
    await settle();
    nfc.event = { uid: 'employee-tag-2', timestamp };
    view.rerender(pageTree());
    await settle();
    await act(async () => { release(); });
    await settle();
    expect(screen.getByText('現在の測定者: 検査 次郎')).toBeInTheDocument();
    enterMeasurements();
    fireEvent.click(screen.getByRole('button', { name: '入力を保存' }));
    await settle();
    expect(apiMocks.createEntry).toHaveBeenCalledWith('session-1', expect.objectContaining({
      measurementActorAuthenticationId: 'auth-2'
    }));
  });

  it.each([false, true])('saves the restored inspector correction against the new revision (existing entry: %s)', async (existing) => {
    await enterInspectorBorrow(existing ? buildEntry() : undefined);
    const updatedAt = '2026-10-01T00:01:00.000Z';
    const afterInspection = { ...buildEntry(), updatedAt, values: existing ? buildEntry().values : [] };
    serverSession = { ...serverSession, entries: [{ ...afterInspection, values: [] }], focusedEntry: afterInspection };
    apiMocks.updateInspectorEntry.mockImplementation(async (_sessionId, _entryId, body) => {
      expect(body.ifUnmodifiedSince).toBe(updatedAt);
      const savedEntry = { ...buildEntry('10.06'), updatedAt: '2026-10-01T00:02:00.000Z' };
      serverSession = { ...serverSession, entries: [{ ...savedEntry, values: [] }], focusedEntry: savedEntry };
      return savedEntry;
    });
    let finishRefresh!: (session: SelfInspectionSessionDetailDto) => void;
    apiMocks.getInspectorSession.mockReturnValueOnce(new Promise((resolve) => { finishRefresh = resolve; }));
    fireEvent.click(screen.getByRole('link', { name: '使用前点検から戻る' }));
    await settle();
    expect(screen.getByRole('button', { name: '入力を保存' })).toBeDisabled();
    await act(async () => { finishRefresh(serverSession); });
    await settle();
    const save = screen.getByRole('button', { name: '入力を保存' });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await settle();
    expect(apiMocks.updateInspectorEntry).toHaveBeenCalledExactlyOnceWith('session-1', 'entry-1', expect.objectContaining({
      ifUnmodifiedSince: updatedAt, values: measurementValues('10.06')
    }));
    expect(save).toBeDisabled();
  });

  it.each(['自主検査一覧に戻る', '別の検査を開く'])('discards the borrow draft when leaving via %s', async (link) => {
    await enterInspectorBorrow(buildEntry());
    fireEvent.click(screen.getByRole('link', { name: link }));
    await settle();
    fireEvent.click(screen.getByRole('link', { name: '元の検査を開く' }));
    await settle();
    expect(screen.getByRole('textbox', { name: /測定値/ })).toHaveValue('10.00');
  });

  it('hides final judgement actions for a legacy inspector session', async () => {
    const entry = buildEntry();
    entry.values[0] = { ...entry.values[0], operatorReviewStatus: 'PENDING' };
    serverSession = {
      ...buildSession(entry), inspectorMeasurementState: 'complete',
      inspectorSlotStates: [{ entryIndex: 0, operatorState: 'confirmed', inspectorState: 'in_progress' }]
    };
    await openAuthenticated('inspector');
    expect(screen.getByRole('button', { name: '指で入力 OFF' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /最終判定/ })).not.toBeInTheDocument();
  });

  it('autosaves against its own last saved draft revision after a background refresh', async () => {
    const firstDraft = { ...buildEntry('10.05'), persistenceStatus: 'draft' as const };
    apiMocks.upsertDraft.mockResolvedValueOnce(firstDraft).mockRejectedValueOnce({ response: { status: 409 } });
    await openAuthenticated();
    enterMeasurements();
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    await settle();
    expect(apiMocks.upsertDraft).toHaveBeenNthCalledWith(1, 'session-1', expect.objectContaining({
      ifUnmodifiedSince: null, values: measurementValues('10.05')
    }));

    fireEvent.click(within(screen.getByRole('list', { name: '測定点一覧' })).getByRole('button', { name: /外径/ }));
    enterMeasurements('10.06');
    serverSession = buildSession({ ...buildEntry('10.07'), persistenceStatus: 'draft',
      updatedAt: '2026-08-21T00:10:00.000Z' });
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.sessionEntriesAll('session-1') });
    });
    await settle();
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    await settle();
    expect(apiMocks.upsertDraft).toHaveBeenNthCalledWith(2, 'session-1', expect.objectContaining({
      ifUnmodifiedSince: firstDraft.updatedAt, values: measurementValues('10.06')
    }));
    expect(screen.getByText('下書き 未同期')).toBeInTheDocument();
  });

  it('requires confirmation before saving an out-of-tolerance value with acknowledgement', async () => {
    serverSession = buildSession(buildEntry());
    const saved = buildEntry('10.20');
    saved.values[0] = { ...saved.values[0], reviewStatus: 'PENDING', outOfToleranceAcknowledgedAt: timestamp };
    apiMocks.updateEntry.mockResolvedValue(saved);
    await openAuthenticated();
    fireEvent.change(screen.getByRole('textbox', { name: /測定値/ }), { target: { value: '10.20' } });
    expect(screen.getByRole('button', { name: '入力を保存' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '公差外のまま進む' }));
    const dialog = screen.getByRole('dialog', { name: '公差外の測定値です' });
    fireEvent.click(within(dialog).getByRole('button', { name: '公差外のまま進む' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('公差外で確認済み')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '入力を保存' }));
    await settle();
    expect(apiMocks.updateEntry).toHaveBeenCalledExactlyOnceWith('session-1', 'entry-1', {
      measurementActorAuthenticationId: 'auth-1', measuringInstrumentTagUid: null,
      ifUnmodifiedSince: timestamp,
      values: [
        { templateItemId: 'diameter', value: '10.20', outOfToleranceAcknowledged: true },
        { templateItemId: 'thread', judgementResult: 'PASS' }
      ]
    });
  });

  it('audit: requires fresh acknowledgement for a changed NG value after switching slots', async () => {
    const first = buildEntry('10.20');
    first.values[0] = { ...first.values[0], reviewStatus: 'PENDING', outOfToleranceAcknowledgedAt: timestamp };
    serverSession = {
      ...buildSession(first), selfInspectionMode: 'full', plannedQuantity: 2,
      expectedEntryCount: 2, requiredEntryCount: 2
    };
    apiMocks.getSession.mockImplementation(async (_, options) => ({
      ...serverSession, focusedEntry: options?.entryIndex === 1 ? null : first
    }));
    await openAuthenticated();
    expect(screen.getByText('公差外で確認済み')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: /測定値/ }), { target: { value: '10.30' } });
    expect(screen.getByRole('button', { name: '入力を保存' })).toBeDisabled();
    fireEvent.click(screen.getByTitle('2'));
    await settle();
    expect(screen.getByTitle('2')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTitle('1'));
    await settle();
    expect(screen.getByDisplayValue('10.30')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '入力を保存' }));
    await settle();
    expect(apiMocks.updateEntry).not.toHaveBeenCalled();
  });

  it('audit: protects an unsaved correction when returning to the list', async () => {
    serverSession = buildSession(buildEntry());
    await openAuthenticated();
    enterMeasurements('10.06');
    expect(screen.getByText('下書き 未同期')).toBeInTheDocument();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      fireEvent.click(screen.getByRole('button', { name: '一覧へ' }));
      await settle();
      expect(apiMocks.updateEntry).not.toHaveBeenCalled();
      expect(screen.queryByRole('heading', { name: '自主検査' })).not.toBeInTheDocument();
    } finally {
      confirm.mockRestore();
    }
  });

  it('still confirms a pending correction after the five-second leave lock expires', async () => {
    serverSession = buildSession(buildEntry());
    let fail!: (reason: Error) => void;
    apiMocks.updateEntry.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    await openAuthenticated();
    enterMeasurements('10.06');
    fireEvent.click(screen.getByRole('button', { name: '入力を保存' }));
    await settle();
    expect(apiMocks.updateEntry).toHaveBeenCalledOnce();
    const back = screen.getByRole('button', { name: '一覧へ' });
    expect(back).toBeDisabled();
    await act(async () => { await vi.advanceTimersByTimeAsync(5001); });
    expect(back).toBeEnabled();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      fireEvent.click(back);
      expect(confirm).toHaveBeenCalledOnce();
      await act(async () => { fail(new Error('offline')); });
      await settle();
      expect(screen.getByRole('button', { name: '入力を保存' })).toBeEnabled();
      expect(within(screen.getByRole('list', { name: '測定点一覧' })).getByRole('button', { name: /外径/ })).toHaveTextContent('10.06');
    } finally {
      confirm.mockRestore();
    }
  });

  it('autosaves acknowledgement on a reopened draft without changing its measurement', async () => {
    serverSession = buildSession({ ...buildEntry('10.20'), persistenceStatus: 'draft' });
    await openAuthenticated();
    expect(screen.getByRole('textbox', { name: /測定値/ })).toHaveValue('10.20');
    fireEvent.click(screen.getByRole('button', { name: '公差外のまま進む' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: '公差外の測定値です' }))
      .getByRole('button', { name: '公差外のまま進む' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(apiMocks.upsertDraft).toHaveBeenCalledExactlyOnceWith('session-1', expect.objectContaining({
      ifUnmodifiedSince: timestamp,
      values: [{ templateItemId: 'diameter', value: '10.20', outOfToleranceAcknowledged: true }, measurementValues('10.20')[1]]
    }));
  });

  it('does not reschedule a queued autosave under the next employee when a save is in flight', async () => {
    let release!: (entry: SelfInspectionLotEntryDto) => void;
    apiMocks.upsertDraft.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    nfc.event = { uid: 'employee-tag', timestamp };
    const view = renderPage();
    await settle();
    enterMeasurements();
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    fireEvent.click(within(screen.getByRole('list', { name: '測定点一覧' })).getByRole('button', { name: /外径/ }));
    enterMeasurements('10.06');
    apiMocks.authenticate.mockResolvedValueOnce({
      id: 'auth-2', measurementMode: 'operator', authenticatedAt: timestamp,
      employee: { id: 'employee-2', employeeCode: 'E002', displayName: '検査 次郎' }
    });
    nfc.event = { uid: 'employee-tag-2', timestamp };
    view.rerender(pageTree());
    await settle();
    expect(screen.getByText('現在の測定者: 検査 次郎')).toBeInTheDocument();
    await act(async () => { release({ ...buildEntry('10.05'), persistenceStatus: 'draft' }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(apiMocks.upsertDraft).toHaveBeenCalledExactlyOnceWith('session-1', expect.objectContaining({
      measurementActorAuthenticationId: 'auth-1', values: measurementValues('10.05')
    }));
  });

  it.each([
    { label: 'server response message', error: { isAxiosError: true, response: { status: 409, data: { message: '別の端末で更新されています' } } }, message: '別の端末で更新されています' },
    { label: 'fallback without a response message', error: { isAxiosError: true, response: { status: 400, data: {} }, message: 'Network Error' }, message: '入力の保存に失敗しました。' }
  ])('shows the $label on save failure and preserves the editable draft', async ({ error, message }) => {
    apiMocks.createEntry.mockRejectedValue(error);
    await openAuthenticated();
    enterMeasurements();
    fireEvent.click(screen.getByRole('button', { name: '入力を保存' }));
    await settle();
    expect(apiMocks.createEntry).toHaveBeenCalledExactlyOnceWith('session-1', {
      entryIndex: 0, measurementActorAuthenticationId: 'auth-1',
      measuringInstrumentTagUid: null, values: measurementValues('10.05')
    });
    expect(screen.getByText(message)).toBeInTheDocument();
    for (const name of ['入力を保存', '一覧へ']) expect(screen.getByRole('button', { name })).toBeEnabled();
    expect(within(screen.getByRole('list', { name: '測定点一覧' })).getByRole('button', { name: /外径/ })).toHaveTextContent('10.05');
  });

  it('「入力を保存」から保存が終わるまで測定値、件の番号、「一覧へ」を止め、押した時の値で1回だけ保存する', async () => {
    let finishAutosave!: (entry: SelfInspectionLotEntryDto) => void;
    let finishUpdate!: (entry: SelfInspectionLotEntryDto) => void;
    apiMocks.upsertDraft.mockReturnValueOnce(new Promise((resolve) => { finishAutosave = resolve; }));
    apiMocks.updateEntry.mockReturnValueOnce(new Promise((resolve) => { finishUpdate = resolve; }));
    await openAuthenticated();
    enterMeasurements();
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    const pointCard = () => within(screen.getByRole('list', { name: '測定点一覧' })).getByRole('button', { name: /外径/ });
    const field = () => screen.getByRole('textbox', { name: /測定値/ });
    const slot = () => within(document.querySelector<HTMLElement>('[data-self-inspection-entry-slots]')!).getByRole('button');
    const back = () => screen.getByRole('button', { name: '一覧へ' });
    const expectHeld = () => {
      expect(field()).toBeDisabled();
      expect(slot()).toBeDisabled();
      expect(back()).toBeDisabled();
      expect(pointCard()).toBeEnabled();
    };
    fireEvent.click(pointCard());
    const openedField = field();
    fireEvent.click(screen.getByRole('button', { name: '入力を保存' }));
    expectHeld();
    fireEvent.change(field(), { target: { value: '10.07' } });
    expect(field()).toHaveValue('10.05');
    await act(async () => { finishAutosave({ ...buildEntry('10.05'), persistenceStatus: 'draft' }); });
    await settle();
    expect(apiMocks.updateEntry).toHaveBeenCalledExactlyOnceWith('session-1', 'entry-1', expect.objectContaining({
      values: measurementValues('10.05')
    }));
    expectHeld();
    await act(async () => { finishUpdate(buildEntry('10.05')); });
    await settle();
    expect(apiMocks.createEntry).not.toHaveBeenCalled();
    expect(field()).toBeEnabled();
    expect(field()).toBe(openedField);
    expect(slot()).toBeEnabled();
    expect(back()).toBeEnabled();
  });

  it('completes an operator session and leaves the refreshed page read-only', async () => {
    serverSession = buildSession(buildEntry());
    apiMocks.complete.mockImplementation(async () => {
      serverSession = { ...serverSession, completedAt: timestamp, status: 'completed' };
      return serverSession;
    });
    await openAuthenticated();
    fireEvent.click(screen.getByRole('button', { name: '自主検査を完了' }));
    await settle();
    expect(apiMocks.complete).toHaveBeenCalledExactlyOnceWith('session-1');
    expect(screen.getByText('製造order: ORDER-100')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '自主検査を完了' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: /測定値/ })).toBeDisabled();
    expect(screen.queryByRole('heading', { name: '自主検査', exact: true })).not.toBeInTheDocument();
  });

  it('ends operator measurement after the first save activates inspector remeasurement', async () => {
    serverSession = {
      ...buildSession(), decisionWorkflow: 'INSPECTOR_FINAL_JUDGEMENT', recordApprovalWorkflowStartedAt: timestamp
    };
    apiMocks.createEntry.mockImplementation(async () => {
      const entry = buildEntry('10.05');
      serverSession = {
        ...buildSession(entry), decisionWorkflow: 'INSPECTOR_FINAL_JUDGEMENT', recordApprovalWorkflowStartedAt: timestamp,
        recordApprovalRequiredAt: timestamp, inspectorRemeasurementRequiredAt: timestamp,
        inspectorMeasurementState: 'pending'
      };
      return entry;
    });
    await openAuthenticated();
    enterMeasurements();
    fireEvent.click(screen.getByRole('button', { name: '入力を保存' }));
    await settle();
    expect(apiMocks.getSession).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', { name: '自主検査を完了' })).not.toBeInTheDocument();
    const end = screen.getByRole('button', { name: '測定を終了' });
    expect(end).toBeEnabled();
    fireEvent.click(end);
    expect(screen.getByRole('heading', { name: '自主検査', exact: true })).toBeInTheDocument();
    expect(apiMocks.complete).not.toHaveBeenCalled();
  });

  it('ends operator measurement by returning to the list without completing an approval-required session', async () => {
    serverSession = {
      ...buildSession(buildEntry()), decisionWorkflow: 'INSPECTOR_FINAL_JUDGEMENT',
      recordApprovalRequiredAt: timestamp
    };
    await openAuthenticated();
    fireEvent.click(screen.getByRole('button', { name: '測定を終了' }));
    expect(screen.getByRole('heading', { name: '自主検査', exact: true })).toBeInTheDocument();
    expect(apiMocks.complete).not.toHaveBeenCalled();
  });

  it('設定取得前でもルートで名前確認を指定した検査員には名簿を表示する', async () => {
    apiMocks.nameEnabled.mockReturnValue(undefined);
    render(pageTree(`${basePath}/sessions/session-1/inspector`, false, true));
    await settle();
    expect(screen.getByRole('button', { name: '検査 太郎' })).toBeInTheDocument();
    expect(screen.queryByText('検査員NFCタグをスキャン')).toBeNull();
    expect(screen.queryByText('氏名NFCタグをスキャンするまで測定できません。')).toBeNull();
  });

  it('許可端末では拠点と機械課で絞った名簿から検査員を確認する', async () => {
    apiMocks.nameEnabled.mockReturnValue(true);
    apiMocks.post.mockResolvedValue({ data: { authentication: { id: 'auth-1', employee: { displayName: '検査 太郎' } } } });
    renderPage(`${basePath}/sessions/session-1/inspector`);
    await settle();
    expect(screen.queryByText('別拠点')).toBeNull();
    expect(screen.queryByText('別部署')).toBeNull();
    expect(screen.queryByText('検査員NFCタグをスキャン')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '検査 太郎' }));
    await settle();
    expect(apiMocks.post).toHaveBeenCalledWith('/part-measurement/self-inspection/sessions/session-1/measurement-actor-name-authentications',
      { employeeId: 'employee-1', measurementMode: 'inspector' });
    expect(screen.getByText('現在の検査員: 検査 太郎')).toBeInTheDocument();
  });

  it('loads inspector mode and updates a remeasurement through the inspector API', async () => {
    serverSession = {
      ...buildSession(buildEntry()), decisionWorkflow: 'INSPECTOR_FINAL_JUDGEMENT',
      inspectorMeasurementState: 'in_progress',
      inspectorSlotStates: [{ entryIndex: 0, operatorState: 'confirmed', inspectorState: 'in_progress' }]
    };
    apiMocks.updateInspectorEntry.mockImplementation(async () => {
      const entry = buildEntry('10.05');
      serverSession = { ...serverSession, entries: [{ ...entry, values: [] }], focusedEntry: entry };
      return entry;
    });
    await openAuthenticated('inspector');
    expect(apiMocks.getInspectorSession).toHaveBeenCalledWith('session-1', { entryIndex: 0 });
    expect(apiMocks.getSession).not.toHaveBeenCalled();
    expect(screen.getByText(/検査員再測定/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '初期化' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '最終判定を確定して完了' })).toBeDisabled();
    enterMeasurements();
    fireEvent.click(screen.getByRole('button', { name: '入力を保存' }));
    await settle();
    expect(apiMocks.updateInspectorEntry).toHaveBeenCalledExactlyOnceWith('session-1', 'entry-1', {
      entryIndex: 0, measurementActorAuthenticationId: 'auth-1', measuringInstrumentTagUid: null,
      ifUnmodifiedSince: timestamp, values: measurementValues('10.05')
    });
    expect(apiMocks.updateEntry).not.toHaveBeenCalled();
    expect(apiMocks.createInspectorEntry).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '入力を保存' })).toBeDisabled();
  });

  it('keeps inspector saves while refresh is pending or fails and accepts a newer correction', async () => {
    serverSession = {
      ...buildSession(), decisionWorkflow: 'INSPECTOR_FINAL_JUDGEMENT',
      status: 'in_progress', completedEntryCount: 1,
      inspectorMeasurementState: 'in_progress',
      inspectorSlotStates: [{ entryIndex: 0, operatorState: 'confirmed', inspectorState: 'not_started' }]
    };
    const firstSave = { ...buildEntry('10.05'), updatedAt: '2026-10-01T00:01:00.000Z' };
    const secondSave = { ...buildEntry('10.07'), updatedAt: '2026-10-01T00:02:00.000Z' };
    apiMocks.createInspectorEntry.mockResolvedValue(firstSave);
    apiMocks.updateInspectorEntry.mockResolvedValue(secondSave);
    await openAuthenticated('inspector');
    apiMocks.getInspectorSession
      .mockReturnValueOnce(new Promise(() => {}))
      .mockRejectedValueOnce(new Error('refresh failed'));
    const diameter = () => within(screen.getByRole('list', { name: '測定点一覧' })).getByRole('button', { name: /外径/ });

    enterMeasurements();
    fireEvent.click(screen.getByRole('button', { name: '入力を保存' }));
    await settle();
    expect(apiMocks.getInspectorSession).toHaveBeenCalledTimes(2);
    expect(diameter()).toHaveTextContent('10.05');

    fireEvent.click(diameter());
    enterMeasurements('10.07');
    fireEvent.click(screen.getByRole('button', { name: '入力を保存' }));
    await settle();
    expect(apiMocks.updateInspectorEntry).toHaveBeenCalledExactlyOnceWith('session-1', firstSave.id, {
      entryIndex: 0, measurementActorAuthenticationId: 'auth-1', measuringInstrumentTagUid: null,
      ifUnmodifiedSince: firstSave.updatedAt, values: measurementValues('10.07')
    });
    expect(apiMocks.getInspectorSession).toHaveBeenCalledTimes(3);
    expect(diameter()).toHaveTextContent('10.07');

    const corrected = { ...buildEntry('10.08'), updatedAt: '2026-10-01T00:03:00.000Z' };
    serverSession = { ...serverSession, entries: [{ ...corrected, values: [] }], focusedEntry: corrected };
    fireEvent.click(screen.getByRole('button', { name: '状況更新' }));
    await settle();
    expect(diameter()).toHaveTextContent('10.08');
  });

  it('uses the edited revision and shows a conflict after refreshing an inspector correction', async () => {
    serverSession = {
      ...buildSession(buildEntry()), decisionWorkflow: 'INSPECTOR_FINAL_JUDGEMENT',
      inspectorMeasurementState: 'in_progress',
      inspectorSlotStates: [{ entryIndex: 0, operatorState: 'confirmed', inspectorState: 'in_progress' }]
    };
    await openAuthenticated('inspector');
    enterMeasurements('10.05');
    const corrected = { ...buildEntry('10.07'), updatedAt: '2026-08-21T00:10:00.000Z' };
    serverSession = { ...serverSession, entries: [{ ...corrected, values: [] }], focusedEntry: corrected };
    const message = '他端末で更新されています。再読み込みしてください。';
    apiMocks.updateInspectorEntry.mockImplementation(async (_sessionId, _entryId, body) => {
      if (body.ifUnmodifiedSince !== corrected.updatedAt) {
        throw { isAxiosError: true, response: { status: 409, data: { message } } };
      }
      return corrected;
    });

    fireEvent.click(screen.getByRole('button', { name: '状況更新' }));
    await settle();
    expect(apiMocks.getInspectorSession).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: '入力を保存' }));
    await settle();
    expect(apiMocks.updateInspectorEntry).toHaveBeenCalledExactlyOnceWith('session-1', 'entry-1', {
      entryIndex: 0, measurementActorAuthenticationId: 'auth-1', measuringInstrumentTagUid: null,
      ifUnmodifiedSince: timestamp, values: measurementValues('10.05')
    });
    expect(screen.getByText(message)).toBeInTheDocument();
  });

  it('saves the inspector final judgement and completes by navigating to the list', async () => {
    const entry = buildEntry();
    entry.values[0] = {
      ...entry.values[0], operatorReviewStatus: 'PENDING',
      operatorValueSnapshot: '10.20', judgementStatus: 'NOT_EVALUATED'
    };
    serverSession = {
      ...buildSession(entry), decisionWorkflow: 'INSPECTOR_FINAL_JUDGEMENT',
      inspectorMeasurementState: 'complete', pendingReviewCount: 1,
      inspectorSlotStates: [{ entryIndex: 0, operatorState: 'confirmed', inspectorState: 'complete' }]
    };
    apiMocks.saveJudgements.mockImplementation(async () => {
      const judged = { ...entry, values: entry.values.map((value) => ({
        ...value, judgementStatus: 'FINAL_OK' as const
      })) };
      serverSession = { ...serverSession, pendingReviewCount: 0, focusedEntry: judged };
      return judged;
    });
    apiMocks.complete.mockImplementation(async () => ({
      ...serverSession, completedAt: timestamp, status: 'completed'
    }));
    await openAuthenticated('inspector');
    expect(screen.getByText('測定者NGの最終判定')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('最終判定 0/1');
    expect(screen.getByRole('button', { name: '最終判定を保存' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '最終判定を確定して完了' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '最終OK' }));
    expect(screen.getByRole('status')).toHaveTextContent('最終判定 1/1');
    fireEvent.click(screen.getByRole('button', { name: '最終判定を保存' }));
    await settle();
    expect(apiMocks.saveJudgements).toHaveBeenCalledExactlyOnceWith('session-1', 'entry-1', {
      measurementActorAuthenticationId: 'auth-1',
      judgements: [{ templateItemId: 'diameter', inspectorMeasurementValueId: 'value-0', judgementStatus: 'FINAL_OK' }]
    });
    expect(screen.getByRole('button', { name: '最終判定を確定して完了' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '最終判定を確定して完了' }));
    await settle();
    expect(apiMocks.complete).toHaveBeenCalledExactlyOnceWith('session-1');
    expect(screen.getByRole('heading', { name: '自主検査', exact: true })).toBeInTheDocument();
  });

  it.each([
    ['judgement', false], ['complete', false], ['judgement', true], ['complete', true]
  ] as const)('saves an inspector correction before %s (save failure: %s)', async (action, fails) => {
    const entry = buildEntry();
    const isJudgement = action === 'judgement';
    if (isJudgement) {
      entry.values[0] = {
        ...entry.values[0], operatorReviewStatus: 'PENDING',
        operatorValueSnapshot: '10.20', judgementStatus: 'NOT_EVALUATED'
      };
    }
    serverSession = {
      ...buildSession(entry), decisionWorkflow: 'INSPECTOR_FINAL_JUDGEMENT',
      inspectorMeasurementState: 'complete', pendingReviewCount: isJudgement ? 1 : 0,
      inspectorSlotStates: [{ entryIndex: 0, operatorState: 'confirmed', inspectorState: 'complete' }]
    };
    const corrected = { ...entry, values: [{ ...entry.values[0], id: 'corrected-value', value: '10.05' }, entry.values[1]] };
    apiMocks.updateInspectorEntry.mockImplementation(async () => {
      if (fails) throw new Error('save failed');
      serverSession = { ...serverSession, focusedEntry: corrected };
      return corrected;
    });
    apiMocks.saveJudgements.mockResolvedValue(corrected);
    apiMocks.complete.mockImplementation(async () => serverSession);

    await openAuthenticated('inspector');
    enterMeasurements('10.05');
    if (isJudgement) fireEvent.click(screen.getByRole('button', { name: '最終OK' }));
    expect(apiMocks.updateInspectorEntry).not.toHaveBeenCalled();
    const button = screen.getByRole('button', { name: isJudgement ? '最終判定を保存' : '最終判定を確定して完了' });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await settle();

    expect(apiMocks.updateInspectorEntry).toHaveBeenCalledExactlyOnceWith('session-1', 'entry-1', {
      entryIndex: 0, measurementActorAuthenticationId: 'auth-1', measuringInstrumentTagUid: null,
      ifUnmodifiedSince: timestamp, values: measurementValues('10.05')
    });
    if (fails) {
      expect(apiMocks.saveJudgements).not.toHaveBeenCalled();
      expect(apiMocks.complete).not.toHaveBeenCalled();
      expect(screen.getByText('入力の保存に失敗しました。')).toBeInTheDocument();
    } else if (isJudgement) {
      expect(apiMocks.updateInspectorEntry).toHaveBeenCalledBefore(apiMocks.saveJudgements);
      expect(apiMocks.saveJudgements).toHaveBeenCalledExactlyOnceWith('session-1', 'entry-1', {
        measurementActorAuthenticationId: 'auth-1',
        judgements: [{ templateItemId: 'diameter', inspectorMeasurementValueId: 'corrected-value', judgementStatus: 'FINAL_OK' }]
      });
    } else {
      expect(apiMocks.updateInspectorEntry).toHaveBeenCalledBefore(apiMocks.complete);
      expect(apiMocks.complete).toHaveBeenCalledExactlyOnceWith('session-1');
      expect(screen.getByRole('heading', { name: '自主検査', exact: true })).toBeInTheDocument();
    }
  });
  describe('pre-use inspection actor handoff', () => {
    const instrumentTag = (second = false) => {
      apiMocks.resolveTag.mockResolvedValueOnce({
        kind: 'instrument', instrument: {
          id: 'instrument-1', tagUid: 'instrument-tag', name: 'マイクロメータ', managementNumber: 'M001'
        }
      });
      nfc.event = { uid: 'instrument-tag', timestamp: second ? '2026-10-01T00:00:05.000Z' : timestamp };
    };
    async function goToBorrow(mode: 'operator' | 'inspector') {
      if (mode === 'inspector') {
        serverSession = {
          ...buildSession(), decisionWorkflow: 'INSPECTOR_FINAL_JUDGEMENT',
          inspectorSlotStates: [{ entryIndex: 0, operatorState: 'confirmed', inspectorState: 'in_progress' }]
        };
      }
      const path = `${basePath}/sessions/session-1${mode === 'inspector' ? '/inspector' : ''}`;
      nfc.event = { uid: 'employee-tag', timestamp };
      const view = renderPage(path);
      await settle();
      instrumentTag();
      view.rerender(pageTree(path));
      await settle();
      nfc.event = null;
      expect(screen.getByRole('link', { name: '使用前点検から戻る' })).toBeInTheDocument();
      expect(locationSpy.state).toEqual({ selfInspectionActorHandoff: expect.objectContaining({
        authenticationId: 'auth-1', employeeTagUid: 'employee-tag', sessionId: 'session-1', mode
      }) });
      return view;
    }
    const actorText = (mode: 'operator' | 'inspector') => `現在の${mode === 'inspector' ? '検査員' : '測定者'}: 検査 太郎`;

    it.each(['operator', 'inspector'] as const)('keeps the same %s after the pre-use inspection and clears the state', async (mode) => {
      await goToBorrow(mode);
      const authenticatedBefore = apiMocks.authenticate.mock.calls.length;
      fireEvent.click(screen.getByRole('link', { name: mode === 'inspector' ? '同じ人で検査員の画面へ戻る' : '同じ人で作業者の画面へ戻る' }));
      await settle();
      expect(screen.getByText(actorText(mode))).toBeInTheDocument();
      expect(apiMocks.authenticate).toHaveBeenCalledTimes(authenticatedBefore);
      expect(locationSpy.state).toBeNull();
    });

    it('asks for the employee tag again when no state is handed back', async () => {
      await goToBorrow('inspector');
      fireEvent.click(screen.getByRole('link', { name: '使用前点検から戻る' }));
      await settle();
      expect(screen.queryByText(/現在の検査員/)).not.toBeInTheDocument();
    });

    it.each([
      ['another inspection', '同じ人で別の検査へ', 'inspector'],
      ['another mode', '同じ人で作業者の画面へ戻る', 'inspector']
    ] as const)('does not use the state of %s', async (_label, link, mode) => {
      await goToBorrow(mode);
      fireEvent.click(screen.getByRole('link', { name: link }));
      await settle();
      expect(screen.queryByText(/現在の(検査員|測定者)/)).not.toBeInTheDocument();
      expect(locationSpy.state).toBeNull();
    });

    it('hands the same person over again for a second instrument and replaces them on another employee tag', async () => {
      const view = await goToBorrow('operator');
      fireEvent.click(screen.getByRole('link', { name: '同じ人で作業者の画面へ戻る' }));
      await settle();
      instrumentTag(true);
      view.rerender(pageTree(`${basePath}/sessions/session-1`));
      await settle();
      expect(locationSpy.state).toEqual({ selfInspectionActorHandoff: expect.objectContaining({
        authenticationId: 'auth-1', employeeTagUid: 'employee-tag', mode: 'operator'
      }) });

      fireEvent.click(screen.getByRole('link', { name: '同じ人で作業者の画面へ戻る' }));
      await settle();
      expect(screen.getByText(actorText('operator'))).toBeInTheDocument();
      apiMocks.resolveTag.mockResolvedValueOnce({
        kind: 'employee', employee: { id: 'employee-2', displayName: '別の人', nfcTagUid: 'other-tag' }
      });
      apiMocks.authenticate.mockResolvedValueOnce({
        id: 'auth-2', measurementMode: 'operator',
        employee: { id: 'employee-2', employeeCode: 'E002', displayName: '別の人' },
        authenticatedAt: timestamp
      });
      nfc.event = { uid: 'other-tag', timestamp: '2026-10-01T00:00:09.000Z' };
      view.rerender(pageTree(`${basePath}/sessions/session-1`));
      await settle();
      expect(screen.getByText('現在の測定者: 別の人')).toBeInTheDocument();
    });

    it('stops measuring as the previous person while another employee is authenticated, even if that fails', async () => {
      const view = await goToBorrow('operator');
      fireEvent.click(screen.getByRole('link', { name: '同じ人で作業者の画面へ戻る' }));
      await settle();
      apiMocks.resolveTag.mockResolvedValue({
        kind: 'employee', employee: { id: 'employee-2', displayName: '別の人', nfcTagUid: 'other-tag' }
      });
      let fail = (_error: Error) => {};
      apiMocks.authenticate.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
      nfc.event = { uid: 'other-tag', timestamp: '2026-10-01T00:00:09.000Z' };
      view.rerender(pageTree(`${basePath}/sessions/session-1`));
      await settle();
      expect(screen.queryByText(actorText('operator'))).not.toBeInTheDocument();
      fail(new Error('offline'));
      await settle();
      expect(screen.queryByText(/現在の測定者/)).not.toBeInTheDocument();
    });
  });
});
