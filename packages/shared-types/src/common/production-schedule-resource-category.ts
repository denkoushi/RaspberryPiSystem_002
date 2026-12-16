export const PRODUCTION_SCHEDULE_GRINDING_RESOURCE_CDS = [
  '305',
  '581',
  '582',
  '583',
  '584',
  '585',
  '586',
  '587',
  '588',
  '589'
] as const;

/** 仙台工場(資源マスタのグループCDが S- の機械)のうち研削の機械。 */
export const PRODUCTION_SCHEDULE_SENDAI_GRINDING_RESOURCE_CDS = [
  'BKPL', 'BKSH', 'BGE4P', 'CDGC', 'COG', 'CPSG1', 'CPSG6', 'CSG', 'CSG1', 'CSG2',
  'CSG3', 'CSG4', 'CSG5', 'CSVR', 'D3N', 'D7N', 'DAUTG', 'DCHG', 'DGOP'
] as const;

/** 三島と仙台の工場。工場は機械の属性(資源マスタのグループCD)で決まる。 */
export const PRODUCTION_SCHEDULE_PLANTS = ['mishima', 'sendai'] as const;
export type ProductionSchedulePlant = (typeof PRODUCTION_SCHEDULE_PLANTS)[number];

export const DEFAULT_PRODUCTION_SCHEDULE_CUTTING_EXCLUDED_RESOURCE_CDS = ['10', 'MSZ'] as const;

/** 三島と仙台の研削の機械を合わせた一覧。工程区分の判定はこれを使う。 */
export const PRODUCTION_SCHEDULE_ALL_PLANTS_GRINDING_RESOURCE_CDS = [
  ...PRODUCTION_SCHEDULE_GRINDING_RESOURCE_CDS,
  ...PRODUCTION_SCHEDULE_SENDAI_GRINDING_RESOURCE_CDS
] as const;

const grindingResourceCdSet = new Set<string>(PRODUCTION_SCHEDULE_ALL_PLANTS_GRINDING_RESOURCE_CDS);

export type ProductionScheduleResourceCategory = 'grinding' | 'cutting';

export const isProductionScheduleGrindingResourceCd = (resourceCd: string) => {
  return grindingResourceCdSet.has(resourceCd.trim());
};

export const filterProductionScheduleResourceCdsByCategory = (
  resourceCds: string[],
  category: ProductionScheduleResourceCategory | undefined,
  options?: {
    cuttingExcludedResourceCds?: string[];
  }
) => {
  if (!category) {
    return resourceCds;
  }

  if (category === 'grinding') {
    return resourceCds.filter((cd) => isProductionScheduleGrindingResourceCd(cd));
  }

  const excluded = new Set(
    (options?.cuttingExcludedResourceCds ?? [...DEFAULT_PRODUCTION_SCHEDULE_CUTTING_EXCLUDED_RESOURCE_CDS])
      .map((value) => value.trim())
      .filter((value) => value.length > 0)
  );
  return resourceCds.filter((cd) => !isProductionScheduleGrindingResourceCd(cd) && !excluded.has(cd.trim()));
};
