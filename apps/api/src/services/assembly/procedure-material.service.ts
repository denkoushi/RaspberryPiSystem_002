import { employeeMatchesMaterialNameId, normalizeEmployeeNumber, materialAppText, resolveProcedureMaterialEmployeeTag } from './procedure-material-employee-number.js';
import { buildProcedureMaterialAppNote } from './procedure-material-app-note.js';
import { AssemblyProcedureDraftImportService } from './assembly-procedure-draft-import.service.js';

import { Prisma, type ProcedureMaterialOrigin, type ProcedureMaterial } from '@prisma/client';

import { ApiError } from '../../lib/errors.js';
import { prisma as defaultPrisma } from '../../lib/prisma.js';
import type { DurableFileStorePort } from '../file-storage/durable-file-store.port.js';
import { getFileStorageRuntime } from '../file-storage/file-storage-runtime.js';

import { normalizeWorkInstructionPartNumber } from '../work-instructions/domain/normalization.js';
import { readMachineNamesByPartNumbers, readPartNamesByPartNumbers, readMaterialMatchesByPartName } from '../work-instructions/repositories/prisma-work-instruction-part-names.js';

function materialPartNumber(ref: Prisma.JsonValue | undefined): string | null {
  return ref && typeof ref === 'object' && !Array.isArray(ref) && typeof ref.partNumber === 'string' ? normalizeWorkInstructionPartNumber(ref.partNumber) : null;
}

function publicMaterial(material: ProcedureMaterial) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Omit internal description state from API responses.
  const { imageDescription, imageDescribedAt, imageDescribeAttempts, imageDescribeNextAttemptAt, ...visible } = material;
  return { ...visible, text: material.kind === 'TEXT' ? material.text : null };
}

export type ProcedureMaterialState = 'unplaced' | 'placed' | 'discarded' | 'all';

const excludeAppNotes = { NOT: { origin: 'APP', kind: 'TEXT' } } satisfies Prisma.ProcedureMaterialWhereInput;

function materialShelfWhere(state: ProcedureMaterialState, origin?: ProcedureMaterialOrigin): Prisma.ProcedureMaterialWhereInput {
  const where: Prisma.ProcedureMaterialWhereInput = {};
  if (state === 'unplaced') Object.assign(where, { documentId: null, placedAt: null, discardedAt: null });
  if (state === 'placed') Object.assign(where, { discardedAt: null, OR: [{ documentId: { not: null } }, { placedAt: { not: null } }] });
  if (state === 'discarded') where.discardedAt = { not: null };
  if (origin) where.origin = origin;
  else if (state === 'unplaced') where.origin = { not: 'APP' };
  if (origin === 'APP' || (!origin && state !== 'unplaced')) Object.assign(where, excludeAppNotes);
  return where;
}

export class ProcedureMaterialService {
  constructor(
    private readonly db = defaultPrisma,
    private readonly store: DurableFileStorePort = getFileStorageRuntime().store,
    private readonly importer: Pick<AssemblyProcedureDraftImportService, 'importDraft'> = new AssemblyProcedureDraftImportService(),
  ) {}

  async count(options: { state: ProcedureMaterialState; origin?: ProcedureMaterialOrigin }) {
    return this.db.procedureMaterial.count({ where: materialShelfWhere(options.state, options.origin) });
  }

  async list(options: { state: ProcedureMaterialState; origin?: ProcedureMaterialOrigin; q?: string; limit: number }) {
    const where = materialShelfWhere(options.state, options.origin);
    const matchedParts = new Map<string, string>();
    if (options.q) {
      const queries = [...new Set([options.q, options.q.normalize('NFKC')])];
      const textMatches = queries.map((q) => ({ text: { contains: q, mode: 'insensitive' as const } }));
      const messages = await this.db.procedureMaterial.findMany({ where: { ...excludeAppNotes, gmailMessageId: { not: null }, OR: textMatches }, select: { gmailMessageId: true }, distinct: ['gmailMessageId'], take: 500 });
      const scope = options.state === 'unplaced' ? Prisma.sql`material."documentId" IS NULL AND material."placedAt" IS NULL AND material."discardedAt" IS NULL`
        : options.state === 'placed' ? Prisma.sql`material."discardedAt" IS NULL AND (material."documentId" IS NOT NULL OR material."placedAt" IS NOT NULL)`
        : options.state === 'discarded' ? Prisma.sql`material."discardedAt" IS NOT NULL` : Prisma.sql`TRUE`;
      for (const match of await readMaterialMatchesByPartName(this.db, options.q, scope)) matchedParts.set(match.id, match.partNumber);
      const partMatches: Prisma.ProcedureMaterialWhereInput[] = matchedParts.size ? [{ id: { in: [...matchedParts.keys()] } }] : [];
      const messageIds = messages.flatMap((material) => material.gmailMessageId === null ? [] : [material.gmailMessageId]);
      where.AND = [{ OR: [...queries.flatMap((q) => [{ subjectHint: { contains: q, mode: 'insensitive' as const } }, { originalFileName: { contains: q, mode: 'insensitive' as const } }]), ...textMatches, ...partMatches, ...(messageIds.length ? [{ gmailMessageId: { in: messageIds } }] : [])] }];
    }
    const materials = await this.db.procedureMaterial.findMany({ where, orderBy: [{ receivedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }], take: options.limit });
    const partCandidates = materials.map((material) => {
      const explicit = materialPartNumber(material.workInstructionRef);
      if (explicit) return { explicit, hints: [] };
      const filename = material.originalFileName?.replace(/\.[^.]+$/, '');
      const hintText = normalizeWorkInstructionPartNumber([material.subjectHint, filename].filter(Boolean).join(' '));
      const words = (hintText?.match(/[A-Z0-9]+(?:[-._/][A-Z0-9]+)*/g) ?? []).filter((part) => part.length > 1);
      const matched = matchedParts.get(material.id);
      return { explicit, hints: matched ? [matched, ...words] : words };
    });
    const partNames = await readPartNamesByPartNumbers(this.db, partCandidates.flatMap(({ explicit, hints }) => explicit ? [explicit] : hints), { indexedOnly: true });
    const materialParts = new Map<string, string>();
    for (const [index, { explicit, hints }] of partCandidates.entries()) {
      const partNumber = explicit ?? hints.find((part) => partNames.has(part));
      if (partNumber) materialParts.set(materials[index].id, partNumber);
    }
    const machineNames = await readMachineNamesByPartNumbers(this.db, [...materialParts.values()]);
    const described = await this.describeMaterials(materials, materialParts, partNames);
    return described.map((material, index) => {
      const partNumber = materialParts.get(material.id);
      const names = partNumber ? machineNames.get(partNumber) : undefined;
      const body = materials[index].kind === 'TEXT' ? null : materials[index].text;
      return { ...material, ...(partNumber ? { partNumber } : {}), ...(names?.length ? { machineNames: names } : {}), ...(body ? { body } : {}) };
    });
  }

  async listByEmployeeTag(uid: string, limit = 500) {
    let employee;
    try {
      employee = await resolveProcedureMaterialEmployeeTag(this.db, uid);
    } catch (error) {
      if (!(error instanceof ApiError) || ![403, 404].includes(error.statusCode)) throw error;
      throw new ApiError(404, '社員タグが見つかりません', undefined, 'EMPLOYEE_TAG_NOT_FOUND');
    }
    const unplaced = { documentId: null, placedAt: null, discardedAt: null };
    const candidates = await this.db.procedureMaterial.findMany({
      where: { origin: 'APP', ...unplaced, kind: { not: 'PDF' } },
      orderBy: [{ receivedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
    });
    const belongsToEmployee = (material: ProcedureMaterial) =>
      employeeMatchesMaterialNameId(employee.employeeCode, materialAppText(material, 'nameId'));
    const owned = candidates.filter(belongsToEmployee);
    const notesByMessage = new Map<string, ProcedureMaterial>();
    const unplacedPhotoMessages = new Set<string>();
    const photoFreeMessages = new Set<string>();
    for (const material of owned) {
      if (material.gmailMessageId === null) continue;
      if (material.kind === 'TEXT') {
        notesByMessage.set(material.gmailMessageId, material);
        const ref = material.appRef;
        if (ref && typeof ref === 'object' && !Array.isArray(ref) && ref.hasPhotos === false) photoFreeMessages.add(material.gmailMessageId);
      } else unplacedPhotoMessages.add(material.gmailMessageId);
    }
    const missingNotes = new Map<string, NonNullable<ReturnType<typeof buildProcedureMaterialAppNote>>>();
    for (const photo of owned) {
      const messageId = photo.gmailMessageId;
      if (photo.kind !== 'PHOTO' || messageId === null || notesByMessage.has(messageId) || missingNotes.has(messageId)) continue;
      const note = buildProcedureMaterialAppNote(photo);
      if (note) missingNotes.set(messageId, note);
    }
    if (missingNotes.size) {
      const noteWhere = { origin: 'APP', kind: 'TEXT' } as const;
      const existingNotes = await this.db.procedureMaterial.findMany({
        where: { ...noteWhere, gmailMessageId: { in: [...missingNotes.keys()] } },
      });
      for (const note of existingNotes) {
        if (note.gmailMessageId === null) continue;
        missingNotes.delete(note.gmailMessageId);
        if (note.documentId === null && note.placedAt === null && note.discardedAt === null && belongsToEmployee(note)) {
          notesByMessage.set(note.gmailMessageId, note);
        }
      }
      const data = [...missingNotes.values()];
      if (data.length) {
        await this.db.procedureMaterial.createMany({ data, skipDuplicates: true });
        const savedNotes = await this.db.procedureMaterial.findMany({
          where: { ...noteWhere, ...unplaced, gmailDedupeKey: { in: data.map(note => note.gmailDedupeKey) } },
        });
        for (const note of savedNotes) {
          if (note.gmailMessageId !== null && belongsToEmployee(note)) notesByMessage.set(note.gmailMessageId, note);
        }
      }
    }
    // Only check messages whose photos were absent from the unplaced list.
    const messagesWithoutUnplacedPhotos = [...notesByMessage.keys()].filter(id => !unplacedPhotoMessages.has(id) && !photoFreeMessages.has(id));
    const placedPhotos = messagesWithoutUnplacedPhotos.length ? await this.db.procedureMaterial.findMany({
      where: { origin: 'APP', kind: 'PHOTO', discardedAt: null, gmailMessageId: { in: messagesWithoutUnplacedPhotos } },
      select: { gmailMessageId: true }, distinct: ['gmailMessageId'],
    }) : [];
    const placedPhotoMessages = new Set(placedPhotos.map(photo => photo.gmailMessageId));
    const materials = owned.flatMap(material => {
      const messageId = material.gmailMessageId;
      if (messageId === null) return material.kind === 'TEXT' ? [] : [material];
      if (material.kind === 'TEXT') return (photoFreeMessages.has(messageId) || placedPhotoMessages.has(messageId)) && !unplacedPhotoMessages.has(messageId) ? [material] : [];
      const note = notesByMessage.get(messageId);
      if (note) {
        notesByMessage.delete(messageId);
        return [note, material];
      }
      return [material];
    });
    const limited = materials.slice(0, limit);
    const last = limited.at(-1);
    // A memo cut off from its photos gives its slot back to the photo that the memo pushed out.
    if (last?.kind === 'TEXT' && last.gmailMessageId !== null && unplacedPhotoMessages.has(last.gmailMessageId)) limited[limited.length - 1] = materials[limited.length]!;
    return { employee: { employeeCode: employee.employeeCode, displayName: employee.displayName }, materials: await this.describeMaterials(limited) };
  }

  private async describeMaterials(materials: ProcedureMaterial[], matchedParts = new Map<string, string>(), indexedPartNames?: Map<string, string | null>) {
    const partNumberFor = (material: ProcedureMaterial) => materialPartNumber(material.workInstructionRef) ?? matchedParts.get(material.id);
    const partNames = indexedPartNames ?? await readPartNamesByPartNumbers(this.db, materials.flatMap((material) => partNumberFor(material) ?? []));
    const numbers = [...new Set(materials.flatMap(material => normalizeEmployeeNumber(materialAppText(material, 'nameId')) ?? []))];
    const employeeCodes = [...new Set(numbers.flatMap(number => [number, number.padStart(4, '0')]))];
    const employees = employeeCodes.length ? await this.db.employee.findMany({
      where: { employeeCode: { in: employeeCodes } }, select: { employeeCode: true, displayName: true },
    }) : [];
    const employeeNames = new Map(employees.flatMap(employee => {
      const number = normalizeEmployeeNumber(employee.employeeCode);
      return number === null ? [] : [[number, employee.displayName] as const];
    }));
    return materials.map((material) => ({ ...publicMaterial(material),
      category: materialAppText(material, 'category'), note: materialAppText(material, 'note'), location: materialAppText(material, 'location'),
      nameId: materialAppText(material, 'nameId'), employeeName: employeeNames.get(normalizeEmployeeNumber(materialAppText(material, 'nameId')) ?? '') ?? null,
      partName: partNames.get(partNumberFor(material) ?? '') ?? null }));
  }

  async listRankRecordIds(state: 'unplaced' | 'placed') {
    const materials = await this.db.procedureMaterial.findMany({
      where: { ...excludeAppNotes, discardedAt: null, ...(state === 'unplaced' ? { documentId: null, placedAt: null }
        : { OR: [{ documentId: { not: null } }, { placedAt: { not: null } }] }) },
      select: { id: true, gmailMessageId: true },
      orderBy: [{ receivedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
    });
    // Allow both corpus versions while workers roll over from mail to material records.
    return [...new Set(materials.flatMap(row => row.gmailMessageId === null
      ? [`material:${row.id}`] : [`material:${row.id}`, `mail:${row.gmailMessageId}`]))];
  }

  async listRanked(recordIds: string[], options: { state: 'unplaced' | 'placed'; limit: number }) {
    const mailIds = recordIds.filter(id => id.startsWith('mail:')).map(id => id.slice(5));
    const materialIds = recordIds.filter(id => id.startsWith('material:')).map(id => id.slice(9));
    if (!mailIds.length && !materialIds.length) return [];
    const state = options.state === 'unplaced'
      ? { documentId: null, placedAt: null }
      : { OR: [{ documentId: { not: null } }, { placedAt: { not: null } }] };
    const materials = await this.db.procedureMaterial.findMany({
      where: { ...excludeAppNotes, discardedAt: null, AND: [state, { OR: [
        { gmailMessageId: { in: mailIds } }, { id: { in: materialIds } },
      ] }] },
      orderBy: [{ receivedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
    });
    const byRecord = new Map<string, typeof materials>();
    for (const material of materials) {
      byRecord.set(`material:${material.id}`, [material]);
      if (material.gmailMessageId === null) continue;
      const key = `mail:${material.gmailMessageId}`;
      const group = byRecord.get(key) ?? [];
      group.push(material);
      byRecord.set(key, group);
    }
    const seen = new Set<string>();
    return [...new Set(recordIds)].flatMap(id => byRecord.get(id) ?? [])
      .filter(material => !seen.has(material.id) && !!seen.add(material.id)).slice(0, options.limit)
      .map(publicMaterial);
  }

  async readThumbnail(id: string, thumbnails: import('./procedure-material-thumbnail.service.js').ProcedureMaterialThumbnailService) {
    const material = await this.db.procedureMaterial.findUnique({ where: { id } });
    if (!material || material.kind !== 'PHOTO' || !material.storageKey) throw new ApiError(404, '写真がありません');
    return thumbnails.readStored(material.storageKey, this.store);
  }

  async readFile(id: string) {
    const material = await this.db.procedureMaterial.findUnique({ where: { id } });
    if (!material || material.kind !== 'PHOTO' || !material.storageKey) throw new ApiError(404, '写真がありません');
    const bytes = await this.store.read(material.storageKey, { verifyIntegrity: true });
    return { bytes, contentType: material.contentType ?? 'application/octet-stream' };
  }

  async createDocument(id: string) {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "ProcedureMaterial" WHERE "id" = ${id} FOR UPDATE`;
      const material = await tx.procedureMaterial.findUnique({ where: { id } });
      if (!material) throw new ApiError(404, '素材がありません');
      if (material.kind !== 'PDF') throw new ApiError(400, 'PDF 素材だけ要領書を作成できます');
      if (material.documentId) throw new ApiError(409, 'この PDF からは作成済みです');
      if (material.discardedAt) throw new ApiError(409, '捨てた素材からは作成できません');
      if (!material.storageKey) throw new ApiError(400, 'PDF の原本がありません');
      const filename = material.originalFileName || '素材.pdf';
      const buffer = await this.store.read(material.storageKey, { verifyIntegrity: true });
      const document = await this.importer.importDraft({
        name: material.subjectHint || filename.replace(/\.[^.]+$/, ''),
        transaction: tx, avoidDuplicateName: true, buffer, mimetype: 'application/pdf', filename,
        source: { sourceType: 'MANUAL', sourceAttachmentName: filename },
      });
      await tx.procedureMaterial.update({ where: { id }, data: { documentId: document.id, placedAt: new Date() } });
      return { document: { id: document.id, name: document.name } };
    }, { timeout: 120_000 });
  }

  async unplace(id: string) {
    const updated = await this.db.procedureMaterial.updateMany({
      where: { id, OR: [{ kind: { not: 'PDF' } }, { documentId: null }] },
      data: { documentId: null, placedAt: null },
    });
    if (!updated.count) {
      if (!await this.db.procedureMaterial.findUnique({ where: { id }, select: { id: true } })) throw new ApiError(404, '素材がありません');
      throw new ApiError(409, '要領書を作成済みの PDF は配置を取り消せません');
    }
  }

  async setDiscarded(id: string, discarded: boolean) {
    // The conditional update also guards concurrent placement in Phase 2b.
    const updated = await this.db.procedureMaterial.updateMany({
      where: { id, documentId: null, placedAt: null }, data: { discardedAt: discarded ? new Date() : null },
    });
    if (!updated.count) {
      if (!await this.db.procedureMaterial.findUnique({ where: { id }, select: { id: true } })) throw new ApiError(404, '素材がありません');
      throw new ApiError(409, '配置済みの素材は変更できません');
    }
  }
}
