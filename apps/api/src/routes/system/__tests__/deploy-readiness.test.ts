import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSchedulerRuntimeState } from '../../../bootstrap/scheduler-runtime-state.js';
import { createDeployReadinessObservability } from '../../../services/system/deploy-readiness-observability.js';
import { registerDeployReadinessRoute } from '../deploy-readiness.js';

const checkDatabaseConnection = vi.fn(async () => undefined);

vi.mock('../../../services/system/db-health.service.js', () => ({
  checkDatabaseConnection: (...args: unknown[]) => checkDatabaseConnection(...args),
}));

function createApp(initialEnabled = false, status: 'warming' | 'done' | 'disabled' = 'disabled') {
  const app = Fastify();
  app.decorate('planningBoardWarmup', { status } as typeof app.planningBoardWarmup);
  app.decorate('schedulerRuntimeState', createSchedulerRuntimeState(initialEnabled));
  app.decorate('deployReadinessObservability', createDeployReadinessObservability());
  registerDeployReadinessRoute(app);
  return app;
}

describe('GET /system/deploy-readiness/internal', () => {
  const apps: Array<ReturnType<typeof createApp>> = [];

  afterEach(async () => {
    while (apps.length > 0) {
      const app = apps.pop();
      if (app) await app.close();
    }
    checkDatabaseConnection.mockReset();
    checkDatabaseConnection.mockResolvedValue(undefined);
  });

  it.each(['127.0.0.1', '::1', '::ffff:127.0.0.1'])('accepts loopback %s', async (remoteAddress) => {
    const app = createApp();
    apps.push(app);
    const response = await app.inject({ url: '/system/deploy-readiness/internal', remoteAddress });
    expect(response.statusCode).toBe(200);
  });

  it.each(['192.168.1.12', '::ffff:192.168.1.12'])('hides readiness from %s even with forwarded loopback', async (remoteAddress) => {
    const app = createApp();
    apps.push(app);
    const response = await app.inject({
      url: '/system/deploy-readiness/internal', remoteAddress, headers: { 'x-forwarded-for': '127.0.0.1' }
    });
    expect(response.statusCode).toBe(404);
    expect(checkDatabaseConnection).not.toHaveBeenCalled();
  });

  it.each(['warming', 'done', 'disabled'] as const)('reports %s independently of readiness', async (status) => {
    for (const enabled of [true, false]) {
      const app = createApp(enabled, status);
      apps.push(app);
      const response = await app.inject('/system/deploy-readiness/internal');
      expect(response.statusCode).toBe(enabled ? 503 : 200);
      expect(response.json()).toMatchObject({ ready: !enabled, planningBoardWarmup: status });
    }
  });

  it('rejects an enabled scheduler before initialization starts', async () => {
    const app = createApp(true);
    apps.push(app);
    const response = await app.inject('/system/deploy-readiness/internal');
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      ready: false,
      scheduler: { enabled: true, role: 'stopped', databaseConnection: 'disconnected' },
    });
  });

  it('keeps explicitly disabled scheduler mode ready with a healthy database', async () => {
    const app = createApp(false);
    apps.push(app);
    const response = await app.inject('/system/deploy-readiness/internal');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ ready: true, scheduler: { enabled: false } });
  });

  it('accepts a standby whose advisory-lock session is connected', async () => {
    const app = createApp();
    apps.push(app);
    app.schedulerRuntimeState.setStandby({ databaseConnection: 'connected' });

    const response = await app.inject({ method: 'GET', url: '/system/deploy-readiness/internal' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      ready: true,
      database: 'ready',
      planningBoardWarmup: 'disabled',
      scheduler: {
        enabled: true,
        role: 'standby',
        databaseConnection: 'connected',
        lastTransitionAt: expect.any(String),
      },
      metrics: {
        windowSeconds: 60,
        sampleCount: 0,
        serverErrorCount: 0,
        errorRate: 0,
      },
    });
  });

  it('rejects when the database check fails', async () => {
    const app = createApp();
    apps.push(app);
    app.schedulerRuntimeState.setStandby({ databaseConnection: 'connected' });
    checkDatabaseConnection.mockRejectedValueOnce(new Error('db down'));

    const response = await app.inject({ method: 'GET', url: '/system/deploy-readiness/internal' });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      ready: false,
      database: 'error',
      scheduler: {
        enabled: true,
        role: 'standby',
        databaseConnection: 'connected',
      },
    });
  });

  it('rejects a standby whose dedicated advisory-lock session is disconnected', async () => {
    const app = createApp();
    apps.push(app);
    app.schedulerRuntimeState.setStandby({ databaseConnection: 'disconnected' });

    const response = await app.inject({ method: 'GET', url: '/system/deploy-readiness/internal' });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      ready: false,
      database: 'ready',
      planningBoardWarmup: 'disabled',
      scheduler: {
        enabled: true,
        role: 'standby',
        databaseConnection: 'disconnected',
        lastTransitionAt: expect.any(String),
      },
      metrics: {
        windowSeconds: 60,
        sampleCount: 0,
        serverErrorCount: 0,
        errorRate: 0,
      },
    });
  });

  it('rejects a demoted former leader whose advisory-lock session is disconnected', async () => {
    const app = createApp();
    apps.push(app);
    app.schedulerRuntimeState.setLeader({ enabled: true, databaseConnection: 'connected' });
    app.schedulerRuntimeState.setStandby({ databaseConnection: 'disconnected' });

    const response = await app.inject({ method: 'GET', url: '/system/deploy-readiness/internal' });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      ready: false,
      database: 'ready',
      planningBoardWarmup: 'disabled',
      scheduler: {
        enabled: true,
        role: 'standby',
        databaseConnection: 'disconnected',
      },
    });
  });
});
