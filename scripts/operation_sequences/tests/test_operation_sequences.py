from __future__ import annotations

import contextlib
import fcntl
import io
import json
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


class RotationTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.state = Path(folder.name).resolve()
        # 機能を足しても期待が変わらないように、順番を見る機能は 4 つに固定する。
        first_four = dict(list(cli.AREAS.items())[:4])
        for patcher in (mock.patch.object(cli, "handle_stop_signals"),
                        mock.patch.dict(cli.AREAS, first_four, clear=True)):
            patcher.start()
            self.addCleanup(patcher.stop)

    def command(self, *argv):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            self.assertEqual(cli.main([*argv, "--state-dir", str(self.state)]), 0)
        return output.getvalue().splitlines()

    def rotate(self, times, idle=()):
        flowed = []

        def fake(own, options):
            if options.area in idle:
                return
            flowed.append(options.area)
            self.clock += 1
            with (own / "runs.jsonl").open("a", encoding="utf-8") as stream:
                stream.write(json.dumps({"time": (NOW + timedelta(seconds=self.clock)).isoformat()}) + "\n")

        with mock.patch.object(cli, "run", fake):
            for _ in range(times):
                self.command("run")
        return flowed

    clock = 0

    def test_one_area_per_run_in_turn(self):
        self.assertEqual(self.rotate(6), [*cli.AREAS, "planning-board", "inspection-drawing"])

    def test_areas_with_nothing_to_flow_or_locked_are_passed_over(self):
        idle = ("planning-board", "inspection-drawing")
        self.assertEqual(self.rotate(3, idle), ["self-inspection", "measurement-sheet", "self-inspection"])
        with (self.state / "measurement-sheet" / "lock").open("w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            self.assertEqual(self.rotate(1, idle), ["self-inspection"])

    def test_failing_replay_and_missing_test_do_not_stop_other_areas(self):
        (self.state / "issues.json").write_text(json.dumps([{"id": "OPS-1", "steps": [], "state": "open",
                                                             "rule": "r", "lastSha": "a"}]), encoding="utf-8")
        flowed = []

        def vitest(own, _repo, _variables, kind, _sha, options):
            flowed.append((options.area, kind))
            return [], "時間切れ", own / "x.log", None, 1

        with mock.patch.object(cli, "prepare_repo", lambda own, _source: own), \
                mock.patch.object(cli, "git", lambda *_args: "a" * 40 + "\n"), \
                mock.patch.object(cli, "supports_sha", lambda _repo, _sha, area: area != "inspection-drawing"), \
                mock.patch.object(cli, "run_vitest", vitest):
            self.command("run")
            self.command("run")
        self.assertEqual(flowed, [("planning-board", "replay"), ("self-inspection", "random")])

    def test_status_prints_one_line_per_area(self):
        (self.state / "latest.txt").write_text("製番ボード: 合格\n", encoding="utf-8")
        (self.state / "self-inspection").mkdir()
        (self.state / "self-inspection" / "latest.txt").write_text("自主検査: 点検中\n", encoding="utf-8")
        self.assertEqual(self.command("status"), [
            "製番ボード: 合格", "検査図面: まだ一度も流していない。", "自主検査: 点検中",
            "検査図面の測定の票: まだ一度も流していない。"])
        self.assertEqual(self.command("status", "--area", "self-inspection"), ["自主検査: 点検中"])
        (self.state / "self-inspection" / "latest.txt").write_text("自主検査: 流せなかった\nfatal: x\n", encoding="utf-8")
        self.assertEqual(self.command("status")[2], "自主検査: 流せなかった fatal: x")
        self.assertEqual(self.command("status", "--area", "self-inspection"), ["自主検査: 流せなかった fatal: x"])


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

    def test_inspection_drawing_wrappers_stop_before_the_memory_limit(self):
        for area, wanted in (("inspection-drawing", "60000"), ("planning-board", "150000")):
            options = cli.build_parser().parse_args(["run", "--area", area])
            with self.subTest(area), tempfile.TemporaryDirectory() as folder:
                result = ([], "x", Path(folder, "x.log"), 97, 1)
                with mock.patch.object(cli, "run_vitest", return_value=result) as run, mock.patch.object(cli, "keep_log"):
                    cli.chunk(Path(folder), Path(folder), "a" * 40, [], [], options)
                self.assertEqual(run.call_args.args[2][0]["TIME_LIMIT_MS"], wanted)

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


class GateTest(unittest.TestCase):
    """手元の git に本番の版と反映する版を作り、検査の列(run_vitest)だけを差し替える。"""

    AREA = "self-inspection"

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.state = Path(folder.name, "state")
        self.repo = self.state / "gate/repo"  # gate が clone を置く場所
        self.repo.mkdir(parents=True)
        self.test = Path("apps/api", cli.AREAS[self.AREA][1])
        self.helper = self.test.with_name("helpers.ts")
        self.git("init", "--quiet", "--initial-branch=main")
        self.put(self.helper, "old helper")
        self.put(Path("apps/api/src/app.ts"), "app")
        self.base = self.commit()
        self.marker = "SELF_INSPECTION_SEQUENCE_REPLAY OPSEQ_RESULT\nawait import('./helpers.js');\n"
        self.put(self.test, self.marker)
        self.put(self.helper, "new helper")
        self.put(Path("apps/api/src/app.ts"), "new app")  # 機能を決められない変更は全機能
        self.ref = self.commit()
        self.random: list = []  # 反映する版のランダムで落ちる手順
        self.fails: dict[str, dict] = {}  # 版 -> {手順の JSON: 破れる決まり}
        self.errors: set[str] = set()  # 再生が決まり以外のエラーになる版
        self.stopped: set[tuple[str, str]] = set()  # (種類, 版) が検査の列で流せない
        self.exit_codes: dict[tuple[str, str], int] = {}
        self.seen_at_base: list[tuple[str, str]] = []

    def git(self, *args):
        command = ["git", "-C", str(self.repo), "-c", "user.name=t", "-c", "user.email=t@example.invalid",
                   "-c", "commit.gpgsign=false"]
        return subprocess.run([*command, *args], check=True, capture_output=True, text=True).stdout.strip()

    def put(self, path, text):
        (self.repo / path).parent.mkdir(parents=True, exist_ok=True)
        (self.repo / path).write_text(text)

    def commit(self):
        self.git("add", "-A")
        self.git("commit", "--quiet", "-m", "c")
        return self.git("rev-parse", "HEAD")

    def vitest(self, own, _repo, variables, kind, sha, options):
        if (kind, sha) in self.stopped:
            return [], "検査の列で流せない(終了コード97)", own / "x.log", 97, 1
        if sha == self.base:
            self.seen_at_base.append(((self.repo / self.test).read_text(), (self.repo / self.helper).read_text()))
        rows = []
        if kind == "random":
            for index, values in enumerate(variables):
                found = failure(self.random[index]) if index < len(self.random) else None
                rows.append({"type": kind, "seed": int(values["SEED"]), "runs": 1, "saves": 0, "commands": {},
                             "failure": found})
        else:
            for item in (item for values in variables for item in json.loads(values["REPLAY"])):
                rule = self.fails.get(sha, {}).get(json.dumps(item["steps"], ensure_ascii=False))
                row = {"type": kind, "id": item["id"]}
                if sha in self.errors:
                    row["error"] = "関数が無い"
                else:
                    row.update(ok=rule is None, **(failure(item["steps"], rule) if rule else {}))
                rows.append(row)
        return rows, None, own / "x.log", self.exit_codes.get((kind, sha), 0), 1

    def gate(self, *extra, ref=None):
        output = io.StringIO()
        with mock.patch.object(cli, "run_vitest", self.vitest), mock.patch.object(cli, "keep_log"), \
                mock.patch.object(cli, "prepare_repo", return_value=self.repo), \
                contextlib.redirect_stdout(output):
            code = cli.main(["gate", "--state-dir", str(self.state), "--ref", ref or self.ref,
                             "--base", self.base, "--minutes", "1", *extra])
        self.assertEqual(self.git("status", "--porcelain"), "")  # 持ち込んだ物は残らない
        self.assertFalse((self.state / "gate/carried.json").exists())
        return code, output.getvalue()

    def fail_in(self, *shas, rule="決まりF[見えていた並びが残る]"):
        for sha in shas:
            self.fails[sha] = {json.dumps(LONG, ensure_ascii=False): rule}

    def test_pass_and_areas_without_a_test_are_skipped(self):
        code, text = self.gate()
        self.assertEqual(code, 0, text)
        self.assertIn("製番ボード: 飛ばした。反映する版に試験が無い", text)
        self.assertIn("自主検査: 合格。8通り", text)
        self.assertIn("判定: 合格", text)
        self.assertEqual(self.seen_at_base, [])

    def change(self, **files):
        """本番の版に files だけを足した版を、反映する版にする。"""
        paths = [f"apps/api/src/routes/{area}.ts" for area in ("board", "inspection")]
        ledger_text = json.dumps({"features": [{"area": "planning-board", "paths": paths[:1]},
                                               {"area": self.AREA, "paths": paths[1:]}]})
        self.put(Path("scripts/operation_sequences/features.json"), ledger_text)
        self.put(self.test, self.marker)
        self.put(Path("apps/api", cli.AREAS["planning-board"][1]), "PLANNING_BOARD_SEQUENCE_REPLAY OPSEQ_RESULT\n")
        self.base = self.commit()
        for path, text in files.items():
            self.put(Path(path), text)
        self.ref = self.commit()

    def test_change_of_one_area_runs_only_that_area(self):
        self.change(**{"apps/api/src/routes/board.ts": "x", "docs/a.md": "x"})
        code, text = self.gate()
        self.assertEqual(code, 0, text)
        self.assertIn("流す機能: 製番ボード", text)
        self.assertIn("製番ボード: 合格", text)
        self.assertNotIn("自主検査", text)

    def test_tests_docs_and_tools_only_skip_the_gate(self):
        self.change(**{"docs/a.md": "x", "scripts/tool.py": "x", "apps/web/src/a.test.tsx": "x"})
        self.stopped = {("random", self.ref)}
        code, text = self.gate()
        self.assertEqual(code, 0, text)
        self.assertIn("判定: 合格(点検は飛ばした。", text)

    def test_unknown_change_runs_every_area(self):
        paths = ["docs/kiosk-operation-guide/a.md", "new-place/a", "packages/shared-types/src/a.ts"]
        self.change(**{path: "x" for path in ["apps/api/src/routes/board.ts", *paths]})
        code, text = self.gate()
        self.assertEqual(code, 0, text)
        self.assertIn(f"全機能を流す: 機能を決められない変更 3件({'、'.join(paths)})", text)
        self.assertIn("自主検査: 合格", text)

    def test_listed_file_that_another_place_imports_runs_every_area(self):
        self.change(**{"apps/api/src/routes/board.ts": "x", "apps/api/src/other.ts": "from './routes/board.js'"})
        self.assertIn("全機能を流す", self.gate()[1])
        self.base = self.ref
        self.put(Path("apps/api/src/routes/board.ts"), "y")
        self.ref = self.commit()
        self.assertIn("全機能を流す: 機能を決められない変更 1件(apps/api/src/routes/board.ts)", self.gate()[1])

    def test_chosen_area_with_a_new_failure_stops_the_release(self):
        self.change(**{"apps/api/src/routes/inspection.ts": "x"})
        self.random = [LONG]
        self.assertEqual(self.gate()[0], 1)
        self.stopped = {("random", self.ref)}
        self.assertEqual(self.gate()[0], 2)

    def test_failure_that_passes_in_production_stops_the_release(self):
        self.random = [LONG]
        code, text = self.gate()
        self.assertEqual(code, 1, text)
        self.assertIn("新しい不合格 1件", text)
        self.assertIn("本番の版では通る。手順=" + json.dumps(LONG, ensure_ascii=False), text)
        self.assertEqual(self.seen_at_base, [(self.marker, "new helper")])  # 本番の版で反映する版の試験を使う

    def test_same_rule_in_production_is_an_old_defect(self):
        self.random = [LONG]
        self.fail_in(self.base)
        code, text = self.gate()
        self.assertEqual(code, 0, text)
        self.assertIn("前からの不具合 1件(今回「見えていた並びが残る」)", text)

    def test_other_rule_in_production_is_new(self):
        self.random = [LONG]
        self.fail_in(self.base, rule="決まりA[消えない]")
        code, text = self.gate()
        self.assertEqual(code, 1, text)
        self.assertIn("本番の版では別の決まりで落ちる", text)

    def test_failures_with_included_kinds_are_compared_separately(self):
        short = LONG[:1]
        self.random = [short, LONG, LONG]
        self.fails[self.base] = {json.dumps(short, ensure_ascii=False): "決まりF[見えていた並びが残る]"}
        code, text = self.gate()
        self.assertEqual(code, 1, text)
        self.assertIn("新しい不合格 1件、前からの不具合 1件", text)
        self.assertIn("本番の版では通る。手順=" + json.dumps(LONG, ensure_ascii=False), text)

    def test_planning_board_refusals_name_the_same_rule_in_random_and_replay(self):
        test = Path(__file__).resolve().parents[3] / "apps/api" / cli.AREAS["planning-board"][1]
        text = test.read_text(encoding="utf-8")
        self.assertEqual(text.count("...staleFailure("), 2)  # ランダムの行と再生の行
        self.assertEqual(text.count("決まりH[断られない]: ${"), 1)  # 作る所は staleFailure だけ

    def test_cannot_compare_stops_the_release(self):
        self.random = [LONG]
        for broken in ("error", "queue"):
            with self.subTest(broken):
                self.errors = {self.base} if broken == "error" else set()
                self.stopped = {("replay", self.base)} if broken == "queue" else set()
                code, text = self.gate()
                self.assertEqual(code, 2, text)
                self.assertIn("比べられない: 今回「見えていた並びが残る」", text)
                self.assertIn("判定: 流せなかった(反映を止める", text)

    def test_ledger_steps_are_replayed_and_only_read(self):
        long_term = self.state / self.AREA
        long_term.mkdir()
        issues: list[dict] = []
        ledger.record_failure(issues, failure(LONG), 1, "a" * 40, "t")
        (long_term / "issues.json").write_text(json.dumps(issues, ensure_ascii=False))
        before = (long_term / "issues.json").read_bytes()
        self.fail_in(self.ref, self.base)
        code, text = self.gate()
        self.assertEqual(code, 0, text)
        self.assertIn("流し直し 1件、新しい不合格 0件、前からの不具合 1件(OPS-1「見えていた並びが残る」)", text)
        del self.fails[self.base]
        code, text = self.gate()
        self.assertEqual(code, 1, text)
        self.assertIn("新しい不合格: OPS-1", text)
        self.assertEqual([path.name for path in long_term.iterdir()], ["issues.json"])
        self.assertEqual((long_term / "issues.json").read_bytes(), before)
        self.fails = {}  # 前の回の記録は次の判定に混ざらない
        self.assertEqual(self.gate()[0], 0)

    def test_broken_and_not_run(self):
        self.exit_codes = {("random", self.ref): 1}
        code, text = self.gate()
        self.assertEqual(code, 1, text)
        self.assertIn("行に出ない試験の失敗 1回", text)
        self.exit_codes, self.stopped = {}, {("random", self.ref)}
        code, text = self.gate()
        self.assertEqual(code, 2, text)
        self.assertIn("自主検査: 流せなかった(検査の列で流せない", text)

    def test_named_area_without_a_test_and_unknown_base_are_not_run(self):
        code, text = self.gate("--area", "planning-board")
        self.assertEqual(code, 2, text)
        self.assertIn("点検できる試験が無い", text)
        self.base = "0" * 40
        self.assertEqual(self.gate()[0], 2)

    def test_leftover_of_a_killed_run_is_restored_first(self):
        gate_state = self.state / "gate"
        self.git("checkout", "--quiet", "--detach", self.base)
        self.put(self.test, "x")
        self.put(self.helper, "x")
        (gate_state / "carried.json").write_text(json.dumps([str(self.test), str(self.helper)]))
        self.assertEqual(self.gate()[0], 0)

    def test_test_only_imports_of_the_real_tests_are_carried(self):
        root = Path(__file__).resolve().parents[3]
        show = lambda _repo, _show, spec: (root / spec.split(":", 1)[1]).read_text(encoding="utf-8")
        wanted = {"planning-board": "planning-board-operation-sequences.device.ts",
                  "inspection-drawing": "inspection-drawing-operation-sequences.device.ts",
                  "self-inspection": "helpers.ts", "measurement-sheet": "helpers.ts"}
        for area, name in wanted.items():
            with self.subTest(area), mock.patch.object(cli, "git", show):
                names = [Path(path).name for path in cli.test_files(root, "HEAD", area)]
                self.assertIn(name, names)
                self.assertIn("ci-worker-database.ts", names)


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
