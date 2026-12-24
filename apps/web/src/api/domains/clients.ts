import { api } from '../http';

import type { ImportSummary } from '../types';
export interface ClientDevice {
  id: string;
  name: string;
  location?: string | null;
  isSignage?: boolean;
  defaultMode?: 'PHOTO' | 'TAG' | null;
  kioskInitialRoute?: string | null;
  /** Zero2W / haizen-agent 配膳エッジとしてキオスク設定対象に含める */
  haizenEdgeEnabled?: boolean;
  haizenScanMode?: 'shelf' | 'grinding_arrival';
  /** キオスク棚レイアウト編集を許可 */
  shelfLayoutEditEnabled?: boolean;
  procedureBoardEnabled?: boolean | null;
  selfInspectionNameAuthEnabled?: boolean;
  planningBoardOfflineEnabled?: boolean;
  localOperationEnabled?: boolean;
  /** 明示拠点（Site.key）。未設定なら location 文字列から推測される */
  siteKey?: string | null;
  /** 他端末の代理操作（手動順番・負荷調整などで対象端末を指定）を許可 */
  canProxyOtherDevices?: boolean;
  /** キオスクのサイネージプレビュー参照先（API が返す場合のみ） */
  signagePreviewTargetDeviceId?: string | null;
  /** 稼働状況（ClientStatusEntry.clientId）との紐づけ。status-agent 未報告なら null */
  statusClientId?: string | null;
  lastSeenAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export async function getClients() {
  const { data } = await api.get<{ clients: ClientDevice[] }>('/clients');
  return data.clients;
}

export async function getClientApiKey(id: string) {
  const { data } = await api.get<{ apiKey: string }>(`/clients/${id}/api-key`);
  return data.apiKey;
}

export async function updateClient(
  id: string,
  payload: {
    name?: string;
    isSignage?: boolean;
    signagePreviewTargetDeviceId?: string | null;
    defaultMode?: 'PHOTO' | 'TAG' | null;
    kioskInitialRoute?: string | null;
    haizenEdgeEnabled?: boolean;
    haizenScanMode?: 'shelf' | 'grinding_arrival';
    shelfLayoutEditEnabled?: boolean;
    procedureBoardEnabled?: boolean;
    selfInspectionNameAuthEnabled?: boolean;
    planningBoardOfflineEnabled?: boolean;
    localOperationEnabled?: boolean;
    siteKey?: string | null;
    canProxyOtherDevices?: boolean;
  }
) {
  const { data } = await api.put<{ client: ClientDevice }>(`/clients/${id}`, payload);
  return data.client;
}

export interface Site {
  key: string;
  displayName: string;
  sortOrder: number;
}

export async function getSites() {
  const { data } = await api.get<{ sites: Site[] }>('/sites');
  return data.sites;
}

export async function createSite(payload: { key: string }) {
  const { data } = await api.post<{ site: Site }>('/sites', payload);
  return data.site;
}

export type ClientLogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';

export interface KioskSite {
  key: string;
  displayName: string;
  sortOrder: number;
}

/** キオスク（x-client-key）向けの拠点一覧 */
export async function getKioskSites() {
  const { data } = await api.get<{ sites: KioskSite[] }>('/kiosk/sites');
  return data.sites;
}

export interface ClientLogEntry {
  id?: string;
  clientId: string;
  level: ClientLogLevel;
  message: string;
  context?: Record<string, unknown> | null;
  createdAt: string;
}

export interface ClientPeripheralStatus {
  agent: string;
  state: 'connected' | 'disconnected' | 'standby';
  alertOpen: boolean;
  acknowledged?: boolean;
  stale?: boolean;
}

export interface ClientStatusEntry {
  clientId: string;
  hostname: string;
  ipAddress: string;
  cpuUsage: number;
  memoryUsage: number;
  diskUsage: number;
  temperature?: number | null;
  uptimeSeconds?: number | null;
  lastBoot?: string | null;
  lastSeen: string;
  stale: boolean;
  latestLogs: Array<Pick<ClientLogEntry, 'level' | 'message' | 'createdAt'>>;
  peripherals?: ClientPeripheralStatus[];
  inventory?: ClientInventory | null;
}

/** 端末が報告した本体とストレージの型番（週次サマリーの機器台帳と同じ値） */
export interface ClientInventory {
  body: string | null;
  cpu: string | null;
  memory: string | null;
  storage: string | null;
  storageType: string | null;
  capacity: string | null;
}

export async function getClientStatuses() {
  const { data } = await api.get<{ requestId: string; clients: ClientStatusEntry[] }>('/clients/status');
  return data.clients;
}

export interface KioskCallTarget {
  clientId: string;
  hostname: string;
  ipAddress: string;
  lastSeen: string;
  stale: boolean;
  name: string;
  location: string | null;
}

export async function getKioskCallTargets() {
  const { data } = await api.get<{ selfClientId: string | null; targets: KioskCallTarget[] }>('/kiosk/call/targets');
  return data;
}

export async function getClientLogs(filters?: {
  clientId?: string;
  level?: ClientLogLevel;
  limit?: number;
  since?: string;
}) {
  const { data } = await api.get<{ requestId: string; logs: ClientLogEntry[] }>('/clients/logs', {
    params: {
      clientId: filters?.clientId,
      level: filters?.level,
      limit: filters?.limit,
      since: filters?.since
    }
  });
  return data.logs;
}

// クライアントログを送信（デバッグ用）
export async function postClientLogs(
  payload: { clientId: string; logs: Array<{ level: ClientLogLevel; message: string; context?: Record<string, unknown> | null }> },
  clientKey?: string
) {
  const { data } = await api.post<{ requestId: string; logsStored: number }>('/clients/logs', payload, {
    headers: clientKey ? { 'x-client-key': clientKey } : undefined
  });
  return data;
}

export interface FileAlert {
  id: string;
  type: string;
  message: string;
  details?: string;
  timestamp: string;
  acknowledged: boolean;
}

export interface DbAlert {
  id: string;
  type?: string;
  message?: string;
  timestamp: string;
  acknowledged: boolean;
  severity?: string;
}

export interface ClientAlerts {
  alerts: {
    staleClients: number;
    errorLogs: number;
    fileAlerts: number; // deprecated: 互換性のため残す（常に0）
    dbAlerts: number;
    hasAlerts: boolean;
  };
  details: {
    staleClientIds: string[];
    recentErrors: Array<{
      clientId: string;
      message: string;
      createdAt: string;
    }>;
    fileAlerts: FileAlert[]; // deprecated: 互換性のため残す（常に空配列）
    dbAlerts: DbAlert[];
  };
}

export async function getClientAlerts() {
  const { data } = await api.get<{ requestId: string } & ClientAlerts>('/clients/alerts');
  return data;
}

export async function acknowledgeAlert(alertId: string) {
  const { data } = await api.post<{ requestId: string; acknowledged: boolean }>(
    `/clients/alerts/${alertId}/acknowledge`
  );
  return data;
}

interface ImportMasterPayload {
  employeesFile?: File | null;
  itemsFile?: File | null;
  replaceExisting?: boolean;
}

export async function importMaster(payload: ImportMasterPayload) {
  const formData = new FormData();
  if (payload.employeesFile) {
    formData.append('employees', payload.employeesFile);
  }
  if (payload.itemsFile) {
    formData.append('items', payload.itemsFile);
  }
  formData.append('replaceExisting', String(payload.replaceExisting ?? false));

  const { data } = await api.post<{ summary: ImportSummary }>('/imports/master', formData, {
    headers: { 'Content-Type': 'multipart/form-data' }
  });
  return data;
}

interface ImportMasterSinglePayload {
  type: 'employees' | 'items' | 'measuringInstruments' | 'riggingGears' | 'machines';
  file: File;
  replaceExisting?: boolean;
}

export async function importMasterSingle(payload: ImportMasterSinglePayload) {
  const formData = new FormData();
  formData.append('file', payload.file);
  formData.append('replaceExisting', String(payload.replaceExisting ?? false));

  // キャメルケースをケバブケースに変換
  const typeMap: Record<string, string> = {
    'employees': 'employees',
    'items': 'items',
    'measuringInstruments': 'measuring-instruments',
    'riggingGears': 'rigging-gears',
    'machines': 'machines'
  };
  const urlType = typeMap[payload.type] || payload.type;

  const { data } = await api.post<{ summary: Record<string, ImportSummary> }>(`/imports/master/${urlType}`, formData, {
    headers: { 'Content-Type': 'multipart/form-data' }
  });
  return data;
}

export type NetworkField = 'role' | 'maker' | 'model' | 'spec';
export type NetworkEdit = Partial<Record<NetworkField, string>> & { included?: boolean };
type NetworkRadio = {
  bssid: string;
  ssid: string | null;
  band: '2.4GHz' | '5GHz' | '6GHz' | null;
};
export type NetworkDevice = Record<NetworkField, string | null> & {
  id: string;
  auto: Record<Exclude<NetworkField, 'role'>, string | null>;
  radios: (NetworkRadio & { clients: string[] })[];
  included: boolean;
  clients: string[];
};

const networkPath = '/clients/network-devices';

export async function getNetworkDevices() {
  const { data } = await api.get<{
    devices: NetworkDevice[];
    unassignedRadios: (NetworkRadio & { lastSeenAt: string | null })[];
  }>('/clients/network-machines');
  return data;
}

const radioPath = (bssid: string) => `/clients/network-radios/${encodeURIComponent(bssid)}`;

export async function deleteNetworkRadio(bssid: string) {
  await api.delete(radioPath(bssid));
}

export async function assignNetworkRadio({ bssid, payload }: {
  bssid: string;
  payload: { deviceId: string | null } | { newDevice: true };
}) {
  const { data } = await api.put<{ deviceId: string | null }>(radioPath(bssid), payload);
  return data.deviceId;
}

export async function saveNetworkDevice({ id, payload }: { id?: string; payload: NetworkEdit }) {
  const { data } = id
    ? await api.put<{ id: string }>(`${networkPath}/${id}`, payload)
    : await api.post<{ id: string }>(networkPath, payload);
  return data.id;
}

export async function deleteNetworkDevice(id: string) {
  await api.delete(`${networkPath}/${id}`);
}
