import Fastify from 'fastify';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';

import { registerSelfInspectionLocalData } from '../self-inspection-local-data.js';

const employees = vi.hoisted(() => vi.fn());
vi.mock('../../../services/tools/employee.service.js', () => ({
  EmployeeService: class { listActiveForKiosk = employees; }
}));
vi.mock('../../../services/clients/client-device-auth.service.js', () => {
  const check = async (key: unknown) => {
    if (key !== 'device') throw Object.assign(new Error('denied'), { statusCode: key ? 403 : 401 });
  };
  return { assertKioskApiClientKeyValid: check, requireKioskClientDevice: check };
});

const service = { listSessions: vi.fn(), getSessionDetail: vi.fn(), getInspectorMeasurementSessionDetail: vi.fn() };
const list = { kind: 'list', status: 'in_progress', resourceCd: '31' };
const detail = { kind: 'session', id: 'abd24e45-7da7-4ff7-9a65-845e381a2337', entryIndex: 3, inspector: false };
let app: ReturnType<typeof Fastify>;
beforeEach(() => {
  vi.clearAllMocks();
  app = Fastify();
  app.setErrorHandler((error, _request, reply) => {
    void reply.code(error instanceof ZodError ? 400 : error.statusCode ?? 500).send();
  });
  registerSelfInspectionLocalData(app, service as never);
});
afterEach(async () => { await app.close(); });

function post(target: object, versions?: string[], key = 'device') {
  return app.inject({
    method: 'POST', url: '/part-measurement/self-inspection/local-data',
    headers: key ? { 'x-client-key': key } : {}, payload: { plant: 'sendai', target, versions }
  });
}

it.each([list, detail, { kind: 'employees' }])('checks device before reading $kind', async target => {
  expect((await post(target, [], '')).statusCode).toBe(401);
  expect((await post(target, [], 'wrong')).statusCode).toBe(403);
  expect(service.listSessions).not.toHaveBeenCalled();
  expect(service.getSessionDetail).not.toHaveBeenCalled();
  expect(employees).not.toHaveBeenCalled();
});

it('rejects invalid versions and entry indices', async () => {
  expect((await post(list, ['invalid'])).statusCode).toBe(400);
  expect((await post({ ...detail, entryIndex: -1 })).statusCode).toBe(400);
});

it('keeps server order, drops missing rows, detects changes without a timestamp change', async () => {
  const page = { truncated: true, listLimit: 3 };
  service.listSessions.mockResolvedValue({ ...page, sessions: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] });
  const first = await post(list);
  expect(first.headers['cache-control']).toBe('private, no-store');
  expect(service.listSessions).toHaveBeenCalledWith({ plant: 'sendai', status: 'in_progress', resourceCd: '31' });
  const versions = first.json().parts.map((p: { version: string }) => p.version);
  expect((await post(list, versions)).statusCode).toBe(204);
  service.listSessions.mockResolvedValue({ ...page, sessions: [{ id: 'c' }, { id: 'b', pending: 1 }] });
  expect((await post(list, versions)).json().parts).toEqual([0, 3, { version: expect.any(String), value: { id: 'b', pending: 1 } }]);
});

it('sends only changed inspection points and focus, using the selected measurement mode', async () => {
  const template = { id: 't', items: [{ id: 'p' }] };
  const session = { id: detail.id, template, entries: [], focusedEntry: null };
  service.getSessionDetail.mockResolvedValue(session);
  const first = (await post(detail)).json().parts;
  expect(service.getSessionDetail).toHaveBeenCalledWith(detail.id, { entryIndex: 3 });
  service.getInspectorMeasurementSessionDetail.mockResolvedValue({
    ...session, template: { ...template, items: [{ id: 'p', nominalValue: 5 }] }, focusedOperatorValues: []
  });
  const next = await post({ ...detail, inspector: true }, first.map((p: { version: string }) => p.version));
  expect(service.getInspectorMeasurementSessionDetail).toHaveBeenCalledWith(detail.id, { entryIndex: 3 });
  expect(next.json().parts).toMatchObject([0, 1, { value: { focusedOperatorValues: [] } }, { value: { nominalValue: '5' } }]);
});

it('distinguishes first empty roster from an unchanged roster', async () => {
  employees.mockResolvedValue([]);
  expect((await post({ kind: 'employees' })).json()).toEqual({ parts: [] });
  expect((await post({ kind: 'employees' }, [])).statusCode).toBe(204);
});
