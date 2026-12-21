import { resolveClientKey } from '../../lib/client-key';
import { api } from '../http';

import type { AssemblyArrivalStatusResponse, KioskInitialRouteId, KioskReorderableHeaderTabId } from '@raspi-system/shared-types';

// キオスク専用の従業員リスト取得（x-client-key認証）
export async function getKioskEmployees(clientKey?: string) {
  const { data } = await api.get<{ employees: Array<{ id: string; displayName: string; department: string | null; section?: string | null }> }>('/kiosk/employees', {
    headers: clientKey ? { 'x-client-key': clientKey } : undefined
  });
  return data.employees;
}

export async function getKioskAssemblyArrivalStatus(params: { targetDeviceScopeKey?: string }, signal?: AbortSignal) {
  const { data } = await api.get<AssemblyArrivalStatusResponse>('/kiosk/assembly/arrival-status', { params, signal });
  return data;
}

/** 購買照会（FKOBAINO）1行分 */
export interface PurchaseOrderLookupRowDto {
  seiban: string;
  purchasePartName: string;
  masterPartName: string;
  machineName: string;
  purchasePartCodeRaw: string;
  purchasePartCodeNormalized: string;
  acceptedQuantity: number;
  /** 生産日程補助の着手日（`YYYY-MM-DD`、無ければ null） */
  plannedStartDate: string | null;
}

export interface PurchaseOrderLookupResponse {
  purchaseOrderNo: string;
  rows: PurchaseOrderLookupRowDto[];
}

/** キオスク: 購買ナンバー（10桁）で照会 */
export async function getKioskPurchaseOrderLookup(purchaseOrderNo: string, clientKey?: string) {
  const { data } = await api.get<PurchaseOrderLookupResponse>(
    `/kiosk/purchase-order-lookup/${encodeURIComponent(purchaseOrderNo)}`,
    { headers: clientKey ? { 'x-client-key': clientKey } : undefined }
  );
  return data;
}

export interface KioskConfig {
  selfInspectionNameAuthEnabled?: boolean;
  theme: string;
  greeting: string;
  idleTimeoutMs: number;
  defaultMode?: 'PHOTO' | 'TAG';
  initialKioskRoute?: string | null;
  initialKioskPath?: string;
  navTabOrder?: string[];
  portalHiddenTabIds?: string[];
  assemblyProcedureMail?: { enabled: boolean; domain: string | null };
  clientStatus?: {
    temperature: number | null;
    cpuUsage: number;
    lastSeen: string; // ISO date string
  } | null;
}

export type KioskInitialRouteResponse = {
  ok: true;
  initialKioskRoute: KioskInitialRouteId | null;
  initialKioskPath: string;
};

export async function putKioskInitialRoute(initialRoute: KioskInitialRouteId | null, clientKey: string) {
  const { data } = await api.put<KioskInitialRouteResponse>(
    '/kiosk/initial-route',
    { initialRoute },
    { headers: { 'x-client-key': clientKey } }
  );
  return data;
}

export async function putKioskPortalCards(hiddenTabIds: KioskReorderableHeaderTabId[], clientKey: string) {
  const { data } = await api.put<{ ok: true; portalHiddenTabIds: KioskReorderableHeaderTabId[] }>(
    '/kiosk/portal-cards',
    { hiddenTabIds },
    { headers: { 'x-client-key': clientKey } }
  );
  return data;
}

export type KioskNavTabOrderSettings = {
  scopeKey: string;
  tabOrder: string[];
};

export async function getKioskNavTabOrderSettings() {
  const { data } = await api.get<{ settings: KioskNavTabOrderSettings }>('/kiosk-settings/nav-tab-order');
  return data;
}

export async function updateKioskNavTabOrderSettings(payload: { tabOrder: string[] }) {
  const { data } = await api.put<{ settings: KioskNavTabOrderSettings }>(
    '/kiosk-settings/nav-tab-order',
    payload
  );
  return data;
}

export async function getKioskConfig(): Promise<KioskConfig> {
  const key = resolveClientKey({ allowDefaultFallback: true }).key;
  const { data } = await api.get<KioskConfig>('/kiosk/config', {
    headers: { 'x-client-key': key }
  });
  return data;
}

export type KioskSignagePreviewCandidate = {
  id: string;
  name: string;
  location: string | null;
};

export type KioskSignagePreviewOptionsResponse = {
  candidates: KioskSignagePreviewCandidate[];
  selectedClientDeviceId: string | null;
  effectivePreviewClientDeviceId: string;
};

export async function getKioskSignagePreviewOptions(): Promise<KioskSignagePreviewOptionsResponse> {
  const key = resolveClientKey({ allowDefaultFallback: true }).key;
  const { data } = await api.get<KioskSignagePreviewOptionsResponse>('/kiosk/signage-preview/options', {
    headers: { 'x-client-key': key },
  });
  return data;
}

export async function putKioskSignagePreviewSelection(payload: {
  signagePreviewTargetDeviceId: string | null;
}): Promise<{ ok: true; signagePreviewTargetDeviceId: string | null }> {
  const key = resolveClientKey({ allowDefaultFallback: true }).key;
  const { data } = await api.put<{ ok: true; signagePreviewTargetDeviceId: string | null }>(
    '/kiosk/signage-preview/selection',
    payload,
    { headers: { 'x-client-key': key } }
  );
  return data;
}

// キオスクサポートメッセージを送信
export async function postKioskSupport(
  payload: { message: string; page: string },
  clientKey?: string
) {
  const { data } = await api.post<{ requestId: string; threadId: string }>('/kiosk/support', payload, {
    headers: clientKey ? { 'x-client-key': clientKey } : undefined
  });
  return data;
}

export async function postKioskPower(
  payload: { action: 'reboot' | 'poweroff' },
  clientKey?: string
) {
  const { data } = await api.post<{ requestId: string; action: string; status: string }>(
    '/kiosk/power',
    payload,
    {
      headers: clientKey ? { 'x-client-key': clientKey } : undefined
    }
  );
  return data;
}

/** パレット可視化（キオスク） */
export type PalletVisualizationItemDto = {
  id: string;
  machineCd: string;
  palletNo: number;
  displayOrder: number;
  fhincd: string;
  fhinmei: string;
  fseiban: string;
  machineName: string | null;
  machineNameDisplay: string | null;
  csvDashboardRowId: string | null;
  plannedStartDateDisplay: string | null;
  plannedQuantity: number | null;
  outsideDimensionsDisplay: string | null;
};

export type PalletVisualizationBoardResponseDto = {
  machines: Array<{
    machineCd: string;
    machineName: string;
    illustrationUrl: string | null;
    palletCount: number;
    pallets: Array<{ palletNo: number; items: PalletVisualizationItemDto[] }>;
  }>;
};

export async function getKioskPalletVisualizationBoard(clientKey?: string) {
  const { data } = await api.get<PalletVisualizationBoardResponseDto>('/kiosk/pallet-visualization/board', {
    headers: clientKey ? { 'x-client-key': clientKey } : undefined,
  });
  return data;
}

export async function getKioskPalletVisualizationHistory(
  params?: { limit?: number; cursor?: string },
  clientKey?: string
) {
  const { data } = await api.get<{
    events: Array<{
      id: string;
      actionType: string;
      machineCd: string;
      palletNo: number | null;
      affectedItemId: string | null;
      manufacturingOrderBarcodeRaw: string | null;
      illustrationRelativeUrl: string | null;
      createdAt: string;
    }>;
    nextCursor: string | null;
  }>('/kiosk/pallet-visualization/history', {
    params,
    headers: clientKey ? { 'x-client-key': clientKey } : undefined,
  });
  return data;
}

export async function postKioskPalletVisualizationItem(
  payload: { machineCd: string; palletNo: number; manufacturingOrderBarcodeRaw: string; eventKey?: string; readAt?: string },
  clientKey?: string
) {
  const { data } = await api.post<{ id: string }>('/kiosk/pallet-visualization/items', payload, {
    headers: clientKey ? { 'x-client-key': clientKey } : undefined,
  });
  return data;
}

export async function postKioskPalletVisualizationItemReplace(
  itemId: string,
  payload: { manufacturingOrderBarcodeRaw: string; eventKey?: string; readAt?: string },
  clientKey?: string
) {
  const { data } = await api.post<{ id: string }>(
    `/kiosk/pallet-visualization/items/${encodeURIComponent(itemId)}/replace`,
    payload,
    {
      headers: clientKey ? { 'x-client-key': clientKey } : undefined,
    }
  );
  return data;
}

export async function deleteKioskPalletVisualizationItem(itemId: string, clientKey?: string) {
  await api.delete(`/kiosk/pallet-visualization/items/${encodeURIComponent(itemId)}`, {
    headers: clientKey ? { 'x-client-key': clientKey } : undefined,
  });
}

export async function clearKioskPalletVisualizationPallet(
  machineCd: string,
  palletNo: number,
  clientKey?: string
) {
  await api.post(
    `/kiosk/pallet-visualization/machines/${encodeURIComponent(machineCd)}/pallets/${palletNo}/clear`,
    {},
    {
      headers: clientKey ? { 'x-client-key': clientKey } : undefined,
    }
  );
}

export async function getToolsPalletVisualizationBoard() {
  const { data } = await api.get<PalletVisualizationBoardResponseDto>('/tools/pallet-visualization/board');
  return data;
}

export async function postToolsPalletVisualizationIllustration(machineCd: string, file: File) {
  const formData = new FormData();
  formData.append('file', file);
  const { data } = await api.post<{ illustrationUrl: string }>(
    `/tools/pallet-visualization/machines/${encodeURIComponent(machineCd)}/illustration`,
    formData,
    { headers: { 'Content-Type': 'multipart/form-data' } }
  );
  return data;
}

export async function deleteToolsPalletVisualizationIllustration(machineCd: string) {
  await api.delete(`/tools/pallet-visualization/machines/${encodeURIComponent(machineCd)}/illustration`);
}

export async function patchToolsPalletMachinePalletCount(machineCd: string, palletCount: number) {
  await api.patch(
    `/tools/pallet-visualization/machines/${encodeURIComponent(machineCd)}/pallet-count`,
    { palletCount }
  );
}

export type KioskInquirySummary = { isReceiver: boolean; unreadCount: number; loginUnlock?: boolean };
export type KioskInquirySide = 'SENDER' | 'RECEIVER' | 'SYSTEM';
export type KioskInquiryThread = {
  id: string;
  kind: 'INQUIRY' | 'SYSTEM_NOTICE';
  noticeTitle: string | null;
  noticeResolvedAt: string | null;
  isReceiver: boolean;
  senderClientDeviceName: string | null;
  senderLocation: string | null;
  page: string;
  unread: boolean;
  lastMessageAt: string;
  lastMessage: { side: KioskInquirySide; body: string; createdAt: string } | null;
};
export type KioskInquiryDetail = {
  canViewScreen?: boolean;
  thread: KioskInquiryThread;
  messages: Array<{
    id: string;
    side: KioskInquirySide;
    body: string;
    createdAt: string;
    authorDisplayName?: string | null;
  }>;
};
export type KioskInquiryEmployee = { employeeId: string; employeeCode: string; displayName: string; canViewScreen: boolean };
export type KioskInquiryReceiverSettings = {
  devices: Array<{ id: string; name: string; location: string | null; inquiryReceiverEnabled: boolean; systemNoticeReceiverEnabled: boolean }>;
  employees: KioskInquiryEmployee[];
};

export async function getKioskInquirySummary(signal?: AbortSignal) {
  const { data } = await api.get<KioskInquirySummary>('/kiosk/inquiries/summary', { signal });
  return data;
}

export async function listKioskInquiries(employeeTagUid?: string, signal?: AbortSignal) {
  const { data } = await api.post<{ threads: KioskInquiryThread[]; canViewScreen?: boolean; unreadElsewhere: KioskInquiryReadAllPayload['threads'] }>(
    '/kiosk/inquiries/list', employeeTagUid ? { employeeTagUid } : {}, { signal }
  );
  return data;
}

export async function openKioskInquiry(threadId: string, employeeTagUid?: string, signal?: AbortSignal) {
  const { data } = await api.post<KioskInquiryDetail>(
    `/kiosk/inquiries/${encodeURIComponent(threadId)}/open`, employeeTagUid ? { employeeTagUid } : {}, { signal }
  );
  return data;
}

export type KioskInquiryReadAllPayload = {
  threads: Pick<KioskInquiryThread, 'id' | 'lastMessageAt'>[];
};

export async function markAllKioskInquiriesRead(payload: KioskInquiryReadAllPayload, employeeTagUid?: string, signal?: AbortSignal) {
  const { data } = await api.post<{ updatedCount: number }>(
    '/kiosk/inquiries/read-all', { ...payload, ...(employeeTagUid ? { employeeTagUid } : {}) }, { signal }
  );
  return data;
}

export async function replyToKioskInquiry(threadId: string, body: string, employeeTagUid?: string, signal?: AbortSignal) {
  const { data } = await api.post<KioskInquiryDetail>(
    `/kiosk/inquiries/${encodeURIComponent(threadId)}/reply`, { body, ...(employeeTagUid ? { employeeTagUid } : {}) }, { signal }
  );
  return data;
}

export async function getKioskInquiryReceiverSettings() {
  const { data } = await api.get<{ settings: KioskInquiryReceiverSettings }>('/kiosk-settings/inquiry-receivers');
  return data;
}

export async function updateKioskInquiryReceiverSettings(payload: { receiverClientDeviceIds: string[]; systemNoticeReceiverClientDeviceIds: string[]; employees: { employeeCode: string; canViewScreen: boolean }[] }) {
  const { data } = await api.put<{ settings: KioskInquiryReceiverSettings }>('/kiosk-settings/inquiry-receivers', payload);
  return data;
}

export async function lookupKioskInquiryEmployee(employeeCode: string) {
  const { data } = await api.get<{ employee: KioskInquiryEmployee }>(
    '/kiosk-settings/inquiry-receivers/employee-lookup', { params: { employeeCode } }
  );
  return data;
}
