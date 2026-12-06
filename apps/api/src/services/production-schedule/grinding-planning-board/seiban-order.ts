export function insertSeibansByDate(
  entries: string[], additions: readonly string[], dates: ReadonlyMap<string, string | null>
): void {
  for (const fseiban of additions) {
    const date = dates.get(fseiban);
    const index = date == null ? -1 : entries.findIndex((existing) => {
      const existingDate = dates.get(existing);
      return existingDate != null && existingDate > date;
    });
    entries.splice(index < 0 ? entries.length : index, 0, fseiban);
  }
}
