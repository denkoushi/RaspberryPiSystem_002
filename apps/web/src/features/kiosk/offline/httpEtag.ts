const ENTITY_TAG = /^(?:W\/)?"[^"\r\n]*"$/;

export function parseEntityTag(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return ENTITY_TAG.test(trimmed) ? trimmed : undefined;
}

export function weakEntityTag(tag: string): string {
  return tag.replace(/^W\//, '');
}
