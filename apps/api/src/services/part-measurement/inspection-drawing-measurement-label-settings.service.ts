import {
  buildDefaultInspectionDrawingMeasurementLabelSettings,
  mergeInspectionDrawingMeasurementLabelSettings,
  normalizeInspectionDrawingMeasurementLabel,
  type InspectionDrawingMeasurementLabelSetting,
  type InspectionDrawingToleranceKind
} from '@raspi-system/shared-types';
import { randomUUID } from 'node:crypto';

import { lockByTextKey } from '../../lib/advisory-lock.js';
import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';

import type { Prisma } from '@prisma/client';

type DbToleranceKind = 'DIMENSION' | 'GEOMETRIC';
// An empty label cannot be saved as a setting. Its row records the revision even for an empty list.
const REVISION_LABEL = '';

function apiToleranceKindFromDb(kind: DbToleranceKind): InspectionDrawingToleranceKind {
  return kind === 'GEOMETRIC' ? 'geometric' : 'dimension';
}

function dbToleranceKindFromApi(kind: InspectionDrawingToleranceKind): DbToleranceKind {
  return kind === 'geometric' ? 'GEOMETRIC' : 'DIMENSION';
}

function normalizeSetting(setting: InspectionDrawingMeasurementLabelSetting): InspectionDrawingMeasurementLabelSetting {
  const label = normalizeInspectionDrawingMeasurementLabel(setting.label);
  if (!label) {
    throw new ApiError(400, '測定点名称が空です');
  }
  return { label, toleranceKind: setting.toleranceKind };
}

export class InspectionDrawingMeasurementLabelSettingsService {
  async listSettings(): Promise<InspectionDrawingMeasurementLabelSetting[]> {
    return (await this.readSettings()).settings;
  }

  async readSettings(db: Prisma.TransactionClient = prisma) {
    const rows = await db.partMeasurementInspectionLabelSetting.findMany({
      orderBy: { label: 'asc' },
      select: {
        id: true,
        label: true,
        toleranceKind: true
      }
    });

    const revision = rows.find((row) => row.label === REVISION_LABEL)?.id ?? null;
    const saved = rows.filter((row) => row.label !== REVISION_LABEL).map((row) => ({
      label: row.label,
      toleranceKind: apiToleranceKindFromDb(row.toleranceKind)
    }));
    const defaults = buildDefaultInspectionDrawingMeasurementLabelSettings();
    const defaultOrder = revision === null
      ? defaults
      : defaults.filter(({ label }) => saved.some((setting) => setting.label === label));
    return { revision, settings: mergeInspectionDrawingMeasurementLabelSettings(defaultOrder, saved) };
  }

  async replaceSettings(
    settings: readonly InspectionDrawingMeasurementLabelSetting[],
    expectedRevision: string | null
  ) {
    const normalized = settings.map(normalizeSetting);
    const seen = new Set<string>();
    for (const setting of normalized) {
      if (seen.has(setting.label)) {
        throw new ApiError(400, `測定点名称が重複しています: ${setting.label}`);
      }
      seen.add(setting.label);
    }

    return prisma.$transaction(async (tx) => {
      await lockByTextKey(tx, 'inspection-drawing-measurement-label-settings');
      const current = await tx.partMeasurementInspectionLabelSetting.findUnique({
        where: { label: REVISION_LABEL },
        select: { id: true }
      });
      if ((current?.id ?? null) !== expectedRevision) {
        throw new ApiError(409, '名称設定が更新されています。再読み込みしてください。');
      }
      const revision = randomUUID();
      await tx.partMeasurementInspectionLabelSetting.upsert({
        where: { label: REVISION_LABEL },
        create: { id: revision, label: REVISION_LABEL, toleranceKind: 'DIMENSION' },
        update: { id: revision }
      });
      await tx.partMeasurementInspectionLabelSetting.deleteMany({
        where: { label: { notIn: [REVISION_LABEL, ...normalized.map((setting) => setting.label)] } }
      });
      for (const setting of normalized) {
        await tx.partMeasurementInspectionLabelSetting.upsert({
          where: { label: setting.label },
          create: {
            label: setting.label,
            toleranceKind: dbToleranceKindFromApi(setting.toleranceKind)
          },
          update: {
            toleranceKind: dbToleranceKindFromApi(setting.toleranceKind)
          }
        });
      }
      return this.readSettings(tx);
    }, { isolationLevel: 'ReadCommitted' });
  }
}
