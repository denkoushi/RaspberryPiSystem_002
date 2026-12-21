# Serve 段取写真 from Android storage

Maintain this local implementation plan according to [.agent/PLANS.md](../../.agent/PLANS.md).

## Purpose / Big Picture

Search and scroll through 段取写真 without waiting for Pi5 on every page. Keep the current detail and original image quality.

## Progress

- [x] (2026-12-21 02:53Z) Trace published and legacy rows, photo identity and shell entry points.
- [x] (2026-12-21 02:54Z) Implement the API, Android sync and web reader.
- [x] (2026-12-21 02:55Z) Web TypeScript and 34 focused tests passed.
- [ ] API checks need the generated Prisma client. Android JUnit needs writable Gradle locks.

## Surprises & Discoveries

The published view also exposes separate edit images. A source image can disappear without switching published versions.

## Decision Log

On 2026-12-21 Codex chose a full versioned list because deletes have no incremental feed. Immutable asset IDs allow each atomically published file to serve as its own completion record.

## Outcomes & Retrospective

Local changes are implemented. API and Android validation remain blocked. Integration and deployment are outside this plan.

## Context and Orientation

The API combines published and legacy rows. Android already schedules local data work on startup and when the client key arrives. SetupPhotoViewer currently pages over HTTP.

## Plan of Work

Share the ordered API query. Compare versions before reading rows in one consistent transaction. Schedule separate unmetered work for thumbnails and edit images. Prefer local pages and images in the viewer.

## Concrete Steps

From the root, run the API and web package TypeScript checks and focused Vitest suites for setup-photos and SetupPhotoViewer. Run the shell debug JUnit tests under apps/android-haizen-shell.

## Validation and Acceptance

A matching version returns 304 without listing rows. Verify resume, deletion, search, paging, image fallback and the existing browser path.

## Idempotence and Recovery

Replace the manifest only after parsing. Resume missing files even after 304. Keep the existing protected HTTP reader for cache misses and original photos.

## Artifacts and Notes

Store the list at local-data/setup-photos/manifest.json and keep the images alongside it.

## Interfaces and Dependencies

GET /api/work-instructions/setup-photos/manifest accepts an optional version and returns version and rows with existing read authorization. WorkManager runs on startup and every 15 minutes. WebView serves the snapshot and images under /__haizen-native/.
