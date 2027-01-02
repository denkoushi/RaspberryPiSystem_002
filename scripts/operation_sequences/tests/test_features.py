from __future__ import annotations

import copy
import re
import unittest

from scripts.operation_sequences import cli, features


class FeatureLedgerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data, cls.found = features.load(), features.actual()

    def test_real_repository_has_no_gap(self):
        self.assertEqual(features.problems(self.data, self.found, cli.AREAS), [])

    def test_area_without_a_feature_fails(self):
        areas = {**cli.AREAS, "new-area": ("新", "src/new.integration.test.ts", "NEW_")}
        self.assertEqual(features.problems(self.data, self.found, areas), ["どの機能にも無い area: new-area"])

    def test_paths_that_are_missing_or_shared_fail(self):
        data = copy.deepcopy(self.data)
        entry = next(f for f in data["features"] if f["area"] == "planning-board")
        entry["paths"] = ["apps/api/src/lib/prisma.ts", "apps/web/src/gone/"]
        lines = features.problems(data, self.found, cli.AREAS)
        self.assertEqual(lines[0], "実在しない paths: apps/web/src/gone/")
        self.assertEqual(len(lines), 2, lines)
        self.assertIn("専用でない paths: apps/api/src/lib/prisma.ts", lines[1])

    def test_files_read_by_the_running_api_are_not_skipped(self):
        dockerfile = (features.REPO / "infrastructure/docker/Dockerfile.api").read_text(encoding="utf-8")
        copied = re.findall(r"^COPY ((?:scripts|docs)/\S+) \./", dockerfile, re.M)
        self.assertTrue(copied)
        for path in copied:
            if "/hermes-search/package" not in path:
                self.assertTrue(path.startswith(features.RUNTIME) or f"{path}/".startswith(features.RUNTIME), path)

    def test_committed_markdown_is_up_to_date(self):
        markdown = features.REPO / "docs/guides/feature-check-status.md"
        self.assertEqual(markdown.read_text(encoding="utf-8"), features.render(self.data, markdown=True))

    def test_one_gap_or_one_unknown_item_fails(self):
        for key, label in features.KINDS:
            with self.subTest(key):
                found = copy.deepcopy(self.found)
                found[key].add("new-item")
                self.assertEqual(features.problems(self.data, found, cli.AREAS), [f"未割り当ての{label}: new-item"])
                data = copy.deepcopy(self.data)
                data["features"][0][key].append("gone-item")
                self.assertEqual(features.problems(data, self.found, cli.AREAS), [f"実在しない{label}: gone-item"])


if __name__ == "__main__":
    unittest.main()
