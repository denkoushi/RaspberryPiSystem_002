import { resolvePieceOverrideBase } from '../grinding-planning-board/piece-override-base.js';
import { deletePieceBoardRecords } from './piece-board-records.js';
import { readSameModelResourceGroups, sameModelResourceCds, representativeResourceCd } from '../same-model-resource-resolver.js';
import type { SessakuPieceOpsConfigureRequest, SessakuPieceOpsClearRequest, SessakuPiecesMutationResponse } from '@raspi-system/shared-types';
import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { getGrindingPlanningBoardResourceCapacity } from '../grinding-planning-board-resource-capacity.service.js';
import { getGrindingPlanningBoardResourceMinutes, requireMinutesExpectation, saveGrindingPlanningBoardResourcePartMinutes } from '../grinding-planning-board-resource-minutes.service.js';
import { runSessakuPieceOperation, type PieceAuditContext } from './piece-audit.js';
import { sessakuPieceIdFromItemId, resolveSessakuPieceItemKeys, sessakuPieceParentItemId, sessakuPieceItemIds } from './piece-key.js';
import { replaceSiteItems, flushSiteItems, inheritReplacementPlacement } from './piece-lane-writes.js';
import { rememberPieceHistory } from './piece-op-splits.js';
import { sessakuPieceOpsConfigureSchema, sessakuPieceOpsClearSchema } from './sessaku-pieces.schemas.js';
import type { PieceOpSplitDependencies } from './sessaku-pieces.service.js';
import { isPlanningBoardUnitSplitEnabled } from '@raspi-system/shared-types';

type Request = (SessakuPieceOpsConfigureRequest | SessakuPieceOpsClearRequest) & { siteKey: string; audit?: PieceAuditContext };

export async function mutateSessakuPieceOperationConfiguration(input: Request, dependencies: PieceOpSplitDependencies): Promise<SessakuPiecesMutationResponse> {
  const configure = 'minutes' in input;
  if (configure && input.audit?.boardOperation) requireMinutesExpectation(input);
  const body = configure ? sessakuPieceOpsConfigureSchema.parse(input) : sessakuPieceOpsClearSchema.parse(input);
  const params = { ...input, ...body };
  const pieceId = sessakuPieceIdFromItemId(params.itemId)!;
  const action = configure ? 'op_configure' : 'op_clear';
  if (!params.audit) return runSessakuPieceOperation({ action, siteKey: params.siteKey, pieceIds: [pieceId],
    expectedVersion: params.expectedPieceSetVersion, itemRevision: params.itemRevision },
  (audit) => mutateSessakuPieceOperationConfiguration({ ...params, audit }, dependencies));
  if (configure && process.env.SESSAKU_PIECES_CREATE_ENABLED !== 'true') {
    throw new ApiError(403, '分割作成は無効です', undefined, 'SESSAKU_PIECES_CREATE_DISABLED');
  }
  const key = (await resolveSessakuPieceItemKeys(prisma, [params.itemId])).get(params.itemId)!;
  const { operate, assertCuttingPieceSet, assertRevision, beforeProjections, saveSiteVersions } = dependencies;
  const conflict: PieceOpSplitDependencies['conflict'] = dependencies.conflict;
  return operate({ ...params, lockOperationDefinition: configure, parentItemId: sessakuPieceParentItemId(key) }, async (tx, c) => {
    assertCuttingPieceSet(c.set);
    const item = c.current.pieces.find((candidate) => candidate.itemId === params.itemId);
    const piece = c.set?.pieces.find((candidate) => candidate.id === pieceId);
    assertRevision(item, params.itemRevision, params.itemId);
    if (!item || !piece || !c.set) conflict();
    if (c.external) conflict('EXTERNALLY_COMPLETED_ITEM');
    if (c.set.quantityWarning) conflict('PIECE_QUANTITY_CONFLICT');
    if (configure && piece.isCompleted) conflict('COMPLETED_PIECE');
    if (piece.quantity !== 1) conflict('PIECE_NOT_UNIT');
    const groups = await readSameModelResourceGroups(params.siteKey, tx);
    const resolve = (cd: string) => representativeResourceCd(groups, cd);
    const resourceCds = 'resourceCd' in params ? sameModelResourceCds(groups, params.resourceCd) : [];
    if (configure) {
      const firstSplit = [...(piece.opSplits ?? [])].sort((a, b) => a.fromOpNo - b.fromOpNo)[0];
      if (firstSplit && resolve(firstSplit.leadingSourceResourceCd ?? firstSplit.sourceResourceCd) !== ('resourceCd' in params ? resolve(params.resourceCd) : null)) conflict();
      const capacity = await getGrindingPlanningBoardResourceCapacity({ siteKey: params.siteKey }, tx);
      if (!piece.opSplits?.length && !isPlanningBoardUnitSplitEnabled(item.effectiveResourceCd, capacity.unitSplitEnabledByResource)) conflict('PIECE_NOT_UNIT');
    }
    // Configure units whose leading bars are on any member of the same-model group.
    const targets = configure ? c.set.pieces.filter((candidate) => candidate.quantity === 1 && !candidate.isCompleted && (candidate.id === piece.id
      || resourceCds.includes(c.current.pieces.find((bar) => bar.itemId === `piece:${candidate.id}`)?.effectiveResourceCd ?? '')))
      : 'scope' in params && params.scope === 'set' ? c.set.pieces.filter((candidate) => !candidate.isCompleted) : [piece];
    if (targets.some((candidate) => candidate.isCompleted)) conflict('COMPLETED_PIECE');
    if (configure && (!item.effectiveResourceCd || !('resourceCd' in params) || params.resourceCd !== item.effectiveResourceCd)) conflict();
    if (configure && c.current.pieces.find((bar) => bar.itemId === `piece:${piece.id}`)?.effectiveResourceCd !== ('resourceCd' in params ? params.resourceCd : null)) conflict();
    const removed = targets.flatMap(sessakuPieceItemIds);
    // Only this set's own bars are replaced; later-process lanes are never written here,
    // so leave them out of the projection scope (they were most of the rows read).
    const before = await beforeProjections(tx, c.sites, c.key, removed, [], params.audit, params.dueSource);
    const obsoleteSets = new Map<string, number>();
    let opNos: number[] = [];
    let definition: Parameters<typeof saveGrindingPlanningBoardResourcePartMinutes>[1] | undefined;
    if ('minutes' in params) {
      const settings = await getGrindingPlanningBoardResourceMinutes({ siteKey: params.siteKey }, tx);
      const previous = settings.values.find((value) => value.resourceCd === params.resourceCd && value.fhincd === item.fhincd.trim());
      const previousOps = [...(previous?.ops ?? [])].sort((a, b) => a.opNo - b.opNo);
      opNos = previousOps.slice(0, params.minutes.length).map((op) => op.opNo);
      while (opNos.length < params.minutes.length) {
        const nextNo = Math.max(0, ...opNos) + 1;
        if (nextNo > 20) throw new ApiError(409, '工程番号が上限です。工程を増やせません', undefined, 'OPERATION_NUMBER_LIMIT');
        opNos.push(nextNo);
      }
      const removedOpNos = previousOps.filter((op) => !opNos.includes(op.opNo)).map((op) => op.opNo);
      if (removedOpNos.length && await tx.productionScheduleSessakuPieceOpSplit.findFirst({ where: {
        fromOpNo: { in: removedOpNos }, sourceResourceCd: { in: resourceCds }, pieceId: { notIn: targets.map((target) => target.id) },
        piece: { isCompleted: false, pieceSet: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
          fhincd: { in: [...new Set([c.key.fhincd, ...(c.definitionKeys ?? []).map((key) => key.fhincd)])] } } }
      }, select: { pieceId: true } })) {
        throw new ApiError(409, '別のロットや対象外の台が工程で分かれています。先にまとめてください', undefined, 'OPERATION_SPLIT_IN_USE');
      }
      if (removedOpNos.length) {
        const obsoleteCompletedSplits = await tx.productionScheduleSessakuPieceOpSplit.findMany({ where: {
          fromOpNo: { in: removedOpNos }, sourceResourceCd: { in: resourceCds },
          piece: { isCompleted: true, pieceSet: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
            fhincd: { in: [...new Set([c.key.fhincd, ...(c.definitionKeys ?? []).map((key) => key.fhincd)])] } } }
        }, select: { pieceId: true, fromOpNo: true, piece: { select: { pieceSet: { select: { id: true, version: true } } } } } });
        if (obsoleteCompletedSplits.length) {
          const own = new Set(c.set.pieces.map(piece => piece.id));
          for (const split of obsoleteCompletedSplits) {
            if (own.has(split.pieceId)) continue;
            const { id, version } = split.piece.pieceSet;
            obsoleteSets.set(id, version);
          }
          await tx.productionScheduleSessakuPieceOpSplit.deleteMany({ where: {
            OR: obsoleteCompletedSplits.map(({ pieceId, fromOpNo }) => ({ pieceId, fromOpNo }))
          } });
          await deletePieceBoardRecords(tx, {
            csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
            itemKey: { in: obsoleteCompletedSplits.map(({ pieceId, fromOpNo }) => `pieceops:${pieceId}:${fromOpNo}`) }
          });
        }
      }
      const firstPiece = [...c.set.pieces].sort((a, b) => a.position - b.position)[0];
      const setup = previous?.setupMinutes ?? c.current.pieces.find((bar) => bar.itemId === `piece:${firstPiece?.id}`)?.setupMinutes ?? 0;
      const sameCount = previousOps.length === params.minutes.length;
      const ops = params.minutes.map((minutes, index) => {
        const previousOp = previousOps.find((op) => op.opNo === opNos[index]);
        return { opNo: opNos[index], minutes, setupMinutes: sameCount
          ? previousOp!.setupMinutes ?? null : index === 0 ? setup : 0 };
      });
      definition = { siteKey: params.siteKey, resourceCd: params.resourceCd,
        fhincd: item.fhincd, perUnitMinutes: params.minutes.reduce((sum, value) => sum + value, 0),
        setupMinutes: ops.reduce((sum, op) => sum + (op.setupMinutes ?? 0), 0), ops,
        expectedSettingsVersion: params.expectedSettingsVersion, expectedOpIds: params.expectedOpIds, expectedMinutes: params.expectedMinutes };
    }
    for (const target of targets) {
      const headId = `piece:${target.id}`;
      const targetResourceCd = c.current.pieces.find((bar) => bar.itemId === headId)?.effectiveResourceCd ?? item.effectiveResourceCd!;
      const oldIds = sessakuPieceItemIds(target);
      const boundaries = [...(target.opSplits ?? [])].sort((a, b) => a.fromOpNo - b.fromOpNo);
      await tx.productionScheduleSessakuPieceOpSplit.deleteMany({ where: { pieceId: target.id } });
      if (opNos.length > 1) await tx.productionScheduleSessakuPieceOpSplit.createMany({ data: opNos.slice(1).map((fromOpNo, index) => ({
        pieceId: target.id, fromOpNo, sourceResourceCd: targetResourceCd, leadingSourceResourceCd: index === 0 ? targetResourceCd : null
      })) });
      const newIds = [headId, ...opNos.slice(1).map((opNo) => `pieceops:${target.id}:${opNo}`)];
      for (const site of c.sites) {
        // Clearing only removes suffix bars, preserving the head's placement on every site.
        const state = before.get(site)!;
        if (!configure) await replaceSiteItems(tx, c.key, state, site, oldIds.filter((id) => id !== headId), [], params.audit, headId);
        else {
          // Replace each old interval separately so moved intervals keep this site's placement.
          for (const oldId of oldIds) {
            const replacements = newIds.filter((id, index) => {
              const boundary = boundaries.filter((split) => split.fromOpNo <= opNos[index]).at(-1);
              return (index === 0 || !boundary ? headId : `pieceops:${target.id}:${boundary.fromOpNo}`) === oldId;
            });
            const original = state.pieces.find((bar) => bar.itemId === oldId);
            const inherited = resolvePieceOverrideBase(state.overrides, oldId, sessakuPieceParentItemId(c.key));
            const boundary = boundaries[oldIds.indexOf(oldId) - 1]?.fromOpNo;
            const mergeInto = !replacements.length && boundary != null
              ? newIds.filter((_, index) => opNos[index]! < boundary).at(-1) ?? headId
              : undefined;
            await replaceSiteItems(tx, c.key, state, site, [oldId], replacements, params.audit, mergeInto);
            if (original) for (const id of replacements) inheritReplacementPlacement(state, site, id, original, inherited);
          }
        }
      }
    }
    // Reconcile against the new intervals: old source ranges may retain obsolete evidence or close a unit too early.
    if (definition) {
      if (c.currentSettingsVersion === undefined) throw new Error('Missing minutes source lock');
      const saved = await saveGrindingPlanningBoardResourcePartMinutes(tx, definition, c.definitionKeys, c.currentSettingsVersion, params.audit?.boardOperation);
      if (params.audit?.boardOperation) {
        const snapshot = await getGrindingPlanningBoardResourceMinutes({ siteKey: params.siteKey }, tx);
        c.resourceMinutes = { ...snapshot, previousSettingsVersion: saved.previousSettingsVersion,
          savedOpIds: saved.ops.map(op => op.id), savedOpNos: saved.ops.map(op => op.opNo), savedMinutes: saved.minutes };
      }
    }
    // Completed bars/hidden sites may be outside the unfinished lane writer.
    const obsolete = removed.filter((id) => id.startsWith('pieceops:') && (!configure || !opNos.slice(1).some((opNo) => id.endsWith(`:${opNo}`))));
    if (obsolete.length) await deletePieceBoardRecords(tx, {
      csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, itemKey: { in: obsolete }
    });
    await tx.productionScheduleSessakuPieceSet.update({ where: { id: c.set.id }, data: { version: { increment: 1 } } });
    // Definition reconciliation may already have advanced some of these sets.
    const unchanged = [...obsoleteSets].map(([id, version]) => ({ id, version }));
    for (let i = 0; i < unchanged.length; i += 300) {
      await tx.productionScheduleSessakuPieceSet.updateMany({
        where: { OR: unchanged.slice(i, i + 300) }, data: { version: { increment: 1 } }
      });
    }
    await rememberPieceHistory(tx, c.key);
    await flushSiteItems(tx, before, params.audit);
    await saveSiteVersions(tx, before);
    Object.assign(params.audit!, { pieceIds: targets.map((target) => target.id), afterJson: { action, opNos, scope: 'scope' in params ? params.scope : 'set' } });
  });
}
