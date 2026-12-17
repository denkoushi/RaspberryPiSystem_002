import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import * as api from '../../api/domains/jig-placement';
import { JigPlacementAdminPage } from '../admin/JigPlacementAdminPage';

import { KioskJigPlacementPage } from './KioskJigPlacementPage';

vi.mock('../../api/domains/jig-placement', () => ({
  getJigMachines: vi.fn(), getJigPlacement: vi.fn(), getJigFrame: vi.fn(), captureJigPhoto: vi.fn(),
  getJigTypes: vi.fn(), scanJigOrder: vi.fn(), saveJigPlacement: vi.fn(),
  getJigCameras: vi.fn(), saveJigCamera: vi.fn(), saveJigType: vi.fn(),
}));
vi.mock('../../api/client', () => ({ getToolsPalletVisualizationBoard: async () => ({ machines }) }));
vi.mock('../../api/domains/pallet-tracking-admin', () => ({
  listPalletTrackingAdminCameras: async () => [{ id: 'cam', name: '段取場1', enabled: true }],
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { role: 'ADMIN' } }) }));
vi.mock('../../features/barcode-scan', () => ({
  BarcodeScanModal: ({ open, onSuccess }: { open: boolean; onSuccess: (code: string) => void }) =>
    open ? <button onClick={() => onSuccess('ORDER')}>読取</button> : null,
  BARCODE_FORMAT_PRESET_ONE_DIMENSIONAL_CORE: [], KIOSK_STANDARD_BARCODE_SCAN_SESSION: {},
}));
vi.mock('../../features/barcode-scan/useKeyboardWedgeScan', () => ({ useKeyboardWedgeScan: vi.fn() }));
vi.mock('../../features/barcode-scan/useSerialBarcodeStream', () => ({ useSerialBarcodeStream: vi.fn() }));
vi.mock('../../api/hooks', () => ({
  useWorkInstructionGroups: () => ({ data: [{ shootingTarget: '段取A' }] }),
  useProcedureManualsByPart: () => ({ data: { processes: [{ processName: '加工B', sequence: { documents: [{}] } }] } }),
  useWorkInstructionGroup: () => ({ data: { steps: [] } }),
}));
vi.mock('../../features/work-instructions/WorkInstructionViewerDialog', () => ({
  WorkInstructionViewerDialog: ({ partNumber, shootingTarget, manualSequence, onClose }:
    { partNumber: string; shootingTarget: string; manualSequence?: unknown; onClose: () => void }) =>
    <button onClick={onClose}>{partNumber}/{shootingTarget}/{manualSequence ? '文書' : '写真'}</button>,
}));

const machines = [{ machineCd: '3105', machineName: 'ｍｃ-05', palletCount: 2, illustrationUrl: null }];
const jigType = { id: 't', name: 'バイス', code: 'V', enabled: true };
const order = { fhincd: 'HB-21', fseiban: 'A24', fhinmei: 'ブラケット', processOrder: '20', barcode: 'ORDER' };
const slot = { x: 0.25, y: 0.25, width: 0.5, height: 0.5, angle: 90, jigType } as const;
const plan = { updatedAt: '2026-12-17T01:00:00.000Z', cameraId: 'cam', slots: [slot] };
const key = { fhincd: 'HB-21', resourceCd: '3105', palletNo: 1 };
const blob = new Blob(['frame'], { type: 'image/jpeg' });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('PointerEvent', MouseEvent);
  URL.createObjectURL = vi.fn(() => 'blob:photo');
  URL.revokeObjectURL = vi.fn();
  vi.mocked(api.getJigMachines).mockResolvedValue(machines);
  vi.mocked(api.getJigTypes).mockResolvedValue([jigType]);
  vi.mocked(api.getJigCameras).mockResolvedValue([]);
  vi.mocked(api.getJigFrame).mockResolvedValue({ blob, cameraId: 'cam' });
  vi.mocked(api.getJigPlacement).mockImplementation(async key => ({ plan: key.palletNo === 1 ? plan : null }));
  vi.mocked(api.scanJigOrder).mockResolvedValue(order);
  vi.mocked(api.captureJigPhoto).mockResolvedValue({ blob, photoId: 'shot', markers: [[0.1, 0.2], [0.9, 0.2], [0.9, 0.8], [0.1, 0.8]] });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function show(admin = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<MemoryRouter><QueryClientProvider client={client}>
    {admin ? <JigPlacementAdminPage /> : <KioskJigPlacementPage />}
  </QueryClientProvider></MemoryRouter>);
}

async function scan() {
  show();
  fireEvent.click(await screen.findByText('移動票スキャン'));
  fireEvent.click(screen.getByText('読取'));
  await screen.findByText('A24');
}

async function loadImage(alt: string) {
  const image = await screen.findByAltText(alt);
  Object.defineProperties(image, { naturalWidth: { value: 800 }, naturalHeight: { value: 600 } });
  fireEvent.load(image);
  return image.parentElement!.querySelector('svg')!;
}

it('加工機と予定行を表示し、作業中は全枠が水色の点線で未のまま', async () => {
  await scan();
  expect(screen.getByText(/MC-05/)).toBeInTheDocument();
  expect(screen.getByText('ブラケット')).toBeInTheDocument();
  expect(screen.getByText('20')).toBeInTheDocument();
  expect(api.scanJigOrder).toHaveBeenCalledWith('3105', 'ORDER');
  expect(await screen.findByText('未')).toBeInTheDocument();
  const svg = await loadImage('パレットのカメラ映像');
  expect(svg.querySelector('rect')).toHaveAttribute('stroke', '#67e8f9');
  expect(svg.querySelector('rect')).toHaveAttribute('stroke-dasharray', '14 10');
  expect(svg.querySelector('path')?.getAttribute('transform')).toContain('rotate(90)');
  expect(svg.textContent).toContain('バイス');
  fireEvent.click(screen.getByText('パレット 2'));
  expect(await screen.findByText('配置未登録')).toBeInTheDocument();
  expect(svg.querySelector('rect')).toBeNull();
  expect(api.getJigPlacement).toHaveBeenCalledWith({ ...key, palletNo: 2 });
});

it('カメラが変われば保存済みの枠を表示しない', async () => {
  vi.mocked(api.getJigFrame).mockResolvedValue({ blob, cameraId: 'another' });
  await scan();
  expect(await screen.findByText('段取場カメラ変更済み')).toBeInTheDocument();
  expect(screen.queryByText('未')).toBeNull();
});

it.each([false, true])('未登録から撮影し、逆向きドラッグの枠に種類と向きを付けて保存する（競合 %s）', async conflict => {
  const message = 'ほかの端末で配置が変わりました';
  if (conflict) vi.mocked(api.saveJigPlacement).mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: { message } } });
  vi.mocked(api.getJigPlacement).mockResolvedValue({ plan: null });
  await scan();
  fireEvent.click(await screen.findByText('登録する'));
  expect(screen.getByLabelText('品番')).toHaveValue('HB-21');
  fireEvent.click(screen.getByText('撮影'));
  const svg = await loadImage('登録用の写真');
  expect(svg.querySelectorAll('circle')).toHaveLength(4);
  expect(svg.querySelector('circle')).toHaveAttribute('cx', '100');
  expect(svg.querySelector('circle')).toHaveAttribute('cy', '150');
  expect(api.captureJigPhoto).toHaveBeenCalledWith(key, 'ORDER');
  svg.setPointerCapture = vi.fn();
  svg.getBoundingClientRect = () => new DOMRect(100, 100, 800, 600);
  fireEvent.pointerDown(svg, { clientX: 700, clientY: 550, button: 0 });
  fireEvent.pointerMove(svg, { clientX: 300, clientY: 250 });
  fireEvent.pointerUp(svg, { clientX: 300, clientY: 250 });
  expect(screen.getByText('保存')).toBeDisabled();
  expect(svg.querySelector('rect')).toHaveAttribute('stroke', '#67e8f9');
  fireEvent.click(svg.querySelector('rect')!);
  fireEvent.click(await screen.findByRole('button', { name: /バイス/ }));
  fireEvent.click(screen.getByText('90°'));
  expect(screen.getByText('済')).toBeInTheDocument();
  expect(svg.querySelector('rect')).toHaveAttribute('stroke', '#10b981');
  expect(screen.getByText('保存')).toBeEnabled();
  fireEvent.click(screen.getByText('保存'));
  await waitFor(() => expect(api.saveJigPlacement).toHaveBeenCalledWith(key, 'shot', [slot], null));
  if (conflict) {
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByAltText('登録用の写真')).toBeInTheDocument();
    return;
  }
  expect(await screen.findByText('別の移動票')).toBeInTheDocument();
});

it('同じ品番で段取写真と手順書をそれぞれ開く', async () => {
  await scan();
  fireEvent.click(screen.getByText('段取写真'));
  fireEvent.click(screen.getByText('HB-21/段取A/写真'));
  fireEvent.click(screen.getByText('手順書'));
  expect(screen.getByText('HB-21/加工B/文書')).toBeInTheDocument();
});

it('台帳の追加・無効化と加工機へのカメラ指定ができる', async () => {
  const row = { ...jigType, createdAt: plan.updatedAt, updatedAt: plan.updatedAt };
  vi.mocked(api.getJigTypes).mockResolvedValue([row]);
  show(true);
  await screen.findByText('編集');
  fireEvent.change(screen.getByLabelText('名前'), { target: { value: 'ピン' } });
  fireEvent.change(screen.getByLabelText('コード'), { target: { value: 'P' } });
  fireEvent.click(screen.getByText('追加'));
  await waitFor(() => expect(api.saveJigType).toHaveBeenCalled());
  expect(vi.mocked(api.saveJigType).mock.calls[0][0]).toEqual({ id: '', code: 'P', name: 'ピン', enabled: true });
  await waitFor(() => expect(screen.getByText('編集')).toBeEnabled());
  fireEvent.click(screen.getByText('編集'));
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getAllByText('保存')[0]);
  await waitFor(() => expect(api.saveJigType).toHaveBeenCalledTimes(2));
  expect(vi.mocked(api.saveJigType).mock.calls[1][0]).toEqual({ ...jigType, enabled: false });
  const [resource, camera] = screen.getAllByRole('combobox');
  fireEvent.change(resource, { target: { value: '3105' } });
  fireEvent.change(camera, { target: { value: 'cam' } });
  fireEvent.click(screen.getAllByText('保存').at(-1)!);
  await waitFor(() => expect(api.saveJigCamera).toHaveBeenCalled());
  expect(vi.mocked(api.saveJigCamera).mock.calls[0][0]).toEqual({ resourceCd: '3105', cameraId: 'cam' });
});

it('位置合わせしたコマでは四隅を実線で結び治具名を表示する', async () => {
  const alignment = { alignmentId: 'placement', updatedAt: plan.updatedAt };
  vi.mocked(api.getJigPlacement).mockResolvedValue({ plan: { ...plan, ...alignment } });
  vi.mocked(api.getJigFrame).mockResolvedValue({
    blob, cameraId: 'cam', corners: [[0.1, 0.2, 0.5, 0.2, 0.55, 0.6, 0.1, 0.6]],
  });
  await scan();
  await screen.findByText('未');
  const svg = await loadImage('パレットのカメラ映像');
  expect(api.getJigFrame).toHaveBeenCalledWith('3105', expect.anything(), alignment);
  expect(svg.querySelector('polygon')).toHaveAttribute('points', '100 150 500 150 550 450 100 450');
  expect(svg.querySelector('polygon')).not.toHaveAttribute('stroke-dasharray');
  expect(svg.textContent).toContain('バイス');
});

it('マーク付き配置で補正結果がなければ一覧だけを表示する', async () => {
  vi.mocked(api.getJigPlacement).mockResolvedValue({ plan: { ...plan, alignmentId: 'placement' } });
  await scan();
  await screen.findByText('未');
  const svg = await loadImage('パレットのカメラ映像');
  expect(svg.querySelector('rect, polygon, path, text')).toBeNull();
});
