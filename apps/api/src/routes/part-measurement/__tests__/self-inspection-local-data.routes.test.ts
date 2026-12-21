import Fastify from 'fastify';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';

import { registerSelfInspectionLocalData } from '../self-inspection-local-data.js';

const { resources, schedule, assignment } = vi.hoisted(() => ({
  resources: vi.fn(), schedule: vi.fn(), assignment: vi.fn()
}));
vi.mock('../../../services/production-schedule/production-schedule-query.service.js', () => ({
  listProductionScheduleResources: resources, listProductionScheduleRows: schedule
}));
vi.mock('../../kiosk/production-schedule/resolve-assignment-location-key.js', () => ({
  resolveProductionScheduleAssignmentLocationKey: assignment
}));
const employees = vi.hoisted(() => vi.fn());
vi.mock('../../../services/tools/employee.service.js', () => ({
  EmployeeService: class { listActiveForKiosk = employees; }
}));
vi.mock('../../../services/clients/client-device-auth.service.js', () => {
  const check = async (key: unknown) => {
    if (key !== 'device') throw Object.assign(new Error('denied'), { statusCode: key ? 403 : 401 });
    return { clientDevice: { siteKey: 'site', location: 'terminal', canProxyOtherDevices: false } };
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

it.each([list, detail, { kind: 'employees' }, { kind: 'resources' }, { kind: 'schedule', q: 'AB' }])('checks device before reading $kind', async target => {
  expect((await post(target, [], '')).statusCode).toBe(401);
  expect((await post(target, [], 'wrong')).statusCode).toBe(403);
  expect(service.listSessions).not.toHaveBeenCalled();
  expect(service.getSessionDetail).not.toHaveBeenCalled();
  expect(employees).not.toHaveBeenCalled();
  expect(resources).not.toHaveBeenCalled();
  expect(schedule).not.toHaveBeenCalled();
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

it('scopes resources to the kiosk and sends only changed resource names', async () => {
  const target = { kind: 'resources' };
  const resourceItems = [{ resourceCd: '31', excluded: false }];
  resources.mockResolvedValue({ resourceItems, resourceNameMap: { '31': ['A'] } });
  const first = await post(target);
  expect(resources).toHaveBeenCalledWith({ plant: 'sendai', siteKey: 'site', deviceScopeKey: 'terminal' });
  const versions = first.json().parts.map((p: { version: string }) => p.version);
  expect((await post(target, versions)).statusCode).toBe(204);
  resources.mockResolvedValue({ resourceItems, resourceNameMap: { '31': ['B'] } });
  expect((await post(target, versions)).json().parts).toEqual([0, 1, { version: expect.any(String), value: ['31', ['B']] }]);
});

it('uses the eligible schedule query and kiosk assignment scope for paged search deltas', async () => {
  const target = { kind: 'schedule', q: 'AB', resourceCds: '31,32', page: 2, pageSize: 50 };
  const page = { page: 2, pageSize: 50, hasMore: false };
  assignment.mockResolvedValue('assigned');
  schedule.mockResolvedValue({ ...page, rows: [{ id: 'a' }, { id: 'b' }] });
  const first = await post(target);
  expect(assignment).toHaveBeenCalledWith({
    actorDeviceScopeKey: 'terminal', actorCanProxyOtherDevices: false, targetDeviceScopeKey: undefined
  });
  expect(schedule).toHaveBeenCalledWith(expect.objectContaining({
    queryText: 'AB', resourceCds: ['31', '32'], page: 2, pageSize: 50, allowResourceOnly: true,
    selfInspectionEligibleOnly: true, responseProfile: 'full', locationKey: 'assigned', siteKey: 'site', plant: 'sendai'
  }));
  const versions = first.json().parts.map((p: { version: string }) => p.version);
  expect((await post(target, versions)).statusCode).toBe(204);
  schedule.mockResolvedValue({ ...page, rows: [{ id: 'b' }] });
  expect((await post(target, versions)).json().parts).toEqual([0, 2]);
  expect((await post({ ...target, page: 0 })).statusCode).toBe(400);
  assignment.mockRejectedValueOnce(Object.assign(new Error('denied'), { statusCode: 403 }));
  expect((await post(target)).statusCode).toBe(403);
  expect(schedule).toHaveBeenCalledTimes(3);
});
