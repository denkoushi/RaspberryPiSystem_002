import { PRODUCTION_SCHEDULE_SENDAI_GRINDING_RESOURCE_CDS, type ProductionScheduleResourceCategory } from '@raspi-system/shared-types';

import { DEFAULT_LOCATION_SCOPE_KEY, type DeviceScopeKey, type SiteKey } from '../../../lib/location-scope-resolver.js';
import { resolveSiteKeyForScopeKey } from '../../../lib/site-directory.js';
import { logger } from '../../../lib/logger.js';
import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';

export const DEFAULT_CUTTING_EXCLUDED_RESOURCE_CDS = ['10', 'MSZ'] as const;
export const STATIC_GRINDING_RESOURCE_CDS = ['305', '581', '582', '583', '584', '585', '586', '587', '588', '589'] as const;
// 既存の分割復元・組立集計が使う固定一覧は変更しない。
export const SENDAI_GRINDING_RESOURCE_CDS = PRODUCTION_SCHEDULE_SENDAI_GRINDING_RESOURCE_CDS;
export const GRINDING_RESOURCE_CDS = [...STATIC_GRINDING_RESOURCE_CDS, ...SENDAI_GRINDING_RESOURCE_CDS] as const;
export const SHARED_RESOURCE_CATEGORY_LOCATION = 'shared';

export const normalizeProductionScheduleResourceCd = (value: string): string => value.trim().toUpperCase();

export const normalizeProductionScheduleResourceCdList = (values: string[]): string[] => {
  const unique = new Set<string>();
  for (const raw of values) {
    const normalized = normalizeProductionScheduleResourceCd(raw);
    if (normalized.length === 0) continue;
    unique.add(normalized);
  }
  return Array.from(unique).sort((a, b) => a.localeCompare(b));
};

export type ResourceCategoryPolicy = {
  grindingResourceCds: string[];
  cuttingExcludedResourceCds: string[];
};

export type ResourceCategoryPolicyScope = {
  // Site-shared setting should be preferred when available.
  siteKey?: SiteKey | string;
  // Device scope is accepted only as a fallback input to derive siteKey.
  deviceScopeKey?: DeviceScopeKey | string;
};

export type ResourceCategorySiteResolution = {
  siteKey: string;
  source: 'siteKey' | 'deviceScopeKey' | 'default';
};

const normalizeScopeToken = (value: string | null | undefined): string => value?.trim() ?? '';

export const resolveResourceCategorySiteKey = (
  scope: ResourceCategoryPolicyScope
): string => {
  return resolveResourceCategorySiteResolution(scope).siteKey;
};

export const resolveResourceCategorySiteResolution = (
  scope: ResourceCategoryPolicyScope
): ResourceCategorySiteResolution => {
  const explicitSiteKey = normalizeScopeToken(scope.siteKey);
  if (explicitSiteKey) {
    return {
      siteKey: explicitSiteKey,
      source: 'siteKey'
    };
  }
  const deviceScopeKey = normalizeScopeToken(scope.deviceScopeKey);
  if (deviceScopeKey) {
    return {
      siteKey: resolveSiteKeyForScopeKey(deviceScopeKey),
      source: 'deviceScopeKey'
    };
  }
  return {
    siteKey: DEFAULT_LOCATION_SCOPE_KEY,
    source: 'default'
  };
};

export async function getResourceCategoryPolicy(
  scope: ResourceCategoryPolicyScope,
  client: Pick<typeof prisma, 'productionScheduleResourceCategoryConfig'> = prisma
): Promise<ResourceCategoryPolicy> {
  const siteResolution = resolveResourceCategorySiteResolution(scope);
  const siteKey = siteResolution.siteKey;
  if (siteResolution.source === 'default') {
    logger.warn(
      {
        siteKey,
        source: siteResolution.source
      },
      'Resource category policy resolved via default fallback'
    );
  }
  const readConfig = (location: string) =>
    client.productionScheduleResourceCategoryConfig.findUnique({
      where: {
        csvDashboardId_location: {
          csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
          location
        }
      },
      select: {
        cuttingExcludedResourceCds: true
      }
    });

  let config = await readConfig(siteKey);
  if (!config && siteKey !== SHARED_RESOURCE_CATEGORY_LOCATION) {
    config = await readConfig(SHARED_RESOURCE_CATEGORY_LOCATION);
    if (config) {
      logger.warn(
        {
          siteKey,
          fallbackLocation: SHARED_RESOURCE_CATEGORY_LOCATION
        },
        'Resource category policy fell back to shared location config'
      );
    }
  }

  return {
    grindingResourceCds: [...GRINDING_RESOURCE_CDS],
    cuttingExcludedResourceCds: normalizeProductionScheduleResourceCdList(
      config?.cuttingExcludedResourceCds && config.cuttingExcludedResourceCds.length > 0
        ? config.cuttingExcludedResourceCds
        : [...DEFAULT_CUTTING_EXCLUDED_RESOURCE_CDS]
    )
  };
}

export function isProductionScheduleGrindingResourceCd(resourceCd: string, policy: ResourceCategoryPolicy): boolean {
  const normalized = normalizeProductionScheduleResourceCd(resourceCd);
  return policy.grindingResourceCds.includes(normalized);
}

export function isProductionScheduleExcludedCuttingResourceCd(resourceCd: string, policy: ResourceCategoryPolicy): boolean {
  const normalized = normalizeProductionScheduleResourceCd(resourceCd);
  if (normalized.length === 0) return false;
  return policy.cuttingExcludedResourceCds.includes(normalized);
}

export type PartMeasurementProcessGroupApi = 'cutting' | 'grinding';

/** 部品測定/自主検査テンプレの工程キー（拠点別 resource policy 準拠） */
export function resolvePartMeasurementProcessGroupForApi(
  resourceCd: string,
  policy: ResourceCategoryPolicy
): PartMeasurementProcessGroupApi {
  return isProductionScheduleGrindingResourceCd(resourceCd, policy) ? 'grinding' : 'cutting';
}

export function isProductionScheduleCuttingResourceCd(resourceCd: string, policy: ResourceCategoryPolicy): boolean {
  const normalized = normalizeProductionScheduleResourceCd(resourceCd);
  if (normalized.length === 0) return false;
  if (isProductionScheduleGrindingResourceCd(normalized, policy)) return false;
  return !isProductionScheduleExcludedCuttingResourceCd(normalized, policy);
}

export function filterProductionScheduleResourceCdsByCategoryWithPolicy(
  resourceCds: string[],
  category: ProductionScheduleResourceCategory | undefined,
  policy: ResourceCategoryPolicy
): string[] {
  if (!category) {
    return resourceCds;
  }

  if (category === 'grinding') {
    return resourceCds.filter((cd) => isProductionScheduleGrindingResourceCd(cd, policy));
  }

  return resourceCds.filter((cd) => isProductionScheduleCuttingResourceCd(cd, policy));
}
