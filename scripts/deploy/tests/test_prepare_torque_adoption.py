from __future__ import annotations

import json
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import call, patch

from scripts.deploy import prepare_torque_adoption as mod

BLOCK = '''before = 1
TORQUE_ADOPTION = TorqueAdoption(
    source_sha="%s",
    index_digest="sha256:%s",
    arm64_digest="sha256:%s",
    armv7_digest="sha256:%s",
    origin_workflow=".github/workflows/ci.yml",
    origin_run_id=1,
    origin_job_id=2,
)
after = 2
'''
OLD = BLOCK % ("a" * 40, "1" * 64, "2" * 64, "3" * 64)
NEW_VALUES = {
    "source_sha": "b" * 40,
    "index_digest": "sha256:" + "4" * 64,
    "arm64_digest": "sha256:" + "5" * 64,
    "armv7_digest": "sha256:" + "6" * 64,
    "origin_run_id": 11,
    "origin_job_id": 22,
}


class PrepareTorqueAdoptionTest(unittest.TestCase):
    def test_rewrite_block_changes_only_six_values(self):
        new = mod.rewrite_block(OLD, NEW_VALUES)
        expected = (BLOCK % ("b" * 40, "4" * 64, "5" * 64, "6" * 64)).replace(
            "origin_run_id=1,", "origin_run_id=11,"
        ).replace("origin_job_id=2,", "origin_job_id=22,")
        self.assertEqual(new, expected)
        self.assertEqual(mod.adopted_sha(new), "b" * 40)

    def test_rewrite_block_fails_when_missing_or_duplicated(self):
        with self.assertRaises(mod.PrepareError):
            mod.rewrite_block("x = 1\n", NEW_VALUES)
        with self.assertRaises(mod.PrepareError):
            mod.rewrite_block(OLD + OLD, NEW_VALUES)

    def test_pick_platform_digests_ignores_unknown(self):
        manifests = [
            manifest(D1, "linux", "arm64"),
            manifest(D2, "linux", "arm", "v7"),
            manifest(D3, "unknown", "unknown"),
            manifest(D3, "linux", "arm64", "v8"),
        ]
        self.assertEqual(mod.pick_platform_digests(index(manifests)), (D1, D2))

    def test_pick_platform_digests_fails_when_platform_missing(self):
        with self.assertRaises(mod.PrepareError):
            mod.pick_platform_digests(index([manifest(D1, "linux", "arm64"), manifest(D3, "unknown", "unknown")]))

    def test_select_blocked_prs(self):
        prs = [pr(1), pr(2, conclusion="SUCCESS"), pr(3, cross=True), pr(4)]
        self.assertEqual(mod.select_blocked_prs(prs, lambda head: head == "h4"), [1])

    def test_select_job_states(self):
        name = mod.JOB_NAME
        with self.assertRaises(mod.PrepareError) as missing:
            mod.select_job([{"name": "other"}])
        self.assertEqual(missing.exception.code, 4)
        self.assertIn("not published", str(missing.exception))
        with self.assertRaises(mod.PrepareError) as running:
            mod.select_job([{"name": name, "status": "in_progress"}])
        self.assertEqual(running.exception.code, 4)
        with self.assertRaises(mod.PrepareError) as failed:
            mod.select_job([{"name": name, "status": "completed", "conclusion": "failure"}])
        self.assertEqual(failed.exception.code, 5)
        ok = {"name": name, "status": "completed", "conclusion": "success", "id": 7}
        self.assertIs(mod.select_job([ok]), ok)


class TorquePublicationTests(unittest.TestCase):
    pending = "b" * 40
    later = "c" * 40
    adoption = "d" * 40
    published = {"name": mod.JOB_NAME, "status": "completed", "conclusion": "success", "id": 22}

    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.contract = Path(directory) / "release_artifact_contract.py"
        self.contract.write_text(OLD)
        self.enterContext(patch.object(mod, "CONTRACT", self.contract))
        self.output = self.enterContext(redirect_stdout(StringIO()))
        self.errors = self.enterContext(redirect_stderr(StringIO()))
        self.later_tree = "pending tree"
        self.main_contract = OLD
        self.git = self.enterContext(patch.object(mod, "run", side_effect=self.git_output))
        self.gh = self.enterContext(patch.object(mod, "gh_json", side_effect=self.gh_output))
        self.jobs = self.enterContext(patch.object(mod, "gh_paginated_jobs"))
        self.jobs.side_effect = {1: [], 11: [self.published]}.__getitem__
        self.fetch_index = self.enterContext(patch.object(
            mod, "fetch_ghcr_index", return_value=(D3, index([
                manifest(D1, "linux", "arm64"), manifest(D2, "linux", "arm", "v7"),
            ])),
        ))

    def git_output(self, *args):
        return {
            ("git", "fetch", "origin", "main"): "",
            ("git", "log", "-1", "--first-parent", "--format=%H", "origin/main", "--", *mod.SOURCE_CLOSURE): self.pending,
            ("git", "show", f"origin/main:{mod.CONTRACT_PATH}"): self.main_contract,
            ("git", "ls-tree", "--full-tree", "a" * 40, "--", *mod.SOURCE_CLOSURE): "old tree",
            ("git", "ls-tree", "--full-tree", self.pending, "--", *mod.SOURCE_CLOSURE): "pending tree",
            ("git", "ls-tree", "--full-tree", self.later, "--", *mod.SOURCE_CLOSURE): self.later_tree,
            ("git", "rev-list", "--first-parent", "--reverse", f"{self.pending}..origin/main"): self.later,
            ("git", "rev-parse", "--verify", "--end-of-options", f"{self.later[:8]}^{{commit}}"): self.later,
            ("git", "branch", "--remotes", "--contains", self.later, "--list", "origin/main"): "  origin/main\n",
            ("git", "log", "-1", "--format=%H", f'-Ssource_sha="{self.later}"', "origin/main", "--", mod.CONTRACT_PATH): self.adoption,
        }[args]

    def gh_output(self, *args):
        if args[:2] == ("run", "list"):
            sha = args[args.index("--commit") + 1]
            self.assertEqual(args, (
                "run", "list", "--repo", mod.SLUG, "--workflow", "ci.yml", "--commit", sha,
                "--branch", "main", "--event", "push", "--json", "databaseId,status,conclusion",
            ))
            run_id = {self.pending: 1, self.later: 11}[sha]
            return [{"databaseId": run_id, "status": "completed", "conclusion": "success"}]
        self.assertEqual(args[:2], ("pr", "list"))
        if "--search" in args:
            self.assertEqual(args[args.index("--search") + 1], self.pending)
            return [{"number": 3484}]
        return [pr(1)]

    def test_write_adopts_later_publish_and_refreshes_blocked_prs_after_merge(self):
        self.assertEqual(mod.main(["status"]), 3)
        body = self.contract.with_name("pr.md")
        self.assertEqual(mod.main(["write", "--pr-body", str(body)]), 0)
        self.fetch_index.assert_called_once_with(self.later)
        self.jobs.assert_has_calls([call(1), call(11)])
        self.assertEqual(self.contract.read_text(), mod.rewrite_block(OLD, {
            "source_sha": self.later, "index_digest": D3, "arm64_digest": D1,
            "armv7_digest": D2, "origin_run_id": 11, "origin_job_id": 22,
        }))
        self.assertIn(f"#3484({self.pending[:8]})", body.read_text())
        self.assertIn(f"{self.later[:8]} の main の CI run 11 / job 22", body.read_text())

        self.main_contract = self.contract.read_text()
        self.gh.reset_mock()
        self.assertEqual(mod.main(["status"]), 0)
        self.assertEqual(mod.main(["write"]), 0)
        self.gh.assert_not_called()
        with patch.object(mod, "git_contains", return_value=False) as contains:
            self.assertEqual(mod.main(["update-blocked-prs", "--dry-run"]), 0)
        contains.assert_called_once_with(self.adoption, "h1")
        self.assertIn("PR #1 (dry-run)", self.output.getvalue())

    def test_pending_publish_takes_precedence(self):
        self.jobs.side_effect = None
        self.jobs.return_value = [self.published]
        self.assertEqual(mod.main(["write"]), 0)
        self.jobs.assert_called_once_with(1)
        self.fetch_index.assert_called_once_with(self.pending)
        self.assertEqual(mod.adopted_sha(self.contract.read_text()), self.pending)

    def test_failed_or_skipped_pending_job_allows_later_publish(self):
        for conclusion in ("failure", "skipped"):
            with self.subTest(conclusion=conclusion):
                self.jobs.side_effect = {
                    1: [{**self.published, "conclusion": conclusion}],
                    11: [self.published],
                }.__getitem__
                self.assertEqual(mod.select_publication(self.pending, None), (self.later, 11, self.published))

    def test_write_accepts_explicit_later_sha_with_same_tree(self):
        self.assertEqual(mod.main(["write", "--source-sha", self.later[:8]]), 0)
        self.jobs.assert_called_once_with(11)
        self.fetch_index.assert_called_once_with(self.later)
        self.assertEqual(mod.adopted_sha(self.contract.read_text()), self.later)

    def test_write_rejects_later_sha_with_different_tree(self):
        self.later_tree = "changed tree"
        self.assertEqual(mod.main(["write"]), 4)
        self.jobs.assert_called_once_with(1)
        self.assertEqual(mod.main(["write", "--source-sha", self.later[:8]]), 1)
        self.assertIn("same torque source", self.errors.getvalue())
        self.jobs.assert_called_once_with(1)
        self.fetch_index.assert_not_called()
        self.assertEqual(self.contract.read_text(), OLD)


D1, D2, D3 = ("sha256:" + c * 64 for c in "abc")


def index(manifests):
    return json.dumps({"manifests": manifests}).encode()


def manifest(digest, os_, arch, variant=None):
    platform = {"os": os_, "architecture": arch}
    if variant:
        platform["variant"] = variant
    return {"digest": digest, "platform": platform}


def pr(number, conclusion="FAILURE", cross=False, head="h"):
    return {
        "number": number,
        "headRefOid": head + str(number),
        "isCrossRepository": cross,
        "statusCheckRollup": [{"name": mod.CHECK_NAME, "conclusion": conclusion}],
    }


if __name__ == "__main__":
    unittest.main()
