import { api } from '../http';

export type PalletTrackingCamera = { id: string; name: string; calibrated: boolean };
export type PalletTrackingObject = { id: string; label: string; firstSeenAt: string; lastSeenAt: string };
export type PalletTrackingPerson = {
  box: [number, number, number, number];
  keypoints: [number, number, number][];
};
/** frameId が null のコマは写真を配信しない。 */
export type PalletTrackingFrame = [cameraIndex: number, tSec: number, frameId: string | null, people: PalletTrackingPerson[]];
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
  const { data } = await api.get<Blob>(`/kiosk/pallet-tracking/frames/${encodeURIComponent(frameId)}?v=masked`, { responseType: 'blob' });
  return data;
}

export type PalletPart = { seiban: string; partName: string; color: string };
export type PalletPartLink = PalletPartInput & { id: string; createdAt: string };
export type PalletPartInput = PalletPart & { objectId: string; partKey: string };

const PART_LINKS = '/kiosk/pallet-tracking/part-links';

export async function getPalletPartLinks(objectIds: string[]): Promise<PalletPartLink[]> {
  const links: PalletPartLink[] = [];
  for (let i = 0; i < objectIds.length; i += 100) {
    const params = { objectIds: objectIds.slice(i, i + 100).join(',') };
    const { data } = await api.get<PalletPartLink[]>(PART_LINKS, { params });
    links.push(...data);
  }
  return links;
}

export async function savePalletPartLink(input: PalletPartInput) {
  const { data } = await api.post<PalletPartLink>(PART_LINKS, input);
  return data;
}

export async function deletePalletPartLink(id: string) {
  await api.delete(`${PART_LINKS}/${encodeURIComponent(id)}`);
}
