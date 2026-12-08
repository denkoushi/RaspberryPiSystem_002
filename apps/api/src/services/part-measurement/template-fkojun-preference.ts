/** 日程行の工順に一致する専用版を先に、無ければ共通版('')の順で探す。 */
export function templateFkojunLookupOrder(scheduleFkojun: string | null | undefined): string[] {
  const s = (scheduleFkojun ?? '').trim();
  return s ? [s, ''] : [''];
}

/** 既存のテンプレ・表・セッションの工順が空か日程行と同じなら使える(共通版で始めた既存の下書きを再開できるようにするため)。 */
export function isTemplateFkojunUsableForSchedule(
  templateFkojun: string | null | undefined,
  scheduleFkojun: string | null | undefined
): boolean {
  const t = (templateFkojun ?? '').trim();
  return !t || t === (scheduleFkojun ?? '').trim();
}

/** 専用版→共通版の順で同期的に探し、最初に見つかったものを返す(共通版で始めた既存の下書きを再開できるようにするため)。 */
export function pickByTemplateFkojunPreference<T>(
  scheduleFkojun: string | null | undefined,
  find: (fkojun: string) => T | null | undefined
): T | undefined {
  for (const fkojun of templateFkojunLookupOrder(scheduleFkojun)) {
    const found = find(fkojun);
    if (found != null) return found;
  }
  return undefined;
}

/** 専用版→共通版の順で非同期に探す。専用版が見つかったときは共通版を問い合わせない(共通版で始めた既存の下書きを再開できるようにするため)。 */
export async function findByTemplateFkojunPreference<T>(
  scheduleFkojun: string | null | undefined,
  find: (fkojun: string) => Promise<T | null>
): Promise<T | null> {
  for (const fkojun of templateFkojunLookupOrder(scheduleFkojun)) {
    const found = await find(fkojun);
    if (found != null) return found;
  }
  return null;
}
