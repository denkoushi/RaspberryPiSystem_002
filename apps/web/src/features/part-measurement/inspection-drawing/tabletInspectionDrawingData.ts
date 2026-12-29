import { useEffect, useState } from 'react';

import { api, getKioskInspectionDrawingTemplate, getResolvedClientKey, listKioskInspectionDrawingTemplates, listPartMeasurementVisualTemplates } from '../../../api/client';
import { getApiErrorMessage } from '../../../api/errors';
import { canUseMobileNetwork, isLocalLinkOffline, mobileRequest } from '../../mobile-placement/connectivity';
import { mobileLocalDataStore } from '../../mobile-placement/local-data/mobileLocalDataStore';
import { subscribeCanSync } from '../../mobile-placement/sync/networkGate';

import { matchesDigitQuery } from './inspectionDrawingDigitQuery';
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

function readStored<T>(key: string) {
  return mobileLocalDataStore.readFeatureData<T>(tabletDrawingStorageKey(key)).catch(() => undefined);
}

/** 通信し、圏外・失敗・時間切れのときは stored を返す。何も返せなければ元のエラーを投げる。 */
async function fetchOrStored<T>(fetch: () => Promise<T>, stored: () => Promise<T | undefined>, saveKey?: string) {
  try {
    if (isLocalLinkOffline()) throw new Error('Mobile network unavailable offline');
    const value = await mobileRequest(fetch);
    // 端末への保存は表示を待たせない。後の読み取りは、先に始めた書き込みの後に行われる。
    if (saveKey) void mobileLocalDataStore.writeFeatureData(tabletDrawingStorageKey(saveKey), value).catch(() => undefined);
    return value;
  } catch (error) {
    const value = await stored();
    if (value !== undefined) return value;
    throw error;
  }
}

export async function readTabletInspectionDrawingData<T>(key: string, fetch: () => Promise<T>, cacheFirst = false) {
  if (cacheFirst) {
    const value = await readStored<T>(key);
    if (value !== undefined) return value;
  }
  return fetchOrStored(fetch, () => readStored<T>(key), key);
}

/** 同じキーの保存を先に onStored へ渡してから通信する。copyKey には返事の写しを置く。 */
export async function readTabletStoredFirst<T>(
  key: string, load: () => Promise<T>, onStored?: (value: T) => void, copyKey?: string
) {
  let settled = false;
  void readStored<T>(key).then((value) => {
    if (!settled && value !== undefined) onStored?.(value);
  }).catch(() => undefined);
  try {
    let reply: T | undefined;
    const value = await readTabletInspectionDrawingData(key, async () => {
      reply = await load().finally(() => { settled = true; });
      return reply;
    });
    // 時間切れの後に届いた返事は、新しい控えを上書きするので書かない。
    if (reply && copyKey) void mobileLocalDataStore.writeFeatureData(tabletDrawingStorageKey(copyKey), reply).catch(() => undefined);
    return value;
  } finally {
    settled = true;
  }
}

const LIBRARY_VISUALS_KEY = `visual-list:${INSPECTION_DRAWING_VISUAL_LIBRARY_FETCH_LIMIT}`;

/** 端末にある図面の一覧を、同じ id は更新の新しい方だけにして、更新順に合わせる。 */
async function readStoredVisuals(key: string) {
  const lists = await Promise.all([key, `${key}:all`, `${LIBRARY_VISUALS_KEY}:all`]
    .map((name) => readStored<PartMeasurementVisualTemplateDto[]>(name)));
  const oldestFirst = lists.flatMap((list) => list ?? []).sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
  return [...new Map(oldestFirst.map((visual) => [visual.id, visual])).values()]
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

/** サーバーの部分一致(前後の空白を除き、大文字小文字を区別しない)に合わせる。 */
function includesText(text: string | undefined, part: string | undefined) {
  const query = part?.trim().toLowerCase();
  return !query || !!text?.toLowerCase().includes(query);
}

export async function loadTabletDrawingVisuals(
  params: NonNullable<Parameters<typeof listPartMeasurementVisualTemplates>[0]>, clientKey?: string,
  onStored?: (list: PartMeasurementVisualTemplateDto[]) => void
) {
  const key = `visual-list:${params.limit}`;
  const fetchList = () => listPartMeasurementVisualTemplates(params, clientKey);
  if (params.q || params.digitQuery) {
    return fetchOrStored(fetchList, async () => {
      const matched = (await readStoredVisuals(key)).filter((visual) =>
        includesText(visual.name, params.q) && matchesDigitQuery(visual.name, params.digitQuery ?? ''));
      // 保存は件数で切られている。全部を持っていないときの0件は「無い」と言えない。
      const all = await readStored<PartMeasurementVisualTemplateDto[]>(`${LIBRARY_VISUALS_KEY}:all`);
      const complete = !!all && all.length < INSPECTION_DRAWING_VISUAL_LIBRARY_FETCH_LIMIT;
      return matched.length > 0 || complete ? matched.slice(0, params.limit) : undefined;
    }, key);
  }
  try {
    return await readTabletStoredFirst(`${key}:all`, fetchList, onStored, key);
  } catch (error) {
    if (params.limit !== INSPECTION_DRAWING_VISUAL_PICKER_LIMIT) throw error;
    const list = await readStored<PartMeasurementVisualTemplateDto[]>(`${LIBRARY_VISUALS_KEY}:all`);
    if (list) return list.slice(0, INSPECTION_DRAWING_VISUAL_PICKER_LIMIT);
    throw error;
  }
}

type TabletTemplateList = Awaited<ReturnType<typeof listKioskInspectionDrawingTemplates>>;

export async function loadTabletDrawingTemplates(
  params: Parameters<typeof listKioskInspectionDrawingTemplates>[0], onStored?: (list: TabletTemplateList) => void
) {
  const fetchList = () => listKioskInspectionDrawingTemplates(params);
  const includeInactive = !!params?.includeInactive;
  const keyOf = (inactive: boolean, processGroup: string | null = null, resourceCd: string | null = null) =>
    `template-list:${JSON.stringify([inactive, processGroup, resourceCd])}`;
  const key = keyOf(includeInactive, params?.processGroup, params?.resourceCd || null);
  // 同じ工程・資源の保存が無ければ、全件の保存を今の条件で絞る。
  const stored = async () => {
    for (const name of [key, keyOf(includeInactive), ...(includeInactive ? [] : [keyOf(true)])]) {
      const list = await readStored<TabletTemplateList>(name);
      if (list) return list.filter((row) =>
        (includeInactive || row.isActive) &&
        (!params?.processGroup || row.processGroup === params.processGroup) &&
        (!params?.resourceCd || row.resourceCd === params.resourceCd) &&
        includesText(row.fhincd, params?.fhincd) &&
        includesText(row.visualTemplate?.name, params?.visualName) &&
        matchesDigitQuery(row.visualTemplate?.name, params?.digitQuery ?? ''));
    }
  };
  // 検索結果は保存しない(検索文字ごとの保存は増え続ける)。
  if (params?.fhincd || params?.visualName || params?.digitQuery) return fetchOrStored(fetchList, stored);
  try {
    return await readTabletStoredFirst(key, fetchList, onStored);
  } catch (error) {
    const list = await stored();
    if (list) return list;
    throw error;
  }
}

export async function loadTabletDrawingVisual(id: string, clientKey?: string) {
  try {
    return await readTabletInspectionDrawingData(`visual:${id}`, () => resolveVisualTemplateById(id, clientKey));
  } catch (error) {
    // A drawing chosen from the offline list might never have been opened before.
    const list = await readStoredVisuals(LIBRARY_VISUALS_KEY);
    const visual = list.find((entry) => entry.id === id);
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
