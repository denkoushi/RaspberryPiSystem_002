# KB-418: 製番ボード (grinding planning board) reopens were rebuilt every time

- Status: `active`
- Scope: kiosk 製番ボード (`/kiosk/production-schedule/planning-board`), API `GET /api/kiosk/production-schedule/grinding-planning-board` and `/load`

## Context

2026-10-09. Opening 製番ボード on a kiosk took 5–12 s on almost every visit. Measured from the Pi5 Caddy access log (`/var/log/caddy/`, JSON `duration`).

## Symptoms Or Trigger

| Endpoint | Before | Reopen inside the cache window (after #1897) |
| --- | --- | --- |
| `grinding-planning-board` (first page) | 4.6–5.4 s | about 1.5 s |
| `grinding-planning-board/load` | 9.3 s | about 0.7 s |

The fast case almost never happened in production: kiosks reopen the board less often than the cache windows below.

## Investigation

- The API already reused results while the planning generation token was unchanged, but every reuse path had a short time limit unrelated to data changes.
- The generation token was read from `CsvDashboardRow` itself (about 6 million rows in total) on every request.
- After #1904, `/load` stayed fast after 11 minutes (0.49 s) while the first page did not (3.46 s). The first-page payload lived only in the shared cursor snapshot store (`routes/kiosk.ts`, 5 minutes, shared with 順位ボード continue).

## Root Cause

Three independent time limits forced a rebuild although the source data had not changed:

1. The winner `baseWhere` was recomputed per request.
2. The `/load` aggregate cache expired after 10 minutes. The limit was a safety valve because the token missed delete-only changes in three tables.
3. The first-page payload expired with the cursor snapshot after 5 minutes.

## Fix

| PR | Change |
| --- | --- |
| #1897 | Resolve the winner `baseWhere` through the generation cache |
| #1902 | Read the `CsvDashboardRow` part of the token from a one-row revision (`CsvDashboardRawRevision`, maintained by 4 triggers; migration `20261009120000_add_production_schedule_row_revision`) |
| #1904 | Add `progressCount` / `externalCompletionCount` / `orderSupplementCount` to the token, then keep the `/load` aggregate for 12 hours |
| #1909 | Keep the completed first-page payload in a per-store cache (16 entries, LRU, 12 hours) checked against the token; cursor snapshots keep their 5 minutes |

All caches are in process memory and disappear when the API container restarts. The 12-hour limit remains only as an upper bound for a future write that does not advance the token.

Behaviour change in #1909: when the token changes during the reuse check of a first page, the API rebuilds instead of returning 409 at once; the final token check still returns `STALE_PLANNING_BOARD_SNAPSHOT` if the data keeps changing.

### Rewarm after board writes (2026-10-19)

Successful kiosk PUTs for overrides, pins, rank, resource-order (including bulk), seiban-order and due-scope schedule a background rewarm; resource-capacity does not. The per-store/site scheduler debounces for 200 ms and collapses writes during a run into one pending follow-up. Each run rebuilds at most three unexpired entries with the newest `lastUsedAtMs`, sequentially, using the normal first-page preparation and cold-build path.

The generation token remains unchanged. Rewarm stores the original deduplicated `requestedFseibans`, so a seiban-order write recomputes the selected list against the latest registered order. Builds share a per-store promise keyed by filter fingerprint and generation; a real first-page read can join it and still creates its own cursor snapshot. Successful background builds populate the existing 12-hour/16-entry cache without cursor creation, material-arrival lookup or the normal request performance flush. Reuse updates recency without extending expiry. Background errors are logged at debug and never affect the write response.

### Live placement badges (2026-10-25)

Placement is response-only enrichment, like material arrival: it does not enter cached projections, cursor snapshots, generation tokens or `itemRevision`. Each page batches its trimmed `productNo` values into one `OrderPlacementBranchState` query restricted to `slipKind = manufacturing_order`, then resolves `MobilePlacementShelf` labels in one batch. Branches on the same shelf collapse to the newest `updatedAt`; shelves appear newest first, with raw shelf codes as the label fallback. No matching state means no `placement` field.

The three table badge positions show the sky placement badge instead of material arrival; the forward Gantt process-chip strip shows only the placement badge (it never had a material badge). Multiple shelves open a list through the existing anchored portal, avoiding clipping by table/track overflow; clicking the badge does not select or drag the row. Dates use the kiosk Tokyo formatter, and old records retain the same tone. Gantt strip fitting reserves badge width and shifts a following strip when even the badge and folded chips cannot fit on the two available lines. Other Gantt modes and screens are unchanged.

Device follow-up (2026-10-25): the forward Gantt showed no badge on the device, because a strip is drawn once per part (seiban + part code) under the part's first bar, while placements match per process row's `productNo`; the matched row could be a later process or a completed one (completed rows are not forward bars). The page now merges every visible row's shelves per part key (`PlanningBoardPlacementContext`, newest first, deduplicated by shelf code) and the forward strip reads that map, falling back to the bar's own item. Tables still show each row's own placement.

## Validation

Local placement validation (2026-10-25): API service orchestration tests passed (65), along with the web badge, table, chip-strip and Gantt view tests (103). Shared-types build, web `tsc --noEmit`, API `tsc --noEmit -p tsconfig.build.json`, targeted ESLint and `git diff --check` passed. The worktree first needed Prisma Client generation and builds of the existing `shelf-layout-core` / `part-search-core` packages. No database, commit, push or deploy was used.

Local rewarm validation (2026-10-19): the grinding-planning-board service test group and route tests passed (178 tests; 37 database integration tests skipped without `TEST_DATABASE_URL`). Coverage includes cold-build equality, recomputed seiban selection, concurrent reads, joining rewarm, failed-build retry, debounce/follow-up, site/store isolation and the three-entry limit. Changed TypeScript files passed ESLint, and `tsc --noEmit -p tsconfig.build.json` passed. The requested `tsc --noEmit -p .` remains blocked by the existing `rootDir: src` configuration including files outside `src` (TS6059); no config changes were made for this task.

Production Pi5, 2026-10-13, main `86dd89ef` (includes all four PRs), same kiosk:

| Time | First page | `/load` | Note |
| --- | --- | --- | --- |
| 09:15:17 | 4.15 s | 7.73 s | first open after the nightly CSV import changed the generation |
| 09:15:24 | 0.89 s | 0.18 s | 7 s later |
| 09:22:40 | 0.35 s | 0.26–0.32 s | 7.3 minutes later (previously a full rebuild) |

`CsvDashboardRawRevision.revision` for the production schedule dashboard moved from 0 (2026-10-09) to 150563 (2026-10-12 22:09), so CSV imports advance the token.

## Client Snapshot Replacement (2026-11-06)

- Symptom: the 5-minute planning-board refresh replaced the completed list with the first 160 items while cursor pages were pending, temporarily removing later Gantt bars.
- Fix: `useKioskGrindingPlanningBoardProgressive` keeps the completed snapshot for the same `paramsKey` and buffers the replacement pages locally. Only the final page publishes the replacement. Initial loading and scope changes still publish each page; a first page without a cursor replaces immediately.
- Readiness follows the displayed snapshot: background replacement keeps `hasStableData`, `scopeReady` and `isComplete` true and `isAppending` false. The page's rank readiness conditions stay satisfied without showing 「一覧を追加取得中…」.
- Cursor failures, including exhausted STALE 409 retries, retain the completed display and readiness, and use the existing `appendError` notice. Initial partial-load failures remain incomplete. A manual `refetch()` reports replacement failure through `isError`.
- `refetch()` now waits for the replacement to be published and rendered, including STALE retries. Write-queue refresh and conflict recovery therefore cannot acknowledge only the first page or prematurely clear confirmed writes. The existing item and order overlays retain acknowledged changes and pass the confirmed source revision to the next save; the write queue and page need no changes.
- Validation: progressive-hook tests passed (22 tests, about 3 seconds), including polling, explicit refetch, invalidation, multiple deferred pages, initial/scope progressive loading, STALE retry exhaustion and a connected write-queue check for saved fields, confirmed order and source revision. Planning-board feature/page tests passed (30 files, 435 tests, about 12 seconds). Web `tsc --noEmit` passed after rebuilding the existing shared-types output, which was stale locally. No API code, page sizes or polling intervals changed.

## Schedule-source dropdown and scoped reuse (2026-11-09)

- The toolbar uses one shared portal dropdown for 「区分」 and 「工程」, following the existing single-resource picker's zoom, dismissal and focus behavior. The source preference uses `kiosk-planning-board-schedule-source`, schema version 1, default `both`; the existing category preference is unchanged.
- Board reads, deferred `/load` and `/process-chips` accept `scheduleSource=general|dCompany|both`. The source helper reads the existing minutes-kind memberships: `INTERNAL` matches 一般, `D_COMPANY` matches D社, dual membership matches either, and missing membership remains visible in every source. `both` bypasses the membership read and retains the existing SQL predicates.
- The server filters the selected seibans before reading/projecting board items and adds bound exclusions to the existing load predicate. Process-chip identities are filtered on the API; special-due counts continue to derive from the returned display items. Resource capacity/minutes settings and per-seiban due detail retain their existing scope. Registration candidates, registrations/count/limit, machine names and unchecked registrations remain unfiltered.
- The source is part of web query keys, the progressive hook's existing `paramsKey`, write/history scopes, server snapshot fingerprints, rewarm requests and load-cache keys. Fingerprints also include the resolved exclusions, so a changed membership set cannot reuse a previous filtered payload/cursor without a CSV-generation change.
- Seiban-order writes still use the complete `registeredFseibans`. Resource drag and bulk requests carry the source; filtered rank writes merge the requested order into the complete resource order while preserving the slots of hidden items. Rank numbers can be normalized to preserve that global order; registration state is not replaced with a visible subset. Filtered responses contain only the requested/visible items.
- Local verification: the isolated API source/order tests passed (8 tests). Web toolbar/preference/client tests had 64 passes and one existing single-resource picker accessible-name failure; the unchanged HEAD component/test reproduced the same failure. Page/progressive and API service tests could not collect because the installed Zod 3 lacks `guid()` used by existing shared types; route collection also hit a missing `@prisma/adapter-pg`. Shared-types build and web/API type checks failed against existing dependency/generated-type mismatches; changed-file ESLint could not start because `typescript-eslint` was absent. Full acceptance verification remains incomplete. No PostgreSQL integration tests, commit, push or deployment were performed.

## Write queue recovery (2026-11-10)

- Failed recovery blocks writes until polling supplies a changed board revision or item-array reference, or an explicit refresh is accepted. Successful recovery reads the complete refetch response revision before continuing independent queued writes; known stale revisions cannot replace it.
- A successful due-scope mutation remains a successful save even if its follow-up reads fail. The existing refresh error is shown in due detail. If the board read fails, edits for that seiban stay pending until a complete board refresh supplies an item revision beyond the captured and confirmed revisions; other seibans and independent queued writes can continue. Processing-scope writes can leave other items in the same seiban unchanged. A due write that changes no item revision (same date) never satisfies that condition, so the explicit refresh in due detail (`acceptRefreshedState`) also releases held seibans.
- Unmount cancels unsent writes through their failure callbacks; in-flight responses are ignored. Due-action callbacks guard state updates after unmount.
- Missing-item confirmed entries are intentionally retained: item absence and an opaque board revision alone cannot distinguish a delayed pre-save snapshot from a post-save removal. Removing them without that evidence could break the stale-GET overlay. This leaves the original long-session retention concern unresolved.
- Scope: local web implementation and focused regression tests only; no API, database or deployment changes.
- Local validation: queue tests passed (13); focused due-save/refetch and order-conflict/stale-GET page tests passed (5). The original queue failed the three new recovery/unmount regressions. The full page file had 206 passes and one split-button enabled-state failure; the same split test timed out with the unchanged HEAD queue/test, so complete page acceptance remains unverified. Web type checking passed after building the existing `part-search-core` dependency, and changed-file ESLint passed.

## Settings refresh across kiosks (2026-11-10)

- **Symptom**: daily hours and per-part minutes edited on one kiosk did not reach a board left open on another kiosk (the queries had a 10-minute `staleTime` and no interval, and the board stays mounted for days).
- **Fix**: both settings queries refetch every 60 seconds (`PLANNING_BOARD_SETTINGS_REFETCH_MS`). A capacity save that finishes while a fetch is in flight invalidates the query, so the older fetch cannot bring back the previous value.
- **Not covered**: if a periodic fetch finishes while a capacity save is still in flight, the board can show the old value until the save returns.

## Load aggregate rebuild cost and invalidation (2026-11-12)

- **Symptom**: production `grinding-planning-board/load` took 4–5 s whenever the saved aggregate could not be reused. The API log showed 12 rebuilds in 33 minutes. Eight were startup warmup (two bursts of 4 sites after blue/green switches). The others were user requests next to page builds and board writes. Rebuilds that ended in 409 are not logged, so 12 is a lower bound.
- **Cause 1, PostgreSQL 18 JIT**: the aggregate SQL has an estimated cost of about 622k, above `jit_above_cost` (100k) and `jit_optimize_above_cost` (500k). Production uses the same `pgvector/pgvector:pg18` image and default JIT settings. Locally, EXPLAIN ANALYZE showed 2.6 s of JIT time (inlining 0.25 s, optimization 1.4 s, emission 1.0 s) against about 0.8 s of execution. This is the same pattern as KB-452.
- **Cause 2, over-broad invalidation**: the aggregate cache used the full board generation token. That token also changes on order, pin and rank writes (`boardVersion`/`boardUpdatedAt`), resource master, machine names and capacity. None of those affect the saved aggregate, because the category filter runs after the cache.
- **Not a cause**: the page path (`includeLoad`) and `/load` already share one cache entry (same token, the web default `scheduleSource` is `both`), so they do not evict each other.
- **Fix**:
  - `readAggregatedLoadSummary` runs the aggregate inside a transaction that first runs `SET LOCAL jit = off`. The transaction has an explicit 120 s timeout and 15 s maxWait; Prisma's default of 5 s is too close to Pi5 times.
  - The cache stays keyed by the root client. The SQL text and aggregation are unchanged.
  - `readPlanningSnapshotGenerationDetails` adds `loadGenerationToken`. It covers the leaderboard generation, row/piece/pieceops overrides (count and max `updatedAt`), the piece set fingerprint, minute sources and part minutes.
  - Both load call sites use `loadGenerationToken` for the cache key, the old-entry purge and the post-compute check. `/load` also uses it for its final 409 check.
  - The page path keeps its full-token 409 check.
- **Measurement (local)**:
  - Setup: Postgres 18.6 in Docker on an M-series Mac. Synthetic data: 137k CsvDashboardRow (101k winners), 1,600 pieces with 836 op splits, and 1,847 overrides on the measured site.
  - Method: the whole `readGrindingPlanningBoardLoadSummary` call, without cache. Old and new ran interleaved in one session, 3 × 6 runs each.
  - Results: median 1.60 s → 0.67 s. Old ranged 1.28–2.80 s; new ranged 0.51–0.80 s. The output hash was identical.
  - In earlier separate runs, old code with JIT on measured 2.6–4.1 s.
- **Tests**:
  - Unit tests: `SET LOCAL jit = off` runs on the same transaction client before the aggregate. Each kept input changes `loadGenerationToken`, and each dropped input does not.
  - Integration tests (`TEST_DATABASE_URL`, skipped in CI): JIT is off during the aggregate and back on afterwards on the same connection. The new path matches the former direct query row for row.
  - The other 13 integration tests in that file fail locally both with and without this change, because of fixture problems: the test-bar query is intercepted by the override stub, and a piece fixture violates `PSSPiece_position_positive`.
- **Not measured**: production JIT settings and plan cost (the read-only production query was not permitted), Pi5 time with JIT off, and the production rebuild rate after the narrower token. The Pi5 rebuild may still be above 1 s; the remaining cost is scans, the DISTINCT ON sort spilling to disk, and the final group. Startup warmup rebuilds are unchanged.

### Row-id collation in the load aggregate (2026-11-12)

- **Production breakdown** (read-only, site Mac, 16,539 output rows): the load aggregate took 4,162 ms. The winner filter `"id"::text = ANY(text[])` ran as the third key of the partial index `csv_dashboard_row_prod_schedule_resource_norm_idx` under the database collation (en_US.utf8), which compares the array in collation order. Writing it as `"id" COLLATE "C" = ANY(text[])` turns it into a hashed filter; the result is identical because equality under a deterministic collation is byte equality.
- **Effect**: 4,162 ms → 3,035 ms with the same output (md5 `4228af14…` for every variant). Narrower source columns, `work_mem` 32MB and `COLLATE "C"` on the sort keys gave no further gain beyond noise (2,927–2,934 ms), so only the id collation was shipped.
- **Scope**: only the load aggregate's base WHERE uses the C-collated predicate (`useCCollation` in `max-product-no-winner-materialization.ts`); other leaderboard SQL is unchanged until each is measured in production.
- **Remaining cost** (after the change): DISTINCT ON sort about 580 ms, GROUP BY sort about 510 ms, row fetch about 520–670 ms with no buffer hits.

## Gantt row reuse and folded windows (2026-11-12)

- Scope: local web implementation for forward Gantt, especially the two-machine view; no API, text, scheduler, virtualization, or deployment changes.
- Stable event bridges read current bars/revisions, focus callbacks and write-gate/pending state through layout-effect refs. Capacity callbacks depend on mutation functions rather than the mutation result object. Chain-position maps depend on ownership rather than the entire shared context.
- Selection sets are derived from rendered rows, including folded date rows, and retain their identity when membership is unchanged. Rows receive the focused seiban only when they contain that seiban; parent CSS supplies the same dimming to other forward bars and operation underlines without rendering those rows. Existing ring classes remain unchanged.
- Drag start/end remain synchronous; subsequent previews are coalesced per animation frame. A changed resource, row, target bar, placement or marker position publishes row state. Otherwise only the ghost position and arrow geometry update. Pointerup still hit-tests the final real coordinates synchronously, including cross-pane drops before a pending frame. End/cancel discards pending previews.
- Single-resource header totals/value counts and the operation-editor context are memoized. Folded windows use sorted start/end indexes and an active bar set, preserving scheduler order; clipping still uses the original segment/metadata clipping function.
- Regression coverage: folded/partner-row render counts, equal-revision refreshes, legend focus, preview batching/cancellation, cross-pane pointerup before rAF, operation-context identity and indexed/full-scan equality across seven scales, three capacities, both break settings and three pixel widths.
- Validation: 12 relevant test files / 563 tests passed across the staged runs (15 added cases); final web type-check, changed-file ESLint and whitespace checks passed.
- Browser boundary: bundled Chromium headless shell could not start under the local sandbox (`bootstrap_check_in` permission denied). Tailwind generated the intended opacity/saturation selectors; actual Chromium appearance and Pi timing remain unverified. No jsdom performance benchmark was run.

### Board unavailable during the morning schedule import (2026-12-18)

- **Symptom**: every morning (seen 2026-12-15 to 12-18) the 2nd-plant kiosks showed 「一覧を読み込めませんでした。」. On 12-18 the API returned 31 × 409 `STALE_PLANNING_BOARD_SNAPSHOT` from 07:10:18 to 07:17:58 JST (25 board first pages, 1 continuation at cursor 160, 5 `/load`), then recovered by itself.
- **Cause**: the 07:08 Gmail import ingested 7 production-schedule messages one after another (07:08:34–07:17:58), each in batches of 5,000 keys. The statement-level row triggers bump `CsvDashboardRawRevision.revision` on every batch, so `rowsRevision` inside the generation token changed every few seconds. A board build takes 2–14 s under that load, so the final token check (`buildPlanningPayload`), the continuation check, `/load` and the load-summary check failed on every attempt, and client retries cannot converge. The last 409 coincides with the last message's ingest. The 07:16 `CSV ingestion failed` (5 s interactive-transaction timeout) is a separate symptom of the same DB load, not the cause.
- **Change**: the four checks compare tokens with `isSamePlanningGenerationIgnoringScheduleImport`, which ignores only the two components the import moves: `leaderboardGeneration.rowsRevision` and `pieceSetFingerprint` (on 12-18 about 1,000 of 1,194 piece sets had their version bumped between 07:08 and 07:12 JST, because piece-sync bumps the set version when the parent row is rewritten). Progress sync is skipped for this CSV (`missing_progress_column`), so `progressCount` stays strict. Every other component (board state, overrides, mounts, minutes, capacity, etc.) still has to match, so board edits keep the clean 409 restart. During an import the "consistent" view at the first token is already a half-ingested state, so the strict check protected nothing there; the next poll picks up the newer rows. A build that saw this drift is served once but not kept for reuse; cache keys and reuse lookups stay strict. The list and `/load` are separate requests, so a list and its load totals can briefly differ during the import, as they already could between those requests.
- **Not addressed**: the 07:16 ingestion failure (5 s interactive-transaction timeout), and `fkojunstStatusMailRowsRevision`, which a status-mail import may move in the same way.

## Prevention

- Unit tests cover reuse across the 5-minute store lifetime, token change, the 12-hour limit and LRU eviction (`grinding-planning-board.service.unit.test.ts`); delete-only token changes are covered in `leaderboard-shell-snapshot-generation` tests.
- When a new input is added to the board projection or the load aggregate, add it to the generation token; inputs of the saved load aggregate also go into `loadGenerationToken` (`grinding-planning-board/state.ts`). A missing input now stays stale for up to 12 hours instead of 5–10 minutes.

### Load aggregate sort keys (2026-11-12)

- **Production measurement** (read-only, site Mac, 16,537 rows, with the C-collated id filter): 2,809 ms. The largest steps were the DISTINCT ON sorts (Incremental Sort about 710–757 ms with about 38,900 temp blocks, then sorts of about 535–633 ms and 424–456 ms).
- **Change**: the DISTINCT ON / ORDER BY keys now start with the text keys, put `pieceId` and `opBarFromOpNo` after them, and compare the text keys with `COLLATE "C"`. `sourceRowId` stays last in its original collation, so each group keeps the same row. `SUM("requiredMinutes")` drops its `ORDER BY` because `requiredMinutes` is a GROUP BY key and every value in a group is equal.
- **Effect**: 2,809 ms → 1,977 ms (EXPLAIN 2,190 / 1,798 ms); the output was identical for all variants (md5 of sorted rows `e846e948…`). `work_mem` 32MB with parallel workers off was slower (2,517 ms) and was not adopted.
- **Settings seen**: shared_buffers 128MB, work_mem 4MB, effective_cache_size 4GB; `CsvDashboardRow` heap about 837 MB with about 328k dead tuples. About 30k blocks are read from outside shared buffers on each run; any change there needs a separate decision.

### Resource-swap lookup and partial-index statistics (2026-11-18)

- **Production measurement** (read-only, 2026-11-17): board pages 1–2 took a median of 1.9 s (max 3.1 s). The process-arrival resource-swap lookup (`process-arrival-resource-swap.ts`, FKOJUNST rows by `BTRIM(FSEZONO) = ANY(...)`, about 640 values) took 1.2–1.4 s per page as a Seq Scan over `CsvDashboardRow`. With the index forced, the same query took 156 ms cold and 65 ms warm.
- **Cause**: `csv_dashboard_row_fkojunst_sezono_idx` (migration 20261117130000) is a partial index. PostgreSQL does not use expression statistics of partial indexes for row estimates, so the planner guessed 0.5% per value (4,790 rows) even after a manual `ANALYZE "CsvDashboardRow"` on 2026-11-17 22:46 UTC. The non-partial FSEIBAN index on the same table estimates 8 rows per value.
- **Change**: a non-partial index on `("csvDashboardId", BTRIM("rowData"->>'FSEZONO'))` (migration 20261118090000).
- **Result after deploy** (#2909, merge `bb7e63d1`, deploy run `20261117-231128-4328ba`; one manual `ANALYZE "CsvDashboardRow"` with user approval at 2026-11-17 23:32 UTC): the swap lookup dropped from 1.6–4.6 s to 22–53 ms and uses the new index. Board page median: 4K kiosk 1,650 → 485 ms, HD kiosk 1,939 → 612 ms. `/load` 5.2 → 0.48 s (single sample, for reference).
- **Rule**: an expression index meant to steer the planner must be non-partial. A new expression index has no statistics until the table is next analyzed; on this table autoanalyze needs about 158k changed rows, and the deploy gate (`validate-expand-only-migrations.py`) rejects `ANALYZE` in migrations, so check `pg_stats` for the index after deploy.

### Repeated reads before an order save (2026-12-25)

- Symptom: saving one drag on machine 021 (about 6,400 bars) took 6.5 s on a production copy (Mac), and 36.8 s on the Pi at 17:55 JST while other work was running. Lock waits were close to zero.
- Cause: the save looked up the source row of every bar before the transaction, looked up the piece sets of those rows, and then read the same lane again under the locks. The locked read already holds every value the save uses.
- Fix: a save with lane revisions or a schedule-source filter takes the source row IDs from the locked lane read. Only piece bars are looked up before the transaction, because their part locks must be taken first. Screens that send neither keep the old path.
- `lockSessakuPieceParts` replaces `acquireSessakuPieceLogicalLocks` where the caller does not use the expanded keys. The lock name depends only on FSEIBAN and FHINCD, so the locks are the same.
- Error codes are unchanged: a bar that is missing from the lanes is looked up once more, and `STALE_PLANNING_BOARD_ITEM` still wins over a changed lane when its source row is gone. Only when the save fails for a second reason too does the 409 code differ: `STALE_PLANNING_BOARD` (a filtered save without lane revisions) or `RESOURCE_MOVE_TEST_BARS_UNSUPPORTED` now comes first. Nothing is written either way.
- Measured on a production copy: one bar 3.58 s → 1.88 s (median of 8), an order that rewrites 4,195 rows 3.75–5.71 s → 2.03–2.77 s, 92 → 72 queries. The time until board reads on other screens are back to normal after a save did not change (about 3–7 s).

### Slow completion with about 1,430 registered orders (2026-12-23)

- **Symptom**: the 08:23 JST import raised the registered orders to about 1,430 (about 10,000 bars). Six completion operations took a median of 8.4 s (max 17.7 s), of which up to 14.6 s was waiting for the board locks.
- **Cause**: the automatic unit split held the same exclusive locks for about 26 s per call and split nothing. It read the rows of every registered order in one query, exceeded PostgreSQL's 32,767 bind values (`P2029`), and ran out of its budget again on every round.
- **Change (split)**: candidates are searched before the locks, 200 orders at a time in board order, and only rechecked under the locks. The locked part reads only the orders of the selected lots.
- **Change (paged reads)**: once the split made progress, every split advanced the board generation and a reader on pages 2 and later got 409 repeatedly (5 of 11 reads, up to 3 in a row). A continuation now serves the list stored with its first page, including state, order and page metadata, and does not read the current generation. Arrival, placement and pair annotations are still read per page. The next first page returns the new generation, and saves still compare `itemRevision` / `laneRevisions`, so an older list cannot overwrite a newer save.
- **Still 409**: a snapshot that expired (1 minute after its last read, or 5 minutes after it was created) or belongs to another process, a continuation whose request differs from its first page, and a first page whose generation changes while it is built.
- **Measured** on a local copy of production data (Mac): lock wait of a completion, median 5.4 s to 0.2 s, max 5.8 s to 0.6 s. With 24 lots split during 200 s, 12 of 14 full board reads succeeded; the two 409s were first pages and never consecutive.
- **Rejected**: pausing 30 s between splits. Reads still failed twice in a row, and about 1,600 waiting lots would have taken half a day.

### Slow order saves on machine 021 (2026-12-25)

- Symptom: undoing one move took 77.9 s at 17:56 JST. `resource-order/bulk` alone took 36.8 s and rewrote 3,940 of the 6,383 ranks on the machine; other kiosks' board reads slowed to 3–10 s for the next two minutes.
- Cause: every order save renumbered the whole lane from 1. Completed bars leave gaps, so the next save closed them and rewrote bars nobody had moved (about 7 ms per row on the Pi).
- Fix: `resourceOrderRanks` keeps the largest set of current ranks that still sorts correctly and numbers only the rest. A moved bar always gets a new rank: keeping rank 6383 at position 21 would push every later rank up to 12745. The first 10 bars always get 1–10 because the rank picker offers those numbers. A partial bulk request still numbers from 1.
- Undoing a move to another machine (`restoreLanes`) uses the same numbering. It used to renumber each band from 1, so undoing one move into a lane with gaps wrote 6,373 rows; it now writes 1 (3.03 s to 1.71 s on the copy). Lanes that hold test bars still renumber from 1.
- `entryOrder` now compares the whole lane before and after, so a request that holds only the renumbered bars still records the bar the user moved.
- Limit: moving a bar far forward in a lane without gaps still writes every bar in between. Ranks below the tenth bar may differ from the position. Do not derive a position from `alternateRank`.
- Measured on a production copy: the order save of 12/25 17:53 writes 1,574 rows instead of 4,195 and takes 1.53–1.54 s instead of 2.24–4.14 s; its undo takes 1.51–1.52 s instead of 2.00–2.17 s. Moving the last bar to position 20 still writes about 6,360 rows and takes the same 2.4 s as before. The time until board reads on other screens are back to normal after a save did not change.

### Larger continuation pages (2026-12-23)

- With about 1,430 registered seibans the board holds 10,000 to 12,000 items. At 640 items per page the client read 17 to 19 continuation pages one after another, and every page repeated the per-board data and queries.
- The limit is now 3,840 (`GRINDING_PLANNING_BOARD_MAX_PAGE_SIZE` in shared-types), used by the API schema, the API service and both web modes. The first page stays at 160 items. Inside one page the heaviest read (process arrival) runs beside the others, so one request uses at most two DB connections.
- Local measurement on a production copy (cutting / grinding, three interleaved rounds, busy Mac): continuation pages went from 3.1-4.2 s / 4.9-6.4 s to 2.3-2.7 s / 2.4-3.0 s in total, with 3 / 4 pages instead of 17 / 19. No items are dropped. The production effect is not measured yet.
- An older web page that still sends 640 keeps working. The older API rejects 3,840 with 400, so roll the API and the web back together.

### Process chips read every source row of the seiban (2026-12-25)

- Symptom: `process-chips` took 0.28 s at the median and up to 4.5 s in production, and one screen sends dozens of them in a row.
- Cause: every request read all schedule rows of its seibans.
- Fix: `process-chips.ts` keeps the chips of the requested parts per seiban (up to 6,000 seibans, 12 hours) and uses `ProductionSchedulePlanningSourceChange` to reread only the seibans that changed. A request reads only its own missing parts, and requests do not wait for each other. When another request advanced the cache meanwhile, a load keeps only the parts that did not change since it read them.
- Rejected: loading all parts of a seiban at once, one load at a time. Later requests hit more often, but the first request after a start or an import took up to 5 times as long as before.
- Limit: requests that together cover more than 6,000 seibans evict each other and read the rows again.
- Measured on a production copy, two runs, 6 requests for 5,367 parts of 521 seiban: 0.04-0.09 s instead of 0.60-0.81 s when nothing had changed, 0.06-0.07 s instead of 0.76-0.89 s right after one completion, and 0.09-0.11 s instead of 1.08-1.29 s for 4 terminals at once. Every reply matched the old one. When nothing is cached the time stays about the same: 0.73-0.88 s instead of 0.71-0.76 s after a start, and 0.63-1.00 s instead of 0.67-0.78 s after 450 seiban changed at once.

### Completion and piece operations read the lane twice (2026-12-26)

- Symptom: a completion, or a cutting piece operation (completion, operation completion, split, merge), read and built every bar of the machine lane twice inside the save transaction, before and after the write. The lane of machine 021 has about 6,400 bars.
- Cause: the second read only served the lane revisions of the reply, although they cover just each bar's number, rank, entered and completed state and the order.
- Fix: after the save only the bars of the changed source rows are read again and swapped in: the completed (or reopened) row, or for a piece operation its row and the later-process rows. A bar that moved to another machine reads that lane too.
- Still a full reread: process settings that reach other lots, and later-process rows that are unknown.
- Unchanged: what is written, the reply, the 409 conditions, the locks and their order, and the full read before the save. Both terminal modes use the same path.
- Limit: if another screen completes a different bar of the same machine during a piece operation, the reply's lane revision does not include it. The next reorder gets 409, and the screen reloads and sends it again.
- Measured on a production copy: lanes 021 and 022, two alternating passes, median of 6: completing an unsplit bar 1.34 s instead of 1.96 s, reopening it 1.27 s instead of 2.08 s, completing a piece 0.95 s instead of 1.28 s. With the fix, the lane revisions of all 36 replies matched the board read right after the save. Other tests ran on the same Mac, so this run cannot tell a difference for reopening a piece, splitting (5-9 s) or merging (5-11 s).

### One pass for the board source rows (2026-12-23)

- A cold first page read every board row twice in batches of 900: once for the basic columns and once for the planning details. The planning source now reads both in one pass. Machine display names are read with one query instead of batches of 100.
- Local measurement on a production copy with 1,430 registered seibans (eight interleaved rounds, busy Mac): median cold build went from 6.9 s to 5.5 s for cutting and from 5.5 s to 4.0 s for grinding. The response content was identical before and after. The production effect is not measured yet.
- The detail read still runs in serial batches of 900. If `source` stays the longest stage after deploy, look there next.

### Lane version trigger resolved every bar of a large order save (2026-12-26)

- Symptom: saving a new order wrote thousands of override rows in one statement and took seconds, although writing the rows took about 0.25 s.
- Cause: `bump_planning_board_lane_versions()` resolved the lanes of every changed row, although more than 20 targets always end as all lanes.
- Fix: the trigger returns at once when all lanes are already marked, and an Override insert or update with more than 100 changed rows marks all lanes without resolving them.
- Limit: only when at most 20 of the 101 or more changed bars still have a source row, all lanes of every site are now marked instead of only the affected ones. Nothing is missed, and no API or screen code reads these versions yet (`docs/plans/planning-board-lane-version-execplan.md` is on hold since 2026-12-08).
- Measured (Mac, production copy, 3 runs each): one UPDATE of about 6,360 rows went from 2.63-4.39 s to 0.24-0.30 s, and the trigger inside it from 2.39-2.82 s to about 0.004 s.

### Lane saves read every row of the machine again (2026-12-26)

- Symptom: saving one moved bar read every schedule row of the lane inside the transaction and, after the write, built every bar again. The lane of machine 021 has about 6,400 bars.
- Fix: the save checks the board's row cache against the change records inside its transaction and reads only the changed seibans. After the write only the rows whose overrides changed are built again. Without a usable cache, or above 400 changed seibans, it reads everything as before.
- Unchanged: what is written, the reply, the lane revisions, the 409 conditions, the locks and their order.
- Checked on a production copy: 1,296 reads over every machine (296,667 bars) matched a full read.
- Measured on a production copy, on top of the changed-ranks-only write, two runs each: move to another machine 2.02 / 0.99 s to 0.96 / 0.69 s, undo 1.75 / 1.56 s to 1.58 / 1.49 s, whole-lane reorder with 110 bars out of place 1.79 / 2.07 s to 1.33 / 1.25 s.
- Still proportional to the lane: row locks, row details, pieces and overrides.

## Open Items

- The first open after CSV imports, process restart, cache expiry or a filter outside the three rewarm candidates still requires a cold build. Board writes now schedule rewarm, but the Pi5 latency benefit has not yet been measured in production. The `/load` generation contract is unchanged.
- `leaderboard-board` (`processChangeResidualSummary`, about 12 s) was not addressed.
- The partial index `csv_dashboard_row_fkojunst_sezono_idx` is no longer used by the swap lookup and is no longer needed once the non-partial index is in place; dropping it needs a migration-gate decision.
- `shared_buffers` and retention / VACUUM of `CsvDashboardRow` were not changed; they need a separate decision.

## References

- PRs #1897, #1902, #1904, #1909
- `apps/api/src/services/production-schedule/grinding-planning-board.service.ts`
- `apps/api/src/services/production-schedule/grinding-planning-board-load-summary.ts`
- `apps/api/src/services/production-schedule/leaderboard/leaderboard-shell-snapshot-generation.ts`
- Stage timing log: `GRINDING_PLANNING_BOARD_PERF_LOG=true` (off in production). Since 2026-12-25 a read of 2 seconds or more is logged even when it is off; `phasesMs` has `sourceChangedSeibans`, `sourceSelectedSeibans` (only the seibans of the requested page) or `sourceAllRows` when rows were read, and none of them when they were reused. The production API reads `apps/api/.env.example` as an env_file, so the default there must stay `false`; it had been left `true` after the September measurement and was turned off on 2026-11-14.
