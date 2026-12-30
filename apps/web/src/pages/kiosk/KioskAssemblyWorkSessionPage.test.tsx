import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useTorqueRecordLiveRefresh } from '../../features/assembly';

import { KioskAssemblyWorkSessionPage } from './KioskAssemblyWorkSessionPage';

import type { AssemblyProcedureSequenceDto, AssemblyWorkSessionDto } from '../../features/assembly/types';

const mockGetAssemblyWorkSession = vi.fn();
const mockGetHermesGuide = vi.fn();
const mockGetProcedureSequence = vi.fn();
const mockRecordAssemblyTorque = vi.fn();
const mockAdvanceAssemblyArea = vi.fn();
const mockRestartAssemblyArea = vi.fn();
const mockCompleteAssemblyWorkSession = vi.fn();
const mockListCompatibleTorqueWrenches = vi.fn();
const mockListCurrentTorqueWrenchConfirmations = vi.fn();
const mockConfirmAssemblyTorqueWrench = vi.fn();
const mockRecordAssemblyOperatorAccess = vi.fn();
let mockNfcEvent: { uid: string; timestamp: string } | null = null;

vi.mock('../../api/client', () => ({
  getAssemblyWorkSession: (...args: unknown[]) => mockGetAssemblyWorkSession(...args),
  getBusinessHermesAssemblyGuide: (...args: unknown[]) => mockGetHermesGuide(...args),
  getAssemblyWorkSessionProcedureSequence: (...args: unknown[]) => mockGetProcedureSequence(...args),
  recordAssemblyTorque: (...args: unknown[]) => mockRecordAssemblyTorque(...args),
  recordAssemblyCheck: vi.fn(),
  advanceAssemblyArea: (...args: unknown[]) => mockAdvanceAssemblyArea(...args),
  restartAssemblyArea: (...args: unknown[]) => mockRestartAssemblyArea(...args),
  completeAssemblyWorkSession: (...args: unknown[]) => mockCompleteAssemblyWorkSession(...args),
  listCompatibleTorqueWrenchesForSession: (...args: unknown[]) => mockListCompatibleTorqueWrenches(...args),
  listCurrentTorqueWrenchConfirmations: (...args: unknown[]) => mockListCurrentTorqueWrenchConfirmations(...args),
  confirmAssemblyTorqueWrench: (...args: unknown[]) => mockConfirmAssemblyTorqueWrench(...args),
  recordAssemblyOperatorAccess: (...args: unknown[]) => mockRecordAssemblyOperatorAccess(...args),
  resolveKioskDocumentPageImageUrl: (path: string) => path
}));

vi.mock('../../hooks/useNfcStream', () => ({
  useNfcStream: () => mockNfcEvent
}));

vi.mock('../../features/assembly', async () => {
  const actual = await vi.importActual<typeof import('../../features/assembly')>('../../features/assembly');
  return {
    ...actual,
    useTorqueRecordLiveRefresh: vi.fn(actual.useTorqueRecordLiveRefresh),
    AssemblyProcedureCanvas: () => <div data-testid="legacy-assembly-procedure-canvas" />
  };
});

const session: AssemblyWorkSessionDto = {
  id: 'session-1',
  workUnitId: 'work-unit-1',
  lotSerialId: null,
  templateId: 'template-1',
  status: 'in_progress',
  productNo: 'ASM-001',
  serialNo: 'S001',
  nameplateNo: 'S001',
  operatorEmployeeId: null,
  operatorNameSnapshot: '佐藤',
  targetUnit: 'MH-AX',
  torqueWrenchId: 'CEM20N3X10D-BTLA',
  clientDeviceId: null,
  clientDeviceNameSnapshot: null,
  currentAreaId: 'area-1',
  currentBoltId: 'bolt-1',
  startedAt: '2026-07-06T00:00:00.000Z',
  completedAt: null,
  cancelledAt: null,
  cancelReason: null,
  createdAt: '2026-07-06T00:00:00.000Z',
  updatedAt: '2026-07-06T00:00:00.000Z',
  template: {
    id: 'template-1',
    modelCode: 'MH-AX',
    procedurePattern: '標準',
    name: 'MH-AX 標準',
    traceabilityMode: 'LEGACY',
    version: 1,
    isActive: true,
    procedureDocumentId: 'procedure-1',
    createdAt: '2026-07-06T00:00:00.000Z',
    updatedAt: '2026-07-06T00:00:00.000Z',
    procedureDocument: {
      id: 'procedure-1',
      name: '単一画像手順書',
      imageRelativePath: '/api/storage/assembly-procedure-images/procedure.png',
      isActive: true,
      createdAt: '2026-07-06T00:00:00.000Z',
      updatedAt: '2026-07-06T00:00:00.000Z'
    },
    areas: [
      {
        id: 'area-1',
        templateId: 'template-1',
        sortOrder: 0,
        processNo: '7',
        areaCode: 'A',
        areaName: 'ストッパー取付',
        unitCode: 'U1',
        requireManualAdvance: true,
        createdAt: '2026-07-06T00:00:00.000Z',
        updatedAt: '2026-07-06T00:00:00.000Z',
        bolts: [
          {
            id: 'bolt-1',
            areaId: 'area-1',
            sortOrder: 0,
            tighteningId: 'BOLT-1',
            markerNo: 1,
            xRatio: '0.25',
            yRatio: '0.25',
            boltSpec: 'M8',
            nominalTorque: '10',
            lowerLimit: '9',
            upperLimit: '11',
            unit: 'N-m',
            createdAt: '2026-07-06T00:00:00.000Z',
            updatedAt: '2026-07-06T00:00:00.000Z'
          }
        ]
      }
    ]
  },
  torqueRecords: [],
  restartLogs: []
};

const twoBoltSession: AssemblyWorkSessionDto = {
  ...session,
  template: {
    ...session.template,
    areas: session.template.areas.map(area => ({
      ...area,
      bolts: [...area.bolts, { ...area.bolts[0], id: 'bolt-2', sortOrder: 1, tighteningId: 'BOLT-2', markerNo: 2 }]
    }))
  }
};

const requiredSession: AssemblyWorkSessionDto = {
  ...session,
  template: {
    ...session.template,
    traceabilityMode: 'REQUIRED',
    areas: session.template.areas.map((area) => ({
      ...area,
      bolts: area.bolts.map((bolt) => ({
        ...bolt,
        nominalDiameter: 'M8',
        boltLengthMm: '35',
        material: 'SCM435',
        strengthClass: '10.9',
        capabilityGroupId: 'group-1'
      }))
    }))
  }
};

const compatibleTorqueWrenches = [{
  profile: {
    id: 'profile-1',
    serialNumber: 'TW-A103',
    model: { modelNumber: 'CEM20N3X10D-BTLA', settingVerificationMode: 'REGISTERED_SETTING' },
    settingHistories: [{ nominalTorque: '10', unit: 'N·m' }]
  },
  conditionFingerprint: 'condition-1'
}];

const boltConditionTorqueWrenches = [{
  profile: {
    id: 'profile-bolt-1',
    serialNumber: 'TW-BOLT-01',
    model: { modelNumber: 'CEM20N3X10D-BTLA', settingVerificationMode: 'BOLT_CONDITION_ONLY' },
    settingHistories: []
  },
  conditionFingerprint: 'condition-bolt-1'
}];

const reusableTorqueConfirmation = [{
  id: 'confirmation-1',
  torqueWrenchProfileId: 'profile-1',
  settingHistoryId: 'setting-1',
  settingVerificationMode: 'REGISTERED_SETTING',
  target: { lowerLimit: '9', nominalTorque: '10', upperLimit: '11', unit: 'N-m' }
}];

function agentStatus(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    ready: false,
    state: 'available',
    owner: null,
    bound: false,
    leaseOwned: false,
    bluetoothPowered: false,
    hidExclusive: false,
    lastError: null,
    ...overrides
  };
}

function jsonResponse(payload: object) {
  return { ok: true, status: 200, json: async () => payload };
}

const configuredSequence: AssemblyProcedureSequenceDto = {
  mode: 'configured',
  source: 'template_version',
  reason: null,
  machineName: 'MH-AX',
  machineNameKey: 'MH-AX',
  fallbackProcedureDocument: {
    id: 'procedure-1',
    name: '単一画像手順書',
    imageRelativePath: '/api/storage/assembly-procedure-images/procedure.png'
  },
  documents: [
    {
      orderItemId: 'item-1',
      sortOrder: 0,
      label: 'X軸',
      documentType: 'kiosk_document',
      kioskDocumentId: 'doc-1',
      assemblyProcedureDocumentId: null,
      title: 'MH-AX X軸要領書',
      displayTitle: 'X軸要領書',
      filename: 'x.pdf',
      confirmedDocumentNumber: '産1-G025AAK',
      confirmedSummaryText: 'X軸',
      pageCount: 2,
      updatedAt: '2026-07-06T00:00:00.000Z',
      pageUrls: ['/api/storage/pdf-pages/doc-1/page-1.jpg', '/api/storage/pdf-pages/doc-1/page-2.jpg']
    }
  ]
};

const expandedFallbackSequence: AssemblyProcedureSequenceDto = {
  mode: 'fallback',
  source: 'primary_fallback',
  reason: 'not_configured',
  machineName: 'MH-AX',
  machineNameKey: 'MH-AX',
  fallbackProcedureDocument: {
    id: 'procedure-1',
    name: '単一画像手順書',
    imageRelativePath: '/api/storage/assembly-procedure-images/procedure.png'
  },
  documents: [
    {
      orderItemId: '',
      sortOrder: 0,
      label: null,
      documentType: 'assembly_procedure_document',
      kioskDocumentId: null,
      assemblyProcedureDocumentId: 'procedure-1',
      title: '単一画像手順書',
      displayTitle: null,
      filename: '単一画像手順書',
      confirmedDocumentNumber: null,
      confirmedSummaryText: null,
      pageCount: 1,
      updatedAt: '2026-07-06T00:00:00.000Z',
      pageUrls: ['/api/storage/assembly-procedure-images/procedure.png'],
      pages: [
        {
          source: 'assembly_procedure_document',
          documentId: 'procedure-1',
          pageIndex: 0,
          pageUrl: '/api/storage/assembly-procedure-images/procedure.png'
        }
      ]
    }
  ],
  stepSource: 'document_expansion',
  steps: [
    {
      id: 'document-expansion:assembly_procedure_document:procedure-1:0',
      sortOrder: 0,
      kioskDocumentId: null,
      assemblyProcedureDocumentId: 'procedure-1',
      pageIndex: 0,
      viewMode: 'full_page',
      cropXRatio: null,
      cropYRatio: null,
      cropWidthRatio: null,
      cropHeightRatio: null,
      title: null,
      instructionText: null,
      emphasis: 'normal',
      documentType: 'assembly_procedure_document',
      documentTitle: '単一画像手順書',
      pageUrl: '/api/storage/assembly-procedure-images/procedure.png'
    }
  ]
};

// Hermes の uiRevision は要領書シーケンスの現在ページを含む。解決前に押すと、応答後の
// revision 更新で案内が破棄され、表示されるかが解決と応答の順序に依存するため先に待つ。
async function findHermesButtonAfterProcedureSettles() {
  await screen.findByText(/手順 1\/2/, undefined, { timeout: 5000 });
  await act(async () => {});
  return screen.getByRole('button', { name: 'Hermesに確認' });
}

function renderPage(withAccessGrant = true) {
  return render(
    <MemoryRouter
      initialEntries={[{
        pathname: '/kiosk/assembly/work-sessions/session-1',
        state: withAccessGrant
          ? { assemblyOperatorAccessGrant: { sessionId: 'session-1', requestId: 'request-1' } }
          : null
      }]}
    >
      <Routes>
        <Route path="/kiosk/assembly/work-sessions/:sessionId" element={<KioskAssemblyWorkSessionPage />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('KioskAssemblyWorkSessionPage procedure sequence', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    mockGetAssemblyWorkSession.mockReset();
    mockGetHermesGuide.mockReset();
    mockGetProcedureSequence.mockReset();
    mockRecordAssemblyTorque.mockReset();
    mockAdvanceAssemblyArea.mockReset();
    mockRestartAssemblyArea.mockReset();
    mockCompleteAssemblyWorkSession.mockReset();
    mockListCompatibleTorqueWrenches.mockReset();
    mockListCurrentTorqueWrenchConfirmations.mockReset();
    mockConfirmAssemblyTorqueWrench.mockReset();
    mockRecordAssemblyOperatorAccess.mockReset();
    mockNfcEvent = null;
    mockGetAssemblyWorkSession.mockResolvedValue(session);
    mockGetProcedureSequence.mockResolvedValue(configuredSequence);
    mockRecordAssemblyOperatorAccess.mockResolvedValue(session);
  });

  it('requires NFC on a direct resume and starts no procedure or wrench side effects before access', async () => {
    renderPage(false);

    expect(await screen.findByRole('dialog', { name: '作業者確認' })).toBeInTheDocument();
    expect(mockGetProcedureSequence).not.toHaveBeenCalled();
    expect(mockListCompatibleTorqueWrenches).not.toHaveBeenCalled();
    expect(screen.queryByText('要領書を準備しています')).not.toBeInTheDocument();
  });

  it('records RESUME access from the NFC gate before starting procedure side effects', async () => {
    mockNfcEvent = { uid: 'NFC-RESUME', timestamp: '2099-01-01T00:00:00.000Z' };
    renderPage(false);

    await waitFor(() =>
      expect(mockRecordAssemblyOperatorAccess).toHaveBeenCalledWith(
        'session-1',
        expect.objectContaining({
          operatorNfcTagUid: 'NFC-RESUME',
          requestId: expect.any(String)
        })
      )
    );
    await waitFor(() => expect(mockGetProcedureSequence).toHaveBeenCalledWith('session-1'));
  });

  it('renders operator header without template or excel actions', async () => {
    renderPage();

    expect(await screen.findByRole('heading', { name: '組立作業' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '組立へ戻る' })).toHaveAttribute('href', '/kiosk/assembly');
    expect(screen.queryByRole('link', { name: 'テンプレ' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Excel' })).not.toBeInTheDocument();
    expect(screen.queryByText('要領書 / ページ送り')).not.toBeInTheDocument();
    // sequence 解決後にモード文言が「要領書」へ切り替わる（「要領書を確認中」との部分一致を避ける）
    await waitFor(() => {
      expect(screen.getByText((_, element) => element?.tagName === 'SPAN' && element.textContent === '要領書')).toBeInTheDocument();
    });
    expect(screen.queryByText('BOLT-1')).not.toBeInTheDocument();
    expect(screen.getAllByText('丸数字 1').length).toBeGreaterThanOrEqual(1);
  });

  it('labels the missing-session back link as 組立へ戻る', async () => {
    mockGetAssemblyWorkSession.mockResolvedValue(null);
    renderPage();

    expect(await screen.findByRole('link', { name: '組立へ戻る' })).toHaveAttribute('href', '/kiosk/assembly');
  });

  it('places restart after history and restarts only after confirmation', async () => {
    mockRestartAssemblyArea.mockResolvedValue(session);
    renderPage();

    const restart = await screen.findByRole('button', { name: 'やり直し' });
    expect(restart).toHaveClass('min-h-11', 'self-start', 'border-[#e5484d]');
    expect(restart.previousElementSibling?.previousElementSibling).toBe(screen.getByRole('heading', { name: '履歴' }));
    expect(restart.parentElement?.lastElementChild).toBe(restart);
    const field = screen.getByPlaceholderText('トルク値');
    fireEvent.change(field, { target: { value: '10.5' } });
    fireEvent.click(restart);
    expect(mockRestartAssemblyArea).not.toHaveBeenCalled();
    const dialog = within(screen.getByRole('dialog', { name: 'このエリアをやり直しますか？' }));
    expect(dialog.getAllByRole('button').map((button) => button.textContent)).toEqual(['キャンセル', 'やり直す']);
    fireEvent.click(dialog.getByRole('button', { name: 'やり直す' }));

    await waitFor(() => expect(mockRestartAssemblyArea).toHaveBeenCalledExactlyOnceWith('session-1', { reason: '画面操作によるエリアやり直し' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(field).toHaveValue(''));
    expect(screen.getByRole('button', { name: 'トルク記録' })).toBeDisabled();
  });

  it('does not restart when confirmation is cancelled', async () => {
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'やり直し' }));
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mockRestartAssemblyArea).not.toHaveBeenCalled();
  });

  it('falls back to the process position when the current area name is blank', async () => {
    mockGetAssemblyWorkSession.mockResolvedValueOnce({
      ...session,
      template: {
        ...session.template,
        areas: session.template.areas.map((area) => ({
          ...area,
          sortOrder: 1,
          areaName: ''
        }))
      }
    });

    renderPage();

    expect(await screen.findByText('工程2')).toBeInTheDocument();
  });

  it('renders configured PDF procedure sequence with flat step navigation', async () => {
    renderPage();

    expect(await screen.findByRole('heading', { name: '組立作業' })).toBeInTheDocument();
    // session 取得直後は sequence 未解決で fallback になり得るため、configured UI を待つ
    expect(
      await screen.findByText(/手順 1\/2/, undefined, { timeout: 5000 })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '次手順' }));
    // CIランナーが遅い場合に1秒のデフォルトwaitForで拾えずフレークするため延長
    await waitFor(() => expect(screen.getByText(/手順 2\/2/)).toBeInTheDocument(), {
      timeout: 5000
    });
  });

  it('renders document-expanded fallback procedures in the new step viewer', async () => {
    mockGetProcedureSequence.mockResolvedValue(expandedFallbackSequence);
    renderPage();

    await waitFor(() => expect(mockGetProcedureSequence).toHaveBeenCalledWith('session-1'));
    expect(await screen.findByText(/手順 1\/1/)).toBeInTheDocument();
    expect(screen.getByText((_, element) =>
      element?.tagName === 'SPAN' && element.textContent === '要領書'
    )).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'BOLT-1' })).toHaveAttribute(
      'data-marker-id',
      'bolt-1'
    );
    expect(screen.getByRole('button', { name: '全手順' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '現在の丸数字へ' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '前手順' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '次手順' })).toBeDisabled();
  });

  it('shows only the new procedure loading state before the sequence resolves', async () => {
    let resolveSequence!: (sequence: AssemblyProcedureSequenceDto) => void;
    mockGetProcedureSequence.mockReturnValue(new Promise((resolve) => {
      resolveSequence = resolve;
    }));
    renderPage();

    await waitFor(() => expect(mockGetProcedureSequence).toHaveBeenCalledWith('session-1'));
    expect(screen.getByText('要領書を準備しています')).toBeInTheDocument();
    expect(screen.queryByTestId('assembly-procedure-image-with-markers')).not.toBeInTheDocument();

    resolveSequence(expandedFallbackSequence);
    expect(await screen.findByText(/手順 1\/1/)).toBeInTheDocument();
  });

  it('keeps torque recording available when Hermes is unavailable', async () => {
    mockGetHermesGuide.mockImplementation((_sessionId: string, payload: { uiRevision: string }) => Promise.resolve({ status: 'unavailable', uiRevision: payload.uiRevision, message: null, targetKey: null, evidence: [] }));
    mockRecordAssemblyTorque.mockResolvedValue({
      session,
      outcome: { kind: 'accepted_ok' }
    });
    renderPage();

    const button = await findHermesButtonAfterProcedureSettles();
    expect(button).toBeEnabled();
    fireEvent.click(button);
    const unavailableMessage = await screen.findByText('案内は現在利用できません。作業画面はそのまま使用できます。');
    fireEvent.change(screen.getByPlaceholderText('トルク値'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'トルク記録' }));
    await waitFor(() => expect(mockRecordAssemblyTorque).toHaveBeenCalledWith('session-1', expect.objectContaining({ value: 10 })));
    expect(unavailableMessage).toBeInTheDocument();
  });

  it('renders a ready Hermes guide with its evidence and current-bolt target', async () => {
    mockGetHermesGuide.mockImplementation((_sessionId: string, payload: { uiRevision: string }) => Promise.resolve({
      status: 'ready',
      uiRevision: payload.uiRevision,
      message: '締結部を対角順に10 N-mで締め付けます。',
      targetKey: 'current-bolt',
      evidence: [{
        sourceKind: 'assembly_procedure_step',
        documentId: 'procedure-1',
        documentTitle: '公開手順書',
        pageIndex: 2,
        bodyAvailable: true,
        documentUpdatedAt: '2026-07-06T00:00:00.000Z',
        bodyScope: 'page'
      }]
    }));
    renderPage();

    const button = await findHermesButtonAfterProcedureSettles();
    fireEvent.click(button);

    expect(await screen.findByText('締結部を対角順に10 N-mで締め付けます。')).toBeInTheDocument();
    expect(screen.getByText('根拠: 公開手順書 / 3ページ')).toBeInTheDocument();
    expect(document.querySelector('[data-hermes-target="current-bolt"]')).toHaveClass('ring-2', 'ring-cyan-300');
  });

  it('does not render an Hermes response after the work target changes', async () => {
    let resolveGuide: ((value: unknown) => void) | null = null;
    mockGetHermesGuide.mockReturnValue(new Promise((resolve) => { resolveGuide = resolve; }));
    const updatedSession = {
      ...session,
      currentBoltId: null,
      updatedAt: '2026-07-06T00:00:01.000Z'
    };
    mockRecordAssemblyTorque.mockResolvedValue({ session: updatedSession, outcome: { kind: 'accepted_ok' } });
    renderPage();

    await screen.findByRole('button', { name: 'Hermesに確認' });
    fireEvent.click(screen.getByRole('button', { name: 'Hermesに確認' }));
    fireEvent.change(screen.getByPlaceholderText('トルク値'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'トルク記録' }));
    await waitFor(() => expect(mockRecordAssemblyTorque).toHaveBeenCalled());
    resolveGuide?.({
      status: 'ready',
      uiRevision: 'old-revision',
      message: '古い対象への案内',
      targetKey: 'current-bolt',
      evidence: []
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText('古い対象への案内')).not.toBeInTheDocument();
  });

  it('retries a failed sequence request without showing the legacy procedure canvas', async () => {
    mockGetProcedureSequence
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockResolvedValueOnce(expandedFallbackSequence);
    renderPage();

    expect(await screen.findByText('要領書の取得に失敗しました。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '再試行' }));
    expect(screen.getByText('要領書を準備しています')).toBeInTheDocument();
    expect(await screen.findByText(/手順 1\/1/)).toBeInTheDocument();
    expect(mockGetProcedureSequence).toHaveBeenCalledTimes(2);
  });

  it('uses the new viewer empty state when no procedure page is available', async () => {
    mockGetProcedureSequence.mockResolvedValue({
      ...expandedFallbackSequence,
      documents: [],
      steps: []
    });
    renderPage();

    expect(await screen.findByText('表示できる要領書ページがありません')).toBeInTheDocument();
    expect(screen.getByText((_, element) =>
      element?.tagName === 'SPAN' && element.textContent === '要領書'
    )).toBeInTheDocument();
  });

  it('checks loopback health before confirmation without reporting false availability or acquiring a lease', async () => {
    mockGetAssemblyWorkSession.mockResolvedValue(requiredSession);
    mockListCompatibleTorqueWrenches.mockResolvedValue(compatibleTorqueWrenches);
    mockListCurrentTorqueWrenchConfirmations.mockResolvedValue([]);
    const agentFetch = vi.fn().mockResolvedValue(jsonResponse(agentStatus()));
    vi.stubGlobal('fetch', agentFetch);

    renderPage();

    expect(await screen.findByText('現物確認待ち')).toBeInTheDocument();
    expect(screen.queryByText('通信断')).not.toBeInTheDocument();
    expect(screen.queryByText('使用可能')).not.toBeInTheDocument();
    expect(agentFetch.mock.calls.some(([url, init]) =>
      String(url).endsWith('/health') && (init as RequestInit | undefined)?.method === undefined
    )).toBe(true);
    expect(agentFetch.mock.calls.some(([url]) => String(url).endsWith('/heartbeat'))).toBe(false);
    expect(agentFetch.mock.calls.some(([url]) => String(url).endsWith('/lease/acquire'))).toBe(false);
  });

  it('reports an observed loopback failure and recovers to physical-confirmation wait', async () => {
    mockGetAssemblyWorkSession.mockResolvedValue(requiredSession);
    mockListCompatibleTorqueWrenches.mockResolvedValue(compatibleTorqueWrenches);
    mockListCurrentTorqueWrenchConfirmations.mockResolvedValue([]);
    let healthAttempts = 0;
    // 2秒ごとの定期確認が成功すると「通信断」は消える。復旧させる時点をテストが決め、
    // 「通信断」を確かめる前に次の確認が成功して表示が消える競合をなくす。
    let agentRecovered = false;
    const agentFetch = vi.fn().mockImplementation((url: string) => {
      if (String(url).endsWith('/health')) {
        healthAttempts += 1;
        if (!agentRecovered) return Promise.reject(new TypeError('connection refused'));
      }
      return Promise.resolve(jsonResponse(agentStatus()));
    });
    vi.stubGlobal('fetch', agentFetch);

    renderPage();

    expect(await screen.findByText('通信断')).toBeInTheDocument();
    agentRecovered = true;
    await waitFor(() => expect(screen.getByText('現物確認待ち')).toBeInTheDocument(), { timeout: 3500 });
    expect(screen.queryByText('torque-agentとの通信が切れました。接続状態を確認してください。')).not.toBeInTheDocument();
    expect(healthAttempts).toBeGreaterThanOrEqual(2);
  });

  it('reuses physical confirmation but requires an explicit connection-lease start action', async () => {
    mockGetAssemblyWorkSession.mockResolvedValue(requiredSession);
    mockListCompatibleTorqueWrenches.mockResolvedValue(compatibleTorqueWrenches);
    mockListCurrentTorqueWrenchConfirmations.mockResolvedValue(reusableTorqueConfirmation);
    const agentFetch = vi.fn().mockResolvedValue(jsonResponse(agentStatus()));
    vi.stubGlobal('fetch', agentFetch);

    renderPage();

    expect(await screen.findByText('同じ締付条件の現物確認を引継ぎ済み・使用開始が必要です')).toBeInTheDocument();
    const tighteningPane = screen.getByRole('heading', { name: '締付' }).closest('section');
    expect(tighteningPane).not.toBeNull();
    expect(tighteningPane).toHaveClass('overflow-x-hidden', 'overflow-y-auto');
    expect(screen.getByLabelText('使用する物理トルクレンチ')).toHaveClass('w-full', 'min-w-0', 'max-w-full');
    expect(screen.getByText('使用開始待ち')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '現物確認済み' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'このレンチを使用開始' })).toBeEnabled();
    expect(mockListCurrentTorqueWrenchConfirmations).toHaveBeenCalledWith('session-1');
    expect(agentFetch.mock.calls.some(([url]) => String(url).endsWith('/lease/acquire'))).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'このレンチを使用開始' }));
    await waitFor(() => {
      expect(agentFetch.mock.calls.some(([url]) => String(url).endsWith('/lease/acquire'))).toBe(true);
    });
  });

  it('refreshes the right-pane history immediately after a committed torque notification', async () => {
    class MockWebSocket {
      static instance: MockWebSocket | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;

      constructor(public readonly url: string) {
        MockWebSocket.instance = this;
      }

      close() {
        return undefined;
      }
    }

    const committedSession: AssemblyWorkSessionDto = {
      ...requiredSession,
      torqueRecords: [{
        id: 'record-1',
        sessionId: 'session-1',
        templateBoltId: 'bolt-1',
        attempt: 1,
        inputSource: 'agent',
        value: '4.24',
        judgement: 'ok',
        accepted: true,
        ignoredReason: null,
        serialNumberSnapshot: 'TW-A103',
        sourceEventKey: 'event-1',
        recordedAt: '2026-07-24T00:00:00.000Z',
        createdAt: '2026-07-24T00:00:00.000Z',
        tighteningId: 'BOLT-1',
        markerNo: 1,
        areaId: 'area-1',
        areaName: 'ストッパー取付'
      }]
    };
    mockGetAssemblyWorkSession
      .mockResolvedValueOnce(requiredSession)
      .mockResolvedValue(committedSession);
    mockListCompatibleTorqueWrenches.mockResolvedValue(compatibleTorqueWrenches);
    mockListCurrentTorqueWrenchConfirmations.mockResolvedValue(reusableTorqueConfirmation);
    vi.stubGlobal('WebSocket', MockWebSocket);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(agentStatus())));

    renderPage();

    await screen.findByText('同じ締付条件の現物確認を引継ぎ済み・使用開始が必要です');
    await waitFor(() => expect(MockWebSocket.instance).not.toBeNull());
    act(() => {
      MockWebSocket.instance?.onmessage?.({
        data: JSON.stringify({
          type: 'torqueRecordCommitted',
          sessionId: 'session-1',
          sourceEventKey: 'event-1',
          capturedAt: '2026-07-24T00:00:00.000Z',
          acknowledgedAt: '2026-07-24T00:00:00.050Z'
        })
      } as MessageEvent);
    });

    expect(await screen.findByText('4.24')).toBeInTheDocument();
    expect(screen.getByText('4.24')).toHaveClass('text-2xl', 'font-bold', 'tabular-nums');
    expect(screen.getByText('OK')).toHaveClass('text-2xl', 'font-bold', 'tabular-nums');
    expect(screen.getByText('丸数字 1 / TW-A103')).toBeInTheDocument();
    expect(mockGetAssemblyWorkSession).toHaveBeenCalledTimes(2);
  });

  it('shows the manual-input area restart message when a device NG requiring a restart arrives', async () => {
    class MockWebSocket {
      static instance: MockWebSocket | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;

      constructor(public readonly url: string) {
        MockWebSocket.instance = this;
      }

      close() {
        return undefined;
      }
    }

    const ngRecord = (n: number, requiresAreaRestart: boolean) => ({
      id: `record-${n}`,
      sessionId: 'session-1',
      templateBoltId: 'bolt-1',
      attempt: n,
      inputSource: 'agent' as const,
      value: '12',
      judgement: 'ng' as const,
      accepted: false,
      ignoredReason: null,
      sourceEventKey: `event-${n}`,
      recordedAt: `2026-07-24T00:00:0${n}.000Z`,
      createdAt: `2026-07-24T00:00:0${n}.000Z`,
      tighteningId: 'BOLT-1',
      markerNo: 1,
      areaId: 'area-1',
      areaName: 'ストッパー取付',
      requiresAreaRestart
    });
    const twoNg = { ...requiredSession, torqueRecords: [ngRecord(1, false), ngRecord(2, false)] };
    const threeNg = { ...requiredSession, torqueRecords: [...twoNg.torqueRecords, ngRecord(3, true)] };
    let served: AssemblyWorkSessionDto = twoNg;
    mockGetAssemblyWorkSession.mockImplementation(() => Promise.resolve(served));
    mockListCompatibleTorqueWrenches.mockResolvedValue(compatibleTorqueWrenches);
    mockListCurrentTorqueWrenchConfirmations.mockResolvedValue(reusableTorqueConfirmation);
    vi.stubGlobal('WebSocket', MockWebSocket);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(agentStatus())));

    renderPage();

    await screen.findByText('同じ締付条件の現物確認を引継ぎ済み・使用開始が必要です');
    expect(screen.queryByText('NGです。上限超過が続いています。エリアやり直しを確認してください。')).not.toBeInTheDocument();
    await waitFor(() => expect(MockWebSocket.instance).not.toBeNull());
    const notify = (sourceEventKey: string) => act(() => {
      MockWebSocket.instance?.onmessage?.({
        data: JSON.stringify({
          type: 'torqueRecordCommitted',
          sessionId: 'session-1',
          sourceEventKey,
          acknowledgedAt: '2026-07-24T00:00:09.050Z'
        })
      } as MessageEvent);
    });
    const restartMessage = 'NGです。上限超過が続いています。エリアやり直しを確認してください。';

    served = threeNg;
    notify('event-3');
    expect(await screen.findByText(restartMessage)).toBeInTheDocument();

    // 取り込み直し(無視した記録)が届いても、知らせは消さない。
    const replayed = { ...ngRecord(4, false), judgement: 'ignored' as const, ignoredReason: 'MEMORY_REPLAY' };
    served = { ...threeNg, torqueRecords: [...threeNg.torqueRecords, replayed] };
    notify('event-4');
    await waitFor(() => expect(mockGetAssemblyWorkSession.mock.results.length).toBeGreaterThan(2));
    await waitFor(() => expect(screen.getByText(restartMessage)).toBeInTheDocument());

    // やり直し後に OK が届いたら、知らせを消す。
    const ok = { ...ngRecord(5, false), value: '10', judgement: 'ok' as const, accepted: true };
    served = { ...served, torqueRecords: [...served.torqueRecords, ok] };
    notify('event-5');
    await waitFor(() => expect(screen.queryByText(restartMessage)).not.toBeInTheDocument());
  });

  it('audit: binds a manual retry to the displayed bolt or reloads the session after a lost response', async () => {
    mockRecordAssemblyTorque.mockRejectedValue(new Error('応答なし'));
    renderPage();
    const field = await screen.findByPlaceholderText('トルク値');
    fireEvent.change(field, { target: { value: '10.5' } });
    const record = screen.getByRole('button', { name: 'トルク記録' });
    const reads = mockGetAssemblyWorkSession.mock.calls.length;
    fireEvent.click(record);
    await screen.findByText('応答なし');
    expect(mockRecordAssemblyTorque).toHaveBeenCalledOnce();
    fireEvent.click(record);
    await waitFor(() => expect(record).toBeEnabled());
    expect(mockGetAssemblyWorkSession.mock.calls.length).toBeGreaterThan(reads);
    expect(mockRecordAssemblyTorque.mock.calls[1][1]).toMatchObject({
      expectedBoltId: session.currentBoltId, expectedRecordCount: 0
    });
  });

  it.each(['bolt-2', 'bolt-1'])('clears the reading after a lost response when the server recorded it and targets %s', async boltId => {
    mockGetAssemblyWorkSession.mockResolvedValueOnce(twoBoltSession);
    mockRecordAssemblyTorque.mockRejectedValueOnce(new Error('応答なし'));
    renderPage();
    const field = await screen.findByPlaceholderText('トルク値');
    mockGetAssemblyWorkSession.mockResolvedValueOnce({
      ...twoBoltSession, currentBoltId: boltId,
      torqueRecords: [{
        id: 'record-1', templateBoltId: 'bolt-1', value: '10.5', inputSource: 'manual',
        markerNo: 1, judgement: boltId === 'bolt-1' ? 'ng' : 'ok', recordedAt: session.startedAt
      }]
    });
    fireEvent.change(field, { target: { value: '10.5' } });
    const record = screen.getByRole('button', { name: 'トルク記録' });
    fireEvent.click(record);
    await screen.findByText('応答なし');
    expect(mockGetAssemblyWorkSession).toHaveBeenCalledTimes(2);
    expect(field).toHaveValue('');
    expect(record).toBeDisabled();
    expect(mockRecordAssemblyTorque).toHaveBeenCalledOnce();
  });

  it('clears a stale reading when a later session refresh changes only the bolt after reload failed', async () => {
    mockGetAssemblyWorkSession.mockResolvedValueOnce(twoBoltSession);
    mockRecordAssemblyTorque.mockRejectedValueOnce(new Error('応答なし'));
    renderPage();
    const field = await screen.findByPlaceholderText('トルク値');
    mockGetAssemblyWorkSession.mockRejectedValueOnce(new Error('offline'));
    fireEvent.change(field, { target: { value: '10.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'トルク記録' }));
    await screen.findByText('応答なし');
    expect(field).toHaveValue('10.5');
    const refresh = vi.mocked(useTorqueRecordLiveRefresh).mock.lastCall![0].onSessionLoaded;
    act(() => refresh({ ...twoBoltSession }));
    expect(field).toHaveValue('10.5');
    act(() => refresh({ ...twoBoltSession, currentBoltId: 'bolt-2' }));
    expect(screen.getAllByText('丸数字 2').length).toBeGreaterThan(0);
    expect(field).toHaveValue('');
    expect(screen.getByRole('button', { name: 'トルク記録' })).toBeDisabled();
  });

  it('locks manual input and source until torque recording completes', async () => {
    let finish!: () => void;
    mockRecordAssemblyTorque.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ session, outcome: { kind: 'accepted_ok' } });
    }));
    renderPage();
    const field = await screen.findByPlaceholderText('トルク値');
    fireEvent.change(field, { target: { value: '10.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'トルク記録' }));
    expect(mockRecordAssemblyTorque).toHaveBeenCalledWith(session.id, expect.objectContaining({ value: 10.5, source: 'manual' }));
    expect(field).toBeDisabled();
    expect(screen.getByDisplayValue('手入力')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'トルク記録' })).toBeDisabled();
    await act(async () => finish());
    expect(field).toBeEnabled();
    expect(field).toHaveValue('');
    expect(screen.getByDisplayValue('手入力')).toBeEnabled();
  });

  it('enables and highlights manual torque recording only for a valid numeric value', async () => {
    renderPage();
    await screen.findByRole('heading', { name: '組立作業' });

    const recordButton = screen.getByRole('button', { name: 'トルク記録' });
    expect(recordButton).toBeDisabled();
    expect(recordButton).not.toHaveClass('bg-emerald-500');

    fireEvent.change(screen.getByPlaceholderText('トルク値'), { target: { value: 'invalid' } });
    expect(recordButton).toBeDisabled();

    fireEvent.change(screen.getByPlaceholderText('トルク値'), { target: { value: '10.5' } });
    expect(recordButton).toBeEnabled();
    expect(recordButton).toHaveClass('bg-emerald-500');
  });

  it('reports a failed explicit acquire request as loopback communication loss', async () => {
    mockGetAssemblyWorkSession.mockResolvedValue(requiredSession);
    mockListCompatibleTorqueWrenches.mockResolvedValue(compatibleTorqueWrenches);
    mockListCurrentTorqueWrenchConfirmations.mockResolvedValue(reusableTorqueConfirmation);
    let acquireAttempted = false;
    const agentFetch = vi.fn().mockImplementation((url: string) => {
      if (String(url).endsWith('/lease/acquire')) {
        acquireAttempted = true;
        return Promise.reject(new TypeError('connection refused'));
      }
      // 使用開始の失敗後に2秒ごとの定期確認が成功すると、表示は「使用開始待ち」に戻る。
      // 負荷が高いと失敗と次の確認が同じ描画にまとまり「通信断」が一度も出ないため、
      // 失敗後は torque-agent が応答しない状態にして、失敗の表示だけを確かめる。
      if (acquireAttempted) return new Promise(() => {});
      return Promise.resolve(jsonResponse(agentStatus()));
    });
    vi.stubGlobal('fetch', agentFetch);

    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'このレンチを使用開始' }));
    expect(await screen.findByText('通信断')).toBeInTheDocument();
    expect(screen.getByText('torque-agentとの通信が切れました。接続状態を確認してください。')).toBeInTheDocument();
  });

  it('blocks rapid click-through and requires a delayed physical-presence checkbox before takeover', async () => {
    mockGetAssemblyWorkSession.mockResolvedValue(requiredSession);
    mockListCompatibleTorqueWrenches.mockResolvedValue(compatibleTorqueWrenches);
    mockListCurrentTorqueWrenchConfirmations.mockResolvedValue(reusableTorqueConfirmation);
    const remoteOwner = agentStatus({
      state: 'owned_by_other',
      owner: { clientDeviceName: 'StoneBase', clientDeviceLocation: '1F' },
      lastError: 'TORQUE_WRENCH_LEASE_HELD'
    });
    const handoffWait = agentStatus({ state: 'handoff_wait', leaseOwned: true });
    let acquireAttempted = false;
    let takenOver = false;
    const agentFetch = vi.fn().mockImplementation((url: string) => {
      if (String(url).endsWith('/lease/takeover')) {
        takenOver = true;
        return Promise.resolve(jsonResponse(handoffWait));
      }
      if (String(url).endsWith('/lease/acquire')) acquireAttempted = true;
      // 引継ぎ後の定期確認も引継ぎ待機中を返す。他端末の使用中を返し続けると、
      // 2秒ごとの確認で「引継ぎ待機中」が消え、確認と競合する。
      if (takenOver) return Promise.resolve(jsonResponse(handoffWait));
      return Promise.resolve(jsonResponse(acquireAttempted ? remoteOwner : agentStatus()));
    });
    vi.stubGlobal('fetch', agentFetch);

    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'このレンチを使用開始' }));
    expect(await screen.findByText((_, element) => element?.textContent === 'StoneBase（1F） が使用中')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '現物が手元にあるため引き継ぐ' }));
    expect(agentFetch.mock.calls.some(([url]) => String(url).endsWith('/lease/takeover'))).toBe(false);
    expect(screen.getByText('レンチ本体がこの端末の前にあることを、もう一度確認してください。')).toBeInTheDocument();
    const presenceCheckbox = screen.getByRole('checkbox', { name: 'レンチ本体がこの端末の前にあることを確認しました' });
    const takeoverButton = screen.getByRole('button', { name: '確認して接続権を引き継ぐ' });
    expect(presenceCheckbox).toBeDisabled();
    expect(takeoverButton).toBeDisabled();

    presenceCheckbox.click();
    takeoverButton.click();
    expect(presenceCheckbox).not.toBeChecked();
    expect(agentFetch.mock.calls.some(([url]) => String(url).endsWith('/lease/takeover'))).toBe(false);

    await waitFor(() => expect(presenceCheckbox).toBeEnabled(), { timeout: 3000 });
    expect(takeoverButton).toBeDisabled();
    fireEvent.click(presenceCheckbox);
    expect(takeoverButton).toBeEnabled();
    fireEvent.click(takeoverButton);
    await waitFor(() => {
      expect(agentFetch.mock.calls.some(([url]) => String(url).endsWith('/lease/takeover'))).toBe(true);
      expect(screen.getByText('引継ぎ待機中')).toBeInTheDocument();
    });
  });

  it('renders Bluetooth waiting and ready states and explicitly releases ownership', async () => {
    mockGetAssemblyWorkSession.mockResolvedValue(requiredSession);
    mockListCompatibleTorqueWrenches.mockResolvedValue(compatibleTorqueWrenches);
    mockListCurrentTorqueWrenchConfirmations.mockResolvedValue(reusableTorqueConfirmation);
    // Bluetooth の準備完了はテストが決める。2秒ごとの定期確認の回数で切り替えると、
    // 負荷が高いときに「Bluetooth接続待ち」を確かめる前に準備完了へ進んで競合する。
    let bluetoothConnected = false;
    const agentFetch = vi.fn().mockImplementation((url: string) => {
      if (String(url).endsWith('/lease/release')) return Promise.resolve(jsonResponse(agentStatus()));
      if (String(url).endsWith('/health')) return Promise.resolve(jsonResponse(agentStatus()));
      return Promise.resolve(jsonResponse(agentStatus({
        state: 'owned_by_self',
        leaseOwned: true,
        selfOwnedToken: {
          targetKind: 'assembly',
          sessionId: 'session-1',
          torqueWrenchProfileId: 'profile-1',
          leaseId: 'lease-1',
          generation: 1
        },
        ready: bluetoothConnected,
        bluetoothPowered: bluetoothConnected,
        hidExclusive: bluetoothConnected
      })));
    });
    vi.stubGlobal('fetch', agentFetch);

    renderPage();

    expect(await screen.findByText('Bluetooth接続待ち')).toBeInTheDocument();
    const statusRegion = screen.getByTestId('assembly-work-session-status');
    expect(statusRegion).not.toHaveClass('h-14', 'overflow-y-auto');
    expect(statusRegion.closest('header')).not.toBeNull();
    expect(screen.getByText('接続権を取得しました。Bluetooth接続を待っています。')).toBeInTheDocument();
    bluetoothConnected = true;
    await waitFor(() => expect(screen.getAllByText('入力待機中').length).toBeGreaterThanOrEqual(1), { timeout: 3500 });
    expect(screen.queryByText('接続権を取得しました。Bluetooth接続を待っています。')).not.toBeInTheDocument();
    expect(screen.getByTestId('assembly-work-session-status')).toBe(statusRegion);
    expect(statusRegion.closest('header')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '使用終了' }));
    await waitFor(() => {
      expect(agentFetch.mock.calls.some(([url]) => String(url).endsWith('/lease/release'))).toBe(true);
      expect(screen.getByText('使用開始待ち')).toBeInTheDocument();
    });
  });

  it('does not render browser disarming after the last bolt as a connection failure', async () => {
    mockGetAssemblyWorkSession.mockResolvedValue({
      ...requiredSession,
      currentBoltId: null
    });
    const agentFetch = vi.fn().mockResolvedValue(jsonResponse(agentStatus({
      lastError: 'BROWSER_DISARMED'
    })));
    vi.stubGlobal('fetch', agentFetch);

    renderPage();

    await waitFor(() => {
      expect(agentFetch.mock.calls.some(([url]) => String(url).endsWith('/heartbeat'))).toBe(true);
      expect(screen.getByText('待機中')).toBeInTheDocument();
    });
    expect(screen.queryByText(/トルクレンチ接続を開始できませんでした/)).not.toBeInTheDocument();
  });

  it('replaces an acquired message when a later heartbeat reports communication loss', async () => {
    mockGetAssemblyWorkSession.mockResolvedValue(requiredSession);
    mockListCompatibleTorqueWrenches.mockResolvedValue(compatibleTorqueWrenches);
    mockListCurrentTorqueWrenchConfirmations.mockResolvedValue(reusableTorqueConfirmation);
    let acquired = false;
    // Pi 5 との通信断を返し始める時点はテストが決める。取得直後から返すと、
    // 負荷が高いときに取得の表示と次の定期確認が同じ描画にまとまり、取得の表示が出ない。
    let piCommunicationLost = false;
    const agentFetch = vi.fn().mockImplementation((url: string) => {
      if (String(url).endsWith('/health')) {
        return Promise.resolve(jsonResponse(agentStatus()));
      }
      if (String(url).endsWith('/lease/acquire')) {
        acquired = true;
        return Promise.resolve(jsonResponse(agentStatus({ state: 'owned_by_self', leaseOwned: true })));
      }
      if (String(url).endsWith('/heartbeat') && acquired) {
        return Promise.resolve(jsonResponse(piCommunicationLost
          ? agentStatus({ state: 'communication_lost', lastError: 'LEASE_RENEW_FAILED' })
          : agentStatus({ state: 'owned_by_self', leaseOwned: true })));
      }
      return Promise.resolve(jsonResponse(agentStatus()));
    });
    vi.stubGlobal('fetch', agentFetch);

    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'このレンチを使用開始' }));
    expect(await screen.findByText('接続権を取得しました。Bluetooth接続を待っています。')).toBeInTheDocument();
    piCommunicationLost = true;
    await waitFor(() => {
      expect(screen.getByText('Pi 5との通信が切れたため接続を停止しました。もう一度「このレンチを使用開始」を押してください。')).toBeInTheDocument();
    }, { timeout: 3500 });
    expect(screen.queryByText('接続権を取得しました。Bluetooth接続を待っています。')).not.toBeInTheDocument();
  });

  it('shows communication loss when the loopback agent cannot be reached', async () => {
    mockGetAssemblyWorkSession.mockResolvedValue(requiredSession);
    mockListCompatibleTorqueWrenches.mockResolvedValue(compatibleTorqueWrenches);
    mockListCurrentTorqueWrenchConfirmations.mockResolvedValue(reusableTorqueConfirmation);
    const agentFetch = vi.fn().mockRejectedValue(new TypeError('connection refused'));
    vi.stubGlobal('fetch', agentFetch);

    renderPage();

    await waitFor(() => expect(agentFetch).toHaveBeenCalled());
    // fetch の失敗が画面に反映されるのは呼び出しの後なので、表示は待って確かめる。
    expect(await screen.findByText('通信断')).toBeInTheDocument();
  });

  it('shows the BOLT target before connection and performs one idempotent confirm/acquire action', async () => {
    mockGetAssemblyWorkSession.mockResolvedValue(requiredSession);
    mockListCompatibleTorqueWrenches.mockResolvedValue(boltConditionTorqueWrenches);
    const agentFetch = vi.fn().mockImplementation((url: string) => String(url).endsWith('/lease/acquire')
      ? jsonResponse(agentStatus({
          state: 'owned_by_self',
          leaseOwned: true,
          selfOwnedToken: {
            targetKind: 'assembly',
            sessionId: 'session-1',
            torqueWrenchProfileId: 'profile-bolt-1',
            leaseId: 'lease-bolt-1',
            generation: 1
          }
        }))
      : jsonResponse(agentStatus()));
    mockConfirmAssemblyTorqueWrench.mockResolvedValue({
      id: 'confirmation-bolt-1',
      torqueWrenchProfileId: 'profile-bolt-1',
      settingHistoryId: null,
      settingVerificationMode: 'BOLT_CONDITION_ONLY'
    });
    vi.stubGlobal('fetch', agentFetch);

    renderPage();

    const target = await screen.findByTestId('assembly-bolt-condition-target');
    expect(target).toHaveTextContent('設定照合対象外');
    expect(target).toHaveTextContent('TW-BOLT-01');
    expect(target).toHaveTextContent('MH-AX / 標準');
    expect(target).toHaveTextContent('9 N-m');
    expect(target).toHaveTextContent('10 N-m');
    expect(target).toHaveTextContent('11 N-m');
    expect(mockListCurrentTorqueWrenchConfirmations).not.toHaveBeenCalled();

    const connect = screen.getByRole('button', { name: 'レンチ本体を表示値に設定して接続' });
    await waitFor(() => expect(connect).toBeEnabled());
    fireEvent.click(connect);
    fireEvent.click(connect);

    await waitFor(() => {
      expect(mockConfirmAssemblyTorqueWrench).toHaveBeenCalledTimes(1);
      expect(agentFetch.mock.calls.filter(([url]) => String(url).endsWith('/lease/acquire'))).toHaveLength(1);
    });
  });

  it('keeps the BOLT confirmation/requestId for an ordinary connection retry', async () => {
    mockGetAssemblyWorkSession.mockResolvedValue(requiredSession);
    mockListCompatibleTorqueWrenches.mockResolvedValue(boltConditionTorqueWrenches);
    let acquireAttempts = 0;
    const agentFetch = vi.fn().mockImplementation((url: string) => {
      if (String(url).endsWith('/lease/acquire')) {
        acquireAttempts += 1;
        if (acquireAttempts === 1) return Promise.reject(new TypeError('connection refused'));
        return Promise.resolve(jsonResponse(agentStatus({
          state: 'owned_by_self',
          leaseOwned: true,
          selfOwnedToken: {
            targetKind: 'assembly',
            sessionId: 'session-1',
            torqueWrenchProfileId: 'profile-bolt-1',
            leaseId: 'lease-bolt-1',
            generation: 1
          }
        })));
      }
      return Promise.resolve(jsonResponse(agentStatus()));
    });
    mockConfirmAssemblyTorqueWrench.mockResolvedValue({
      id: 'confirmation-bolt-1',
      torqueWrenchProfileId: 'profile-bolt-1',
      settingHistoryId: null,
      settingVerificationMode: 'BOLT_CONDITION_ONLY'
    });
    vi.stubGlobal('fetch', agentFetch);

    renderPage();
    const connect = await screen.findByRole('button', { name: 'レンチ本体を表示値に設定して接続' });
    await waitFor(() => expect(connect).toBeEnabled());
    fireEvent.click(connect);
    expect(await screen.findAllByText('確認済み・接続を再試行')).not.toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'レンチ本体を表示値に設定して接続' }));
    await waitFor(() => {
      expect(mockConfirmAssemblyTorqueWrench).toHaveBeenCalledTimes(1);
      expect(agentFetch.mock.calls.filter(([url]) => String(url).endsWith('/lease/acquire'))).toHaveLength(2);
    });
    const acquireBodies = agentFetch.mock.calls
      .filter(([url]) => String(url).endsWith('/lease/acquire'))
      .map(([, init]) => JSON.parse(String((init as RequestInit).body)) as { requestId: string });
    expect(acquireBodies[0]?.requestId).toBe(acquireBodies[1]?.requestId);
  });

  it('clears the BOLT confirmation after release so the next connection confirms afresh', async () => {
    mockGetAssemblyWorkSession.mockResolvedValue(requiredSession);
    mockListCompatibleTorqueWrenches.mockResolvedValue(boltConditionTorqueWrenches);
    let acquired = false;
    const agentFetch = vi.fn().mockImplementation((url: string) => {
      if (String(url).endsWith('/lease/release')) {
        acquired = false;
        return Promise.resolve(jsonResponse(agentStatus()));
      }
      if (String(url).endsWith('/lease/acquire')) {
        acquired = true;
        return Promise.resolve(jsonResponse(agentStatus({
          state: 'owned_by_self',
          leaseOwned: true,
          selfOwnedToken: {
            targetKind: 'assembly',
            sessionId: 'session-1',
            torqueWrenchProfileId: 'profile-bolt-1',
            leaseId: 'lease-bolt-1',
            generation: 1
          }
        })));
      }
      return Promise.resolve(jsonResponse(agentStatus(acquired ? {
        state: 'owned_by_self',
        leaseOwned: true,
        selfOwnedToken: {
          targetKind: 'assembly',
          sessionId: 'session-1',
          torqueWrenchProfileId: 'profile-bolt-1',
          leaseId: 'lease-bolt-1',
          generation: 1
        }
      } : {})));
    });
    mockConfirmAssemblyTorqueWrench.mockImplementation(async () => ({
      id: `confirmation-bolt-${mockConfirmAssemblyTorqueWrench.mock.calls.length + 1}`,
      torqueWrenchProfileId: 'profile-bolt-1',
      settingHistoryId: null,
      settingVerificationMode: 'BOLT_CONDITION_ONLY'
    }));
    vi.stubGlobal('fetch', agentFetch);

    renderPage();
    const connect = await screen.findByRole('button', { name: 'レンチ本体を表示値に設定して接続' });
    await waitFor(() => expect(connect).toBeEnabled());
    fireEvent.click(connect);
    await waitFor(() => expect(mockConfirmAssemblyTorqueWrench).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole('button', { name: '使用終了' }));
    await waitFor(() => {
      expect(agentFetch.mock.calls.some(([url]) => String(url).endsWith('/lease/release'))).toBe(true);
      expect(screen.getByRole('button', { name: 'レンチ本体を表示値に設定して接続' })).toBeEnabled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'レンチ本体を表示値に設定して接続' }));
    await waitFor(() => expect(mockConfirmAssemblyTorqueWrench).toHaveBeenCalledTimes(2));
  });
});
