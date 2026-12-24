import { useEffect, useState } from 'react';

import { api, getKioskInspectionDrawingTemplate, getResolvedClientKey, listKioskInspectionDrawingTemplates, listPartMeasurementVisualTemplates } from '../../../api/client';
import { getApiErrorMessage } from '../../../api/errors';
import { canUseMobileNetwork, isLocalLinkOffline, mobileRequest } from '../../mobile-placement/connectivity';
import { mobileLocalDataStore } from '../../mobile-placement/local-data/mobileLocalDataStore';
import { subscribeCanSync } from '../../mobile-placement/sync/networkGate';

import { INSPECTION_DRAWING_VISUAL_LIBRARY_FETCH_LIMIT, INSPECTION_DRAWING_VISUAL_PICKER_LIMIT } from './inspectionDrawingVisualLibraryConstants';
import { resolveVisualTemplateById } from './inspectionDrawingVisualLibraryHelpers';

import type { PartMeasurementTemplateDto, PartMeasurementVisualTemplateDto } from '../types';

export function tabletDrawingStorageKey(key: string, clientKey = getResolvedClientKey()) {
  return `inspection-drawing:${JSON.stringify([clientKey ?? '', key])}`;
}

export function listTabletDrawingDraftKeys(clientKey: string | undefined): Promise<string[]> {
  return mobileLocalDataStore.listFeatureDataKeys(tabletDrawingStorageKey('draft:', clientKey).slice(0, -2));
}

export async function loadCurrentTabletDrawingTemplate(template: PartMeasurementTemplateDto, clientKey?: string) {
  const get = (id: string) => mobileRequest(() => getKioskInspectionDrawingTemplate(id, clientKey));
  const current = await get(template.id);
  if (current.isActive) return current;
  const { fhincd, fkojun, resourceCd, processGroup } = current;
  const rows = await mobileRequest(() => listKioskInspectionDrawingTemplates({
    fhincd, fkojun: fkojun ?? '', resourceCd, processGroup: processGroup ?? undefined
  }, clientKey));
  const latest = rows.find((row) => row.isActive && row.fhincd === fhincd && row.resourceCd === resourceCd &&
    (row.fkojun ?? '') === (fkojun ?? '') && row.processGroup === processGroup);
  return latest ? get(latest.id) : current;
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
    // 端末への保存は表示を待たせない。後の読み取りは、先に始めた書き込みの後に行われる。
    void mobileLocalDataStore.writeFeatureData(storageKey, value).catch(() => undefined);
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

type TabletTemplateList = Awaited<ReturnType<typeof listKioskInspectionDrawingTemplates>>;

export async function loadTabletDrawingTemplates(
  params: Parameters<typeof listKioskInspectionDrawingTemplates>[0], onStored?: (list: TabletTemplateList) => void
) {
  const fetchList = () => listKioskInspectionDrawingTemplates(params);
  if (params?.fhincd || params?.visualName || params?.digitQuery) {
    return readTabletInspectionDrawingData('template-list', fetchList);
  }
  const key = `template-list:${JSON.stringify([!!params?.includeInactive, params?.processGroup ?? null, params?.resourceCd ?? null])}`;
  const lastKey = tabletDrawingStorageKey('template-list');
  let settled = false;
  void mobileLocalDataStore.readFeatureData<TabletTemplateList>(tabletDrawingStorageKey(key)).then((list) => {
    if (!settled && list) onStored?.(list);
  }).catch(() => undefined);
  try {
    let reply: TabletTemplateList | undefined;
    const list = await readTabletInspectionDrawingData(key, async () => {
      reply = await fetchList().finally(() => { settled = true; });
      return reply;
    });
    // 絞り込み中や、同じ組の保存が無いときの控え。時間切れの後に届いた返事は、新しい控えを上書きするので書かない。
    if (reply) void mobileLocalDataStore.writeFeatureData(lastKey, reply).catch(() => undefined);
    return list;
  } catch (error) {
    const last = await mobileLocalDataStore.readFeatureData<TabletTemplateList>(lastKey).catch(() => undefined);
    if (last !== undefined) return last;
    throw error;
  } finally {
    settled = true;
  }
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
