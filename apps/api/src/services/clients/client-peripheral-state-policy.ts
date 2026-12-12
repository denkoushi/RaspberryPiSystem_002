export type PeripheralState = 'connected' | 'disconnected' | 'standby';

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
    return prev ? { ...prev, transition: null } : null;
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
