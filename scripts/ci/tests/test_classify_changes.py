#!/usr/bin/env python3
from __future__ import annotations

import sys
import unittest
from pathlib import Path


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from classify_changes import (  # noqa: E402
    CATEGORIES,
    Change,
    classify_changes,
    parse_name_status_z,
    render_github_output,
    render_markdown,
)


class ClassifyChangesTests(unittest.TestCase):
    def classify(self, *changes: Change) -> dict[str, object]:
        return classify_changes(changes)

    def selected(self, result: dict[str, object]) -> set[str]:
        categories = result["categories"]
        assert isinstance(categories, dict)
        return {name for name, enabled in categories.items() if enabled}

    def pi4_services(self, result: dict[str, object]) -> set[str]:
        matrix = result["pi4AgentMatrix"]
        assert isinstance(matrix, list)
        return {item["service"] for item in matrix}

    def test_security_review_collector_selects_its_fixture_test_job(self) -> None:
        for path in ("scripts/server/security-review/collect.py", "scripts/server/security-review/known.py", "scripts/server/security-review/triage.py",
                     "scripts/server/tests/test_security_review_collect.py", "scripts/server/tests/test_security_review_kiosk_fetch.py", "scripts/server/tests/test_security_review_triage.py"):
            with self.subTest(path=path):
                result = self.classify(Change("M", path))
                self.assertEqual(self.selected(result), {"repo_policy", "db_infra", "deploy_contract", "client"})

    def test_docs_and_root_markdown_select_repo_policy_only(self) -> None:
        result = self.classify(
            Change("M", "docs/guides/deployment.md"),
            Change("A", "README.md"),
            Change("M", ".github/BRANCH_PROTECTION_SETUP.md"),
        )
        self.assertEqual(self.selected(result), {"repo_policy"})
        self.assertFalse(result["fullSuite"])
        self.assertFalse(result["codeql"])
        self.assertFalse(result["dockerApi"])
        self.assertFalse(result["dockerWeb"])
        self.assertFalse(result["releasePair"])
        self.assertEqual(result["pi4AgentMatrix"], [])

    def test_agent_rules_select_repo_policy_only(self) -> None:
        result = self.classify(
            Change("M", ".cursor/rules/10-quality-ci-and-tests.mdc"),
            Change("M", ".cursor/rules/11-debugging-playbook.mdc"),
            Change("M", ".agent/PLANS.md"),
        )
        self.assertEqual(self.selected(result), {"repo_policy"})
        self.assertFalse(result["fullSuite"])
        self.assertFalse(result["codeql"])
        self.assertFalse(result["dockerApi"])
        self.assertFalse(result["dockerWeb"])
        self.assertFalse(result["releasePair"])
        self.assertEqual(result["pi4AgentMatrix"], [])

    def test_security_ignore_and_signage_test_paths_are_known(self) -> None:
        gitleaks = self.classify(Change("M", ".gitleaksignore"))
        self.assertEqual(self.selected(gitleaks), {"repo_policy"})
        self.assertFalse(gitleaks["fullSuite"])
        self.assertEqual(gitleaks["pi4AgentMatrix"], [])

        for path in (
            "scripts/test/verify-signage-display.sh",
            "scripts/test/verify-signage-layout-config.sh",
        ):
            with self.subTest(path=path):
                result = self.classify(Change("M", path))
                self.assertEqual(
                    self.selected(result), {"repo_policy", "signage_artifact"}
                )
                self.assertFalse(result["releasePair"])
                self.assertEqual(result["pi4AgentMatrix"], [])

    def test_api_web_shared_and_migration_paths(self) -> None:
        api = self.classify(Change("M", "apps/api/src/main.ts"))
        self.assertEqual(self.selected(api), {"repo_policy", "workspace_quality", "api"})
        self.assertTrue(api["codeql"])
        self.assertTrue(api["releasePair"])

        web = self.classify(Change("M", "apps/web/src/main.tsx"))
        self.assertEqual(
            self.selected(web),
            {"repo_policy", "workspace_quality", "web", "kiosk_sop", "e2e"},
        )
        self.assertTrue(web["codeql"])
        self.assertTrue(web["releasePair"])
        self.assertEqual(web["pi4AgentServices"], [])

        shared = self.classify(Change("M", "packages/shared-types/src/index.ts"))
        self.assertEqual(
            self.selected(shared),
            {"repo_policy", "workspace_quality", "api", "web", "kiosk_sop"},
        )

        migration = self.classify(
            Change("A", "apps/api/prisma/migrations/20260715000000_expand/migration.sql")
        )
        self.assertEqual(
            self.selected(migration),
            {"repo_policy", "workspace_quality", "api", "db_infra", "deploy_contract"},
        )
        self.assertIn("deploy_contract", self.selected(migration))

    def test_planning_board_server_source_selects_e2e_but_its_unit_tests_do_not(self) -> None:
        api_only = {"repo_policy", "workspace_quality", "api"}
        shared_only = api_only | {"web", "kiosk_sop"}
        # Both terminal modes read these, and board PRs without web changes, such as #3890 and #3931, used to skip E2E.
        for path, expected in (
            ("apps/api/src/services/production-schedule/grinding-planning-board/read.ts", api_only),
            ("apps/api/src/services/production-schedule/sessaku-pieces/sessaku-pieces.service.ts", api_only),
            ("apps/api/src/services/production-schedule/leaderboard/leaderboard-shell-snapshot.store.ts", api_only),
            ("apps/api/src/routes/kiosk/production-schedule/grinding-planning-board.ts", api_only),
            ("packages/shared-types/src/common/production-schedule-grinding-planning-board.ts", shared_only),
            ("packages/shared-types/src/planning-board-conflict.ts", shared_only),
        ):
            with self.subTest(path=path):
                result = self.classify(Change("M", path))
                self.assertEqual(self.selected(result), expected | {"e2e"})
                self.assertFalse(result["fullSuite"])

        for path, expected in (
            ("apps/api/src/services/production-schedule/grinding-planning-board/pairs.test.ts", api_only),
            ("apps/api/src/services/production-schedule/__tests__/legacy/planning-board-gantt-minutes.ts", api_only),
            ("packages/shared-types/src/planning-board-alternate-rows.test.ts", shared_only),
        ):
            with self.subTest(path=path):
                self.assertEqual(self.selected(self.classify(Change("M", path))), expected)

    def test_web_source_selects_e2e_but_unit_tests_and_generated_sop_do_not(self) -> None:
        web_only = {"repo_policy", "workspace_quality", "web", "kiosk_sop"}
        # The two changes that broke E2E on main without running it (#1632, #1620).
        for path in (
            "apps/web/src/layouts/AdminLayout.tsx",
            "apps/web/src/features/assembly/AssemblyProcedureLibrarySection.tsx",
            "apps/web/src/index.css",
            "apps/web/vite.config.ts",
        ):
            with self.subTest(path=path):
                result = self.classify(Change("M", path))
                self.assertEqual(self.selected(result), web_only | {"e2e"})
                self.assertFalse(result["fullSuite"])
                self.assertEqual(result["pi4AgentMatrix"], [])

        for path in (
            "apps/web/src/layouts/AdminLayout.test.tsx",
            "apps/web/src/features/assembly/assemblyRowExpansion.test.ts",
            "apps/web/src/generated/kiosk-sop/inspection-drawing/manifest.json",
        ):
            with self.subTest(path=path):
                result = self.classify(Change("M", path))
                self.assertEqual(self.selected(result), web_only)

    def test_hermes_search_is_an_api_image_input_not_an_unknown_path(self) -> None:
        for path in (
            "scripts/hermes-search/retrieval/rank.mjs",
            "scripts/hermes-search/hermes-answer-extract.mjs",
            "scripts/hermes-search/package-lock.json",
        ):
            with self.subTest(path=path):
                result = self.classify(Change("M", path))
                self.assertEqual(
                    self.selected(result), {"repo_policy", "api", "docker_security"}
                )
                self.assertFalse(result["fullSuite"])
                self.assertEqual(result["failClosedReasons"], [])
                self.assertTrue(result["codeql"])
                self.assertTrue(result["dockerApi"])
                self.assertFalse(result["dockerWeb"])
                self.assertTrue(result["releasePair"])
                self.assertTrue(result["runtimeRehearsal"])
                self.assertEqual(result["pi4AgentMatrix"], [])

    def test_part_measurement_is_an_api_image_input_with_client_tests(self) -> None:
        for path in (
            "scripts/part-measurement/drawing-local-rapidocr-worker.py",
            "scripts/part-measurement/baseline_placement/pipeline.py",
            "scripts/part-measurement/tests/fixtures/drawing-baseline/manifest.json",
        ):
            with self.subTest(path=path):
                result = self.classify(Change("M", path))
                self.assertEqual(
                    self.selected(result),
                    {"repo_policy", "api", "client", "docker_security"},
                )
                self.assertFalse(result["fullSuite"])
                self.assertEqual(result["failClosedReasons"], [])
                self.assertTrue(result["dockerApi"])
                self.assertFalse(result["dockerWeb"])
                self.assertTrue(result["releasePair"])

    def test_kiosk_operation_guide_is_an_api_image_input_not_docs_only(self) -> None:
        # Dockerfile.api copies docs/kiosk-operation-guide and Hermes reads it at
        # run time, so a guide-only change must not be treated as image-free.
        for path in (
            "docs/kiosk-operation-guide/README.md",
            "docs/kiosk-operation-guide/pages/rigging.md",
        ):
            with self.subTest(path=path):
                result = self.classify(Change("M", path))
                self.assertEqual(
                    self.selected(result), {"repo_policy", "api", "docker_security"}
                )
                self.assertFalse(result["fullSuite"])
                self.assertEqual(result["failClosedReasons"], [])
                self.assertTrue(result["dockerApi"])
                self.assertFalse(result["dockerWeb"])
                self.assertTrue(result["releasePair"])
                self.assertTrue(result["runtimeRehearsal"])

    def test_weekly_os_update_paths_select_deploy_contract_without_app_images(self) -> None:
        for path in (
            "scripts/os-security-update/raspi-os-security-update.py",
            "scripts/deploy/tests/test_os_security_update.py",
            "scripts/deploy/tests/test_os_security_update_units.py",
            "infrastructure/ansible/tasks/os-security-update.yml",
            "infrastructure/ansible/tasks/os-security-update-release-start.yml",
            "infrastructure/ansible/tasks/os-security-update-release-end.yml",
            "infrastructure/ansible/templates/raspi-os-security-update.conf.j2",
            "infrastructure/ansible/templates/raspi-os-security-update.service.j2",
            "infrastructure/ansible/templates/raspi-os-security-update.timer.j2",
            "infrastructure/ansible/templates/raspi-os-security-update.logrotate.j2",
            "infrastructure/ansible/templates/raspi-disable-periodic-upgrades.conf.j2",
            "infrastructure/ansible/group_vars/kiosk.yml",
            "infrastructure/ansible/group_vars/signage.yml",
        ):
            with self.subTest(path=path):
                result = self.classify(Change("A", path))
                self.assertEqual(self.selected(result), {"repo_policy", "deploy_contract"})
                self.assertEqual(result["failClosedReasons"], [])
                self.assertFalse(result["fullSuite"])
                self.assertFalse(result["releasePair"])
                self.assertFalse(result["runtimeRehearsal"])

    def test_deploy_client_docker_and_e2e_paths(self) -> None:
        deploy = self.classify(
            Change("M", "scripts/deploy/standard-ansible-release.py")
        )
        self.assertEqual(self.selected(deploy), {"repo_policy", "deploy_contract"})

        deploy_test = self.classify(
            Change("M", "scripts/deploy/tests/test_ansible_standard_release.py")
        )
        self.assertEqual(
            self.selected(deploy_test), {"repo_policy", "deploy_contract"}
        )
        self.assertFalse(deploy_test["releasePair"])
        self.assertFalse(deploy_test["runtimeRehearsal"])

        for path in ('scripts/deploy/kiosk_release_notice.py',
                     'scripts/deploy/tests/test_kiosk_release_notice.py'):
            notice = self.classify(Change('A', path))
            self.assertEqual(self.selected(notice), {'repo_policy', 'deploy_contract'})
            self.assertEqual(notice['failClosedReasons'], [])

        client = self.classify(Change("M", "clients/nfc-agent/nfc_agent/main.py"))
        self.assertEqual(self.selected(client), {"repo_policy", "client"})

        docker = self.classify(Change("M", "infrastructure/docker/Dockerfile.api"))
        self.assertEqual(
            self.selected(docker),
            {"repo_policy", "db_infra", "docker_security"},
        )
        self.assertTrue(docker["dockerApi"])
        self.assertFalse(docker["dockerWeb"])
        self.assertTrue(docker["releasePair"])

        e2e = self.classify(Change("M", "e2e/kiosk.spec.ts"))
        self.assertEqual(self.selected(e2e), {"repo_policy", "e2e"})
        self.assertTrue(e2e["codeql"])

    def test_google_drive_dr_paths_select_pi5_deploy_contracts_only(self) -> None:
        paths = (
            "scripts/google_drive_dr/runner.py",
            "scripts/google_drive_dr/tests/test_runner.py",
            "infrastructure/ansible/playbooks/deploy-google-drive-disaster-recovery.yml",
            "infrastructure/ansible/templates/raspi-google-drive-dr.env.j2",
            "infrastructure/ansible/templates/raspi-google-drive-dr.service.j2",
            "infrastructure/ansible/templates/raspi-google-drive-dr.timer.j2",
            "scripts/pi4_sd_backup/runner.py",
            "infrastructure/ansible/playbooks/deploy-pi4-sd-backup.yml",
            "infrastructure/ansible/templates/raspi-pi4-sd-backup.env.j2",
            "infrastructure/ansible/templates/raspi-pi4-sd-backup.service.j2",
            "infrastructure/ansible/templates/raspi-pi4-sd-backup-alert.service.j2",
            "infrastructure/ansible/templates/raspi-pi4-sd-backup.timer.j2",
        )

        for path in paths:
            with self.subTest(path=path):
                result = self.classify(Change("M", path))
                self.assertEqual(
                    self.selected(result),
                    {"repo_policy", "db_infra", "deploy_contract"},
                )
                self.assertFalse(result["fullSuite"])
                self.assertEqual(result["codeql"], path.endswith(".py"))
                self.assertFalse(result["dockerApi"])
                self.assertFalse(result["dockerWeb"])
                self.assertEqual(result["pi4AgentMatrix"], [])
                self.assertEqual(result["failClosedReasons"], [])

    def test_classifier_contract_uses_only_focused_policy_validation(self) -> None:
        result = self.classify(
            Change("M", "scripts/ci/classify_changes.py"),
            Change("M", "scripts/ci/deploy_impact_contract.py"),
            Change("M", "scripts/ci/tests/test_classify_changes.py"),
            Change("M", "scripts/ci/tests/test_deploy_impact_contract.py"),
        )

        self.assertEqual(self.selected(result), {"repo_policy"})
        self.assertFalse(result["fullSuite"])
        self.assertTrue(result["codeql"])
        self.assertTrue(result["releasePair"])
        self.assertFalse(result["runtimeRehearsal"])
        self.assertEqual(result["pi4AgentMatrix"], [])

    def test_git_lifecycle_paths_select_repo_policy_only(self) -> None:
        for path in (
            "scripts/git_lifecycle/__init__.py",
            "scripts/git_lifecycle/cli.py",
            "scripts/git_lifecycle/policy.py",
            "scripts/git_lifecycle/tests/test_policy.py",
        ):
            with self.subTest(path=path):
                result = self.classify(Change("M", path))
                self.assertEqual(self.selected(result), {"repo_policy"})
                self.assertFalse(result["fullSuite"])
                # CodeQL analyzes Python as well as JavaScript/TypeScript.
                self.assertTrue(result["codeql"])
                self.assertFalse(result["dockerApi"])
                self.assertFalse(result["dockerWeb"])
                self.assertFalse(result["releasePair"])
                self.assertFalse(result["runtimeRehearsal"])
                self.assertEqual(result["pi4AgentMatrix"], [])

    def test_verification_site_paths_select_repo_policy_only(self) -> None:
        for name in ("site.sh", "sanitize.sql", "browser.Dockerfile", "scenarios/lib.mjs"):
            with self.subTest(name=name):
                result = self.classify(Change("M", f"scripts/verification-site/{name}"))
                self.assertEqual(self.selected(result), {"repo_policy"})
                self.assertFalse(result["fullSuite"])
                self.assertFalse(result["dockerApi"])
                self.assertFalse(result["dockerWeb"])
                self.assertFalse(result["releasePair"])

    def test_release_gate_paths_select_repo_policy_only(self) -> None:
        for name in ("pi5/release_gate_entry.py", "pi5/read_image_sha.py", "pc/read_pi5_status.py", "pc/systemd/pi5-watch@.service"):
            with self.subTest(name=name):
                result = self.classify(Change("A", f"scripts/release-gate/{name}"))
                self.assertEqual(self.selected(result), {"repo_policy"})
                self.assertFalse(result["fullSuite"])
                self.assertFalse(result["dockerApi"])
                self.assertFalse(result["dockerWeb"])
                self.assertFalse(result["releasePair"])

    def test_dgx_local_llm_system_paths_select_repo_policy_only(self) -> None:
        for status, relative_path, codeql in (
            ("M", "control-server.py", True),
            ("A", "tests/test_control_server.py", True),
            ("M", "control-server.mjs", True),
            ("M", "example.js", True),
            ("M", "example.jsx", True),
            ("M", "example.cjs", True),
            ("M", "example.ts", True),
            ("M", "example.tsx", True),
            ("M", "example.mts", True),
            ("M", "example.cts", True),
            ("M", "README.md", False),
            ("M", "Dockerfile.embedding-eg2", False),
            ("M", "compose.yaml.example", False),
            ("M", "start-gateway-server.sh", False),
            ("M", "systemd/dgx-llm-control.service", False),
            ("M", "model-registry.examples/business_deepseek_v41_flash_1214_tp2/manifest.json", False),
        ):
            path = f"scripts/dgx-local-llm-system/{relative_path}"
            with self.subTest(status=status, path=path):
                result = self.classify(Change(status, path))
                self.assertEqual(self.selected(result), {"repo_policy"})
                self.assertFalse(result["fullSuite"])
                self.assertEqual(result["failClosedReasons"], [])
                self.assertEqual(result["codeql"], codeql)
                self.assertFalse(result["dockerApi"])
                self.assertFalse(result["dockerWeb"])
                self.assertFalse(result["releasePair"])
                self.assertFalse(result["runtimeRehearsal"])
                self.assertFalse(result["torqueComposition"])
                self.assertEqual(result["pi4AgentMatrix"], [])
                self.assertEqual(result["pi4AgentServices"], [])

    def test_pi4_agent_dockerfiles_select_client_image_contracts_only(self) -> None:
        expected = {
            "infrastructure/docker/Dockerfile.nfc-agent": "nfc-agent",
            "infrastructure/docker/Dockerfile.barcode-agent": "barcode-agent",
            "infrastructure/docker/Dockerfile.hand-agent": "hand-agent",
            "infrastructure/docker/Dockerfile.torque-agent": "torque-agent",
        }
        for path, service in expected.items():
            with self.subTest(path=path):
                result = self.classify(Change("M", path))
                self.assertEqual(
                    self.selected(result),
                    {"repo_policy", "client", "docker_security"},
                )
                self.assertFalse(result["dockerApi"])
                self.assertFalse(result["dockerWeb"])
                self.assertEqual(result["releasePair"], service == "torque-agent")
                self.assertEqual(self.pi4_services(result), {service})
                self.assertEqual(result["pi4AgentServices"], [service])
                self.assertEqual(len(result["pi4AgentMatrix"]), 1 if service == "hand-agent" else 2)

    def test_pi4_agent_source_and_non_image_client_paths_select_affected_services(self) -> None:
        expected = {
            "clients/nfc-agent/nfc_agent/main.py": "nfc-agent",
            "clients/barcode-agent/barcode_agent/main.py": "barcode-agent",
            "clients/hand-agent/hand_agent/main.py": "hand-agent",
            "clients/torque-agent/torque_agent/main.py": "torque-agent",
        }
        for path, service in expected.items():
            with self.subTest(path=path):
                result = self.classify(Change("M", path))
                self.assertEqual(self.pi4_services(result), {service})
                self.assertEqual(result["pi4AgentServices"], [service])
                self.assertEqual(
                    {item["platform"] for item in result["pi4AgentMatrix"]},
                    {"linux/arm64"} if service == "hand-agent" else {"linux/arm64", "linux/arm/v7"},
                )

        # Tests and docs of the status agent are not copied to a kiosk.
        status = self.classify(Change("M", "clients/status-agent/tests/test_status_agent.py"))
        self.assertTrue(status["categories"]["client"])
        self.assertEqual(status["pi4AgentMatrix"], [])

    def test_files_copied_to_pi4_kiosks_publish_a_deployable_release(self) -> None:
        """release_kiosk stages these only with an agent and a signed release set."""

        for path in (
            "infrastructure/ansible/templates/kiosk-launch.sh.j2",
            "infrastructure/ansible/templates/kiosk-browser.service.j2",
            "infrastructure/ansible/roles/kiosk/tasks/resolve-browser.yml",
            "infrastructure/ansible/roles/kiosk/tasks/package-integrity.yml",
            "infrastructure/ansible/roles/kiosk/tasks/clamav.yml",
            "infrastructure/ansible/roles/kiosk/tasks/usb-audio-input.yml",
            "infrastructure/ansible/roles/kiosk/files/50-kiosk-usb-audio-input.conf",
            "infrastructure/ansible/roles/kiosk/files/90-kiosk-deploy-user-no-alsa.conf",
            "infrastructure/ansible/roles/kiosk/tasks/usb-camera-power.yml",
            "infrastructure/ansible/roles/kiosk/files/90-kiosk-usb-camera-power.rules",
            "infrastructure/ansible/roles/kiosk/tasks/mozc-keymap.yml",
            "infrastructure/ansible/roles/kiosk/files/mozc-kiosk-keymap.tsv",
            "infrastructure/ansible/roles/kiosk/files/mozc-config1.db",
            "infrastructure/ansible/templates/clamav-scan.sh.j2",
            "infrastructure/ansible/templates/package-integrity-scan.sh.j2",
            "infrastructure/ansible/templates/logrotate-security.conf.j2",
            "infrastructure/ansible/roles/kiosk/templates/show-kiosk-panel.sh.j2",
            "infrastructure/ansible/roles/kiosk/defaults/main.yml",
            "infrastructure/ansible/inventory.yml",
            "infrastructure/ansible/group_vars/all.yml",
            "infrastructure/ansible/templates/status-agent.conf.j2",
            "infrastructure/ansible/templates/client-agent-enabled-services.j2",
            "infrastructure/ansible/templates/nfc-agent.env.j2",
            "infrastructure/ansible/roles/release_kiosk/tasks/prepare.yml",
            "infrastructure/ansible/roles/release_kiosk/templates/client-compose.yml.j2",
            "scripts/deploy/rolling_release/terminal_device_maintenance.py",
            "clients/status-agent/status-agent.py",
            "clients/status-agent/storage_health.py",
            "clients/status-agent/terminal_agent_health.py",
            "clients/status-agent/os_update_health.py",
            "clients/status-agent/status-agent.timer",
            "scripts/client/pi4-storage-maintenance.sh",
            # The catalog alone must reach every kiosk: all agents are rebuilt and released.
            "scripts/deploy/client-agent-catalog.json",
        ):
            with self.subTest(path=path):
                result = self.classify(Change("M", path))
                self.assertEqual(
                    result["pi4AgentServices"],
                    ["barcode-agent", "hand-agent", "nfc-agent", "torque-agent"],
                )
                self.assertTrue(result["releasePair"])
                self.assertFalse(result["fullSuite"])

        # The kiosk role and its Firefox profile are not part of a release.
        for path in (
            "infrastructure/ansible/roles/kiosk/templates/firefox-user.js.j2",
            "infrastructure/ansible/templates/signage-lite.tmpfiles.conf.j2",
            "apps/api/src/app.ts",
        ):
            with self.subTest(path=path):
                self.assertEqual(self.classify(Change("M", path))["pi4AgentServices"], [])

    def test_signage_artifact_inputs_select_only_the_focused_contract(self) -> None:
        for path in (
            "clients/status-agent/status-agent.py",
            "clients/status-agent/storage_health.py",
            "clients/status-agent/terminal_agent_health.py",
            "scripts/deploy/rolling_release/terminal_device_maintenance.py",
            "scripts/deploy/signage-release-artifact.py",
            "scripts/deploy/signage-distribution-artifact.py",
            "scripts/deploy/tests/test_signage_distribution_artifact.py",
            "scripts/deploy/rolling_release/signage_artifact_stage.py",
            "scripts/deploy/tests/test_signage_artifact_stage.py",
            "infrastructure/ansible/roles/signage/templates/signage-update.sh.j2",
            "infrastructure/ansible/roles/release_signage/tasks/prepare.yml",
            "infrastructure/docker/Dockerfile.signage-release",
        ):
            with self.subTest(path=path):
                result = self.classify(Change("M", path))
                self.assertTrue(result["categories"]["signage_artifact"])
                if path not in (
                    "scripts/deploy/rolling_release/terminal_device_maintenance.py",
                    "clients/status-agent/status-agent.py",
                    "clients/status-agent/storage_health.py",
                    "clients/status-agent/terminal_agent_health.py",
                ):
                    self.assertFalse(result["releasePair"])
                    self.assertFalse(result["dockerApi"])
                    self.assertFalse(result["dockerWeb"])

        release_control = self.classify(
            Change("M", "infrastructure/ansible/roles/release_signage/tasks/prepare.yml")
        )
        self.assertEqual(
            self.selected(release_control),
            {"repo_policy", "deploy_contract", "signage_artifact"},
        )
        self.assertFalse(release_control["runtimeRehearsal"])
        self.assertEqual(release_control["pi4AgentMatrix"], [])

        for path in (
            "clients/nfc-agent/nfc_agent/main.py",
            "infrastructure/ansible/roles/server/tasks/main.yml",
            "infrastructure/docker/Dockerfile.api",
            "apps/web/src/main.tsx",
        ):
            with self.subTest(path=path):
                result = self.classify(Change("M", path))
                self.assertFalse(result["categories"]["signage_artifact"])

    def test_signage_release_only_inputs_skip_unrelated_release_checks(self) -> None:
        for path in (
            "scripts/deploy/signage-runtime-proof.py",
            "scripts/deploy/tests/test_signage_runtime_proof.py",
            "scripts/deploy/tests/test-signage-deploy-maintenance.sh",
            "infrastructure/ansible/roles/signage/templates/signage-display.sh.j2",
        ):
            with self.subTest(path=path):
                result = self.classify(Change("M", path))
                self.assertEqual(
                    self.selected(result),
                    {"repo_policy", "deploy_contract", "signage_artifact"},
                )
                self.assertFalse(result["categories"]["db_infra"])
                self.assertFalse(result["dockerApi"])
                self.assertFalse(result["dockerWeb"])
                self.assertFalse(result["releasePair"])
                self.assertFalse(result["runtimeRehearsal"])
                self.assertEqual(result["pi4AgentMatrix"], [])

    def test_web_build_configuration_selects_only_web_image_contracts(self) -> None:
        for path in (
            "infrastructure/ansible/group_vars/server/web-build.yml",
            "infrastructure/ansible/templates/docker.env.j2",
            "infrastructure/ansible/templates/web.env.j2",
            "infrastructure/docker/Dockerfile.web",
            "infrastructure/docker/Caddyfile.production",
        ):
            with self.subTest(path=path):
                result = self.classify(Change("M", path))
                self.assertEqual(
                    self.selected(result),
                    {
                        "repo_policy",
                        "web",
                        "deploy_contract",
                        "docker_security",
                    },
                )
                self.assertFalse(result["codeql"])
                self.assertFalse(result["dockerApi"])
                self.assertTrue(result["dockerWeb"])
                self.assertTrue(result["releasePair"])
                self.assertEqual(
                    [item["image"] for item in result["dockerMatrix"]],
                    ["web"],
                )

    def test_general_inventory_and_dockerignore_remain_fail_closed(self) -> None:
        inventory = self.classify(
            Change("M", "infrastructure/ansible/inventory.yml")
        )
        self.assertEqual(
            self.selected(inventory),
            {"repo_policy", "db_infra", "deploy_contract"},
        )
        self.assertTrue(inventory["releasePair"])
        self.assertTrue(inventory["torqueComposition"])

        dockerignore = self.classify(Change("M", ".dockerignore"))
        self.assertTrue(dockerignore["fullSuite"])
        self.assertTrue(dockerignore["codeql"])
        self.assertTrue(dockerignore["dockerApi"])
        self.assertTrue(dockerignore["dockerWeb"])
        self.assertEqual(self.pi4_services(dockerignore), {
            "nfc-agent",
            "barcode-agent",
            "hand-agent",
            "torque-agent",
        })
        self.assertEqual(len(dockerignore["pi4AgentMatrix"]), 7)

    def test_workflow_unknown_delete_and_rename_fail_closed(self) -> None:
        cases = (
            Change("M", ".github/workflows/ci.yml"),
            Change("M", "new-top-level/tool.py"),
            Change("D", "docs/obsolete.md"),
            Change("R100", "apps/api/src/old.ts", "apps/api/src/new.ts"),
        )
        for change in cases:
            with self.subTest(change=change):
                result = self.classify(change)
                self.assertEqual(self.selected(result), set(CATEGORIES))
                self.assertTrue(result["fullSuite"])
                self.assertTrue(result["codeql"])
                self.assertTrue(result["dockerApi"])
                self.assertTrue(result["dockerWeb"])
                self.assertTrue(result["releasePair"])
                self.assertTrue(result["failClosedReasons"])
                self.assertEqual(len(result["pi4AgentMatrix"]), 7)

        local_contract = self.classify(
            Change("M", "scripts/ci/run-deploy-contracts-local.sh")
        )
        self.assertTrue(local_contract["fullSuite"])
        self.assertEqual(local_contract["pi4AgentMatrix"], [])

        for path in (
            "scripts/ci/wait_for_release_checks.py",
            "scripts/ci/tests/test_release_image_workflow.py",
        ):
            with self.subTest(path=path):
                non_build_contract = self.classify(Change("M", path))
                self.assertTrue(non_build_contract["fullSuite"])
                self.assertEqual(non_build_contract["pi4AgentMatrix"], [])

    def test_torque_release_workflow_has_a_focused_owned_contract(self) -> None:
        result = self.classify(
            Change("M", ".github/workflows/torque-release.yml")
        )

        self.assertEqual(
            self.selected(result), {"repo_policy", "deploy_contract"}
        )
        self.assertFalse(result["fullSuite"])
        self.assertFalse(result["codeql"])
        self.assertFalse(result["dockerApi"])
        self.assertFalse(result["dockerWeb"])
        self.assertFalse(result["releasePair"])
        self.assertFalse(result["runtimeRehearsal"])
        self.assertTrue(result["torqueComposition"])
        self.assertEqual(self.pi4_services(result), {"torque-agent"})

    def test_shared_ci_and_scan_policy_remain_all_agent_fail_closed(self) -> None:
        for path in (
            ".github/workflows/ci.yml",
            ".github/actions/setup-pnpm-monorepo/action.yml",
            ".trivyignore",
        ):
            with self.subTest(path=path):
                result = self.classify(Change("M", path))
                self.assertTrue(result["fullSuite"])
                self.assertEqual(
                    self.pi4_services(result),
                    {"nfc-agent", "barcode-agent", "torque-agent", "hand-agent"},
                )
                self.assertTrue(result["releasePair"])

    def test_name_status_parser_preserves_rename_source_and_destination(self) -> None:
        parsed = parse_name_status_z(
            b"M\0apps/api/src/main.ts\0R097\0old name.ts\0new name.ts\0"
        )
        self.assertEqual(
            parsed,
            [
                Change("M", "apps/api/src/main.ts"),
                Change("R097", "new name.ts", "old name.ts"),
            ],
        )

    def test_force_full_reason_handles_missing_diff_base(self) -> None:
        result = classify_changes([], force_full_reason="no stable diff base")
        self.assertEqual(self.selected(result), set(CATEGORIES))
        self.assertEqual(result["failClosedReasons"], ["no stable diff base"])

    def test_enforced_outputs_are_stable_lowercase_booleans(self) -> None:
        result = self.classify(Change("M", "apps/api/src/main.ts"))
        self.assertEqual(result["mode"], "enforced")
        self.assertEqual(
            render_github_output(result).splitlines(),
            [
                "repo_policy=true",
                "workspace_quality=true",
                "api=true",
                "web=false",
                "db_infra=false",
                "deploy_contract=false",
                "client=false",
                "e2e=false",
                "kiosk_sop=false",
                "docker_security=false",
                "signage_artifact=false",
                "android=false",
                "full_suite=false",
                "codeql=true",
                "docker_api=false",
                "docker_web=false",
                "release_pair=true",
                "runtime_rehearsal=true",
                "torque_composition=false",
                'docker_matrix=[{"dockerfile":"./infrastructure/docker/Dockerfile.api","image":"api","tag":"raspisys-api:ci"},{"dockerfile":"./infrastructure/docker/Dockerfile.web","image":"web","tag":"raspisys-web:ci"}]',
                "pi4_agent_matrix=[]",
                "pi4_agent_services=[]",
                'pi4_agent_publish_matrix=[{"dockerfile":"infrastructure/docker/Dockerfile.nfc-agent","platforms":"linux/arm64,linux/arm/v7","repository":"raspisys-nfc-agent","service":"nfc-agent"},{"dockerfile":"infrastructure/docker/Dockerfile.barcode-agent","platforms":"linux/arm64,linux/arm/v7","repository":"raspisys-barcode-agent","service":"barcode-agent"},{"dockerfile":"infrastructure/docker/Dockerfile.torque-agent","platforms":"linux/arm64,linux/arm/v7","repository":"raspisys-torque-agent","service":"torque-agent"},{"dockerfile":"infrastructure/docker/Dockerfile.hand-agent","platforms":"linux/arm64","repository":"raspisys-hand-agent","service":"hand-agent"}]',
            ],
        )
        markdown = render_markdown(result)
        self.assertIn("Change classification (enforced)", markdown)
        self.assertIn("Pi4 agent image contracts: **0**", markdown)
        self.assertNotIn("informational", markdown)

    def test_malformed_name_status_input_is_rejected(self) -> None:
        with self.assertRaisesRegex(ValueError, "missing path"):
            parse_name_status_z(b"M\0")

    def test_terminal_e2e_and_ordinary_docs_do_not_publish_release_pair(self) -> None:
        for path in (
            "clients/nfc-agent/nfc_agent/main.py",
            "e2e/kiosk.spec.ts",
            "docs/guides/deployment.md",
        ):
            with self.subTest(path=path):
                self.assertFalse(
                    self.classify(Change("M", path))["releasePair"]
                )

    def test_runtime_sources_publish_release_pair(self) -> None:
        for path in (
            "apps/web/src/generated/kiosk-sop/inspection-drawing/manual.html",
            "scripts/deploy/deploy-status-state.py",
            "scripts/part-measurement/drawing-local-rapidocr-worker.py",
            "scripts/part-measurement/drawing-baseline-placement-worker.py",
            "scripts/part-measurement/baseline_placement/pipeline.py",
            "scripts/part-measurement/baseline_placement/lines/segment.onnx",
        ):
            with self.subTest(path=path):
                self.assertTrue(
                    self.classify(Change("M", path))["releasePair"]
                )

        self.assertFalse(
            self.classify(Change("M", "docs/design-previews/kiosk-inspection-drawing-edit-existing-sop.html"))["releasePair"]
        )

    def test_runtime_rehearsal_follows_release_runtime_and_fails_closed(self) -> None:
        for path in (
            "apps/api/src/main.ts",
            "apps/web/src/main.tsx",
            "apps/api/prisma/migrations/20260804000000_audit/migration.sql",
            "infrastructure/docker/docker-compose.phase3.yml",
            "infrastructure/ansible/playbooks/server-config-release.yml",
            "scripts/deploy/standard-ansible-release.py",
            "scripts/server/deploy.sh",
        ):
            with self.subTest(path=path):
                self.assertTrue(
                    self.classify(Change("M", path))["runtimeRehearsal"]
                )
        self.assertFalse(
            self.classify(Change("M", "docs/guides/deployment.md"))[
                "runtimeRehearsal"
            ]
        )
        self.assertTrue(
            self.classify(Change("M", "unknown-runtime-surface/file"))[
                "runtimeRehearsal"
            ]
        )

    def test_torque_composition_is_bounded_to_cutover_contract_surfaces(self) -> None:
        for path in (
            ".github/workflows/torque-release.yml",
            "scripts/deploy/release_artifact_contract.py",
            "scripts/deploy/client-agent-catalog.json",
            "scripts/deploy/terminal_profile_registry.py",
            "scripts/deploy/standard-ansible-release.py",
            "infrastructure/ansible/roles/release_torque_cutover/tasks/finalize.yml",
            "apps/api/src/services/torque-wrenches/torque-wrench-usage-lease.coordinator.ts",
            "apps/web/src/features/torque-wrench-connection/useTorqueWrenchConnection.ts",
            "clients/torque-agent/torque_agent/connection_lease.py",
            "infrastructure/ansible/inventory.yml",
        ):
            with self.subTest(path=path):
                self.assertTrue(
                    self.classify(Change("M", path))["torqueComposition"]
                )

        for path in (
            "apps/api/src/routes/items.ts",
            "apps/web/src/pages/HomePage.tsx",
            ".github/workflows/codeql.yml",
            "docs/guides/deployment.md",
        ):
            with self.subTest(path=path):
                self.assertFalse(
                    self.classify(Change("M", path))["torqueComposition"]
                )

    def test_torque_agent_change_publishes_complete_v2_tuple(self) -> None:
        for path in (
            "clients/torque-agent/torque_agent/connection_lease.py",
            "infrastructure/docker/Dockerfile.torque-agent",
        ):
            with self.subTest(path=path):
                result = self.classify(Change("M", path))
                self.assertTrue(result["torqueComposition"])
                self.assertTrue(result["releasePair"])

        for path in (
            "clients/nfc-agent/nfc_agent/main.py",
            "infrastructure/docker/Dockerfile.barcode-agent",
        ):
            with self.subTest(path=path):
                result = self.classify(Change("M", path))
                self.assertFalse(result["torqueComposition"])
                self.assertFalse(result["releasePair"])

    def test_kiosk_sop_inputs_select_fail_closed_generation(self) -> None:
        for path in (
            "apps/web/src/pages/kiosk/KioskInspectionDrawingLibraryPage.tsx",
            "packages/kiosk-sop-core/src/render.ts",
            "scripts/kiosk-sop/generate.mjs",
            "infrastructure/docker/Dockerfile.kiosk-sop-generator",
            "e2e/inspection-drawing-sop-popup.spec.ts",
            "playwright.kiosk-sop.config.ts",
            "docs/design-previews/kiosk-inspection-drawing-edit-existing-sop.html",
        ):
            with self.subTest(path=path):
                self.assertIn("kiosk_sop", self.selected(self.classify(Change("M", path))))


if __name__ == "__main__":
    unittest.main()
