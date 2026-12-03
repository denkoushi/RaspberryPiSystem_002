/** Board reads must bypass HTTP caches. */
export const PLANNING_BOARD_NO_CACHE_HEADERS = { 'Cache-Control': 'no-cache, no-store', Pragma: 'no-cache' } as const;

/** False when the response came from a redirect to another path. */
export function isPlanningBoardFinalPath(response: { request?: { responseURL?: unknown } }, path: string): boolean {
  const finalUrl = response.request?.responseURL as string | undefined;
  return !finalUrl || new URL(finalUrl, window.location.origin).pathname.endsWith(path);
}
