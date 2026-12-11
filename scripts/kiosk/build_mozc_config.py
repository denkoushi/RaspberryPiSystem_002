#!/usr/bin/env python3
"""Build a Mozc config1.db (mozc.config.Config) that carries a custom keymap."""
import argparse
from pathlib import Path

ROLE_FILES = Path(__file__).resolve().parents[2] / 'infrastructure/ansible/roles/kiosk/files'
DEFAULT_TSV = ROLE_FILES / 'mozc-kiosk-keymap.tsv'
DEFAULT_OUT = ROLE_FILES / 'mozc-config1.db'

SESSION_KEYMAP_FIELD = 41
CUSTOM_KEYMAP_TABLE_FIELD = 42
KEYMAP_CUSTOM = 0


def varint(value: int) -> bytes:
    out = bytearray()
    while True:
        byte = value & 0x7F
        value >>= 7
        if value:
            out.append(byte | 0x80)
        else:
            out.append(byte)
            return bytes(out)


def build_config(tsv: bytes) -> bytes:
    return (
        varint(SESSION_KEYMAP_FIELD << 3 | 0)
        + varint(KEYMAP_CUSTOM)
        + varint(CUSTOM_KEYMAP_TABLE_FIELD << 3 | 2)
        + varint(len(tsv))
        + tsv
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('tsv', nargs='?', type=Path, default=DEFAULT_TSV)
    parser.add_argument('output', nargs='?', type=Path, default=DEFAULT_OUT)
    args = parser.parse_args()
    args.output.write_bytes(build_config(args.tsv.read_bytes()))


if __name__ == '__main__':
    main()
