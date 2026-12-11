import { procedurePhotoConfirmationSelect } from './assembly-procedure-photo-badges.js';
import { lockByTextKey } from '../../lib/advisory-lock.js';
import { AssemblyProcedureDocumentEditLeaseService, type AssemblyProcedureEditActor } from './assembly-procedure-document-edit-lease.service.js';
import { procedureVideoLinksInclude } from './procedure-video.service.js';
import { PrismaKnowledgeReviewerRepository } from '../knowledge/prisma-knowledge-reviewer.repository.js';
import type { KnowledgeReviewEmployee } from '../knowledge/knowledge-position-rank.js';
import { procedureManualApprovalInclude } from './assembly-procedure-document-revision.serializer.js';
import type { AssemblyProcedureDocumentStatus, Prisma } from '@prisma/client';
import { ApiError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { AssemblyProcedureImageStorage } from '../../lib/assembly-procedure-image-storage.js';
import {
  getAssemblyProcedureAssetGcService,
  type AssemblyProcedureAssetGcService
} from '../assembly-procedure-assets/index.js';
import { collectAssemblyProcedureAssetIds } from './assembly-procedure-document-asset-lifecycle.js';
import { runAssemblyTransaction } from './assembly-transaction.js';
import { AssemblyTemplateAccessService } from './assembly-template-access.service.js';

const procedureDocumentInclude = {
  pages: {
    orderBy: { pageIndex: 'asc' as const }
  },
  overlayElements: {
    orderBy: [
      { pageIndex: 'asc' as const },
      { zIndex: 'asc' as const },
      { createdAt: 'asc' as const }
    ],
    include: {
      asset: { include: { derivedFromAsset: true } },
      photoProcessConfirmation: { select: procedurePhotoConfirmationSelect }
    }
  },
  ownedAssets: { include: { derivedFromAsset: true } },
  procedureVideoLinks: procedureVideoLinksInclude,
  procedureManualApprovals: procedureManualApprovalInclude,
  revisionMetadata: true
} satisfies Prisma.AssemblyProcedureDocumentInclude;

const procedureDocumentListInclude = {
  pages: {
    orderBy: { pageIndex: 'asc' as const }
  },
  procedureManualApprovals: procedureManualApprovalInclude,
  revisionMetadata: true
} satisfies Prisma.AssemblyProcedureDocumentInclude;

export type AssemblyProcedureDocumentRecord = Prisma.AssemblyProcedureDocumentGetPayload<{
  include: typeof procedureDocumentInclude;
}>;

export type AssemblyProcedureDocumentSummary = Omit<AssemblyProcedureDocumentRecord, 'overlayElements' | 'ownedAssets' | 'procedureVideoLinks'> & {
  activeTemplateCount: number;
  totalTemplateCount: number;
  manualAssignments: { modelCode: string; modelCodeKey: string; processId: string; processName: string }[];
};

const markerReferenceInUseMessage = 'マーカー参照で使用中の手順書は公開取り消しできません';

const referenceUsageDefinitions = [
  {
    key: 'inProcedureOrder',
    countQuery: (db, id) => db.assemblyProcedureOrderItem.count({ where: { assemblyProcedureDocumentId: id } }),
    inUseMessage: '旧形式テンプレートの互換手順書列で使用中の手順書は公開取り消しできません',
    priority: 2
  },
  {
    key: 'inTemplatePrimary',
    countQuery: (db, id) => db.assemblyTemplate.count({ where: { procedureDocumentId: id } }),
    inUseMessage: 'テンプレートで使用中の手順書は公開取り消しできません',
    priority: 8
  },
  {
    key: 'inActiveTemplatePrimary',
    countQuery: (db, id) => db.assemblyTemplate.count({ where: { procedureDocumentId: id, isActive: true } }),
    inUseMessage: '有効なテンプレートで使用中の手順書は公開取り消しできません',
    priority: 7
  },
  {
    key: 'inTemplateProcedureSequence',
    countQuery: (db, id) => db.assemblyTemplateProcedureItem.count({ where: { assemblyProcedureDocumentId: id } }),
    inUseMessage: 'テンプレートの文書順で使用中の手順書は公開取り消しできません',
    priority: 5
  },
  {
    key: 'inActiveTemplateProcedureSequence',
    countQuery: (db, id) => db.assemblyTemplateProcedureItem.count({
      where: { assemblyProcedureDocumentId: id, template: { isActive: true } }
    }),
    inUseMessage: '有効なテンプレートの文書順で使用中の手順書は公開取り消しできません',
    priority: 3
  },
  {
    key: 'inTemplateProcedureStep',
    countQuery: (db, id) => db.assemblyTemplateProcedureStep.count({ where: { assemblyProcedureDocumentId: id } }),
    inUseMessage: 'テンプレートの表示ステップで使用中の手順書は公開取り消しできません',
    priority: 6
  },
  {
    key: 'inActiveTemplateProcedureStep',
    countQuery: (db, id) => db.assemblyTemplateProcedureStep.count({
      where: { assemblyProcedureDocumentId: id, template: { isActive: true } }
    }),
    inUseMessage: '有効なテンプレートの表示ステップで使用中の手順書は公開取り消しできません',
    priority: 4
  },
  {
    key: 'inBoltPageRef',
    countQuery: (db, id) => db.assemblyTemplateBolt.count({ where: { assemblyProcedureDocumentId: id } }),
    inUseMessage: markerReferenceInUseMessage,
    priority: 9
  },
  {
    key: 'inCheckPageRef',
    countQuery: (db, id) => db.assemblyTemplateCheckItem.count({ where: { assemblyProcedureDocumentId: id } }),
    inUseMessage: markerReferenceInUseMessage,
    priority: 9
  },
  {
    key: 'inRevisionHistory',
    countQuery: (db, id) => db.assemblyProcedureDocumentRevision.count({ where: { supersedesDocumentId: id } }),
    inUseMessage: '版履歴で使用中の手順書は削除できません',
    priority: 10
  },
  {
    key: 'inProcedureManualAssignment',
    countQuery: (db, id) => db.procedureManualAssignment.count({ where: { assemblyProcedureDocumentId: id } }),
    inUseMessage: '要領書の機種×工程割り当てで使用中の手順書は削除・公開取消できません',
    priority: 1
  }
] as const satisfies ReadonlyArray<{
  key: string;
  countQuery: (db: Prisma.TransactionClient, id: string) => Promise<number>;
  inUseMessage: string;
  priority: number;
}>;

export type AssemblyProcedureDocumentReferenceUsage = {
  [Key in typeof referenceUsageDefinitions[number]['key']]: boolean;
};

const referenceUsageByPriority = [...referenceUsageDefinitions].sort((a, b) => a.priority - b.priority);

export type AssemblyProcedureAssetMetadata = {
  kind?: 'SOURCE' | 'OVERLAY_IMAGE';
  storageKey: string;
  sha256: string;
  byteSize?: number;
  /** Compatibility with the physical storage port's `size` field. */
  size?: number;
  contentType: string;
  originalFileName?: string | null;
  width?: number | null;
  height?: number | null;
};

export class AssemblyProcedureDocumentService {
  private includePages = procedureDocumentInclude;
  private readonly accessService = new AssemblyTemplateAccessService();

  constructor(
    private readonly assetGc: AssemblyProcedureAssetGcService = getAssemblyProcedureAssetGcService()
  ) {}

  async list(params: { includeInactive?: boolean; q?: string; limit?: number }): Promise<AssemblyProcedureDocumentRecord[]> {
    const q = params.q?.trim();
    return prisma.assemblyProcedureDocument.findMany({
      where: {
        OR: [
          { revisionMetadata: { is: null } },
          { revisionMetadata: { is: { isRevisionHead: true } } }
        ],
        ...(params.includeInactive ? {} : { isActive: true }),
        ...(q
          ? {
              name: {
                contains: q,
                mode: 'insensitive'
              }
            }
          : {})
      },
      include: this.includePages,
      orderBy: [{ updatedAt: 'desc' }, { name: 'asc' }],
      take: Math.min(Math.max(params.limit ?? 100, 1), 200)
    });
  }

  async listSummary(params: {
    includeInactive?: boolean;
    q?: string;
    limit?: number;
    pageImportOffset?: number;
  }): Promise<AssemblyProcedureDocumentSummary[]> {
    const q = params.q?.trim();
    const forPageImport = params.pageImportOffset !== undefined;
    const importPublishedRevisions = forPageImport ? await prisma.assemblyProcedureDocumentRevision.findMany({
      where: {
        isRevisionHead: false,
        document: { status: 'PUBLISHED', isActive: true },
        revisionRoot: { revisionRoots: { some: { isRevisionHead: true, document: { status: 'DRAFT' } } } }
      },
      distinct: ['revisionRootId'],
      orderBy: { revisionNumber: 'desc' },
      select: { documentId: true }
    }) : [];
    const documents = await prisma.assemblyProcedureDocument.findMany({
      where: {
        OR: [
          { revisionMetadata: { is: null } },
          { revisionMetadata: { is: { isRevisionHead: true } } },
          ...(importPublishedRevisions.length ? [{ id: { in: importPublishedRevisions.map(revision => revision.documentId) } }] : [])
        ],
        ...(params.includeInactive ? {} : { isActive: true }),
        ...(q
          ? { name: { contains: q, mode: 'insensitive' } }
          : {})
      },
      include: procedureDocumentListInclude,
      orderBy: [{ updatedAt: 'desc' }, { name: 'asc' }, { id: 'asc' }],
      skip: params.pageImportOffset,
      take: Math.min(Math.max(params.limit ?? 100, 1), 200)
    });
    const documentIds = documents.map((document) => document.id);
    if (documentIds.length === 0) return [];

    // Match getReferenceUsage: direct references always count, root references
    // also belong to the latest active published revision (not a revision draft).
    const rootIds = [...new Set(documents.flatMap(document => document.revisionMetadata ? [document.revisionMetadata.revisionRootId] : []))];
    const [manualAssignments, publishedRevisions] = await Promise.all([
      prisma.procedureManualAssignment.findMany({
        where: { assemblyProcedureDocumentId: { in: [...new Set([...documentIds, ...rootIds])] } },
        include: { process: { select: { name: true } } },
        orderBy: [{ modelCodeKey: 'asc' }, { processId: 'asc' }, { sortOrder: 'asc' }]
      }),
      rootIds.length && !forPageImport ? prisma.assemblyProcedureDocumentRevision.findMany({
        where: { revisionRootId: { in: rootIds }, document: { status: 'PUBLISHED', isActive: true } },
        orderBy: { revisionNumber: 'desc' },
        select: { revisionRootId: true, documentId: true }
      }) : Promise.resolve([])
    ]);
    const latestPublishedByRoot = new Map<string, string>();
    for (const revision of publishedRevisions) {
      if (!latestPublishedByRoot.has(revision.revisionRootId)) latestPublishedByRoot.set(revision.revisionRootId, revision.documentId);
    }
    // The picker lists versions individually. Root assignments identify the
    // manual's model/process for those versions, including revision drafts.
    const versionIdsByRoot = new Map<string, string[]>();
    if (forPageImport) {
      for (const { id, revisionMetadata } of documents) {
        if (!revisionMetadata || revisionMetadata.revisionRootId === id) continue;
        const ids = versionIdsByRoot.get(revisionMetadata.revisionRootId) ?? [];
        ids.push(id);
        versionIdsByRoot.set(revisionMetadata.revisionRootId, ids);
      }
    }
    const assignmentsByDocument = new Map<string, typeof manualAssignments>();
    for (const assignment of manualAssignments) {
      const directId = assignment.assemblyProcedureDocumentId!;
      const ids = new Set([directId, latestPublishedByRoot.get(directId), ...(versionIdsByRoot.get(directId) ?? [])]);
      for (const id of ids) {
        if (!id) continue;
        const assignments = assignmentsByDocument.get(id) ?? [];
        assignments.push(assignment);
        assignmentsByDocument.set(id, assignments);
      }
    }

    const templateReferences = await prisma.assemblyTemplate.findMany({
      where: {
        OR: [
          { procedureDocumentId: { in: documentIds } },
          {
            procedureItems: {
              some: { assemblyProcedureDocumentId: { in: documentIds } }
            }
          },
          {
            procedureSteps: {
              some: { assemblyProcedureDocumentId: { in: documentIds } }
            }
          }
        ]
      },
      select: {
        id: true,
        isActive: true,
        procedureDocumentId: true,
        procedureItems: {
          where: { assemblyProcedureDocumentId: { in: documentIds } },
          select: { assemblyProcedureDocumentId: true }
        },
        procedureSteps: {
          where: { assemblyProcedureDocumentId: { in: documentIds } },
          select: { assemblyProcedureDocumentId: true }
        }
      }
    });
    const totalTemplateIdsByDocument = new Map<string, Set<string>>();
    const activeTemplateIdsByDocument = new Map<string, Set<string>>();
    for (const template of templateReferences) {
      const referencedDocumentIds = new Set([
        template.procedureDocumentId,
        ...template.procedureItems
          .map((item) => item.assemblyProcedureDocumentId)
          .filter((id): id is string => id != null),
        ...template.procedureSteps
          .map((step) => step.assemblyProcedureDocumentId)
          .filter((id): id is string => id != null)
      ]);
      for (const documentId of referencedDocumentIds) {
        if (!documentIds.includes(documentId)) continue;
        const totalIds = totalTemplateIdsByDocument.get(documentId) ?? new Set<string>();
        totalIds.add(template.id);
        totalTemplateIdsByDocument.set(documentId, totalIds);
        if (template.isActive) {
          const activeIds = activeTemplateIdsByDocument.get(documentId) ?? new Set<string>();
          activeIds.add(template.id);
          activeTemplateIdsByDocument.set(documentId, activeIds);
        }
      }
    }

    return documents.map((document) => ({
      ...document,
      manualAssignments: (assignmentsByDocument.get(document.id) ?? []).map(assignment => ({
        modelCode: assignment.modelCode, modelCodeKey: assignment.modelCodeKey,
        processId: assignment.processId, processName: assignment.process.name
      })),
      activeTemplateCount: activeTemplateIdsByDocument.get(document.id)?.size ?? 0,
      totalTemplateCount: totalTemplateIdsByDocument.get(document.id)?.size ?? 0
    }));
  }

  async getById(id: string, options: { includeInactive?: boolean } = {}): Promise<AssemblyProcedureDocumentRecord | null> {
    return prisma.assemblyProcedureDocument.findFirst({
      where: {
        id,
        ...(options.includeInactive ? {} : { isActive: true })
      },
      include: this.includePages
    });
  }

  async create(params: {
    name: string;
    avoidDuplicateName?: boolean;
    pages: Array<{ imageRelativePath: string; asset?: Omit<AssemblyProcedureAssetMetadata, 'kind'> & { kind?: 'SOURCE' } }>;
    sourceAsset?: AssemblyProcedureAssetMetadata;
    source?: {
      sourceType: 'GMAIL';
      gmailMessageId: string;
      sourceAttachmentName: string;
      gmailInternalDateMs: number;
      gmailDedupeKey: string;
    } | { sourceType: 'MANUAL'; sourceAttachmentName: string };
  }, transaction?: Prisma.TransactionClient): Promise<AssemblyProcedureDocumentRecord> {
    const name = params.name.trim();
    if (!name) {
      throw new ApiError(400, '手順書名が必要です');
    }
    if (params.pages.length === 0) {
      throw new ApiError(400, '手順書ページが必要です');
    }
    for (const page of params.pages) {
      if (!page.imageRelativePath.startsWith('/api/storage/assembly-procedure-images/')) {
        throw new ApiError(400, '組立手順書画像の保存パスが不正です');
      }
    }
    const sourceAssetByteSize = params.sourceAsset
      ? params.sourceAsset.byteSize ?? params.sourceAsset.size
      : undefined;
    if (params.sourceAsset && (!sourceAssetByteSize || sourceAssetByteSize <= 0)) {
      throw new ApiError(400, '元assetサイズが不正です');
    }

    const create = async (tx: Prisma.TransactionClient) => {
      let savedName = name.slice(0, 200);
      if (params.avoidDuplicateName) {
        // Serialize blank naming across API instances, including the first creation.
        await lockByTextKey(tx, 'assembly-procedure-blank-name');
        let suffix = 1;
        while (await tx.assemblyProcedureDocument.findFirst({ where: { name: savedName }, select: { id: true } })) {
          suffix += 1;
          const tail = `-${suffix}`;
          savedName = `${name.slice(0, 200 - tail.length)}${tail}`;
        }
      }
      const sourceAsset = params.sourceAsset
        ? await tx.assemblyProcedureAsset.create({
            data: {
              kind: params.sourceAsset.kind ?? 'SOURCE',
              storageKey: params.sourceAsset.storageKey,
              sha256: params.sourceAsset.sha256,
              byteSize: sourceAssetByteSize!,
              contentType: params.sourceAsset.contentType,
              originalFileName: params.sourceAsset.originalFileName ?? null,
              width: params.sourceAsset.width ?? null,
              height: params.sourceAsset.height ?? null
            }
          })
        : null;
      const document = await tx.assemblyProcedureDocument.create({
        data: {
          name: savedName,
          imageRelativePath: params.pages[0]!.imageRelativePath,
          status: 'DRAFT',
          ...(params.source
            ? {
                source: {
                  create: {
                    sourceType: params.source.sourceType,
                    sourceAttachmentName: params.source.sourceAttachmentName,
                    ...(params.source.sourceType === 'GMAIL' ? {
                      gmailMessageId: params.source.gmailMessageId,
                      gmailInternalDateMs: BigInt(params.source.gmailInternalDateMs),
                      gmailDedupeKey: params.source.gmailDedupeKey
                    } : {})
                  }
                }
              }
            : {}),
          pages: {
            create: params.pages.map((page, pageIndex) => ({
              pageIndex,
              imageRelativePath: page.imageRelativePath
            }))
          }
        }
      });
      await tx.assemblyProcedureDocumentRevision.create({
        data: {
          documentId: document.id,
          revisionRootId: document.id,
          revisionNumber: 1,
          isRevisionHead: true,
          editVersion: 0,
          sourceAssetId: sourceAsset?.id ?? null
        }
      });
      const result = await tx.assemblyProcedureDocument.findUnique({
        where: { id: document.id },
        include: this.includePages
      });
      if (!result) throw new ApiError(500, '手順書を取得できませんでした');
      return result;
    };
    return transaction ? create(transaction) : runAssemblyTransaction(create);
  }

  async findByGmailDedupeKey(gmailDedupeKey: string): Promise<AssemblyProcedureDocumentRecord | null> {
    const source = await prisma.assemblyProcedureDocumentSourceRecord.findUnique({
      where: { gmailDedupeKey },
      select: {
        document: {
          include: this.includePages
        }
      }
    });
    return source?.document ?? null;
  }

  async rename(id: string, name: string, actor: AssemblyProcedureEditActor = {}, transaction?: Prisma.TransactionClient): Promise<AssemblyProcedureDocumentRecord> {
    const trimmed = name.trim();
    if (!trimmed) {
      throw new ApiError(400, '手順書名が必要です');
    }
    const rename = async (tx: Prisma.TransactionClient) => {
      // Every revision is its own row; rename the whole family so a later publish cannot bring the old name back.
      const family = await tx.$queryRaw<Array<{ id: string }>>`SELECT d.id FROM "AssemblyProcedureDocument" d
        LEFT JOIN "AssemblyProcedureDocumentRevision" r ON r."documentId" = d.id
        WHERE COALESCE(r."revisionRootId", d.id) = (SELECT COALESCE(t."revisionRootId", ${id}) FROM (SELECT ${id}::text AS id) s
          LEFT JOIN "AssemblyProcedureDocumentRevision" t ON t."documentId" = s.id) ORDER BY d.id FOR UPDATE OF d`;
      if (!family.some(row => row.id === id)) throw new ApiError(404, '手順書が見つかりません');
      const leases = new AssemblyProcedureDocumentEditLeaseService();
      for (const row of family) await leases.assertCanWrite(row.id, actor.holderKey ?? null, tx, actor.holderToken ?? null);
      const updated = await Promise.all(family.map(row => tx.assemblyProcedureDocument.update({ where: { id: row.id }, data: { name: trimmed.slice(0, 200) }, include: this.includePages })));
      return updated.find(row => row.id === id)!;
    };
    return transaction ? rename(transaction) : runAssemblyTransaction(rename);
  }

  async resolveApprover(tagUid: string): Promise<KnowledgeReviewEmployee> {
    try {
      return await new PrismaKnowledgeReviewerRepository(prisma).resolve(tagUid, true);
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'KNOWLEDGE_UNKNOWN_EMPLOYEE') throw new ApiError(404, '社員タグが見つかりません', undefined, code);
      if (code === 'KNOWLEDGE_DUPLICATE_TAG') throw new ApiError(409, '社員と計測機器のタグが重複しています', undefined, code);
      if (code === 'KNOWLEDGE_INACTIVE_EMPLOYEE') throw new ApiError(403, '在籍中の社員のみ承認できます', undefined, code);
      if (code === 'KNOWLEDGE_APPROVAL_FORBIDDEN') throw new ApiError(403, 'このタグは承認できません(職位の対応表を確認)', undefined, code);
      throw error;
    }
  }

  async publish(
    id: string,
    options: AssemblyProcedureEditActor & { accessPassword?: string; expectedEditVersion?: number } = {}
  ): Promise<AssemblyProcedureDocumentRecord> {
    await this.accessService.requireAccessPassword(options.accessPassword, options);
    return runAssemblyTransaction(async (tx) => (await this.publishInTransaction(tx, id, options.expectedEditVersion, options)).document);
  }

  async approvePublish(
    id: string,
    options: AssemblyProcedureEditActor & { reviewerTagUid: string; expectedEditVersion: number; comment?: string; actorKey: string }
  ): Promise<AssemblyProcedureDocumentRecord> {
    const reviewer = await this.resolveApprover(options.reviewerTagUid);
    return runAssemblyTransaction(async (tx) => {
      const result = await this.publishInTransaction(tx, id, options.expectedEditVersion, options);
      // Retrying a completed publish is idempotent, just like password publication.
      if (!result.changed) return result.document;
      await tx.procedureManualApproval.create({ data: {
        documentId: id, employeeId: reviewer.id,
        employeeCodeSnapshot: reviewer.employeeCode, employeeNameSnapshot: reviewer.displayName,
        employeeNfcTagUidSnapshot: reviewer.nfcTagUid, employeePositionSnapshot: reviewer.positionName,
        employeeRankSnapshot: reviewer.rank, comment: options.comment ?? null, actorKey: options.actorKey
      } });
      return (await tx.assemblyProcedureDocument.findUnique({ where: { id }, include: this.includePages }))!;
    });
  }

  private async publishInTransaction(tx: Prisma.TransactionClient, id: string, expectedEditVersion?: number, actor: AssemblyProcedureEditActor = {}) {
    // A document that was already published before this request is an idempotent
    // re-run (the pre-lock read mirrors the former pre-transaction check).
    const before = await tx.assemblyProcedureDocument.findUnique({ where: { id }, include: this.includePages });
    if (!before) throw new ApiError(404, '手順書が見つかりません');
    if (before.status === 'PUBLISHED') return { document: before, changed: false };
    // All document mutations and assignment checks serialize on the document row.
    await tx.$queryRaw`SELECT id FROM "AssemblyProcedureDocument" WHERE id = ${id} FOR UPDATE`;
    await new AssemblyProcedureDocumentEditLeaseService().assertCanWrite(id, actor.holderKey ?? null, tx, actor.holderToken ?? null);
    const doc = await tx.assemblyProcedureDocument.findUnique({ where: { id }, include: this.includePages });
    if (!doc) throw new ApiError(404, '手順書が見つかりません');
    if (doc.revisionMetadata) {
      if (expectedEditVersion != null && expectedEditVersion !== doc.revisionMetadata.editVersion) {
        throw new ApiError(409, '手順書overlayが他の編集で更新されています', { currentEditVersion: doc.revisionMetadata.editVersion }, 'ASSEMBLY_PROCEDURE_EDIT_CONFLICT');
      }
      // A document published by another request while we waited for the lock is a
      // conflict, exactly as before the approval flow was added.
      if (!doc.revisionMetadata.isRevisionHead || !doc.isActive || doc.status !== 'DRAFT') {
        throw new ApiError(409, '最新版の改版下書きだけ公開できます');
      }
    } else if (doc.status === 'PUBLISHED') {
      return { document: doc, changed: false };
    }
    const document = await tx.assemblyProcedureDocument.update({
      where: { id }, data: { status: 'PUBLISHED', publishedAt: new Date() }, include: this.includePages
    });
    return { document, changed: true };
  }

  async unpublish(id: string, accessPassword?: string, caller: AssemblyProcedureEditActor = {}): Promise<AssemblyProcedureDocumentRecord> {
    await this.accessService.requireAccessPassword(accessPassword, caller);
    return runAssemblyTransaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "AssemblyProcedureDocument" WHERE id = ${id} FOR UPDATE`;
      const doc = await tx.assemblyProcedureDocument.findUnique({ where: { id }, include: this.includePages });
      if (!doc) throw new ApiError(404, '手順書が見つかりません');
      if (doc.status === 'DRAFT') return doc;
      const usage = await this.getReferenceUsage(id, tx);
      if (usage.inProcedureManualAssignment) throw new ApiError(409, this.buildInUseMessage(usage));
      if (doc.revisionMetadata) {
        throw new ApiError(409, '版管理対象の公開済み手順書は公開取消できません。改版を作成してください');
      }
      if (this.isReferenced(usage)) throw new ApiError(409, this.buildInUseMessage(usage));
      return tx.assemblyProcedureDocument.update({
        where: { id }, data: { status: 'DRAFT', publishedAt: null }, include: this.includePages
      });
    });
  }

  async getReferenceUsage(
    id: string,
    tx?: Prisma.TransactionClient
  ): Promise<AssemblyProcedureDocumentReferenceUsage> {
    const db = tx ?? prisma;
    const counts = await Promise.all(referenceUsageDefinitions.map(({ countQuery }) => countQuery(db, id)));
    // Every declared key has exactly one count in the same order.
    const usage = Object.fromEntries(referenceUsageDefinitions.map(({ key }, index) => [key, counts[index] > 0])) as AssemblyProcedureDocumentReferenceUsage;
    // Protect the published revision currently shown by an assigned root, while
    // allowing older revisions to retain the existing cleanup policy.
    if (!usage.inProcedureManualAssignment) {
      const revision = await db.assemblyProcedureDocumentRevision.findUnique({
        where: { documentId: id }, select: { revisionRootId: true }
      });
      if (revision && revision.revisionRootId !== id) {
        const latest = await db.assemblyProcedureDocumentRevision.findFirst({
          where: { revisionRootId: revision.revisionRootId, document: { status: 'PUBLISHED', isActive: true } },
          orderBy: { revisionNumber: 'desc' }, select: { documentId: true }
        });
        if (latest?.documentId === id) {
          usage.inProcedureManualAssignment = await db.procedureManualAssignment.count({
            where: { assemblyProcedureDocumentId: revision.revisionRootId }
          }) > 0;
        }
      }
    }
    return usage;
  }

  isReferenced(usage: AssemblyProcedureDocumentReferenceUsage): boolean {
    return referenceUsageDefinitions.some(({ key }) => usage[key]);
  }

  buildInUseMessage(usage: AssemblyProcedureDocumentReferenceUsage): string {
    return referenceUsageByPriority.find(({ key }) => usage[key])?.inUseMessage
      ?? '使用中の手順書は公開取り消しできません';
  }

  async deleteIfUnused(id: string, actor: AssemblyProcedureEditActor = {}): Promise<'deleted' | 'not_found' | 'in_use'> {
    const imagePaths: string[] = [];
    const assetIds: string[] = [];
    const outcome = await runAssemblyTransaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "AssemblyProcedureDocument"
        WHERE id = ${id}
        FOR UPDATE
      `;
      if (locked.length === 0) return 'not_found' as const;
      await new AssemblyProcedureDocumentEditLeaseService().assertCanWrite(id, actor.holderKey ?? null, tx, actor.holderToken ?? null);

      const doc = await tx.assemblyProcedureDocument.findUnique({
        where: { id },
        select: {
          imageRelativePath: true,
          pages: { select: { imageRelativePath: true } },
          status: true,
          revisionMetadata: {
            select: {
              isRevisionHead: true,
              supersedesDocumentId: true,
              sourceAssetId: true
            }
          },
          overlayElements: {
            where: { kind: 'IMAGE' },
            select: { assetId: true }
          },
          ownedAssets: { select: { id: true } }
        }
      });
      if (!doc) return 'not_found' as const;

      if (await tx.procedureVideoLink.count({ where: { assemblyProcedureDocumentId: id } })) {
        throw new ApiError(409, '動画が紐づいている手順書は削除できません');
      }
      const usage = await this.getReferenceUsage(id, tx);
      if (this.isReferenced(usage)) return 'in_use' as const;

      // A revision head is the stable editing/publishing target. The generic
      // delete endpoint must not remove it and leave a series without a head;
      // revision DRAFTs use the authenticated discard operation instead. A
      // root DRAFT is the one intentional exception and remains deletable
      // when it has no external references.
      if (
        doc.revisionMetadata?.isRevisionHead &&
        (doc.revisionMetadata.supersedesDocumentId || doc.status === 'PUBLISHED')
      ) {
        return 'in_use' as const;
      }

      assetIds.push(...collectAssemblyProcedureAssetIds({
        sourceAssetId: doc.revisionMetadata?.sourceAssetId,
        overlayAssetIds: doc.overlayElements.map((element) => element.assetId),
        ownedAssetIds: doc.ownedAssets.map((asset) => asset.id)
      }));

      // A self-referencing root revision row uses ON DELETE RESTRICT for the
      // root pointer. Remove that sidecar first; the root document is allowed
      // to be deleted only for the draft exception above.
      if (doc.revisionMetadata && !doc.revisionMetadata.supersedesDocumentId) {
        await tx.assemblyProcedureDocumentRevision.delete({ where: { documentId: id } });
      }

      await tx.assemblyProcedureDocument.delete({ where: { id } });
      const candidates = [...doc.pages.map((page) => page.imageRelativePath), doc.imageRelativePath];
      for (const path of candidates) {
        if (imagePaths.includes(path)) continue;
        const [pageRefs, documentRefs] = await Promise.all([
          tx.assemblyProcedureDocumentPage.count({ where: { imageRelativePath: path } }),
          tx.assemblyProcedureDocument.count({ where: { imageRelativePath: path } })
        ]);
        if (pageRefs === 0 && documentRefs === 0) imagePaths.push(path);
      }
      return 'deleted' as const;
    });

    if (outcome === 'deleted') {
      try {
        // These IDs were detached by the just-committed document deletion.
        // The GC rechecks all DB references and active-DRAFT ownership, so
        // exact candidates may be collected immediately; broad maintenance
        // GC retains its normal age safeguard.
        await this.assetGc.collect({ candidateAssetIds: assetIds, minAgeMs: 0 });
      } catch (err) {
        logger.warn({ err, id, assetIds }, 'assembly_procedure_asset_gc_after_document_delete_failed');
      }
      for (const imageRelativePath of imagePaths) {
        try {
          await AssemblyProcedureImageStorage.deleteImage(imageRelativePath);
        } catch (err) {
          logger.warn({ err, id, imageRelativePath }, 'assembly_procedure_document_image_delete_failed');
        }
      }
    }
    return outcome;
  }

  async deleteImageIfUnused(imageRelativePath: string): Promise<void> {
    const [documentCount, pageCount] = await Promise.all([
      prisma.assemblyProcedureDocument.count({ where: { imageRelativePath } }),
      prisma.assemblyProcedureDocumentPage.count({ where: { imageRelativePath } })
    ]);
    if (documentCount === 0 && pageCount === 0) {
      await AssemblyProcedureImageStorage.deleteImage(imageRelativePath).catch(() => undefined);
    }
  }

  static toStatusDto(status: AssemblyProcedureDocumentStatus): 'draft' | 'published' {
    return status === 'PUBLISHED' ? 'published' : 'draft';
  }
}
