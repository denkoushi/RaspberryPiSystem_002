import contextlib
import fcntl
from datetime import datetime, timedelta, timezone
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


def load(name):
    if name not in sys.modules:
        spec = importlib.util.spec_from_file_location(name, ROOT / f'pc/{name}.py')
        module = importlib.util.module_from_spec(spec)
        sys.modules[name] = module
        spec.loader.exec_module(module)
    return sys.modules[name]


merge_hold = load('merge_hold')
load('read_pi5_status')
gate = load('merge_pr')

NOW = datetime(2027, 1, 2, 12, 0, tzinfo=timezone.utc)
HEAD = 'a' * 40
IMAGE = 'b' * 40


def stamp(seconds=0):
    return (NOW + timedelta(seconds=seconds)).strftime(merge_hold.TIMESTAMP_FORMAT)


class Fake:
    """Fake gh and git."""

    def __init__(self):
        self.pr = {'state': 'OPEN', 'isDraft': False, 'baseRefName': 'main', 'isCrossRepository': False,
                   'mergeStateStatus': 'CLEAN', 'headRefOid': HEAD}
        self.files = [{'filename': 'apps/web/src/a.ts'}]
        self.changed = None
        self.runs = [self.check(name) for name in gate.REQUIRED_CHECKS]
        self.statuses = [{'id': 1, 'context': 'claude-review', 'state': 'success', 'description': '指摘なし'}]
        self.diff = 'docs/a.md\0README.md\0'
        self.calls = []
        self.failing = None

    def check(self, name, conclusion='success', status='completed', number=1):
        return {'id': number, 'name': name, 'status': status, 'conclusion': conclusion,
                'app': {'slug': 'github-actions'}}

    def __call__(self, argv):
        self.calls.append(list(argv))
        command = ' '.join(argv)
        if self.failing and self.failing in command:
            raise subprocess.CalledProcessError(1, argv, stderr='boom')
        if argv[:3] == ['gh', 'pr', 'view']:
            return json.dumps({**self.pr, 'changedFiles': len(self.files) if self.changed is None else self.changed})
        if argv[:2] == ['gh', 'api']:
            path, query = argv[2].split('?')
            page = int(query.split('&page=')[1])
            part = slice((page - 1) * 100, page * 100)
            if path.endswith('/files'):
                return json.dumps(self.files[part])
            if path.endswith('/check-runs'):
                return json.dumps({'total_count': len(self.runs), 'check_runs': self.runs[part]})
            return json.dumps(self.statuses[part])
        if argv[:2] == ['git', 'diff']:
            return self.diff
        return ''


class MergePrTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.status_path = Path(directory.name) / 'status.json'
        self.hold_path = Path(directory.name) / 'hold.json'
        self.fake = Fake()
        self.write_status()

    def write_status(self, read_at=-10, ok=True, **changes):
        status = {'schemaVersion': 1, 'observedAt': '2000-01-01T00:00:00Z', 'deploying': False,
                  'imageSha': IMAGE, 'lastRetainedRun': None, 'health': 'ok', **changes}
        self.status_path.write_text(json.dumps(
            {'schemaVersion': 1, 'readAt': stamp(read_at), 'ok': ok, 'status': status}))

    def run_gate(self, command='merge'):
        output = io.StringIO()
        self.fake.calls = []
        with contextlib.redirect_stderr(output), contextlib.redirect_stdout(io.StringIO()):
            code = gate.main([command, '12'], self.fake, self.status_path, self.hold_path, lambda: NOW)
        return code, output.getvalue()

    def merges(self):
        return [call for call in self.fake.calls if call[:3] == ['gh', 'pr', 'merge']]

    def refused(self, *expected):
        code, output = self.run_gate()
        self.assertEqual((code, self.merges()), (1, []), output)
        for text in expected:
            self.assertIn(text, output)

    def test_merges_the_checked_head_only_when_all_pass(self):
        self.assertEqual(self.run_gate('check'), (0, ''))
        self.assertEqual(self.merges(), [])
        self.assertEqual(self.run_gate(), (0, ''))
        self.assertEqual(self.merges(), [['gh', 'pr', 'merge', '12', '--repo', gate.REPOSITORY,
                                          '--squash', '--match-head-commit', HEAD]])
        self.assertNotIn(['git', 'fetch', 'origin', 'main'], self.fake.calls)

    def test_holds_the_lock_while_the_merge_command_runs(self):
        lock = Path(f'{self.hold_path}.lock')
        held = []

        def run(argv):
            if argv[:3] == ['gh', 'pr', 'merge']:
                with open(lock, 'a') as stream, self.assertRaises(BlockingIOError):
                    fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
                held.append(True)
            return self.fake(argv)
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(gate.main(['merge', '12'], run, self.status_path, self.hold_path, lambda: NOW), 0)
        self.assertEqual(held, [True])
        with open(lock, 'a') as stream:
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)  # 終われば外れる

    def test_checks_everything_after_taking_the_lock(self):
        lock = Path(f'{self.hold_path}.lock')
        unlocked = []

        def run(argv):
            with open(lock, 'a') as stream:
                try:
                    fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    unlocked.append(argv)
                except BlockingIOError:
                    pass
            return self.fake(argv)
        lock.touch()
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(gate.main(['merge', '12'], run, self.status_path, self.hold_path, lambda: NOW), 0)
        self.assertEqual(unlocked, [])

    def test_status_path_matches_the_service_that_writes_it(self):
        service = (ROOT / 'pc/systemd/pi5-status@.service').read_text()
        self.assertIn(f' --output {gate.STATUS_PATH}\n', service)

    def test_pull_request_state(self):
        for change, text in (({'state': 'MERGED'}, 'open'), ({'isDraft': True}, 'draft'),
                             ({'baseRefName': 'x'}, 'base'), ({'isCrossRepository': True}, 'fork'),
                             ({'mergeStateStatus': 'UNSTABLE'}, 'CLEAN'), ({'headRefOid': 'x'}, '読めない')):
            with self.subTest(change=change):
                self.fake = Fake()
                self.fake.pr.update(change)
                self.refused(text)

    def test_changed_files(self):
        for files in ([{'filename': '.github/workflows/ci.yml'}],
                      [{'filename': 'x', 'previous_filename': '.github/workflows/ci.yml'}],
                      [{'filename': f'f{i}'} for i in range(100)] + [{'filename': '.github/workflows/ci.yml'}]):
            self.fake.files = files
            self.refused('.github/workflows/ を')
        for files, changed in (([{'filename': 'a'}], 2), ([], 0)):
            self.fake.files, self.fake.changed = files, changed
            self.refused('取り切れない')

    def test_review(self):
        review = self.fake.statuses[0]
        for description in ('レビューできず(省略)', '上限のため省略', '指摘なし(一部省略)', '重要1件', None):
            with self.subTest(description=description):
                review['description'] = description
                self.refused('claude-review の説明')
        review['description'] = '重要な指摘なし: コメントは参考'
        self.assertEqual(self.run_gate()[0], 0)
        # 新しい状態が pending なら、前の success は使わない。
        self.fake.statuses.append({**review, 'id': 2, 'state': 'pending'})
        self.refused('claude-review が success でない')
        self.fake.statuses = []
        self.refused('claude-review が無い')

    def test_checks(self):
        base = list(self.fake.runs)
        for extra, text in ((self.fake.check('api', 'failure'), 'api (failure)'),
                            (self.fake.check('api', None, 'in_progress'), 'api (in_progress)'),
                            (self.fake.check('api', 'cancelled'), 'api (cancelled)'),
                            (self.fake.check('gitleaks', 'skipped', number=2), '必須の検査が success でない: gitleaks')):
            with self.subTest(text=text):
                self.fake.runs = base + [extra]
                self.refused(text)
        for name in gate.REQUIRED_CHECKS:
            self.fake.runs = [item for item in base if item['name'] != name]
            self.refused(f'success でない: {name}')
        # 2ページ目の失敗も見る。やり直して合格した古い失敗は数えない。
        self.fake.runs = base + [self.fake.check(f'c{i}') for i in range(100)] + [self.fake.check('late', 'failure')]
        self.refused('late (failure)')
        self.fake.runs = base + [self.fake.check('api', number=3), self.fake.check('api', 'failure', number=2),
                                 self.fake.check('s', 'skipped'), self.fake.check('n', 'neutral')]
        self.assertEqual(self.run_gate()[0], 0)
        self.fake.statuses.append({'id': 5, 'context': 'other', 'state': 'error', 'description': ''})
        self.refused('other (error)')

    def test_pi5_status(self):
        for change, text in (({'read_at': -121}, '古い'), ({'read_at': 60}, '未来'), ({'ok': False}, 'ok でない'),
                             ({'ok': 1}, 'ok でない'), ({'deploying': True}, '反映中'),
                             ({'deploying': None}, '反映中'), ({'imageSha': None}, 'imageSha'),
                             ({'imageSha': 'b' * 39}, 'ok でない'), ({'extra': 1}, 'ok でない')):
            with self.subTest(change=change):
                self.write_status(**change)
                self.refused(text)
        for content in ('[]', 'x'):
            self.status_path.write_text(content)
            self.refused('読めない')
        self.status_path.unlink()
        self.refused('読めない')

    def test_release_run_hold_blocks_by_itself(self):
        merge_hold.write(self.hold_path, False, NOW - timedelta(hours=1))
        merge_hold.write(merge_hold.run_path(self.hold_path), True, NOW)
        reasons = gate.pi5_reasons(self.hold_path.with_name('none.json'), self.hold_path, NOW)[0]
        self.assertTrue(any(reason.startswith('PC の反映: ') for reason in reasons))

    def test_release_hold(self):
        merge_hold.write(self.hold_path, True, NOW - timedelta(hours=3))
        self.refused('印がある', '2時間を超えている')
        merge_hold.write(self.hold_path, False, NOW - timedelta(seconds=40))
        self.refused('印を外した時刻より後でない')
        self.write_status(read_at=-9)
        self.assertEqual(self.run_gate()[0], 0)
        self.hold_path.write_text('x')
        self.refused('壊れている')

    def test_documents_only(self):
        self.fake.files = [{'filename': 'docs/a.png'}, {'filename': 'README.md'}]
        self.fake.statuses = []
        self.assertEqual(self.run_gate()[0], 0)
        self.assertIn(['git', 'diff', '--name-only', '--no-renames', '-z', IMAGE, 'origin/main', '--'],
                      self.fake.calls)
        self.fake.diff = 'docs/a.md\0apps/api/x.ts\0'
        self.refused('反映待ち')
        self.fake.diff = 'docs/kiosk-operation-guide/a.md\0'
        self.refused('反映待ち')
        self.fake.diff = 'apps/api/README.md\0'
        self.refused('反映待ち')
        self.fake.diff = ''
        for state in ('failure', 'pending'):
            self.fake.statuses = [{'id': 1, 'context': 'claude-review', 'state': state, 'description': ''}]
            self.refused('claude-review が success でない')
        self.fake.statuses = []
        self.fake.failing = 'git fetch'
        self.refused('差分が調べられない')
        self.fake.failing = None
        self.fake.files = [{'filename': 'docs/a.md', 'previous_filename': 'apps/a.ts'}]
        self.refused('claude-review が無い')

    def test_unreadable_github_and_all_reasons_are_listed(self):
        for failing, text in (('pr view', 'PR の情報'), ('/files', '一覧'), ('/check-runs', '検査の結果'),
                              ('/statuses', '検査の結果')):
            self.fake.failing = failing
            self.refused(text)
        self.fake.failing = 'pr merge'
        code, output = self.run_gate()
        self.assertEqual(code, 1)
        self.assertIn('マージの命令が失敗した', output)
        self.fake.failing = None
        self.fake.pr.update(isDraft=True, mergeStateStatus='BLOCKED')
        self.write_status(deploying=True)
        self.assertEqual(len(self.run_gate()[1].splitlines()), 3)

    def test_rechecks_pi5_just_before_merge(self):
        for change in (lambda: self.write_status(deploying=True),
                       lambda: merge_hold.write(self.hold_path, True, NOW)):
            self.write_status()
            fake = self.fake = Fake()

            def run(argv, change=change):
                if '/statuses' in ' '.join(argv):
                    change()
                return fake(argv)
            with contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(gate.main(['merge', '12'], run, self.status_path, self.hold_path, lambda: NOW), 1)
            self.assertEqual(self.merges(), [])


if __name__ == '__main__':
    unittest.main()
