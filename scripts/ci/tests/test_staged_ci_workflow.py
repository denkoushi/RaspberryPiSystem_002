#!/usr/bin/env python3
from __future__ import annotations

import os
import re
import subprocess
import tempfile
import textwrap
import unittest
from dataclasses import asdict
from pathlib import Path

from scripts.ci import deploy_contract_python_tests
from scripts.deploy import release_artifact_contract as release_contract

ROOT = Path(__file__).resolve().parents[3]
CI = (ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8")
TORQUE_RELEASE = (
    ROOT / ".github/workflows/torque-release.yml"
).read_text(encoding="utf-8")
CODEQL = (ROOT / ".github/workflows/codeql.yml").read_text(encoding="utf-8")
GITLEAKS = (ROOT / ".github/workflows/gitleaks.yml").read_text(encoding="utf-8")
DEPLOY_IMPACT = (
    ROOT / ".github/workflows/deploy-impact.yml"
).read_text(encoding="utf-8")
DEPLOY_CONTRACT_RUNNER = (
    ROOT / "scripts/ci/run-deploy-contracts-local.sh"
).read_text(encoding="utf-8")
RELEASE_IMAGE_BUILDER = (
    ROOT / "scripts/ci/build_release_image.py"
).read_text(encoding="utf-8")
KIOSK_SOP_CONTRACT_RUNNER = (
    ROOT / "scripts/ci/run-kiosk-sop-artifact-contract.sh"
).read_text(encoding="utf-8")


def job_block(text: str, job: str) -> str:
    marker = f"  {job}:\n"
    start = text.index(marker)
    match = re.search(r"^  [a-z][a-z0-9-]+:\s*$", text[start + len(marker) :], re.MULTILINE)
    if match is None:
        return text[start:]
    return text[start : start + len(marker) + match.start()]


class StagedCiWorkflowTests(unittest.TestCase):
    def test_non_pr_runs_are_grouped_per_commit_and_never_cancelled(self) -> None:
        # GitHub keeps one running and one pending run per concurrency group.
        # A ref-wide main group dropped queued pushes, so their SHA-tagged
        # release artifacts and the exact-SHA CodeQL/Gitleaks checks that
        # release-gates waits for were never produced.
        # The event name keeps a schedule/manual run on the same commit from
        # replacing a pending push run.
        key = "${{ github.event_name }}-${{ github.event.pull_request.number || github.sha }}"
        expected = {
            "ci": (CI, "${{ github.workflow }}-" + key + "-v3"),
            "codeql": (CODEQL, "codeql-${{ github.workflow }}-" + key),
            "gitleaks": (GITLEAKS, "gitleaks-${{ github.workflow }}-" + key),
        }
        for name, (workflow, group) in expected.items():
            with self.subTest(workflow=name):
                block = re.search(r"^concurrency:\n((?:  .*\n)+)", workflow, re.MULTILINE)
                self.assertIsNotNone(block)
                lines = [line.strip() for line in block.group(1).splitlines() if not line.strip().startswith("#")]
                self.assertEqual(
                    lines,
                    [f"group: {group}", "cancel-in-progress: ${{ github.event_name == 'pull_request' }}"],
                )

    def test_concurrent_main_runs_never_fail_on_cache_export(self) -> None:
        # Per-commit main runs may export the same cache scope at once; a cache
        # write must never fail the release build.
        for line in CI.splitlines():
            if "cache-to:" in line:
                with self.subTest(line=line.strip()):
                    self.assertIn("ignore-error=true", line)

    def test_full_suite_events_and_jst_schedule_are_declared(self) -> None:
        for workflow in (CI, CODEQL, GITLEAKS):
            self.assertIn("  push:\n    branches: [main]", workflow)
            self.assertIn("  pull_request:\n    branches: [main]", workflow)
            self.assertIn("  merge_group:\n", workflow)
            self.assertIn("  workflow_dispatch:\n", workflow)
            self.assertIn("- cron: '30 17 * * *'", workflow)
            self.assertNotIn("develop", workflow)
        classifier = job_block(CI, "change-classification")
        self.assertIn("scripts/ci/classify_event_changes.py", classifier)
        self.assertIn('--event-name "$EVENT_NAME"', classifier)
        self.assertIn('--base-sha "$BASE_SHA"', classifier)
        self.assertIn('--head-sha "$HEAD_SHA"', classifier)
        self.assertNotIn("collect_changed_files.py", classifier)

    def test_pull_requests_are_compared_with_current_main(self) -> None:
        for name, workflow, expected in (
            ("ci", CI, 1),
            ("codeql", CODEQL, 1),
            ("deploy-impact", DEPLOY_IMPACT, 1),
            ("torque-release", TORQUE_RELEASE, 2),
        ):
            with self.subTest(workflow=name):
                self.assertNotIn("github.event.pull_request.base.sha", workflow)
                bases = re.findall(r"(?m)^ +(?:EVENT_)?BASE_SHA: (.+)$", workflow)
                self.assertEqual(len(bases), expected)
                for base in bases:
                    self.assertIn("origin/main", base)
        # A plain two-tree diff would also count main's changes the PR lacks.
        self.assertEqual(
            TORQUE_RELEASE.count('git diff --quiet --merge-base "$EVENT_BASE_SHA" "$TARGET_SHA"'), 2
        )

    def test_description_edits_recheck_only_the_deploy_impact_declaration(self) -> None:
        for name, workflow in (
            ("ci", CI),
            ("codeql", CODEQL),
            ("gitleaks", GITLEAKS),
            ("torque-release", TORQUE_RELEASE),
        ):
            with self.subTest(workflow=name):
                triggers = workflow[workflow.index("\non:\n") : workflow.index("\njobs:\n")]
                self.assertNotIn("edited", triggers)
        self.assertNotIn("validate_deploy_impact.py", CI)

        self.assertIn("types: [opened, synchronize, reopened, edited]", DEPLOY_IMPACT)
        self.assertIn("  merge_group:\n", DEPLOY_IMPACT)
        job = job_block(DEPLOY_IMPACT, "deploy-impact")
        # The ruleset requires this fixed name, so the job must always report.
        self.assertIn("    name: deploy-impact\n", job)
        self.assertNotRegex(job, r"(?m)^    if:")
        # A mistyped step condition would skip the check and still report success.
        self.assertEqual(
            re.findall(r"(?m)^        if: (.+)$", job),
            ["${{ github.event_name == 'pull_request' }}"] * 3,
        )
        self.assertIn("scripts/ci/classify_event_changes.py", job)
        self.assertIn('--format json > "$RUNNER_TEMP/ci-classification.json"', job)
        self.assertIn("scripts/ci/validate_deploy_impact.py", job)
        self.assertNotIn("continue-on-error", job)

    def test_classifier_outputs_drive_every_conditional_job(self) -> None:
        categories = {
            "repo-policy": "repo_policy",
            "workspace-quality": "workspace_quality",
            "api": "api",
            "web": "web",
            "db-infra": "db_infra",
            "deploy-contract": "deploy_contract",
            "client": "client",
            "docker-security": "docker_security",
            "e2e-smoke": "e2e",
            "e2e-tests": "e2e",
            "signage-artifact-contract": "signage_artifact",
        }
        classifier = job_block(CI, "change-classification")
        for output in set(categories.values()) | {
            "codeql",
            "docker_api",
            "docker_web",
            "release_pair",
            "runtime_rehearsal",
            "docker_matrix",
            "pi4_agent_matrix",
        }:
            self.assertIn(f"      {output}: ${{{{ steps.classify.outputs.{output} }}}}", classifier)
        for job, output in categories.items():
            block = job_block(CI, job)
            self.assertIn("needs: change-classification", block)
            self.assertIn(
                f"needs.change-classification.outputs.{output} == 'true'",
                block,
            )

        pi4 = job_block(CI, "pi4-agent-image-contract")
        self.assertIn(
            "needs.change-classification.outputs.pi4_agent_matrix != '[]'",
            pi4,
        )

    def test_docker_security_matrix_selects_api_and_web_independently(self) -> None:
        docker = job_block(CI, "docker-security")
        self.assertIn(
            "fromJSON(needs.change-classification.outputs.docker_matrix)",
            docker,
        )

    def test_review_jobs_do_not_repeat_on_exact_main_push(self) -> None:
        review_jobs = (
            "repo-policy",
            "workspace-quality",
            "api",
            "api-coverage",
            "web",
            "web-coverage",
            "db-infra",
            "deploy-contract",
            "container-runtime-rehearsal",
            "client",
            "pi4-agent-image-contract",
            "docker-security",
            "e2e-smoke",
            "e2e-tests",
            "kiosk-sop",
        )
        for job in review_jobs:
            with self.subTest(job=job):
                self.assertIn(
                    "github.event_name != 'push'",
                    job_block(CI, job),
                )

        aggregate = job_block(CI, "ci-required")
        for selector in (
            "REPO_POLICY_SELECTED",
            "WORKSPACE_QUALITY_SELECTED",
            "API_SELECTED",
            "WEB_SELECTED",
            "DB_INFRA_SELECTED",
            "DEPLOY_CONTRACT_SELECTED",
            "CONTAINER_RUNTIME_REHEARSAL_SELECTED",
            "CLIENT_SELECTED",
            "PI4_AGENT_SELECTED",
            "DOCKER_SECURITY_SELECTED",
            "E2E_SELECTED",
            "KIOSK_SOP_SELECTED",
        ):
            with self.subTest(selector=selector):
                line = next(
                    value for value in aggregate.splitlines() if selector in value
                )
                self.assertIn("github.event_name != 'push'", line)

    def test_api_shards_every_event_and_enforces_thresholds_on_merged_coverage(self) -> None:
        api = job_block(CI, "api")
        self.assertNotIn('shard: "all"', api)
        for shard in ("1/5", "2/5", "3/5", "4/5", "5/5"):
            self.assertIn(f'shard: "{shard}"', api)
        self.assertIn("Run API tests (coverage shard)", api)
        self.assertIn("pnpm test:coverage --shard=${{ matrix.shard }}", api)
        self.assertIn("--reporter=blob", api)
        self.assertIn("COVERAGE_ENFORCE_THRESHOLDS: 'false'", api)
        self.assertIn("if-no-files-found: error", api)

        coverage = job_block(CI, "api-coverage")
        self.assertIn("needs: [change-classification, api]", coverage)
        self.assertIn("github.event_name != 'push'", coverage)
        self.assertIn("needs.change-classification.outputs.api == 'true'", coverage)
        self.assertIn("pattern: api-blob-*", coverage)
        self.assertIn("-eq 5", coverage)
        self.assertIn("--merge-reports=vitest-blob --coverage", coverage)
        self.assertIn("COVERAGE_ENFORCE_THRESHOLDS: 'true'", coverage)

    def test_web_shards_and_enforces_thresholds_on_merged_coverage(self) -> None:
        web = job_block(CI, "web")
        for shard in ("1/3", "2/3", "3/3"):
            self.assertIn(f'shard: "{shard}"', web)
        self.assertIn("fail-fast: false", web)
        self.assertEqual(web.count("build: true"), 1)
        self.assertIn('shard: "1/3", shard_id: "1-of-3", build: true', web)
        self.assertIn("pnpm --filter @raspi-system/web test:coverage --shard=${{ matrix.shard }}", web)
        self.assertIn("--reporter=default --reporter=blob", web)
        self.assertIn("--outputFile.blob=vitest-blob/blob-${{ matrix.shard_id }}.json", web)
        self.assertIn("COVERAGE_ENFORCE_THRESHOLDS: 'false'", web)
        self.assertIn("if-no-files-found: error", web)
        self.assertIn("retention-days: 1", web)
        self.assertEqual(web.count("name: Build Web"), 1)
        self.assertIn("name: Build Web\n        if: matrix.build", web)

        coverage = job_block(CI, "web-coverage")
        self.assertIn("needs: [change-classification, web]", coverage)
        web_if = next(line for line in web.splitlines() if line.startswith("    if:"))
        self.assertIn(web_if, coverage)
        self.assertIn("pattern: web-blob-*", coverage)
        self.assertIn("merge-multiple: true", coverage)
        self.assertIn("working-directory: apps/web", coverage)
        self.assertIn("test \"$(find vitest-blob -name 'blob-*.json' | wc -l)\" -eq 3", coverage)
        self.assertIn("pnpm exec vitest run --merge-reports=vitest-blob --coverage --coverage.provider=v8", coverage)
        self.assertIn("COVERAGE_ENFORCE_THRESHOLDS: 'true'", coverage)
        self.assertIn("path: apps/web/coverage/", coverage)
        aggregate = job_block(CI, "ci-required")
        self.assertIn("WEB_COVERAGE_RESULT: ${{ needs['web-coverage'].result }}", aggregate)
        self.assertIn('"web=$WEB_SELECTED:$WEB_RESULT"', aggregate)
        self.assertIn('"web-coverage=$WEB_SELECTED:$WEB_COVERAGE_RESULT"', aggregate)

    def test_e2e_is_sharded_and_reports_retried_passes(self) -> None:
        e2e = job_block(CI, "e2e-tests")
        for shard in ("1/3", "2/3", "3/3"):
            self.assertIn(f'shard: "{shard}"', e2e)
        self.assertIn("pnpm test:e2e --shard=${{ matrix.shard }}", e2e)
        self.assertIn("if: matrix.shard_id == '1-of-3'", e2e)
        self.assertIn("name: playwright-report-${{ matrix.shard_id }}", e2e)
        for block in (e2e, job_block(CI, "e2e-smoke")):
            self.assertIn("scripts/ci/report_playwright_flaky.py e2e-results/results.json", block)
        config = (ROOT / "playwright.config.ts").read_text(encoding="utf-8")
        self.assertIn("outputFile: 'e2e-results/results.json'", config)

    def test_candidate_runtime_rehearsal_reuses_docker_security_layer_cache(self) -> None:
        rehearsal = job_block(CI, "container-runtime-rehearsal")
        self.assertIn("cache-from: type=gha,scope=api", rehearsal)
        self.assertIn("cache-from: type=gha,scope=web", rehearsal)
        self.assertNotIn("cache-to:", rehearsal)
        docker = job_block(CI, "docker-security")
        self.assertIn("cache-to: type=gha,mode=max,scope=${{ matrix.image }}", docker)

    def test_fixed_aggregate_requires_success_or_an_exact_skip(self) -> None:
        aggregate = job_block(CI, "ci-required")
        for dependency in (
            "change-classification",
            "repo-policy",
            "workspace-quality",
            "api",
            "api-coverage",
            "web",
            "web-coverage",
            "db-infra",
            "deploy-contract",
            "container-runtime-rehearsal",
            "client",
            "pi4-agent-image-contract",
            "release-build-contract",
            "release-api-image",
            "release-web-image",
            "release-runtime-rehearsal",
            "docker-security",
            "e2e-smoke",
            "e2e-tests",
            "signage-artifact-contract",
        ):
            self.assertIn(f"      - {dependency}\n", aggregate)
        self.assertRegex(aggregate, r"uses: actions/checkout@[0-9a-f]{40}")
        self.assertIn("scripts/ci/validate_required_results.py", aggregate)
        self.assertIn('"api=$API_SELECTED:$API_RESULT"', aggregate)
        self.assertIn('"api-coverage=$API_SELECTED:$API_COVERAGE_RESULT"', aggregate)
        self.assertIn(
            '"pi4-agent-image-contract=$PI4_AGENT_SELECTED:$PI4_AGENT_IMAGE_RESULT"',
            aggregate,
        )
        self.assertNotIn("lint-build-unit", CI)
        self.assertNotIn("api-db-and-infra", CI)
        self.assertNotIn("security-docker", CI)

    def test_pi4_agents_are_contract_built_and_published_for_both_pi_platforms(self) -> None:
        contract = job_block(CI, "pi4-agent-image-contract")
        publish = job_block(CI, "pi4-agent-images-publish")
        self.assertIn(
            "fromJSON(needs.change-classification.outputs.pi4_agent_publish_matrix)",
            publish,
        )
        self.assertNotIn("service: ", publish)
        self.assertIn(
            "fromJSON(needs.change-classification.outputs.pi4_agent_matrix)",
            contract,
        )
        self.assertRegex(contract, r"uses: docker/build\-push\-action@[0-9a-f]{40}")
        self.assertIn("platforms: ${{ matrix.platform }}", contract)
        self.assertIn("load: true", contract)
        self.assertIn("${{ github.sha }}-${{ matrix.platform_tag }}", contract)
        self.assertRegex(contract, r"docker/setup\-qemu\-action@[0-9a-f]{40}")
        self.assertIn(
            "scope=pi4-agent-${{ matrix.service }}-${{ matrix.platform_tag }}",
            contract,
        )
        self.assertIn("scope=pi4-${{ matrix.service }}", contract)
        self.assertIn("ignore-error=true", contract)
        self.assertIn("aquasecurity/trivy-action", contract)
        self.assertIn("ignore-unfixed: true", contract)
        self.assertIn("severity: HIGH,CRITICAL", contract)
        self.assertIn("exit-code: '1'", contract)
        self.assertIn("scanners: vuln,secret", contract)
        self.assertNotIn("linux/amd64", contract)
        self.assertNotIn("packages: write", contract)
        self.assertIn("github.event_name == 'push'", publish)
        self.assertIn("github.ref == 'refs/heads/main'", publish)
        self.assertIn(
            "needs.change-classification.outputs.pi4_agent_matrix != '[]'",
            publish,
        )
        self.assertIn("platforms: ${{ matrix.platforms }}", publish)
        self.assertIn("if: contains(matrix.platforms, 'linux/arm/v7')", publish)
        self.assertIn("packages: write", publish)
        self.assertRegex(publish, r"docker/setup\-qemu\-action@[0-9a-f]{40}")
        self.assertIn("id: publish", publish)
        self.assertEqual(
            publish.count(
                "image-ref: ghcr.io/${{ steps.ghcr.outputs.owner }}/${{ matrix.repository }}@${{ steps.publish.outputs.digest }}"
            ),
            2,
        )
        self.assertIn("TRIVY_PLATFORM: linux/arm64", publish)
        self.assertIn("TRIVY_PLATFORM: linux/arm/v7", publish)

    def test_hermes_answer_cache_publishes_only_from_a_separate_main_job(self) -> None:
        check = job_block(CI, "hermes-answer-cache")
        publish = job_block(CI, "hermes-answer-cache-publish")
        aggregate = job_block(CI, "ci-required")

        self.assertIn("permissions:\n      contents: read\n    steps:", check)
        for forbidden in ("packages: write", "attestations: write", "id-token: write", "docker/login-action", "push: true"):
            self.assertNotIn(forbidden, check)
        self.assertIn("push: false", check)
        self.assertIn("!(github.event_name == 'push' && github.ref == 'refs/heads/main')", check)
        self.assertIn("github.event_name == 'push' &&\n        github.ref == 'refs/heads/main'", publish)
        self.assertIn("packages: write", publish)
        self.assertIn("- hermes-answer-cache-publish", aggregate)
        self.assertIn("needs['hermes-answer-cache-publish'].result", aggregate)

    def test_external_actions_are_pinned_to_full_commit_shas(self) -> None:
        workflows = list((ROOT / ".github").rglob("*.yml")) + list((ROOT / ".github").rglob("*.yaml"))
        unpinned = []
        for path in workflows:
            for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
                match = re.search(r"uses:\s+([^\s#]+)", line)
                if not match or match.group(1).startswith("./"):
                    continue
                if not re.fullmatch(r"[^@]+@[0-9a-f]{40}", match.group(1)):
                    unpinned.append(f"{path.relative_to(ROOT)}:{number}: {match.group(1)}")
        self.assertEqual(unpinned, [])

    def test_signage_artifact_is_read_only_on_pr_and_main_only_for_publication(self) -> None:
        contract = job_block(CI, "signage-artifact-contract")
        gates = job_block(CI, "signage-artifact-gates")
        publish = job_block(CI, "signage-artifact-publish")
        release_set = job_block(CI, "release-set")

        self.assertIn("permissions:\n      contents: read", contract)
        self.assertIn("signage-distribution-artifact.py build", contract)
        self.assertIn("signage-distribution-artifact.py verify", contract)
        self.assertIn("Require deterministic Signage artifact bytes", contract)
        self.assertIn("if: ${{ github.event_name != 'push' }}", contract)
        self.assertIn("Security scan exact Signage artifact image", contract)
        self.assertRegex(contract, r"actions/upload\-artifact@[0-9a-f]{40}")
        self.assertIn("gh version 2.96.0", contract)
        self.assertIn("ProductionAttestationBoundary", contract)
        for forbidden in ("packages: write", "attestations: write", "id-token: write"):
            self.assertNotIn(forbidden, contract)

        for block in (gates, publish):
            self.assertIn("github.event_name == 'push'", block)
            self.assertIn("github.ref == 'refs/heads/main'", block)
            self.assertIn(
                "needs.change-classification.outputs.signage_artifact == 'true'",
                block,
            )
        self.assertIn("--required codeql", gates)
        self.assertIn("--required gitleaks", gates)
        self.assertIn("packages: write", publish)
        self.assertIn("attestations: write", publish)
        self.assertIn("id-token: write", publish)
        self.assertRegex(publish, r"actions/download\-artifact@[0-9a-f]{40}")
        self.assertIn("ghcr.io/${{ steps.ghcr.outputs.owner }}/raspisys-pi3-signage:${{ github.sha }}", publish)
        self.assertIn("predicate-path: signage-release-attestation.json", publish)
        self.assertIn("push-to-registry: true", publish)
        self.assertIn("gh version 2.96.0", publish)
        self.assertIn("--verify-published-attestation", publish)
        self.assertIn("${{ steps.publish.outputs.digest }}", publish)
        self.assertIn("${{ steps.identity.outputs.artifact_sha256 }}", publish)
        self.assertIn("${{ steps.identity.outputs.manifest_sha256 }}", publish)
        self.assertEqual(len(re.findall(r"uses: actions/attest@[0-9a-f]{40}", release_set)), 3)

    def test_main_release_pair_is_native_arm64_scanned_and_attested(self) -> None:
        contract = job_block(CI, "release-build-contract")
        api = job_block(CI, "release-api-image")
        web = job_block(CI, "release-web-image")
        rehearsal = job_block(CI, "release-runtime-rehearsal")
        gates = job_block(CI, "release-gates")
        release_set = job_block(CI, "release-set")
        docker = job_block(CI, "docker-security")

        for block in (contract, api, web, rehearsal, gates, release_set):
            self.assertIn("github.event_name == 'push'", block)
            self.assertIn("github.ref == 'refs/heads/main'", block)
            self.assertIn(
                "needs.change-classification.outputs.release_pair == 'true'",
                block,
            )
        for block in (api, web):
            self.assertIn("runs-on: ubuntu-24.04-arm", block)
            self.assertIn("packages: write", block)
            self.assertIn("Security scan exact ARM64", block)
            self.assertIn(
                'run: docker pull --platform linux/arm64 "$IMAGE_REFERENCE"',
                block,
            )
            self.assertLess(
                block.index("Pull exact ARM64"),
                block.index("Security scan exact ARM64"),
            )
            self.assertIn("ignore-unfixed: true", block)
            self.assertIn("severity: 'HIGH,CRITICAL'", block)
            self.assertIn("exit-code: '1'", block)
        self.assertIn(
            "IMAGE_REFERENCE: ${{ steps.identity.outputs.repository }}@${{ steps.build.outputs.digest }}",
            api,
        )
        self.assertIn(
            "IMAGE_REFERENCE: ${{ steps.identity.outputs.repository }}@${{ steps.build.outputs.digest }}",
            web,
        )
        self.assertIn('"linux/arm64"', RELEASE_IMAGE_BUILDER)
        self.assertIn("runs-on: ubuntu-24.04-arm", rehearsal)
        self.assertIn("--sha \"$GITHUB_SHA\"", rehearsal)
        self.assertNotIn("--stable-seconds", rehearsal)
        self.assertIn("github.event_name != 'push'", docker)
        self.assertNotIn("Security scan API source filesystem", api)
        self.assertIn("always() &&", gates)
        self.assertIn("--required codeql", gates)
        self.assertIn("--required gitleaks", gates)
        self.assertIn("needs['ci-required'].result == 'success'", gates)
        self.assertIn("always() &&", release_set)
        for dependency in (
            "release-build-contract",
            "release-api-image",
            "release-web-image",
            "release-runtime-rehearsal",
            "release-gates",
        ):
            self.assertIn(
                f"needs['{dependency}'].result == 'success'",
                release_set,
            )
        self.assertEqual(len(re.findall(r"uses: actions/attest@[0-9a-f]{40}", release_set)), 3)

    def test_torque_component_adoption_is_signed_scanned_and_not_rebuilt(self) -> None:
        adoption = job_block(TORQUE_RELEASE, "torque-component-adoption")
        compatibility = job_block(TORQUE_RELEASE, "torque-release-compatibility")
        release_set = job_block(CI, "release-set")
        torque_release_set = job_block(TORQUE_RELEASE, "torque-release-set")

        self.assertIn("github.event_name == 'push'", adoption)
        self.assertIn("github.event_name == 'push'", adoption)
        self.assertEqual(adoption.count("Re-scan adopted torque-agent"), 2)
        self.assertIn("TRIVY_PLATFORM: linux/arm64", adoption)
        self.assertIn("TRIVY_PLATFORM: linux/arm/v7", adoption)
        self.assertIn("torque_component_adoption.py", adoption)
        self.assertIn("torque-agent-component-adoption/v1", adoption)
        self.assertIn("--predicate-file torque-agent-adoption.json", adoption)
        self.assertIn("release_signature.py verify-adoption", adoption)
        # The adoption is bound to the attempt the release set records (a rerun of
        # only the failed jobs keeps the rehearsal outputs of the first attempt).
        self.assertNotIn("GITHUB_RUN_ATTEMPT", adoption)
        self.assertEqual(
            adoption.count(
                "COMPOSITION_RUN_ATTEMPT: ${{ needs.torque-release-compatibility.outputs.run_attempt }}"
            ),
            3,
        )
        self.assertNotIn("docker/build-push-action", adoption)
        self.assertNotIn("docker image tag", adoption)

        self.assertIn("git diff --exit-code", compatibility)
        source_proof = compatibility.split(
            "Prove the adopted torque-agent source closure is unchanged", 1
        )[1].split("Setup pnpm workspace", 1)[0]
        self.assertIn(
            "BASELINE_SHA: ${{ steps.adoption.outputs.source_sha }}",
            source_proof,
        )
        self.assertIn('git diff --exit-code \\\n            "$BASELINE_SHA" \\', source_proof)
        self.assertIn("clients/torque-agent", source_proof)
        self.assertIn("infrastructure/docker/Dockerfile.torque-agent", source_proof)
        self.assertNotIn("apps/api/src/routes/torque-training", source_proof)
        self.assertNotIn("apps/api/src/services/torque-training", source_proof)
        self.assertIn("test_global_ownership.py", compatibility)
        self.assertIn("torqueWrenchConnectionTransport.test.ts", compatibility)
        self.assertIn("torque-wrenches.integration.test.ts", compatibility)
        self.assertIn("torque-training.integration.test.ts", compatibility)
        self.assertIn("prisma migrate deploy", compatibility)
        self.assertIn("sourceClosureUnchanged", compatibility)
        self.assertIn("evidence_digest", compatibility)
        self.assertIn("api-assembly-route-postgresql", compatibility)
        self.assertIn("agent-global-ownership-recovery", compatibility)
        self.assertIn("docker ps -aq --filter", compatibility)
        self.assertIn("xargs -r docker rm --force", compatibility)
        self.assertIn("xargs -r docker volume rm", compatibility)
        self.assertIn("xargs -r docker network rm", compatibility)
        self.assertNotIn("torque-component-adoption", release_set)
        self.assertNotIn("--torque-index-digest", release_set)
        self.assertIn("torque-component-adoption", torque_release_set)
        self.assertIn("torque-release-compatibility", torque_release_set)
        self.assertIn("--required release-set", torque_release_set)
        self.assertIn("--torque-index-digest", torque_release_set)
        self.assertIn(
            "--torque-rehearsal-job torque-release-compatibility",
            torque_release_set,
        )
        self.assertIn("--torque-rehearsal-evidence-digest", torque_release_set)
        self.assertIn("--base-release-digest", torque_release_set)
        self.assertIn("--composition-workflow", torque_release_set)
        self.assertIn("verify-torque-reuse", torque_release_set)
        self.assertIn("steps.existing.outputs.exists != 'true'", torque_release_set)
        self.assertIn("-torque-v2", torque_release_set)
        signing_adoption = job_block(TORQUE_RELEASE, "torque-component-adoption")
        for job in (signing_adoption, torque_release_set):
            # Signing uses the project key from a main-only Environment, not Sigstore.
            self.assertIn("environment: torque-release-signing", job)
            self.assertIn("    runs-on: ubuntu-latest\n", job)
            self.assertIn("secrets.TORQUE_RELEASE_SIGNING_KEY", job)
            self.assertNotIn("attestations: write", job)
            self.assertNotIn("id-token: write", job)
            self.assertNotIn("actions/attest@", job)
            self.assertIn("Dockerfile.release-signature", job)
        self.assertEqual(TORQUE_RELEASE.count("environment: torque-release-signing"), 2)
        for workflow in (ROOT / ".github/workflows").glob("*.y*ml"):
            if workflow.name != "torque-release.yml":
                text = workflow.read_text(encoding="utf-8")
                with self.subTest(workflow=workflow.name):
                    self.assertNotIn("torque-release-signing", text)
                    self.assertNotIn("TORQUE_RELEASE_SIGNING_KEY", text)
        self.assertEqual(TORQUE_RELEASE.count("secrets.TORQUE_RELEASE_SIGNING_KEY"), 2)
        self.assertNotIn("TORQUE_RELEASE_SIGNING_KEY", CI)
        signing = torque_release_set.split("Sign the torque release set with the project key", 1)[1]
        self.assertIn("if: ${{ steps.existing.outputs.signed != 'true' }}", signing.split("\n      - name:", 1)[0])
        self.assertIn("steps.publish.outputs.digest || steps.existing.outputs.digest", signing)
        final = torque_release_set.split("Verify the published torque release set as Pi5 does", 1)[1]
        self.assertIn("verify-release-set", final)
        self.assertIn("verify-adoption", final)
        self.assertIn("parse_release_set", final)
        existing = torque_release_set.split("Check for an existing canonical torque release set", 1)[1].split(
            "Publish torque release set", 1
        )[0]
        # Unsigned registry data is reused only when it equals this run's candidate.
        self.assertIn("verify-identical", existing)
        self.assertLess(existing.index("verify-release-set"), existing.index("verify-torque-reuse"))
        self.assertIn("github.event_name == 'push'", torque_release_set)
        self.assertNotIn("Attest exact ARM64 API image", torque_release_set)
        self.assertNotIn("Attest exact ARM64 Web image", torque_release_set)

    def test_torque_source_closure_status_is_classified_fail_closed(self) -> None:
        compatibility = job_block(TORQUE_RELEASE, "torque-release-compatibility")
        source_proof = compatibility.split(
            "Prove the adopted torque-agent source closure is unchanged", 1
        )[1].split("Setup pnpm workspace", 1)[0]

        self.assertIn("id: source_closure", source_proof)
        self.assertIn("source_closure_status=$?", source_proof)
        self.assertIn(
            "echo 'source_closure_unchanged=true' >> \"$GITHUB_OUTPUT\"",
            source_proof,
        )
        self.assertIn(
            "echo 'source_closure_unchanged=false' >> \"$GITHUB_OUTPUT\"",
            source_proof,
        )
        self.assertIn("source closure git diff failed with status", source_proof)
        self.assertIn(
            "source_closure_unchanged: ${{ steps.source_closure.outputs.source_closure_unchanged }}",
            compatibility,
        )
        self.assertIn(
            'SOURCE_CLOSURE_UNCHANGED: ${{ steps.source_closure.outputs.source_closure_unchanged }}',
            compatibility,
        )
        self.assertIn(
            '"sourceClosureUnchanged": os.environ["SOURCE_CLOSURE_UNCHANGED"] == "true"',
            compatibility,
        )

        adoption = job_block(TORQUE_RELEASE, "torque-component-adoption")
        self.assertIn(
            "needs.torque-release-compatibility.outputs.source_closure_unchanged == 'true'",
            adoption,
        )

    def test_torque_source_publication_rejects_mixed_or_invalid_event_diffs(self) -> None:
        compatibility = job_block(TORQUE_RELEASE, "torque-release-compatibility")
        step_start = compatibility.index(
            "      - name: Reject mixed torque source and adoption identity changes"
        )
        body_start = compatibility.index("        run: |\n", step_start) + len(
            "        run: |\n"
        )
        body_end = compatibility.index(
            "\n\n      - name: Setup pnpm workspace", body_start
        )
        guard = textwrap.dedent(compatibility[body_start:body_end])
        git_stub = textwrap.dedent(
            """
            git() {
              if [[ "$1" != diff || "$2" != --quiet ]]; then
                return 99
              fi
              if [[ "$*" == *clients/torque-agent* ]]; then
                return "$STUB_SOURCE_RC"
              fi
              return "$STUB_MANIFEST_RC"
            }
            """
        )
        cases = (
            ("public", "false", "1", "0", 0),
            ("adoption", "true", "0", "1", 0),
            ("mixed", "true", "1", "1", 1),
            ("stale", "false", "0", "0", 1),
            ("git-error", "false", "2", "0", 2),
        )
        for name, closure, source_rc, manifest_rc, expected_rc in cases:
            with self.subTest(case=name):
                result = subprocess.run(
                    ["bash", "-c", git_stub + "\n" + guard],
                    env={
                        **os.environ,
                        "EVENT_BASE_SHA": "base",
                        "TARGET_SHA": "head",
                        "SOURCE_CLOSURE_UNCHANGED": closure,
                        "STUB_SOURCE_RC": source_rc,
                        "STUB_MANIFEST_RC": manifest_rc,
                    },
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                    check=False,
                )
                self.assertEqual(result.returncode, expected_rc, result.stderr)

        required = job_block(TORQUE_RELEASE, "torque-release-required")
        self.assertIn('test "$COMPATIBILITY_RESULT" = success', required)
        self.assertNotIn("SOURCE_CLOSURE_UNCHANGED", required)

    def test_torque_workflow_identity_matches_adoption_contract_constants(self) -> None:
        expected = {
            key: str(value)
            for key, value in asdict(release_contract.TORQUE_ADOPTION).items()
        }
        for job_name in ("torque-release-compatibility", "torque-component-adoption"):
            with self.subTest(job=job_name):
                job = job_block(TORQUE_RELEASE, job_name)
                steps = re.split(r"(?=^      - name: )", job, flags=re.MULTILINE)[1:]
                checkout = next(
                    i for i, step in enumerate(steps) if "uses: actions/checkout@" in step
                )
                adoption = [
                    i for i, step in enumerate(steps) if "\n        id: adoption\n" in step
                ]
                self.assertEqual(adoption, [checkout + 1])
                command = re.search(r"^        run: (.+)$", steps[adoption[0]], re.MULTILINE)
                self.assertIsNotNone(command)
                self.assertEqual(
                    command.group(1),
                    'python3 scripts/deploy/release_artifact_contract.py '
                    'torque-adoption-outputs >> "$GITHUB_OUTPUT"',
                )

                with tempfile.TemporaryDirectory() as directory:
                    output = Path(directory) / "github-output"
                    subprocess.run(
                        ["bash", "-e", "-c", command.group(1)],
                        cwd=ROOT,
                        env={**os.environ, "GITHUB_OUTPUT": str(output)},
                        check=True,
                    )
                    lines = output.read_text(encoding="utf-8").splitlines()
                self.assertCountEqual(
                    lines, [f"{key}={value}" for key, value in expected.items()]
                )
                output_keys = {line.split("=", 1)[0] for line in lines}
                used_keys = set(re.findall(r"steps\.adoption\.outputs\.([\w-]+)", job))
                self.assertTrue(used_keys)
                self.assertLessEqual(used_keys, output_keys)

        compatibility = job_block(TORQUE_RELEASE, "torque-release-compatibility")
        evidence = compatibility.split(
            "Seal the passed combination rehearsal evidence", 1
        )[1].split("Cleanup isolated compatibility PostgreSQL", 1)[0]
        self.assertIn("BASELINE_SHA: ${{ steps.adoption.outputs.source_sha }}", evidence)

        adoption_job = job_block(TORQUE_RELEASE, "torque-component-adoption")
        identity, signing = adoption_job.split(
            "Create the non-provenance component adoption predicate", 1
        )[1].split("Sign adoption of the existing immutable torque-agent digest", 1)
        attest, verify = signing.split("Verify the published component adoption signature", 1)
        self.assertIn("\n        id: identity\n", identity)
        identity_env, identity_run = identity.split("\n        run: |\n", 1)
        for key in expected:
            env_key = key.upper()
            with self.subTest(output=key):
                expression = "${{ steps.adoption.outputs." + key + " }}"
                self.assertIn(f"          {env_key}: {expression}", identity_env.splitlines())
                self.assertIn(f'echo "{key}=${env_key}"', identity_run)

        repository = "ghcr.io/${{ steps.ghcr.outputs.owner }}/raspisys-torque-agent"
        adopted_digest = "${{ steps.adoption.outputs.index_digest }}"
        identity_digest = "${{ steps.identity.outputs.index_digest }}"
        reference = f"{repository}@{adopted_digest}"
        references = re.findall(
            r"^          (TORQUE_REFERENCE|image-ref): (.+)$", adoption_job, re.MULTILINE
        )
        self.assertCountEqual(
            references,
            [("TORQUE_REFERENCE", reference), ("image-ref", reference), ("image-ref", reference)],
        )
        self.assertIn(f"SUBJECT_NAME: {repository}\n", attest)
        for step in (attest, verify):
            self.assertIn(f"SUBJECT_DIGEST: {identity_digest}\n", step)

        resolved = identity.replace(
            "ghcr.io/${{ steps.ghcr.outputs.owner }}/", release_contract.GHCR_NAMESPACE + "/"
        ).replace("${{ github.repository }}", release_contract.SOURCE_REPOSITORY)
        for line in (
            f"            echo 'repository={release_contract.TORQUE_AGENT_REPOSITORY}'",
            f"            echo 'predicate_type={release_contract.TORQUE_ADOPTION_PREDICATE_TYPE}'",
        ):
            self.assertIn(line, resolved)
        self.assertNotRegex(TORQUE_RELEASE, r"sha256:[0-9a-f]{64}")
        for key, value in expected.items():
            if key == "origin_workflow":
                # The workflow path is shared with the normal v1 release set.
                continue
            with self.subTest(literal=key):
                self.assertNotIn(value, TORQUE_RELEASE)

    def test_torque_v2_cannot_block_normal_release_or_required_pr_checks(self) -> None:
        required = job_block(CI, "ci-required")
        release_set = job_block(CI, "release-set")
        adoption = job_block(TORQUE_RELEASE, "torque-component-adoption")
        compatibility = job_block(TORQUE_RELEASE, "torque-release-compatibility")
        torque_release_set = job_block(TORQUE_RELEASE, "torque-release-set")

        for torque_job in (
            "torque-component-adoption",
            "torque-release-compatibility",
            "torque-release-set",
        ):
            self.assertNotIn(f"      - {torque_job}\n", required)
            self.assertNotIn(torque_job, release_set)
        self.assertIn(
            "needs.change-classification.outputs.release_pair == 'true'",
            release_set,
        )
        self.assertNotIn("torque_composition", release_set)
        for block in (adoption, compatibility, torque_release_set):
            self.assertIn(
                "needs.classify-torque-release.outputs.relevant == 'true'",
                block,
            )
        for block in (adoption, torque_release_set):
            self.assertIn(
                "needs.classify-torque-release.outputs.publishable == 'true'",
                block,
            )
        self.assertIn(
            "raspisys-release-set:${{ github.sha }}-${{ needs.release-build-contract.outputs.config_hash }}",
            release_set,
        )
        self.assertNotIn("-torque-v2", release_set)
        self.assertIn("-torque-v2", torque_release_set)

    def test_torque_release_required_is_an_all_pr_fixed_noop_aggregate(self) -> None:
        pull_request = TORQUE_RELEASE.split("  pull_request:\n", 1)[1].split(
            "  push:\n", 1
        )[0]
        self.assertNotIn("paths:", pull_request)
        push = TORQUE_RELEASE.split("  push:\n", 1)[1].split("\njobs:\n", 1)[0]
        self.assertNotIn("paths:", push)
        aggregate = job_block(TORQUE_RELEASE, "torque-release-required")
        self.assertIn("if: ${{ always() && github.event_name != 'push' }}", aggregate)
        self.assertIn("  merge_group:\n", TORQUE_RELEASE)
        self.assertIn("TORQUE_RELEVANT", aggregate)
        self.assertIn("COMPATIBILITY_RESULT", aggregate)
        self.assertIn('test "$COMPATIBILITY_RESULT" = skipped', aggregate)
        self.assertIn('test "$COMPATIBILITY_RESULT" = success', aggregate)
        self.assertNotIn("torque-release-compatibility", CI)
        self.assertNotIn("torque-component-adoption", CI)
        self.assertNotIn("torque-release-set", CI)
        self.assertNotIn("nfc-agent", TORQUE_RELEASE)
        self.assertNotIn("barcode-agent", TORQUE_RELEASE)

    def test_torque_release_uses_pr_head_and_exact_main_identity(self) -> None:
        self.assertIn(
            "TARGET_SHA: ${{ github.event.pull_request.head.sha || github.sha }}",
            TORQUE_RELEASE,
        )
        compatibility = job_block(TORQUE_RELEASE, "torque-release-compatibility")
        self.assertIn("ref: ${{ env.TARGET_SHA }}", compatibility)
        self.assertIn('"releaseSha": os.environ["TARGET_SHA"]', compatibility)
        for job in ("torque-component-adoption", "torque-release-set"):
            block = job_block(TORQUE_RELEASE, job)
            self.assertIn('git rev-parse origin/main', block)
            self.assertIn('= "$GITHUB_SHA"', block)

    def test_security_workflows_separate_required_and_audit_names(self) -> None:
        self.assertIn("  codeql:\n    name: codeql", CODEQL)
        self.assertIn(
            "    name: >-\n"
            "      ${{ (github.event_name == 'schedule' ||\n"
            "          github.event_name == 'workflow_dispatch') &&\n"
            "          'gitleaks-audit' || 'gitleaks' }}",
            GITLEAKS,
        )
        codeql = job_block(CODEQL, "codeql")
        self.assertIn("scripts/ci/classify_event_changes.py", codeql)
        self.assertIn(
            "github.event_name != 'push' && steps.classify.outputs.codeql == 'true'",
            codeql,
        )
        self.assertIn("github.event_name == 'push' ||", codeql)
        self.assertIn("Record intentional analysis skip", codeql)
        self.assertIn("languages: javascript-typescript,python", codeql)

    def test_manual_gitleaks_scans_only_the_cumulative_main_branch_range(self) -> None:
        block = job_block(GITLEAKS, "gitleaks")
        self.assertIn(
            "if: github.event_name != 'workflow_dispatch' && github.event_name != 'push'",
            block,
        )
        self.assertIn("if: github.event_name == 'workflow_dispatch'", block)
        self.assertIn("Record exact-main publication skip", block)
        self.assertIn(
            "git fetch --no-tags --force origin main:refs/remotes/origin/main",
            block,
        )
        self.assertIn(
            "zricethezav/gitleaks:v8.24.3@sha256:5d0147dc25c78f8cc2b9861ff8f5c9b4a41419ed60a9ce2217de5a215270b42b",
            block,
        )
        self.assertIn("--log-opts=origin/main..HEAD", block)
        manual = block.split("Run Gitleaks (manual branch range)", 1)[1]
        self.assertNotIn("--all", manual)

    def test_deploy_contract_uses_the_same_registry_driven_local_runner(self) -> None:
        deploy = job_block(CI, "deploy-contract")
        self.assertIn(
            "bash scripts/ci/run-deploy-contracts-local.sh --install-collections --part ${{ matrix.part }}",
            deploy,
        )
        self.assertNotIn("python3 -m unittest discover -s scripts/deploy/tests", deploy)
        self.assertNotIn(
            "ansible-playbook --syntax-check playbooks/deploy-staged.yml",
            DEPLOY_CONTRACT_RUNNER,
        )

    def test_deploy_contract_parts_agree_and_cover_every_python_test_once(self) -> None:
        matrix = re.search(r"^        part: \[(.+)\]$", job_block(CI, "deploy-contract"), re.MULTILINE)
        accepted = re.search(r'^PARTS="(.+)"$', DEPLOY_CONTRACT_RUNNER, re.MULTILINE)
        parts = deploy_contract_python_tests.PARTS
        self.assertEqual(matrix.group(1).split(", "), ["contracts", *parts])
        self.assertEqual(accepted.group(1).split(), ["contracts", *parts])
        self.assertEqual(
            sorted(m for part in parts for m in deploy_contract_python_tests.modules_for(part)),
            sorted(path.stem for path in (ROOT / "scripts/deploy/tests").glob("test_*.py")),
        )

    def test_kiosk_sop_failure_diagnostics_capture_the_actual_candidate(self) -> None:
        kiosk = job_block(CI, "kiosk-sop")
        self.assertIn("if: always()", kiosk)
        self.assertIn("KIOSK_SOP_DIAGNOSTICS_DIR", kiosk)
        self.assertIn("path: ${{ runner.temp }}/kiosk-sop-diagnostics-", kiosk)
        self.assertIn("run-kiosk-sop-artifact-contract.sh", kiosk)
        self.assertNotIn("source-digest.mjs check", kiosk)
        self.assertLess(
            kiosk.index("node --test scripts/kiosk-sop/source-digest.test.mjs"),
            kiosk.index("run-kiosk-sop-artifact-contract.sh"),
        )
        self.assertIn("artifact-tree-diff.txt", KIOSK_SOP_CONTRACT_RUNNER)
        self.assertLess(
            KIOSK_SOP_CONTRACT_RUNNER.index('mkdir -p "$diagnostics_dir/candidate"'),
            KIOSK_SOP_CONTRACT_RUNNER.index("docker build"),
        )
        trap = KIOSK_SOP_CONTRACT_RUNNER.index("trap capture_tree_diff EXIT")
        for stage in (
            "node --test",
            "generate.mjs generate",
            "kiosk-sop-artifact-contract.mjs verify",
            "pnpm exec playwright test",
        ):
            self.assertLess(trap, KIOSK_SOP_CONTRACT_RUNNER.index(stage))


if __name__ == "__main__":
    unittest.main()
