from __future__ import annotations

import unittest
from pathlib import Path

import yaml
from jinja2 import Environment

ROOT = Path(__file__).resolve().parents[3]
CLEANUP = ROOT / "infrastructure/ansible/roles/release_kiosk/tasks/cleanup.yml"


def _candidate_assert_passes(result: dict) -> bool:
    tasks = yaml.safe_load(CLEANUP.read_text(encoding="utf-8"))
    task = next(t for t in tasks if t["name"] == "Require every removable Pi4 candidate cleanup to succeed")
    env = Environment()
    return all(
        env.from_string("{{ " + condition + " }}").render(item=result) == "True"
        for condition in task["ansible.builtin.assert"]["that"]
    )


class ReleaseKioskCandidateCleanupTest(unittest.TestCase):
    def test_removed_or_already_missing_image_passes(self) -> None:
        self.assertTrue(_candidate_assert_passes({"rc": 0, "stderr": ""}))
        self.assertTrue(
            _candidate_assert_passes({"rc": 1, "stderr": "Error response from daemon: No such image: ghcr.io/x/raspisys-nfc-agent:abc"})
        )

    def test_other_removal_failures_still_fail(self) -> None:
        self.assertFalse(
            _candidate_assert_passes({"rc": 1, "stderr": "Error response from daemon: conflict: unable to remove repository reference"})
        )


if __name__ == "__main__":
    unittest.main()
