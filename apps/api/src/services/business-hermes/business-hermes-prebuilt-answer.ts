import { logger } from '../../lib/logger.js';

export type PrebuiltStatus = 'hit' | 'miss' | 'stale';

/** Keep only the stable inputs. Check freshness after any question-specific reads. */
export function createPrebuiltAnswers<Key, Source, Material>(recipe: {
  build: (key: Key, source: Source) => Material | null;
  isCurrent: (key: Key, material: Material) => Promise<boolean>;
}) {
  const entries = new Map<Key, Material>();
  return {
    remember(key: Key, source: Source) {
      entries.delete(key);
      const material = recipe.build(key, source);
      if (material != null) entries.set(key, material);
    },
    async read<Answer>(key: Key, render: (material: Material) => Promise<Answer>) {
      const material = entries.get(key);
      if (!material) return { status: 'miss' } as const;
      try {
        const answer = await render(material);
        if (await recipe.isCurrent(key, material)) return { status: 'hit', answer } as const;
      } catch (error) {
        // The caller can still use its normal read when validation or enrichment fails; log so a failing DB is visible.
        logger.warn({ err: error }, 'Prebuilt answer check failed');
      }
      if (entries.get(key) === material) entries.delete(key);
      return { status: 'stale' } as const;
    }
  };
}
