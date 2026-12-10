import { api } from '../../../api/http';

import type { LibraryInputs, LibrarySource } from './hubModel';
import type { QuickWhen } from './playlistModel';
import type { SignageRotation } from '../../../api/client';

export const DISPLAY_SECONDS = [30, 60, 120] as const;
export type DisplaySeconds = typeof DISPLAY_SECONDS[number];

export interface SignageSwitchClient {
  id: string;
  name: string;
  rotation?: SignageRotation;
}

export function switchContent(source: LibrarySource) {
  switch (source.type) {
    case 'builtin': return { type: source.type, kind: source.kind, ...(source.scheduleId && { scheduleId: source.scheduleId }) };
    case 'chat': return { type: source.type, id: source.scheduleId };
    case 'web_page': return { type: source.type, id: source.webCaptureId };
    case 'pdf': return { type: source.type, id: source.pdfId };
    case 'visualization': return { type: source.type, id: source.visualizationDashboardId };
    case 'csv_dashboard': return { type: source.type, id: source.csvDashboardId };
  }
}

export interface SignageSwitchInput {
  contents: ReturnType<typeof switchContent>[];
  when: QuickWhen;
  startsOn: string | null;
  endsOn: string | null;
  displaySeconds: DisplaySeconds;
  clientDeviceIds: string[];
}

const switcher = '/signage/switcher';
const kiosk = `${switcher}/kiosk`;
const tokenHeaders = (token: string) => ({ 'x-signage-switch-token': token });

export async function verifySignageSwitchPin(password: string): Promise<string | null> {
  const { data } = await api.post<{ success: boolean; token?: string }>(`${kiosk}/verify`, { password });
  return data.success ? data.token ?? null : null;
}

export async function getSignageSwitchOptions(token: string) {
  const { data } = await api.get<LibraryInputs & { clients: SignageSwitchClient[]; emergencyActive: boolean }>(`${kiosk}/options`, { headers: tokenHeaders(token) });
  return data;
}

export async function replaceSignage(input: SignageSwitchInput, token?: string) {
  await api.post(`${token ? kiosk : switcher}/replace`, input, { headers: token ? tokenHeaders(token) : undefined });
}

export async function loadSignageThumbnail(kind: Exclude<LibrarySource['type'], 'builtin'> | Extract<LibrarySource, { type: 'builtin' }>['kind'], id: string, token: string | undefined, signal: AbortSignal) {
  const { data } = await api.get<Blob>(`${token ? kiosk : switcher}/thumbnail/${kind}/${encodeURIComponent(id)}`, {
    headers: token ? tokenHeaders(token) : undefined, responseType: 'blob', signal,
  });
  return data;
}
