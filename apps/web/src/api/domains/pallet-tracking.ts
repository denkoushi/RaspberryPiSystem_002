import { api } from '../http';

export type PalletTrackingCamera = { id: string; name: string; calibrated: boolean };
export type PalletTrackingObject = { id: string; label: string; firstSeenAt: string; lastSeenAt: string };
/** [cameraIndex, tSec, frameId] */
export type PalletTrackingFrame = [number, number, string];
/** [objectIndex, cameraIndex, tSec, x1, y1, x2, y2, load, xMm, yMm] */
export type PalletTrackingSample = [number, number, number, number, number, number, number, number, number | null, number | null];
export type PalletTrackingEvents = {
  stops: { object: number; s: number; e: number; zone: string | null }[];
  moves: { object: number; s: number; e: number }[];
  placed: { object: number; t: number }[];
  removed: { object: number; t: number }[];
  transfers: { from: number; to: number; s: number; e: number }[];
};
export type PalletTrackingTimeline = {
  from: string;
  to: string;
  cameras: PalletTrackingCamera[];
  objects: PalletTrackingObject[];
  frames: PalletTrackingFrame[];
  samples: PalletTrackingSample[];
  events: PalletTrackingEvents;
};

export async function getPalletTrackingTimeline(params: { from: string; to: string }): Promise<PalletTrackingTimeline> {
  const { data } = await api.get<PalletTrackingTimeline>('/kiosk/pallet-tracking/timeline', { params });
  return data;
}

export async function getPalletTrackingFrame(frameId: string): Promise<Blob> {
  const { data } = await api.get<Blob>(`/kiosk/pallet-tracking/frames/${encodeURIComponent(frameId)}`, { responseType: 'blob' });
  return data;
}
