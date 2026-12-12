# KB-431: Alerts inbox silent JSON skips and retention

- Status: deployed 2026-10-30 (#2423); logrotate delivery fixed in a follow-up
- Scope: Pi5 API alerts inbox and kiosk security alert retention
- Date: 2026-10-30

## Context / Symptoms Or Trigger

Production investigation found approximately 10,000 undelivered alerts from December 2025 through October 2026. Most were csv-import failures, rkhunter warnings, Trivy detections, and ports-unexpected alerts. They never reached the Alert table or downstream Slack, admin dashboard, and kiosk chat delivery.

## Investigation / Root Cause

Writers produced invalid JSON until 2026-10-29. The ingestor used strict JSON parsing but logged read/parse skips only at debug, hiding the backlog during normal operation. Writers were fixed separately in PR #2378 (commit `f12e258e`).

The shared security logrotate template also treated the inbox as logs. Weekly rotation renamed JSON files to `.json.1`, and global `create` produced empty `.json` replacements: approximately 10,000 files of each kind accumulated. `.pi5-scheduler-leader` is operational state and must remain untouched.

## Fix / Prevention

- Warn with the file path on non-empty read/parse failures; retain strict JSON parsing and report an unparseable count in the ingest summary.
- With `ALERTS_DB_INGEST_ENABLED=true`, the API performs cleanup on the first ingest tick and at most once every 24 hours per process. Only direct regular files matching `^alert-.*\.json(\.1)?$` qualify. Delete empty files older than one day. Delete non-empty files older than 30 days only when strict JSON contains an id confirmed in the Alert table. `ALERTS_INBOX_RETENTION_DAYS` overrides the positive retention period; invalid values use 30 days. DB lookups are bounded to 100 ids; failed lookups keep the batch. Unparseable and un-ingested files remain.
- Remove alerts from the shared server/kiosk logrotate configuration.
- Kiosk root cron runs daily at 04:25 in `/opt/RaspberryPiSystem_002/alerts`, selecting direct regular `alert-*.json*` files. Delete empty files older than one day or files older than 30 days. Pi5 normally copies kiosk alerts within one day using a filename watermark.

Old undelivered files are archived on Pi5, not re-sent to Slack. This code change does not replay or archive production files.

## Validation

- `pnpm --filter @raspi-system/api exec vitest run src/services/alerts`: 7 files, 38 tests passed. A validation preload blocks sensitive-file reads, including dotenv loading.
- ESLint on the ingestor, cleanup helper, and their two test files: passed (exit 0).
- `ANSIBLE_LOCAL_TEMP=/tmp/alerts-ansible-local ANSIBLE_REMOTE_TEMP=/tmp/alerts-ansible-remote python3 -m pytest -q scripts/deploy/tests/test_security_logrotate_contract.py scripts/ci/tests`: 253 passed, 1 skipped (local logrotate unavailable). The first run failed two Ansible tests because the sandbox disallowed the default temporary directory; the temporary-directory override resolved both.
- `pnpm --filter @raspi-system/api exec tsc --noEmit -p tsconfig.build.json`: blocked by unrelated assembly/shared-types declarations missing from reused local dependencies; no diagnostics in the changed alert files. Full API typecheck remains incomplete.

API tests cover strict parsing warnings, age boundaries, filename and file-type exclusions, DB membership, rotated files, batching, errors, and daily gating. Python contracts pin logrotate exclusions and kiosk cron path, pattern, depth, and ages.

## Production Result (2026-10-30)

- First cleanup on Pi5: deleted 10,163 empty files and 2,246 ingested files; kept 6,870 unparseable and 1,018 not-in-DB files. All eight kiosks have the cleanup cron and no alerts stanza.
- The 7,920 remaining pre-fix files (written before 2026-10-29 12:30 JST) were archived to `~<Pi5 のユーザー名>/alerts-undelivered-20261030.tar.gz` on Pi5 with a file list beside it, then removed from the inbox. They were not re-sent.
- The standard release does not run the server role ([list of changes it does not deliver](../guides/deployment.md#標準の反映で届かない変更)), so Pi5's `/etc/logrotate.d/raspisys-security` kept the alerts stanza. The task moved to `malware.yml`; apply it with `playbooks/prepare-pi5-security-scans.yml`. Since #3604 it lives in `malware-files.yml` and the standard release delivers it to Pi5.
- A broken file stays in the newest-N ingest window for weeks, so the warning is now logged once per file per process.

## Follow-up: Unparseable File Notice (2026-12-11)

The warning above appears only in logs, so a new broken file could again go unnoticed. The system notice evaluator, which runs every 5 minutes, now scans every `alert-*.json` file in the inbox, not only the newest-N ingest window. It skips empty files and files modified in the last 10 minutes, which may still be being written. If any remaining file is not strict JSON, it opens the 「通知の受付箱」 notice, using the same delivery as the other system notices. The state is derived from the directory on every run, so an API restart or the ingest window does not close the notice early.

Cleanup never deletes unparseable files, so the notice repeats every 24 hours until a person acts. To clear it, find the paths in the `[AlertsIngestor] Failed to read/parse alert file` warning or scan the inbox. Fix the writer, then move each broken file out of the inbox (archive it as in the production result above). The notice closes with 「復旧しました。」 on the next evaluation.

## Open Items

The cleanup does not delete Alert database rows.

## References

- [Writer fix #2378](https://github.com/denkoushi/RaspberryPiSystem_002/pull/2378)
- [API cleanup](../../apps/api/src/services/alerts/alerts-inbox-cleanup.ts)
- [Ingestor](../../apps/api/src/services/alerts/alerts-ingestor.ts)
- [Kiosk schedule](../../infrastructure/ansible/roles/kiosk/tasks/package-integrity.yml)
