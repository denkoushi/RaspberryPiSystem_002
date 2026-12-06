const UNDATED_LAST = '9999-12-31';

/** Orders by date with undated seibans last. */
export const compareSeibanDates = (dates: ReadonlyMap<string, string | null>) => (a: string, b: string): number =>
  (dates.get(a) ?? UNDATED_LAST).localeCompare(dates.get(b) ?? UNDATED_LAST);

/** Inserts each addition, earliest first, before the first entry with a later date; undated ones go last. */
export function insertSeibansByDate(
  entries: string[], additions: readonly string[], dates: ReadonlyMap<string, string | null>
): void {
  for (const fseiban of [...additions].sort(compareSeibanDates(dates))) {
    const date = dates.get(fseiban);
    const index = date == null ? -1 : entries.findIndex((existing) => {
      const existingDate = dates.get(existing);
      return existingDate != null && existingDate > date;
    });
    entries.splice(index < 0 ? entries.length : index, 0, fseiban);
  }
}
