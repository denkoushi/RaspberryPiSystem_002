import { useEffect, useState } from 'react';

import { api, getResolvedClientKey, listKioskInspectionDrawingTemplates, listPartMeasurementVisualTemplates } from '../../../api/client';
import { getApiErrorMessage } from '../../../api/errors';
import { canUseMobileNetwork, isLocalLinkOffline, mobileRequest } from '../../mobile-placement/connectivity';
import { mobileLocalDataStore } from '../../mobile-placement/local-data/mobileLocalDataStore';
import { subscribeCanSync } from '../../mobile-placement/sync/networkGate';

import { INSPECTION_DRAWING_VISUAL_LIBRARY_FETCH_LIMIT, INSPECTION_DRAWING_VISUAL_PICKER_LIMIT } from './inspectionDrawingVisualLibraryConstants';
import { resolveVisualTemplateById } from './inspectionDrawingVisualLibraryHelpers';

import type { PartMeasurementVisualTemplateDto } from '../types';

export function tabletDrawingStorageKey(key: string, clientKey = getResolvedClientKey()) {
  return `inspection-drawing:${JSON.stringify([clientKey ?? '', key])}`;
}

export async function readTabletInspectionDrawingData<T>(key: string, fetch: () => Promise<T>, cacheFirst = false) {
  const storageKey = tabletDrawingStorageKey(key);
  const cached = () => mobileLocalDataStore.readFeatureData<T>(storageKey).catch(() => undefined);
  if (cacheFirst || isLocalLinkOffline()) {
    const value = await cached();
    if (value !== undefined) return value;
    if (isLocalLinkOffline()) throw new Error('Mobile network unavailable offline');
  }
  try {
    const value = await mobileRequest(fetch);
    await mobileLocalDataStore.writeFeatureData(storageKey, value).catch(() => undefined);
    return value;
  } catch (error) {
    const value = await cached();
    if (value !== undefined) return value;
    throw error;
  }
}

function readTabletVisualLibrary() {
  return mobileLocalDataStore.readFeatureData<PartMeasurementVisualTemplateDto[]>(tabletDrawingStorageKey(
    `visual-list:${INSPECTION_DRAWING_VISUAL_LIBRARY_FETCH_LIMIT}`
  ));
}

export async function loadTabletDrawingVisuals(
  params: NonNullable<Parameters<typeof listPartMeasurementVisualTemplates>[0]>, clientKey?: string
) {
  try {
    return await readTabletInspectionDrawingData(`visual-list:${params.limit}`, () =>
      listPartMeasurementVisualTemplates(params, clientKey));
  } catch (error) {
    if (params.limit !== INSPECTION_DRAWING_VISUAL_PICKER_LIMIT) throw error;
    const list = await readTabletVisualLibrary();
    if (list) return list.slice(0, INSPECTION_DRAWING_VISUAL_PICKER_LIMIT);
    throw error;
  }
}

export function loadTabletDrawingTemplates(params: Parameters<typeof listKioskInspectionDrawingTemplates>[0]) {
  return readTabletInspectionDrawingData('template-list', () => listKioskInspectionDrawingTemplates(params));
}

export async function loadTabletDrawingVisual(id: string, clientKey?: string) {
  try {
    return await readTabletInspectionDrawingData(`visual:${id}`, () => resolveVisualTemplateById(id, clientKey));
  } catch (error) {
    // A drawing chosen from the offline list might never have been opened before.
    const list = await readTabletVisualLibrary();
    const visual = list?.find((entry) => entry.id === id);
    if (visual) return visual;
    throw error;
  }
}

export function loadTabletDrawingImage(path: string, width: number) {
  const url = `${path.replace(/^\/api\//, '')}?w=${width}`;
  return readTabletInspectionDrawingData(`image:${url}`,
    async () => (await api.get<Blob>(url, { responseType: 'blob' })).data, true);
}

export function useTabletDrawingImage(path: string | null, width: number) {
  const [result, setResult] = useState<{ path: string; width: number; blobUrl: string | null; error: string | null }>();
  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    let loading = false;
    let objectUrl: string | undefined;
    const load = () => {
      loading = true;
      void loadTabletDrawingImage(path, width).then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setResult({ path, width, blobUrl: objectUrl, error: null });
      }).catch((error: unknown) => {
        if (!cancelled) setResult({
          path, width, blobUrl: null,
          error: getApiErrorMessage(error, '図面の読み込みに失敗しました', { responseMessageOnly: true })
        });
      }).finally(() => {
        loading = false;
      });
    };
    const unsubscribe = subscribeCanSync(() => {
      if (!objectUrl && !loading && canUseMobileNetwork() && !isLocalLinkOffline()) load();
    });
    load();
    return () => {
      cancelled = true;
      unsubscribe();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path, width]);
  return result?.path === path && result.width === width ? result : { blobUrl: null, error: null };
}
