import { isStocktakeComplete, STOCKTAKE_PHOTO_SLOTS } from '@raspi-system/slip-match-core';
import { z } from 'zod';

import type { FastifyInstance } from 'fastify';

import { env } from '../../config/env.js';
import { authorizeRoles } from '../../lib/auth.js';
import { ApiError } from '../../lib/errors.js';
import { resolveCredentialIdentity } from '../../lib/location-scope-resolver.js';
import { TERMINAL_ROUTE_RATE_LIMIT } from '../../lib/terminal-route-rate-limit.js';
import { SHELF_PHOTO_BASE64_MAX, SHELF_PHOTO_BODY_LIMIT } from '../../services/mobile-placement/mobile-placement-shelf-photo.service.js';
import {
  clearStocktakeList, importStocktakeTargets, importStocktakeTargetsFromXlsx, parseStocktakeCsv, parseStocktakeXlsx
} from '../../services/stocktake/stocktake-import.js';
import { sendStocktakePdf } from '../../services/stocktake/stocktake-mail.js';
import { getStocktakeEnabled, setStocktakeEnabled } from '../../services/stocktake/stocktake-setting.js';
import {
  createStocktakeTarget, deleteStocktakeTarget, findStocktakePartBySlip, getStocktakePhoto, listStocktakeTargets, putStocktakePhoto,
  listStocktakeParts, listStocktakeTargetKeys, searchStocktakeParts, setStocktakeCount, setStocktakePart, setStocktakeShelf, setStocktakeSlip
} from '../../services/stocktake/stocktake-targets.js';
import { requireClientDevice } from '../kiosk/shared.js';

const stocktake = '/mobile-placement/stocktake';
const admin = '/admin/stocktake';
const terminal = { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } };
const targetParams = z.object({ targetId: z.uuid() });
const photoParams = targetParams.extend({ slot: z.enum(STOCKTAKE_PHOTO_SLOTS.map(String) as [string, ...string[]]).transform(Number) });
const slipKind = z.enum(['transfer', 'actual']);
const rawSlip = z.string().max(512).refine(value => value.trim().length > 0 && !value.includes('\0'));
const slipQuery = z.object({ raw: rawSlip, kind: slipKind.optional() });
const partCode = z.string().trim().min(1).max(100).refine(value => !value.includes('\0'));
const partPair = z.object({ fseiban: partCode, fhincd: partCode });
const shelfCode = z.string().min(1).max(255);
const createTarget = partPair.partial().extend({
  slip: z.object({ kind: slipKind, raw: rawSlip }).optional(),
  shelfCodeRaw: shelfCode.optional()
}).refine(body => Boolean(body.fseiban) === Boolean(body.fhincd) && (!body.shelfCodeRaw || Boolean(body.fseiban)),
  '製番と品番を入力してください');
const deleteTargetQuery = z.object({ ifBlank: z.literal('true').optional() });


async function getDeviceId(rawKey: unknown) {
  const { clientDevice } = await requireClientDevice(rawKey);
  return resolveCredentialIdentity(clientDevice).clientDeviceId;
}

export function registerStocktakeRoutes(app: FastifyInstance) {
  app.get(stocktake + '/targets', terminal, async request => {
    await requireClientDevice(request.headers['x-client-key']);
    const [targets, enabled] = await Promise.all([listStocktakeTargets(), getStocktakeEnabled()]);
    return {
      enabled,
      targets,
      completed: targets.filter(isStocktakeComplete).length,
      mailDomain: env.ASSEMBLY_PROCEDURE_MAIL_DOMAIN ?? null
    };
  });

  app.get(stocktake + '/targets/keys', terminal, async request => {
    await requireClientDevice(request.headers['x-client-key']);
    const [targets, enabled] = await Promise.all([listStocktakeTargetKeys(), getStocktakeEnabled()]);
    return { enabled, targets };
  });

  app.put(stocktake + '/enabled', terminal, async request => {
    await requireClientDevice(request.headers['x-client-key']);
    const { enabled } = z.object({ enabled: z.boolean() }).parse(request.body);
    return { enabled: await setStocktakeEnabled(enabled) };
  });

  app.post(stocktake + '/targets', terminal, async (request, reply) => {
    const clientDeviceId = await getDeviceId(request.headers['x-client-key']);
    const { fseiban, fhincd, slip, shelfCodeRaw } = createTarget.parse(request.body);
    const { target, created } = await createStocktakeTarget(fseiban && fhincd ? { fseiban, fhincd } : null, slip, clientDeviceId, shelfCodeRaw);
    return reply.code(created ? 201 : 200).send(target);
  });

  app.delete(stocktake + '/targets/:targetId', terminal, async (request, reply) => {
    await requireClientDevice(request.headers['x-client-key']);
    const { ifBlank } = deleteTargetQuery.parse(request.query);
    await deleteStocktakeTarget(targetParams.parse(request.params).targetId, ifBlank === 'true');
    return reply.code(204).send();
  });

  app.get(stocktake + '/parts/by-slip', terminal, async request => {
    await requireClientDevice(request.headers['x-client-key']);
    const { raw, kind } = slipQuery.parse(request.query);
    return findStocktakePartBySlip(raw, kind);
  });

  app.get(stocktake + '/parts', terminal, async request => {
    await requireClientDevice(request.headers['x-client-key']);
    return listStocktakeParts();
  });

  app.get(stocktake + '/parts/search', terminal, async request => {
    await requireClientDevice(request.headers['x-client-key']);
    const { q } = z.object({ q: z.string().trim().max(100).refine(value => !value.includes('\0')) }).parse(request.query);
    return searchStocktakeParts(q);
  });

  app.put(stocktake + '/targets/:targetId/part', terminal, async request => {
    const clientDeviceId = await getDeviceId(request.headers['x-client-key']);
    const { targetId } = targetParams.parse(request.params);
    return setStocktakePart(targetId, partPair.parse(request.body), clientDeviceId);
  });

  app.put(stocktake + '/targets/:targetId/count', terminal, async request => {
    const clientDeviceId = await getDeviceId(request.headers['x-client-key']);
    const { targetId } = targetParams.parse(request.params);
    const { countedQuantity } = z.object({ countedQuantity: z.number().int().min(0).max(99999).nullable() }).parse(request.body);
    return setStocktakeCount(targetId, countedQuantity, clientDeviceId);
  });

  app.put(stocktake + '/targets/:targetId/shelf', terminal, async request => {
    const clientDeviceId = await getDeviceId(request.headers['x-client-key']);
    const { targetId } = targetParams.parse(request.params);
    const { shelfCodeRaw } = z.object({ shelfCodeRaw: shelfCode.nullable() }).parse(request.body);
    return setStocktakeShelf(targetId, shelfCodeRaw, clientDeviceId);
  });

  app.put(stocktake + '/targets/:targetId/photos/:slot', { ...terminal, bodyLimit: SHELF_PHOTO_BODY_LIMIT }, async request => {
    const clientDeviceId = await getDeviceId(request.headers['x-client-key']);
    const { targetId, slot } = photoParams.parse(request.params);
    const body = z.object({
      contentType: z.enum(['image/jpeg', 'image/webp', 'image/png']),
      dataBase64: z.string().min(1).max(SHELF_PHOTO_BASE64_MAX)
    }).parse(request.body);
    return putStocktakePhoto(targetId, slot, body, clientDeviceId);
  });

  app.get(stocktake + '/targets/:targetId/photos/:slot', terminal, async (request, reply) => {
    await requireClientDevice(request.headers['x-client-key']);
    const { targetId, slot } = photoParams.parse(request.params);
    const photo = await getStocktakePhoto(targetId, slot);
    return reply.type(photo.contentType).header('Cache-Control', 'private, no-store').send(Buffer.from(photo.bytes));
  });

  app.put(stocktake + '/targets/:targetId/slip', terminal, async request => {
    const clientDeviceId = await getDeviceId(request.headers['x-client-key']);
    const { targetId } = targetParams.parse(request.params);
    const { kind, raw, onlyIfEmpty } = z.object({ kind: slipKind, raw: rawSlip, onlyIfEmpty: z.boolean().optional() }).parse(request.body);
    return setStocktakeSlip(targetId, kind, raw, clientDeviceId, onlyIfEmpty);
  });

  app.get(stocktake + '/targets/by-slip', terminal, async request => {
    await requireClientDevice(request.headers['x-client-key']);
    const { raw, kind } = slipQuery.parse(request.query);
    const found = await findStocktakePartBySlip(raw, kind);
    const [targetId] = found.targetIds;
    if (!targetId) throw new ApiError(404, '部品が見つかりません');
    return { targetId, kind: found.kind };
  });

  app.post(stocktake + '/pdf-mail', terminal, async request => {
    const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
    const body = z.object({ localPart: z.string().trim().max(64), scope: z.enum(['all', 'todo']) }).parse(request.body);
    return sendStocktakePdf(body, clientDevice.id);
  });

  const adminOnly = { onRequest: authorizeRoles('ADMIN') };
  app.post(admin + '/import', adminOnly, async request => {
    if (!request.isMultipart()) throw new ApiError(400, 'ファイルを選んでください');
    const file = await request.file({ limits: { files: 1, fileSize: 20 * 1024 * 1024 } });
    if (!file) throw new ApiError(400, 'ファイルを選んでください');
    const bytes = await file.toBuffer();
    if (bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) {
      const { sheetName, rows } = await parseStocktakeXlsx(bytes);
      return { sheetName, ...await importStocktakeTargetsFromXlsx(rows) };
    }
    if (bytes.length > 5 * 1024 * 1024) throw new ApiError(400, 'CSVは5MB以内にしてください');
    return importStocktakeTargets(parseStocktakeCsv(bytes));
  });

  app.delete(admin + '/targets', adminOnly, clearStocktakeList);
}
