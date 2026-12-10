/** Escape LIKE wildcards (`\`, `%`, `_`) so the value matches literally. */
export function escapeLikePrefix(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}
