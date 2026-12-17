import { api } from '../http';

import type { PalletVisualizationBoardResponseDto } from './kiosk';

export type JigType = { id: string; code: string; name: string; enabled: boolean };
export type JigMachine = Omit<PalletVisualizationBoardResponseDto['machines'][number], 'pallets'>;
export type JigKey = { resourceCd: string; fhincd: string; palletNo: number };
export type JigOrder = { fseiban: string; fhincd: string; fhinmei: string; processOrder: string };
export type JigBox = { x: number; y: number; width: number; height: number; angle: 0 | 90 | 180 | 270 };
export type JigSlot = JigBox & { jigType: JigType | null };
type JigPlan = { alignmentId?: string; updatedAt: string; cameraId: string; slots: Array<JigBox & { jigType: JigType }> };
type CameraBinding = { resourceCd: string; cameraId: string };

const kiosk = '/kiosk/jig-placement';
const admin = '/jig-placement/admin';

export async function getJigMachines() {
  const { data } = await api.get<{ machines: JigMachine[] }>('/kiosk/pallet-visualization/machines');
  return data.machines;
}

export async function getJigTypes(manage: boolean) {
  return (await api.get<JigType[]>(`${manage ? admin : kiosk}/types`)).data;
}

export async function saveJigType({ id, code, name, enabled }: JigType) {
  const input = { code, name, enabled };
  if (id) await api.put(`${admin}/types/${id}`, input);
  else await api.post(`${admin}/types`, input);
}

export async function getJigCameras() {
  return (await api.get<CameraBinding[]>(`${admin}/cameras`)).data;
}

export async function saveJigCamera(input: CameraBinding) {
  await api.put(`${admin}/cameras`, input);
}

export async function scanJigOrder(resourceCd: string, barcode: string) {
  const { data } = await api.post<JigOrder>(`${kiosk}/scan`, { resourceCd, barcode });
  return { ...data, barcode };
}

export async function getJigPlacement(params: JigKey) {
  return (await api.get<{ plan: JigPlan | null }>(`${kiosk}/placement`, { params })).data;
}

export async function getJigFrame(resourceCd: string, signal: AbortSignal,
  alignment?: { alignmentId: string; updatedAt: string }
): Promise<{ blob: Blob; cameraId: string; corners?: number[][] }> {
  const result = await api.get<Blob>(`${kiosk}/frame`, {
    params: { resourceCd, ...alignment }, responseType: 'blob', signal, kioskTelemetry: 'background'
  });
  const header = result.headers['x-jig-corners'];
  const corners = header ? (JSON.parse(header) as number[][]).map(row => row.map(n => n / 10000)) : undefined;
  return { blob: result.data, cameraId: String(result.headers['x-camera-id']), corners };
}

export async function captureJigPhoto(key: JigKey, barcode: string) {
  const result = await api.post<Blob>(`${kiosk}/capture`, { ...key, barcode }, { responseType: 'blob' });
  const header = result.headers['x-jig-markers'];
  const markers = header ? JSON.parse(header) as number[][] : [];
  return { blob: result.data, photoId: String(result.headers['x-photo-id']), markers };
}

export async function saveJigPlacement(key: JigKey, photoId: string, slots: JigSlot[], expectedUpdatedAt: string | null) {
  await api.put(`${kiosk}/placement`, {
    ...key, photoId, expectedUpdatedAt, slots: slots.map(({ jigType, ...box }) => ({ ...box, jigTypeId: jigType?.id }))
  });
}
