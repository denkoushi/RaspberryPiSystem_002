from __future__ import annotations

from scripts.deploy.release_artifact_contract import GHCR_NAMESPACE

import json
import tempfile
import unittest
from pathlib import Path

from scripts.ci.build_release_image import (  # type: ignore[import-not-found]
    ReleaseImageBuildError,
    build_command,
    read_built_digest,
)
from scripts.ci.wait_for_release_checks import (  # type: ignore[import-not-found]
    evaluate_check_runs,
)
from scripts.deploy.release_build_contract import (
    build_config_hash,
    canonical_contract_json,
    normalize_build_arguments,
)
from scripts.deploy.production_config_contract import (
    ConfigKind,
    PRODUCTION_WEB_SETTINGS,
)


ROOT = Path(__file__).resolve().parents[3]
SHA = "a" * 40
DOCKER_VALIDATOR = (
    ROOT / "scripts/ci/validate-release-artifact-docker.sh"
).read_text(encoding="utf-8")
PULL_PROGRESS_VALIDATOR = (
    ROOT / "scripts/ci/validate-artifact-pull-progress-docker.sh"
).read_text(encoding="utf-8")
API_DOCKERFILE = (
    ROOT / "infrastructure/docker/Dockerfile.api"
).read_text(encoding="utf-8")
CI_WORKFLOW = (ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8")
CONTRACT_RENDERER = (
    ROOT / "scripts/ci/render-release-build-contract.sh"
).read_text(encoding="utf-8")
CLIENT_DIRECTORY_BACKUP_PLAYBOOK = (
    ROOT / "infrastructure/ansible/playbooks/backup-client-directory.yml"
).read_text(encoding="utf-8")


def contract_document() -> str:
    web = {
        setting.key: str(setting.production_default)
        for setting in PRODUCTION_WEB_SETTINGS
        if setting.kind is ConfigKind.IMAGE
    }
    web["VITE_RELEASE_SHA"] = SHA
    contract = normalize_build_arguments(
        {"INSTALL_PLAYWRIGHT_CHROMIUM": "true"},
        web,
        SHA,
    )
    return canonical_contract_json(contract)


class ReleaseImageWorkflowTests(unittest.TestCase):
    def test_build_command_is_exact_arm64_digest_push_without_secret_inputs(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            contract_path = Path(directory) / "contract.json"
            metadata_path = Path(directory) / "metadata.json"
            contract_path.write_text(contract_document(), encoding="utf-8")
            contract = normalize_build_arguments(
                {"INSTALL_PLAYWRIGHT_CHROMIUM": "true"},
                json.loads(contract_document())["web"],
                SHA,
            )
            config_hash = build_config_hash(contract)
            command = build_command(
                root=ROOT,
                contract_path=contract_path,
                service="web",
                release_sha=SHA,
                expected_config_hash=config_hash,
                repository=f"{GHCR_NAMESPACE}/raspisys-web",
                metadata_path=metadata_path,
            )
        joined = "\n".join(command)
        self.assertIn("--platform\nlinux/arm64", joined)
        self.assertIn("--push", command)
        self.assertIn("--provenance=mode=min", command)
        self.assertIn("--sbom=true", command)
        self.assertIn(f"BUILD_COMMIT={SHA}", command)
        self.assertIn(
            f"type=registry,ref={GHCR_NAMESPACE}/raspisys-web:buildcache-web-arm64", command
        )
        cache_to = command[command.index("--cache-to") + 1]
        self.assertTrue(cache_to.startswith(f"type=registry,ref={GHCR_NAMESPACE}/raspisys-web:buildcache-web-arm64,"))
        self.assertIn("mode=max", cache_to)
        self.assertNotIn("type=gha", cache_to)
        self.assertIn("VITE_AGENT_WS_MODE=local", command)
        self.assertIn(f"VITE_RELEASE_SHA={SHA}", command)
        self.assertNotIn("TOKEN", joined)
        self.assertNotIn("SECRET", joined)

    def test_build_command_rejects_config_hash_drift(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            contract_path = Path(directory) / "contract.json"
            contract_path.write_text(contract_document(), encoding="utf-8")
            with self.assertRaisesRegex(ReleaseImageBuildError, "hash"):
                build_command(
                    root=ROOT,
                    contract_path=contract_path,
                    service="api",
                    release_sha=SHA,
                    expected_config_hash="b" * 64,
                    repository=f"{GHCR_NAMESPACE}/raspisys-api",
                    metadata_path=Path(directory) / "metadata.json",
                )

    def test_build_command_rejects_repository_redirect(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            contract_path = Path(directory) / "contract.json"
            contract_path.write_text(contract_document(), encoding="utf-8")
            contract = normalize_build_arguments(
                {"INSTALL_PLAYWRIGHT_CHROMIUM": "true"},
                json.loads(contract_document())["web"],
                SHA,
            )
            with self.assertRaisesRegex(ReleaseImageBuildError, "allowlisted"):
                build_command(
                    root=ROOT,
                    contract_path=contract_path,
                    service="api",
                    release_sha=SHA,
                    expected_config_hash=build_config_hash(contract),
                    repository=f"{GHCR_NAMESPACE}/raspisys-web",
                    metadata_path=Path(directory) / "metadata.json",
                )

    def test_build_metadata_requires_immutable_digest(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            metadata = Path(directory) / "metadata.json"
            metadata.write_text(
                json.dumps({"containerimage.digest": "sha256:" + "1" * 64}),
                encoding="utf-8",
            )
            self.assertEqual(read_built_digest(metadata), "sha256:" + "1" * 64)
            metadata.write_text(json.dumps({"containerimage.digest": "latest"}))
            with self.assertRaises(ReleaseImageBuildError):
                read_built_digest(metadata)

    def test_external_release_checks_bind_exact_head_and_fixed_names(self) -> None:
        payload = {
            "check_runs": [
                {
                    "name": "codeql",
                    "head_sha": SHA,
                    "status": "completed",
                    "conclusion": "success",
                },
                {
                    "name": "gitleaks",
                    "head_sha": SHA,
                    "status": "in_progress",
                    "conclusion": None,
                },
                {
                    "name": "gitleaks",
                    "head_sha": "b" * 40,
                    "status": "completed",
                    "conclusion": "success",
                },
            ]
        }
        state, observed = evaluate_check_runs(payload, ("codeql", "gitleaks"), SHA)
        self.assertEqual(state, "pending")
        self.assertEqual(observed, {"codeql": "success", "gitleaks": "in_progress"})
        payload["check_runs"][1]["status"] = "completed"
        payload["check_runs"][1]["conclusion"] = "failure"
        self.assertEqual(
            evaluate_check_runs(payload, ("codeql", "gitleaks"), SHA)[0],
            "failed",
        )

    def test_audit_gitleaks_check_does_not_shadow_release_check(self) -> None:
        payload = {
            "check_runs": [
                {
                    "name": "gitleaks-audit",
                    "head_sha": SHA,
                    "status": "completed",
                    "conclusion": "failure",
                },
                {
                    "name": "gitleaks",
                    "head_sha": SHA,
                    "status": "completed",
                    "conclusion": "success",
                },
                {
                    "name": "codeql",
                    "head_sha": SHA,
                    "status": "completed",
                    "conclusion": "success",
                },
            ]
        }

        state, observed = evaluate_check_runs(payload, ("codeql", "gitleaks"), SHA)
        self.assertEqual(state, "success")
        self.assertEqual(observed, {"codeql": "success", "gitleaks": "success"})

        payload["check_runs"][1]["conclusion"] = "failure"
        self.assertEqual(
            evaluate_check_runs(payload, ("codeql", "gitleaks"), SHA)[0],
            "failed",
        )

    def test_duplicate_exact_sha_checks_accept_any_success(self) -> None:
        def run(status: str, conclusion: str | None) -> dict[str, str | None]:
            return {
                "name": "release-set",
                "head_sha": SHA,
                "status": status,
                "conclusion": conclusion,
            }

        state, observed = evaluate_check_runs(
            {"check_runs": [run("completed", "failure"), run("completed", "success")]},
            ("release-set",),
            SHA,
        )
        self.assertEqual(state, "success")
        self.assertEqual(observed, {"release-set": "success"})

        state, _ = evaluate_check_runs(
            {"check_runs": [run("queued", None), run("in_progress", None)]},
            ("release-set",),
            SHA,
        )
        self.assertEqual(state, "pending")

        state, _ = evaluate_check_runs(
            {"check_runs": [run("completed", "failure"), run("completed", "cancelled")]},
            ("release-set",),
            SHA,
        )
        self.assertEqual(state, "failed")

    def test_local_docker_validation_is_loopback_scoped_and_cleanup_owned(self) -> None:
        self.assertIn("--network host", DOCKER_VALIDATOR)
        self.assertIn(
            'REGISTRY_HTTP_ADDR=127.0.0.1:${REGISTRY_PORT}',
            DOCKER_VALIDATOR,
        )
        self.assertNotIn("-p ", DOCKER_VALIDATOR)
        self.assertIn("trap cleanup EXIT INT TERM", DOCKER_VALIDATOR)
        self.assertIn("run-owned Docker resources remain after cleanup", DOCKER_VALIDATOR)
        self.assertNotIn("prune", DOCKER_VALIDATOR)

    def test_pull_progress_validation_is_loopback_scoped_and_cleanup_owned(
        self,
    ) -> None:
        self.assertIn("--network host", PULL_PROGRESS_VALIDATOR)
        self.assertIn(
            'REGISTRY_HTTP_ADDR=127.0.0.1:${REGISTRY_PORT}',
            PULL_PROGRESS_VALIDATOR,
        )
        self.assertNotIn("-p ", PULL_PROGRESS_VALIDATOR)
        self.assertIn("trap cleanup EXIT INT TERM", PULL_PROGRESS_VALIDATOR)
        self.assertIn(
            "run-owned Docker resources remain after cleanup",
            PULL_PROGRESS_VALIDATOR,
        )
        self.assertNotIn("prune", PULL_PROGRESS_VALIDATOR)

    def test_contract_renderer_uses_and_removes_redacted_ansible_context(self) -> None:
        self.assertIn("prepare_redacted_ansible_context.py", CONTRACT_RENDERER)
        self.assertIn("normal-factory-vault-placeholders.yml", CONTRACT_RENDERER)
        self.assertNotIn("ANSIBLE_VAULT_PASSWORD_FILE", CONTRACT_RENDERER)
        remove_index = CONTRACT_RENDERER.rindex('rm -rf "$REDACTED_CONTEXT_ROOT"')
        clear_index = CONTRACT_RENDERER.index('REDACTED_CONTEXT_ROOT=""')
        self.assertLess(remove_index, clear_index)

    def test_api_runtime_boundary_precedes_application_source_and_provenance(self) -> None:
        runtime_boundary = API_DOCKERFILE.index("FROM api-runtime AS api")
        workspace_boundary = API_DOCKERFILE.index(
            "FROM node:24-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143 AS workspace"
        )
        build_boundary = API_DOCKERFILE.index("FROM workspace AS build")
        runtime_stage = API_DOCKERFILE.index(
            "FROM node:24-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143 AS api-runtime"
        )
        self.assertLess(workspace_boundary, build_boundary)
        self.assertLess(build_boundary, runtime_stage)
        self.assertLess(
            runtime_stage,
            runtime_boundary,
        )
        for application_instruction in (
            "COPY --from=build --exclude=node_modules /app/apps/api",
            "COPY --from=build /app/scripts",
            "pnpm prisma generate",
            "ARG BUILD_COMMIT=unknown",
            "LABEL org.opencontainers.image.revision",
        ):
            self.assertGreater(
                API_DOCKERFILE.rindex(application_instruction),
                runtime_boundary,
            )
        runtime_definition = API_DOCKERFILE[runtime_stage:runtime_boundary]
        self.assertNotIn("COPY --from=build", runtime_definition)
        self.assertNotIn("BUILD_COMMIT", runtime_definition)

    def test_api_build_copies_only_required_runtime_scripts(self) -> None:
        required_scripts = (
            "COPY scripts/deploy/deploy-status-state.py "
            "./scripts/deploy/deploy-status-state.py",
            "COPY scripts/part-measurement/drawing-local-rapidocr-worker.py "
            "./scripts/part-measurement/drawing-local-rapidocr-worker.py",
            "COPY scripts/part-measurement/drawing-baseline-placement-worker.py "
            "./scripts/part-measurement/drawing-baseline-placement-worker.py",
            "COPY scripts/part-measurement/baseline_placement "
            "./scripts/part-measurement/baseline_placement",
            "COPY scripts/server/add-cert-backup-target.mjs "
            "./scripts/server/add-cert-backup-target.mjs",
        )
        for instruction in required_scripts:
            self.assertIn(instruction, API_DOCKERFILE)

        self.assertNotIn("COPY scripts ./scripts", API_DOCKERFILE)
        final_scripts = API_DOCKERFILE.index(
            "COPY --from=build /app/scripts ./scripts"
        )
        provenance = API_DOCKERFILE.index("ARG BUILD_COMMIT=unknown")
        self.assertLess(final_scripts, provenance)

    def test_api_build_drops_tests_before_compiling(self) -> None:
        build_boundary = API_DOCKERFILE.index("FROM workspace AS build")
        removal = API_DOCKERFILE.index(
            "RUN find apps/api packages -name node_modules -prune -o"
        )
        compile_index = API_DOCKERFILE.index("RUN nice -n 10 pnpm", build_boundary)

        self.assertLess(build_boundary, removal)
        self.assertLess(removal, compile_index)
        instruction = API_DOCKERFILE[removal : API_DOCKERFILE.index("\n\n", removal)]
        for fragment in (
            "-name __tests__",
            "-path apps/api/src/test",
            "-name '*.test.ts'",
            "-name '*.spec.ts'",
            "-exec rm -rf {} +",
        ):
            self.assertIn(fragment, instruction)

    def test_api_runtime_uses_only_required_production_dependencies(self) -> None:
        runtime_boundary = API_DOCKERFILE.index("FROM api-runtime AS api")
        runtime_stage = API_DOCKERFILE.index(
            "FROM node:24-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143 AS api-runtime"
        )
        runtime_definition = API_DOCKERFILE[runtime_stage:runtime_boundary]

        self.assertIn("ansible-core", runtime_definition)
        self.assertNotRegex(runtime_definition, r"\bansible(?!-core)\b")
        self.assertIn(
            "pnpm install --prod --filter @raspi-system/api...",
            runtime_definition,
        )
        self.assertNotIn("pnpm install --prod --recursive", runtime_definition)
        self.assertIn("playwright install --only-shell chromium", runtime_definition)
        self.assertNotIn("playwright install chromium", runtime_definition)
        self.assertNotIn(
            "COPY --from=workspace /app/apps/web/package.json",
            runtime_definition,
        )
        self.assertNotIn("COPY apps/web/package.json", API_DOCKERFILE)
        workspace_start = API_DOCKERFILE.index(
            "FROM node:24-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143 AS workspace"
        )
        workspace_definition = API_DOCKERFILE[
            workspace_start : API_DOCKERFILE.index("FROM workspace AS build")
        ]
        self.assertIn(
            "pnpm install --filter @raspi-system/api...",
            workspace_definition,
        )
        self.assertNotRegex(workspace_definition, r"\bansible(?!-core)\b")

    def test_client_directory_backup_uses_ansible_core_modules_only(self) -> None:
        self.assertNotIn("ansible.builtin.archive", CLIENT_DIRECTORY_BACKUP_PLAYBOOK)
        self.assertIn("ansible.builtin.command", CLIENT_DIRECTORY_BACKUP_PLAYBOOK)
        self.assertIn("argv:", CLIENT_DIRECTORY_BACKUP_PLAYBOOK)
        self.assertIn("ansible.builtin.fetch", CLIENT_DIRECTORY_BACKUP_PLAYBOOK)
        self.assertIn("ansible.builtin.file", CLIENT_DIRECTORY_BACKUP_PLAYBOOK)

    def test_release_api_job_validates_exact_arm64_manifest_before_scan(self) -> None:
        build = CI_WORKFLOW.index("Build and push exact ARM64 API image")
        select = CI_WORKFLOW.index("Select exact ARM64 API image manifest")
        budget = CI_WORKFLOW.index("Enforce compressed API image budget")
        scan = CI_WORKFLOW.index("Security scan exact ARM64 API digest")
        self.assertLess(build, select)
        self.assertLess(select, budget)
        self.assertLess(budget, scan)
        self.assertIn(
            "scripts/ci/validate_release_image_budget.py select-linux-arm64",
            CI_WORKFLOW,
        )
        self.assertIn(
            "scripts/ci/validate_release_image_budget.py validate-api",
            CI_WORKFLOW,
        )
        self.assertIn("${{ steps.build.outputs.digest }}", CI_WORKFLOW)


if __name__ == "__main__":
    unittest.main()
