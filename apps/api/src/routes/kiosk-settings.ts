import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { authorizeRoles } from '../lib/auth.js';
import { auditActorFromRequest, emitAuditEvent, withAuditFailure } from '../lib/audit-log.js';
import {
  getInquiryReceiverSettings,
  replaceInquiryReceiverSettings,
  lookupInquiryReceiverEmployee
} from '../services/kiosk-inquiry/kiosk-inquiry-settings.service.js';
import {
  getKioskHeaderTabOrderSettings,
  upsertKioskHeaderTabOrderSettings
} from '../services/kiosk/kiosk-header-tab-order.service.js';

const navTabOrderBodySchema = z.object({
  tabOrder: z.array(z.string().min(1).max(64)).max(64)
});

const inquiryReceiversBodySchema = z.object({
  receiverClientDeviceIds: z.array(z.string().min(1)),
  systemNoticeReceiverClientDeviceIds: z.array(z.string().min(1)).default([]),
  employeeCodes: z.array(z.string().min(1)).optional(),
  employees: z.array(z.object({
    employeeCode: z.string().min(1),
    canViewScreen: z.boolean()
  }).strict()).optional()
}).strict().refine(body => body.employees !== undefined || body.employeeCodes !== undefined, {
  message: 'employees or employeeCodes is required'
});
const employeeLookupQuerySchema = z.object({ employeeCode: z.string().min(1) }).strict();

export function registerKioskSettingsRoutes(app: FastifyInstance): void {
  const canManage = authorizeRoles('ADMIN', 'MANAGER');

  app.get('/kiosk-settings/inquiry-receivers', { preHandler: canManage }, async () => {
    return { settings: await getInquiryReceiverSettings() };
  });

  app.put('/kiosk-settings/inquiry-receivers', { preHandler: canManage }, async (request) => {
    const body = inquiryReceiversBodySchema.parse(request.body);
    const employees = body.employees ?? body.employeeCodes!.map(employeeCode => ({ employeeCode, canViewScreen: false }));
    const audit = {
      action: 'kiosk_settings.inquiry_receivers.update',
      actor: auditActorFromRequest(request),
      resource: { type: 'kiosk_settings', id: 'inquiry-receivers' },
      metadata: { receiverCount: body.receiverClientDeviceIds.length, employeeCount: employees.length }
    };
    const settings = await withAuditFailure(request.log, audit, () =>
      replaceInquiryReceiverSettings(body.receiverClientDeviceIds, employees, body.systemNoticeReceiverClientDeviceIds)
    );
    emitAuditEvent(request.log, { ...audit, outcome: 'success' });
    return { settings };
  });

  app.get('/kiosk-settings/inquiry-receivers/employee-lookup', { preHandler: canManage }, async (request) => {
    const query = employeeLookupQuerySchema.parse(request.query);
    return { employee: await lookupInquiryReceiverEmployee(query.employeeCode) };
  });

  app.get('/kiosk-settings/nav-tab-order', { preHandler: canManage }, async () => {
    const settings = await getKioskHeaderTabOrderSettings();
    return { settings };
  });

  app.put('/kiosk-settings/nav-tab-order', { preHandler: canManage }, async (request) => {
    const body = navTabOrderBodySchema.parse(request.body);
    const audit = {
      action: 'kiosk_settings.nav_tab_order.update',
      actor: auditActorFromRequest(request),
      resource: { type: 'kiosk_settings', id: 'nav-tab-order' },
      metadata: { tabCount: body.tabOrder.length }
    };
    const settings = await withAuditFailure(request.log, audit, () => upsertKioskHeaderTabOrderSettings(body.tabOrder));
    emitAuditEvent(request.log, { ...audit, outcome: 'success' });
    return { settings };
  });
}
