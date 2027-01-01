from __future__ import annotations

import copy
import unittest

from scripts.operation_sequences import cli, features


class FeatureLedgerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data, cls.found = features.load(), features.actual()

    def test_real_repository_has_no_gap(self):
        self.assertEqual(features.problems(self.data, self.found, cli.AREAS), [])

    def test_area_without_a_feature_fails(self):
        areas = [*cli.AREAS, "new-area"]
        self.assertEqual(features.problems(self.data, self.found, areas), ["どの機能にも無い area: new-area"])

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
