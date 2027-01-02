import contextlib
from datetime import datetime, timedelta, timezone
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('merge_hold', ROOT / 'pc/merge_hold.py')
hold = sys.modules.get('merge_hold')
if hold is None:
    hold = importlib.util.module_from_spec(spec)
    sys.modules['merge_hold'] = hold
    spec.loader.exec_module(hold)


class MergeHoldTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / 'state/pi5-merge-hold.json'

    def command(self, name):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            self.assertEqual(hold.main([name], self.path), 0)
        return output.getvalue()

    def test_set_clear_and_show(self):
        self.assertIsNone(hold.read(self.path))
        self.assertEqual(self.command('show'), '印はない\n')
        self.assertIn('印がある', self.command('set'))
        self.assertTrue(hold.read(self.path)['held'])
        self.command('clear')
        state = hold.read(self.path)
        self.assertFalse(state['held'])
        self.assertIsNotNone(state['clearedAt'])
        self.assertEqual([item.name for item in self.path.parent.iterdir()], [self.path.name])

    def test_old_hold_stays_and_is_reported(self):
        start = datetime.now(timezone.utc) - timedelta(hours=3)
        hold.write(self.path, True, start)
        self.assertIn('2時間を超えている', self.command('show'))
        self.assertIn('2時間を超えている', self.command('set'))  # 付け直しても最初の時刻のまま
        self.assertTrue(hold.read(self.path)['held'])

    def test_broken_file_counts_as_held(self):
        self.path.parent.mkdir()
        good = {'schemaVersion': 1, 'held': False, 'setAt': None, 'clearedAt': '2027-01-01T00:00:00Z'}
        for content in ('', 'x', '[]', json.dumps({**good, 'held': 0}), json.dumps({**good, 'clearedAt': None}),
                        json.dumps({**good, 'held': True}), json.dumps({**good, 'schemaVersion': 2})):
            with self.subTest(content=content):
                self.path.write_text(content)
                self.assertTrue(hold.read(self.path)['held'])
                self.assertIn('壊れている', self.command('show'))
        self.command('clear')
        self.assertFalse(hold.read(self.path)['held'])


if __name__ == '__main__':
    unittest.main()
