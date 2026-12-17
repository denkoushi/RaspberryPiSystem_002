import type { PartMeasurementProcessGroup } from '@prisma/client';

import { hasInspectionDrawingTemplate } from './self-inspection/shared.js';
import { prisma } from '../../lib/prisma.js';
import { fkojunWhere, normalizeFkojun } from './production-three-key-template-read.js';
import { normalizePartMeasurementResourceCd as normalizeResourceCd } from './part-measurement-resource-cd.js';
import { productionPartMeasurementTemplateWhere } from './part-measurement-template-guards.js';
import { partMeasurementTemplateFullInclude } from './part-measurement-template-include.js';
import { templateFkojunLookupOrder } from './template-fkojun-preference.js';
import {
  classifyCandidateMatch,
  compareCandidates,
  isSelectableForSheetCreation,
  matchesSearchFilter,
  normalizeFhincd,
  normalizeFhinmeiForMatch,
  type PartMeasurementTemplateMatchKind
} from './template-candidate-rules.js';

export type ListTemplateCandidatesInput = {
  fhincd: string;
  processGroup: PartMeasurementProcessGroup;
  resourceCd: string;
  fkojun?: string;
  /** 日程の品名（FHINMEI_ONLY 照合） */
  fhinmei?: string | null;
  /** 一覧のテキスト絞り込み */
  q?: string | null;
};

export type TemplateCandidateRow = {
  matchKind: PartMeasurementTemplateMatchKind;
  selectable: boolean;
  itemCount: number;
  template: import('@prisma/client').PartMeasurementTemplate & {
    items: import('@prisma/client').PartMeasurementTemplateItem[];
    visualTemplate: import('@prisma/client').PartMeasurementVisualTemplate | null;
  };
};

// 自主検査は図面付きの THREE_KEY のみ。日程のページ単位で取得した同一品番・工程・工順の候補を並べる。
function compareInspectionDrawingCandidates(
  a: TemplateCandidateRow['template'],
  b: TemplateCandidateRow['template']
) {
  return compareCandidates(
    { matchKind: 'exact_resource', version: a.version, updatedAtMs: a.updatedAt.getTime() },
    { matchKind: 'exact_resource', version: b.version, updatedAtMs: b.updatedAt.getTime() }
  );
}

export class PartMeasurementTemplateCandidateService {
  async listMishimaInspectionCandidates(
    keys: Array<Pick<ListTemplateCandidatesInput, 'fhincd' | 'processGroup' | 'fkojun'>>,
    sendaiResourceCds: Set<string>
  ) {
    const templates = await prisma.partMeasurementTemplate.findMany({
      where: productionPartMeasurementTemplateWhere({
        isActive: true,
        templateScope: 'THREE_KEY',
        resourceCd: { notIn: [...sendaiResourceCds], mode: 'insensitive' },
        OR: keys.map(({ fhincd, processGroup, fkojun }) => ({
          fhincd,
          processGroup,
          OR: templateFkojunLookupOrder(fkojun).map((fk) => fkojunWhere(fk))
        }))
      }),
      include: partMeasurementTemplateFullInclude
    });
    // 工順の優先判定は日程行ごとに行うため、ここでは同じ工順内で最新版を残す。
    const seen = new Set<string>();
    return templates.sort(compareInspectionDrawingCandidates).filter((template) => {
      if (!hasInspectionDrawingTemplate(template)) return false;
      if (!template.siblingGroupId) return true;
      const key = JSON.stringify([template.fhincd, template.processGroup, normalizeFkojun(template.fkojun), template.siblingGroupId]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  async listCandidates(input: ListTemplateCandidatesInput): Promise<TemplateCandidateRow[]> {
    const fhincdNorm = normalizeFhincd(input.fhincd);
    if (fhincdNorm.length === 0) {
      return [];
    }
    const scheduleResourceNorm = normalizeResourceCd(input.resourceCd);
    const scheduleFkojun = normalizeFkojun(input.fkojun);
    const fhincdDb = input.fhincd.trim();
    const scheduleProcessGroup = input.processGroup;
    const scheduleFhinmeiNorm = normalizeFhinmeiForMatch(input.fhinmei);

    const [threeKeyRows, twoKeyScopeRows, fhinmeiRows] = await Promise.all([
      prisma.partMeasurementTemplate.findMany({
        where: productionPartMeasurementTemplateWhere({
          isActive: true,
          templateScope: 'THREE_KEY',
          fhincd: { equals: fhincdDb, mode: 'insensitive' },
          OR: templateFkojunLookupOrder(scheduleFkojun).map((fk) => fkojunWhere(fk))
        }),
        include: partMeasurementTemplateFullInclude
      }),
      prisma.partMeasurementTemplate.findMany({
        where: productionPartMeasurementTemplateWhere({
          isActive: true,
          templateScope: 'FHINCD_RESOURCE',
          fhincd: { equals: fhincdDb, mode: 'insensitive' },
          resourceCd: scheduleResourceNorm
        }),
        include: partMeasurementTemplateFullInclude
      }),
      scheduleFhinmeiNorm.length > 0
        ? prisma.partMeasurementTemplate.findMany({
            where: productionPartMeasurementTemplateWhere({
              isActive: true,
              templateScope: 'FHINMEI_ONLY'
            }),
            include: partMeasurementTemplateFullInclude
          })
        : Promise.resolve([])
    ]);

    const byId = new Map<string, (typeof threeKeyRows)[0]>();
    for (const t of threeKeyRows) {
      byId.set(t.id, t);
    }
    for (const t of twoKeyScopeRows) {
      if (!byId.has(t.id)) {
        byId.set(t.id, t);
      }
    }
    for (const t of fhinmeiRows) {
      if (!byId.has(t.id)) {
        byId.set(t.id, t);
      }
    }

    const q = input.q?.trim() ?? '';
    const rows: TemplateCandidateRow[] = [];

    for (const template of byId.values()) {
      if (!matchesSearchFilter(q.length > 0 ? q : undefined, template)) {
        continue;
      }
      const templateFhincdNorm = normalizeFhincd(template.fhincd);
      const templateResourceNorm = normalizeResourceCd(template.resourceCd);
      const matchKind = classifyCandidateMatch({
        scheduleFhincdNorm: fhincdNorm,
        scheduleProcessGroup,
        scheduleResourceCdNorm: scheduleResourceNorm,
        scheduleFhinmei: input.fhinmei,
        templateScope: template.templateScope,
        templateFhincdNorm,
        templateProcessGroup: template.processGroup,
        templateResourceCdNorm: templateResourceNorm,
        candidateFhinmei: template.candidateFhinmei
      });
      if (!matchKind) {
        continue;
      }
      const selectable = isSelectableForSheetCreation(template);
      rows.push({
        matchKind,
        selectable,
        itemCount: template.items?.length ?? 0,
        template
      });
    }

    rows.sort((a, b) =>
      compareCandidates(
        {
          matchKind: a.matchKind,
          version: a.template.version,
          updatedAtMs: a.template.updatedAt.getTime(),
          fhinmeiNormalizedLen:
            a.matchKind === 'one_key_fhinmei'
              ? normalizeFhinmeiForMatch(a.template.candidateFhinmei).length
              : undefined
        },
        {
          matchKind: b.matchKind,
          version: b.template.version,
          updatedAtMs: b.template.updatedAt.getTime(),
          fhinmeiNormalizedLen:
            b.matchKind === 'one_key_fhinmei'
              ? normalizeFhinmeiForMatch(b.template.candidateFhinmei).length
              : undefined
        }
      )
    );

    return rows;
  }
}
