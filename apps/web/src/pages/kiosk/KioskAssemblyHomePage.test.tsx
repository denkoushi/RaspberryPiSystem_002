import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { KioskAssemblyHomePage } from './KioskAssemblyHomePage';

import type { AssemblyLotSummaryDto, AssemblySeibanCandidateDto, AssemblyWorkSessionSummaryDto } from '../../features/assembly/types';

const mockCreateAssemblyLot = vi.fn();
const mockListAssemblyLotSummaries = vi.fn();
const mockListAssemblySeibanCandidates = vi.fn();
const mockListAssemblyWorkSessionSummaries = vi.fn();
const mockStartAssemblyLotSerial = vi.fn();
const mockListAssemblySeibanLotQuantities = vi.fn();
const mockInvalidateAssemblyWorkUnit = vi.fn();
let mockNfcEvent: { uid: string; timestamp: string } | null = null;

vi.mock('../../api/client', () => ({
  createAssemblyLot: (...args: unknown[]) => mockCreateAssemblyLot(...args),
  listAssemblyLotSummaries: (...args: unknown[]) => mockListAssemblyLotSummaries(...args),
  listAssemblySeibanCandidates: (...args: unknown[]) => mockListAssemblySeibanCandidates(...args),
  listAssemblyWorkSessionSummaries: (...args: unknown[]) => mockListAssemblyWorkSessionSummaries(...args),
  startAssemblyLotSerial: (...args: unknown[]) => mockStartAssemblyLotSerial(...args),
  listAssemblySeibanLotQuantities: (...args: unknown[]) => mockListAssemblySeibanLotQuantities(...args),
  invalidateAssemblyWorkUnit: (...args: unknown[]) => mockInvalidateAssemblyWorkUnit(...args)
}));

vi.mock('../../hooks/useNfcStream', () => ({
  useNfcStream: () => mockNfcEvent
}));

const candidate: AssemblySeibanCandidateDto = {
  fseiban: 'ASMTEST-A1',
  machineName: 'MH-AX',
  machineNameSource: 'production_schedule',
  activeTemplate: {
    id: 'template-1',
    modelCode: 'MH-AX',
    procedurePattern: '標準',
    name: 'MH-AX 標準',
    version: 1
  }
};

const candidateWithoutTemplate: AssemblySeibanCandidateDto = {
  fseiban: 'ASMTEST-B1',
  machineName: 'MH-NO-TEMPLATE',
  machineNameSource: 'production_schedule',
  activeTemplate: null
};

const inProgressSession: AssemblyWorkSessionSummaryDto = {
  id: 'session-2',
  workUnitId: 'work-unit-session-2',
  lotSerialId: null,
  templateId: 'template-1',
  status: 'in_progress',
  productNo: 'ASM-START-001',
  serialNo: 'S002',
  nameplateNo: 'S002',
  operatorNameSnapshot: '佐藤',
  targetUnit: 'MACHINE-X',
  torqueWrenchId: 'CEM20N3X10D-BTLA',
  startedAt: '2026-07-06T00:00:00.000Z',
  completedAt: null,
  cancelledAt: null,
  updatedAt: '2026-07-06T00:01:00.000Z',
  templateModelCode: 'MACHINE-X',
  templateProcedurePattern: '標準',
  templateName: 'MACHINE-X 標準',
  templateVersion: 1,
  currentAreaId: 'area-1',
  currentAreaName: 'ストッパー取付',
  currentBoltId: 'bolt-1',
  currentBoltMarkerNo: 1,
  acceptedBoltCount: 0,
  totalBoltCount: 1,
  approval: null
};

const completedSession: AssemblyWorkSessionSummaryDto = {
  ...inProgressSession,
  id: 'session-completed-1',
  status: 'completed',
  productNo: 'ASM-DONE-001',
  completedAt: '2026-07-06T02:00:00.000Z',
  currentAreaId: null,
  currentAreaName: null,
  currentBoltId: null,
  currentBoltMarkerNo: null,
  acceptedBoltCount: 1,
  totalBoltCount: 1,
  approval: null
};

const registeredLot: AssemblyLotSummaryDto = {
  id: 'lot-1',
  templateId: 'template-1',
  productNo: 'ASMTEST-A1',
  expectedQuantity: 2,
  registeredSerialCount: 2,
  notStartedCount: 1,
  inProgressCount: 1,
  completedCount: 0,
  cancelledCount: 0,
  approvedCount: 0,
  isWorkComplete: false,
  isFullyApproved: false,
  operatorEmployeeId: null,
  operatorNameSnapshot: '佐藤',
  targetUnit: 'MH-AX',
  torqueWrenchId: 'CEM20N3X10D-BTLA',
  clientDeviceId: null,
  clientDeviceNameSnapshot: null,
  createdAt: '2026-07-06T00:00:00.000Z',
  updatedAt: '2026-07-06T00:01:00.000Z',
  template: {
    id: 'template-1',
    modelCode: 'MH-AX',
    procedurePattern: '標準',
    name: 'MH-AX 標準',
    version: 1
  },
  serials: [
    {
      id: 'lot-serial-1',
      workUnitId: 'work-unit-lot-1',
      lotId: 'lot-1',
      sortOrder: 0,
      serialNo: 'S001',
      status: 'not_started',
      workSessionId: null,
      startedAt: null,
      completedAt: null,
      cancelledAt: null,
      updatedAt: '2026-07-06T00:01:00.000Z',
      approval: null
    },
    {
      id: 'lot-serial-2',
      workUnitId: 'work-unit-lot-2',
      lotId: 'lot-1',
      sortOrder: 1,
      serialNo: 'S002',
      status: 'in_progress',
      workSessionId: 'session-2',
      startedAt: '2026-07-06T00:02:00.000Z',
      completedAt: null,
      cancelledAt: null,
      updatedAt: '2026-07-06T00:02:00.000Z',
      approval: null
    }
  ]
};

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/kiosk/assembly']}>
      <Routes>
        <Route path="/kiosk/assembly" element={<KioskAssemblyHomePage />} />
        <Route path="/kiosk/assembly/work-sessions/:sessionId" element={<div>session opened</div>} />
      </Routes>
    </MemoryRouter>
  );
}

describe('KioskAssemblyHomePage', () => {
  beforeEach(() => {
    mockCreateAssemblyLot.mockReset();
    mockListAssemblyLotSummaries.mockReset();
    mockListAssemblySeibanCandidates.mockReset();
    mockListAssemblyWorkSessionSummaries.mockReset();
    mockStartAssemblyLotSerial.mockReset();
    mockListAssemblySeibanLotQuantities.mockReset();
    mockInvalidateAssemblyWorkUnit.mockReset();
    mockNfcEvent = null;
    mockListAssemblyLotSummaries.mockResolvedValue([]);
    mockListAssemblySeibanCandidates.mockResolvedValue([candidate]);
    mockListAssemblyWorkSessionSummaries.mockImplementation((params: { status?: string } = {}) =>
      Promise.resolve(
        params.status === 'in_progress'
          ? [inProgressSession]
          : params.status === 'completed'
            ? [completedSession]
            : []
      )
    );
    mockCreateAssemblyLot.mockResolvedValue(registeredLot);
    mockStartAssemblyLotSerial.mockResolvedValue({ id: 'session-1' });
    mockInvalidateAssemblyWorkUnit.mockResolvedValue({
      id: 'invalidation-1',
      workUnitId: 'work-unit-session-2'
    });
    mockListAssemblySeibanLotQuantities.mockImplementation((productNos: string[]) =>
      Promise.resolve(productNos.map((productNo) => ({ productNo, lotQty: productNo === 'ASMTEST-A1' ? 2 : 1 })))
    );
  });

  it('shows eight text-only menu links in order with unchanged destinations and grouped separators', async () => {
    renderPage();
    const nav = screen.getByRole('navigation', { name: '組立メニュー' });
    const links = within(nav).getAllByRole('link');
    expect(links.map(link => link.getAttribute('aria-label') || link.textContent?.trim())).toEqual([
      '見る', '作る・直す', '使う', '記録確認', 'チェックシート', '製品構成', '訓練', '入荷状況'
    ]);
    expect(links.map(link => link.getAttribute('href'))).toEqual([
      '/kiosk/assembly/manuals',
      '/kiosk/assembly/manuals/workshop',
      '/kiosk/assembly/library?focus=templates',
      '/kiosk/assembly/record-approvals',
      '/kiosk/assembly/check-sheets',
      '/kiosk/assembly/traceability',
      '/kiosk/assembly/training',
      '/kiosk/assembly/arrival'
    ]);
    expect(nav.querySelector('svg')).toBeNull();
    expect(within(nav).queryByText('手順書')).not.toBeInTheDocument();
    expect(within(nav).queryByText('手順を作る')).not.toBeInTheDocument();
    for (const index of [1, 4]) {
      const separator = links[index].nextElementSibling;
      expect(separator).toHaveAttribute('aria-hidden', 'true');
      expect(separator).toHaveClass('w-px', 'h-7');
      expect(separator?.nextElementSibling).toBe(links[index + 1]);
    }
    await waitFor(() => expect(within(links[3]).getByText('1')).toHaveClass('bg-[#f6b93b]'));
    expect(within(links[3]).getByText('1')).toHaveAttribute('aria-hidden', 'true');
  });

  it('places lot registration before the work board in the left column', async () => {
    renderPage();

    const main = screen.getByRole('main');
    const rail = screen.getByRole('complementary', { name: 'ロット登録' });
    expect(main).toHaveClass('xl:grid-cols-[22rem_minmax(0,1fr)]');
    expect(main.firstElementChild).toBe(rail);
    expect(rail).toHaveClass('border-r');
    expect(rail).not.toHaveClass('border-l');
    expect(await screen.findByRole('link', { name: 'ASM-START-001・S002 を再開' })).toBeInTheDocument();
  });

  it('selects a seiban candidate and registers a lot with exact serial count', async () => {
    renderPage();

    expect(screen.getByRole('link', { name: '見る' })).toHaveAttribute('href', '/kiosk/assembly/manuals');
    expect(screen.getByRole('link', { name: '作る・直す' })).toHaveAttribute('href', '/kiosk/assembly/manuals/workshop');
    expect(screen.getByRole('link', { name: '使う' })).toHaveAttribute(
      'href',
      '/kiosk/assembly/library?focus=templates'
    );
    expect(screen.queryByRole('link', { name: '閲覧順設定' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('navigation', { name: '組立メニュー' })).getByRole('link', { name: 'チェックシート' })).toHaveAttribute('href', '/kiosk/assembly/check-sheets');
    expect(screen.getByRole('link', { name: '記録確認' })).toHaveAttribute('href', '/kiosk/assembly/record-approvals');
    fireEvent.change(screen.getByLabelText('製番'), { target: { value: 'asmtest-a' } });

    await waitFor(() =>
      expect(mockListAssemblySeibanCandidates).toHaveBeenCalledWith({ prefix: 'ASMTEST-A', limit: 20 })
    );
    fireEvent.click(await screen.findByText('ASMTEST-A1'));
    await waitFor(() => expect(screen.getByText('発行予定 2/2')).toBeInTheDocument());
    expect(screen.getByText('ASMTEST-A1-001 … ASMTEST-A1-002')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '2台 登録' }));

    await waitFor(() =>
      expect(mockCreateAssemblyLot).toHaveBeenCalledWith({
        templateId: 'template-1',
        productNo: 'ASMTEST-A1',
        expectedQuantity: 2,
        workIdMode: 'auto',
        targetUnit: 'MH-AX',
        torqueWrenchId: 'CEM20N3X10D-BTLA'
      })
    );
    expect(await screen.findByText('ロットを登録しました。')).toBeInTheDocument();
  });

  it('omits legacy torque-wrench input and payload for REQUIRED templates', async () => {
    mockListAssemblySeibanCandidates.mockResolvedValue([
      {
        ...candidate,
        activeTemplate: { ...candidate.activeTemplate!, traceabilityMode: 'REQUIRED' }
      }
    ]);
    renderPage();

    fireEvent.change(screen.getByLabelText('製番'), { target: { value: 'asmtest-a' } });
    fireEvent.click(await screen.findByText('ASMTEST-A1'));
    await waitFor(() => expect(screen.getByText('発行予定 2/2')).toBeInTheDocument());

    expect(screen.queryByLabelText('トルクレンチ')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '2台 登録' }));
    await waitFor(() =>
      expect(mockCreateAssemblyLot).toHaveBeenCalledWith({
        templateId: 'template-1',
        productNo: 'ASMTEST-A1',
        expectedQuantity: 2,
        workIdMode: 'auto',
        targetUnit: 'MH-AX'
      })
    );
  });

  it('starts a not-started serial from a registered lot', async () => {
    mockNfcEvent = { uid: 'NFC-001', timestamp: '2099-01-01T00:00:00.000Z' };
    mockListAssemblyLotSummaries.mockResolvedValue([registeredLot]);
    renderPage();

    expect(await screen.findByRole('heading', { name: '着手前' })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'ASMTEST-A1・S001 を開始' }));

    await waitFor(() =>
      expect(mockStartAssemblyLotSerial).toHaveBeenCalledWith(
        'lot-1',
        'lot-serial-1',
        expect.objectContaining({ operatorNfcTagUid: 'NFC-001', requestId: expect.any(String) })
      )
    );
    expect(await screen.findByText('session opened')).toBeInTheDocument();
  });

  it('does not call the start API until the NFC gate receives a scan', async () => {
    mockListAssemblyLotSummaries.mockResolvedValue([registeredLot]);
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'ASMTEST-A1・S001 を開始' }));

    expect(screen.getByRole('dialog', { name: '作業者確認' })).toBeInTheDocument();
    expect(mockStartAssemblyLotSerial).not.toHaveBeenCalled();
  });

  it('opens the shared invalidation dialog for units in every state and submits password plus reason', async () => {
    mockListAssemblyLotSummaries.mockResolvedValue([registeredLot]);
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'ASMTEST-A1 の台を選んで操作' }));
    const cases = ['ASM-DONE-001・S002', 'ASMTEST-A1・S001', 'ASMTEST-A1・S002'];
    for (const [index, name] of cases.entries()) {
      fireEvent.click(await screen.findByRole('button', { name: `${name} の操作を開く` }));
      const detail = screen.getByRole('region', { name: `${name} の操作` });
      fireEvent.click(within(detail).getByRole('button', { name: '削除' }));
      expect(screen.getByRole('dialog', { name: '作業アイテムを削除' })).toBeInTheDocument();
      if (index < cases.length - 1) {
        fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }));
      }
    }

    fireEvent.change(screen.getByLabelText('管理パスワード'), { target: { value: '2520' } });
    fireEvent.change(screen.getByLabelText('削除理由（必須・500文字以内）'), {
      target: { value: '誤登録を一覧から除外' }
    });
    fireEvent.click(screen.getByRole('button', { name: '削除する' }));

    await waitFor(() =>
      expect(mockInvalidateAssemblyWorkUnit).toHaveBeenCalledWith(
        'work-unit-session-2',
        expect.objectContaining({
          accessPassword: '2520',
          reason: '誤登録を一覧から除外',
          requestId: expect.any(String)
        })
      )
    );
  });

  it('renders in-progress units as direct links back to the work session', async () => {
    renderPage();

    expect(await screen.findByRole('heading', { name: '組立' })).toBeInTheDocument();
    expect(screen.getByText('承認待ち 1')).toBeInTheDocument();

    expect(await screen.findByRole('link', { name: 'ASM-START-001・S002 を再開' })).toHaveAttribute(
      'href',
      '/kiosk/assembly/work-sessions/session-2'
    );
    expect(within(screen.getByRole('link', { name: 'ASM-START-001・S002 を再開' })).getByText('0/1')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'ASM-DONE-001・S002 の操作を開く' }));
    const detail = screen.getByRole('region', { name: 'ASM-DONE-001・S002 の操作' });
    expect(within(detail).getByRole('link', { name: '記録確認' })).toHaveAttribute(
      'href',
      '/kiosk/assembly/record-approvals?sessionId=session-completed-1'
    );
  });

  it('switches the single keypad between seiban and work ID input', async () => {
    renderPage();

    const fseibanInput = screen.getByLabelText('製番');
    const fseibanPad = within(screen.getByRole('group', { name: '製番入力パッド' }));

    fireEvent.click(fseibanPad.getByRole('button', { name: 'A' }));
    fireEvent.click(fseibanPad.getByRole('button', { name: '1' }));
    expect(fseibanInput).toHaveValue('A1');

    fireEvent.click(fseibanPad.getByRole('button', { name: 'BS' }));
    expect(fseibanInput).toHaveValue('A');

    fireEvent.click(fseibanPad.getByRole('button', { name: 'CLR' }));
    expect(fseibanInput).toHaveValue('');

    fireEvent.change(fseibanInput, { target: { value: 'asmtest-a' } });
    fireEvent.click(await screen.findByText('ASMTEST-A1'));
    await waitFor(() => expect(screen.getByText('発行予定 2/2')).toBeInTheDocument());
    expect(screen.queryByLabelText('作業用ID追加')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'ID手入力' }));
    for (const removeButton of screen.getAllByRole('button', { name: /を削除$/ })) {
      fireEvent.click(removeButton);
    }
    const serialInput = screen.getByLabelText('作業用ID追加');
    const serialPad = within(screen.getByRole('group', { name: '作業用ID入力パッド' }));
    fireEvent.click(serialPad.getByRole('button', { name: 'S' }));
    fireEvent.click(serialPad.getByRole('button', { name: '2' }));
    expect(fseibanInput).toHaveValue('ASMTEST-A1');
    expect(serialInput).toHaveValue('S2');

    fireEvent.click(serialPad.getByRole('button', { name: 'CLR' }));
    expect(fseibanInput).toHaveValue('ASMTEST-A1');
    expect(serialInput).toHaveValue('');
  });

  it('keeps the template registration path when the selected seiban has no active template', async () => {
    mockListAssemblySeibanCandidates.mockResolvedValue([candidateWithoutTemplate]);
    renderPage();

    fireEvent.change(screen.getByLabelText('製番'), { target: { value: 'asmtest-b' } });
    await waitFor(() =>
      expect(mockListAssemblySeibanCandidates).toHaveBeenCalledWith({ prefix: 'ASMTEST-B', limit: 20 })
    );
    fireEvent.click(await screen.findByText('ASMTEST-B1'));

    expect(screen.getAllByText('手順なし').length).toBeGreaterThan(0);
    const rail = within(screen.getByRole('complementary', { name: 'ロット登録' }));
    expect(rail.getByRole('link', { name: '手順を作る' })).toHaveAttribute('href', '/kiosk/assembly/library?focus=procedures');
    expect(rail.queryByRole('button', { name: /登録$/ })).not.toBeInTheDocument();
    expect(mockCreateAssemblyLot).not.toHaveBeenCalled();
  });

  it('keeps the seiban keypad enabled while candidate search is in progress', async () => {
    mockListAssemblySeibanCandidates.mockImplementation(
      () => new Promise<AssemblySeibanCandidateDto[]>(() => undefined)
    );

    vi.useFakeTimers();
    try {
      renderPage();
      await vi.runOnlyPendingTimersAsync();

      fireEvent.change(screen.getByLabelText('製番'), { target: { value: 'ASM' } });
      await vi.advanceTimersByTimeAsync(180);

      const fseibanPad = within(screen.getByRole('group', { name: '製番入力パッド' }));
      expect(fseibanPad.getByRole('button', { name: 'A' })).not.toBeDisabled();
      expect(fseibanPad.getByRole('button', { name: 'BS' })).not.toBeDisabled();
      expect(fseibanPad.getByRole('button', { name: 'CLR' })).not.toBeDisabled();
      expect(screen.getByLabelText('製番')).not.toBeDisabled();
      expect(screen.getAllByText('検索中').length).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not fetch lot quantities for unselected seiban candidates', async () => {
    renderPage();

    await waitFor(() => expect(mockListAssemblySeibanLotQuantities).toHaveBeenCalled());
    const initialCalls = mockListAssemblySeibanLotQuantities.mock.calls.at(-1)?.[0] as string[];
    expect(initialCalls).toEqual(expect.arrayContaining(['ASM-START-001', 'ASM-DONE-001']));
    expect(initialCalls).not.toContain('ASMTEST-A1');

    mockListAssemblySeibanLotQuantities.mockClear();
    fireEvent.change(screen.getByLabelText('製番'), { target: { value: 'asmtest-a' } });
    await waitFor(() =>
      expect(mockListAssemblySeibanCandidates).toHaveBeenCalledWith({ prefix: 'ASMTEST-A', limit: 20 })
    );

    expect(mockListAssemblySeibanLotQuantities).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByText('ASMTEST-A1'));
    await waitFor(() =>
      expect(mockListAssemblySeibanLotQuantities).toHaveBeenCalledWith(
        expect.arrayContaining(['ASM-START-001', 'ASM-DONE-001', 'ASMTEST-A1'])
      )
    );
  });

  it('adds title attribute to machine name in candidate list', async () => {
    const longMachineName = 'VERY-LONG-MACHINE-NAME-THAT-GETS-TRUNCATED';
    mockListAssemblySeibanCandidates.mockResolvedValue([{ ...candidate, machineName: longMachineName }]);
    renderPage();

    fireEvent.change(screen.getByLabelText('製番'), { target: { value: 'asmtest' } });
    await waitFor(() =>
      expect(mockListAssemblySeibanCandidates).toHaveBeenCalledWith({ prefix: 'ASMTEST', limit: 20 })
    );

    const candidateButton = (await screen.findByText('ASMTEST-A1')).closest('button');
    expect(candidateButton).not.toBeNull();
    const machineNameSpan = within(candidateButton!).getByText(longMachineName);
    expect(machineNameSpan).toHaveAttribute('title', longMachineName);
  });

  it('lets the operator register fewer units than the production quantity', async () => {
    renderPage();

    fireEvent.change(screen.getByLabelText('製番'), { target: { value: 'asmtest-a' } });
    fireEvent.click(await screen.findByText('ASMTEST-A1'));
    await waitFor(() => expect(screen.getByText('発行予定 2/2')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '台数を減らす' }));
    expect(screen.getByText('発行予定 1/1')).toBeInTheDocument();
    expect(screen.getByText('実績 2台')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '台数を減らす' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '1台 登録' }));
    await waitFor(() =>
      expect(mockCreateAssemblyLot).toHaveBeenCalledWith(expect.objectContaining({ expectedQuantity: 1, workIdMode: 'auto' }))
    );
  });

  it('shows manual lot quantity input and registers a lot when API returns no quantity', async () => {
    mockListAssemblySeibanLotQuantities.mockResolvedValue([]);
    renderPage();

    fireEvent.change(screen.getByLabelText('製番'), { target: { value: 'asmtest-a' } });
    await waitFor(() =>
      expect(mockListAssemblySeibanCandidates).toHaveBeenCalledWith({ prefix: 'ASMTEST-A', limit: 20 })
    );
    fireEvent.click(await screen.findByText('ASMTEST-A1'));
    expect(await screen.findByLabelText('ロット数（手入力）')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('ロット数（手入力）'), { target: { value: '2' } });
    await waitFor(() => expect(screen.getByText('発行予定 2/2')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '2台 登録' }));

    await waitFor(() =>
      expect(mockCreateAssemblyLot).toHaveBeenCalledWith({
        templateId: 'template-1',
        productNo: 'ASMTEST-A1',
        expectedQuantity: 2,
        workIdMode: 'auto',
        targetUnit: 'MH-AX',
        torqueWrenchId: 'CEM20N3X10D-BTLA'
      })
    );
  });

  it('does not show manual lot quantity input when API returns a valid quantity', async () => {
    renderPage();

    fireEvent.change(screen.getByLabelText('製番'), { target: { value: 'asmtest-a' } });
    fireEvent.click(await screen.findByText('ASMTEST-A1'));
    await waitFor(() => expect(screen.getByText('発行予定 2/2')).toBeInTheDocument());

    expect(screen.queryByLabelText('ロット数（手入力）')).not.toBeInTheDocument();
  });

  it('looks up lot quantity with normalized product number keys', async () => {
    mockListAssemblySeibanLotQuantities.mockResolvedValue([{ productNo: '  asmtest-a1  ', lotQty: 2 }]);
    renderPage();

    fireEvent.change(screen.getByLabelText('製番'), { target: { value: 'asmtest-a' } });
    fireEvent.click(await screen.findByText('ASMTEST-A1'));
    await waitFor(() => expect(screen.getByText('発行予定 2/2')).toBeInTheDocument());
    expect(screen.queryByLabelText('ロット数（手入力）')).not.toBeInTheDocument();
  });

  it('blocks lot registration when manual lot quantity is empty or zero', async () => {
    mockListAssemblySeibanLotQuantities.mockResolvedValue([]);
    renderPage();

    fireEvent.change(screen.getByLabelText('製番'), { target: { value: 'asmtest-a' } });
    fireEvent.click(await screen.findByText('ASMTEST-A1'));
    await waitFor(() => expect(screen.getByLabelText('ロット数（手入力）')).toBeInTheDocument());

    expect(screen.getByRole('button', { name: '登録' })).toBeDisabled();

    fireEvent.change(screen.getByLabelText('ロット数（手入力）'), { target: { value: '0' } });
    expect(screen.getByRole('button', { name: '登録' })).toBeDisabled();

    fireEvent.change(screen.getByLabelText('ロット数（手入力）'), { target: { value: '' } });
    expect(screen.getByRole('button', { name: '登録' })).toBeDisabled();
    expect(mockCreateAssemblyLot).not.toHaveBeenCalled();
  });
});
