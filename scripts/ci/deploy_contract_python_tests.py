#!/usr/bin/env python3
"""Run one part of the scripts/deploy/tests Python suite for deploy-contract."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TEST_DIR = ROOT / "scripts/deploy/tests"
NAMED_GROUPS = {
    "python-release": (
        "test_ansible_standard_release",
        "test_hermes_trial_settings_catalog",
    ),
    "python-pi4": (
        "test_pi4_agent_lifecycle_m2",
        "test_pi4_torque_removal_m3b",
    ),
}
# Everything not named above, so new test files run without being registered.
REST_PART = "python-rest"
PARTS = (*NAMED_GROUPS, REST_PART)


def modules_for(part: str) -> list[str]:
    if part in NAMED_GROUPS:
        return list(NAMED_GROUPS[part])
    if part != REST_PART:
        raise ValueError(f"unknown part: {part}")
    named = {module for group in NAMED_GROUPS.values() for module in group}
    return sorted(path.stem for path in TEST_DIR.glob("test_*.py") if path.stem not in named)


def main(argv: list[str]) -> int:
    if len(argv) != 1 or argv[0] not in PARTS:
        print(f"usage: deploy_contract_python_tests.py {{{'|'.join(PARTS)}}}", file=sys.stderr)
        return 2
    # Same import roots as `python3 -m unittest discover -s scripts/deploy/tests`.
    sys.path[0:1] = [str(TEST_DIR), str(ROOT)]
    suite = unittest.defaultTestLoader.loadTestsFromNames(modules_for(argv[0]))
    result = unittest.TextTestRunner(warnings=None if sys.warnoptions else "default").run(suite)
    return 0 if result.testsRun and result.wasSuccessful() else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
