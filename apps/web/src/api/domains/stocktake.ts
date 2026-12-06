import { queryOptions } from '@tanstack/react-query';
import { isAxiosError } from 'axios';

import { api } from '../http';

import type { StocktakeMailScope, StocktakeSlipKind, StocktakeTargetDto } from '@raspi-system/slip-match-core';


const stocktakePath = '/mobile-placement/stocktake';
const adminPath = '/admin/stocktake';

type TargetList = {
  targets: StocktakeTargetDto[];
  completed: number;
  mailDomain: string | null;
};

export const stocktakeTargetsQuery = queryOptions({
  queryKey: ['stocktake-targets'] as const,
  queryFn: async ({ signal }: { signal: AbortSignal }) => {
    const { data } = await api.get<TargetList>(stocktakePath + '/targets', { signal });
    return data;
  },
  networkMode: 'always' as const,
  retry: false
});

export async function setStocktakeShelf(id: string, shelfCodeRaw: string) {
  return (await api.put<StocktakeTargetDto>(stocktakePath + '/targets/' + id + '/shelf', { shelfCodeRaw })).data;
}

export async function setStocktakeSlip(id: string, kind: StocktakeSlipKind, raw: string, onlyIfEmpty?: boolean) {
  return (await api.put<StocktakeTargetDto>(stocktakePath + '/targets/' + id + '/slip', { kind, raw, onlyIfEmpty })).data;
}

export async function findStocktakeTarget(raw: string) {
  return (await api.get<{ targetId: string; kind: StocktakeSlipKind | null }>(stocktakePath + '/targets/by-slip', { params: { raw } })).data;
}

const photoPath = (id: string, slot: number) => stocktakePath + '/targets/' + id + '/photos/' + slot;

export function stocktakePhotoSource(target: StocktakeTargetDto, slot: number) {
  const photo = target.photos.find(photo => photo.slot === slot);
  return photo ? photoPath(target.id, slot) + '?v=' + encodeURIComponent(photo.updatedAt) : null;
}

export async function putStocktakePhoto(id: string, slot: number, photo: { contentType: string; dataBase64: string }) {
  return (await api.put<{ updatedAt: string; photo: StocktakeTargetDto['photos'][number] }>(photoPath(id, slot), photo)).data;
}

export async function mailStocktakePdf(localPart: string, scope: StocktakeMailScope) {
  await api.post(stocktakePath + '/pdf-mail', { localPart, scope }, { timeout: 240_000 });
}

export async function importStocktakeCsv(file: File) {
  const body = new FormData();
  body.append('file', file);
  const { data } = await api.post<{ added: number; updated: number; errors: { line: number; reason: string }[] }>(
    adminPath + '/import', body, { timeout: 70_000 }
  );
  return data;
}

export async function deleteStocktakeTargets() {
  return (await api.delete<{ deleted: number }>(adminPath + '/targets')).data;
}

export function stocktakeErrorMessage(error: unknown, fallback: string) {
  const message: unknown = isAxiosError(error) ? error.response?.data?.message : undefined;
  return typeof message === 'string' && message ? message : fallback;
}
