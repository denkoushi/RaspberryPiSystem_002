import { createHash } from 'node:crypto';

import { Prisma } from '@prisma/client';
import type { PhotoProcessBadgeSelection } from '@raspi-system/shared-types';

import { ApiError } from '../../lib/errors.js';
import { isMissingFileError } from '../../lib/fs-errors.js';
import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import type { DurableFileStorePort } from '../file-storage/durable-file-store.port.js';
import { FileStorageAlreadyExistsError } from '../file-storage/file-storage-errors.js';
import { getFileStorageRuntime } from '../file-storage/file-storage-runtime.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../production-schedule/constants.js';
import { normalizeWorkInstructionGroupKey } from '../work-instructions/domain/normalization.js';
import type { WorkInstructionGroupView } from '../work-instructions/domain/types.js';
import type { WorkInstructionReadService } from '../work-instructions/work-instruction-read.service.js';
import { getWorkInstructionServices } from '../work-instructions/work-instruction-service.factory.js';
import { resolveActiveAssemblyOperatorNfcUid } from './assembly-operator-nfc-resolve.service.js';
import {
  latestWorkInstructionPhotoProcessConfirmation, photoProcessAnnotationKey, photoProcessSplit,
  type PhotoProcessAiSuggestion, type PhotoProcessSuggestionLike,
} from './photo-process-evaluation.js';
import { storedPhotoProcessSuggestionSchema } from './photo-process-suggestion.js';
import { compareStrings } from './procedure-published-examples.js';

type Reader = Pick<WorkInstructionReadService, 'readPublishedGroup' | 'readPublishedGroupsByKeys' | 'readAsset'>;
const imageTypes = ['image/jpeg', 'image/png', 'image/webp'];
const activeImage = {
  imageDeletedAt: null,
  imageAsset: { status: 'ACTIVE', mimeType: { in: imageTypes } },
} satisfies Prisma.WorkInstructionSourceVersionStepWhereInput;
const fingerprint = /^[a-f0-9]{64}$/;
const photoNotFound = () => new ApiError(404, '写真が見つかりません');
// Use the existing durable mount. Material GC only scans top-level hash directories.
const originalKey = (sha256: string) => `procedure-materials/photo-process-annotations/${sha256}/original`;

type PhotoLocation = {
  partNumber: string;
  shootingTarget: string;
  rowId: string;
  publishedVersionId: string;
  step: number;
  assetId: string;
};

type DraftPhoto = PhotoLocation & { sha256: string; mimeType: string; memo: string };

export type ConfirmPhotoInput = PhotoProcessSuggestionLike & {
  photo: PhotoLocation & { sha256: string };
  aiSuggestion?: PhotoProcessAiSuggestion | null;
  elapsedSeconds: number;
  employeeTagUid?: string;
};

function publicPhotos(group: WorkInstructionGroupView) {
  return group.rows.flatMap((row) => {
    const publishedVersionId = row.publication?.publishedVersionId;
    if (!publishedVersionId) return [];
    return row.steps.flatMap((step) => {
      if (!step.imageAssetId || !step.imageStorageKey || !step.imageMimeType) return [];
      return [{
        partNumber: group.partNumber,
        shootingTarget: group.shootingTarget,
        rowId: row.id,
        publishedVersionId,
        step: step.step,
        assetId: step.imageAssetId,
        mimeType: step.imageMimeType,
        memo: step.memoOverride ?? step.text,
      }];
    });
  });
}

const slot = (photo: PhotoLocation) => JSON.stringify([photo.shootingTarget, photo.rowId, photo.step]);

export class PhotoProcessAnnotationService {
  constructor(
    private readonly db = prisma,
    private readonly store: DurableFileStorePort = getFileStorageRuntime().store,
    private readonly reader: () => Reader = () => getWorkInstructionServices().read,
  ) {}

  async listParts() {
    const [published, retained] = await Promise.all([
      this.db.workInstructionSourceVersion.groupBy({
        by: ['partNumber', 'shootingTarget'],
        where: {
          partNumber: { not: null },
          shootingTarget: { not: null },
          publicPointers: { some: {} },
          // Only parts that have a photo to badge, the same condition as readDraft.
          steps: { some: activeImage },
        },
      }),
      // readDraft also restores confirmed photos whose source photo was later deleted.
      this.db.photoProcessAnnotationSource.findMany({
        where: { documentId: null },
        distinct: ['partNumber', 'annotationId'],
        select: { partNumber: true, annotation: { select: { shootingTarget: true } } },
      }),
    ]);
    const pairs = [
      ...published.map(({ partNumber, shootingTarget }) => ({ partNumber: partNumber!, shootingTarget: shootingTarget! })),
      ...retained.map(({ partNumber, annotation }) => ({ partNumber: partNumber!, shootingTarget: annotation.shootingTarget })),
    ];
    const groups = [...new Map(pairs.map((pair) => [JSON.stringify([pair.partNumber, pair.shootingTarget]), pair])).values()]
      .sort((a, b) => compareStrings(a.partNumber, b.partNumber) || compareStrings(a.shootingTarget, b.shootingTarget));
    const partNumbers = [...new Set(groups.map(({ partNumber }) => partNumber))];
    if (partNumbers.length === 0) return { parts: [] };

    const [names, machinesByNumber] = await Promise.all([
      this.db.productionSchedulePartNameLookup.findMany({
        where: { partNumberKey: { in: partNumbers } },
        select: { partNumberKey: true, partName: true },
      }),
      this.readMachineNames(partNumbers, { statementTimeoutMs: 3_000, transactionTimeoutMs: 4_000 }),
    ]);
    const namesByNumber = new Map(names.map(({ partNumberKey, partName }) => [partNumberKey, partName?.trim() || null]));
    return { parts: groups.map(({ partNumber, shootingTarget }) => ({
      partNumber,
      shootingTarget,
      partName: namesByNumber.get(partNumber) ?? null,
      machineNames: machinesByNumber.get(partNumber) ?? [],
    })) };
  }

  private async readMachineNames(
    partNumbers: string[],
    { statementTimeoutMs, transactionTimeoutMs }: { statementTimeoutMs: number; transactionTimeoutMs: number },
  ) {
    try {
      const rows = await this.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('statement_timeout', ${String(statementTimeoutMs)}, true)`;
        return tx.$queryRaw<Array<{ partNumber: string; machineNames: string[] }>>`
          WITH serials AS MATERIALIZED (
            SELECT DISTINCT UPPER(TRIM(NORMALIZE("rowData"->>'FHINCD', NFKC))) AS "partNumber",
                            NULLIF(TRIM("rowData"->>'FSEIBAN'), '') AS "fseiban"
            FROM "CsvDashboardRow"
            WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
              AND "supersededAt" IS NULL
              AND UPPER(TRIM(NORMALIZE("rowData"->>'FHINCD', NFKC))) = ANY(${partNumbers}::text[])
          ), latest AS (
            SELECT DISTINCT ON (m."fseiban") m."fseiban", m."machineName"
            FROM "ProductionScheduleSeibanMachineNameSupplement" m
            WHERE m."fseiban" IN (SELECT "fseiban" FROM serials)
            ORDER BY m."fseiban", m."updatedAt" DESC, m."id"
          )
          SELECT "partNumber", array_agg(DISTINCT "machineName" ORDER BY "machineName") AS "machineNames"
          FROM serials JOIN latest USING ("fseiban")
          WHERE "machineName" <> ''
          GROUP BY "partNumber"
        `;
      }, { maxWait: 300, timeout: transactionTimeoutMs });
      return new Map(rows.map(({ partNumber, machineNames }) => [partNumber, machineNames]));
    } catch (error) {
      logger.warn({ err: error, partCount: partNumbers.length }, 'photo process draft: machine name lookup failed');
      return new Map<string, string[]>();
    }
  }

  async readDraft(rawPartNumber: string, rawShootingTarget: string) {
    const group = normalizeWorkInstructionGroupKey(rawPartNumber, rawShootingTarget);
    if (!group) throw new ApiError(400, '品番と撮影対象が必要です');
    const { partNumber, shootingTarget } = group;
    const [photos, partName, machineNames] = await Promise.all([
      this.readDraftPhotos(partNumber, shootingTarget),
      this.db.productionSchedulePartNameLookup.findUnique({ where: { partNumberKey: partNumber }, select: { partName: true } }),
      this.readMachineNames([partNumber], { statementTimeoutMs: 300, transactionTimeoutMs: 800 }),
    ]);
    return { ...group, partName: partName?.partName ?? null, machineNames: machineNames.get(partNumber) ?? [], photos };
  }

  // Part-wide suggestion generation also uses the photos from every target.
  async readDraftPhotos(partNumber: string, shootingTarget?: string) {
    const [targets, retained] = await Promise.all([
      this.db.workInstructionSourceVersion.groupBy({
        by: ['shootingTarget'],
        where: { partNumber, shootingTarget: shootingTarget ?? { not: null }, publicPointers: { some: {} }, steps: { some: activeImage } },
      }),
      this.db.photoProcessAnnotationSource.findMany({
        where: { partNumber, ...(shootingTarget && { annotation: { shootingTarget } }) },
        orderBy: [{ publishedVersionId: 'asc' }, { id: 'asc' }],
        include: { annotation: { include: { confirmations: latestWorkInstructionPhotoProcessConfirmation } } },
      }),
    ]);
    const groups = await this.reader().readPublishedGroupsByKeys(
      targets.map(({ shootingTarget }) => ({ partNumber, shootingTarget: shootingTarget! })),
    );
    const candidates = [...groups.values()].flatMap((group) => group ? publicPhotos(group) : []);
    const assets = await this.db.workInstructionAsset.findMany({
      where: { id: { in: [...new Set(candidates.map(({ assetId }) => assetId))] }, status: 'ACTIVE' },
      select: { id: true, sha256: true },
    });
    const hashes = new Map(assets.map(({ id, sha256 }) => [id, sha256]));
    const photos: DraftPhoto[] = candidates.flatMap((photo) => {
      const sha256 = hashes.get(photo.assetId);
      return sha256 && fingerprint.test(sha256) ? [{ ...photo, sha256 }] : [];
    });
    const byIdentity = new Map(retained.map(({ annotation }) => [photoProcessAnnotationKey(annotation), annotation.confirmations[0] ?? null]));
    const hashesByTarget = new Map<string, Set<string>>();
    for (const photo of photos) {
      if (byIdentity.has(photoProcessAnnotationKey(photo))) continue;
      const targetHashes = hashesByTarget.get(photo.shootingTarget) ?? new Set<string>();
      targetHashes.add(photo.sha256);
      hashesByTarget.set(photo.shootingTarget, targetHashes);
    }
    if (hashesByTarget.size) {
      const matching = await this.db.photoProcessAnnotation.findMany({
        where: { OR: [...hashesByTarget].map(([shootingTarget, hashes]) => ({ shootingTarget, sha256: { in: [...hashes] } })) },
        include: { confirmations: latestWorkInstructionPhotoProcessConfirmation },
      });
      for (const annotation of matching) {
        byIdentity.set(photoProcessAnnotationKey(annotation), annotation.confirmations[0] ?? null);
      }
    }

    const liveSlots = new Set(photos.map(slot));
    const liveIdentities = new Set(photos.map(photoProcessAnnotationKey));
    // Live photos are already in work-instruction row order, then step order.
    const rowRank = new Map<string, number>();
    photos.forEach((photo, index) => { if (!rowRank.has(photo.rowId)) rowRank.set(photo.rowId, index); });
    const restored = new Set<string>();
    for (const { annotation, step, partNumber, rowId, publishedVersionId, assetId, mimeType, memo } of retained) {
      const photo = {
        partNumber: partNumber!, rowId: rowId!, publishedVersionId: publishedVersionId!, assetId, mimeType, memo,
        step: Number(step), sha256: annotation.sha256, shootingTarget: annotation.shootingTarget,
      };
      // Keep one retained copy of each missing photo within the same step.
      const key = JSON.stringify([slot(photo), photo.sha256]);
      // A confirmed photo that is still published elsewhere is shown there only.
      if (liveSlots.has(slot(photo)) || liveIdentities.has(photoProcessAnnotationKey(photo)) || restored.has(key)) continue;
      restored.add(key);
      photos.push(photo);
    }
    const rank = (photo: DraftPhoto) => rowRank.get(photo.rowId) ?? Number.MAX_SAFE_INTEGER;
    photos.sort((a, b) => a.shootingTarget.localeCompare(b.shootingTarget, 'ja') || rank(a) - rank(b)
      || a.rowId.localeCompare(b.rowId) || a.step - b.step);
    const suggestionKeys = new Set(photos.filter(({ sha256, shootingTarget }) =>
      photoProcessSplit(sha256, shootingTarget) !== 'holdout').map(photoProcessAnnotationKey));
    const rows = suggestionKeys.size ? await this.db.photoProcessSuggestion.findMany({
      where: { sha256: { in: [...new Set(photos.map(({ sha256 }) => sha256))] } },
      select: { sha256: true, shootingTarget: true, badgeId: true, values: true, text: true, checks: true, generator: true },
    }) : [];
    const suggestions = new Map(rows.flatMap(({ sha256, shootingTarget, ...suggestion }) => {
      const key = photoProcessAnnotationKey({ sha256, shootingTarget });
      if (!suggestionKeys.has(key)) return [];
      const parsed = storedPhotoProcessSuggestionSchema.safeParse(suggestion);
      return parsed.success ? [[key, parsed.data] as const] : [];
    }));
    return photos.map((photo) => {
      const key = photoProcessAnnotationKey(photo);
      return { ...photo, confirmation: byIdentity.get(key) ?? null, suggestion: suggestions.get(key) ?? null };
    });
  }

  async readImage(assetId: string) {
    const retained = await this.db.photoProcessAnnotationSource.findFirst({
      where: { assetId, documentId: null }, include: { annotation: true },
    });
    if (retained) {
      const bytes = await this.readRetainedImage(retained.annotation.sha256);
      if (bytes) return { bytes, mimeType: retained.mimeType };
    }
    const published = await this.db.workInstructionSourceVersionStep.findFirst({
      where: { ...activeImage, imageAssetId: assetId, sourceVersion: { publicPointers: { some: {} } } },
      select: { id: true },
    });
    if (!published) throw photoNotFound();
    const asset = await this.readSourceImage(assetId);
    if (!asset) throw photoNotFound();
    return { bytes: asset.bytes, mimeType: asset.asset.mimeType };
  }

  private async readSourceImage(assetId: string) {
    try {
      return await this.reader().readAsset(assetId);
    } catch (error) {
      if (isMissingFileError(error)) return null;
      throw error;
    }
  }

  async readRetainedImage(sha256: string) {
    try {
      return await this.store.read(originalKey(sha256), { verifyIntegrity: true });
    } catch (error) {
      if (isMissingFileError(error)) return null;
      throw error;
    }
  }

  private async retainOriginal(photo: DraftPhoto, bytes: Buffer) {
    if (createHash('sha256').update(bytes).digest('hex') !== photo.sha256) {
      throw new ApiError(409, '写真の指紋が一致しません');
    }
    let retained = await this.readRetainedImage(photo.sha256);
    if (!retained) {
      const key = originalKey(photo.sha256);
      try {
        await this.store.write({ key, data: bytes, mode: 'create', integrity: true });
        return;
      } catch (error) {
        if (!(error instanceof FileStorageAlreadyExistsError)) throw error;
        retained = await this.store.read(key, { verifyIntegrity: true });
      }
    }
    if (!retained.equals(bytes)) throw new ApiError(409, '保存済みの写真が一致しません');
  }

  private async resolvePhoto(location: ConfirmPhotoInput['photo']): Promise<DraftPhoto> {
    const { partNumber, shootingTarget, rowId, publishedVersionId, step, assetId, sha256 } = location;
    const group = await this.reader().readPublishedGroup({ partNumber, shootingTarget });
    const live = group && publicPhotos(group).find((photo) =>
      photo.partNumber === partNumber && photo.shootingTarget === shootingTarget && photo.rowId === rowId &&
      photo.publishedVersionId === publishedVersionId && photo.step === step && photo.assetId === assetId,
    );
    if (live) {
      const image = await this.readSourceImage(assetId);
      if (image) {
        if (image.asset.sha256 !== sha256) throw new ApiError(409, '写真が変更されました');
        // Use the stored fingerprint, not the request value, for the storage key.
        const photo = { ...live, sha256: image.asset.sha256 };
        await this.retainOriginal(photo, image.bytes);
        return photo;
      }
    }
    const retained = await this.db.photoProcessAnnotationSource.findFirst({
      where: { partNumber, rowId, publishedVersionId, step, assetId, annotation: { sha256, shootingTarget } },
      include: { annotation: { select: { sha256: true } } },
    });
    const bytes = retained && await this.readRetainedImage(retained.annotation.sha256);
    if (!retained || !bytes) throw photoNotFound();
    if (createHash('sha256').update(bytes).digest('hex') !== retained.annotation.sha256) {
      throw new ApiError(409, '保存済みの写真が一致しません');
    }
    return { ...location, memo: retained.memo, mimeType: retained.mimeType };
  }

  async confirm(input: ConfirmPhotoInput, clientDeviceId: string) {
    // Resolve and validate the badge before copying a photo. Recheck it inside the
    // transaction so a change made while copying cannot use a stale definition.
    await validatePhotoProcessBadgeValues(this.db, input);
    const photo = await this.resolvePhoto(input.photo);
    return this.db.$transaction(async (tx) => {
      const values = await validatePhotoProcessBadgeValues(tx, input);
      const employeeId = input.employeeTagUid ? await this.resolveEmployee(tx, input.employeeTagUid) : null;
      const { sha256, shootingTarget, ...source } = photo;
      const annotation = await tx.photoProcessAnnotation.upsert({
        where: { sha256_shootingTarget: { sha256, shootingTarget } },
        create: { sha256, shootingTarget },
        update: { sha256 },
      });
      const location = { annotationId: annotation.id, rowId: source.rowId, publishedVersionId: source.publishedVersionId,
        step: BigInt(source.step), assetId: source.assetId };
      const savedSource = await tx.photoProcessAnnotationSource.upsert({
        where: { annotationId_rowId_publishedVersionId_step_assetId: location },
        create: { ...source, ...location },
        update: { memo: source.memo },
      });
      return tx.photoProcessConfirmation.create({
        omit: { badgeRemoved: true },
        data: {
          annotationId: annotation.id, sourceId: savedSource.id, badgeId: input.badgeId, values,
          aiSuggestion: input.aiSuggestion ?? Prisma.DbNull,
          text: input.text, clientDeviceId, employeeId, elapsedSeconds: input.elapsedSeconds,
        },
      });
    });
  }

  private async resolveEmployee(tx: Prisma.TransactionClient, tag: string) {
    try {
      return (await resolveActiveAssemblyOperatorNfcUid(tx, tag)).employeeId;
    } catch (error) {
      if (error instanceof ApiError && (error.statusCode === 403 || error.statusCode === 404)) return null;
      throw error;
    }
  }
}

export async function validatePhotoProcessBadgeValues(db: Pick<Prisma.TransactionClient, 'processBadge'>, input: PhotoProcessBadgeSelection, statusCode = 409) {
  const badge = await db.processBadge.findUnique({
    where: { id: input.badgeId }, include: { fields: { where: { retired: false } } },
  });
  if (!badge?.enabled) throw new ApiError(statusCode, '使えるバッジを選んでください');
  const fields = new Map(badge.fields.map((field) => [field.id, field]));
  return input.values.map((value) => {
    const field = fields.get(value.fieldId);
    if (!field || field.definitionVersion !== value.definitionVersion) {
      throw new ApiError(statusCode, 'バッジの欄が変更されました');
    }
    fields.delete(value.fieldId);
    return { ...value, definitionVersion: field.definitionVersion };
  });
}
