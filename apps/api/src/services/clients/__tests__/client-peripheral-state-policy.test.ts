import { describe, expect, it } from 'vitest';
import { nextPeripheralState, type PeripheralStateRecord } from '../client-peripheral-state-policy.js';

const connected: PeripheralStateRecord = { state: 'connected', pendingState: null, pendingCount: 0 };
const down = { connected: false, expected: true };

describe('nextPeripheralState', () => {
  it('first report never produces a transition', () => {
    expect(nextPeripheralState(null, down)).toEqual({ state: 'disconnected', pendingState: null, pendingCount: 0, transition: null });
  });

  it('null connection creates no row and keeps the previous row', () => {
    expect(nextPeripheralState(null, { connected: null, expected: true })).toBeNull();
    expect(nextPeripheralState(connected, { connected: null, expected: true })).toEqual({ ...connected, transition: null });
  });

  it('confirms disconnect on the second consecutive report', () => {
    const first = nextPeripheralState(connected, down)!;
    expect(first).toMatchObject({ state: 'connected', pendingState: 'disconnected', pendingCount: 1, transition: null });
    expect(nextPeripheralState(first, down)).toMatchObject({ state: 'disconnected', pendingState: null, transition: 'disconnected' });
  });

  it('a matching report clears pending', () => {
    const pending: PeripheralStateRecord = { state: 'connected', pendingState: 'disconnected', pendingCount: 1 };
    expect(nextPeripheralState(pending, { connected: true, expected: true })).toMatchObject({ pendingState: null, pendingCount: 0, transition: null });
  });

  it('closes after reconnect confirmed twice', () => {
    const disconnected: PeripheralStateRecord = { state: 'disconnected', pendingState: null, pendingCount: 0 };
    const up = { connected: true, expected: true };
    const first = nextPeripheralState(disconnected, up)!;
    expect(first.transition).toBeNull();
    expect(nextPeripheralState(first, up)).toMatchObject({ state: 'connected', transition: 'closed' });
  });

  it('expected=false is standby and moving to standby from disconnected closes', () => {
    const disconnected: PeripheralStateRecord = { state: 'disconnected', pendingState: null, pendingCount: 0 };
    const report = { connected: false, expected: false };
    const first = nextPeripheralState(disconnected, report)!;
    expect(nextPeripheralState(first, report)).toMatchObject({ state: 'standby', transition: 'closed' });
    expect(nextPeripheralState(null, report)).toMatchObject({ state: 'standby', transition: null });
  });

  it('standby to disconnected alerts after two reports', () => {
    const standby: PeripheralStateRecord = { state: 'standby', pendingState: null, pendingCount: 0 };
    const first = nextPeripheralState(standby, down)!;
    expect(nextPeripheralState(first, down)).toMatchObject({ state: 'disconnected', transition: 'disconnected' });
  });
});
