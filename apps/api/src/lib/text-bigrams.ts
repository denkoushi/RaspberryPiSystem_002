/** Distinct pairs of adjacent characters, ignoring whitespace. */
export function charBigrams(text: string): Set<string> {
  const chars = Array.from(text.replace(/\s/gu, ''));
  return new Set(chars.slice(1).map((char, i) => chars[i] + char));
}

/** Cosine similarity of two bigram sets; 0 when either is empty. */
export function bigramCosine(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (!a.size || !b.size) return 0;
  let overlap = 0;
  for (const gram of b) if (a.has(gram)) overlap++;
  return overlap / Math.sqrt(a.size * b.size);
}
