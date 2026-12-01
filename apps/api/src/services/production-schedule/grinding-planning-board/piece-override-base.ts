/**
 * The placement a piece shows: its own override, or its parent's while it has none.
 * An own override replaces the whole inheritance, even with a null resource.
 * `entered` is never inherited, so writers must keep taking it from the piece's own row.
 */
export function resolvePieceOverrideBase<T>(
  overrides: ReadonlyMap<string, T>, itemId: string, parentItemId?: string | null
): T | undefined {
  return overrides.get(itemId) ?? (/^piece(ops)?:/.test(itemId) && parentItemId ? overrides.get(parentItemId) : undefined);
}
