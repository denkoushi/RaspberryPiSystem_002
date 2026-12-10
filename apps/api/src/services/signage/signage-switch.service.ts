import { Prisma, type SignageSchedule } from '@prisma/client';
import { z } from 'zod';

import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';

import { repairLegacyScheduleTargets } from './schedule-targets.js';

import type { SignageLayoutConfig } from './signage-layout.types.js';
import type { SignageService } from './signage.service.js';

const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const builtinNames = {
  loans: '持出一覧',
  self_inspection_machine_board: '自主検査 部品別進捗',
  kiosk_leader_order_cards: '順位ボード・資源CDカード',
  kiosk_progress_overview: 'キオスク進捗一覧',
  mobile_placement_parts_shelf_grid: '配膳 部品棚 9枠',
};

export const signageThumbnailKind = z.enum(['web_page', 'pdf', 'csv_dashboard', 'visualization', 'chat']);
export const signageBuiltinKind = z.enum(Object.keys(builtinNames) as Array<keyof typeof builtinNames>);

export const signageSwitchSchema = z.object({
  contents: z.array(z.union([
    z.object({ type: signageThumbnailKind, id: z.string().guid() }).strict(),
    z.object({
      type: z.literal('builtin'),
      kind: signageBuiltinKind,
      scheduleId: z.string().guid().optional(),
    }).strict(),
  ])).min(1).max(100),
  when: z.discriminatedUnion('always', [
    z.object({ always: z.literal(true) }),
    z.object({ always: z.literal(false), dayOfWeek: z.array(z.number().int().min(0).max(6)).min(1).max(7), startTime: time, endTime: time }),
  ]),
  startsOn: z.iso.date().nullish(),
  endsOn: z.iso.date().nullish(),
  displaySeconds: z.literal([30, 60, 120]),
  clientDeviceIds: z.array(z.string().guid()).min(1).max(500),
}).refine(({ when }) => when.always || when.startTime < when.endTime, { path: ['when'], message: '終わりの時刻は、始まりより後にしてください' })
  .refine(({ startsOn, endsOn }) => !startsOn || !endsOn || startsOn <= endsOn, { path: ['endsOn'], message: '終わりの日は、始まりの日以降にしてください' });

type SwitchInput = z.infer<typeof signageSwitchSchema>;
type Content = SwitchInput['contents'][number];
type CatalogFilters = Partial<Record<z.infer<typeof signageThumbnailKind>, string[]>>;

function loadCatalog(db: Prisma.TransactionClient, filters?: CatalogFilters) {
  const ids = (kind: keyof CatalogFilters) => filters ? { in: filters[kind] ?? [] } : undefined;
  return Promise.all([
    db.signageWebCapture.findMany({
      where: { enabled: true, id: ids('web_page') },
      select: { id: true, name: true, enabled: true, refreshIntervalSeconds: true, lastStatus: true },
      orderBy: { name: 'asc' },
    }),
    db.signagePdf.findMany({
      where: { enabled: true, id: ids('pdf') },
      select: { id: true, name: true, enabled: true, displayMode: true, slideInterval: true },
      orderBy: { name: 'asc' },
    }),
    db.csvDashboard.findMany({
      where: { enabled: true, configType: 'DASHBOARD', id: ids('csv_dashboard') },
      select: { id: true, name: true, enabled: true },
      orderBy: { name: 'asc' },
    }),
    db.visualizationDashboard.findMany({
      where: { enabled: true, id: ids('visualization') },
      select: { id: true, name: true, enabled: true },
      orderBy: { name: 'asc' },
    }),
  ]);
}

export async function listSignageSwitchOptions(signage: SignageService) {
  const [devices, schedules, emergency, [webCaptures, pdfs, csvDashboards, visualizationDashboards]] = await Promise.all([
    prisma.clientDevice.findMany({ where: { isSignage: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    signage.listSchedulesForManagement(),
    signage.getEmergency(),
    loadCatalog(prisma),
  ]);
  const enabled = schedules.filter((schedule) => schedule.enabled);
  const now = new Date();
  const clients = await Promise.all(devices.map(async (device) => ({
    ...device,
    rotation: await signage.getRotationForClient(device.id, now, enabled),
  })));
  return {
    clients, webCaptures, pdfs, csvDashboards, visualizationDashboards, emergencyActive: emergency?.enabled ?? false,
    schedules: schedules.map(({ id, name, enabled, contentType, pdfId, layoutConfig }) => ({ id, name, enabled, contentType, pdfId, layoutConfig })),
  };
}

/** null means the schedule remains unchanged; an empty remainder means disable. */
export function planSignageReplacement(
  targetIds: string[],
  registered: ReadonlySet<string>,
  selectedIds: ReadonlySet<string>,
): string[] | null {
  if (targetIds.length > 0 && !targetIds.some((id) => selectedIds.has(id))) return null;
  const candidates = targetIds.length > 0 ? targetIds : [...registered];
  return candidates.filter((id) => registered.has(id) && !selectedIds.has(id));
}

export function resolveBuiltinLayout(kind: z.infer<typeof signageBuiltinKind>, layout?: Prisma.JsonValue) {
  let config: Prisma.InputJsonObject = kind === 'self_inspection_machine_board'
    ? { targetMode: 'kiosk_active_sessions' } : {};
  if (kind === 'kiosk_progress_overview' || kind === 'kiosk_leader_order_cards') {
    const slots = layout && typeof layout === 'object' && !Array.isArray(layout) ? layout.slots : null;
    const slot = Array.isArray(slots) ? slots.find((entry) =>
      entry && typeof entry === 'object' && !Array.isArray(entry) && entry.kind === kind,
    ) : null;
    const configured = slot && typeof slot === 'object' && !Array.isArray(slot) ? slot.config : null;
    if (!configured || typeof configured !== 'object' || Array.isArray(configured) ||
        typeof configured.deviceScopeKey !== 'string' || !configured.deviceScopeKey.trim()) return null;
    const { resourceCds } = configured;
    if (kind === 'kiosk_leader_order_cards' &&
        (!Array.isArray(resourceCds) || !resourceCds.length || !resourceCds.every((cd) => typeof cd === 'string'))) return null;
    config = configured;
  }
  return { layout: 'FULL', slots: [{ position: 'FULL', kind, config }] } satisfies SignageLayoutConfig;
}

function scheduleContent(
  content: Content,
  catalog: Awaited<ReturnType<typeof loadCatalog>>,
  schedules: ReadonlyMap<string, SignageSchedule>,
): Pick<Prisma.SignageScheduleCreateManyInput, 'name' | 'contentType' | 'pdfId' | 'layoutConfig'> {
  if (content.type === 'builtin') {
    const { kind, scheduleId } = content;
    const layout = resolveBuiltinLayout(kind, scheduleId ? schedules.get(scheduleId)?.layoutConfig : undefined);
    if (!layout) throw new ApiError(400, '選んだボードに設定がありません', undefined, 'INVALID_SIGNAGE_CONTENT');
    return {
      name: builtinNames[kind],
      contentType: 'TOOLS',
      layoutConfig: layout,
    };
  }
  const [web, pdfs, csv, visualization] = catalog;
  const library = { web_page: web, pdf: pdfs, csv_dashboard: csv, visualization };
  if (content.type === 'chat') {
    const schedule = schedules.get(content.id);
    const layout = schedule?.layoutConfig;
    if (schedule && layout && typeof layout === 'object' && !Array.isArray(layout) && (layout.layout === 'CANVAS' || layout.a2ui)) {
      const { name, contentType, pdfId } = schedule;
      return { name, contentType, pdfId, layoutConfig: layout as Prisma.InputJsonObject };
    }
  } else {
    const item = library[content.type].find(({ id }) => id === content.id);
    if (item) {
      const pdf = content.type === 'pdf' ? pdfs.find(({ id }) => id === item.id) : undefined;
      const config: Prisma.InputJsonObject = pdf ? { pdfId: item.id, displayMode: pdf.displayMode, slideInterval: pdf.slideInterval }
        : { [{ web_page: 'webCaptureId', pdf: 'pdfId', csv_dashboard: 'csvDashboardId', visualization: 'visualizationDashboardId' }[content.type]]: item.id };
      return {
        name: item.name,
        contentType: pdf ? 'PDF' : 'TOOLS',
        pdfId: pdf?.id ?? null,
        layoutConfig: { layout: 'FULL', slots: [{ position: 'FULL', kind: content.type, config }] },
      };
    }
  }
  throw new ApiError(400, '選んだ中身を使用できません', undefined, 'INVALID_SIGNAGE_CONTENT');
}

export async function replaceSignageSchedules(input: SwitchInput): Promise<void> {
  const selected = new Set(input.clientDeviceIds);
  const contents = new Map(input.contents.map((item) => [item.type === 'builtin'
    ? `builtin:${item.kind}:${item.scheduleId ?? ''}` : `${item.type}:${item.id}`, item]));
  const { when, startsOn, endsOn, displaySeconds } = input;
  const permanent = when.always && !startsOn && !endsOn;
  const filters: CatalogFilters = {};
  const sourceIds: string[] = [];
  for (const item of contents.values()) {
    if (item.type === 'builtin') {
      if (item.scheduleId) sourceIds.push(item.scheduleId);
    } else if (item.type === 'chat') sourceIds.push(item.id);
    else (filters[item.type] ??= []).push(item.id);
  }
  for (let attempt = 0; ; attempt++) {
    try {
      await prisma.$transaction(async (tx) => {
        const devices = await tx.clientDevice.findMany({ select: { id: true, apiKey: true, isSignage: true } });
        const byId = new Map(devices.map((device) => [device.id, device]));
        const registered = new Set(byId.keys());
        if ([...selected].some((id) => !byId.get(id)?.isSignage)) {
          throw new ApiError(400, 'サイネージ用に登録済みの端末を選んでください', undefined, 'INVALID_SIGNAGE_TARGET');
        }
        if (permanent) await repairLegacyScheduleTargets(tx);
        const source = { id: { in: sourceIds } };
        const schedules = await tx.signageSchedule.findMany({ where: permanent ? { OR: [
          { enabled: true, OR: [{ targetClientDeviceIds: { isEmpty: true } }, { targetClientDeviceIds: { hasSome: [...selected] } }] },
          source,
        ] } : source });
        const byScheduleId = new Map(schedules.map((schedule) => [schedule.id, schedule]));
        const catalog = await loadCatalog(tx, filters);
        const replacements = [...contents.values()].map((item) => scheduleContent(item, catalog, byScheduleId));

        if (permanent) {
          const signageIds = new Set(devices.filter((device) => device.isSignage).map(({ id }) => id));
          for (const schedule of schedules) {
            if (!schedule.enabled) continue;
            const targets = schedule.targetClientDeviceIds;
            const remainder = planSignageReplacement(targets, targets.length ? registered : signageIds, selected);
            if (remainder === null) continue;
            await tx.signageSchedule.update({
              where: { id: schedule.id },
              data: remainder.length === 0 ? { enabled: false }
                : { targetClientDeviceIds: remainder, targetClientKeys: remainder.map((id) => byId.get(id)!.apiKey) },
            });
          }
        }

        // Reserve a distinct millisecond for this batch under the serializable transaction.
        const latest = await tx.signageSchedule.findFirst({
          where: { displaySeconds: { not: null } }, orderBy: { createdAt: 'desc' }, select: { createdAt: true },
        });
        const createdAt = new Date(Math.max(Date.now(), latest ? latest.createdAt.getTime() + 1 : 0));
        await tx.signageSchedule.createMany({
          data: replacements.map((content, index) => ({
            ...content,
            targetClientDeviceIds: [...selected],
            targetClientKeys: [...selected].map((id) => byId.get(id)!.apiKey),
            dayOfWeek: when.always ? [0, 1, 2, 3, 4, 5, 6] : [...new Set(when.dayOfWeek)],
            startTime: when.always ? '00:00' : when.startTime,
            endTime: when.always ? '23:59' : when.endTime,
            startsOn: startsOn ? new Date(startsOn) : null,
            endsOn: endsOn ? new Date(endsOn) : null,
            displaySeconds,
            createdAt,
            priority: replacements.length - index - 1,
          })),
        });
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      return;
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2034') throw error;
      if (attempt >= 2) throw new ApiError(409, '予定が更新されました。もう一度お試しください', undefined, 'SIGNAGE_SWITCH_CONFLICT');
    }
  }
}
