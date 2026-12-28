#!/usr/bin/env python3
from __future__ import annotations

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from classify_changes import parse_name_status_z  # noqa: E402
from collect_changed_files import DiffBaseError, collect_changed_files  # noqa: E402


class CollectChangedFilesTests(unittest.TestCase):
    def git(self, repo: Path, *args: str) -> str:
        return subprocess.run(
            ["git", *args],
            cwd=repo,
            check=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        ).stdout.strip()

    def commit_file(self, repo: Path, path: str, content: str, message: str) -> str:
        destination = repo / path
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_text(content, encoding="utf-8")
        self.git(repo, "add", path)
        self.git(repo, "commit", "-m", message)
        return self.git(repo, "rev-parse", "HEAD")

    def test_pull_request_uses_merge_base_when_base_branch_advances(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            repo = Path(directory)
            self.git(repo, "init", "-b", "main")
            self.git(repo, "config", "user.name", "CI Test")
            self.git(repo, "config", "user.email", "ci@example.invalid")
            root = self.commit_file(repo, "root.txt", "root\n", "root")

            self.git(repo, "switch", "-c", "feature")
            head = self.commit_file(repo, "feature.txt", "feature\n", "feature")

            self.git(repo, "switch", "main")
            base_tip = self.commit_file(repo, "base-only.txt", "base\n", "base drift")

            result = parse_name_status_z(
                collect_changed_files(repo, "pull_request", base_tip, head)
            )

        self.assertEqual(
            [(change.status, change.path) for change in result],
            [("A", "feature.txt")],
        )
        self.assertNotEqual(root, base_tip)

    def test_pull_request_that_took_main_in_reports_only_its_own_files(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            repo = Path(directory)
            self.git(repo, "init", "-b", "main")
            self.git(repo, "config", "user.name", "CI Test")
            self.git(repo, "config", "user.email", "ci@example.invalid")
            self.commit_file(repo, "root.txt", "root\n", "root")
            self.git(repo, "switch", "-c", "feature")
            self.commit_file(repo, "feature.txt", "feature\n", "feature")
            self.git(repo, "switch", "main")
            self.commit_file(repo, "taken-in.txt", "main\n", "main before the merge")
            self.git(repo, "switch", "feature")
            self.git(repo, "merge", "--no-edit", "main")
            head = self.git(repo, "rev-parse", "HEAD")
            self.git(repo, "switch", "main")
            self.commit_file(repo, "not-taken-in.txt", "main\n", "main after the merge")
            self.git(repo, "update-ref", "refs/remotes/origin/main", "main")

            result = parse_name_status_z(
                collect_changed_files(repo, "pull_request", "origin/main", head)
            )

        self.assertEqual(
            [(change.status, change.path) for change in result],
            [("A", "feature.txt")],
        )

    def test_push_uses_before_commit_as_diff_base(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            repo = Path(directory)
            self.git(repo, "init", "-b", "main")
            self.git(repo, "config", "user.name", "CI Test")
            self.git(repo, "config", "user.email", "ci@example.invalid")
            before = self.commit_file(repo, "root.txt", "root\n", "root")
            head = self.commit_file(repo, "pushed.txt", "push\n", "push")

            result = parse_name_status_z(
                collect_changed_files(repo, "push", before, head)
            )

        self.assertEqual([(change.status, change.path) for change in result], [("A", "pushed.txt")])

    def test_push_rejects_nonancestor_before_sha(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            repo = Path(directory)
            self.git(repo, "init", "-b", "main")
            self.git(repo, "config", "user.name", "CI Test")
            self.git(repo, "config", "user.email", "ci@example.invalid")
            root = self.commit_file(repo, "root.txt", "root\n", "root")
            self.git(repo, "switch", "-c", "other")
            unrelated = self.commit_file(repo, "other.txt", "other\n", "other")
            self.git(repo, "switch", "main")
            head = self.commit_file(repo, "main.txt", "main\n", "main")

            with self.assertRaisesRegex(DiffBaseError, "not an ancestor"):
                collect_changed_files(repo, "push", unrelated, head)

        self.assertNotEqual(root, unrelated)

    def test_all_zero_sha_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            repo = Path(directory)
            self.git(repo, "init", "-b", "main")
            self.git(repo, "config", "user.name", "CI Test")
            self.git(repo, "config", "user.email", "ci@example.invalid")
            head = self.commit_file(repo, "root.txt", "root\n", "root")

            with self.assertRaisesRegex(DiffBaseError, "all zeros"):
                collect_changed_files(repo, "push", "0" * 40, head)


if __name__ == "__main__":
    unittest.main()
