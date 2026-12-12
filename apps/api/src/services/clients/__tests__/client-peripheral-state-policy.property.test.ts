import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { nextPeripheralState, type PeripheralStateRecord } from '../client-peripheral-state-policy.js';

const report = fc.record({ connected: fc.boolean(), expected: fc.boolean() });
const stateOf = (r: { connected: boolean; expected: boolean }) => (!r.expected ? 'standby' : r.connected ? 'connected' : 'disconnected');

describe('nextPeripheralState properties', () => {
  it('first report never yields a transition', () => {
    fc.assert(fc.property(fc.record({ connected: fc.option(fc.boolean(), { nil: null }), expected: fc.boolean() }), (r) => {
      expect(nextPeripheralState(null, r)?.transition ?? null).toBeNull();
    }));
  });

  it('a single differing report never changes the confirmed state', () => {
    fc.assert(fc.property(report, report, (a, b) => {
      const prev = nextPeripheralState(null, a)!;
      const next = nextPeripheralState(prev, b)!;
      if (stateOf(b) !== prev.state) {
        expect(next.state).toBe(prev.state);
        expect(next.transition).toBeNull();
      }
    }));
  });

  it('applying the same differing report twice in a row confirms it', () => {
    fc.assert(fc.property(report, report, (a, b) => {
      const prev: PeripheralStateRecord = nextPeripheralState(null, a)!;
      const once = nextPeripheralState(prev, b)!;
      const twice = nextPeripheralState(once, b)!;
      expect(twice.state).toBe(stateOf(b));
      expect(twice.pendingState).toBeNull();
    }));
  });
});
