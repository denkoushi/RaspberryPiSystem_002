import Fastify from 'fastify';
import { ZodError } from 'zod';

import type { StandardLocationScopeContext } from '../../../../lib/location-scope-resolver.js';

import { createInMemoryLeaderboardShellSnapshotStore } from '../../../../services/production-schedule/leaderboard/leaderboard-shell-snapshot.store.js';
import { registerProductionScheduleGrindingPlanningBoardRoute } from '../grinding-planning-board.js';

// Shared by the planning board route tests: registers the route on a bare Fastify app with a stub device scope.
export function createApp(requireClientDevice: (rawClientKey: unknown) => Promise<unknown>, siteKey = 'site-a') {
  const app = Fastify();
  app.setErrorHandler((error, _request, reply) => {
    const statusCode = error instanceof ZodError
      ? 400
      : typeof (error as { statusCode?: unknown }).statusCode === 'number'
      ? (error as { statusCode: number }).statusCode
      : 500;
    void reply.code(statusCode).send({ error: (error as Error).message, code: (error as { code?: string }).code });
  });
  const clientDevice = { id: 'device-1', apiKey: 'key-1', name: 'terminal-1', location: 'site-a', statusClientId: null };
  const scope = {
    deviceScopeKey: 'site-a - terminal-1',
    siteKey,
    deviceName: 'terminal-1',
    infraHost: 'terminal-1',
    credentialIdentity: { clientDeviceId: 'device-1', apiKey: 'key-1', statusClientId: null },
    canProxyOtherDevices: false
  } as unknown as StandardLocationScopeContext;
  return registerProductionScheduleGrindingPlanningBoardRoute(app, {
    requireClientDevice: async (rawClientKey) => ({
      clientKey: String(rawClientKey ?? ''),
      clientDevice: await requireClientDevice(rawClientKey) as typeof clientDevice
    }),
    resolveLocationScopeContext: () => scope,
    resolveTargetLocation: ({ actorLocation }) => actorLocation,
    leaderboardShellSnapshotStore: createInMemoryLeaderboardShellSnapshotStore({ defaultTtlMs: 60_000 })
  }).then(() => app);
}
