import {
  combineStocktakeSlipMatch,
  extractManufacturingOrder10,
  normalizePurchaseFhinCdForScheduleLookup,
  normalizeSlipToken,
  type StocktakeSlipKind,
  type StocktakeTargetDto
} from '@raspi-system/slip-match-core';

import type { Prisma } from '@prisma/client';

import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { resolveScheduleRowByProductNo } from '../mobile-placement/mobile-placement-order-lookup.js';
import { decodeShelfPhoto } from '../mobile-placement/mobile-placement-shelf-photo.service.js';
import { findPurchaseOrderLookupRows } from '../purchase-order-lookup/purchase-order-lookup-query.service.js';

const targetOrder = [{ sortOrder: 'asc' }, { fseiban: 'asc' }, { fhincd: 'asc' }] satisfies Prisma.StocktakeTargetOrderByWithRelationInput[];
const photoMetadata = { select: { slot: true, updatedAt: true }, orderBy: { slot: 'asc' } } satisfies Prisma.StocktakeTarget$photosArgs;
type TargetWithPhotos = Prisma.StocktakeTargetGetPayload<{ include: { photos: typeof photoMetadata } }>;

function toTargetDto(target: TargetWithPhotos, shelfName: string | null): StocktakeTargetDto {
  return {
    id: target.id,
    machineName: target.machineName,
    fseiban: target.fseiban,
    partName: target.partName,
    quantity: target.quantity,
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

export async function setStocktakeShelf(targetId: string, shelfCodeRaw: string | null, clientDeviceId: string) {
  const shelf = shelfCodeRaw ? await prisma.mobilePlacementShelf.findUnique({
    where: { shelfCodeRaw }, select: { displayLabel: true }
  }) : null;
  if (shelfCodeRaw && !shelf) throw new ApiError(404, '棚が見つかりません');
  const target = await prisma.stocktakeTarget.update({
    where: { id: targetId },
    data: { shelfCodeRaw, shelfLinkedAt: shelfCodeRaw ? new Date() : null, updatedByClientDeviceId: clientDeviceId },
    include: { photos: photoMetadata }
  });
  return toTargetDto(target, shelf?.displayLabel || shelfCodeRaw);
}

export async function putStocktakePhoto(targetId: string, slot: number, input: { contentType: string; dataBase64: string }, clientDeviceId: string) {
  const bytes = decodeShelfPhoto(input);
  const data = { contentType: input.contentType, bytes, byteSize: bytes.length };
  return prisma.$transaction(async tx => {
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

type PartPair = { fseiban: string; fhincd: string };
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
  // 枝番付きの品番も棚卸しでは別の対象になるので、数値の末尾を残して照合する。
  return pairs.concat(purchaseRows.map(row => ({
    fseiban: row.seiban,
    fhincd: normalizePurchaseFhinCdForScheduleLookup(row.purchasePartCodeRaw),
    purchase: true
  })));
}

function matchesSlip(target: PartPair, pairs: SlipPair[]): boolean | null {
  if (!pairs.length) return null;
  return pairs.some(pair => matchToken(pair.fseiban) === matchToken(target.fseiban)
    && matchToken(pair.fhincd) === matchToken(pair.purchase ? normalizePurchaseFhinCdForScheduleLookup(target.fhincd) : target.fhincd));
}

export async function setStocktakeSlip(targetId: string, kind: StocktakeSlipKind, raw: string, clientDeviceId: string, onlyIfEmpty = false) {
  const target = await prisma.stocktakeTarget.findUnique({
    where: { id: targetId }, select: { fseiban: true, fhincd: true }
  });
  if (!target) throw new ApiError(404, '部品が見つかりません');
  const slipMatch = matchesSlip(target, await resolveSlipPairs(raw, kind));
  const field = kind === 'transfer' ? 'transferOrderBarcodeRaw' : 'actualSlipRaw';
  const matchField = kind === 'transfer' ? 'transferSlipMatch' : 'actualSlipMatch';
  const data = { [field]: raw, [matchField]: slipMatch, slipLinkedAt: new Date(), updatedByClientDeviceId: clientDeviceId };
  if (onlyIfEmpty) {
    await prisma.stocktakeTarget.updateMany({ where: { id: targetId, [field]: null }, data });
  }
  const updated = onlyIfEmpty
    ? await prisma.stocktakeTarget.findUniqueOrThrow({ where: { id: targetId }, include: { photos: photoMetadata } })
    : await prisma.stocktakeTarget.update({ where: { id: targetId }, data, include: { photos: photoMetadata } });
  const [result] = await getShelfNames([updated]);
  return result;
}

export async function findStocktakeTargetBySlip(raw: string, kind?: StocktakeSlipKind) {
  const kinds: StocktakeSlipKind[] = kind ? [kind] : ['transfer', 'actual'];
  const lookups = await Promise.all(kinds.map(async slipKind => ({ kind: slipKind, pairs: await resolveSlipPairs(raw, slipKind) })));
  const seibans = [...new Set(lookups.flatMap(({ pairs }) =>
    pairs.map(pair => matchToken(pair.fseiban)).filter(Boolean)
  ))];
  const candidates = seibans.length ? await prisma.stocktakeTarget.findMany({
    where: { fseiban: { in: seibans, mode: 'insensitive' } },
    select: { id: true, fseiban: true, fhincd: true }
  }) : [];
  const matches = candidates.flatMap(target => {
    const matched = lookups.filter(lookup => matchesSlip(target, lookup.pairs));
    return matched.length ? [{ targetId: target.id, kind: matched.length === 1 ? matched[0].kind : null }] : [];
  });
  if (!matches.length) throw new ApiError(404, '部品が見つかりません');
  if (matches.length > 1) throw new ApiError(409, '対象部品を1件に絞れません');
  return matches[0];
}
