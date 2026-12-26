import { afterEach, describe, expect, it, vi } from 'vitest';

import { businessWaitingTurn, otherUseMessage } from '../business-waiting-turn.js';

const body = (patch: object = {}) => JSON.stringify({ error: 'business_waiting_turn', resumeAt: '2026-12-26T03:18:00Z', ...patch });

describe('business waiting turn', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('matches only the 503 refusal', () => {
    expect(businessWaitingTurn(503, body())).toMatchObject({ name: 'InferenceDeferredError', resumeAt: new Date('2026-12-26T03:18:00Z') });
    expect(businessWaitingTurn(503, body({ resumeAt: 'soon' }))?.resumeAt).toBeNull();
    expect(businessWaitingTurn(503, body({ error: 'other' }))).toBeNull();
    expect(businessWaitingTurn(502, body())).toBeNull();
    expect(businessWaitingTurn(503, 'Service Unavailable')).toBeNull();
  });

  it('shows the Tokyo resume time only while it is ahead', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-26T01:00:00Z'));
    expect(otherUseMessage(new Date('2026-12-26T03:18:00Z'))).toBe('AI は別の用途で使用中です。12:18 ごろ再開します。');
    expect(otherUseMessage(null)).toBe('AI は別の用途で使用中です。まもなく再開します。');
    expect(otherUseMessage(new Date('2026-12-26T00:59:00Z'))).toBe('AI は別の用途で使用中です。まもなく再開します。');
  });
});
