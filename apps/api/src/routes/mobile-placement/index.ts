import { listHaizenUnplacedParts } from '../../services/mobile-placement/schedule-seiban-status.service.js';
import { getHaizenMaterialView, listHaizenOverview } from '../../services/mobile-placement/haizen-overview.service.js';
import { listHaizenMaterialArrival } from '../../services/mobile-placement/haizen-material-arrival.service.js';
import { extractManufacturingOrder10 } from '../../services/mobile-placement/genpyo-slip/genpyo-mo-extract.js';
import { buildActualSlipOcrPreviewSafe } from '../../services/mobile-placement/actual-slip-ocr-preview.js';
import { getKnownFseibans } from '../../services/mobile-placement/known-fseiban-cache.js';
import { snapFseiban, type FseibanSnapResult } from '../../services/mobile-placement/genpyo-slip/fseiban-snap.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { GRINDING_PLANNING_BOARD_SCHEDULE_SOURCES } from '@raspi-system/shared-types';

import { applyGrindingPlanningBoardScanArrival } from '../../services/production-schedule/grinding-planning-board/write-scan-arrival.js';
import { bucketDiff } from '../../lib/bucket-diff.js';
import { ApiError } from '../../lib/errors.js';
import { requireClientDevice } from '../kiosk/shared.js';
import { resolveCredentialIdentity, resolveSiteKey } from '../../lib/location-scope-resolver.js';
import { registerMobileScanFrameRoutes } from './scan-frames.js';
import { registerMobileVerifyRecordRoutes } from './verify-records.js';
import { registerGrindingCompletionRoutes } from './grinding-completions.js';
import { registerOrderTrailRoutes } from './order-trail.js';
import { registerMobilePlacementScheduleRoute } from './schedule-list.js';
import { registerMobilePlacementScheduleSeibansRoutes } from './schedule-seibans.js';
import { registerPlacement, resolveItemByBarcode } from '../../services/mobile-placement/mobile-placement.service.js';
import { listPartShelfHistory, registerOrderPlacement } from '../../services/mobile-placement/mobile-placement-order-placement.service.js';
import { registerEdgeScan } from '../../services/mobile-placement/edge-scan.service.js';
import {
  deleteOrderPlacementBranch,
  listOrderPlacementBranches,
  moveOrderPlacementBranch
} from '../../services/mobile-placement/order-placement-branch.service.js';
import {
  deleteMobilePlacementShelf,
  registerMobilePlacementShelf,
  replaceShelfOrder
} from '../../services/mobile-placement/mobile-placement-shelf-master.service.js';
import { getResourceShelfAssignments, listRegisteredShelvesWithFallback, replaceResourceShelves } from '../../services/mobile-placement/mobile-placement-resource-shelves.service.js';
import {
  applyHaizenScan,
  deleteHaizenCurrentPlacement,
  getHaizenPresetShelf,
  listHaizenAssignableDevices,
  listHaizenCurrentPlacements,
  updateHaizenPresetShelf,
  updateHaizenPresetShelfForTarget
} from '../../services/mobile-placement/haizen-placement.service.js';
import { getShelfPhoto, putShelfPhoto, SHELF_PHOTO_BASE64_MAX, SHELF_PHOTO_BODY_LIMIT, updateShelfMemo } from '../../services/mobile-placement/mobile-placement-shelf-photo.service.js';
import { verifySlipMatch } from '../../services/mobile-placement/mobile-placement-verify-slip.service.js';
import { suggestPartPlacementSearch } from '../../services/mobile-placement/part-search/part-search.service.js';
import { getClientCapabilities } from '../../services/mobile-placement/client-capabilities.service.js';
import { addShelfLandmark, deleteShelfLandmark, listShelfLandmarks, requireShelfMachines } from '../../services/mobile-placement/shelf-landmark.service.js';
import { listMachineMastersForShelfLayout } from '../../services/mobile-placement/machine-master-query.service.js';
import {
  getShelfLayoutZone,
  listShelfLayoutSummary
} from '../../services/mobile-placement/shelf-layout-read.service.js';
import { TERMINAL_ROUTE_RATE_LIMIT } from '../../lib/terminal-route-rate-limit.js';

const placementDeleteQuerySchema = z.object({
  expectedUpdatedAt: z.string().datetime({ offset: true }).transform(value => new Date(value)).optional()
});

const haizenMaterialArrivalBodySchema = z.object({
  parts: z.array(z.object({ fseiban: z.string().min(1).max(100), fhincd: z.string().min(1).max(100) })).max(50_000)
});

const haizenMaterialViewQuerySchema = z.object({ scheduleSource: z.enum(GRINDING_PLANNING_BOARD_SCHEDULE_SOURCES).default('both') });

const snapFseibanTokensBodySchema = z.object({
  tokens: z.array(z.string().min(1).max(32)).min(1).max(50),
  text: z.string().max(4000).optional()
});

const registerBodySchema = z.object({
  shelfCodeRaw: z.string().min(1),
  itemBarcodeRaw: z.string().min(1),
  csvDashboardRowId: z.string().min(1).optional().nullable()
});

const EDGE_SCAN_MAX_FUTURE_MS = 5 * 60_000;
const EDGE_SCAN_MAX_AGE_MS = 8 * 24 * 60 * 60_000;

const edgeScanBodySchema = z.object({
  clientRecordId: z.string().uuid(),
  // The edge agent queues only NTP-synced scans and purges them after seven days.
  scannedAt: z.string().datetime({ offset: true }).refine((value) => {
    const age = Date.now() - Date.parse(value);
    return age > -EDGE_SCAN_MAX_FUTURE_MS && age <= EDGE_SCAN_MAX_AGE_MS;
  }, 'scannedAt is outside the accepted range'),
  orderNumber: z.string().max(32),
  branchNo: z.number().int().min(0).max(5)
});

const verifySlipMatchBodySchema = z
  .object({
    transferOrderBarcodeRaw: z.string().min(1),
    transferPartBarcodeRaw: z.string().optional(),
    transferFhinmeiBarcodeRaw: z.string().optional(),
    actualOrderBarcodeRaw: z.string().optional().default(''),
    actualFseibanRaw: z.string().optional().default(''),
    actualPartBarcodeRaw: z.string().optional(),
    actualFhinmeiBarcodeRaw: z.string().optional()
  })
  .superRefine((data, ctx) => {
    if (data.actualOrderBarcodeRaw.trim().length === 0 && data.actualFseibanRaw.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'actualOrderBarcodeRaw または actualFseibanRaw のいずれかが必要です',
        path: ['actualOrderBarcodeRaw']
      });
    }
  });

const registerOrderPlacementBodySchema = z.object({
  suggestedShelfCodes: z.array(z.string().trim().min(1)).max(5).nullish().catch(undefined),
  pickedVia: z.enum(['tile', 'scan', 'voice', 'picker']).nullish().catch(undefined),
  pickMs: z.number().int().min(0).max(2147483647).nullish().catch(undefined),
  branchNo: z.number().int().min(0).max(5).optional(),
  shelfCodeRaw: z.string().min(1),
  manufacturingOrderBarcodeRaw: z.string().min(1),
  slipKind: z.enum(['manufacturing_order', 'purchase_order']).default('manufacturing_order'),
  clientRecordId: z.string().max(64).guid().optional(),
  placedAt: z.string().datetime({ offset: true }).optional()
});

const moveOrderPlacementBranchBodySchema = z.object({
  shelfCodeRaw: z.string().min(1)
});

const orderPlacementBranchesQuerySchema = z.object({
  manufacturingOrder: z.string().min(1)
});

const partSearchSuggestQuerySchema = z.object({
  q: z.string().max(100).optional().default(''),
  /** 登録製番ボタン下段の機種名（MH/SH 行 FHINMEI 由来）で AND 絞り込み。空なら無視。 */
  machineName: z.string().max(200).optional().default('')
});

const registerMobilePlacementShelfBodySchema = z.object({
  displayLabel: z.string().trim().max(60).nullable().optional(),
  shelfCodeRaw: z.string().min(1).max(200)
});

const haizenScanBodySchema = z.object({
  manufacturingOrderBarcodeRaw: z.string().min(1),
  distributionNumber: z.number().int().min(1).max(999).optional().nullable(),
  rawBarcode: z.string().max(500).optional().nullable()
});

const haizenPresetShelfBodySchema = z.object({
  /** 構造化棚番。`null` で担当棚を解除する */
  shelfCodeRaw: z.string().min(1).max(200).nullable()
});

const haizenCurrentQuerySchema = z
  .object({
    /** @deprecated 内部名に合わせて `shelfCodeRaw` を推奨 */
    shelfCode: z.string().max(200).optional(),
    shelfCodeRaw: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(200).optional()
  })
  .transform((q) => {
    const combined = (q.shelfCodeRaw ?? q.shelfCode)?.trim();
    return {
      shelfCodeRaw: combined && combined.length > 0 ? combined : undefined,
      limit: q.limit
    };
  });

const haizenTargetDeviceParamsSchema = z.object({
  clientDeviceId: z.string().min(1)
});

const shelfLayoutZoneParamsSchema = z.object({
  macroZoneId: z.enum(['nw', 'n', 'ne', 'w', 'c', 'e', 'sw', 's', 'se'])
});

export async function registerMobilePlacementRoutes(app: FastifyInstance): Promise<void> {
  const kioskDeps = {
    requireClientDevice
  };

  await registerMobilePlacementScheduleRoute(app, kioskDeps);
  await registerMobilePlacementScheduleSeibansRoutes(app, kioskDeps);
  await registerMobileScanFrameRoutes(app);
  await registerMobileVerifyRecordRoutes(app);
  await registerOrderTrailRoutes(app);
  await registerGrindingCompletionRoutes(app);

  /**
   * 登録済み棚番候補（`MobilePlacementShelf` + 構造化メタ）
   */
  app.get('/mobile-placement/part-shelf-history', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    return { history: await listPartShelfHistory() };
  });

  app.get('/mobile-placement/registered-shelves', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    // Shelf choice must keep working even if the resource links cannot be read.
    const shelves = await listRegisteredShelvesWithFallback((error) => request.log.warn({ err: error }, 'resource shelf links unavailable'));
    return { shelves };
  });

  app.get('/mobile-placement/resource-shelves', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    const { resources } = await getResourceShelfAssignments();
    return { resources };
  });

  app.put('/mobile-placement/resource-shelves/:resourceCd', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    const { resourceCd } = z.object({ resourceCd: z.string().trim().min(1).max(20) }).parse(request.params);
    const { shelfCodes } = z.object({ shelfCodes: z.array(z.string().min(1).max(200)).max(1000) }).parse(request.body);
    return replaceResourceShelves(resourceCd, shelfCodes);
  });

  app.put('/mobile-placement/shelf-order', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    const { shelfCodes } = z.object({ shelfCodes: z.array(z.string().min(1).max(200)).max(1000) }).parse(request.body);
    return replaceShelfOrder(shelfCodes);
  });

  app.get('/mobile-placement/client-capabilities', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
    const identity = resolveCredentialIdentity(clientDevice);
    return getClientCapabilities(identity.clientDeviceId);
  });

  app.get('/mobile-placement/shelf-machines', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    const [machines, landmarks] = await Promise.all([requireShelfMachines(), listShelfLandmarks()]);
    return { machines, landmarks };
  });

  app.post('/mobile-placement/shelf-landmarks', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
    const { name } = z.object({ name: z.string() }).parse(request.body);
    return addShelfLandmark(name, resolveCredentialIdentity(clientDevice).clientDeviceId);
  });

  app.delete('/mobile-placement/shelf-landmarks/:name', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    const { name } = z.object({ name: z.string().min(1) }).parse(request.params);
    return deleteShelfLandmark(name);
  });

  app.get('/mobile-placement/machine-masters', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    return listMachineMastersForShelfLayout();
  });

  app.get('/mobile-placement/shelf-layout', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    return listShelfLayoutSummary();
  });

  app.get('/mobile-placement/shelf-layout/zones/:macroZoneId', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    const params = shelfLayoutZoneParamsSchema.parse(request.params);
    return getShelfLayoutZone(params.macroZoneId);
  });

  /**
   * Zero2W 棚番エッジ: 端末に紐づく棚番プリセットの取得
   */
  app.get('/mobile-placement/haizen-preset-shelf', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
    const identity = resolveCredentialIdentity(clientDevice);
    return getHaizenPresetShelf(identity.clientDeviceId);
  });

  /**
   * Zero2W 棚番エッジ: 棚番プリセットの更新（構造化棚形式）
   */
  app.patch('/mobile-placement/haizen-preset-shelf', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
    const body = haizenPresetShelfBodySchema.parse(request.body);
    const identity = resolveCredentialIdentity(clientDevice);
    return updateHaizenPresetShelf({
      clientDeviceId: identity.clientDeviceId,
      shelfCodeRaw: body.shelfCodeRaw
    });
  });

  /**
   * Zero2W 棚番エッジ: 製造orderスキャン受付（履歴 + 現在値 upsert）
   */
  app.post('/mobile-placement/haizen-scans', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
    const body = haizenScanBodySchema.parse(request.body);
    const identity = resolveCredentialIdentity(clientDevice);
    if (clientDevice.haizenScanMode === 'grinding_arrival') {
      return applyGrindingPlanningBoardScanArrival({ clientDevice, manufacturingOrderBarcodeRaw: body.manufacturingOrderBarcodeRaw });
    }
    const result = await applyHaizenScan({
      clientDeviceId: identity.clientDeviceId,
      manufacturingOrderBarcodeRaw: body.manufacturingOrderBarcodeRaw,
      distributionNumber: body.distributionNumber ?? undefined,
      rawBarcode: body.rawBarcode ?? undefined
    });
    return {
      eventId: result.eventId,
      resolutionStatus: result.resolutionStatus,
      current: result.current
    };
  });

  /** キオスク: Android配膳の枝ごとの現在棚と機種名。 */
  app.get('/mobile-placement/haizen-overview', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    return listHaizenOverview();
  });

  app.get('/mobile-placement/haizen-overview/unplaced-parts', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    return listHaizenUnplacedParts();
  });

  app.post('/mobile-placement/haizen-overview/sync', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    const body = z.object({ placed: z.unknown().optional(), unplaced: z.unknown().optional(), material: z.unknown().optional() }).parse(request.body);
    const material = body.material !== undefined;
    const [unplaced, overview] = await Promise.all([
      material || body.unplaced !== undefined ? listHaizenUnplacedParts() : [],
      material || body.placed !== undefined ? listHaizenOverview() : undefined
    ]);
    const lists = {
      placed: overview && body.placed !== undefined
        ? { ...bucketDiff(overview.rows, row => row.fseiban ?? '', { versions: body.placed }), truncated: overview.truncated }
        : undefined,
      unplaced: body.unplaced !== undefined ? bucketDiff(unplaced, part => part.fseiban, { versions: body.unplaced }) : undefined
    };
    if (!material || !overview) return lists;
    const parts = new Map<string, { fseiban: string; fhincd: string }>();
    for (const { fseiban, fhincd } of [...unplaced, ...overview.rows]) {
      if (fseiban && fhincd) parts.set(`${fseiban}\t${fhincd}`, { fseiban, fhincd });
    }
    try {
      const { items } = await listHaizenMaterialArrival([...parts.values()]);
      items.sort((a, b) => a.fseiban.localeCompare(b.fseiban) || a.fhincd.localeCompare(b.fhincd));
      return { ...lists, material: bucketDiff(items, item => item.fseiban, { versions: body.material }) };
    } catch (err) {
      request.log.warn({ err }, 'Haizen material arrival failed');
      return { ...lists, material: { error: true } };
    }
  });

  app.get('/mobile-placement/haizen-material-view', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
    const { scheduleSource } = haizenMaterialViewQuerySchema.parse(request.query);
    const siteKey = clientDevice.siteKey?.trim() ? resolveSiteKey(clientDevice) : null;
    return getHaizenMaterialView(siteKey, scheduleSource);
  });

  app.post('/mobile-placement/haizen-material-arrival', { bodyLimit: 8 * 1024 * 1024, config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    const body = haizenMaterialArrivalBodySchema.parse(request.body);
    return listHaizenMaterialArrival(body.parts);
  });

  /**
   * 配膳スマホ等: 棚番配膳の現在値一覧（棚でフィルタ可）
   */
  app.get('/mobile-placement/haizen-current', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    const q = haizenCurrentQuerySchema.parse(request.query);
    return listHaizenCurrentPlacements({
      shelfCodeRaw: q.shelfCodeRaw,
      limit: q.limit
    });
  });

  /**
   * Android キオスク: Zero2W 候補端末一覧
   */
  app.get('/mobile-placement/haizen-target-devices', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    return listHaizenAssignableDevices();
  });

  /**
   * Android キオスク: 対象 Zero2W の担当棚を更新
   */
  app.put(
    '/mobile-placement/haizen-target-devices/:clientDeviceId/preset-shelf',
    { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } },
    async (request) => {
      await requireClientDevice(request.headers['x-client-key']);
      const body = haizenPresetShelfBodySchema.parse(request.body);
      const params = haizenTargetDeviceParamsSchema.parse(request.params);
      return updateHaizenPresetShelfForTarget({
        clientDeviceId: params.clientDeviceId,
        shelfCodeRaw: body.shelfCodeRaw
      });
    }
  );

  /**
   * 棚マスタへ棚番を新規登録（配膳トップの `+`）。`西-北-01` 形式のみ。
   */
  app.post('/mobile-placement/shelves', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
    const body = registerMobilePlacementShelfBodySchema.parse(request.body);
    const identity = resolveCredentialIdentity(clientDevice);
    const result = await registerMobilePlacementShelf({
      clientDeviceId: identity.clientDeviceId,
      shelfCodeRaw: body.shelfCodeRaw,
      displayLabel: body.displayLabel
    });
    return { shelf: result.shelf };
  });

  app.put('/mobile-placement/shelves/:shelfCodeRaw/photo', { bodyLimit: SHELF_PHOTO_BODY_LIMIT, config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
    const { shelfCodeRaw } = z.object({ shelfCodeRaw: z.string().min(1) }).parse(request.params);
    const body = z.object({
      contentType: z.enum(['image/jpeg', 'image/webp', 'image/png']),
      dataBase64: z.string().min(1).max(SHELF_PHOTO_BASE64_MAX)
    }).parse(request.body);
    return putShelfPhoto(shelfCodeRaw, body, resolveCredentialIdentity(clientDevice).clientDeviceId);
  });

  app.get('/mobile-placement/shelves/:shelfCodeRaw/photo', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request, reply) => {
    await requireClientDevice(request.headers['x-client-key']);
    const { shelfCodeRaw } = z.object({ shelfCodeRaw: z.string().min(1) }).parse(request.params);
    const photo = await getShelfPhoto(shelfCodeRaw);
    return reply.type(photo.contentType).header('Cache-Control', 'private, max-age=31536000, immutable').send(Buffer.from(photo.bytes));
  });

  app.delete('/mobile-placement/shelves/:shelfCodeRaw', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    const { shelfCodeRaw } = z.object({ shelfCodeRaw: z.string().min(1) }).parse(request.params);
    return deleteMobilePlacementShelf(shelfCodeRaw);
  });

  app.patch('/mobile-placement/shelves/:shelfCodeRaw', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    const { shelfCodeRaw } = z.object({ shelfCodeRaw: z.string().min(1) }).parse(request.params);
    const { displayLabel } = z.object({ displayLabel: z.string().trim().max(60).nullable() }).parse(request.body);
    return updateShelfMemo(shelfCodeRaw, displayLabel);
  });

  /**
   * 部品名検索（現在棚優先・生産スケジュール補助・同義語辞書）
   */
  app.get('/mobile-placement/part-search/suggest', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    const q = partSearchSuggestQuerySchema.parse(request.query);
    return suggestPartPlacementSearch({ q: q.q, machineName: q.machineName });
  });

  /**
   * 製造orderに紐づく分配枝の現在棚一覧（`OrderPlacementBranchState`）
   */
  app.get('/mobile-placement/order-placement-branches', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    const q = orderPlacementBranchesQuerySchema.parse(request.query);
    const branches = await listOrderPlacementBranches(q.manufacturingOrder);
    return {
      branches: branches.map((b) => ({
        id: b.id,
        manufacturingOrderBarcodeRaw: b.manufacturingOrderBarcodeRaw,
        branchNo: b.branchNo,
        shelfCodeRaw: b.shelfCodeRaw,
        csvDashboardRowId: b.csvDashboardRowId,
        updatedAt: b.updatedAt.toISOString()
      }))
    };
  });

  app.get('/mobile-placement/resolve-item', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    const q = request.query as { barcode?: string };
    const barcode = typeof q.barcode === 'string' ? q.barcode : '';
    const result = await resolveItemByBarcode(barcode);
    return result;
  });

  app.post('/mobile-placement/verify-slip-match', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    const body = verifySlipMatchBodySchema.parse(request.body);
    const result = await verifySlipMatch({
      transferOrderBarcodeRaw: body.transferOrderBarcodeRaw,
      transferPartBarcodeRaw: body.transferPartBarcodeRaw?.trim() || body.transferFhinmeiBarcodeRaw?.trim() || '',
      actualOrderBarcodeRaw: body.actualOrderBarcodeRaw,
      actualFseibanRaw: body.actualFseibanRaw,
      actualPartBarcodeRaw: body.actualPartBarcodeRaw?.trim() || body.actualFhinmeiBarcodeRaw?.trim() || ''
    });
    return result;
  });

  app.post('/mobile-placement/snap-fseiban-tokens', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    const body = snapFseibanTokensBodySchema.parse(request.body);
    const ocrText = body.text ?? '';
    const manufacturingOrder10 = extractManufacturingOrder10(ocrText);
    const fseibanRaw = body.tokens[0];
    let snap: FseibanSnapResult = { match: 'none', fseiban: null, candidates: [] };
    try {
      snap = snapFseiban(body.tokens, await getKnownFseibans());
    } catch {
      request.log.warn({ route: 'snap-fseiban-tokens' }, 'FSEIBAN lookup unavailable; using OCR result');
    }
    return {
      engine: 'device',
      ocrText,
      ocrPreviewSafe: buildActualSlipOcrPreviewSafe(manufacturingOrder10 ?? '', fseibanRaw),
      manufacturingOrder10,
      fseibanRaw,
      fseibanMatch: snap.match,
      fseibanCandidates: snap.candidates,
      fseiban: snap.fseiban ?? fseibanRaw
    };
  });

  app.post('/mobile-placement/edge-scans', {
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } }
  }, async (request) => {
    const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
    const body = edgeScanBodySchema.parse(request.body);
    const { clientDeviceId } = resolveCredentialIdentity(clientDevice);
    // The current shelf-scanner agent posts here, so the grinding mode must branch here as well as on haizen-scans.
    if (clientDevice.haizenEdgeEnabled && clientDevice.haizenScanMode === 'grinding_arrival') {
      return applyGrindingPlanningBoardScanArrival({
        clientDevice, manufacturingOrderBarcodeRaw: body.orderNumber,
        edgeRecord: { clientDeviceId, clientRecordId: body.clientRecordId, scannedAt: body.scannedAt }
      });
    }
    return registerEdgeScan({ ...body, clientDeviceId });
  });

  app.post('/mobile-placement/register-order-placement', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
    const body = registerOrderPlacementBodySchema.parse(request.body);
    const identity = resolveCredentialIdentity(clientDevice);
    const result = await registerOrderPlacement({
      suggestedShelfCodes: body.suggestedShelfCodes,
      pickedVia: body.pickedVia,
      pickMs: body.pickMs,
      clientDeviceId: identity.clientDeviceId,
      shelfCodeRaw: body.shelfCodeRaw,
      manufacturingOrderBarcodeRaw: body.manufacturingOrderBarcodeRaw,
      slipKind: body.slipKind,
      clientRecordId: body.clientRecordId,
      placedAt: body.placedAt,
      branchNo: body.branchNo
    });
    return {
      event: {
        id: result.event.id,
        clientDeviceId: result.event.clientDeviceId,
        shelfCodeRaw: result.event.shelfCodeRaw,
        manufacturingOrderBarcodeRaw: result.event.manufacturingOrderBarcodeRaw,
        csvDashboardRowId: result.event.csvDashboardRowId,
        branchNo: result.event.branchNo,
        actionType: result.event.actionType,
        placedAt: result.event.placedAt
      },
      branchState: {
        id: result.branchState.id,
        branchNo: result.branchState.branchNo,
        shelfCodeRaw: result.branchState.shelfCodeRaw
      },
      resolvedRowId: result.resolvedRowId,
      action: result.action
    };
  });

  app.delete(
    '/mobile-placement/order-placement-branches/:id',
    { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } },
    async (request) => {
      await requireClientDevice(request.headers['x-client-key']);
      const params = request.params as { id?: string };
      const branchStateId = typeof params.id === 'string' ? params.id.trim() : '';
      if (branchStateId.length === 0) throw new ApiError(400, '分配枝IDが必要です');
      const { expectedUpdatedAt } = placementDeleteQuerySchema.parse(request.query);
      return { deleted: await deleteOrderPlacementBranch(branchStateId, expectedUpdatedAt) };
    }
  );

  app.delete(
    '/mobile-placement/haizen-current/:id',
    { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } },
    async (request) => {
      await requireClientDevice(request.headers['x-client-key']);
      const params = request.params as { id?: string };
      const id = typeof params.id === 'string' ? params.id.trim() : '';
      if (id.length === 0) throw new ApiError(400, '配膳記録IDが必要です');
      const { expectedUpdatedAt } = placementDeleteQuerySchema.parse(request.query);
      return { deleted: await deleteHaizenCurrentPlacement(id, expectedUpdatedAt) };
    }
  );

  /** 既存分配枝の棚更新（移動） */
  app.patch(
    '/mobile-placement/order-placement-branches/:id/move',
    { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } },
    async (request) => {
      const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
      const params = request.params as { id?: string };
      const branchStateId = typeof params.id === 'string' ? params.id : '';
      if (branchStateId.length === 0) {
        throw new ApiError(400, '分配枝IDが必要です');
      }
      const body = moveOrderPlacementBranchBodySchema.parse(request.body);
      const identity = resolveCredentialIdentity(clientDevice);
      const result = await moveOrderPlacementBranch({
        clientDeviceId: identity.clientDeviceId,
        branchStateId,
        shelfCodeRaw: body.shelfCodeRaw
      });
      return {
        event: {
          id: result.event.id,
          clientDeviceId: result.event.clientDeviceId,
          shelfCodeRaw: result.event.shelfCodeRaw,
          manufacturingOrderBarcodeRaw: result.event.manufacturingOrderBarcodeRaw,
          csvDashboardRowId: result.event.csvDashboardRowId,
          branchNo: result.event.branchNo,
          actionType: result.event.actionType,
          placedAt: result.event.placedAt
        },
        branchState: {
          id: result.branchState.id,
          branchNo: result.branchState.branchNo,
          shelfCodeRaw: result.branchState.shelfCodeRaw,
          updatedAt: result.branchState.updatedAt.toISOString()
        }
      };
    }
  );

  app.post('/mobile-placement/register', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
    const body = registerBodySchema.parse(request.body);
    const identity = resolveCredentialIdentity(clientDevice);
    const result = await registerPlacement({
      clientDeviceId: identity.clientDeviceId,
      shelfCodeRaw: body.shelfCodeRaw,
      itemBarcodeRaw: body.itemBarcodeRaw,
      csvDashboardRowId: body.csvDashboardRowId ?? undefined
    });
    return {
      event: {
        id: result.event.id,
        clientDeviceId: result.event.clientDeviceId,
        shelfCodeRaw: result.event.shelfCodeRaw,
        itemBarcodeRaw: result.event.itemBarcodeRaw,
        itemId: result.event.itemId,
        csvDashboardRowId: result.event.csvDashboardRowId,
        previousStorageLocation: result.event.previousStorageLocation,
        newStorageLocation: result.event.newStorageLocation,
        placedAt: result.event.placedAt
      },
      item: result.item,
      resolveMatchKind: result.resolveMatchKind
    };
  });
}
