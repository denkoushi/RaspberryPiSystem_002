#!/usr/bin/env python3
"""Fail pull requests whose NEW Prisma migrations destroy or rewrite data
unless the migration is declared in destructive-migration-declarations.json."""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
VALIDATOR_PATH = ROOT / "scripts/deploy/validate-expand-only-migrations.py"
DEFAULT_DECLARATIONS = "scripts/ci/destructive-migration-declarations.json"
DOC_LINE = "See docs/guides/migration-contract.md"

_SPEC = importlib.util.spec_from_file_location("migration_validator", VALIDATOR_PATH)
assert _SPEC is not None and _SPEC.loader is not None
validator = importlib.util.module_from_spec(_SPEC)
sys.modules[_SPEC.name] = validator
_SPEC.loader.exec_module(validator)

DESTRUCTIVE_PATTERNS = [
    re.compile(r"\bDROP\b", re.IGNORECASE),
    re.compile(r"\bDELETE\s+FROM\b", re.IGNORECASE),
    re.compile(r"\bTRUNCATE\b", re.IGNORECASE),
    re.compile(r"\bRENAME\b", re.IGNORECASE),
    re.compile(
        r"\bALTER\s+(?:COLUMN\s+)?(?:Q|[A-Za-z_][A-Za-z0-9_$]*)\s+(?:SET\s+DATA\s+)?TYPE\b",
        re.IGNORECASE,
    ),
    re.compile(r"\bSET\s+NOT\s+NULL\b", re.IGNORECASE),
    re.compile(r"\bTHEN\s+DELETE\b", re.IGNORECASE),
    re.compile(r"\bSET\s+SCHEMA\b", re.IGNORECASE),
]
DO_STATEMENT = re.compile(r"^DO\b", re.IGNORECASE)
# A trigger definition names TRUNCATE/DELETE as events but removes no data, and
# ON COMMIT DROP only discards a temporary table created by the same migration.
TRIGGER_DEFINITION = re.compile(
    r"^CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\b", re.IGNORECASE
)
ON_COMMIT_DROP = re.compile(r"\bON\s+COMMIT\s+DROP\b", re.IGNORECASE)


def find_destructive(sql: str) -> list[str]:
    hits: list[str] = []
    for statement in validator.split_sql_statements(sql):
        # A DO block runs during the migration, and its body may build SQL in
        # strings for EXECUTE, so read it unmasked (comments are already gone).
        source = statement.text if DO_STATEMENT.match(statement.code) else statement.code
        code = ON_COMMIT_DROP.sub(" ", source)
        if TRIGGER_DEFINITION.match(code) is None and any(
            pattern.search(code) for pattern in DESTRUCTIVE_PATTERNS
        ):
            hits.append(" ".join(statement.text.split())[:120])
    return hits


def load_declarations(
    repository: pathlib.Path, commit: str, path: str
) -> dict[str, str]:
    try:
        raw = validator._run_git(repository, ["show", f"{commit}:{path}"])
    except ValueError:
        return {}
    try:
        document = json.loads(raw)
    except json.JSONDecodeError as error:
        raise ValueError(f"invalid declarations JSON: {error}") from error
    if not isinstance(document, dict) or set(document) != {"version", "declarations"}:
        raise ValueError("declarations file must contain only version and declarations")
    if type(document["version"]) is not int or document["version"] != 1:
        raise ValueError("declarations version must be 1")
    entries = document["declarations"]
    if not isinstance(entries, list):
        raise ValueError("declarations must be an array")
    declared: dict[str, str] = {}
    for index, entry in enumerate(entries):
        if not isinstance(entry, dict) or set(entry) != {"migration", "sha256", "reason"}:
            raise ValueError(f"invalid declaration entry at index {index}")
        name, sha, reason = entry["migration"], entry["sha256"], entry["reason"]
        if not isinstance(name, str) or validator.MIGRATION_NAME.fullmatch(name) is None:
            raise ValueError(f"invalid declared migration name at index {index}")
        if not isinstance(sha, str) or validator.CHECKSUM.fullmatch(sha) is None:
            raise ValueError(f"invalid sha256 for declaration {name}")
        if not isinstance(reason, str) or not 10 <= len(reason.strip()) <= 300:
            raise ValueError(f"reason must contain 10-300 characters for {name}")
        if name in declared:
            raise ValueError(f"duplicate declaration: {name}")
        declared[name] = sha
    return declared


def check(
    repository: pathlib.Path, base_ref: str, candidate_ref: str, declarations_path: str
) -> tuple[list[str], str, int, int]:
    root = validator.MIGRATION_ROOT
    base = validator._resolve_commit(repository, base_ref, "base ref")
    candidate = validator._resolve_commit(repository, candidate_ref, "candidate ref")
    try:
        validator._run_git(
            repository, ["cat-file", "-e", f"{candidate}:{validator.REPAIR_MANIFEST}"]
        )
        has_manifest = True
    except ValueError:
        has_manifest = False
    repairs = (
        validator.load_declared_repairs(repository, candidate, validator.REPAIR_MANIFEST)
        if has_manifest
        else {}
    )
    used_repairs = validator.validate_diff_contract(
        repository, base, candidate, root, repairs
    )
    base_names = set(validator.load_candidate_migrations(repository, base, root))
    migrations = validator.load_candidate_migrations(repository, candidate, root)
    declared = load_declarations(repository, candidate, declarations_path)
    for name in declared:
        if name not in migrations:
            raise ValueError(f"declared migration does not exist in candidate: {name}")

    scan = sorted((set(migrations) - base_names) | used_repairs)
    errors: list[str] = []
    declared_count = 0
    for name in scan:
        migration = migrations[name]
        hits = find_destructive(migration.content.decode("utf-8", errors="replace"))
        if not hits:
            continue
        actual = hashlib.sha256(migration.content).hexdigest()
        if name in declared and declared[name] == actual:
            declared_count += 1
            print(f"declared destructive migration: {name}")
        elif name in declared:
            errors.append(
                f"{name}: declared sha256 does not match the migration; actual sha256: {actual}"
            )
        else:
            listing = "\n".join(f"    {hit}" for hit in hits)
            entry = json.dumps(
                {"migration": name, "sha256": actual, "reason": "<10-300 characters>"}
            )
            errors.append(
                f"{name}: destructive statements without a declaration:\n{listing}\n"
                f"  actual sha256: {actual}\n  add to {declarations_path}: {entry}"
            )
    return errors, base, len(set(migrations) - base_names), declared_count


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-ref", required=True)
    parser.add_argument("--candidate-ref", required=True)
    parser.add_argument("--repository", type=pathlib.Path, default=ROOT)
    parser.add_argument("--declarations", default=DEFAULT_DECLARATIONS)
    args = parser.parse_args()
    try:
        errors, base, new_count, declared_count = check(
            args.repository, args.base_ref, args.candidate_ref, args.declarations
        )
    except ValueError as error:
        errors, base, new_count, declared_count = [str(error)], "", 0, 0
    if errors:
        for error in errors:
            print(f"error: {error}", file=sys.stderr)
        print(DOC_LINE, file=sys.stderr)
        return 1
    print(
        f"migration contract passed: base={base} new={new_count} declared={declared_count}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
