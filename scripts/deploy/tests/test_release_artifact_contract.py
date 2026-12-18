from __future__ import annotations

from scripts.deploy.release_artifact_contract import GHCR_NAMESPACE, SOURCE_REPOSITORY

import json
import io
import tempfile
import unittest
from contextlib import redirect_stdout
from dataclasses import asdict, replace
from pathlib import Path
from unittest.mock import patch

from scripts.deploy import release_artifact_contract
from scripts.deploy.release_artifact_contract import (
    TORQUE_ADOPTION,
    TORQUE_ADOPTION_PREDICATE_TYPE,
    TORQUE_PROTOCOL_SOURCE_CLOSURE,
    TORQUE_REHEARSAL_CONTRACTS,
    ReleaseArtifactError,
    ReleaseSet,
    canonical_release_set_json,
    main,
    parse_release_set,
    validate_torque_composition_reuse,
    validate_release_set,
)

REPOSITORY = SOURCE_REPOSITORY
SHA = "a" * 40
CONFIG_HASH = "b" * 64
WORKFLOW = ".github/workflows/ci.yml"
COMPOSITION_WORKFLOW = ".github/workflows/torque-release.yml"


def valid_release_set() -> dict[str, object]:
    return {
        "schemaVersion": 1,
        "source": {
            "repository": REPOSITORY,
            "sha": SHA,
            "ref": "refs/heads/main",
        },
        "configHash": CONFIG_HASH,
        "platform": {"os": "linux", "architecture": "arm64"},
        "images": {
            "api": {
                "repository": f"{GHCR_NAMESPACE}/raspisys-api",
                "digest": "sha256:" + "1" * 64,
            },
            "web": {
                "repository": f"{GHCR_NAMESPACE}/raspisys-web",
                "digest": "sha256:" + "2" * 64,
            },
        },
        "workflow": {"path": WORKFLOW, "runId": 1234, "runAttempt": 1},
        "agentServices": ["nfc-agent", "barcode-agent", "torque-agent", "hand-agent"],
    }


def valid_release_set_v2() -> dict[str, object]:
    document = valid_release_set()
    document["schemaVersion"] = 2
    document["agentServices"] = ["torque-agent"]
    images = document["images"]
    assert isinstance(images, dict)
    api = images["api"]
    web = images["web"]
    assert isinstance(api, dict) and isinstance(web, dict)
    torque_digest = TORQUE_ADOPTION.index_digest
    document["components"] = {
        "torqueAgent": {
            "repository": f"{GHCR_NAMESPACE}/raspisys-torque-agent",
            "indexDigest": torque_digest,
            "sourceSha": TORQUE_ADOPTION.source_sha,
            "platforms": [
                {
                    "os": "linux",
                    "architecture": "arm64",
                    "digest": TORQUE_ADOPTION.arm64_digest,
                },
                {
                    "os": "linux",
                    "architecture": "arm",
                    "variant": "v7",
                    "digest": TORQUE_ADOPTION.armv7_digest,
                },
            ],
            "adoption": {
                "predicateType": TORQUE_ADOPTION_PREDICATE_TYPE,
                "originalWorkflow": {
                    "path": TORQUE_ADOPTION.origin_workflow,
                    "runId": TORQUE_ADOPTION.origin_run_id,
                    "jobId": TORQUE_ADOPTION.origin_job_id,
                },
            },
        }
    }
    document["compositionWorkflow"] = {
        "path": COMPOSITION_WORKFLOW,
        "runId": 5678,
        "runAttempt": 2,
    }
    document["baseReleaseSet"] = {
        "digest": f"{GHCR_NAMESPACE}/raspisys-release-set@sha256:" + "9" * 64,
        "schemaVersion": 1,
        "sourceSha": SHA,
        "configHash": CONFIG_HASH,
        "workflow": {"path": WORKFLOW, "runId": 1234, "runAttempt": 1},
    }
    document["compatibility"] = {
        "torqueOwnership": {
            "protocol": {"name": "torque-ownership", "version": 1},
            "components": {
                "api": api["digest"],
                "web": web["digest"],
                "torqueAgent": torque_digest,
            },
            "sourceClosure": {
                "baselineSha": TORQUE_ADOPTION.source_sha,
                "releaseSha": SHA,
                "paths": list(TORQUE_PROTOCOL_SOURCE_CLOSURE),
                "unchanged": True,
            },
            "rehearsal": {
                "workflow": {
                    "path": COMPOSITION_WORKFLOW,
                    "runId": 5678,
                    "runAttempt": 2,
                },
                "job": "torque-release-compatibility",
                "result": "passed",
                "evidenceDigest": "sha256:" + "6" * 64,
                "contracts": list(TORQUE_REHEARSAL_CONTRACTS),
            },
        }
    }
    return document


class ReleaseArtifactContractTests(unittest.TestCase):
    def test_torque_adoption_outputs_cli_writes_all_fields(self) -> None:
        output = io.StringIO()
        with redirect_stdout(output):
            self.assertEqual(main(["torque-adoption-outputs"]), 0)
        lines = output.getvalue().splitlines(keepends=True)
        keys = {
            "source_sha",
            "index_digest",
            "arm64_digest",
            "armv7_digest",
            "origin_workflow",
            "origin_run_id",
            "origin_job_id",
        }
        self.assertEqual(len(lines), len(keys))
        for line in lines:
            self.assertRegex(line, r"^[a-z0-9_]+=[^=\r\n]+\n\Z")
        values = dict(line.rstrip("\n").split("=", 1) for line in lines)
        self.assertEqual(set(values), keys)
        self.assertEqual(
            values, {key: str(value) for key, value in asdict(TORQUE_ADOPTION).items()}
        )

    def test_torque_adoption_outputs_cli_rejects_malformed_fields(self) -> None:
        for key, value in (
            ("source_sha", TORQUE_ADOPTION.source_sha + "\n"),
            ("index_digest", "sha256:bad"),
            ("arm64_digest", "invalid"),
            ("armv7_digest", None),
            ("origin_workflow", "ci.yml"),
            ("origin_run_id", 0),
            ("origin_job_id", -1),
            ("origin_job_id", True),
            ("origin_job_id", str(TORQUE_ADOPTION.origin_job_id)),
        ):
            with self.subTest(key=key, value=value):
                adoption = replace(TORQUE_ADOPTION, **{key: value})
                output = io.StringIO()
                with (
                    patch.object(release_artifact_contract, "TORQUE_ADOPTION", adoption),
                    redirect_stdout(output),
                    self.assertRaisesRegex(ReleaseArtifactError, key),
                ):
                    main(["torque-adoption-outputs"])
                self.assertEqual(output.getvalue(), "")

    def test_round_trip_and_exact_policy(self) -> None:
        release_set = parse_release_set(json.dumps(valid_release_set()))
        validate_release_set(
            release_set, REPOSITORY, SHA, CONFIG_HASH, WORKFLOW
        )
        self.assertEqual(
            parse_release_set(canonical_release_set_json(release_set)), release_set
        )

    def test_agent_services_round_trip_supports_web_only_empty_set(self) -> None:
        document = valid_release_set()
        document["agentServices"] = []
        release_set = parse_release_set(json.dumps(document))
        self.assertEqual(release_set.agent_services, ())
        canonical = json.loads(canonical_release_set_json(release_set))
        self.assertEqual(canonical["agentServices"], [])

    def test_legacy_release_sets_default_to_their_schema_agent_services(self) -> None:
        legacy_v1 = valid_release_set()
        legacy_v1.pop("agentServices")
        self.assertEqual(
            parse_release_set(json.dumps(legacy_v1)).agent_services,
            ("nfc-agent", "barcode-agent", "torque-agent", "hand-agent"),
        )

        legacy_v2 = valid_release_set_v2()
        legacy_v2.pop("agentServices")
        self.assertEqual(
            parse_release_set(json.dumps(legacy_v2)).agent_services,
            ("torque-agent",),
        )

    def test_schema_v2_agent_services_is_torque_only(self) -> None:
        invalid = valid_release_set_v2()
        invalid["agentServices"] = []
        with self.assertRaisesRegex(ReleaseArtifactError, "schema-v2"):
            parse_release_set(json.dumps(invalid))

    def test_rejects_duplicate_unknown_and_partial_image_fields(self) -> None:
        duplicate = json.dumps(valid_release_set()).replace(
            '"schemaVersion": 1', '"schemaVersion": 1, "schemaVersion": 1'
        )
        with self.assertRaisesRegex(ReleaseArtifactError, "duplicate"):
            parse_release_set(duplicate)

        unknown = valid_release_set()
        unknown["token"] = "forbidden"
        with self.assertRaisesRegex(ReleaseArtifactError, "unknown"):
            parse_release_set(json.dumps(unknown))

        partial = valid_release_set()
        images = partial["images"]
        assert isinstance(images, dict)
        images.pop("web")
        with self.assertRaisesRegex(ReleaseArtifactError, "unknown"):
            parse_release_set(json.dumps(partial))

    def test_rejects_source_config_platform_and_workflow_drift(self) -> None:
        changes = (
            ("source", {"repository": REPOSITORY, "sha": "c" * 40, "ref": "refs/heads/main"}),
            ("configHash", "d" * 64),
            ("platform", {"os": "linux", "architecture": "amd64"}),
            ("workflow", {"path": ".github/workflows/other.yml", "runId": 1234, "runAttempt": 1}),
        )
        for key, value in changes:
            document = valid_release_set()
            document[key] = value
            if key in {"platform"}:
                with self.assertRaises(ReleaseArtifactError):
                    parse_release_set(json.dumps(document))
            else:
                release_set = parse_release_set(json.dumps(document))
                with self.assertRaises(ReleaseArtifactError):
                    validate_release_set(
                        release_set, REPOSITORY, SHA, CONFIG_HASH, WORKFLOW
                    )

    def test_rejects_mutable_tags_and_invalid_digests(self) -> None:
        document = valid_release_set()
        images = document["images"]
        assert isinstance(images, dict)
        api = images["api"]
        assert isinstance(api, dict)
        api["repository"] = f"{GHCR_NAMESPACE}/raspisys-api:latest"
        with self.assertRaisesRegex(ReleaseArtifactError, "malformed"):
            parse_release_set(json.dumps(document))

    def test_rejects_redirected_api_image_repository(self) -> None:
        document = valid_release_set()
        images = document["images"]
        assert isinstance(images, dict)
        api = images["api"]
        assert isinstance(api, dict)
        api["repository"] = f"{GHCR_NAMESPACE}/other-api"

        release_set = parse_release_set(json.dumps(document))
        with self.assertRaisesRegex(ReleaseArtifactError, "API image repository"):
            validate_release_set(
                release_set, REPOSITORY, SHA, CONFIG_HASH, WORKFLOW
            )

    def test_v2_round_trip_binds_the_exact_compatible_component_tuple(self) -> None:
        release_set = parse_release_set(json.dumps(valid_release_set_v2()))
        self.assertEqual(release_set.schema_version, 2)
        self.assertIsNotNone(release_set.torque_agent)
        self.assertIsNotNone(release_set.torque_compatibility)
        self.assertEqual(
            parse_release_set(canonical_release_set_json(release_set)), release_set
        )
        validate_release_set(release_set, REPOSITORY, SHA, CONFIG_HASH, WORKFLOW)

    def test_v2_separates_base_release_and_composition_workflow_identities(self) -> None:
        release_set = parse_release_set(json.dumps(valid_release_set_v2()))
        self.assertEqual(release_set.workflow.path, WORKFLOW)
        self.assertIsNotNone(release_set.base_release_set)
        assert release_set.base_release_set is not None
        self.assertEqual(
            release_set.base_release_set.digest,
            f"{GHCR_NAMESPACE}/raspisys-release-set@sha256:" + "9" * 64,
        )
        self.assertIsNotNone(release_set.composition_workflow)
        assert release_set.composition_workflow is not None
        self.assertEqual(release_set.composition_workflow.path, COMPOSITION_WORKFLOW)
        self.assertEqual(release_set.composition_workflow.run_id, 5678)
        self.assertEqual(release_set.composition_workflow.run_attempt, 2)

        wrong_composition = valid_release_set_v2()
        wrong_composition["compositionWorkflow"] = {
            "path": ".github/workflows/other.yml",
            "runId": 5678,
            "runAttempt": 2,
        }
        with self.assertRaisesRegex(ReleaseArtifactError, "compatibility"):
            parse_release_set(json.dumps(wrong_composition))

    def test_v2_requires_explicit_composition_workflow_identity(self) -> None:
        missing = valid_release_set_v2()
        missing.pop("compositionWorkflow")
        with self.assertRaisesRegex(ReleaseArtifactError, "unknown or missing"):
            parse_release_set(json.dumps(missing))

        missing_base = valid_release_set_v2()
        missing_base.pop("baseReleaseSet")
        with self.assertRaisesRegex(ReleaseArtifactError, "unknown or missing"):
            parse_release_set(json.dumps(missing_base))

    def test_create_cli_keeps_v1_optional_and_requires_composition_for_v2(self) -> None:
        common = [
            "create",
            "--repository",
            REPOSITORY,
            "--sha",
            SHA,
            "--config-hash",
            CONFIG_HASH,
            "--api-repository",
            f"{GHCR_NAMESPACE}/raspisys-api",
            "--api-digest",
            "sha256:" + "1" * 64,
            "--web-repository",
            f"{GHCR_NAMESPACE}/raspisys-web",
            "--web-digest",
            "sha256:" + "2" * 64,
            "--workflow",
            WORKFLOW,
            "--run-id",
            "1234",
            "--run-attempt",
            "1",
        ]
        output = io.StringIO()
        with redirect_stdout(output):
            main(common + ["--agent-services-json", "[]"])
        document = json.loads(output.getvalue())
        self.assertEqual(document["schemaVersion"], 1)
        self.assertEqual(document["agentServices"], [])

        torque_args = common + [
            "--composition-workflow",
            COMPOSITION_WORKFLOW,
            "--composition-run-id",
            "5678",
            "--composition-run-attempt",
            "2",
            "--base-release-digest",
            f"{GHCR_NAMESPACE}/raspisys-release-set@sha256:" + "9" * 64,
            "--torque-repository",
            f"{GHCR_NAMESPACE}/raspisys-torque-agent",
            "--torque-index-digest",
            TORQUE_ADOPTION.index_digest,
            "--torque-source-sha",
            TORQUE_ADOPTION.source_sha,
            "--torque-arm64-digest",
            TORQUE_ADOPTION.arm64_digest,
            "--torque-armv7-digest",
            TORQUE_ADOPTION.armv7_digest,
            "--torque-adoption-predicate-type",
            TORQUE_ADOPTION_PREDICATE_TYPE,
            "--torque-origin-workflow",
            TORQUE_ADOPTION.origin_workflow,
            "--torque-origin-run-id",
            str(TORQUE_ADOPTION.origin_run_id),
            "--torque-origin-job-id",
            str(TORQUE_ADOPTION.origin_job_id),
            "--torque-rehearsal-job",
            "torque-release-compatibility",
            "--torque-rehearsal-evidence-digest",
            "sha256:" + "6" * 64,
        ]
        output = io.StringIO()
        with redirect_stdout(output):
            main(torque_args)
        document = json.loads(output.getvalue())
        self.assertEqual(document["schemaVersion"], 2)
        self.assertEqual(
            document["workflow"]["path"], WORKFLOW
        )
        self.assertEqual(
            document["compositionWorkflow"]["path"], COMPOSITION_WORKFLOW
        )
        self.assertEqual(document["agentServices"], ["torque-agent"])

        torque_without_composition = [
            item
            for index, item in enumerate(torque_args)
            if not (
                torque_args.index("--composition-workflow") <= index
                < torque_args.index("--base-release-digest")
            )
        ]
        with self.assertRaisesRegex(ReleaseArtifactError, "composition identity"):
            main(torque_without_composition)

    def test_v2_reuse_allows_only_run_and_evidence_refresh(self) -> None:
        existing = parse_release_set(json.dumps(valid_release_set_v2()))
        candidate_document = valid_release_set_v2()
        candidate_document["compositionWorkflow"]["runId"] = 6789  # type: ignore[index]
        candidate_document["compositionWorkflow"]["runAttempt"] = 3  # type: ignore[index]
        candidate_document["compatibility"]["torqueOwnership"]["rehearsal"][  # type: ignore[index]
            "workflow"
        ]["runId"] = 6789
        candidate_document["compatibility"]["torqueOwnership"]["rehearsal"][  # type: ignore[index]
            "workflow"
        ]["runAttempt"] = 3
        candidate_document["compatibility"]["torqueOwnership"]["rehearsal"][  # type: ignore[index]
            "evidenceDigest"
        ] = "sha256:" + "7" * 64
        candidate = parse_release_set(json.dumps(candidate_document))
        validate_torque_composition_reuse(existing, candidate)

        changed = valid_release_set_v2()
        changed["images"]["api"]["digest"] = "sha256:" + "8" * 64  # type: ignore[index]
        with self.assertRaisesRegex(ReleaseArtifactError, "mismatched"):
            validate_torque_composition_reuse(
                existing, parse_release_set(json.dumps(changed))
            )

    def test_v2_reuse_rejects_any_single_differing_field(self) -> None:
        existing = parse_release_set(json.dumps(valid_release_set_v2()))
        assert existing.torque_compatibility is not None
        assert existing.torque_agent is not None
        assert existing.composition_workflow is not None
        assert existing.base_release_set is not None
        compat = existing.torque_compatibility
        rehearsal = compat.rehearsal

        def with_compat(**changes: object) -> ReleaseSet:
            return replace(existing, torque_compatibility=replace(compat, **changes))

        def with_rehearsal(**changes: object) -> ReleaseSet:
            return with_compat(rehearsal=replace(rehearsal, **changes))

        cases: dict[str, ReleaseSet] = {
            "source_repository": replace(existing, source_repository="other/repo"),
            "source_sha": replace(existing, source_sha="c" * 40),
            "source_ref": replace(existing, source_ref="refs/heads/other"),
            "config_hash": replace(existing, config_hash="d" * 64),
            "operating_system": replace(existing, operating_system="darwin"),
            "architecture": replace(existing, architecture="amd64"),
            "api": replace(
                existing, api=replace(existing.api, digest="sha256:" + "e" * 64)
            ),
            "web": replace(
                existing, web=replace(existing.web, digest="sha256:" + "e" * 64)
            ),
            "agent_services": replace(existing, agent_services=("nfc-agent",)),
            "workflow": replace(
                existing, workflow=replace(existing.workflow, path="other.yml")
            ),
            "base_release_set": replace(
                existing,
                base_release_set=replace(
                    existing.base_release_set, source_sha="c" * 40
                ),
            ),
            "torque_agent": replace(
                existing,
                torque_agent=replace(existing.torque_agent, source_sha="c" * 40),
            ),
            "composition_workflow_path": replace(
                existing,
                composition_workflow=replace(
                    existing.composition_workflow, path="other.yml"
                ),
            ),
            "composition_workflow_none": replace(existing, composition_workflow=None),
            "protocol_name": with_compat(protocol_name="other"),
            "protocol_version": with_compat(protocol_version=2),
            "api_digest": with_compat(api_digest="sha256:" + "e" * 64),
            "web_digest": with_compat(web_digest="sha256:" + "e" * 64),
            "torque_agent_digest": with_compat(
                torque_agent_digest="sha256:" + "e" * 64
            ),
            "baseline_sha": with_compat(baseline_sha="c" * 40),
            "release_sha": with_compat(release_sha="c" * 40),
            "source_closure": with_compat(source_closure=("other/path",)),
            "rehearsal_workflow_path": with_rehearsal(
                workflow=replace(rehearsal.workflow, path="other.yml")
            ),
            "rehearsal_job": with_rehearsal(job="other-job"),
            "rehearsal_result": with_rehearsal(result="failed"),
            "rehearsal_contracts": with_rehearsal(contracts=("other",)),
        }
        for name, candidate in cases.items():
            with self.subTest(name):
                with self.assertRaises(ReleaseArtifactError):
                    validate_torque_composition_reuse(existing, candidate)
                with self.assertRaises(ReleaseArtifactError):
                    validate_torque_composition_reuse(candidate, existing)

    def test_v2_reuse_rejects_missing_compatibility_on_either_side(self) -> None:
        existing = parse_release_set(json.dumps(valid_release_set_v2()))
        without = replace(existing, torque_compatibility=None)
        for left, right in ((existing, without), (without, existing)):
            with self.assertRaisesRegex(ReleaseArtifactError, "missing compatibility"):
                validate_torque_composition_reuse(left, right)

    def test_v2_reuse_cli_returns_the_existing_canonical_manifest(self) -> None:
        existing = valid_release_set_v2()
        candidate = valid_release_set_v2()
        candidate["compositionWorkflow"]["runId"] = 6789  # type: ignore[index]
        candidate["compatibility"]["torqueOwnership"]["rehearsal"][  # type: ignore[index]
            "workflow"
        ]["runId"] = 6789
        candidate["compatibility"]["torqueOwnership"]["rehearsal"][  # type: ignore[index]
            "evidenceDigest"
        ] = "sha256:" + "7" * 64
        with tempfile.TemporaryDirectory() as directory:
            existing_path = Path(directory) / "existing.json"
            candidate_path = Path(directory) / "candidate.json"
            existing_path.write_text(json.dumps(existing), encoding="utf-8")
            candidate_path.write_text(json.dumps(candidate), encoding="utf-8")
            output = io.StringIO()
            with redirect_stdout(output):
                self.assertEqual(
                    main(
                        [
                            "verify-torque-reuse",
                            "--existing",
                            str(existing_path),
                            "--candidate",
                            str(candidate_path),
                        ]
                    ),
                    0,
                )
        self.assertEqual(
            output.getvalue(),
            canonical_release_set_json(parse_release_set(json.dumps(existing))) + "\n",
        )

    def test_verify_identical_accepts_only_the_exact_same_document(self) -> None:
        existing = valid_release_set_v2()
        same_reordered = json.loads(json.dumps(existing))
        changed = valid_release_set_v2()
        changed["compositionWorkflow"]["runId"] = 6789  # type: ignore[index]
        with tempfile.TemporaryDirectory() as directory:
            existing_path = Path(directory) / "existing.json"
            existing_path.write_text(json.dumps(existing, sort_keys=True), encoding="utf-8")
            cases = {
                "same": (json.dumps(same_reordered, indent=2), 0),
                "changed": (json.dumps(changed), 1),
                "malformed": ("{not json", 1),
            }
            for name, (text, expected) in cases.items():
                with self.subTest(name):
                    candidate_path = Path(directory) / f"{name}.json"
                    candidate_path.write_text(text, encoding="utf-8")
                    self.assertEqual(
                        main(
                            [
                                "verify-identical",
                                "--existing",
                                str(existing_path),
                                "--candidate",
                                str(candidate_path),
                            ]
                        ),
                        expected,
                    )

    def test_v2_rejects_missing_armv7_and_tuple_substitution(self) -> None:
        missing = valid_release_set_v2()
        missing["components"]["torqueAgent"]["platforms"].pop()  # type: ignore[index]
        with self.assertRaisesRegex(ReleaseArtifactError, "component identity"):
            parse_release_set(json.dumps(missing))

        substituted = valid_release_set_v2()
        substituted["compatibility"]["torqueOwnership"]["components"]["torqueAgent"] = (  # type: ignore[index]
            "sha256:" + "9" * 64
        )
        with self.assertRaisesRegex(ReleaseArtifactError, "mismatched"):
            parse_release_set(json.dumps(substituted))

    def test_v2_rejects_wrong_protocol_and_provenance_predicate(self) -> None:
        protocol = valid_release_set_v2()
        protocol["compatibility"]["torqueOwnership"]["protocol"]["version"] = 2  # type: ignore[index]
        with self.assertRaisesRegex(ReleaseArtifactError, "compatibility"):
            parse_release_set(json.dumps(protocol))

        provenance = valid_release_set_v2()
        provenance["components"]["torqueAgent"]["adoption"]["predicateType"] = (  # type: ignore[index]
            "https://slsa.dev/provenance/v1"
        )
        with self.assertRaisesRegex(ReleaseArtifactError, "adoption"):
            parse_release_set(json.dumps(provenance))

    def test_v2_rejects_unproved_source_closure_and_rehearsal_result(self) -> None:
        closure = valid_release_set_v2()
        closure["compatibility"]["torqueOwnership"]["sourceClosure"]["paths"].pop()  # type: ignore[index]
        with self.assertRaisesRegex(ReleaseArtifactError, "compatibility"):
            parse_release_set(json.dumps(closure))

        failed = valid_release_set_v2()
        failed["compatibility"]["torqueOwnership"]["rehearsal"]["result"] = "failed"  # type: ignore[index]
        with self.assertRaisesRegex(ReleaseArtifactError, "compatibility"):
            parse_release_set(json.dumps(failed))

        missing_contract = valid_release_set_v2()
        missing_contract["compatibility"]["torqueOwnership"]["rehearsal"][  # type: ignore[index]
            "contracts"
        ].pop()
        with self.assertRaisesRegex(ReleaseArtifactError, "compatibility"):
            parse_release_set(json.dumps(missing_contract))


if __name__ == "__main__":
    unittest.main()
