import {
  combineStocktakeSlipMatch,
  extractManufacturingOrder10,
  normalizePurchaseFhinCdForMatching,
  normalizePurchaseFhinCdForScheduleLookup,
  normalizeSlipToken,
  stocktakeHasPart,
  stocktakePartKey,
  stocktakePartMatchKey,
  stocktakeSamePartTargets,
  type StocktakePart,
  type StocktakeSlipPart,
  type StocktakeSlipKind,
  type StocktakeTargetDto
} from '@raspi-system/slip-match-core';

import { Prisma } from '@prisma/client';

import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { findHaizenStocktakePart } from '../mobile-placement/haizen-overview.service.js';
import { resolveScheduleRowByProductNo } from '../mobile-placement/mobile-placement-order-lookup.js';
import { decodeShelfPhoto } from '../mobile-placement/mobile-placement-shelf-photo.service.js';
import { escapeForIlike } from '../mobile-placement/part-search/part-search-normalize.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../production-schedule/constants.js';
import { resolveMachineNameForSeiban } from '../production-schedule/production-schedule-lookup.service.js';
import { buildMaxProductNoWinnerCondition } from '../production-schedule/row-resolver/index.js';
import { resolveSeibanMachineDisplayNamesBatched } from '../production-schedule/seiban-machine-display-names.service.js';
import { isMissingSeibanMachineName } from '../production-schedule/seiban-machine-name-state.js';
import { fetchSeibanProgressRows } from '../production-schedule/seiban-progress.service.js';
import { findPurchaseOrderLookupRows } from '../purchase-order-lookup/purchase-order-lookup-query.service.js';

export const targetOrder = [{ listed: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] satisfies Prisma.StocktakeTargetOrderByWithRelationInput[];
const photoMetadata = { select: { slot: true, updatedAt: true }, orderBy: { slot: 'asc' } } satisfies Prisma.StocktakeTarget$photosArgs;
type TargetWithPhotos = Prisma.StocktakeTargetGetPayload<{ include: { photos: typeof photoMetadata } }>;

function toTargetDto(target: TargetWithPhotos, shelfName: string | null): StocktakeTargetDto {
  return {
    id: target.id,
    machineName: target.machineName,
    fseiban: target.fseiban,
    partName: target.partName,
    quantity: target.quantity,
    countedQuantity: target.countedQuantity,
    listed: target.listed,
    fhincd: target.fhincd,
    sortOrder: target.sortOrder,
    shelfCodeRaw: target.shelfCodeRaw,
    shelfName,
    shelfLinkedAt: target.shelfLinkedAt?.toISOString() ?? null,
    transferOrderBarcodeRaw: target.transferOrderBarcodeRaw,
    actualSlipRaw: target.actualSlipRaw,
    transferSlipMatch: target.transferSlipMatch,
    actualSlipMatch: target.actualSlipMatch,
    slipMatch: combineStocktakeSlipMatch(target),
    slipLinkedAt: target.slipLinkedAt?.toISOString() ?? null,
    photos: target.photos.map(photo => ({ slot: photo.slot, updatedAt: photo.updatedAt.toISOString() })),
    updatedAt: target.updatedAt.toISOString()
  };
}

async function updatedTarget(target: TargetWithPhotos) {
  const [result] = await getShelfNames([target]);
  return result;
}

async function getShelfNames(targets: TargetWithPhotos[]) {
  const codes = [...new Set(targets.flatMap(target => target.shelfCodeRaw ? [target.shelfCodeRaw] : []))];
  const shelves = codes.length ? await prisma.mobilePlacementShelf.findMany({
    where: { shelfCodeRaw: { in: codes } },
    select: { shelfCodeRaw: true, displayLabel: true }
  }) : [];
  const names = new Map(shelves.map(shelf => [shelf.shelfCodeRaw, shelf.displayLabel || shelf.shelfCodeRaw]));
  return targets.map(target => toTargetDto(target, names.get(target.shelfCodeRaw ?? '') ?? target.shelfCodeRaw));
}

export async function listStocktakeTargets() {
  const targets = await prisma.stocktakeTarget.findMany({ orderBy: targetOrder, include: { photos: photoMetadata } });
  return getShelfNames(targets);
}

export function listStocktakeTargetKeys() {
  return prisma.stocktakeTarget.findMany({
    orderBy: targetOrder,
    select: { id: true, fseiban: true, fhincd: true, shelfCodeRaw: true }
  });
}

export async function deleteStocktakeTarget(targetId: string, ifBlank = false) {
  if (ifBlank) {
    return prisma.$transaction(async tx => {
      // 写真の保存も対象行を更新する。行ロックを取った後の DELETE で最新の写真を確認する。
      await tx.$queryRaw`SELECT "id" FROM "StocktakeTarget" WHERE "id" = ${targetId} FOR UPDATE`;
      const { count } = await tx.stocktakeTarget.deleteMany({
        where: {
          id: targetId, listed: false, countedQuantity: null,
          transferOrderBarcodeRaw: null, actualSlipRaw: null, photos: { none: {} }
        }
      });
      if (count) return;
      // 取り込んだ対象は記録を残し、棚のひもづけだけを外す。
      const unlinked = await tx.stocktakeTarget.updateMany({
        where: {
          id: targetId, listed: true, countedQuantity: null,
          transferOrderBarcodeRaw: null, actualSlipRaw: null, photos: { none: {} }
        },
        data: { shelfCodeRaw: null, shelfLinkedAt: null }
      });
      if (unlinked.count) return;
      const target = await tx.stocktakeTarget.findUnique({ where: { id: targetId }, select: { id: true } });
      if (!target) throw new ApiError(404, '記録が見つかりません');
      throw new ApiError(409, '入力済みの記録は外せません');
    }, { isolationLevel: 'ReadCommitted' });
  }
  const { count } = await prisma.stocktakeTarget.deleteMany({ where: { id: targetId } });
  if (!count) throw new ApiError(404, '記録が見つかりません');
}

async function requireStocktakeShelf(shelfCodeRaw: string) {
  const shelf = await prisma.mobilePlacementShelf.findUnique({
    where: { shelfCodeRaw }, select: { displayLabel: true }
  });
  if (!shelf) throw new ApiError(404, '棚が見つかりません');
  return shelf.displayLabel || shelfCodeRaw;
}

export async function setStocktakeShelf(targetId: string, shelfCodeRaw: string | null, clientDeviceId: string) {
  const shelfName = shelfCodeRaw ? await requireStocktakeShelf(shelfCodeRaw) : shelfCodeRaw;
  const data = { shelfCodeRaw, shelfLinkedAt: shelfCodeRaw ? new Date() : null, updatedByClientDeviceId: clientDeviceId };
  const current = shelfCodeRaw ? await prisma.stocktakeTarget.findUniqueOrThrow({
    where: { id: targetId }, select: { fseiban: true, fhincd: true }
  }) : null;
  if (!current || !stocktakeHasPart(current)) {
    const target = await prisma.stocktakeTarget.update({ where: { id: targetId }, data, include: { photos: photoMetadata } });
    return toTargetDto(target, shelfName);
  }
  const target = await prisma.$transaction(async tx => {
    await lockStocktakeParts(tx, [current]);
    const merged = await mergeSamePartRows(tx, targetId, current, shelfCodeRaw);
    return tx.stocktakeTarget.update({ where: { id: targetId }, data: { ...data, ...merged }, include: { photos: photoMetadata } });
  }, { isolationLevel: 'ReadCommitted' });
  return toTargetDto(target, shelfName);
}

export async function putStocktakePhoto(targetId: string, slot: number, input: { contentType: string; dataBase64: string }, clientDeviceId: string) {
  const bytes = decodeShelfPhoto(input);
  const data = { contentType: input.contentType, bytes, byteSize: bytes.length };
  return prisma.$transaction(async tx => {
    // 写真は別テーブルなので、一覧消去が空の記録と判定してから保存が割り込まないようにする。
    await lockStocktakeListShared(tx);
    const target = await tx.stocktakeTarget.update({
      where: { id: targetId }, data: { updatedByClientDeviceId: clientDeviceId }
    });
    const photo = await tx.stocktakeTargetPhoto.upsert({
      where: { targetId_slot: { targetId, slot } },
      create: { targetId, slot, ...data }, update: data,
      select: { updatedAt: true }
    });
    return { updatedAt: target.updatedAt.toISOString(), photo: { slot, updatedAt: photo.updatedAt.toISOString() } };
  });
}

export async function getStocktakePhoto(targetId: string, slot: number) {
  const photo = await prisma.stocktakeTargetPhoto.findUnique({ where: { targetId_slot: { targetId, slot } } });
  if (!photo) throw new ApiError(404, '写真がありません');
  return photo;
}

type PartPair = Pick<StocktakePart, 'fseiban' | 'fhincd'>;
type Slip = { kind: StocktakeSlipKind; raw: string };
type SlipPair = PartPair & { purchase?: true };
const matchToken = (value: string) => normalizeSlipToken(value).toUpperCase();

async function resolveSlipPairs(raw: string, kind: StocktakeSlipKind): Promise<SlipPair[]> {
  if (kind === 'transfer') {
    const row = await resolveScheduleRowByProductNo(raw);
    return row ? [row] : [];
  }

  const value = normalizeSlipToken(raw);
  const pairs: SlipPair[] = [];
  // 現品票の「製番-品番」。品番にもハイフンを含むため、登録済みの組で区切りを確定する。
  for (const separator of value.matchAll(/-/g)) {
    const fseiban = normalizeSlipToken(value.slice(0, separator.index));
    const fhincd = normalizeSlipToken(value.slice(separator.index + 1));
    if (fseiban && fhincd) pairs.push({ fseiban, fhincd });
  }

  const order = extractManufacturingOrder10(value) ?? (/^\d+$/.test(value) ? value : null);
  if (!order) return pairs;
  const row = await resolveScheduleRowByProductNo(order);
  if (row) return [...pairs, row];
  if (order.length !== 10) return pairs;

  const purchaseRows = await findPurchaseOrderLookupRows(order);
  // 購買票の照合では数値枝番を除く。日程の検索には枝番付きの品番を使う。
  return pairs.concat(purchaseRows.map(row => ({
    fseiban: row.seiban,
    fhincd: normalizePurchaseFhinCdForScheduleLookup(row.purchasePartCodeRaw),
    purchase: true
  })));
}

function matchesSlip(target: Pick<StocktakeTargetDto, 'fseiban' | 'fhincd'>, pairs: SlipPair[]): boolean | null {
  if (!stocktakeHasPart(target) || !pairs.length) return null;
  return pairs.some(pair => {
    if (matchToken(pair.fseiban) !== matchToken(target.fseiban)) return false;
    return pair.purchase
      ? matchToken(normalizePurchaseFhinCdForMatching(pair.fhincd)) === matchToken(normalizePurchaseFhinCdForMatching(target.fhincd))
      : matchToken(pair.fhincd) === matchToken(target.fhincd);
  });
}

const scheduleSeiban = Prisma.sql`TRIM(r."rowData"->>'FSEIBAN')`;
const schedulePartCode = Prisma.sql`TRIM(r."rowData"->>'FHINCD')`;
const schedulePartName = Prisma.sql`TRIM(r."rowData"->>'FHINMEI')`;
type SchedulePart = Omit<StocktakePart, 'machineName'>;

async function findScheduleParts(condition: Prisma.Sql, limit?: number, candidates?: Prisma.Sql) {
  return prisma.$queryRaw<SchedulePart[]>`
    ${candidates ? Prisma.sql`WITH candidates AS MATERIALIZED (${candidates})` : Prisma.empty}
    SELECT DISTINCT ON (UPPER(${scheduleSeiban}), UPPER(${schedulePartCode}))
      ${scheduleSeiban} AS "fseiban", ${schedulePartCode} AS "fhincd", ${schedulePartName} AS "partName"
    FROM ${candidates ? Prisma.sql`candidates` : Prisma.sql`"CsvDashboardRow"`} r
    WHERE r."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
      AND ${buildMaxProductNoWinnerCondition('r')}
      AND ${scheduleSeiban} <> '' AND ${schedulePartCode} <> ''
      AND (${condition})
    ORDER BY UPPER(${scheduleSeiban}), UPPER(${schedulePartCode}), r."occurredAt" DESC, r."id"
    LIMIT ${limit ?? null}
  `;
}

/** Narrows to the wanted pairs before the winner check; a row IN list ran it on every schedule row (61s for 500 pairs on the Pi 5). */
function findSchedulePairs(pairs: PartPair[], limit: number) {
  const wanted = [...new Map(pairs.map(pair => {
    const key = [pair.fseiban.toUpperCase(), pair.fhincd.toUpperCase()] as const;
    return [key.join('\0'), key];
  })).values()];
  return findScheduleParts(Prisma.sql`TRUE`, limit, Prisma.sql`
    SELECT r.* FROM "CsvDashboardRow" r
    JOIN unnest(${wanted.map(([fseiban]) => fseiban)}::text[], ${wanted.map(([, fhincd]) => fhincd)}::text[]) AS w(fseiban, fhincd)
      ON UPPER(${scheduleSeiban}) = w.fseiban AND UPPER(${schedulePartCode}) = w.fhincd
    WHERE r."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
  `);
}

export function stocktakeMachineName(name: string | null | undefined) {
  return isMissingSeibanMachineName(name) ? null : name?.trim() || null;
}

export async function findStocktakeSchedulePairs(pairs: PartPair[]) {
  const found: SchedulePart[] = [];
  for (let start = 0; start < pairs.length; start += 500) {
    const chunk = pairs.slice(start, start + 500);
    found.push(...await findSchedulePairs(chunk, chunk.length));
  }
  return found;
}

function toPart(row: SchedulePart, machineName: string | null): StocktakePart {
  return {
    fseiban: row.fseiban.toUpperCase(), fhincd: row.fhincd.toUpperCase(),
    partName: row.partName || null, machineName
  };
}

const decidedPartSelect = { fseiban: true, fhincd: true, partName: true, machineName: true } as const;

function toDecidedPart(target: { fseiban: string | null; fhincd: string | null; partName: string | null; machineName: string | null }) {
  return target.fseiban && target.fhincd ? toPart({ fseiban: target.fseiban, fhincd: target.fhincd, partName: target.partName ?? '' }, target.machineName) : null;
}

/** Schedule parts first, then imported decided parts, one per part pair. */
function mergeStocktakeParts(rows: SchedulePart[], machines: Map<string, string | null>, imported: Parameters<typeof toDecidedPart>[0][]) {
  const found = new Map<string | null, StocktakePart>();
  for (const part of [...rows.map(row => toPart(row, machines.get(row.fseiban) ?? null)), ...imported.map(toDecidedPart)]) {
    if (part && !found.has(stocktakePartKey(part))) found.set(stocktakePartKey(part), part);
  }
  return [...found.values()];
}

export async function listStocktakeParts() {
  const rows = await findScheduleParts(Prisma.sql`TRUE`);
  // Machine names only: the progress aggregation is too heavy for every seiban in the schedule.
  const { machineNames } = await resolveSeibanMachineDisplayNamesBatched([...new Set(rows.map(row => row.fseiban))]);
  const machines = new Map(Object.entries(machineNames).map(([fseiban, name]) => [fseiban, stocktakeMachineName(name)]));
  const imported = await prisma.stocktakeTarget.findMany({
    where: { fseiban: { not: null }, fhincd: { not: null } }, select: decidedPartSelect, orderBy: targetOrder
  });
  return mergeStocktakeParts(rows, machines, imported);
}

export async function searchStocktakeParts(q: string) {
  const pattern = '%' + escapeForIlike(q) + '%';
  const rows = await findScheduleParts(Prisma.sql`
    ${scheduleSeiban} ILIKE ${pattern} OR ${schedulePartCode} ILIKE ${pattern} OR ${schedulePartName} ILIKE ${pattern}
  `, 30);
  const machines = new Map((await fetchSeibanProgressRows(rows.map(row => row.fseiban)))
    .map(row => [row.fseiban, row.machineName?.trim() || null]));
  const imported = await prisma.stocktakeTarget.findMany({
    where: {
      fseiban: { not: null }, fhincd: { not: null },
      OR: [{ fseiban: { contains: q, mode: 'insensitive' } }, { fhincd: { contains: q, mode: 'insensitive' } }, { partName: { contains: q, mode: 'insensitive' } }]
    },
    select: decidedPartSelect, orderBy: targetOrder, take: 60
  });
  return mergeStocktakeParts(rows, machines, imported).slice(0, 30);
}

function partNotFound() {
  return new ApiError(404, '生産日程に見つかりません');
}

function partPairWhere(pair: PartPair) {
  return {
    fseiban: { equals: pair.fseiban.toUpperCase(), mode: 'insensitive' },
    fhincd: { equals: pair.fhincd.toUpperCase(), mode: 'insensitive' }
  } as const;
}

async function findSchedulePart(pair: PartPair) {
  const [row] = await findSchedulePairs([pair], 1);
  if (row) return toPart(row, await resolveMachineNameForSeiban(row.fseiban));
  // 生産日程に無くても、取り込み済みで部品の決まった記録があればその値を使う
  const imported = await prisma.stocktakeTarget.findFirst({
    where: partPairWhere(pair),
    select: decidedPartSelect, orderBy: targetOrder
  });
  return imported && toDecidedPart(imported);
}

async function requireSchedulePart(pair: PartPair) {
  const part = await findSchedulePart(pair);
  if (!part) throw partNotFound();
  return part;
}

async function stocktakeSlipData(target: Pick<StocktakeTargetDto, 'fseiban' | 'fhincd'>, { kind, raw }: Slip) {
  const match = stocktakeHasPart(target) ? matchesSlip(target, await resolveSlipPairs(raw, kind)) : null;
  return kind === 'transfer'
    ? { transferOrderBarcodeRaw: raw, transferSlipMatch: match, slipLinkedAt: new Date() }
    : { actualSlipRaw: raw, actualSlipMatch: match, slipLinkedAt: new Date() };
}

// 取り込み済みの同じ部品があれば、その一覧の値と並び順を引き継いで隣に並べる
async function listFieldsForPart(part: PartPair, db: Pick<Prisma.TransactionClient, 'stocktakeTarget'>) {
  const rows = await db.stocktakeTarget.findMany({
    where: { listed: true, fseiban: partPairWhere(part).fseiban },
    select: { fseiban: true, fhincd: true, machineName: true, partName: true, quantity: true, sortOrder: true }, orderBy: targetOrder
  });
  const listed = findMatchingStocktakeTarget(rows, part);
  if (!listed) return { listed: false };
  const { machineName, partName, quantity, sortOrder } = listed;
  return { machineName, partName, quantity, sortOrder, listed: true };
}

export const stocktakeListLock = 'stocktake-list';
const PART_LOCK_SLOTS = 1024;

async function lockStocktakeListShared(tx: Prisma.TransactionClient) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext(${stocktakeListLock}))`;
}

// 一覧の印を引き継ぐ途中の消去を防ぐ。登録・取り込みとも一覧の共有鍵、部品の鍵の順で取る。
export async function lockStocktakeParts(tx: Prisma.TransactionClient, parts: readonly PartPair[]) {
  await lockStocktakeListShared(tx);
  const keys = parts.map(part => JSON.stringify(stocktakePartMatchKey(part)));
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('stocktake-target'), slot)
    FROM (SELECT DISTINCT (hashtextextended(k, 0) & ${PART_LOCK_SLOTS - 1})::int AS slot
      FROM unnest(${keys}::text[]) AS k ORDER BY slot) AS part_locks`;
}

export function findMatchingStocktakeTarget<T extends Pick<StocktakeTargetDto, 'fseiban' | 'fhincd'>>(targets: T[], part: PartPair) {
  return stocktakeSamePartTargets(targets, part)[0];
}

const duplicatePartError = () => new ApiError(409, '同じ棚にこの部品の記録があります。どちらかを消してください');

// 同じ部品・同じ棚(棚なしを含む)の空の行を、この記録に合流させる。入力ありの行が同じ棚にあれば 409。
// 部品ロックを取ったトランザクションの中で呼ぶ。合流した行があれば、その一覧の値を返す。
async function mergeSamePartRows(tx: Prisma.TransactionClient, targetId: string, part: PartPair, shelfCodeRaw: string | null) {
  const rows = await tx.stocktakeTarget.findMany({
    where: { fseiban: partPairWhere(part).fseiban }, orderBy: targetOrder, include: { photos: { select: { slot: true } } }
  });
  const key = stocktakePartMatchKey(part);
  const others = rows.filter(row => row.id !== targetId && (row.shelfCodeRaw === null || row.shelfCodeRaw === shelfCodeRaw)
    && stocktakePartMatchKey(row) === key);
  const isBlank = (row: (typeof rows)[number]) => row.countedQuantity === null && row.transferOrderBarcodeRaw === null
    && row.actualSlipRaw === null && !row.photos.length;
  if (shelfCodeRaw !== null && others.some(row => row.shelfCodeRaw === shelfCodeRaw && !isBlank(row))) throw duplicatePartError();
  const blanks = others.filter(isBlank);
  if (!blanks.length) return null;
  const fields = await listFieldsForPart(part, tx);
  for (const { id } of blanks) {
    // 写真の保存は部品ロックを取らないので、行ロックの後の DELETE で最新の写真を確認する。
    await tx.$queryRaw`SELECT "id" FROM "StocktakeTarget" WHERE "id" = ${id} FOR UPDATE`;
    const { count } = await tx.stocktakeTarget.deleteMany({
      where: { id, countedQuantity: null, transferOrderBarcodeRaw: null, actualSlipRaw: null, photos: { none: {} } }
    });
    if (!count) throw duplicatePartError();
  }
  return fields;
}

async function newStocktakeTargetData(scheduled: (StocktakePart & { quantity?: number | null }) | null, slip: Slip | undefined, clientDeviceId: string) {
  const part = scheduled ?? { fseiban: null, fhincd: null };
  return {
    sortOrder: 1_000_000, ...part, ...(slip ? await stocktakeSlipData(part, slip) : {}),
    updatedByClientDeviceId: clientDeviceId
  };
}

export async function createStocktakeTarget(pair: PartPair | null, slip: Slip | undefined, clientDeviceId: string, shelfCodeRaw?: string) {
  if (pair && shelfCodeRaw !== undefined) {
    const shelfName = await requireStocktakeShelf(shelfCodeRaw);
    const { fseiban } = partPairWhere(pair);
    const lookup = {
      where: { fseiban, shelfCodeRaw }, orderBy: targetOrder, include: { photos: photoMetadata }
    };
    const existing = findMatchingStocktakeTarget(await prisma.stocktakeTarget.findMany(lookup), pair);
    if (existing) return { target: toTargetDto(existing, shelfName), created: false };

    const part = await findSchedulePart(pair) ?? await findHaizenStocktakePart(shelfCodeRaw, pair);
    const data = part && await newStocktakeTargetData(part, slip, clientDeviceId);
    // 棚なしの行は別の棚からも選ばれるため、部品単位で直列化する。
    return prisma.$transaction(async tx => {
      await lockStocktakeParts(tx, [pair]);
      const existing = findMatchingStocktakeTarget(await tx.stocktakeTarget.findMany(lookup), pair);
      if (existing) return { target: toTargetDto(existing, shelfName), created: false };
      const unlinked = findMatchingStocktakeTarget(await tx.stocktakeTarget.findMany({
        where: { fseiban, shelfCodeRaw: null }, orderBy: targetOrder, select: { id: true, fseiban: true, fhincd: true }
      }), pair);
      if (unlinked) {
        const { count } = await tx.stocktakeTarget.updateMany({
          where: { id: unlinked.id, fseiban: unlinked.fseiban, fhincd: unlinked.fhincd, shelfCodeRaw: null },
          data: { shelfCodeRaw, shelfLinkedAt: new Date(), updatedByClientDeviceId: clientDeviceId }
        });
        if (count) {
          const target = await tx.stocktakeTarget.findUniqueOrThrow({ where: { id: unlinked.id }, include: { photos: photoMetadata } });
          return { target: toTargetDto(target, shelfName), created: false };
        }
      }
      if (!part || !data) throw partNotFound();
      const target = await tx.stocktakeTarget.create({
        data: { ...data, ...await listFieldsForPart(part, tx), listed: false, shelfCodeRaw, shelfLinkedAt: new Date() },
        include: { photos: photoMetadata }
      });
      return { target: toTargetDto(target, shelfName), created: true };
    }, { isolationLevel: 'ReadCommitted' });
  }

  const part = pair ? await requireSchedulePart(pair) : null;
  const data = await newStocktakeTargetData(part, slip, clientDeviceId);
  const include = { photos: photoMetadata };
  const target = part ? await prisma.$transaction(async tx => {
    await lockStocktakeParts(tx, [part]);
    return tx.stocktakeTarget.create({ data: { ...data, ...await listFieldsForPart(part, tx) }, include });
  }, { isolationLevel: 'ReadCommitted' }) : await prisma.stocktakeTarget.create({ data, include });
  return { target: toTargetDto(target, null), created: true };
}

export async function setStocktakeCount(targetId: string, countedQuantity: number | null, clientDeviceId: string) {
  return updatedTarget(await prisma.stocktakeTarget.update({
    where: { id: targetId }, data: { countedQuantity, updatedByClientDeviceId: clientDeviceId },
    include: { photos: photoMetadata }
  }));
}

export async function setStocktakePart(targetId: string, pair: PartPair, clientDeviceId: string) {
  const { transferOrderBarcodeRaw, actualSlipRaw } = await prisma.stocktakeTarget.findUniqueOrThrow({
    where: { id: targetId }, select: { transferOrderBarcodeRaw: true, actualSlipRaw: true }
  });
  const part = await requireSchedulePart(pair);
  const [transferSlipMatch, actualSlipMatch] = await Promise.all([
    transferOrderBarcodeRaw ? resolveSlipPairs(transferOrderBarcodeRaw, 'transfer').then(pairs => matchesSlip(part, pairs)) : null,
    actualSlipRaw ? resolveSlipPairs(actualSlipRaw, 'actual').then(pairs => matchesSlip(part, pairs)) : null
  ]);
  const updated = await prisma.$transaction(async tx => {
    await lockStocktakeParts(tx, [part]);
    const { shelfCodeRaw } = await tx.stocktakeTarget.findUniqueOrThrow({ where: { id: targetId }, select: { shelfCodeRaw: true } });
    const fields = await mergeSamePartRows(tx, targetId, part, shelfCodeRaw) ?? await listFieldsForPart(part, tx);
    const { count } = await tx.stocktakeTarget.updateMany({
      where: { id: targetId, fseiban: null, fhincd: null, transferOrderBarcodeRaw, actualSlipRaw },
      data: { ...part, ...fields, transferSlipMatch, actualSlipMatch, updatedByClientDeviceId: clientDeviceId }
    });
    if (!count) throw new ApiError(409, '部品か票が更新されました。もう一度お試しください');
    return tx.stocktakeTarget.findUniqueOrThrow({ where: { id: targetId }, include: { photos: photoMetadata } });
  }, { isolationLevel: 'ReadCommitted' });
  return updatedTarget(updated);
}

export async function setStocktakeSlip(targetId: string, kind: StocktakeSlipKind, raw: string, clientDeviceId: string, onlyIfEmpty = false) {
  const target = await prisma.stocktakeTarget.findUniqueOrThrow({
    where: { id: targetId }, select: { fseiban: true, fhincd: true }
  });
  const field = kind === 'transfer' ? 'transferOrderBarcodeRaw' : 'actualSlipRaw';
  const { count } = await prisma.stocktakeTarget.updateMany({
    where: { id: targetId, fseiban: target.fseiban, fhincd: target.fhincd, ...(onlyIfEmpty ? { [field]: null } : {}) },
    data: { ...await stocktakeSlipData(target, { kind, raw }), updatedByClientDeviceId: clientDeviceId }
  });
  const updated = await prisma.stocktakeTarget.findUniqueOrThrow({ where: { id: targetId }, include: { photos: photoMetadata } });
  if (!count && !(onlyIfEmpty && updated[field])) {
    throw new ApiError(409, '部品が更新されました。もう一度お試しください');
  }
  return updatedTarget(updated);
}

export async function findStocktakePartBySlip(raw: string, kind?: StocktakeSlipKind): Promise<StocktakeSlipPart> {
  const kinds: StocktakeSlipKind[] = kind ? [kind] : ['transfer', 'actual'];
  const lookups = await Promise.all(kinds.map(async slipKind => ({ kind: slipKind, pairs: await resolveSlipPairs(raw, slipKind) })));
  const pairs = lookups.flatMap(lookup => lookup.pairs);
  const seibans = [...new Set(pairs.map(pair => matchToken(pair.fseiban)).filter(Boolean))];
  const candidates = seibans.length ? await prisma.stocktakeTarget.findMany({
    where: { fseiban: { in: seibans, mode: 'insensitive' } },
    select: { id: true, fseiban: true, fhincd: true, partName: true, machineName: true },
    orderBy: targetOrder
  }) : [];
  const matches = candidates.filter(candidate => lookups.some(lookup => matchesSlip(candidate, lookup.pairs)));
  if (new Set(matches.map(stocktakePartMatchKey)).size > 1) throw new ApiError(409, '部品を1つに絞れません');
  const match = matches[0];
  if (match && stocktakeHasPart(match)) {
    const part = toPart(match, match.machineName);
    const matchingKinds = lookups.filter(lookup => matchesSlip(part, lookup.pairs));
    return { part, kind: matchingKinds.length === 1 ? matchingKinds[0].kind : null, targetIds: matches.map(target => target.id) };
  }

  const schedule = pairs.length ? await findSchedulePairs(pairs, 2) : [];
  if (!schedule.length) throw partNotFound();
  if (schedule.length > 1) throw new ApiError(409, '部品を1つに絞れません');
  const row = schedule[0];
  const matchingKinds = lookups.filter(lookup => lookup.pairs.some(pair => stocktakePartKey(pair) === stocktakePartKey(row)));
  return {
    part: toPart(row, await resolveMachineNameForSeiban(row.fseiban)),
    kind: matchingKinds.length === 1 ? matchingKinds[0].kind : null,
    targetIds: []
  };
}
