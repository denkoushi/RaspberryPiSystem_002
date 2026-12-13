# Pi5 Observability Standardization (Logging, Metrics, and User Activity)

This ExecPlan is a living document. The sections `Progress`, `Surprises & Discoveries`, `Decision Log`, and `Outcomes & Retrospective` must be kept up to date as work proceeds.

This document is maintained in accordance with [`.agent/PLANS.md`](../../.agent/PLANS.md).

## Purpose / Big Picture

After completing this three-phase plan, operators and developers of RaspberryPiSystem_002 will be able to diagnose production incidents without SSH-ing into individual devices, detect degradation trends (disk pressure, memory growth, slow queries, 5xx spikes) before outages occur, and analyze real user workflows for UX improvement—all while keeping Raspberry Pi 5 (Pi5) resource usage strictly bounded.

Specifically:
- **Phase 1 (Application & Database Foundation)** ensures every API log is safely redacted by default, every state-changing or slow/failing HTTP request emits a single structured "wide event" line with actor/route/latency metadata, uncaught Node.js errors are logged before exit, PostgreSQL logs queries slower than 500 ms, and `ClientLog` rows cannot grow without bound.
- **Phase 2 (Pi5 Lightweight Metrics & Log Aggregation)** introduces a low-memory, Prometheus-compatible stack on Pi5 (VictoriaMetrics, VictoriaLogs, Fluent Bit, and vmalert with strict Docker memory/CPU/disk caps) to scrape existing `/api/system/metrics`, record `ClientStatus` as time-series data, aggregate API/Caddy/journald logs, and route anomaly alerts to existing Slack channels.
- **Phase 3 (Standardized Audit & User Activity Telemetry)** introduces a unified audit log format for authentication and master-data changes and extends the existing kiosk batched telemetry pattern to cover admin screens and key user actions without adding database write pressure.

## Progress

- [x] (2026-12-13 09:32+09:00) Completed full codebase audit of logging, audit tables, client telemetry, infrastructure log rotation, and alerting.
- [x] (2026-12-13 09:36+09:00) Created dedicated worktree `feat/observability-phase1-foundation` on external SSD and started dependency installation.
- [x] (2026-12-13 09:38+09:00) Authored this ExecPlan (`docs/plans/pi5-observability-standardization-execplan.md`).
- [x] (2026-12-13 09:38+09:00) Phase 1: Implemented shared Pino redaction (`apps/api/src/lib/log-redaction.ts`, reusing `SENSITIVE_HEADER_NAMES` from `log-headers.ts`) and wired into `app.ts` and `lib/logger.ts`.
- [x] (2026-12-13 09:38+09:00) Phase 1: Upgraded `apps/api/src/plugins/request-logger.ts` to emit structured wide-event logs (`event: 'http_request_completed'`) for mutations, slow requests (>=1000ms), and errors with actor/route/durationMs metadata.
- [x] (2026-12-13 09:38+09:00) Phase 1: Added process-level `uncaughtException` / `unhandledRejection` logging in `apps/api/src/main.ts` (entrypoint).
- [x] (2026-12-13 09:39+09:00) Phase 1: Configured PostgreSQL slow query logging (`log_min_duration_statement=500`, `log_parameter_max_length=0`) in `infrastructure/docker/docker-compose.server.yml` and `infrastructure/docker/docker-compose.replication-primary.yml` (takes effect on next maintenance-window `db` container recreation per KB-459).
- [x] (2026-12-13 09:38+09:00) Phase 1: Added 365-day general retention pruning to `apps/api/src/services/clients/client-network-log-retention.ts` so non-network `ClientLog` rows cannot grow unbounded.
- [x] (2026-12-13 09:38+09:00) Phase 1: Passed focused unit tests (3 files, 14 tests).
- [x] (2026-12-13 09:42+09:00) Phase 1: Completed two-round third-party review (Codex `gpt-6.3-astra`) and Claude Fable review; adjusted general `ClientLog` retention to 365 days and downgraded high-frequency client heartbeat/status/logs POSTs to `debug` in production.
- [x] (2026-12-13) Phase 2: Added API metrics (`http_requests_total`, `http_requests_slow_total`, aggregated `client_status_*` (active/stale counts and max usage, no per-device labels, 24h window) from cached `ClientStatus` snapshot) with unit tests.
- [x] (2026-12-13) Phase 2: Added opt-in `infrastructure/docker/docker-compose.observability.yml` and `observability/` configs (scrape, alerts, Fluent Bit) plus `docs/guides/pi5-observability-stack.md`. API/Docker logs only via Fluent Bit; journald collection is a separate later step; vmalert runs with `-notifier.blackhole` until a notifier is connected.
- [ ] Phase 2: Deploy the stack on Pi5 and connect alert notifications (separate step, not yet done).
- [x] (2026-12-13) Phase 3: Implemented `audit_event` structured audit logging (`apps/api/src/lib/audit-log.ts`) and lightweight UI activity telemetry (`POST /api/telemetry/ui-events` with 16 KiB body limit / 50-event batch cap, logged as `ui_activity`; web client `apps/web/src/lib/ui-telemetry.ts` sends via raw `fetch` with `keepalive`, bypassing the shared Axios auth interceptors). Third-party review fixes applied: early batch validation, no raw exception messages in audit reasons, actor `authType` (`user` / `client_key`).

## Surprises & Discoveries

- Observation: `apps/api/src/routes/system/metrics.ts` already exports Prometheus-format metrics (DB connections, event loop delay p50/p90/p99, ELU, process memory), but no scraper or time-series database exists in the repository.
  Evidence: Codebase search across `infrastructure/`, `scripts/`, and `apps/` found zero Prometheus/VictoriaMetrics/Loki/Grafana/Fluent Bit configurations.
- Observation: `ClientLog` pruning in `apps/api/src/services/clients/client-network-log-retention.ts` only deletes three categories (`network_health`, `kiosk_net_stats`, `sessaku-pieces`) after 30 days, leaving all other categories (e.g., error telemetry, support logs) without any retention limit.
  Evidence: `apps/api/src/services/clients/client-network-log-retention.ts:11-16`.

## Decision Log

- Decision: Place the lightweight observability storage (VictoriaMetrics + VictoriaLogs) on Pi5 with strict Docker `mem_limit`, `cpus`, and retention caps rather than on an external server.
  Rationale: Explicitly requested by the user ("パイ5に置いて"); keeping it self-contained on Pi5 avoids external dependencies while VictoriaMetrics/VictoriaLogs fit within ~300–400 MB RAM.
  Date/Author: 2026-12-13 / User & Orchestrator.
- Decision: Split delivery into three independent PR phases starting with Phase 1 (app/DB foundation) before introducing new containers.
  Rationale: Phase 1 delivers immediate safety (default redaction, slow query visibility, bounded DB logs, wide-event request logs) with minimal operational risk and prepares structured JSON logs for Phase 2 ingestion.
  Date/Author: 2026-12-13 / Orchestrator.
- Decision: In production (`NODE_ENV=production`), emit `info` wide-event logs for state-changing HTTP methods (`POST`, `PUT`, `PATCH`, `DELETE`), `warn` for 4xx (`>= 400`) and slow requests (`>= 1000ms`), and `error` for 5xx, while keeping fast 2xx/3xx `GET`/`HEAD`/`OPTIONS` requests at `debug`.
  Rationale: Prevents log volume explosion on Pi5 while ensuring every mutation, error, and latency spike is captured in one searchable JSON line.
  Date/Author: 2026-12-13 / Orchestrator.

## Outcomes & Retrospective

(To be updated upon completion of Phase 1, Phase 2, and Phase 3.)

## Context and Orientation

The backend API lives in `apps/api/` (Fastify + Pino + Prisma + PostgreSQL). Logging is configured in two places:
- `apps/api/src/app.ts` initializes Fastify's built-in Pino logger with `serializeRequestForLog` from `apps/api/src/lib/log-url.ts`.
- `apps/api/src/lib/logger.ts` exports a standalone Pino instance used by services.
- `apps/api/src/plugins/request-logger.ts` hooks `onRequest` and `onResponse`.
- `apps/api/src/main.ts` is the server entrypoint.
- `apps/api/src/services/clients/client-network-log-retention.ts` runs periodically via `start-post-listen-schedulers.ts` to prune old `ClientLog` rows.
- `infrastructure/docker/docker-compose.server.yml` and `infrastructure/docker/docker-compose.replication-primary.yml` define the production Pi5 `db` (PostgreSQL) container command. Note that standard rolling deploys do not recreate the `db` container, so PostgreSQL command flag changes take effect after recreating `db` during a maintenance window (per KB-459).

## Plan of Work

### Phase 1 (This Branch: `feat/observability-phase1-foundation`)

1. Create `apps/api/src/lib/log-redaction.ts` exporting `PINO_REDACT_OPTIONS` (Pino `redact` configuration with `censor: '[REDACTED]'` covering sensitive headers and nested credential/token keys). Apply it in both `apps/api/src/app.ts` and `apps/api/src/lib/logger.ts`.
2. Update `apps/api/src/plugins/request-logger.ts` so `onResponse` builds a structured wide-event payload under a custom `http` key (`event: 'http_request_completed'`, `http: { requestId, method, url, route, ip, statusCode, durationMs }`, and optional `actor`) to avoid Fastify's built-in `req`/`res` serializers stripping custom fields, with `disableRequestLogging: true` in `apps/api/src/app.ts`. Log at `error` for `>= 500`, `warn` for `>= 400` or `durationMs >= 1000`, `info` for state-changing methods (`POST`, `PUT`, `PATCH`, `DELETE`) in production (and all non-error requests outside production), and `debug` for fast 2xx/3xx `GET`/`HEAD`/`OPTIONS` in production.
3. Update `apps/api/src/main.ts` to register `uncaughtException` and `unhandledRejection` handlers (guarded against duplicate registration) that schedule `process.exit(1)` first and log sanitized error metadata (`name`, `message`, `code`, `stack`) via `logger.fatal` / `logger.error`.
4. Update `infrastructure/docker/docker-compose.server.yml` and `infrastructure/docker/docker-compose.replication-primary.yml` to add `-c log_min_duration_statement=500` and `-c log_parameter_max_length=0` to the `db` command alongside existing `-c log_temp_files=10MB`.
5. Update `apps/api/src/services/clients/client-network-log-retention.ts` to also prune non-network `ClientLog` rows older than `GENERAL_CLIENT_LOG_RETENTION_DAYS = 365` in bounded batches (`NETWORK_LOG_BATCH_SIZE` × `NETWORK_LOG_MAX_BATCHES`).
6. Add focused unit tests for `log-redaction`, `request-logger`, and `client-network-log-retention`.

### Phase 2 (Follow-up PR)

Add VictoriaMetrics, VictoriaLogs, Fluent Bit, and vmalert to the Pi5 Docker Compose stack with strict memory/CPU limits and disk retention caps, scrape `/api/system/metrics`, export `ClientStatus` as time-series metrics, and wire anomaly alerts to the existing Slack alert pipeline.

### Phase 3 (Follow-up PR)

Introduce a unified audit event helper for authentication and master-data CRUD changes, and extend the batched client telemetry pattern to admin UI screens and key user actions.

## Concrete Steps

All Phase 1 commands run inside the worktree `/Users/tsudatakashi/Library/Cursor-SSD/RaspberryPiSystem_002-worktrees/feat--observability-phase1-foundation`:

    pnpm --filter @raspi-system/api exec tsc --noEmit
    pnpm --filter @raspi-system/api exec vitest run src/lib/__tests__/log-redaction.test.ts src/plugins/__tests__/request-logger.test.ts src/services/clients/__tests__/client-network-log-retention.test.ts

## Validation and Acceptance

- `log-redaction.test.ts`: verifies that sensitive fields (`password`, `token`, `authorization`, `x-client-key`, `secret`) are replaced with `'[REDACTED]'` in Pino JSON output.
- `request-logger.test.ts`: verifies that in production mode, `POST` requests emit an `info` wide event with `actor`/`route`/`durationMs`, slow requests (`>= 1000ms`) and `404`/`429` emit `warn`, `500` emits `error`, and fast `GET 200` emits `debug`.
- `client-network-log-retention.test.ts`: verifies both 30-day network/sessaku pruning and 365-day general `ClientLog` pruning execute in bounded batches.
- TypeScript typecheck (`tsc --noEmit`) passes with zero errors.

## Idempotence and Recovery

All Phase 1 code and compose changes are additive and backward-compatible. No Prisma schema migrations are required. Reverting the branch restores previous logging and configuration behavior (note: `ClientLog` rows already pruned by the 365-day retention scheduler are not restored by a code revert).

## Artifacts and Notes

(To be populated with test outputs after Phase 1 verification.)

## Interfaces and Dependencies

In `apps/api/src/lib/log-redaction.ts`:

    export const PINO_REDACT_PATHS: string[];
    export const PINO_REDACT_OPTIONS: { paths: string[]; censor: string };
