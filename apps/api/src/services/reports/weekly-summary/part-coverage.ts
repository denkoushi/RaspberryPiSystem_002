import { jstDate } from '../../../lib/jst-date.js';
import { NON_MACHINE_RESOURCE_CDS } from '../../production-schedule/dropped-resource-marker.js';
import { normalizeMachineNameForCompare } from '../../production-schedule/machine-name-compare.js';
import { isLastSeenWithinCutoff } from '../../production-schedule/schedule-row-presence.service.js';

export type CoverageStatusEvent = { resourceCd: string; status: string; at: Date | null };
export type CoverageScheduleRow = {
  id: string;
  fseiban: string;
  partCode: string;
  partName: string;
  resourceCd: string;
  fkojun: string;
  supersededAt: Date | null;
  createdAt: Date;
  lastSeenAt: Date | null;
  isCompleted: boolean;
  /** 完了を記録した時刻。工順ステータスに完了の時刻が無いときの代わり。 */
  completionRecordedAt: Date | null;
  isExternallyCompleted: boolean;
  isResourceSwapCompleted: boolean;
  events: CoverageStatusEvent[];
};
export type CoverageDrawing = { partCode: string; resourceCd: string; fkojun: string | null; isActive: boolean; createdAt: Date };
export type CoverageInspection = {
  fseiban: string;
  partCode: string;
  resourceCd: string;
  completedAt: Date | null;
  entryCount: number;
};
export type PartCoverageInput = {
  scheduleRows: CoverageScheduleRow[];
  drawings: CoverageDrawing[];
  inspections: CoverageInspection[];
  seibanMachines: { fseiban: string; machineName: string }[];
  /** 機種名の頭の文字列(表の並び順)。 */
  machines: readonly string[];
  /** 初回取込日(JST)がこの日以降の製番だけを表にする。 */
  serialSince: string;
  /** その日より前でも表にする製番。 */
  extraSerials: readonly string[];
  /** 生産日程に今もある行の基準。null なら絞らない。 */
  presenceCutoff: Date | null;
};

export type CoverageState =
  | 'done' // 検査完了
  | 'wip' // 検査の記入あり
  | 'none' // この製番に無い工程
  | 'noDrawingFinished' // 図面なしで加工済み
  | 'noDrawingPending' // 図面なしで未加工
  | 'todo' // 図面あり・未加工
  | 'beforeDrawing' // 図面の登録前に加工済み
  | 'missed' // 図面ありで加工済みなのに検査なし
  | 'missedManual'; // 同上で、完了を手で付けたもの
export type PartCoverage = {
  machines: {
    machineName: string;
    columns: { partName: string; partCode: string; resourceCd: string; hasDrawing: boolean }[];
    rows: { fseiban: string; cells: CoverageState[] }[];
  }[];
};

const SHOWN_STATES: ReadonlySet<CoverageState> = new Set(['done', 'wip', 'missed', 'missedManual']);
// 検査の記録しか無い列の工順(並びでは最後に回す)
const INSPECTION_ONLY_FKOJUN = 999;

const keyOf = (...parts: string[]): string => parts.join('\u0000');
const compareCodePoint = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);
const timeOf = (at: Date | null): number => at?.getTime() ?? Number.NEGATIVE_INFINITY;
const isCompletionStatus = (status: string): boolean => status === 'C' || status === 'X';
const isFinished = (row: CoverageScheduleRow): boolean => row.isCompleted || row.isExternallyCompleted;

function latestOf<T>(items: readonly T[], timeOfItem: (item: T) => number): T | undefined {
  let latest: T | undefined;
  for (const item of items) if (latest === undefined || timeOfItem(item) > timeOfItem(latest)) latest = item;
  return latest;
}

function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** 他の資源で完了していて自分の資源では完了していないなら、実際に加工した資源を返す。 */
function resolveWorkedResource(row: CoverageScheduleRow): string {
  if (!row.isResourceSwapCompleted) return row.resourceCd;
  const others = row.events.filter((event) => event.resourceCd !== row.resourceCd && event.status === 'C');
  const doneHere = row.events.some((event) => event.resourceCd === row.resourceCd && event.status === 'C');
  if (others.length === 0 || doneHere) return row.resourceCd;
  return latestOf(others, (event) => timeOf(event.at))!.resourceCd;
}

function resolveFinishedAt(row: CoverageScheduleRow, workedResource: string): Date | null {
  const completions = row.events.filter((event) => isCompletionStatus(event.status));
  const own = completions.filter((event) => event.resourceCd === workedResource);
  const times = (own.length > 0 ? own : completions).flatMap((event) => (event.at ? [event.at] : []));
  if (times.length > 0) return new Date(Math.max(...times.map((at) => at.getTime())));
  return row.isCompleted ? row.completionRecordedAt : null;
}

/** until 以降に付いた完了を、まだ付いていないものとして扱う。 */
export function dropCompletionSince(row: CoverageScheduleRow, until: Date): CoverageScheduleRow {
  const isLate = (at: Date | null): boolean => at !== null && at >= until;
  const completions = row.events.filter((event) => isCompletionStatus(event.status));
  const isOnlyLate = completions.length > 0 && completions.every((event) => isLate(event.at));
  return {
    ...row,
    events: row.events.filter((event) => !isLate(event.at)),
    isCompleted: row.isCompleted && !isLate(row.completionRecordedAt),
    isExternallyCompleted: row.isExternallyCompleted && !isOnlyLate,
  };
}

/** 最頻の工順。同数なら小さい工順。 */
function modeOf(values: readonly number[]): number {
  const counts = new Map<number, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort(([valueA, countA], [valueB, countB]) => countB - countA || valueA - valueB)[0]![0];
}

export function buildPartCoverage(input: PartCoverageInput): PartCoverage {
  const machineNameOf = new Map(
    input.seibanMachines.map((entry) => [entry.fseiban, normalizeMachineNameForCompare(entry.machineName)]),
  );

  const firstImportedDay = new Map<string, string>();
  for (const row of input.scheduleRows) {
    if (!machineNameOf.has(row.fseiban)) continue;
    const day = jstDate(row.createdAt);
    const known = firstImportedDay.get(row.fseiban);
    if (known === undefined || day < known) firstImportedDay.set(row.fseiban, day);
  }

  const targetRows = input.scheduleRows.filter(
    (row) =>
      machineNameOf.has(row.fseiban) &&
      row.supersededAt === null &&
      (isFinished(row) ||
        input.presenceCutoff === null ||
        isLastSeenWithinCutoff(row.lastSeenAt, input.presenceCutoff)) &&
      !NON_MACHINE_RESOURCE_CDS.includes(row.resourceCd) &&
      !row.partCode.startsWith('MH'),
  );
  const workedResourceOf = new Map(targetRows.map((row) => [row.id, resolveWorkedResource(row)]));
  const finishedAtOf = new Map(targetRows.map((row) => [row.id, resolveFinishedAt(row, workedResourceOf.get(row.id)!)]));
  const rowsByCell = new Map<string, CoverageScheduleRow[]>();
  const replacedResource = new Map<string, string>();
  for (const row of targetRows) {
    const worked = workedResourceOf.get(row.id)!;
    pushTo(rowsByCell, keyOf(row.fseiban, row.partCode, worked), row);
    if (worked !== row.resourceCd) replacedResource.set(keyOf(row.fseiban, row.partCode, worked), row.resourceCd);
  }
  const replacedCells = new Set(
    [...replacedResource].map(([cellKey, resourceCd]) => {
      const [fseiban, partCode] = cellKey.split('\u0000') as [string, string, string];
      return keyOf(fseiban, partCode, resourceCd);
    }),
  );

  const drawingsByPart = new Map<string, CoverageDrawing[]>();
  for (const drawing of input.drawings) pushTo(drawingsByPart, keyOf(drawing.partCode, drawing.resourceCd), drawing);
  const inspectionsByCell = new Map<string, CoverageInspection[]>();
  for (const inspection of input.inspections) {
    pushTo(inspectionsByCell, keyOf(inspection.fseiban, inspection.partCode, inspection.resourceCd), inspection);
  }
  /** 図面の初回登録時刻。有効な図面が1つも無ければ null。fkojun を渡すと、その工順用か工順の指定が無い図面だけを見る。 */
  const drawingRegisteredAt = (partCode: string, resourceCd: string, fkojun: string | null): Date | null => {
    const drawings = (drawingsByPart.get(keyOf(partCode, resourceCd)) ?? []).filter(
      (drawing) => !drawing.fkojun || fkojun === null || drawing.fkojun === fkojun,
    );
    if (!drawings.some((drawing) => drawing.isActive)) return null;
    return new Date(Math.min(...drawings.map((drawing) => drawing.createdAt.getTime())));
  };

  const judgeCell = (fseiban: string, partCode: string, resourceCd: string): CoverageState => {
    const cellKey = keyOf(fseiban, partCode, resourceCd);
    const rows = rowsByCell.get(cellKey) ?? [];
    const replaced = replacedResource.get(cellKey);
    // 振替で資源が変わったとき、元の資源に付けた検査も同じ工程として数える
    const replacedInspections =
      replaced !== undefined && !rowsByCell.has(keyOf(fseiban, partCode, replaced))
        ? (inspectionsByCell.get(keyOf(fseiban, partCode, replaced)) ?? [])
        : [];
    const inspections = [...(inspectionsByCell.get(cellKey) ?? []), ...replacedInspections];

    const allFinished = rows.length > 0 && rows.every(isFinished);
    const finishedTimes = allFinished ? rows.map((row) => finishedAtOf.get(row.id) ?? null) : [];
    const finishedAt = finishedTimes.length > 0 && !finishedTimes.includes(null) ? latestOf(finishedTimes, timeOf)! : null;

    if (inspections.some((inspection) => inspection.completedAt)) return 'done';
    if (inspections.some((inspection) => inspection.entryCount > 0)) return 'wip';
    if (rows.length === 0) return 'none';
    // 完了ステータスが X だけで、完了の記録も無い行は加工していない
    const statuses = new Set(rows.flatMap((row) => row.events.map((event) => event.status)));
    if (allFinished && statuses.has('X') && !statuses.has('C') && !rows.some((row) => row.isCompleted)) {
      return 'none';
    }
    const drawingRows = rows.filter((row) => drawingRegisteredAt(partCode, resourceCd, row.fkojun));
    if (drawingRows.length === 0) return allFinished ? 'noDrawingFinished' : 'noDrawingPending';
    if (!allFinished) return 'todo';
    if (finishedAt === null) return 'beforeDrawing';
    const latestRow = latestOf(drawingRows, (row) => timeOf(finishedAtOf.get(row.id) ?? null))!;
    if (finishedAt < drawingRegisteredAt(partCode, resourceCd, latestRow.fkojun)!) return 'beforeDrawing';
    const markedByHand = rows.some(
      (row) => !row.isExternallyCompleted && !row.events.some((event) => isCompletionStatus(event.status)),
    );
    return markedByHand ? 'missedManual' : 'missed';
  };

  const machines = input.machines.map((machineHead) => {
    const head = normalizeMachineNameForCompare(machineHead);
    const machineName = [...machineNameOf.values()].find((name) => name.startsWith(head)) ?? head;
    const fseibans = [...machineNameOf.keys()]
      .filter((fseiban) => machineNameOf.get(fseiban) === machineName &&
          (input.extraSerials.includes(fseiban) || (firstImportedDay.get(fseiban) ?? '0') >= input.serialSince))
      .sort(compareCodePoint);
    const inTarget = new Set(fseibans);

    // マスは品番だけで決まるので、名前の表記(大文字小文字など)が違っても列は分けず、最も多い名前で出す
    const nameCountsByPart = new Map<string, Map<string, number>>();
    for (const row of targetRows) {
      if (!inTarget.has(row.fseiban)) continue;
      const partName = row.partName.normalize('NFKC');
      const counts = nameCountsByPart.get(row.partCode) ?? new Map<string, number>();
      counts.set(partName, (counts.get(partName) ?? 0) + 1);
      nameCountsByPart.set(row.partCode, counts);
    }
    const parts = [...nameCountsByPart].map(([partCode, counts]) => ({
      partName: [...counts].sort((left, right) => right[1] - left[1] || compareCodePoint(left[0], right[0]))[0]![0],
      partCode,
    }));
    const sortedParts = parts.sort(
      (left, right) => compareCodePoint(left.partName, right.partName) || compareCodePoint(left.partCode, right.partCode),
    );

    const allColumns = sortedParts.flatMap(({ partName, partCode }) => {
      const fkojunsByResource = new Map<string, number[]>();
      for (const [cellKey, rows] of rowsByCell) {
        const [fseiban, code, resourceCd] = cellKey.split('\u0000') as [string, string, string];
        if (code === partCode && inTarget.has(fseiban)) {
          for (const row of rows) pushTo(fkojunsByResource, resourceCd, Number(row.fkojun));
        }
      }
      // 検査だけある資源の列も足す。振替で置き換わった元の資源は足さない
      for (const inspection of input.inspections) {
        if (
          inspection.partCode === partCode &&
          inTarget.has(inspection.fseiban) &&
          !fkojunsByResource.has(inspection.resourceCd) &&
          !replacedCells.has(keyOf(inspection.fseiban, inspection.partCode, inspection.resourceCd))
        ) {
          fkojunsByResource.set(inspection.resourceCd, [INSPECTION_ONLY_FKOJUN]);
        }
      }
      return [...fkojunsByResource.keys()]
        .sort((left, right) => modeOf(fkojunsByResource.get(left)!) - modeOf(fkojunsByResource.get(right)!) || compareCodePoint(left, right))
        .map((resourceCd) => ({ partName, partCode, resourceCd, hasDrawing: drawingRegisteredAt(partCode, resourceCd, null) !== null }));
    });

    const shownRows = fseibans
      .map((fseiban) => ({
        fseiban,
        cells: allColumns.map((column) => judgeCell(fseiban, column.partCode, column.resourceCd)),
      }))
      .filter((row) => row.cells.some((cell) => SHOWN_STATES.has(cell)));
    const liveIndexes = allColumns.flatMap((_, index) => (shownRows.some((row) => row.cells[index] !== 'none') ? [index] : []));
    return {
      machineName,
      columns: liveIndexes.map((index) => allColumns[index]!),
      rows: shownRows.map((row) => ({ fseiban: row.fseiban, cells: liveIndexes.map((index) => row.cells[index]!) })),
    };
  });
  return { machines };
}
