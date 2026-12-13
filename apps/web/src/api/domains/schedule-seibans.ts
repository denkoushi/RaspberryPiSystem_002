import { api } from '../http';

import type { GrindingPlanningBoardScheduleSource } from '@raspi-system/shared-types';

export type SchedulePartState = 'shelf' | 'verified' | 'pending' | 'done';
export type ScheduleSeibanPart = {
  productNo: string;
  fhincd: string;
  fhinmei: string;
  state: SchedulePartState;
  shelfCodeRaw?: string;
  shelfLabel?: string;
};
export type ScheduleSeiban = {
  fseiban: string;
  aliasFseibans: string[];
  partsCompleteDate: string | null;
  sendOutDate: string | null;
  outsourceMarks: string[];
  memo: string | null;
  machineName: string | null;
  counts: Record<SchedulePartState, number>;
};
export type ScheduleSeibanDetail = ScheduleSeiban & { parts: ScheduleSeibanPart[] };

export type ScheduleSeibanView = {
  source: GrindingPlanningBoardScheduleSource;
  range: 'all' | 'aroundMonth' | 'excludeOlderThanHalfYear';
};

/** Shorter than the shared API timeout, so a dropped link shows up quickly on the phone. */
const SCHEDULE_TIMEOUT_MS = 10_000;

export async function getScheduleSeibans(view: ScheduleSeibanView = { source: 'both', range: 'all' }) {
  const { data } = await api.get<{ seibans: ScheduleSeiban[]; truncated: boolean }>('/mobile-placement/schedule-seibans', { params: view, timeout: SCHEDULE_TIMEOUT_MS });
  return data;
}

export async function getScheduleSeiban(fseiban: string) {
  const { data } = await api.get<ScheduleSeibanDetail>(`/mobile-placement/schedule-seibans/${encodeURIComponent(fseiban)}`, { timeout: SCHEDULE_TIMEOUT_MS });
  return data;
}
