---
id: ADR-20260810-risk-based-deploy-impact-contract
title: Risk-based Deploy impact declaration as a lightweight PR contract
status: accepted
date: 2026-08-10
source_of_truth: true
scope: pull-request Deploy impact declaration and change-aware CI validation
related_code:
  - scripts/ci/classify_event_changes.py
  - scripts/ci/deploy_impact_contract.py
  - scripts/ci/validate_deploy_impact.py
  - scripts/deploy/terminal_profile_registry.py
  - .github/workflows/ci.yml
  - .github/workflows/deploy-impact.yml
related_docs:
  - ../plans/risk-based-four-stage-quality-gates-execplan.md
  - ../guides/ci-branch-protection.md
validation: pure contract fixtures, current schemaVersion 6 event fixtures, and existing deployment contracts
open_items: []
---

# ADR-20260810: Risk-based Deploy impact declaration as a lightweight PR contract

## Context

The repository already classifies changed paths, selects CI jobs, checks Deploy
readiness, builds exact artifacts, and runs runtime/rollback/cleanup contracts.
The missing evidence is a short record of the developer's intended Deploy
impact. A declaration must catch omissions without becoming a second CI
classifier or a new deployment framework.

## Decision

- The existing `classify_event_changes.py` output, schemaVersion 6, remains the
  only authority for selecting CI jobs. The PR table can never reduce those
  jobs.
- A single marker-bounded Markdown table in the PR body records risk, target
  machines, changed surfaces, artifacts, database, secrets/config delivery,
  success evidence, rollback/cleanup, and production verification.
- The validator rejects missing or duplicate rows, placeholders, unjustified
  `N/A`/`none`/`no`, risk or target under-declaration, and database `no` when a
  database surface is inferred. Safer over-declaration is accepted.
- Surface inference treats only explicit documentation paths (`docs/`,
  README/Markdown, `.cursor/`, `.agent/`, and PR templates) as `docs`. An
  otherwise empty surface, package metadata/lockfile, or non-documentation
  full-suite reason becomes `unknown` rather than silently becoming docs. The
  `.cursor/`, `.agent/`, and PR-template paths retain surface `docs`, but an
  actual classifier `unknown path` fail-closed reason raises their minimum
  risk to `unknown`.
- Unknown, delete, rename, copy, and unsupported status changes fail closed to
  `unknown`. Target inference reuses only the static
  `terminal_profile_registry`; no public CLI or retired terminal coordinator
  is restored.
- Validation runs only for `pull_request` events, including `edited`, while
  pushes, merge groups, schedules, and manual runs retain their existing
  automatic classification behavior.

## Consequences

Every PR carries concise, reviewable Deploy intent. A typo or omission blocks
the classification job before expensive conditional jobs start, while
over-reporting preserves all automatic checks. The table is documentation plus
a pure contract; it does not add a ruleset, production mutation, secret value,
database migration, or bespoke Deploy control plane.

## Completion evidence

- PR #1232 passed with head `d2e73a67a7860b89c377ab1048c24c68c6be6011` and
  merged into main as `eeb27ca0db6d3908936d1f33518901167e30cc32`.
- PR CI `31343451376`, main CI `31344178115`, CodeQL `31344178134`, and
  Secret scan `31344178120` passed. Release/runtime/security gates also
  passed, including release-set subject digest
  `sha256:f6693b24a28edcbda1c2c93b8046f914aebc1446828daadb913241e3bd956835`.
- No ruleset mutation, production Deploy, SSH, DB/Vault operation, or real
  device operation was performed. Production verification is `N/A` because
  this contract has no production runtime target.

## Alternatives considered

Restoring the retired `classify-deploy-impact.py` and terminal coordinator was
rejected because the current main branch intentionally removed that execution
closure and has no caller. Duplicating CI classification in YAML or a new
Deploy service was rejected because two authorities would drift. Introducing
OPA, TUF, RAUC, Molecule, or a custom deployment framework was rejected as
unrelated to the observed omission and unnecessarily heavy.

## Addendum 2026-12-10: Dependabot dependency-manifest PRs

Dependabot cannot write the table, so every Dependabot PR stopped at
`change-classification` and no test ran (none merged after 2026-10-19). A PR
gets a generated declaration only when the PR author and the event sender are
both the `dependabot[bot]` app account and every change is a modification of a
dependency manifest or lockfile listed by exact path in
`DEPENDABOT_MANIFEST_PATHS` (`scripts/ci/deploy_impact_contract.py`; a new
manifest directory must be added there). The generated values equal the
inferred minimum and pass the same `parse_table`/`assess` path; CI job
selection is unchanged. The generated declaration appears only in the
`change-classification` job summary, not in the PR body. A table written in
the body is validated as before. When someone else triggers the run (edit,
reopen, branch update), it fails with a dedicated message; comment
`@dependabot rebase` or re-run a Dependabot-triggered run. Docker image and workflow bumps still need a
human-written table. Merging remains a human decision; major updates are still
split out by hand.

## Addendum 2026-12-28: declaration check moved out of `ci.yml`

`ci.yml` listened to `edited`, so each description edit cancelled or repeated
the whole suite for an unchanged commit: 30 runs on 17 of 47 merged PRs between
2026-12-26 and 2026-12-28, about 99 minutes of waiting. The declaration check
now runs in `.github/workflows/deploy-impact.yml` as the fixed check
`deploy-impact`, which alone listens to `edited`. The rules, the classifier, and
the Dependabot handling are unchanged; the generated declaration appears in the
`deploy-impact` job summary. The ruleset must require `deploy-impact`, because
`ci-required` no longer covers the declaration. A wrong declaration still blocks
the merge but no longer stops the tests from running.
