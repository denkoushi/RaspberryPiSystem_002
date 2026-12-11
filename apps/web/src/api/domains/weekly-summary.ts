import { api } from '../http';

export type WeeklySummaryKind = 'default' | 'procedure-manuals';

export type WeeklySummaryRecipient = { localPart: string; kind: 'to' | 'cc' };

export type WeeklySummarySettings = {
  enabled: boolean;
  weekday: number;
  time: string;
  recipients: WeeklySummaryRecipient[];
};

type SettingsResponse = { settings: WeeklySummarySettings; domain: string | null };

export type WeeklySummaryDelivery = {
  periodStart: string;
  periodEnd: string;
  status: 'sent' | 'failed' | 'waiting' | 'skipped';
  canRetry: boolean;
  reason: string | null;
  attemptedAt: string;
  attachmentBytes: number | null;
  documentCount?: number | null;
  attemptCount: number;
};

const path = (kind: WeeklySummaryKind) => '/admin/weekly-summary' + (kind === 'default' ? '' : `/${kind}`);

export async function getWeeklySummarySettings(kind: WeeklySummaryKind) {
  return (await api.get<SettingsResponse>(`${path(kind)}/settings`)).data;
}

export async function saveWeeklySummarySettings(kind: WeeklySummaryKind, settings: WeeklySummarySettings) {
  return (await api.put<SettingsResponse>(`${path(kind)}/settings`, settings)).data;
}

export async function sendWeeklySummaryTest(kind: WeeklySummaryKind, localPart: string) {
  return (await api.post<{ recipient: string; sentAt: string }>(`${path(kind)}/test-send`, { localPart })).data;
}

export async function getWeeklySummaryDeliveries(kind: WeeklySummaryKind) {
  return (await api.get<WeeklySummaryDelivery[]>(`${path(kind)}/deliveries`)).data;
}

export async function retryWeeklySummaryDelivery(kind: WeeklySummaryKind, periodEnd: string) {
  await api.post(`${path(kind)}/deliveries/${periodEnd}/retry`);
}
