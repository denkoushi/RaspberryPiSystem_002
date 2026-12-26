---
id: ADR-20260710-self-inspection-draft-confirmed
title: Self-inspection entry DRAFT vs CONFIRMED persistence
status: accepted
date: 2026-07-10
source_of_truth: true
related_docs:
  - ../plans/self-inspection-autosave-callout-template-lock.md
  - ../plans/self-inspection-confirm-guard-wip-draft.md
  - ../design-previews/kiosk-self-inspection-autosave-callout-preview.html
  - ../knowledge-base/KB-320-kiosk-part-measurement.md
related_code:
  - apps/api/src/services/part-measurement/self-inspection/
  - apps/web/src/pages/kiosk/KioskSelfInspectionSessionPage.tsx
---

# ADR-20260710: Self-inspection DRAFT / CONFIRMED

## Context

Operators lose in-progress measurements on refresh. Confirm must remain strict (all points, registration). Complete and record-approval must not treat partial drafts as done.

## Decision

- `SelfInspectionLotEntry.persistenceStatus`: `DRAFT` | `CONFIRMED` (existing rows backfilled `CONFIRMED`)
- `POST .../entries/draft` upserts partial values (blanks allowed)
- Existing create/update entry paths confirm with full `validateMeasurementPayload`
- `completedEntryCount`, required-slot fill, and record-approval saved gate count **CONFIRMED only**
- Session NFC gate: first employee tag unlocks measurement; confirm still uses per-entry registration (copy first employee into empty later drafts)
- Debounced autosave (~400ms) to draft API;「入力を保存」= confirm
- **Amendment (2026-07-11)**: draft upsert on an existing CONFIRMED entry is a **no-op** (no demotion). Autosave must not target confirmed entries. WIP **list** includes sessions with any lot entry (DRAFT or CONFIRMED) as `in_progress`; WIP **progress counts** remain CONFIRMED-only. Details: [Plan](../plans/self-inspection-confirm-guard-wip-draft.md).
- **Amendment (2026-07-27)**: each measurement page requires a short-lived, session/mode/client-bound NFC actor authentication. The authentication ID is held only in page memory and is required by draft, confirm, inspector-entry, and pre-use mutations. Entry ownership snapshots remain immutable; later operations are recorded separately in the operation audit.
- Pipe-inspection items may use an explicit `JUDGEMENT` value kind. These items accept only `PASS` / `FAIL` (shown as OK / NG) and never accept a numeric value. Numeric items continue to reject judgement values.
- **Amendment (2026-08-09)**: inspector measurement, inspector instrument pre-use, and inspector final judgement require the paired operator entry to be `CONFIRMED`. Operator edits are locked only for an `entryIndex` that already has an inspector entry; other required slots may continue in parallel. See [KB-408](../knowledge-base/KB-408-self-inspection-per-entry-inspector-gate.md).
- **Amendment (2026-12-26)**: a draft upsert or a confirm (PATCH) with an outdated `ifUnmodifiedSince` is still rejected with 409, except when it is a resend: the last operator operation on that entry used the same actor authentication and the stored contents are identical. A resend returns the current row without writing if it is already saved, and a matching draft proceeds to confirmation; a resent first confirm (POST) does not append a second operation. The browser itself resends when an HTTP/2 connection drops. The client also resends the same body on `isRetryableHttpError` failures: up to three times while the entry screen is open, then it shows the failure; without limit after the operator has left the screen, because nothing could show the failure there. Confirm waits until the autosave has settled.

## Alternatives

- localStorage-only drafts — rejected (weak across reboot/device)
- Separate draft table — rejected (extra merge complexity)

## Consequences

- WIP/boards ignore DRAFT when **counting** completed work
- WIP hub **shows** draft-only sessions so operators can resume
- Draft and confirm validation stay in separate modules
- CONFIRMED rows are not rewritten by autosave
- A reload or session/mode change requires NFC re-authentication
- Measurement authorship and subsequent operating actor are independently auditable
- Numeric tolerance and OK/NG judgement values remain type-separated end to end
- Inspector eligibility is evaluated per required slot, not per lot. A slot with complete-looking values but `DRAFT` persistence remains incomplete.

## Validation

- Unit: draft validation, confirmed counts, action state, demote guard, resolveStatus
- Temp Postgres: migrate + EXPLAIN on `persistenceStatus` index + confirm-guard integration
