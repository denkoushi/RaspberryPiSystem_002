import { queryOptions } from '@tanstack/react-query';
import { isAxiosError } from 'axios';

import { isLocalLinkOffline } from '../../features/mobile-placement/connectivity';
import { api } from '../http';

import type { StocktakeMailScope, StocktakePart, StocktakeSlipKind, StocktakeSlipPart, StocktakeTargetDto } from '@raspi-system/slip-match-core';


const stocktakePath = '/mobile-placement/stocktake';
const adminPath = '/admin/stocktake';

// A new record is not retried blindly: a timed-out POST may still have created it, so it waits longer.
const viewerTimeoutMs = { read: 8_000, write: 10_000, create: 30_000, photo: 30_000 };
type RequestOptions = { timeout: number };
class StocktakeOfflineError extends Error {}

export function viewerStocktakeRequest(kind: keyof typeof viewerTimeoutMs = 'write'): RequestOptions {
  if (isLocalLinkOffline()) throw new StocktakeOfflineError('オフラインです');
  return { timeout: viewerTimeoutMs[kind] };
}

export type TargetList = {
  targets: StocktakeTargetDto[];
  completed: number;
  mailDomain: string | null;
  enabled?: boolean;
};

const stocktakeTargetsOptions = (viewer: boolean) => queryOptions({
  queryKey: ['stocktake-targets'] as const,
  queryFn: async ({ signal }) => (await api.get<TargetList>(stocktakePath + '/targets',
    viewer ? { signal, ...viewerStocktakeRequest('read') } : { signal })).data,
  networkMode: 'always' as const,
  retry: false
});
export const stocktakeTargetsQuery = stocktakeTargetsOptions(false);
export const viewerStocktakeTargetsQuery = stocktakeTargetsOptions(true);

export type StocktakeTargetKey = Pick<StocktakeTargetDto, 'id' | 'fseiban' | 'fhincd' | 'shelfCodeRaw'>;

export const viewerStocktakeTargetKeysQuery = queryOptions({
  queryKey: [...viewerStocktakeTargetsQuery.queryKey, 'keys'] as const,
  queryFn: async ({ signal }) => (await api.get<{ enabled: boolean; targets: StocktakeTargetKey[] }>(
    stocktakePath + '/targets/keys', { signal, ...viewerStocktakeRequest('read') })).data,
  networkMode: 'always',
  retry: false
});

export async function setStocktakeEnabled(enabled: boolean) {
  return (await api.put<{ enabled: boolean }>(stocktakePath + '/enabled', { enabled }, viewerStocktakeRequest())).data.enabled;
}

export async function setStocktakeShelf(id: string, shelfCodeRaw: string, ...options: [RequestOptions?]) {
  return (await api.put<StocktakeTargetDto>(stocktakePath + '/targets/' + id + '/shelf', { shelfCodeRaw }, ...options)).data;
}

export async function setStocktakeSlip(id: string, kind: StocktakeSlipKind, raw: string, onlyIfEmpty?: boolean, ...options: [RequestOptions?]) {
  return (await api.put<StocktakeTargetDto>(stocktakePath + '/targets/' + id + '/slip', { kind, raw, onlyIfEmpty }, ...options)).data;
}

type PartPair = Pick<StocktakePart, 'fseiban' | 'fhincd'>;
type Slip = { kind: StocktakeSlipKind; raw: string };

export async function createStocktakeTarget(input: Partial<PartPair> & { slip?: Slip } = {}, ...options: [RequestOptions?]) {
  return (await api.post<StocktakeTargetDto>(stocktakePath + '/targets', input, ...options)).data;
}

export async function addStocktakeTargetAtShelf(input: PartPair & { shelfCodeRaw: string }) {
  return (await api.post<StocktakeTargetDto>(stocktakePath + '/targets', input, viewerStocktakeRequest('create'))).data;
}

export async function findStocktakePart(raw: string, options?: RequestOptions) {
  return (await api.get<StocktakeSlipPart>(stocktakePath + '/parts/by-slip', { params: { raw }, ...options })).data;
}

export function stocktakePartsQuery(q: string) {
  return queryOptions({
    queryKey: ['stocktake-parts', q.trim()] as const,
    queryFn: async ({ queryKey: [, q], signal }) =>
      (await api.get<StocktakePart[]>(stocktakePath + '/parts/search', { params: { q }, signal })).data,
    networkMode: 'always',
    retry: false
  });
}

export const stocktakeAllPartsQuery = queryOptions({
  queryKey: ['stocktake-parts-all'] as const,
  queryFn: async ({ signal }) => (await api.get<StocktakePart[]>(stocktakePath + '/parts',
    { signal, ...viewerStocktakeRequest('read') })).data,
  networkMode: 'always',
  retry: false,
  staleTime: 5 * 60 * 1000,
  gcTime: 30 * 60 * 1000
});

export async function setStocktakePart(id: string, { fseiban, fhincd }: PartPair, ...options: [RequestOptions?]) {
  return (await api.put<StocktakeTargetDto>(stocktakePath + '/targets/' + id + '/part', { fseiban, fhincd }, ...options)).data;
}

export async function deleteStocktakeTarget(id: string, ...options: [RequestOptions?]) {
  await api.delete(stocktakePath + '/targets/' + id, ...options);
}

export async function deleteStocktakeTargetIfBlank(id: string) {
  await api.delete(stocktakePath + '/targets/' + id, { params: { ifBlank: 'true' }, ...viewerStocktakeRequest() });
}

export async function setStocktakeCount(id: string, countedQuantity: number | null, ...options: [RequestOptions?]) {
  return (await api.put<StocktakeTargetDto>(stocktakePath + '/targets/' + id + '/count', { countedQuantity }, ...options)).data;
}

const photoPath = (id: string, slot: number) => stocktakePath + '/targets/' + id + '/photos/' + slot;

export function stocktakePhotoSource(target: StocktakeTargetDto, slot: number) {
  const photo = target.photos.find(photo => photo.slot === slot);
  return photo ? photoPath(target.id, slot) + '?v=' + encodeURIComponent(photo.updatedAt) : null;
}

export async function putStocktakePhoto(id: string, slot: number, photo: { contentType: string; dataBase64: string }, ...options: [RequestOptions?]) {
  return (await api.put<{ updatedAt: string; photo: StocktakeTargetDto['photos'][number] }>(photoPath(id, slot), photo, ...options)).data;
}

export async function mailStocktakePdf(localPart: string, scope: StocktakeMailScope) {
  await api.post(stocktakePath + '/pdf-mail', { localPart, scope }, { timeout: 900_000 });
}

export async function importStocktakeCsv(file: File) {
  const body = new FormData();
  body.append('file', file);
  const { data } = await api.post<{ sheetName?: string; added: number; updated: number; errors: { line: number; reason: string }[] }>(
    adminPath + '/import', body, { timeout: 70_000 }
  );
  return data;
}

export async function deleteStocktakeTargets() {
  return (await api.delete<{ deleted: number; unlisted: number }>(adminPath + '/targets')).data;
}

export function stocktakeErrorMessage(error: unknown, fallback: string) {
  if (error instanceof StocktakeOfflineError) return error.message;
  const message: unknown = isAxiosError(error) ? error.response?.data?.message : undefined;
  return typeof message === 'string' && message ? message : fallback;
}
