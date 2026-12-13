import { isAxiosError } from 'axios';

import { api } from '../http';

export type PalletTrackingSourceKind = 'rtsp' | 'http_jpeg';
/** image は画像上の位置(0〜1)、floor は床の位置(mm)。 */
export type PalletTrackingFloorPoint = { image: [number, number]; floor: [number, number] };
export type PalletTrackingAdminCamera = {
  id: string;
  name: string;
  sourceKind: PalletTrackingSourceKind;
  enabled: boolean;
  intervalSec: number;
  hasAddress: boolean;
  addressReadable: boolean;
  lastCaptureAt: string | null;
  lastErrorCode: string | null;
  lastErrorAt: string | null;
  framesToday: number;
  floorCalibration?: PalletTrackingFloorPoint[] | null;
};
export type PalletTrackingCameraInput = {
  name: string;
  sourceKind: PalletTrackingSourceKind;
  enabled: boolean;
  intervalSec: number;
  /** 入力し直したときだけ送る。 */
  address?: string;
  floorCalibration?: PalletTrackingFloorPoint[] | null;
};

const base = '/pallet-tracking/admin/cameras';

export async function listPalletTrackingAdminCameras(): Promise<PalletTrackingAdminCamera[]> {
  const { data } = await api.get<PalletTrackingAdminCamera[] | { cameras: PalletTrackingAdminCamera[] }>(base);
  return Array.isArray(data) ? data : data.cameras;
}

export async function createPalletTrackingAdminCamera(input: PalletTrackingCameraInput & { address: string }) {
  await api.post(base, input);
}

export async function updatePalletTrackingAdminCamera(id: string, input: Partial<PalletTrackingCameraInput>) {
  await api.patch(`${base}/${encodeURIComponent(id)}`, input);
}

export async function deletePalletTrackingAdminCamera(id: string) {
  await api.delete(`${base}/${encodeURIComponent(id)}`);
}

export async function snapshotPalletTrackingAdminCamera(id: string): Promise<Blob> {
  const { data } = await api.post<Blob>(`${base}/${encodeURIComponent(id)}/snapshot`, {}, { responseType: 'blob' });
  return data;
}

/** 失敗の短いコード(502 の message)。住所は含まれない。 */
export async function readPalletTrackingErrorCode(error: unknown): Promise<string> {
  if (!isAxiosError(error)) return 'error';
  let body: unknown = error.response?.data;
  if (body instanceof Blob) {
    try {
      body = JSON.parse(await body.text());
    } catch {
      body = null;
    }
  }
  const message = (body as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message ? message : `http_${error.response?.status ?? 'error'}`;
}
