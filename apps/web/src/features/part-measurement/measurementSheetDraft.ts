import type { PartMeasurementSheetDto } from './types';

export const PART_MEASUREMENT_MAX_QUANTITY = 2000;

export function parseQuantityInput(raw: string): number | null {
  const value = Number(raw);
  return /^\d+$/.test(raw.trim()) && value <= PART_MEASUREMENT_MAX_QUANTITY ? value : null;
}

export function resultKey(pieceIndex: number, templateItemId: string) {
  return `${pieceIndex}:${templateItemId}`;
}

type CellRef = { pieceIndex: number; templateItemId: string };

export type MeasurementSheetPatch = {
  quantity?: number;
  results?: Array<CellRef & { value: string | null }>;
  base: { quantities?: Array<number | null>; results: Array<CellRef & { values: Array<string | null>; savedAt?: string }> };
};

/** 別の端末が保存した値と食い違って断られたときの、サーバーの今の値 */
export type MeasurementSheetConflict = {
  quantity?: number | null;
  cells: Array<CellRef & { value: string | null; savedAt?: string }>;
};

export function readMeasurementSheetConflict(e: unknown): MeasurementSheetConflict | null {
  const response = (e as { response?: { status?: number; data?: { errorCode?: string; details?: unknown } } } | null)?.response;
  if (response?.status !== 409 || response.data?.errorCode !== 'PART_MEASUREMENT_VALUE_CONFLICT') return null;
  const details = response.data.details as MeasurementSheetConflict | undefined;
  return Array.isArray(details?.cells) ? details : null;
}

const normalize = (value: string | null | undefined) => value?.trim() || null;

/** 前後の余分な0を除いた小数。桁の多い値は Number にすると違いが消える。小数の形でなければ null。 */
function plainDecimal(value: string) {
  const m = /^([+-]?)(?=\.?\d)0*(\d*)(?:\.(\d*?)0*)?$/.exec(value);
  if (!m) return null;
  const digits = `${m[2]}.${m[3] ?? ''}`;
  return m[1] === '-' && digits !== '.' ? `-${digits}` : digits;
}

/** 「10.0」と「10」は同じ値として比べる。 */
function sameValue(a: string | null, b: string | null) {
  if (a === b) return true;
  if (a === null || b === null) return false;
  const [x, y] = [plainDecimal(a), plainDecimal(b)];
  return x !== null && y !== null ? x === y : Number(a) === Number(b);
}

const toCellRef = (key: string): CellRef => {
  const split = key.indexOf(':');
  return { pieceIndex: Number(key.slice(0, split)), templateItemId: key.slice(split + 1) };
};

/**
 * 記録表1枚の、画面の値と、画面が知っている保存済みの値。
 * 知っている値は先頭が保存済みの値、2つ目からは送ったが届いたか分からない値(最後が最も新しい)。
 * 保存の中身は、送る瞬間の画面から作る(待っている間に他の端末の値が入った欄を古い値へ戻さないため)。
 */
export class MeasurementSheetDraft {
  cells: Record<string, string> = {};
  private quantityText = '';
  /** 他の端末から取り込んだが、画面の個数の外にあって一度も出していない欄。個数を減らす保存の「知っている値」に入れない。 */
  private unseen = new Set<string>();
  private known = new Map<string, Array<string | null>>();
  /** 保存済みの値が保存された時刻。サーバーが、別の端末が同じ値へ戻した欄を見分ける。 */
  private savedAt = new Map<string, string | undefined>();
  private knownQuantities: Array<number | null> = [null];

  get quantityInput() {
    return this.quantityText;
  }

  set quantityInput(raw: string) {
    this.quantityText = raw;
    const rows = parseQuantityInput(raw) ?? 0;
    for (const key of this.unseen) if (toCellRef(key).pieceIndex < rows) this.unseen.delete(key);
  }

  reset(sheet: PartMeasurementSheetDto) {
    this.unseen.clear();
    const saved = savedValues(sheet);
    this.cells = Object.fromEntries(saved);
    this.known = new Map([...saved].map(([key, value]) => [key, [value]]));
    this.savedAt = savedTimes(sheet);
    this.quantityInput = sheet.quantity != null ? String(sheet.quantity) : '';
    this.knownQuantities = [sheet.quantity ?? null];
  }

  buildPatch(items: { id: string }[]): MeasurementSheetPatch {
    const screenQuantity = parseQuantityInput(this.quantityInput);
    const patch: MeasurementSheetPatch = { base: { results: [] } };
    if (screenQuantity !== null && this.isQuantityChanged()) {
      patch.quantity = screenQuantity;
      patch.base.quantities = [...this.knownQuantities];
      for (const [key, values] of this.known) {
        const ref = toCellRef(key);
        if (ref.pieceIndex >= screenQuantity && !this.unseen.has(key) && values.some((v) => v !== null)) patch.base.results.push({ ...ref, values: [...values], savedAt: this.savedAt.get(key) });
      }
    }
    const results: NonNullable<MeasurementSheetPatch['results']> = [];
    const rows = screenQuantity ?? this.knownQuantities[0] ?? 0;
    for (let pieceIndex = 0; pieceIndex < rows; pieceIndex += 1) {
      for (const { id: templateItemId } of items) {
        const key = resultKey(pieceIndex, templateItemId);
        if (!this.isCellChanged(key)) continue;
        results.push({ pieceIndex, templateItemId, value: normalize(this.cells[key]) });
        patch.base.results.push({ pieceIndex, templateItemId, values: [...this.knownValues(key)], savedAt: this.savedAt.get(key) });
      }
    }
    if (results.length > 0) patch.results = results;
    return patch;
  }

  hasUnsaved(items: { id: string }[]) {
    return this.isQuantityChanged() || this.buildPatch(items).results !== undefined;
  }

  /**
   * サーバーの今の記録表を画面に合わせる。触っていない欄はサーバーの値にし、触った欄は画面に残す。
   * sent はこの応答を返した保存。他の端末の値で画面が変わったら true。
   */
  merge(sheet: PartMeasurementSheetDto, sent?: MeasurementSheetPatch): boolean {
    const saved = savedValues(sheet);
    const times = savedTimes(sheet);
    for (const r of sent?.results ?? []) this.known.set(resultKey(r.pieceIndex, r.templateItemId), [r.value]);
    if (sent?.quantity !== undefined) {
      this.knownQuantities = [sent.quantity];
      // 自分が個数を減らして消えた行は画面に残し、個数を戻したときに送り直す。
      for (const key of this.known.keys()) if (toCellRef(key).pieceIndex >= sent.quantity) this.known.set(key, [null]);
    }
    let changed = false;
    const arrived: string[] = [];
    const cells = { ...this.cells };
    for (const key of new Set([...saved.keys(), ...this.known.keys()])) {
      const value = saved.get(key) ?? null;
      const known = this.knownValues(key);
      const isSame = sameValue(value, known[0]);
      // 届いたか分からない値があるときは、時刻を変えない(別の端末が元の値へ戻したのを見落とさないため)。
      if (known.length === 1 && isSame) this.savedAt.set(key, times.get(key));
      if (this.isCellChanged(key)) continue;
      if (!isSame) {
        changed = true;
        cells[key] = value ?? '';
        if (value !== null) arrived.push(key);
      }
      this.known.set(key, [value]);
      this.savedAt.set(key, times.get(key));
    }
    this.cells = cells;
    const quantity = sheet.quantity ?? null;
    // 他の端末が減らした行に、まだ保存していない値があれば、個数を受け入れず次の保存で選んでもらう。
    const rows = this.knownQuantities[0] ?? 0;
    const losesInput = Object.keys(cells).some((key) => {
      const { pieceIndex } = toCellRef(key);
      return pieceIndex >= (quantity ?? 0) && pieceIndex < rows && this.isCellChanged(key);
    });
    if (!this.isQuantityChanged() && !losesInput) {
      if (quantity !== this.knownQuantities[0]) {
        changed = true;
        this.quantityInput = quantity === null ? '' : String(quantity);
      }
      this.knownQuantities = [quantity];
    }
    const screenRows = parseQuantityInput(this.quantityInput) ?? 0;
    for (const key of arrived) if (toCellRef(key).pieceIndex >= screenRows) this.unseen.add(key);
    return changed;
  }

  /** 応答が無く、届いたか分からない保存の値を覚える。次の保存が自分の値を他人の値と取り違えないため。 */
  markUnconfirmed(sent: MeasurementSheetPatch) {
    const add = (key: string, value: string | null) => {
      const values = this.knownValues(key);
      this.known.set(key, [values[0], ...values.slice(1).filter((v) => !sameValue(v, value)), value]);
    };
    for (const r of sent.results ?? []) add(resultKey(r.pieceIndex, r.templateItemId), r.value);
    if (sent.quantity === undefined) return;
    const [saved, ...unconfirmed] = this.knownQuantities;
    this.knownQuantities = [saved, ...unconfirmed.filter((q) => q !== sent.quantity), sent.quantity];
    for (const key of this.known.keys()) if (toCellRef(key).pieceIndex >= sent.quantity) add(key, null);
  }

  /**
   * 別の端末が占有していると分かったとき、届いたか分からない値は、最後に送った値だけを自分の値とする。
   * 欄の保存済みの値は、時刻で確かめられるので残す。個数は2つ並べ、届いたと分かるまで未保存として扱う。
   */
  markHeldByOther() {
    for (const [key, values] of this.known) if (values.length > 1) this.known.set(key, [values[0], values[values.length - 1]]);
    const last = this.knownQuantities[this.knownQuantities.length - 1];
    if (this.knownQuantities.length > 1) this.knownQuantities = [last, last];
  }

  /** 食い違った欄を、保存済みの値にする(saved)か、画面の値で保存し直せるようにする(mine)。 */
  resolveConflict(conflict: MeasurementSheetConflict, keep: 'saved' | 'mine') {
    if (conflict.quantity !== undefined) {
      const quantity = conflict.quantity;
      this.knownQuantities = [quantity];
      if (keep === 'saved') this.quantityInput = quantity === null ? '' : String(quantity);
      else if (quantity !== null) {
        // 相手が減らして消えた行は、画面の値で送り直す。
        for (const key of this.known.keys()) if (toCellRef(key).pieceIndex >= quantity) this.known.set(key, [null]);
      }
    }
    const cells = { ...this.cells };
    for (const c of conflict.cells) {
      const key = resultKey(c.pieceIndex, c.templateItemId);
      this.known.set(key, [c.value]);
      this.savedAt.set(key, c.savedAt);
      this.unseen.delete(key);
      if (keep === 'saved') cells[key] = c.value ?? '';
    }
    this.cells = cells;
  }

  private knownValues(key: string) {
    return this.known.get(key) ?? [null];
  }

  private isCellChanged(key: string) {
    const values = this.knownValues(key);
    return values.length > 1 || !sameValue(normalize(this.cells[key]), values[0]);
  }

  private isQuantityChanged() {
    if (this.knownQuantities.length > 1) return true;
    const quantity = parseQuantityInput(this.quantityInput);
    return quantity === null && this.quantityInput.trim() !== '' ? true : quantity !== this.knownQuantities[0];
  }
}

function savedValues(sheet: PartMeasurementSheetDto) {
  const saved = new Map<string, string>();
  for (const r of sheet.results) {
    const value = normalize(r.value == null ? null : String(r.value));
    if (value !== null) saved.set(resultKey(r.pieceIndex, r.templateItemId), value);
  }
  return saved;
}

function savedTimes(sheet: PartMeasurementSheetDto) {
  return new Map<string, string | undefined>(sheet.results.map((r) => [resultKey(r.pieceIndex, r.templateItemId), r.updatedAt]));
}

/** サーバーが断ったと分かる失敗か。分からないとき(通信断・5xx など)は、保存が届いている場合がある。 */
export function isRejectedByServer(e: unknown) {
  const status = (e as { response?: { status?: number } } | null)?.response?.status;
  return status !== undefined && status >= 400 && status < 500 && status !== 408;
}
