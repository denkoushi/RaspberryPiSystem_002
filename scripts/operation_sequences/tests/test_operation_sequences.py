from __future__ import annotations

import contextlib
import io
import subprocess
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

from scripts.operation_sequences import cli, ledger

NOW = datetime(2027, 1, 1, 20, 15, tzinfo=timezone(timedelta(hours=9)))
LONG = [["完了", [5]], ["並べ替え", [0, 1, 0]], ["圏外", []]]


def failure(steps, rule="決まりF[見えていた並びが残る]"):
    return {"rule": rule, "message": f"{rule}: {len(steps)}", "steps": steps}


def random_record(sha, runs, at=NOW, reason=None):
    return {"kind": "random", "sha": sha, "runs": runs, "time": at.isoformat(), "reason": reason}


class LedgerTest(unittest.TestCase):
    def setUp(self):
        self.issues: list[dict] = []
        ledger.record_failure(self.issues, failure(LONG), 11, "a" * 40, "t1")

    def test_same_rule_with_included_kinds_is_merged_into_the_shorter_one(self):
        ledger.record_failure(self.issues, failure(LONG[:2]), 22, "b" * 40, "t2")
        (issue,) = self.issues
        self.assertEqual((issue["count"], issue["seed"], issue["kinds"]), (2, 22, ["並べ替え", "完了"]))
        self.assertEqual((issue["steps"], issue["firstSha"], issue["lastSha"]), (LONG[:2], "a" * 40, "b" * 40))
        ledger.record_failure(self.issues, failure(LONG), 33, "b" * 40, "t3")
        self.assertEqual((issue["count"], issue["seed"], len(issue["steps"])), (3, 22, 2))

    def test_other_rule_or_unrelated_kinds_make_new_ids_and_lowest_id_wins(self):
        ledger.record_failure(self.issues, failure(LONG, "決まりA[消えない]"), 2, "a" * 40, "t")
        ledger.record_failure(self.issues, failure([["着", [1]]]), 3, "a" * 40, "t")
        self.assertEqual([issue["id"] for issue in self.issues], ["OPS-1", "OPS-2", "OPS-3"])
        ledger.record_failure(self.issues, failure(LONG + [["着", [1]]]), 4, "a" * 40, "t")
        self.assertEqual([issue["count"] for issue in self.issues], [2, 1, 1])

    def test_replay_resolves_only_on_another_sha_and_failure_reopens(self):
        issue = self.issues[0]
        ledger.record_replay(self.issues, {"id": "OPS-1", "ok": True}, "a" * 40, "t2")
        self.assertEqual((issue["state"], issue["flaky"]), ("open", 1))
        ledger.record_replay(self.issues, {"id": "OPS-1", "ok": True}, "b" * 40, "t3")
        self.assertEqual((issue["state"], issue["resolvedSha"]), ("resolved", "b" * 40))
        ledger.record_replay(self.issues, {"id": "OPS-1", "ok": False}, "c" * 40, "t4")
        self.assertEqual((issue["state"], issue["reopened"], issue["resolvedSha"]), ("open", 1, None))
        ledger.record_replay(self.issues, {"id": "OPS-1", "ok": True}, "d" * 40, "t5")
        ledger.record_failure(self.issues, failure(LONG), 5, "e" * 40, "t6")
        self.assertEqual((issue["state"], issue["reopened"]), ("open", 2))

    def test_resolved_issue_failing_again_takes_the_new_steps_even_if_longer(self):
        issue = self.issues[0]
        ledger.record_failure(self.issues, failure(LONG[:1]), 22, "a" * 40, "t2")
        ledger.record_replay(self.issues, {"id": "OPS-1", "ok": True}, "b" * 40, "t3")
        ledger.record_failure(self.issues, failure(LONG), 33, "b" * 40, "t4")
        self.assertEqual((issue["state"], issue["steps"], issue["seed"]), ("open", LONG, 33))
        self.assertEqual((issue["message"], issue["kinds"]), (failure(LONG)["message"], ["並べ替え", "圏外", "完了"]))

    def test_parse_results_ignores_other_and_broken_lines(self):
        output = 'x\n stdout OPSEQ_RESULT {"type":"replay","id":"OPS-1","ok":true}\nOPSEQ_RESULT {broken\nOPSEQ_RESULT []\n'
        self.assertEqual(ledger.parse_results(output), [{"type": "replay", "id": "OPS-1", "ok": True}])


class ScheduleAndSummaryTest(unittest.TestCase):
    def test_chunk_until_target_then_once_an_hour(self):
        records = [random_record("s", 30)]
        self.assertTrue(ledger.needs_chunk(records, "s", 40, NOW))
        self.assertFalse(ledger.needs_chunk(records, "s", 30, NOW + timedelta(minutes=59)))
        self.assertTrue(ledger.needs_chunk(records, "s", 30, NOW + timedelta(hours=1)))

    def test_replay_is_needed_until_it_completes_once_for_the_sha(self):
        partial = {"kind": "replay", "sha": "s", "missing": 1}
        self.assertFalse(ledger.needs_replay([], [], "s"))
        self.assertTrue(ledger.needs_replay([partial], [{}], "s"))
        self.assertFalse(ledger.needs_replay([partial, {**partial, "missing": 0}], [{}], "s"))
        self.assertFalse(ledger.needs_replay([random_record("s", 1)], [{}], "s"))

    def test_summary(self):
        sha = "215c1b970" + "0" * 31
        records = [random_record(sha, 4120), random_record("old", 5680, NOW - timedelta(hours=23)),
                   random_record("old", 999, NOW - timedelta(hours=25))]
        self.assertEqual(ledger.summary_line(records, [], sha, 4000, NOW),
                         "1/1 20:15 製番ボード: 合格。今の main(215c1b9)で 4,120通り、直近24時間 9,800通り。未解決 0件。")
        issues: list[dict] = []
        ledger.record_failure(issues, failure(LONG + [["着", [1]]]), 1, sha, "t")
        line = ledger.summary_line(records + [random_record(sha, 0, reason="時間切れ(15分)")], issues, sha, 5000, NOW)
        self.assertIn("不具合あり。流せなかった(時間切れ(15分))。点検中 4,120/5,000通り。", line)
        self.assertIn("未解決 1件: OPS-1「見えていた並びが残る」最短4手(完了→並べ替え→圏外→…)。", line)


class CheckTest(unittest.TestCase):
    """検査の列は呼ばず、結果の行だけを差し替えて、終了コードと長期の台帳が変わらないことを見る。"""

    def check(self, failure_in_random=None, reason=None, exit_code=0, error=None):
        with tempfile.TemporaryDirectory() as folder:
            state, repo = Path(folder, "state"), Path(folder, "repo")
            test = repo / "apps/api" / cli.AREAS["planning-board"][1]
            test.parent.mkdir(parents=True)
            test.write_text("PLANNING_BOARD_SEQUENCE_REPLAY OPSEQ_RESULT")
            state.mkdir()

            def fake(own, _repo, variables, kind, sha, options):
                rows = [] if reason else [
                    {"type": kind, "seed": int(v["SEED"]), "runs": 1, "saves": 0, "commands": {},
                     "failure": failure_in_random, "error": error} for v in variables]
                return rows, reason, own / "none.log", exit_code, 1

            def git(_repo, *args):
                return {"--show-toplevel": str(repo), "HEAD": "a" * 40}.get(args[-1], "")

            output = io.StringIO()
            with mock.patch.object(cli, "run_vitest", fake), mock.patch.object(cli, "git", git), \
                    mock.patch.object(cli, "keep_log"), contextlib.redirect_stdout(output):
                code = cli.main(["check", "--state-dir", str(state), "--source", str(repo), "--minutes", "1"])
            long_term = sorted(path.name for path in state.iterdir())
            self.assertEqual(long_term, ["check", "lock"])
            return code, output.getvalue()

    def test_exit_codes_without_touching_long_term_state(self):
        self.assertEqual(self.check()[0], 0)
        code, text = self.check(failure_in_random=failure(LONG))
        self.assertEqual(code, 1)
        self.assertIn("不合格", text)
        self.assertIn("今回の新しい物", text)
        self.assertEqual(self.check(reason="検査の列で流せない")[0], 2)

    def test_every_area_has_a_replayable_test(self):
        api = Path(__file__).resolve().parents[3] / "apps/api"
        for area, (_, test, _) in cli.AREAS.items():
            with self.subTest(area):
                self.assertTrue(cli.supports((api / test).read_text(encoding="utf-8"), area))

    def test_each_area_uses_its_own_variables(self):
        marker = "INSPECTION_DRAWING_SEQUENCE_REPLAY OPSEQ_RESULT"
        self.assertTrue(cli.supports(marker, "inspection-drawing"))
        self.assertFalse(cli.supports(marker, "planning-board"))
        with tempfile.TemporaryDirectory() as folder:
            state, repo = Path(folder, "state"), Path(folder, "repo")
            target = repo / "apps/api" / Path(cli.AREAS["inspection-drawing"][1]).parent
            target.mkdir(parents=True)
            state.mkdir()
            names = cli.write_wrappers(state, repo, [{"SEED": "7"}], "inspection-drawing")
            text = (repo / "apps/api" / names[0]).read_text(encoding="utf-8")
        self.assertIn('process.env.INSPECTION_DRAWING_SEQUENCE_SEED = "7";', text)
        self.assertIn("await import('./inspection-drawing-operation-sequences.integration.test.js');", text)

    def test_random_failing_outside_result_lines_is_rejected(self):
        code, text = self.check(exit_code=1)
        self.assertEqual(code, 1)
        self.assertIn("不合格", text)
        self.assertIn("check/logs/none.log", text)

    def test_errors_outside_the_rules_are_not_recorded_as_defects(self):
        issues: list[dict] = []
        ledger.record_failure(issues, failure(LONG), 1, "a" * 40, "t")
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder)
            result = ([{"type": "replay", "id": "OPS-1", "error": "接続が切れた"}], None, state / "x.log", 1, 1)
            with mock.patch.object(cli, "run_vitest", return_value=result), mock.patch.object(cli, "keep_log"):
                self.assertTrue(cli.replay(state, state, "b" * 40, issues, None))  # 1 件のエラーでは止めない
            record = cli.read_records(state)[0]
        self.assertEqual((issues[0]["state"], issues[0]["lastSha"], record["failed"]), ("open", "a" * 40, []))
        self.assertIn("接続が切れた", record["reason"])
        self.assertTrue(ledger.needs_replay([record], issues, "b" * 40))
        later = [record, random_record("b" * 40, 1)]  # 後の回が通っても合格と読ませない
        self.assertIn("決まり以外のエラーあり", ledger.summary_line(later, [], "b" * 40, 0, NOW))
        code, text = self.check(error="接続が切れた", exit_code=1)
        self.assertEqual(code, 2)
        self.assertIn("流せなかった(決まり以外のエラー: 接続が切れた)", text)

    def test_replay_without_results_stops(self):
        issues: list[dict] = []
        ledger.record_failure(issues, failure(LONG), 1, "a" * 40, "t")
        for reason in (None, "時間切れ(15分)"):  # 結果の行が欠ける、流せなかった理由が返る
            rows = [{"type": "replay", "id": "OPS-1", "ok": True}] if reason else []
            with self.subTest(reason=reason), tempfile.TemporaryDirectory() as folder:
                state = Path(folder)
                result = (rows, reason, state / "x.log", 1, 1)
                with mock.patch.object(cli, "run_vitest", return_value=result), mock.patch.object(cli, "keep_log"):
                    self.assertFalse(cli.replay(state, state, "b" * 40, issues, None))

    def test_replay_failing_outside_result_lines_is_recorded_and_goes_on(self):
        issues: list[dict] = []
        ledger.record_failure(issues, failure(LONG), 1, "a" * 40, "t")
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder)
            result = ([{"type": "replay", "id": "OPS-1", "ok": True}], None, state / "x.log", 1, 1)
            with mock.patch.object(cli, "run_vitest", return_value=result), mock.patch.object(cli, "keep_log"):
                self.assertTrue(cli.replay(state, state, "b" * 40, issues, None))  # かたまりへ進む
            records = cli.read_records(state)
        self.assertEqual((records[0]["ok"], records[0]["broken"]), (False, "x.log"))
        self.assertFalse(ledger.needs_replay(records, issues, "b" * 40))
        line = ledger.summary_line(records, issues, "b" * 40, 0, datetime.now(NOW.tzinfo))
        self.assertIn("不合格(試験が落ちた。logs/x.log)", line)
        self.assertNotIn(": 合格", line)


class PrepareRepoTest(unittest.TestCase):
    """手元の bare を origin に、部分 clone の作業フォルダから専用の写しを作る(ネットワーク不要)。"""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        self.origin, self.writer, self.source, self.state = (
            root / name for name in ("origin.git", "writer", "source", "state"))
        self.state.mkdir()
        self.git("init", "--quiet", "--bare", "--initial-branch=main", self.origin)
        self.git("-C", self.origin, "config", "uploadpack.allowFilter", "true")
        self.git("clone", "--quiet", self.origin, self.writer)
        self.push("one")
        self.latest = self.push("two")  # 同じファイルの古い版は、部分 clone の手元に無い
        self.git("clone", "--quiet", "--filter=blob:none", self.origin.as_uri(), self.source)

    def git(self, *args):
        command = ["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"]
        return subprocess.run([*command, *map(str, args)], check=True, capture_output=True, text=True).stdout.strip()

    def push(self, text):
        (self.writer / "file.txt").write_text(text)
        self.git("-C", self.writer, "add", "file.txt")
        self.git("-C", self.writer, "commit", "--quiet", "-m", text)
        self.git("-C", self.writer, "push", "--quiet", "origin", "HEAD:main")
        return self.git("-C", self.writer, "rev-parse", "HEAD")

    def test_clone_comes_from_origin_and_later_fetch_works(self):
        (self.state / "repo.tmp").mkdir()  # 途中で止まった回の残り
        (self.state / "repo.tmp" / "partial").write_text("x")
        repo = cli.prepare_repo(self.state, self.source)
        self.assertEqual(self.git("-C", repo, "remote", "get-url", "origin"), self.origin.as_uri())
        self.assertNotIn("promisor", (repo / ".git/config").read_text())
        self.assertEqual((repo / "file.txt").read_text(), "two")
        objects = self.git("-C", repo, "rev-list", "--objects", "--all", "--missing=print")
        self.assertEqual([line for line in objects.splitlines() if line.startswith("?")], [])
        self.assertFalse((self.state / "repo.tmp").exists())
        third = self.push("three")
        cli.prepare_repo(self.state, self.source)
        self.assertEqual(self.git("-C", repo, "rev-parse", "origin/main"), third)

    def test_failed_clone_leaves_no_repo_and_next_run_recovers(self):
        moved = self.origin.with_name("moved.git")
        self.origin.rename(moved)
        with self.assertRaises(cli.NotRun):
            cli.prepare_repo(self.state, self.source)
        self.assertFalse((self.state / "repo").exists())
        moved.rename(self.origin)
        self.assertEqual(self.git("-C", cli.prepare_repo(self.state, self.source), "rev-parse", "HEAD"), self.latest)


if __name__ == "__main__":
    unittest.main()
