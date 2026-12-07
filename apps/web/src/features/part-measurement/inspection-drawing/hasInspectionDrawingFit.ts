// API の part-measurement-drawing-dimension-map-candidates.ts と同じ規則。
// 「H7」「g6」のような英字+数字、または数値の直後で終わる英字だけ(「φ47H」)をはめあいと見る。x はねじ・面取りの×。
export function hasInspectionDrawingFit(text: string): boolean {
  return /(?<![A-Za-z0-9.])\d+(?:\.\d+)?(?:\s*(?![xX]\d)[A-Za-z]{1,2}\d{1,2}(?![A-Za-z0-9.])|(?![xX])[A-Za-z]{1,2}$)/u
    .test(text.normalize('NFKC').trim());
}
