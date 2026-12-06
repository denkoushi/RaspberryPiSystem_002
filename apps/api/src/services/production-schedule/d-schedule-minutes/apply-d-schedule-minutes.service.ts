import { isDeepStrictEqual } from 'node:util';
import { Prisma } from '@prisma/client';

import { env } from '../../../config/env.js';
import { lockByTextKey } from '../../../lib/advisory-lock.js';
import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { readWinnerRowsByFseibans } from '../grinding-planning-board/source.js';
import { asRowData, valueAsString } from '../grinding-planning-board/shared.js';
import type { DScheduleMinutesParseResult, DScheduleMinutesWarning } from './parse-d-schedule-minutes.js';
import type { DScheduleMinutesMetrics } from './import-summary.js';
import { isMachineSectionAssigned } from './machine-section-assignee.js';
import type { DScheduleMinutesKind } from './minutes-kind.js';
import { autoRegisterDScheduleMinutes } from './auto-register-d-schedule-minutes.service.js';

export type DScheduleMinutesRunMetadata = {
  gmailMessageId: string;
  kind?: DScheduleMinutesKind;
  subject: string;
  filename: string;
  receivedAt: Date;
  originalFilePath?: string | null;
};

export class DScheduleMinutesComparisonError extends Error {}

type ComparisonThresholds = {
  minSeibanRatio: number;
  largeChangeDays: number;
  maxLargeChangeRatio: number;
  minCompared: number;
};

function readablePartsDate(value: string | null): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
}

/** Persist the parsed file atomically before changing either board's registration. */
export async function applyDScheduleMinutes(input: {
  result: Extract<DScheduleMinutesParseResult, { ok: true }>;
  metadata: DScheduleMinutesRunMetadata;
  thresholds?: Partial<ComparisonThresholds>;
}) {
  const kind = input.metadata.kind ?? 'D_COMPANY';
  const thresholds: ComparisonThresholds = {
    minSeibanRatio: env.D_SCHEDULE_MINUTES_MIN_SEIBAN_RATIO,
    largeChangeDays: env.D_SCHEDULE_MINUTES_LARGE_CHANGE_DAYS,
    maxLargeChangeRatio: env.D_SCHEDULE_MINUTES_MAX_LARGE_CHANGE_RATIO,
    minCompared: env.D_SCHEDULE_MINUTES_MIN_COMPARED,
    ...input.thresholds
  };
  const run = await prisma.$transaction(async (tx) => {
    // Serialize apply/registration operations for this single dashboard.
    await lockByTextKey(tx, 'd-schedule-minutes');
    const existingRun = await tx.productionScheduleDScheduleMinutesImportRun.findUnique({
      where: { gmailMessageId_kind: { gmailMessageId: input.metadata.gmailMessageId, kind } }
    });
    if (existingRun) return existingRun;
    const warnings: DScheduleMinutesWarning[] = [...input.result.warnings];
    const metrics: DScheduleMinutesMetrics = { seibansRead: new Set(input.result.blocks.flatMap((block) => [block.seiban, ...block.aliasSeibans])).size, dateChanged: 0, unchanged: 0, registeredSeibans: [], unregisteredSeibans: [] };
    const meetingDate = new Date(`${input.result.meetingDate}T00:00:00.000Z`);
    const previousRun = await tx.productionScheduleDScheduleMinutesImportRun.findFirst({
      where: { kind, status: 'SUCCESS', meetingDate: { lt: meetingDate } },
      orderBy: [{ meetingDate: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }]
    });
    const previousMetrics = (previousRun?.autoRegisteredSeibans as { metrics?: DScheduleMinutesMetrics } | null)?.metrics;
    if (previousMetrics && metrics.seibansRead < thresholds.minSeibanRatio * previousMetrics.seibansRead) {
      throw new DScheduleMinutesComparisonError(`前回より製番が大きく減りました: 前回${previousMetrics.seibansRead}件, 今回${metrics.seibansRead}件`);
    }
    // Read and compare every distinct key before the first write, under the same lock.
    const targets = [];
    const seen = new Set<string>();
    let compared = 0;
    let largeChanges = 0;
    for (const block of input.result.blocks) {
      for (const fseiban of [block.seiban, ...block.aliasSeibans]) {
        if (seen.has(fseiban)) continue;
        seen.add(fseiban);
        const scope = { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban };
        const previous = await tx.productionScheduleDScheduleMinutes.findUnique({
          where: { csvDashboardId_fseiban: scope }, include: { sourceRun: { select: { meetingDate: true, kind: true } } }
        });
        const incomingDate = readablePartsDate(block.partsCompleteDate);
        targets.push({ block, fseiban, scope, previous, incomingDate });
        if (previousRun && previous?.sourceRun.kind === kind && previous.partsCompleteDate && incomingDate) {
          compared += 1;
          if (Math.abs(incomingDate.getTime() - previous.partsCompleteDate.getTime()) >= thresholds.largeChangeDays * 86400000) {
            largeChanges += 1;
            warnings.push({ code: 'LARGE_DUE_CHANGE', seiban: fseiban, cell: `B${block.sourceRow}`,
              rawText: `${previous.partsCompleteDate.toISOString().slice(0, 10)}→${block.partsCompleteDate}` });
          }
        }
      }
    }
    if (compared >= thresholds.minCompared && largeChanges / compared > thresholds.maxLargeChangeRatio) {
      throw new DScheduleMinutesComparisonError(`${thresholds.largeChangeDays}日以上変わった製番が多すぎます: ${largeChanges}/${compared}件`);
    }
    const created = await tx.productionScheduleDScheduleMinutesImportRun.create({
      data: {
        ...input.metadata,
        kind,
        meetingDate,
        status: 'APPLIED',
        warnings: [],
        autoRegisteredSeibans: { planningBoards: {}, searchHistory: [], metrics }
      }
    });
    // Membership survives skipped latest-value writes and later files that omit a seiban.
    const membershipSeibans = new Set([
      ...input.result.blocks.flatMap((block) => [block.seiban, ...block.aliasSeibans]),
      ...input.result.warnings.flatMap((warning) => warning.seiban ? [warning.seiban] : [])
    ]);
    const previousKindDates = new Map<string, Date>();
    for (const fseiban of membershipSeibans) {
      const scope = { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban, kind };
      const previous = await tx.productionScheduleDScheduleMinutesKindMembership.findUnique({
        where: { csvDashboardId_fseiban_kind: scope }
      });
      if (previous) previousKindDates.set(fseiban, previous.lastMeetingDate);
      if (previous && previous.lastMeetingDate > meetingDate) continue;
      const values = { lastSourceRunId: created.id, lastMeetingDate: meetingDate };
      await tx.productionScheduleDScheduleMinutesKindMembership.upsert({
        where: { csvDashboardId_fseiban_kind: scope },
        create: { ...scope, ...values },
        update: values
      });
    }
    const winnerRows = await readWinnerRowsByFseibans(tx,
      input.result.blocks.flatMap((block) => [block.seiban, ...block.aliasSeibans]));
    const scheduled = new Set(winnerRows.map((row) => valueAsString(asRowData(row.rowData), 'FSEIBAN')).filter(Boolean));
    const changedAt = new Date();
    for (const { block, fseiban, scope, previous, incomingDate } of targets) {
      const warn = (code: string) => warnings.push({ code, seiban: fseiban, cell: `B${block.sourceRow}`, rawText: block.rawPartsCompleteText });
      const previousKindDate = previousKindDates.get(fseiban)
        ?? (previous?.sourceRun.kind === kind ? previous.sourceRun.meetingDate : undefined);
      const sameKindStale = previousKindDate !== undefined && previousKindDate > meetingDate;
      const applyParts = !sameKindStale && (!previous || previous.sourceRun.meetingDate <= meetingDate);
      const applyDCompany = kind === 'D_COMPANY' && !sameKindStale;
      if (!scheduled.has(fseiban)) warn('NOT_IN_SCHEDULE');
      // STALE_FILE means the entire row was skipped, not a successful D-only update.
      if (!applyParts && !applyDCompany) {
        if (!warnings.some((warning) => warning.code === 'STALE_FILE' && warning.seiban === fseiban)) warn('STALE_FILE');
        continue;
      }
      if (!previous && await tx.productionScheduleSeibanDueDate.findUnique({ where: { csvDashboardId_fseiban: scope } })) {
        warn('MANUAL_DUE_EXISTS_FIRST_TIME');
      }
      if (block.partsCompleteDate && !incomingDate) warn('UNREADABLE_DATE');
      const partsCompleteDate = applyParts ? incomingDate ?? previous?.partsCompleteDate ?? null : previous?.partsCompleteDate ?? null;
      const dateChanged = (previous?.partsCompleteDate?.getTime() ?? null) !== (partsCompleteDate?.getTime() ?? null);
      if (!previous?.partsCompleteDate && partsCompleteDate) {
        (metrics.firstPartsCompleteDateFseibans ??= []).push(fseiban);
      }
      if (dateChanged) metrics.dateChanged += 1;
      else metrics.unchanged += 1;
      const dCompanyValues = {
        assignees: applyDCompany ? block.assignees : previous?.assignees ?? [],
        assigneesKnown: applyDCompany ? input.result.assigneeColumnFound : previous?.assigneesKnown ?? false,
        outsourceMarks: applyDCompany ? block.outsourceMarks : previous?.outsourceMarks ?? [],
        surfaceSendOutDates: applyDCompany ? block.surfaceSendOutDates : previous?.surfaceSendOutDates ?? [],
        memo: applyDCompany ? block.memo : previous?.memo ?? null
      };
      if (applyDCompany && previous?.assigneesKnown && dCompanyValues.assigneesKnown &&
          !isMachineSectionAssigned(previous.assignees) && isMachineSectionAssigned(dCompanyValues.assignees)) {
        (metrics.machineSectionAssignedFseibans ??= []).push(fseiban);
      }
      const partsValues = {
        partsCompleteDate,
        rawPartsCompleteText: applyParts ? block.rawPartsCompleteText : previous?.rawPartsCompleteText ?? null,
        sourceRow: applyParts ? block.sourceRow : previous!.sourceRow,
        isAlias: applyParts ? fseiban !== block.seiban : previous!.isAlias,
        aliasOf: applyParts ? (fseiban !== block.seiban ? block.seiban : null) : previous!.aliasOf
      };
      const values = { ...dCompanyValues, ...partsValues };
      // Identical content still advances the shared meeting date so an older file cannot win later.
      const unchanged = previous && !dateChanged &&
        isDeepStrictEqual(previous.assignees, values.assignees) && previous.assigneesKnown === values.assigneesKnown &&
        JSON.stringify(previous.outsourceMarks) === JSON.stringify(values.outsourceMarks) &&
        isDeepStrictEqual(previous.surfaceSendOutDates, values.surfaceSendOutDates) &&
        previous.memo === values.memo && previous.rawPartsCompleteText === values.rawPartsCompleteText &&
        previous.sourceRow === values.sourceRow && previous.isAlias === values.isAlias && previous.aliasOf === values.aliasOf;
      if (unchanged && !(applyParts && previous.sourceRun.meetingDate < meetingDate)) continue;
      await tx.productionScheduleDScheduleMinutes.upsert({
        where: { csvDashboardId_fseiban: scope },
        create: { ...scope, ...values, surfaceSendOutDates: values.surfaceSendOutDates as Prisma.InputJsonValue, sourceRunId: created.id, excelChangedAt: changedAt },
        update: {
          ...(applyDCompany ? { ...dCompanyValues, surfaceSendOutDates: dCompanyValues.surfaceSendOutDates as Prisma.InputJsonValue } : {}),
          ...(applyParts ? { ...partsValues, sourceRunId: created.id } : {}),
          ...(dateChanged ? { excelChangedAt: changedAt } : {})
        }
      });
    }
    return tx.productionScheduleDScheduleMinutesImportRun.update({
      where: { id: created.id }, data: { warnings: warnings as Prisma.InputJsonValue[], autoRegisteredSeibans: { planningBoards: {}, searchHistory: [], metrics } }
    });
  }, { timeout: 30000 });
  if (run.status !== 'SUCCESS') {
    await autoRegisterDScheduleMinutes({ runId: run.id, blocks: input.result.blocks });
  }
  return prisma.productionScheduleDScheduleMinutesImportRun.findUniqueOrThrow({ where: { id: run.id } });
}
