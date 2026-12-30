import { api } from '../http';

import type { BucketDiff } from '../bucketDiff';
import type { ProductionScheduleListResponse } from './production-schedule';
import type { MachineFactory } from './tools';
import type { RegisteredShelfEntryDto } from '../../features/mobile-placement/registeredShelves/types';
import type { PlanningBoardLocalOperationType, GrindingPlanningBoardScheduleSource, MaterialArrivalBasis, MaterialArrivalStatus } from '@raspi-system/shared-types';
/** 配膳スマホ: 生産スケジュール一覧（`/api/mobile-placement/schedule`、x-client-key 必須） */
/** GET /api/mobile-placement/registered-shelves（登録済み棚番候補） */
export type MobilePlacementRegisteredShelfEntry = RegisteredShelfEntryDto;

export type ResourceShelfAssignment = { resourceCd: string; factory: MachineFactory; resourceNames: string[]; shelfCodes: string[] };

export async function getMobilePlacementResourceShelves() {
  const { data } = await api.get<{ resources: ResourceShelfAssignment[] }>('/mobile-placement/resource-shelves');
  return data;
}

export async function replaceMobilePlacementResourceShelves(resourceCd: string, shelfCodes: string[]) {
  const { data } = await api.put<Pick<ResourceShelfAssignment, 'resourceCd' | 'shelfCodes'>>(
    `/mobile-placement/resource-shelves/${encodeURIComponent(resourceCd)}`, { shelfCodes }
  );
  return data;
}

export async function replaceMobilePlacementShelfOrder(shelfCodes: string[]) {
  const { data } = await api.put<{ shelfCodes: string[] }>('/mobile-placement/shelf-order', { shelfCodes });
  return data;
}

export type PartShelfUsage = { shelfCodeRaw: string; count: number; lastPlacedAt: string };

export async function getPartShelfHistory() {
  const { data } = await api.get<{ history: Record<string, PartShelfUsage[]> }>('/mobile-placement/part-shelf-history');
  return data;
}

export async function getMobilePlacementRegisteredShelves() {
  const { data } = await api.get<{ shelves: RegisteredShelfEntryDto[] }>('/mobile-placement/registered-shelves');
  return data;
}

/** POST /api/mobile-placement/shelves（棚マスタへ新規登録、`目安 方角` または `目安`） */
export async function postMobilePlacementShelfRegister(payload: { shelfCodeRaw: string; displayLabel?: string | null }) {
  const { data } = await api.post<{ shelf: RegisteredShelfEntryDto }>('/mobile-placement/shelves', payload);
  return data;
}

export async function getMobilePlacementShelfPhoto(shelfCodeRaw: string, photoUpdatedAt: string) {
  const { data } = await api.get<Blob>(`/mobile-placement/shelves/${encodeURIComponent(shelfCodeRaw)}/photo`, {
    params: { v: photoUpdatedAt }, responseType: 'blob'
  });
  return data;
}

export async function putMobilePlacementShelfPhoto(shelfCodeRaw: string, photo: { contentType: string; dataBase64: string }) {
  const { data } = await api.put<{ photoUpdatedAt: string }>(`/mobile-placement/shelves/${encodeURIComponent(shelfCodeRaw)}/photo`, photo);
  return data;
}

export async function patchMobilePlacementShelfMemo(shelfCodeRaw: string, displayLabel: string | null) {
  await api.patch(`/mobile-placement/shelves/${encodeURIComponent(shelfCodeRaw)}`, { displayLabel });
}

export async function deleteMobilePlacementShelf(shelfCodeRaw: string) {
  const { data } = await api.delete<{ shelfCodeRaw: string }>(`/mobile-placement/shelves/${encodeURIComponent(shelfCodeRaw)}`);
  return data;
}

export type MobilePlacementClientCapabilities = {
  shelfLayoutEditEnabled: boolean;
  haizenEdgeEnabled: boolean;
  planningBoardOfflineEnabled?: boolean;
  localOperationEnabled?: boolean;
  planningBoardSiteKey?: string;
  planningBoardSupportedOperations?: readonly PlanningBoardLocalOperationType[];
};

export async function getMobilePlacementClientCapabilities() {
  const { data } = await api.get<MobilePlacementClientCapabilities>('/mobile-placement/client-capabilities');
  return data;
}

export async function getMobilePlacementShelfMachines() {
  const { data } = await api.get<{ machines: string[]; landmarks: string[] }>('/mobile-placement/shelf-machines');
  return data;
}

export async function postMobilePlacementShelfLandmark(name: string) {
  const { data } = await api.post<{ name: string }>('/mobile-placement/shelf-landmarks', { name });
  return data;
}

export async function deleteMobilePlacementShelfLandmark(name: string) {
  const { data } = await api.delete<{ name: string }>(`/mobile-placement/shelf-landmarks/${encodeURIComponent(name)}`);
  return data;
}

export type MachineMasterDto = { resourceCd: string; resourceName: string };

export async function getMobilePlacementMachineMasters() {
  const { data } = await api.get<{ machines: MachineMasterDto[] }>('/mobile-placement/machine-masters');
  return data;
}

export type ShelfLayoutSummaryDto = {
  macroZoneId: string;
  displayName: string;
  gridSize: number;
  shelfCount: number;
  machineCount: number;
  entities: ShelfLayoutEntityDto[];
};

export async function getMobilePlacementShelfLayoutSummary() {
  const { data } = await api.get<{ zones: ShelfLayoutSummaryDto[] }>('/mobile-placement/shelf-layout');
  return data;
}

export type ShelfLayoutEntityDto = {
  id: string;
  entityKind: 'MACHINE' | 'SHELF' | 'AISLE' | 'UNUSED';
  cellIndices: number[];
  resourceCd: string | null;
  resourceName: string | null;
  shelfCodeRaw: string | null;
  displayLabel: string | null;
  aisleLabel: string | null;
};

export type ShelfLayoutZoneDto = {
  macroZoneId: string;
  displayName: string;
  shelfPrefix: string;
  gridSize: 3 | 4;
  nextShelfSlot: number;
  updatedAt: string;
  entities: ShelfLayoutEntityDto[];
  zero2wDeviceCountByShelfCode: Record<string, number>;
};

export async function getMobilePlacementShelfLayoutZone(macroZoneId: string) {
  const { data } = await api.get<ShelfLayoutZoneDto>(`/mobile-placement/shelf-layout/zones/${macroZoneId}`);
  return data;
}

export async function getMobilePlacementSchedule(params?: {
  productNo?: string;
  q?: string;
  productNos?: string;
  resourceCds?: string;
  resourceAssignedOnlyCds?: string;
  resourceCategory?: 'grinding' | 'cutting';
  machineName?: string;
  hasNoteOnly?: boolean;
  hasDueDateOnly?: boolean;
  page?: number;
  pageSize?: number;
  allowResourceOnly?: boolean;
  targetDeviceScopeKey?: string;
}) {
  const { data } = await api.get<ProductionScheduleListResponse>('/mobile-placement/schedule', { params });
  return data;
}

export async function resolveMobilePlacementItem(barcode: string) {
  const { data } = await api.get<{
    item: { id: string; itemCode: string; name: string; storageLocation: string | null } | null;
    matchKind: 'itemCode' | 'none';
  }>('/mobile-placement/resolve-item', { params: { barcode } });
  return data;
}

export async function registerMobilePlacement(payload: {
  shelfCodeRaw: string;
  itemBarcodeRaw: string;
  csvDashboardRowId?: string;
}) {
  const { data } = await api.post<{
    event: {
      id: string;
      newStorageLocation: string;
      previousStorageLocation: string | null;
      itemId: string | null;
      shelfCodeRaw: string;
      itemBarcodeRaw: string;
    };
    item: { id: string; itemCode: string; name: string; storageLocation: string | null };
    resolveMatchKind: string;
  }>('/mobile-placement/register', payload);
  return data;
}

export type MobilePlacementSlipMatchResponse = {
  ok: boolean;
  reason: 'match' | 'different_seiban' | 'different_part' | 'part_required' | 'order_not_found' | 'transfer_not_found';
  legacyReason?: string;
  actualResolvedBy?: 'productNo' | 'purchaseOrder' | 'fseiban';
  expected?: { fseiban: string; fhincd: string; partName?: string; firstResourceCd?: string };
  actual?: { fseiban?: string; partCode?: string };
  matchedBy?: 'part_name';
};

/** 移動票・現品票の (FSEIBAN, FHINCD) ペア照合 */
export async function verifyMobilePlacementSlipMatch(payload: {
  transferOrderBarcodeRaw: string;
  transferPartBarcodeRaw: string;
  /** 印字のみの場合は空でもよい（`actualFseibanRaw` とどちらか必須） */
  actualOrderBarcodeRaw: string;
  /** 製番。製造orderが空のときに日程解決に使う */
  actualFseibanRaw: string;
  actualPartBarcodeRaw: string;
}) {
  const { data } = await api.post<MobilePlacementSlipMatchResponse>(
    '/mobile-placement/verify-slip-match',
    payload
  );
  return data;
}

export type ActualSlipOcrResponse = {
  engine: string;
  ocrText: string;
  /** プレビュー用。無い場合は `ocrText` を表示に使う */
  ocrPreviewSafe: string | null;
  manufacturingOrder10: string | null;
  fseiban: string | null;
  fseibanRaw: string | null;
  fseibanMatch: 'exact' | 'corrected' | 'ambiguous' | 'none';
  fseibanCandidates: string[];
};

export async function snapFseibanTokens(payload: { tokens: string[]; text?: string }) {
  const { data } = await api.post<ActualSlipOcrResponse>('/mobile-placement/snap-fseiban-tokens', payload);
  return data;
}

/** 部品配膳（製造order番号・棚のみ。Item は更新しない） */
export type ShelfPick = {
  suggestedShelfCodes?: string[];
  pickedVia?: 'tile' | 'scan' | 'voice' | 'picker' | null;
  pickMs?: number | null;
};

export async function registerOrderPlacement(payload: ShelfPick & {
  branchNo?: number;
  shelfCodeRaw: string;
  manufacturingOrderBarcodeRaw: string;
  slipKind?: 'manufacturing_order' | 'purchase_order';
  clientRecordId?: string;
  placedAt?: string;
}, timeout?: number) {
  const { data } = await api.post<{
    action?: 'created' | 'moved' | 'unchanged' | 'stale';
    event: {
      id: string;
      clientDeviceId: string;
      shelfCodeRaw: string;
      manufacturingOrderBarcodeRaw: string;
      csvDashboardRowId: string | null;
      branchNo: number;
      actionType: string;
      placedAt: string;
    };
    branchState: {
      id: string;
      branchNo: number;
      shelfCodeRaw: string;
    };
    resolvedRowId: string | null;
  }>('/mobile-placement/register-order-placement', payload, timeout === undefined ? undefined : { timeout });
  return data;
}

export type OrderPlacementBranchDto = {
  id: string;
  manufacturingOrderBarcodeRaw: string;
  branchNo: number;
  shelfCodeRaw: string;
  csvDashboardRowId: string | null;
  updatedAt: string;
};

/** 製造orderに紐づく分配枝の現在棚一覧 */
export async function getOrderPlacementBranches(manufacturingOrder: string) {
  const { data } = await api.get<{ branches: OrderPlacementBranchDto[] }>(
    '/mobile-placement/order-placement-branches',
    { params: { manufacturingOrder } }
  );
  return data;
}

function placementDeleteConfig(expectedUpdatedAt?: string) {
  return expectedUpdatedAt === undefined ? undefined : { params: { expectedUpdatedAt } };
}

export async function deleteOrderPlacementBranch(id: string, expectedUpdatedAt?: string) {
  const { data } = await api.delete<{
    deleted: Pick<OrderPlacementBranchDto, 'id' | 'manufacturingOrderBarcodeRaw' | 'branchNo' | 'shelfCodeRaw'>;
  }>(`/mobile-placement/order-placement-branches/${encodeURIComponent(id)}`,
    placementDeleteConfig(expectedUpdatedAt));
  return data;
}

/** 既存分配枝の棚を更新（移動） */
export async function moveOrderPlacementBranch(payload: {
  branchStateId: string;
  shelfCodeRaw: string;
}) {
  const { data } = await api.patch<{
    event: {
      id: string;
      clientDeviceId: string;
      shelfCodeRaw: string;
      manufacturingOrderBarcodeRaw: string;
      csvDashboardRowId: string | null;
      branchNo: number;
      actionType: string;
      placedAt: string;
    };
    branchState: {
      id: string;
      branchNo: number;
      shelfCodeRaw: string;
      updatedAt: string;
    };
  }>(`/mobile-placement/order-placement-branches/${payload.branchStateId}/move`, {
    shelfCodeRaw: payload.shelfCodeRaw
  });
  return data;
}

/** Zero2W 棚番エッジ: 端末の棚番プリセット */
export async function getMobilePlacementHaizenPresetShelf() {
  const { data } = await api.get<{ shelfCodeRaw: string | null }>('/mobile-placement/haizen-preset-shelf');
  return data;
}

export async function patchMobilePlacementHaizenPresetShelf(payload: { shelfCodeRaw: string }) {
  const { data } = await api.patch<{ shelfCodeRaw: string }>('/mobile-placement/haizen-preset-shelf', payload);
  return data;
}

export type HaizenTargetDeviceDto = {
  id: string;
  name: string;
  location: string | null;
  shelfCodeRaw: string | null;
  lastSeenAt: string | null;
};

/** Zero2W 担当棚設定: 候補端末一覧 */
export async function getMobilePlacementHaizenTargetDevices() {
  const { data } = await api.get<{ devices: HaizenTargetDeviceDto[] }>('/mobile-placement/haizen-target-devices');
  return data;
}

/** Zero2W 担当棚設定: 対象端末の担当棚を更新 */
export async function putMobilePlacementHaizenTargetPresetShelf(payload: {
  clientDeviceId: string;
  shelfCodeRaw: string | null;
}) {
  const { data } = await api.put<{ shelfCodeRaw: string | null }>(
    `/mobile-placement/haizen-target-devices/${payload.clientDeviceId}/preset-shelf`,
    {
      shelfCodeRaw: payload.shelfCodeRaw
    }
  );
  return data;
}

export type HaizenCurrentRowDto = {
  id: string;
  manufacturingOrderBarcodeRaw: string;
  shelfCodeRaw: string;
  clientDeviceId: string;
  distributionNumber: number | null;
  csvDashboardRowId: string | null;
  productNo: string | null;
  fseiban: string | null;
  fhincd: string | null;
  fhinmei: string | null;
  updatedAt: string;
  resolutionNote: 'RESOLVED' | 'UNRESOLVED';
};

/** Zero2W 配膳の現在値一覧（棚で絞り込み可）。`shelfCode` は後方互換、`shelfCodeRaw` を推奨 */
export async function getMobilePlacementHaizenCurrent(params?: {
  shelfCode?: string;
  shelfCodeRaw?: string;
  limit?: number;
}) {
  const shelf =
    params?.shelfCodeRaw != null && params.shelfCodeRaw.length > 0
      ? params.shelfCodeRaw
      : params?.shelfCode != null && params.shelfCode.length > 0
        ? params.shelfCode
        : undefined;
  const { data } = await api.get<{ rows: HaizenCurrentRowDto[] }>('/mobile-placement/haizen-current', {
    params: {
      ...(shelf != null ? { shelfCodeRaw: shelf } : {}),
      ...(params?.limit != null ? { limit: params.limit } : {})
    }
  });
  return data;
}

export async function deleteHaizenCurrentPlacement(id: string, expectedUpdatedAt?: string) {
  const { data } = await api.delete<{
    deleted: Pick<HaizenCurrentRowDto, 'id' | 'manufacturingOrderBarcodeRaw' | 'shelfCodeRaw'>;
  }>(`/mobile-placement/haizen-current/${encodeURIComponent(id)}`,
    placementDeleteConfig(expectedUpdatedAt));
  return data;
}

/** Current Android and Zero2W placements; identify rows by source and id together. */
export type HaizenOverviewRow = {
  verified: boolean;
  dueDate: string | null;
  sendOutDate: string | null;
  id: string;
  source: 'branch' | 'zero2w';
  shelfCodeRaw: string;
  manufacturingOrderBarcodeRaw: string;
  branchNo: number | null;
  fseiban: string | null;
  fhincd: string | null;
  fhinmei: string | null;
  machineName: string | null;
  updatedAt: string;
};

export type HaizenUnplacedPart = {
  fseiban: string;
  productNo: string;
  fhincd: string;
  fhinmei: string;
  verified: boolean;
  machineName: string | null;
  dueDate: string | null;
};

export async function getHaizenMaterialView(scheduleSource: GrindingPlanningBoardScheduleSource) {
  const { data } = await api.get<{ seibanOrder: string[]; excludedFseibans: string[] }>('/mobile-placement/haizen-material-view', { params: { scheduleSource } });
  return data;
}

export type HaizenMaterialArrivalItem = {
  fseiban: string;
  fhincd: string;
  status: MaterialArrivalStatus;
  basis: MaterialArrivalBasis;
};

export async function syncHaizenOverview(versions: { placed: string[]; unplaced?: string[]; material?: string[] }, signal?: AbortSignal) {
  const { data } = await api.post<{
    placed: BucketDiff<HaizenOverviewRow> & { truncated: boolean };
    unplaced?: BucketDiff<HaizenUnplacedPart>;
    material?: BucketDiff<HaizenMaterialArrivalItem> | { error: true };
  }>('/mobile-placement/haizen-overview/sync', versions, { signal });
  return data;
}
