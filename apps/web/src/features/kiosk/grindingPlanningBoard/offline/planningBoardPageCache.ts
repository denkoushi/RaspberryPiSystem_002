import { getResolvedClientKey } from '../../../../api/client';
import { isStalePlanningBoardSnapshotError } from '../../../../api/hooks/production-schedule/stalePlanningBoardSnapshotError';
import { parseEntityTag, weakEntityTag } from '../../offline/httpEtag';
import { internPlanningBoard } from '../usePlanningBoardQueryData';

import type { KioskGrindingPlanningBoardQuery } from '../../../../api/client';
import type { GrindingPlanningBoardResponse as Board } from '@raspi-system/shared-types';

const MAX_PAGES = 64;
type Page = { etag: string; data: Board };
type ReadPage = (cursor: number, pageSize: number, snapshotId?: string) => Promise<Board>;
export type FetchBoardPage = (
  params: KioskGrindingPlanningBoardQuery & { includeLoad: false; cursor: number; pageSize: number; snapshotId?: string; boardFields?: 'first' },
  options: {
    headers: Record<string, string>;
    valid: (data: Board) => boolean;
    isCurrent: () => boolean;
    staleError: () => Error;
    onNotModified?: (headers: Record<string, unknown>) => Board;
    onResponse: (headers: Record<string, unknown>, data: Board, status: number) => void;
  }
) => Promise<Board>;
export class StaleBoardRead extends Error {}
export class BoardPageMismatch extends Error {}

export class PlanningBoardPageCache {
  private sequence = 0;
  private identity?: ReturnType<typeof getResolvedClientKey>;
  private pages = new Map<string, Page>();

  private syncIdentity() {
    const identity = getResolvedClientKey();
    if (identity !== this.identity) {
      this.pages.clear();
      this.identity = identity;
    }
    return identity;
  }

  async read(
    params: KioskGrindingPlanningBoardQuery,
    fetchPage: FetchBoardPage,
    assemble: (read: ReadPage) => Promise<Board>,
    { conditional = true }: { conditional?: boolean } = {}
  ) {
    const seq = ++this.sequence;
    const identity = this.syncIdentity();
    const current = () => this.syncIdentity() === identity && seq === this.sequence;
    // Preserve the distinction between omitted and explicit filters, including plant and mounted seibans.
    const scope = JSON.stringify(Object.entries(params).filter(([, value]) => value !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))) + ':';
    const discard = () => {
      for (const key of this.pages.keys()) if (key.startsWith(scope)) this.pages.delete(key);
    };
    const attempt = async (full: boolean) => {
      const pending = new Map<string, Page>();
      const board = await assemble(async (cursor, pageSize, snapshotId) => {
        if (!current()) throw new StaleBoardRead();
        const key = scope + cursor + ':' + pageSize;
        const cached = !conditional || full ? undefined : this.pages.get(key);
        return fetchPage(
          { ...params, includeLoad: false, cursor, pageSize, snapshotId: cursor ? snapshotId : undefined, ...(cursor ? { boardFields: 'first' as const } : {}) },
          {
            headers: conditional ? { 'X-Planning-Board-Conditional': '1', ...(cached ? { 'If-None-Match': cached.etag } : {}) } : {},
            valid: (data) => Array.isArray(data.items) && (cursor > 0 || (typeof data.sourceRevision === 'string' && typeof data.siteKey === 'string')),
            isCurrent: current,
            staleError: () => new StaleBoardRead(),
            ...(cached ? {
              onNotModified: (headers) => {
                if (headers.etag !== undefined && headers.etag !== '') {
                  const responseEtag = parseEntityTag(headers.etag);
                  if (!responseEtag || weakEntityTag(responseEtag) !== weakEntityTag(cached.etag)) {
                    throw new BoardPageMismatch('Changed entity tag');
                  }
                }
                const fresh = typeof headers['x-planning-board-snapshot-id'] === 'string' ? headers['x-planning-board-snapshot-id'] : undefined;
                if ((!cursor && cached.data.nextCursor != null && !fresh) || (cursor && fresh && fresh !== snapshotId)) {
                  throw new BoardPageMismatch('Changed snapshot');
                }
                // Callers must treat cached items and other nested data as immutable.
                return { ...cached.data, snapshotId: fresh || snapshotId || cached.data.snapshotId };
              }
            } : {}),
            onResponse: (headers, data, status) => {
              if (status !== 304) internPlanningBoard(data, params.category);
              if (!conditional) return;
              const etag = status === 304 && cached ? cached.etag : parseEntityTag(headers.etag);
              if (etag) pending.set(key, { etag, data });
              if (pending.size > MAX_PAGES) pending.delete(pending.keys().next().value!);
            }
          }
        );
      });
      if (!current()) throw new StaleBoardRead();
      if (!conditional) return board;
      // Replace this scope atomically, dropping obsolete cursors and pages without validators.
      discard();
      for (const [key, page] of pending) this.pages.set(key, page);
      while (this.pages.size > MAX_PAGES) this.pages.delete(this.pages.keys().next().value!);
      return board;
    };
    for (let full = false; ; full = true) {
      try {
        return await attempt(full);
      } catch (error) {
        if (!current()) throw new StaleBoardRead();
        if (full || !(error instanceof BoardPageMismatch || isStalePlanningBoardSnapshotError(error))) throw error;
        if (conditional) discard();
      }
    }
  }
}
