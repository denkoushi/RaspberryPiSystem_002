/** A planning generation token shaped like production: the leaderboard generation is nested JSON. */
export const planningGenerationToken = (rowsRevision: string, progressCount = '1', boardVersion = 1) => JSON.stringify({
  leaderboardGeneration: JSON.stringify({ rowsRevision, progressCount }), boardVersion
});
