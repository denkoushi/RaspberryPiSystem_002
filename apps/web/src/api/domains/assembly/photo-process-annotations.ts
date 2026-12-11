import { api } from '../../http';

import type { PhotoProcessBadgeSelection } from '@raspi-system/shared-types';


export const photoProcessBadgeColors = [
  '#8ecae6', '#ffb703', '#fb8500', '#90be6d', '#c77dff', '#f28482',
  '#4cc9f0', '#e9c46a', '#a3b18a', '#ff99c8', '#bde0fe', '#cdb4db',
] as const;

export type BadgeColor = (typeof photoProcessBadgeColors)[number];

type BadgeField = {
  id: string;
  name: string;
  unit: string;
  retired: boolean;
  definitionVersion: number;
};

export type ProcessBadge = {
  id: string;
  name: string;
  color: BadgeColor;
  enabled: boolean;
  fields: BadgeField[];
};

export type PhotoFieldValue = PhotoProcessBadgeSelection['values'][number];

export type PhotoConfirmation = {
  id: number;
  badgeId: string;
  values: PhotoFieldValue[];
  text: string;
};

type AiSuggestion = Omit<PhotoConfirmation, 'id' | 'badgeId'> & {
  badgeId: string | null;
  generator: { model: string; promptVersion: string };
};

export type PhotoSuggestion = Omit<AiSuggestion, 'values'> & {
  values: Array<PhotoFieldValue & { evidence: string | null }>;
  checks: Array<{ fieldId: string | null; reason: string }>;
};

type PhotoLocation = {
  partNumber: string;
  shootingTarget: string;
  rowId: string;
  publishedVersionId: string;
  step: number;
  assetId: string;
  sha256: string;
};

export type DraftPhoto = PhotoLocation & {
  memo: string;
  confirmation: PhotoConfirmation | null;
  suggestion: PhotoSuggestion | null;
};

type PhotoDraftPart = {
  partNumber: string;
  shootingTarget: string;
  partName: string | null;
  machineNames: string[];
};

export type PhotoDraft = PhotoDraftPart & {
  photos: DraftPhoto[];
};

type ConfirmPhotoInput = {
  photo: DraftPhoto;
  badgeId: string;
  values: PhotoFieldValue[];
  text: string;
  elapsedSeconds: number;
  employeeTagUid?: string;
  aiSuggestion?: AiSuggestion;
};

type BadgeChange = Partial<Pick<ProcessBadge, 'name' | 'color' | 'enabled'>> & { move?: 'up' | 'down' };

const path = '/assembly/photo-process-annotations';

export async function listPhotoDraftParts(signal: AbortSignal) {
  const { data } = await api.get<{ parts: PhotoDraftPart[] }>(`${path}/parts`, { signal });
  return data;
}

export async function getPhotoDraft(partNumber: string, shootingTarget: string, signal: AbortSignal) {
  const { data } = await api.get<PhotoDraft>(`${path}/draft`, { params: { partNumber, shootingTarget }, signal });
  return data;
}

export async function requestPhotoProcessSuggestions(partNumber: string) {
  await api.post(`${path}/parts/${encodeURIComponent(partNumber)}/suggestions`);
}

export async function createPhotoProcessProcedureDraft({ partNumber, shootingTarget }: Pick<PhotoDraftPart, 'partNumber' | 'shootingTarget'>) {
  const { data } = await api.post<{ documentId: string }>(`${path}/parts/${encodeURIComponent(partNumber)}/procedure-draft`, { shootingTarget });
  return data;
}

export async function getPhotoDraftImage(assetId: string, size: 'card' | 'large') {
  const { data } = await api.get<Blob>(`${path}/photos/${encodeURIComponent(assetId)}`, { params: { size }, responseType: 'blob' });
  return data;
}

export async function confirmDraftPhoto({ photo, ...input }: ConfirmPhotoInput) {
  const { partNumber, shootingTarget, rowId, publishedVersionId, step, assetId, sha256 } = photo;
  const { data } = await api.post<PhotoConfirmation>(`${path}/confirmations`, {
    ...input,
    photo: { partNumber, shootingTarget, rowId, publishedVersionId, step, assetId, sha256 },
  });
  return data;
}

export async function listPhotoProcessBadges() {
  const { data } = await api.get<ProcessBadge[]>(`${path}/badges`);
  return data;
}

export async function addPhotoProcessBadge(input: Pick<ProcessBadge, 'name' | 'color'>) {
  const { data } = await api.post<ProcessBadge>(`${path}/badges`, input);
  return data;
}

export async function changePhotoProcessBadge(id: string, change: BadgeChange) {
  const { data } = await api.patch<ProcessBadge[]>(`${path}/badges/${encodeURIComponent(id)}`, change);
  return data;
}

type PhotoProcessMetrics = {
  weeks: Array<{
    weekStart: string;
    confirmations: number;
    medianElapsedSeconds: number | null;
    assistedConfirmations: number;
    keptRate: number | null;
    keptIgnoringTextRate: number | null;
  }>;
  latestSnapshot: {
    date: string;
    corrections: { badgeEdits: number; valueEdits: number; textEdits: number };
    adopted: boolean | null;
    documentEdits: { removedPhotos: number; editedTexts: number; addedPhotos: number };
  } | null;
};

export async function getPhotoProcessMetrics(signal: AbortSignal) {
  const { data } = await api.get<PhotoProcessMetrics>(`${path}/metrics`, { signal });
  return data;
}
