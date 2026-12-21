# Serve 段取写真 from Android storage

Maintain this local implementation plan according to [.agent/PLANS.md](../../.agent/PLANS.md).

## Purpose / Big Picture

Search and scroll through 段取写真 without waiting for Pi5 on every page. Keep the current detail and original image quality.

## Progress

- [x] (2026-12-21) Implemented the API, Android sync and web reader. Initial web checks passed. The parent verified API and Android unit tests on Mac.
- [x] (2026-12-21) Applied review fixes for sync retries and continuation, on-demand originals, resume and viewer paging.
- [x] (2026-12-21) Web TypeScript and 39 focused tests passed after review.
- [ ] Run the updated Android rules tests on Mac. This environment could not locate Java.

## Surprises & Discoveries

The published view also exposes separate edit images. A source image can disappear without switching published versions.

## Decision Log

On 2026-12-21 Codex chose a full versioned list because deletes have no incremental feed. Immutable asset IDs allow each atomically published file to serve as its own completion record.

## Outcomes & Retrospective

Local changes are implemented. Integration and deployment are outside this plan.

## Context and Orientation

The API combines published and legacy rows. Android already schedules local data work on startup and when the client key arrives. SetupPhotoViewer currently pages over HTTP.

## Plan of Work

Share the ordered API query. Compare versions before reading rows in one consistent transaction. Schedule separate unmetered work for thumbnails and edit images. Prefer local pages and images in the viewer.

## Concrete Steps

From the root, run the API and web package TypeScript checks and focused Vitest suites for setup-photos and SetupPhotoViewer. Run the shell debug JUnit tests under apps/android-haizen-shell.

## Validation and Acceptance

A matching version returns 304 without listing rows. Verify resume, deletion, search, paging, image fallback and the existing browser path.

## Idempotence and Recovery

Replace the manifest only after parsing. Resume missing files even after 304. Cache originals on demand and keep the protected HTTP reader for misses.

## Artifacts and Notes

Store the list at local-data/setup-photos/manifest.json and keep the images alongside it.

## Interfaces and Dependencies

GET /api/work-instructions/setup-photos/manifest accepts an optional version and returns version and rows with existing read authorization. WorkManager runs on startup and every 15 minutes. WebView serves the snapshot and images under /__haizen-native/.
