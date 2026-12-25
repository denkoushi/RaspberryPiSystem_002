#!/usr/bin/env python3
from __future__ import annotations

import hashlib
import json
import pathlib
import subprocess
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "scripts/ci/check_new_migrations.py"
MIGRATIONS = "apps/api/prisma/migrations"
DECLARATIONS = "scripts/ci/destructive-migration-declarations.json"

ADDITIVE = """
CREATE TABLE "Widget" ("id" INTEGER NOT NULL, CONSTRAINT "Widget_pkey" PRIMARY KEY ("id"));
ALTER TABLE "Widget" ADD CONSTRAINT "Widget_o_fkey" FOREIGN KEY ("id") REFERENCES "Other"("id") ON DELETE CASCADE;
ALTER TABLE "Widget" ADD COLUMN "n" INTEGER NOT NULL DEFAULT 0;
INSERT INTO "Widget" ("id") VALUES (1);
UPDATE "Widget" SET "n" = 2;
"""


def sha(sql: str) -> str:
    return hashlib.sha256(sql.encode()).hexdigest()


class Repo:
    def __init__(self, tmp: pathlib.Path) -> None:
        self.path = tmp
        self.git("init", "-q")
        self.git("config", "user.name", "t")
        self.git("config", "user.email", "t@example.invalid")

    def git(self, *args: str) -> str:
        return subprocess.run(
            ["git", "-C", str(self.path), *args],
            check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        ).stdout.strip()

    def write(self, rel: str, text: str) -> None:
        path = self.path / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")

    def migration(self, name: str, sql: str) -> None:
        self.write(f"{MIGRATIONS}/{name}/migration.sql", sql)

    def declare(self, entries: list[dict], **extra: object) -> None:
        self.write(DECLARATIONS, json.dumps({"version": 1, "declarations": entries, **extra}))

    def commit(self) -> str:
        self.git("add", "-A")
        self.git("commit", "-q", "--allow-empty", "-m", "c")
        return self.git("rev-parse", "HEAD")


class CheckNewMigrationsTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.repo = Repo(pathlib.Path(self.tmp.name))
        self.repo.migration("20260101000000_old", 'ALTER TABLE "T" DROP COLUMN "c";\n')
        self.base = self.repo.commit()

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def run_check(self) -> subprocess.CompletedProcess[str]:
        candidate = self.repo.commit()
        return subprocess.run(
            [sys.executable, str(SCRIPT), "--base-ref", self.base, "--candidate-ref",
             candidate, "--repository", str(self.repo.path)],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )

    def assert_fails(self, result: subprocess.CompletedProcess[str]) -> str:
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("See docs/guides/migration-contract.md", result.stderr)
        return result.stderr

    def test_additive_passes_even_if_base_has_destructive(self) -> None:
        self.repo.migration("20260102000000_add", ADDITIVE)
        result = self.run_check()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("migration contract passed", result.stdout)

    def test_undeclared_delete_fails_with_sha(self) -> None:
        sql = 'DELETE FROM "X";\n'
        self.repo.migration("20260102000000_del", sql)
        self.assertIn(sha(sql), self.assert_fails(self.run_check()))

    def test_copy_of_a_base_migration_is_still_scanned(self) -> None:
        self.repo.migration("20260102000000_copy", 'ALTER TABLE "T" DROP COLUMN "c";\n')
        self.assertIn("20260102000000_copy: destructive", self.assert_fails(self.run_check()))

    def test_declared_delete_passes(self) -> None:
        sql = 'DELETE FROM "X";\n'
        self.repo.migration("20260102000000_del", sql)
        self.repo.declare([{"migration": "20260102000000_del", "sha256": sha(sql),
                            "reason": "remove obsolete rows"}])
        result = self.run_check()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("declared destructive migration: 20260102000000_del", result.stdout)

    def test_wrong_sha_fails(self) -> None:
        sql = 'DELETE FROM "X";\n'
        self.repo.migration("20260102000000_del", sql)
        self.repo.declare([{"migration": "20260102000000_del", "sha256": "0" * 64,
                            "reason": "remove obsolete rows"}])
        self.assertIn(sha(sql), self.assert_fails(self.run_check()))

    def test_declaration_for_missing_migration_fails(self) -> None:
        self.repo.migration("20260102000000_add", ADDITIVE)
        self.repo.declare([{"migration": "20269999000000_none", "sha256": "0" * 64,
                            "reason": "remove obsolete rows"}])
        self.assert_fails(self.run_check())

    def test_declaration_for_base_migration_is_inert(self) -> None:
        self.repo.migration("20260102000000_add", ADDITIVE)
        self.repo.declare([{"migration": "20260101000000_old", "sha256": "0" * 64,
                            "reason": "already applied long ago"}])
        self.assertEqual(self.run_check().returncode, 0)

    def test_extra_key_fails(self) -> None:
        self.repo.migration("20260102000000_add", ADDITIVE)
        self.repo.declare([], extra=1)
        self.assert_fails(self.run_check())

    def test_on_delete_cascade_passes(self) -> None:
        self.repo.migration(
            "20260102000000_fk",
            'ALTER TABLE "A" ADD CONSTRAINT "A_fkey" FOREIGN KEY ("b") REFERENCES "B"("id") ON DELETE CASCADE;\n',
        )
        self.assertEqual(self.run_check().returncode, 0)

    def test_do_block_scanned_but_function_body_not(self) -> None:
        self.repo.migration("20260102000000_do", 'DO $$ BEGIN DELETE FROM "X"; END $$;\n')
        self.assert_fails(self.run_check())
        self.repo.migration(
            "20260102000000_do",
            'CREATE FUNCTION f() RETURNS trigger AS $$ BEGIN DELETE FROM "X"; RETURN NULL; END $$ LANGUAGE plpgsql;\n',
        )
        self.assertEqual(self.run_check().returncode, 0)

    def test_modifying_base_migration_fails(self) -> None:
        self.repo.migration("20260101000000_old", 'SELECT 1;\n')
        self.assert_fails(self.run_check())

    def test_type_change_and_set_not_null_fail(self) -> None:
        for sql in ('ALTER TABLE "T" ALTER COLUMN "c" TYPE TEXT;\n',
                    'ALTER TABLE "T" ALTER COLUMN "c" SET NOT NULL;\n'):
            with self.subTest(sql=sql):
                self.repo.migration("20260102000000_alter", sql)
                self.assert_fails(self.run_check())


    def test_trigger_events_and_temp_table_drop_pass(self) -> None:
        self.repo.migration(
            "20260102000000_trigger",
            'CREATE OR REPLACE TRIGGER "t" AFTER TRUNCATE ON "X" FOR EACH STATEMENT EXECUTE FUNCTION f();\n'
            'CREATE TRIGGER "d" AFTER DELETE ON "X" FOR EACH ROW EXECUTE FUNCTION f();\n'
            'CREATE TEMP TABLE tmp ON COMMIT DROP AS SELECT "id" FROM "X";\n',
        )
        self.assertEqual(self.run_check().returncode, 0)

    def test_short_type_change_merge_delete_and_set_schema_fail(self) -> None:
        for sql in ('ALTER TABLE "T" ALTER "c" TYPE TEXT;\n',
                    'ALTER TABLE t ALTER c SET DATA TYPE int USING c::int;\n',
                    'MERGE INTO "T" USING "S" ON true WHEN MATCHED THEN DELETE;\n',
                    'ALTER TABLE "T" SET SCHEMA archive;\n'):
            with self.subTest(sql=sql):
                self.repo.migration("20260102000000_more", sql)
                self.assert_fails(self.run_check())

    def test_do_block_strings_are_scanned(self) -> None:
        for sql in ("DO $$ BEGIN EXECUTE 'DROP TABLE \"X\"'; END $$;\n",
                    "DO $a$ BEGIN EXECUTE $b$DELETE FROM x$b$; END $a$;\n",
                    "DO 'BEGIN DELETE FROM x; END';\n"):
            with self.subTest(sql=sql):
                self.repo.migration("20260102000000_do", sql)
                self.assert_fails(self.run_check())

    def test_repaired_base_migration_is_scanned(self) -> None:
        old = self.repo.path / MIGRATIONS / "20260101000000_old/migration.sql"
        old_sha = sha(old.read_text())
        new_sql = 'DELETE FROM "T";\n'
        self.repo.migration("20260101000000_old", new_sql)
        self.repo.write("scripts/deploy/migration-repairs.json", json.dumps({
            "version": 1,
            "repairs": [{"migration": "20260101000000_old", "oldChecksum": old_sha,
                         "newChecksum": sha(new_sql),
                         "reason": "unapplied migration repaired for the test case"}],
        }))
        self.assertIn(sha(new_sql), self.assert_fails(self.run_check()))

    def test_blank_reason_fails(self) -> None:
        sql = 'DELETE FROM "X";\n'
        self.repo.migration("20260102000000_del", sql)
        self.repo.declare([{"migration": "20260102000000_del", "sha256": sha(sql),
                            "reason": " " * 12}])
        self.assert_fails(self.run_check())

    def test_deploy_contract_job_runs_the_check(self) -> None:
        workflow = (ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8")
        job = workflow.split("\n  deploy-contract:\n", 1)[1].split("\n  container-runtime-rehearsal:\n", 1)[0]
        self.assertIn(
            'python3 scripts/ci/check_new_migrations.py --base-ref "$GITHUB_SHA^1" '
            '--candidate-ref "$GITHUB_SHA"',
            job,
        )

if __name__ == "__main__":
    unittest.main()
