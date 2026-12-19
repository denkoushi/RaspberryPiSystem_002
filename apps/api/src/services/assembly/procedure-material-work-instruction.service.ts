import { createHash } from 'node:crypto';

import { Prisma } from '@prisma/client';
import sharp from 'sharp';

import { ApiError } from '../../lib/errors.js';
import { isMissingFileError } from '../../lib/fs-errors.js';
import { prisma as defaultPrisma } from '../../lib/prisma.js';
import type { DurableFileStorePort } from '../file-storage/durable-file-store.port.js';
import { FileStorageAlreadyExistsError } from '../file-storage/file-storage-errors.js';
import { getFileStorageRuntime } from '../file-storage/file-storage-runtime.js';
import type { WorkInstructionGroupSummaryView, WorkInstructionGroupView } from '../work-instructions/domain/types.js';
import { normalizeWorkInstructionPartNumber } from '../work-instructions/domain/normalization.js';
import { readMachineNamesByPartNumbers, readPartNamesByPartNumbers } from '../work-instructions/repositories/prisma-work-instruction-part-names.js';
import type { WorkInstructionReadService } from '../work-instructions/work-instruction-read.service.js';
import { getWorkInstructionServices } from '../work-instructions/work-instruction-service.factory.js';

type Reader = Pick<WorkInstructionReadService, 'readPublishedGroup' | 'readPublishedGroupsByKeys' | 'readPublishedGroups' | 'searchPublishedGroups' | 'readPublishedGroupsByPartName' | 'readAsset'>;
type Candidate = {
  candidateKey: string; partNumber: string; shootingTarget: string; step: number; memo: string;
  assetId: string; sourceModified: Date; originalFileName: string | null;
  workInstructionRef: { rowId: string; sourceVersionId: string; step: number; assetId: string;
    partNumber: string; shootingTarget: string; memo: string; sourceSystem: string; sourceList: string };
};

function candidates(group: WorkInstructionGroupView): Candidate[] {
  return group.rows.flatMap((row) => {
    // Legacy rows lack an immutable source version identity and cannot supply the import key.
    const sourceVersionId = row.publication?.publishedVersionId;
    if (!sourceVersionId) return [];
    return row.steps.flatMap((step) => {
      // The public read projection exposes only ACTIVE, non-deleted source images.
      if (!step.imageAssetId || !step.imageStorageKey || !step.imageMimeType) return [];
      const memo = step.memoOverride ?? step.text;
      const workInstructionRef = { rowId: row.id, sourceVersionId, step: step.step, assetId: step.imageAssetId,
        partNumber: group.partNumber, shootingTarget: group.shootingTarget, memo, sourceSystem: row.source.system, sourceList: row.source.list };
      return [{ candidateKey: `work-instruction:${row.id}:${sourceVersionId}:${step.step}:image:${step.imageAssetId}`,
        partNumber: group.partNumber, shootingTarget: group.shootingTarget, step: step.step, memo,
        assetId: step.imageAssetId, sourceModified: row.source.modified, originalFileName: step.imageName, workInstructionRef }];
    });
  });
}

export class ProcedureMaterialWorkInstructionService {
  constructor(
    private readonly db = defaultPrisma,
    private readonly store: DurableFileStorePort = getFileStorageRuntime().store,
    private readonly reader: () => Reader = () => getWorkInstructionServices().read,
  ) {}

  private async groups(read: Reader, q?: string): Promise<Array<{ summary: WorkInstructionGroupSummaryView; memoOnly: boolean }>> {
    const groups: WorkInstructionGroupSummaryView[] = [];
    for (let offset = 0; ; offset += 500) {
      const page = q ? await read.searchPublishedGroups({ query: q, normalizeText: true, limit: 500, offset }) : null;
      const items = page?.groups ?? await read.readPublishedGroups({ limit: 500, offset });
      groups.push(...items);
      if (page ? !page.hasMore : items.length < 500) break;
    }
    const nameGroups = q ? await read.readPublishedGroupsByPartName(q) : [];
    const key = (group: WorkInstructionGroupSummaryView) => JSON.stringify([group.partNumber, group.shootingTarget]);
    const nameKeys = new Set(nameGroups.map(key));
    const unique = new Map([...groups, ...nameGroups].map((group) => [key(group), group]));
    const query = q?.normalize('NFKC').trim().toLowerCase();
    return [...unique.values()].sort((a, b) => b.latestModified.getTime() - a.latestModified.getTime()).map((summary) => ({
      summary,
      memoOnly: Boolean(query && !nameKeys.has(key(summary)) &&
        ![summary.partNumber, summary.shootingTarget].some((text) => text.normalize('NFKC').toLowerCase().includes(query))),
    }));
  }

  async list(options: { q?: string; limit?: number } = {}) {
    const read = this.reader();
    const limit = Math.max(1, Math.min(options.limit ?? 60, 1000));
    const items: Candidate[] = [];
    const summaries = await this.groups(read, options.q?.trim());
    for (let offset = 0; offset < summaries.length && items.length < limit;) {
      const batch = summaries.slice(offset, offset + 100);
      const groups = await read.readPublishedGroupsByKeys(batch.map(({ summary }) => summary));
      offset += batch.length;
      for (const { summary, memoOnly } of batch) {
        const group = groups.get(JSON.stringify([summary.partNumber, summary.shootingTarget]));
        if (group) {
          const query = options.q?.normalize('NFKC').trim().toLowerCase();
          const photos = candidates(group).filter((item) => !memoOnly || item.memo.normalize('NFKC').toLowerCase().includes(query!));
          items.push(...photos.slice(0, limit - items.length));
        }
        if (items.length >= limit) break;
      }
    }
    const imported = await this.db.procedureMaterial.findMany({ where: { gmailDedupeKey: { in: items.map((item) => item.candidateKey) } }, select: { gmailDedupeKey: true } });
    const parts = items.map((item) => item.partNumber);
    const [partNames, machineNames] = await Promise.all([
      readPartNamesByPartNumbers(this.db, parts), readMachineNamesByPartNumbers(this.db, parts),
    ]);
    const keys = new Set(imported.map((item) => item.gmailDedupeKey));
    return { items: items.map(({ candidateKey, partNumber, shootingTarget, step, memo, assetId, sourceModified }) => {
      const partKey = normalizeWorkInstructionPartNumber(partNumber) ?? '';
      const names = machineNames.get(partKey);
      return {
        candidateKey, partNumber, partName: partNames.get(partKey) ?? null, shootingTarget, step, memo: memo.slice(0, 200), assetId, sourceModified,
        ...(memo.length > 200 ? { body: memo } : {}),
        ...(names?.length ? { machineNames: names } : {}), alreadyImported: keys.has(candidateKey),
      };
    }) };
  }

  async readImage(assetId: string) {
    const result = await this.reader().readAsset(assetId);
    if (!result || result.asset.status !== 'ACTIVE') throw new ApiError(404, '作業要領画像が見つかりません', undefined, 'WORK_INSTRUCTION_ASSET_NOT_FOUND');
    return result.bytes;
  }

  private async saveOriginal(key: string, bytes: Buffer) {
    try { await this.store.write({ key, data: bytes, mode: 'create', integrity: true }); }
    catch (error) {
      if (!(error instanceof FileStorageAlreadyExistsError)) throw error;
      if (!(await this.store.read(key, { verifyIntegrity: true })).equals(bytes)) throw new Error('Procedure material identity conflict');
    }
  }

  private async importCandidate(read: Reader, candidate: Candidate): Promise<'imported' | 'duplicate'> {
    const image = await read.readAsset(candidate.assetId);
    if (!image || image.asset.status !== 'ACTIVE') throw new Error('写真がありません');
    if (await this.db.procedureMaterial.findUnique({ where: { gmailDedupeKey: candidate.candidateKey } })) return 'duplicate';
    const { bytes, asset } = image;
    const metadata = await sharp(bytes).metadata();
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const storageKey = `procedure-materials/${sha256}/original`;
    const data: Prisma.ProcedureMaterialCreateInput = {
      origin: 'WORK_INSTRUCTION', kind: 'PHOTO', workInstructionRef: candidate.workInstructionRef,
      gmailDedupeKey: candidate.candidateKey, subjectHint: `${candidate.partNumber} ${candidate.shootingTarget} 手順${candidate.step}`,
      originalFileName: candidate.originalFileName, contentType: asset.mimeType, byteSize: bytes.length,
      sha256, storageKey, width: metadata.width, height: metadata.height, receivedAt: new Date(),
    };
    await this.saveOriginal(storageKey, bytes);
    try { await this.db.procedureMaterial.create({ data }); }
    catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002'
        || !await this.db.procedureMaterial.findUnique({ where: { gmailDedupeKey: candidate.candidateKey } })) throw error;
      return 'duplicate';
    }
    try { await this.store.stat(storageKey); }
    catch (error) { if (!isMissingFileError(error)) throw error; await this.saveOriginal(storageKey, bytes); }
    return 'imported';
  }

  async import(items: Array<{ candidateKey: string; partNumber: string; shootingTarget: string }>) {
    const result = { imported: 0, duplicate: 0, failed: [] as Array<{ candidateKey: string; reason: string }> };
    const read = this.reader();
    const groups = new Map<string, Promise<Candidate[]>>();
    for (const { candidateKey, partNumber, shootingTarget } of items) {
      try {
        // Client metadata only locates the group; identities and saved values come from the public read.
        const groupKey = JSON.stringify([partNumber, shootingTarget]);
        let groupCandidates = groups.get(groupKey);
        if (!groupCandidates) {
          groupCandidates = read.readPublishedGroup({ partNumber, shootingTarget })
            .then((group) => group ? candidates(group) : []);
          groups.set(groupKey, groupCandidates);
        }
        const candidate = (await groupCandidates).find((item) => item.candidateKey === candidateKey);
        if (!candidate) throw new Error('候補がありません');
        result[await this.importCandidate(read, candidate)]++;
      } catch (error) { result.failed.push({ candidateKey, reason: error instanceof Error ? error.message : String(error) }); }
    }
    return result;
  }
}
