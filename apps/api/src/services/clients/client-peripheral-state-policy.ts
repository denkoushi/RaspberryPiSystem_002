import { z } from 'zod';

import { TERMINAL_AGENTS, type TerminalAgent } from './client-telemetry-alert-policy.js';

export type PeripheralState = 'connected' | 'disconnected' | 'standby';

export interface PeripheralReportInput {
  agent: TerminalAgent;
  connected: boolean | null;
  expected: boolean;
}

const MAX_PERIPHERAL_REPORTS = 10;
const reportSchema = z.object({ connected: z.boolean().nullable(), expected: z.boolean() });

/**
 * 端末の peripherals を緩く読む。配列でなければ undefined(旧版の端末と同じ扱い)。
 * 知らない機器名と重複は捨て、知っている機器の項目が壊れていれば「観測できない」として残す。
 * ここで弾いても心拍の POST 全体は落とさない。
 */
export function parsePeripheralReports(raw: unknown): PeripheralReportInput[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const reports: PeripheralReportInput[] = [];
  for (const item of raw.slice(0, MAX_PERIPHERAL_REPORTS)) {
    const agent = (item as { agent?: unknown } | null)?.agent;
    if (typeof agent !== 'string' || !(TERMINAL_AGENTS as readonly string[]).includes(agent)) continue;
    if (reports.some((report) => report.agent === agent)) continue;
    const parsed = reportSchema.safeParse(item);
    reports.push(
      parsed.success
        ? { agent: agent as TerminalAgent, ...parsed.data }
        : { agent: agent as TerminalAgent, connected: null, expected: true }
    );
  }
  return reports;
}

export interface PeripheralStateRecord {
  state: PeripheralState;
  pendingState: PeripheralState | null;
  pendingCount: number;
}

export interface PeripheralReport {
  connected: boolean | null;
  expected: boolean;
}

export interface PeripheralStateResult extends PeripheralStateRecord {
  transition: 'disconnected' | 'closed' | null;
}

const CONFIRM_COUNT = 2;

function observe(report: PeripheralReport): PeripheralState | null {
  if (report.connected === null) return null;
  if (!report.expected) return 'standby';
  return report.connected ? 'connected' : 'disconnected';
}

/** 同じ観測が2回続いたときだけ状態を確定する。初回の報告では通知しない。 */
export function nextPeripheralState(
  prev: PeripheralStateRecord | null,
  report: PeripheralReport
): PeripheralStateResult | null {
  const observed = observe(report);
  if (observed === null) {
    // 確定した状態は保つが、確定待ちの回数は数え直す(連続2回は途切れずに続いた観測だけ)。
    return prev ? { state: prev.state, pendingState: null, pendingCount: 0, transition: null } : null;
  }
  if (prev === null) {
    return { state: observed, pendingState: null, pendingCount: 0, transition: null };
  }
  if (observed === prev.state) {
    return { state: prev.state, pendingState: null, pendingCount: 0, transition: null };
  }
  const count = (prev.pendingState === observed ? prev.pendingCount : 0) + 1;
  if (count >= CONFIRM_COUNT) {
    const transition = observed === 'disconnected' ? 'disconnected' : prev.state === 'disconnected' ? 'closed' : null;
    return { state: observed, pendingState: null, pendingCount: 0, transition };
  }
  return { state: prev.state, pendingState: observed, pendingCount: count, transition: null };
}
