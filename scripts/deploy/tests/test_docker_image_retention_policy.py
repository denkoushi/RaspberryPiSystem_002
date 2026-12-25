from __future__ import annotations

import hashlib
import re
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from scripts.deploy.release_artifact_contract import GHCR_NAMESPACE
from scripts.server import docker_image_retention as cli
from scripts.server import docker_image_retention_model as model
from scripts.server import docker_image_retention_policy as policy
from scripts.server import docker_image_retention_runtime as runtime


ROOT = Path(__file__).resolve().parents[3]
NOW = datetime(2026, 12, 26, 18, tzinfo=timezone.utc)
OLD = datetime(2026, 1, 1, tzinfo=timezone.utc)
CURRENT_SHA, PREVIOUS_SHA = "1" * 40, "2" * 40
API = f"{GHCR_NAMESPACE}/raspisys-api"
WEB = f"{GHCR_NAMESPACE}/raspisys-web"
CACHE = f"{GHCR_NAMESPACE}/raspisys-hermes-answer-cache"
HERMES = "nousresearch/hermes-agent"


def day(month: int, number: int) -> datetime:
    return datetime(2026, month, number, tzinfo=timezone.utc)


def image(name, *references, created=OLD, arrived=None, digests=()):
    image_id = "sha256:" + hashlib.sha256(name.encode()).hexdigest()
    return model.ImageRecord(image_id, created, 1, references, tuple(digests), {}, arrived)


def cache(number: int, sha: str | None = None, **values):
    sha = sha or f"{number + 100:040x}"
    return image(f"cache-{sha}", f"{CACHE}:{sha}", **values)


def hermes(version: str, created: datetime, arrived: datetime, *tags: str):
    references = (f"{HERMES}:{version}", *tags)
    return image(version, *references, created=created, arrived=arrived)


def release_state():
    """Return the parsed state and the four images it records."""

    images, document = [], {"schemaVersion": 1}
    for generation, sha in (("current", CURRENT_SHA), ("previous", PREVIOUS_SHA)):
        document[generation] = {}
        for service, repository in (("api", API), ("web", WEB)):
            record = image(f"{generation}-{service}", f"{repository}:{sha}")
            images.append(record)
            document[generation][service] = {
                "reference": f"{repository}:{sha}@{record.image_id}",
                "imageId": record.image_id,
                "releaseSha": sha,
            }
    return model.parse_retention_state(document), images


def select(extra, *, used=(), now=NOW):
    """Classify ``extra`` images and return (candidates, reason by image ID)."""

    state, _ = release_state()
    used_ids = frozenset(item.image_id for item in used)
    snapshot = policy.DockerSnapshot(tuple(extra), used_ids, used_ids)
    candidates, excluded = policy._candidate_images(snapshot, state, now=now)
    return (
        {item.image_id for item in candidates},
        {image_id: reason for reason, ids in excluded.items() for image_id in ids},
    )


def plan_for(extra):
    state, recorded = release_state()
    running = frozenset(item.image_id for item in recorded[:2])
    snapshot = policy.DockerSnapshot((*recorded, *extra), running, running)
    return policy.build_plan(snapshot, state, state_path="/state", state_sha256="0" * 64, now=NOW)


class DockerImageRetentionPolicyTests(unittest.TestCase):
    def test_answer_cache_keeps_current_and_previous_release(self) -> None:
        current = cache(0, CURRENT_SHA)
        previous = cache(0, PREVIOUS_SHA)  # tag only, no digest
        stale = cache(1)
        candidates, reasons = select([current, previous, stale])
        self.assertEqual(candidates, {stale.image_id})
        self.assertEqual(reasons[current.image_id], "retainedAnswerCacheRevision")
        self.assertEqual(reasons[previous.image_id], "retainedAnswerCacheRevision")

    def test_hermes_keeps_the_used_and_the_previous_version(self) -> None:
        used = hermes("v1.0.7", day(12, 18), day(12, 25))
        previous = hermes("v1.0.3", day(12, 12), day(12, 18))
        older = hermes("v0.22.5", day(10, 23), day(12, 14))
        oldest = hermes("latest", day(9, 5), day(10, 31))
        candidates, reasons = select([used, previous, older, oldest], used=[used])
        self.assertEqual(candidates, {older.image_id, oldest.image_id})
        self.assertEqual(reasons[used.image_id], "containerReferenced")
        self.assertEqual(reasons[previous.image_id], "retainedHermesVersion")

    def test_hermes_previous_version_is_the_last_pulled_older_one(self) -> None:
        first = hermes("a", day(9, 1), day(11, 1))
        briefly_used = hermes("b", day(10, 1), day(10, 2))
        used = hermes("c", day(11, 2), day(11, 3))
        candidates, _ = select([first, briefly_used, used], used=[used])
        self.assertEqual(candidates, {briefly_used.image_id})

    def test_hermes_keeps_newer_versions_after_a_rollback(self) -> None:
        oldest = hermes("a", day(9, 1), day(9, 2))
        previous = hermes("b", day(10, 1), day(10, 2))
        used = hermes("c", day(11, 1), day(11, 2))
        failed = hermes("d", day(12, 1), day(12, 2))
        candidates, reasons = select([oldest, previous, used, failed], used=[used])
        self.assertEqual(candidates, {oldest.image_id})
        self.assertEqual(reasons[previous.image_id], "retainedHermesVersion")
        self.assertEqual(reasons[failed.image_id], "retainedHermesVersion")

    def test_hermes_keeps_the_replaced_version_after_a_failed_update(self) -> None:
        older = hermes("1.0.1", day(9, 1), day(9, 2))
        tag = model.HERMES_PREVIOUS_REFERENCE
        # Tagging at the successful deploy moves LastTagTime past the failed pull.
        replaced = hermes("1.0.3", day(10, 1), day(12, 2), tag)
        failed = hermes("1.0.5", day(11, 1), day(11, 2))
        used = hermes("1.0.7", day(12, 1), day(12, 2))
        candidates, reasons = select([older, replaced, failed, used], used=[used])
        self.assertEqual(candidates, {older.image_id, failed.image_id})
        self.assertEqual(reasons[replaced.image_id], "retainedHermesVersion")

    def test_hermes_tagged_version_is_kept_after_an_older_one_is_pulled(self) -> None:
        repulled = hermes("a", day(9, 1), day(12, 3))
        other = hermes("b", day(9, 15), day(9, 16))
        replaced = hermes("c", day(10, 1), day(10, 2), model.HERMES_PREVIOUS_REFERENCE)
        another = hermes("d", day(11, 1), day(11, 2))
        used = hermes("e", day(12, 1), day(12, 2))
        candidates, reasons = select(
            [repulled, other, replaced, another, used], used=[used]
        )
        self.assertEqual(candidates, {other.image_id, another.image_id})
        self.assertEqual(reasons[repulled.image_id], "retainedHermesVersion")
        self.assertEqual(reasons[replaced.image_id], "retainedHermesVersion")

    def test_hermes_without_a_container_is_never_removed(self) -> None:
        versions = [hermes(str(month), day(month, 1), day(month, 2)) for month in (8, 9, 10)]
        candidates, reasons = select(versions)
        self.assertEqual(candidates, set())
        self.assertEqual(set(reasons.values()), {"retainedHermesVersion"})

    def test_answer_cache_repository_is_the_one_a_deploy_pulls(self) -> None:
        # Not a shared constant: main rebuilds the images of every terminal
        # whenever standard-ansible-release.py changes.
        deploy = (ROOT / "scripts/deploy/standard-ansible-release.py").read_text(
            encoding="utf-8"
        )
        (name,) = re.findall(r"\{GHCR_NAMESPACE\}/([\w-]+-answer-cache):", deploy)
        self.assertIn(f"{GHCR_NAMESPACE}/{name}", model.ANSWER_CACHE_REPOSITORIES)

    def test_other_repositories_are_not_allowlisted(self) -> None:
        names = (
            "node",
            "pgvector/pgvector",
            f"{GHCR_NAMESPACE}/raspisys-pi3-signage",
            f"{GHCR_NAMESPACE}/raspisys-torque-agent",
            f"{HERMES}-extra",
            f"example.com/{HERMES}",
            "ghcr.io/other/raspisys-hermes-answer-cache",
        )
        others = [image(name, f"{name}:old") for name in names]
        others.append(image("mixed", f"{HERMES}:old", "node:old"))
        others.append(image("unnamed"))
        candidates, reasons = select(others)
        self.assertEqual(candidates, set())
        self.assertEqual(reasons, {item.image_id: "notAllowlisted" for item in others})

    def test_age_is_counted_from_the_later_of_created_and_last_tag(self) -> None:
        recent = NOW - timedelta(hours=23)
        pulled_api = image("pulled-api", f"{API}:old", arrived=recent)
        pulled_cache = cache(1, arrived=recent)
        untagged = image("untagged", f"{API}:other")
        candidates, reasons = select([pulled_api, pulled_cache, untagged])
        self.assertEqual(candidates, {untagged.image_id})
        self.assertEqual(reasons[pulled_api.image_id], "youngerThan24Hours")
        self.assertEqual(reasons[pulled_cache.image_id], "youngerThan24Hours")
        for value in (None, "0001-01-01T00:00:00Z"):
            parsed = model.parse_image_inspect(
                {
                    "id": untagged.image_id,
                    "created": "2026-01-01T00:00:00Z",
                    "lastTagTime": value,
                    "size": 1,
                    "repoTags": [],
                    "repoDigests": [],
                    "labels": None,
                }
            )
            self.assertIsNone(parsed.last_tag_time)

    def test_run_limit_keeps_the_plan_readable_and_converges(self) -> None:
        def realistic(repository, sha, name, **values):
            digest = "sha256:" + hashlib.sha256(name.encode()).hexdigest()
            return image(
                name, f"{repository}:{sha}", digests=[f"{repository}@{digest}"], **values
            )

        shas = [CURRENT_SHA, PREVIOUS_SHA] + [f"{number:040x}" for number in range(100, 1574)]
        # Arrival order is the reverse of the list, and unrelated to the ID order.
        caches = [
            realistic(CACHE, sha, f"cache-{sha}", arrived=day(11, 1) - timedelta(minutes=index))
            for index, sha in enumerate(shas)
        ]
        apis = [realistic(API, "old", f"api-{number}", arrived=day(12, 1)) for number in range(5)]
        plan = plan_for(caches + apis)
        candidates = set(plan["candidateIds"])
        self.assertEqual(len(candidates), 300)
        api_ids = {item.image_id for item in apis}
        oldest_caches = {item.image_id for item in caches[-295:]}
        self.assertEqual(candidates, api_ids | oldest_caches)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "plan.json"
            runtime.write_plan(path, plan)
            self.assertEqual(runtime.load_plan(path), plan)

        remaining = caches + apis
        for _ in range(10):
            removed = set(plan_for(remaining)["candidateIds"])
            if not removed:
                break
            remaining = [item for item in remaining if item.image_id not in removed]
        self.assertEqual(remaining, caches[:2])

    def test_plan_names_retained_and_candidate_images(self) -> None:
        kept, stale = cache(0, CURRENT_SHA), cache(1)
        plan = plan_for([kept, stale])
        self.assertIn(
            {
                "id": kept.image_id,
                "reason": "retainedAnswerCacheRevision",
                "references": list(kept.repo_tags),
            },
            plan["retained"],
        )
        self.assertEqual(
            cli._summary_for_plan(plan, mode="read")["candidates"],
            [{"id": stale.image_id, "references": list(stale.repo_tags)}],
        )
        tampered = dict(plan)
        tampered.pop("planSha256")
        tampered["retained"] = [dict(item) for item in plan["retained"]]
        tampered["retained"][0]["reason"] = "youngerThan24Hours"
        tampered["planSha256"] = model.sha256_json(tampered)
        with self.assertRaises(model.RetentionError) as raised:
            policy.validate_plan(tampered)
        self.assertEqual(raised.exception.reason, "invalid_plan")


if __name__ == "__main__":
    unittest.main()
