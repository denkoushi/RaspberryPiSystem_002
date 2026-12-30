import { resolvePartMeasurementTicket } from '../../api/client';

import { normalizeFhincdForTemplateKey } from './inspection-drawing/inspectionDrawingCreateDraft';

import type {
  KioskPartMeasurementTemplatePickLocationState,
  PartMeasurementSessionSummaryDto,
  PartMeasurementSheetDto
} from './types';

export type SavedCells = Map<string, string | null | undefined>;

export const PART_MEASUREMENT_MAX_QUANTITY = 2000;

export function parseQuantityInput(raw: string): number | null {
  const value = Number(raw);
  return /^\d+$/.test(raw.trim()) && value <= PART_MEASUREMENT_MAX_QUANTITY ? value : null;
}

export function resultKey(pieceIndex: number, templateItemId: string) {
  return `${pieceIndex}:${templateItemId}`;
}

/** 前回保存した値と違うセルだけを送る(消したセルは null)。 */
export function buildChangedResultsPayload(
  qty: number,
  cells: Record<string, string>,
  items: { id: string }[],
  savedCells: SavedCells
) {
  const results: Array<{ pieceIndex: number; templateItemId: string; value: string | null }> = [];
  for (let p = 0; p < qty; p += 1) {
    for (const it of items) {
      const k = resultKey(p, it.id);
      const value = cells[k]?.trim() || null;
      const saved = savedCells.has(k) ? savedCells.get(k) : null;
      if (value !== saved) results.push({ pieceIndex: p, templateItemId: it.id, value });
    }
  }
  return results;
}

/** 保存の応答が失われた場合も、次の保存で反映されたか不明なセルを再送する。 */
export function forgetUnconfirmedCells(
  savedCells: SavedCells,
  sent: Array<{ pieceIndex: number; templateItemId: string }>,
  qty: number
) {
  for (const r of sent) savedCells.set(resultKey(r.pieceIndex, r.templateItemId), undefined);
  for (const key of savedCells.keys()) {
    if (Number(key.split(':', 1)[0]) >= qty) savedCells.set(key, undefined);
  }
}

/**
 * 「別テンプレを追加」の遷移状態を作る。工順は日程から渡されたものを優先し、
 * 一覧から共通テンプレの記録表を再開した場合は元の日程の工順を取り直す。
 * 工順が複数あって決められないときは null を返す。照会の失敗は例外のまま投げる。
 */
export async function buildAppendTemplatePickState(params: {
  sheet: PartMeasurementSheetDto;
  session: PartMeasurementSessionSummaryDto;
  resourceCd: string;
  scheduleFkojun: string | null | undefined;
  clientKey: string;
}): Promise<KioskPartMeasurementTemplatePickLocationState | null> {
  const { sheet, session, resourceCd, scheduleFkojun, clientKey } = params;
  let fkojun = scheduleFkojun === undefined ? sheet.template?.fkojun?.trim() || null : scheduleFkojun;
  if (scheduleFkojun === undefined && fkojun === null) {
    const { candidates } = await resolvePartMeasurementTicket(
      { productNo: sheet.productNo, processGroup: sheet.processGroupSnapshot, resourceCd },
      clientKey
    );
    const matching = candidates.filter(
      (row) => row.fseiban === sheet.fseiban && normalizeFhincdForTemplateKey(row.fhincd) === normalizeFhincdForTemplateKey(sheet.fhincd)
    );
    if (new Set(matching.map((row) => row.fkojun)).size > 1) return null;
    if (matching[0]?.fkojun != null) fkojun = String(matching[0].fkojun);
  }
  return {
    productNo: sheet.productNo,
    fseiban: sheet.fseiban,
    fhincd: sheet.fhincd,
    fhinmei: sheet.fhinmei,
    resourceCd,
    fkojun,
    processGroup: sheet.processGroupSnapshot,
    machineName: sheet.machineName,
    scheduleRowId: null,
    scannedBarcodeRaw: sheet.scannedBarcodeRaw,
    sessionId: session.id,
    usedTemplateIds: session.sheets
      .filter((sh) => sh.status === 'DRAFT' || sh.status === 'FINALIZED')
      .map((sh) => sh.templateId)
      .filter((id): id is string => Boolean(id))
  };
}
