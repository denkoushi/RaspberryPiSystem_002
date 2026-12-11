from pathlib import Path
import sys
import unittest


ROOT = Path(__file__).resolve().parents[3]
FILES = ROOT / 'infrastructure/ansible/roles/kiosk/files'
TSV = FILES / 'mozc-kiosk-keymap.tsv'
DB = FILES / 'mozc-config1.db'
RELEASE_TASKS = ROOT / 'infrastructure/ansible/roles/release_kiosk/tasks/main.yml'

sys.path.insert(0, str(ROOT / 'scripts/deploy'))
import build_mozc_config  # noqa: E402


def read_varint(data: bytes, pos: int):
    value = 0
    shift = 0
    while True:
        byte = data[pos]
        pos += 1
        value |= (byte & 0x7F) << shift
        if not byte & 0x80:
            return value, pos
        shift += 7


def decode(data: bytes) -> dict:
    fields = {}
    pos = 0
    while pos < len(data):
        tag, pos = read_varint(data, pos)
        number, wire = tag >> 3, tag & 7
        if wire == 0:
            fields[number], pos = read_varint(data, pos)
        elif wire == 2:
            length, pos = read_varint(data, pos)
            fields[number] = data[pos:pos + length]
            pos += length
        else:
            raise AssertionError(f'unexpected wire type {wire}')
    return fields


def keymap_rows() -> set:
    rows = set()
    for line in TSV.read_text(encoding='utf-8').splitlines():
        parts = line.split('\t')
        if len(parts) == 3:
            rows.add(tuple(parts))
    return rows


class KioskMozcKeymapTest(unittest.TestCase):
    def test_committed_config_matches_builder_output(self):
        self.assertEqual(build_mozc_config.build_config(TSV.read_bytes()), DB.read_bytes())

    def test_config_decodes_to_custom_keymap(self):
        fields = decode(DB.read_bytes())
        self.assertEqual({41, 42}, set(fields))
        self.assertEqual(0, fields[41])
        self.assertEqual(TSV.read_bytes(), fields[42])

    def test_zenkaku_is_always_hiragana_and_muhenkan_is_off(self):
        rows = keymap_rows()
        for status in ('Precomposition', 'Composition', 'Conversion'):
            self.assertIn((status, 'Hankaku/Zenkaku', 'InputModeHiragana'), rows)
        self.assertIn(('DirectInput', 'Hankaku/Zenkaku', 'IMEOn'), rows)
        self.assertIn(('Precomposition', 'Muhenkan', 'IMEOff'), rows)

    def test_release_kiosk_applies_the_mozc_keymap(self):
        self.assertIn('tasks_from: mozc-keymap', RELEASE_TASKS.read_text(encoding='utf-8'))


if __name__ == '__main__':
    unittest.main()
