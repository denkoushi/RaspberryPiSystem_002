/**
 * 共通の型定義
 */

export interface ImportSummarySection {
  processed: number;
  created: number;
  updated: number;
}

export interface ImportSummary {
  replaceExisting?: boolean;
  employees?: ImportSummarySection;
  items?: ImportSummarySection;
}

export interface ImportJob {
  id: string;
  type: string;
  status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  summary?: ImportSummary | null;
  createdAt: string;
  completedAt?: string | null;
}

export * from './manufacturing-order-no.js';
export * from './production-schedule-resource-category.js';
export * from './production-schedule-search-limits.js';
export * from './unique-non-empty.js';
export * from './loan-analytics-period-events.js';
export * from './production-schedule-grinding-planning-board.js';
export * from './production-schedule-grinding-planning-board-write.js';


export * from './production-schedule-access-password.js';
