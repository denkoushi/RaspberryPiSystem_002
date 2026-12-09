import { api } from '../http';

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
  status: 'sent' | 'failed' | 'waiting';
  canRetry: boolean;
  reason: string | null;
  attemptedAt: string;
  attachmentBytes: number | null;
  attemptCount: number;
};

const path = '/admin/weekly-summary';

export async function getWeeklySummarySettings() {
  return (await api.get<SettingsResponse>(`${path}/settings`)).data;
}

export async function saveWeeklySummarySettings(settings: WeeklySummarySettings) {
  return (await api.put<SettingsResponse>(`${path}/settings`, settings)).data;
}

export async function sendWeeklySummaryTest(localPart: string) {
  return (await api.post<{ recipient: string; sentAt: string }>(`${path}/test-send`, { localPart })).data;
}

export async function getWeeklySummaryDeliveries() {
  return (await api.get<WeeklySummaryDelivery[]>(`${path}/deliveries`)).data;
}

export async function retryWeeklySummaryDelivery(periodEnd: string) {
  await api.post(`${path}/deliveries/${periodEnd}/retry`);
}
