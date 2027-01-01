import contextlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[3]
SOURCE = ROOT / 'scripts/release-gate/pi5/read_image_sha.py'
spec = importlib.util.spec_from_file_location('read_image_sha', SOURCE)
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)

SHA = 'a' * 40


def record(api, web):
    return json.dumps({'current': {'api': {'releaseSha': api}, 'web': {'releaseSha': web}}, 'previous': 'private'})


class ReadImageShaTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / 'retention.json'

    def call(self, argv=()):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            code = helper.main(list(argv), self.path)
        return code, output.getvalue()

    def test_prints_only_the_sha(self):
        self.path.write_text(record(SHA, SHA))
        self.assertEqual(self.call(), (0, SHA + '\n'))

    def test_reads_the_record_the_release_writes(self):
        sys.path.insert(0, str(ROOT))
        self.addCleanup(sys.path.remove, str(ROOT))
        from scripts.server.docker_image_retention_model import RetentionEntry, RetentionState
        new = [RetentionEntry('reference', 'image', SHA, service) for service in ('api', 'web')]
        old = [RetentionEntry('reference', 'image', 'b' * 40, service) for service in ('api', 'web')]
        self.path.write_text(json.dumps(RetentionState(*new, *old).as_document()))
        self.assertEqual(self.call(), (0, SHA + '\n'))
        writer = (ROOT / 'scripts/server/docker_image_retention.py').read_text()
        self.assertIn(f'DEFAULT_STATE_PATH = Path("{helper.RETENTION}")\n', writer)

    def test_bad_records_print_nothing(self):
        for text in (record(SHA, 'b' * 40), record('secret', 'secret'), record(1, 1), record(SHA + '\n', SHA + '\n'),
                     '{}', '[]', 'broken', 'x' * (helper.MAX_FILE + 1)):
            with self.subTest(text=text[:60]):
                self.path.write_text(text)
                self.assertEqual(self.call(), (1, ''))

    def test_missing_symlink_or_argument_prints_nothing(self):
        self.assertEqual(self.call(), (1, ''))
        target = self.path.with_name('target')
        target.write_text(record(SHA, SHA))
        self.path.symlink_to(target)
        self.assertEqual(self.call(), (1, ''))
        self.path.unlink()
        self.path.write_text(record(SHA, SHA))
        self.assertEqual(self.call(['x']), (1, ''))

    def test_isolated_script_refuses_arguments(self):
        result = subprocess.run([sys.executable, '-I', str(SOURCE), 'x'], capture_output=True, env={}, timeout=10)
        self.assertEqual((result.returncode, result.stdout, result.stderr), (1, b'', b''))


if __name__ == '__main__':
    unittest.main()
