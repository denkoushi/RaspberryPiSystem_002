import type { MaterialArrivalStatus } from '../common/production-schedule-grinding-planning-board.js';

export type AssemblyArrivalResource = 'KUMITATE2' | 'KUMITATE1';

export type AssemblyArrivalPart = {
  code: string;
  name: string;
  status: MaterialArrivalStatus;
  isMaterial: boolean;
  /** 日本時間の日付 YYYY-MM-DD */
  updatedAt: string | null;
};

export type AssemblyArrivalSeiban = {
  fseiban: string;
  machineName: string;
  counts: Record<MaterialArrivalStatus, number>;
  total: number;
  parts: AssemblyArrivalPart[];
};

export type AssemblyArrivalStatusResponse = {
  asOfDate: string;
  boards: Record<AssemblyArrivalResource, AssemblyArrivalSeiban[]>;
};
