import { resolveKioskPartMeasurementSheetEditPath } from './kioskPartMeasurementSheetNavigation';

import type { FindOrOpenPartMeasurementResponse } from './types';
import type { NavigateFunction } from 'react-router-dom';

export type FindOrOpenNavigationContext = {
  fkojun: string | null;
  scheduleRowId: string | null;
  scannedBarcodeRaw: string;
};

/**
 * `find-or-open` の結果から記録表の編集画面かテンプレ選択画面へ移る。
 * 生産スケジュールから開く経路と移動票から開く経路で共通に使う。
 * 移れなかった（needs_resolve）ときは false を返す。
 */
export function navigateAfterFindOrOpen(
  navigate: NavigateFunction,
  res: FindOrOpenPartMeasurementResponse,
  ctx: FindOrOpenNavigationContext
): boolean {
  if (res.sheet) {
    void navigate(resolveKioskPartMeasurementSheetEditPath(res.sheet), { state: { fkojun: ctx.fkojun } });
    return true;
  }
  if (res.mode === 'needs_template' && res.header) {
    const h = res.header;
    void navigate('/kiosk/part-measurement/template/pick', {
      state: {
        productNo: h.productNo,
        fseiban: h.fseiban,
        fhincd: h.fhincd,
        fhinmei: h.fhinmei,
        resourceCd: h.resourceCd,
        fkojun: ctx.fkojun,
        processGroup: h.processGroup,
        machineName: h.machineName,
        scheduleRowId: ctx.scheduleRowId,
        scannedBarcodeRaw: ctx.scannedBarcodeRaw
      }
    });
    return true;
  }
  return false;
}
