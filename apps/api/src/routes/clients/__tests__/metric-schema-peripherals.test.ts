import { describe, expect, it } from 'vitest';

import { metricSchema } from '../shared.js';

describe('metricSchema peripherals', () => {
  const base = { clientId: 'c1', hostname: 'h', ipAddress: '1.2.3.4', cpuUsage: 1, memoryUsage: 1, diskUsage: 1 };
  it('never rejects the status POST because of peripherals', () => {
    expect(metricSchema.safeParse(base).success).toBe(true);
    expect(metricSchema.safeParse({ ...base, peripherals: [{ agent: 'x' }, 'bad'] }).success).toBe(true);
    expect(metricSchema.safeParse({ ...base, peripherals: 'bad' }).success).toBe(true);
  });
});
