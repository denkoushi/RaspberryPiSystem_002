from __future__ import annotations

import base64
import io
import json
import os
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import (
    Encoding,
    NoEncryption,
    PrivateFormat,
    PublicFormat,
)

from scripts.deploy import release_signature as signing

ROOT = Path(__file__).resolve().parents[3]
SHA = "a" * 40
DIGEST = "sha256:" + "9" * 64
PREDICATE = signing.release_set_predicate(sha=SHA, config_hash="b" * 64, run_id=7, run_attempt=2)


def signed(key: Ed25519PrivateKey, predicate: object = PREDICATE, **overrides: str) -> bytes:
    return signing.sign(
        key,
        signing.statement(
            overrides.get("name", signing.RELEASE_SET_REPOSITORY),
            overrides.get("digest", DIGEST),
            overrides.get("type", signing.RELEASE_SET_PREDICATE_TYPE),
            predicate,
        ),
    )


def check(envelope: bytes, public_key: object) -> dict[str, object]:
    return signing.verify(
        envelope,
        {signing.key_id(public_key): public_key},
        subject_name=signing.RELEASE_SET_REPOSITORY,
        subject_digest=DIGEST,
        predicate_type=signing.RELEASE_SET_PREDICATE_TYPE,
    )


class ReleaseSignatureTest(unittest.TestCase):
    def setUp(self) -> None:
        self.key = Ed25519PrivateKey.generate()

    def test_round_trip_returns_the_signed_predicate(self) -> None:
        self.assertEqual(check(signed(self.key), self.key.public_key()), PREDICATE)
        signing.validate_release_set_predicate(PREDICATE, sha=SHA, config_hash="b" * 64)

    def test_rejects_other_keys_and_tampering(self) -> None:
        envelope = json.loads(signed(self.key))
        statement = json.loads(base64.b64decode(envelope["payload"]))
        statement["predicate"]["sourceSha"] = "c" * 40
        tampered = dict(envelope, payload=base64.b64encode(json.dumps(statement).encode()).decode())
        cases = {
            "other key": (signed(Ed25519PrivateKey.generate()), "different key"),
            "tampered payload": (json.dumps(tampered).encode(), "does not verify"),
            "other subject": (signed(self.key, digest="sha256:" + "8" * 64), "expected subject"),
            "other name": (signed(self.key, name="ghcr.io/x/y"), "expected subject"),
            "other type": (signed(self.key, type="https://example.invalid/t"), "expected subject"),
            "extra field": (
                json.dumps(dict(envelope, extra=1)).encode(),
                "envelope is malformed",
            ),
            "two signatures": (
                json.dumps(dict(envelope, signatures=envelope["signatures"] * 2)).encode(),
                "envelope is malformed",
            ),
            "not json": (b"\xff", "not JSON"),
            "too large": (b" " * (signing.MAX_ENVELOPE_BYTES + 1), "too large"),
        }
        for label, (value, message) in cases.items():
            with self.subTest(label), self.assertRaisesRegex(signing.SignatureError, message):
                check(value, self.key.public_key())

    def test_release_set_predicate_binds_sha_config_and_signer_workflow(self) -> None:
        mismatches = {
            "sha": dict(PREDICATE, sourceSha="c" * 40),
            "config": dict(PREDICATE, configHash="d" * 64),
            "ref": dict(PREDICATE, sourceRef="refs/heads/other"),
            "repository": dict(PREDICATE, sourceRepository="x/y"),
            "workflow": dict(PREDICATE, signer=dict(PREDICATE["signer"], workflow=".github/workflows/ci.yml")),
            "extra": dict(PREDICATE, extra=True),
            "bad run": dict(PREDICATE, signer=dict(PREDICATE["signer"], runId=0)),
        }
        for label, value in mismatches.items():
            with self.subTest(label), self.assertRaises(signing.SignatureError):
                signing.validate_release_set_predicate(value, sha=SHA, config_hash="b" * 64)

    def test_signature_tags_are_valid_and_bounded(self) -> None:
        tags = [
            signing.release_set_signature_tag(DIGEST),
            signing.adoption_signature_tag(SHA, 99999999999, 99),
        ]
        for reference in tags:
            repository, tag = reference.rsplit(":", 1)
            self.assertEqual(repository, signing.SIGNATURE_REPOSITORY)
            self.assertRegex(tag, r"^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$")
        for bad in (
            lambda: signing.release_set_signature_tag("sha256:xyz"),
            lambda: signing.adoption_signature_tag("A" * 40, 1, 1),
            lambda: signing.adoption_signature_tag(SHA, 0, 1),
        ):
            with self.assertRaises(signing.SignatureError):
                bad()

    def test_cli_signs_only_with_the_pinned_key_and_verifies(self) -> None:
        private_pem = self.key.private_bytes(Encoding.PEM, PrivateFormat.PKCS8, NoEncryption()).decode()
        public_pem = self.key.public_key().public_bytes(Encoding.PEM, PublicFormat.SubjectPublicKeyInfo)
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            keys = folder / "keys"
            keys.mkdir()
            (keys / "current.pub").write_bytes(public_pem)
            (folder / "predicate.json").write_bytes(signing.canonical_json(PREDICATE))
            arguments = [
                "--subject-name", signing.RELEASE_SET_REPOSITORY,
                "--subject-digest", DIGEST,
                "--predicate-type", signing.RELEASE_SET_PREDICATE_TYPE,
            ]
            output = types.SimpleNamespace(buffer=io.BytesIO())
            with mock.patch.object(signing, "PUBLIC_KEY_DIR", keys), mock.patch.dict(
                os.environ, {signing.SIGNING_KEY_ENV: private_pem}
            ), mock.patch.object(sys, "stdout", new=output):
                signing.main(["sign", "--predicate-file", str(folder / "predicate.json"), *arguments])
            self.assertEqual(check(output.buffer.getvalue(), self.key.public_key()), PREDICATE)

            other = Ed25519PrivateKey.generate().private_bytes(
                Encoding.PEM, PrivateFormat.PKCS8, NoEncryption()
            ).decode()
            with mock.patch.object(signing, "PUBLIC_KEY_DIR", keys), mock.patch.dict(
                os.environ, {signing.SIGNING_KEY_ENV: other}
            ), self.assertRaisesRegex(signing.SignatureError, "does not match a pinned"):
                signing.main(["sign", "--predicate-file", str(folder / "predicate.json"), *arguments])

    def test_project_public_keys_are_pinned_ed25519_keys(self) -> None:
        keys = signing.pinned_public_keys()
        self.assertGreaterEqual(len(keys), 1)
        for name in signing.PUBLIC_KEY_DIR.iterdir():
            self.assertRegex(name.name, r"^[0-9]{4}-[0-9]{2}-[0-9]{2}\.pub$")

    def test_rotated_keys_still_verify_and_unknown_keys_do_not(self) -> None:
        old, new, stranger = (Ed25519PrivateKey.generate() for _ in range(3))
        pinned = {signing.key_id(k.public_key()): k.public_key() for k in (old, new)}
        for signer in (old, new):
            signing.verify(
                signed(signer), pinned,
                subject_name=signing.RELEASE_SET_REPOSITORY,
                subject_digest=DIGEST,
                predicate_type=signing.RELEASE_SET_PREDICATE_TYPE,
            )
        with self.assertRaisesRegex(signing.SignatureError, "different key"):
            signing.verify(
                signed(stranger), pinned,
                subject_name=signing.RELEASE_SET_REPOSITORY,
                subject_digest=DIGEST,
                predicate_type=signing.RELEASE_SET_PREDICATE_TYPE,
            )

    def test_script_runs_directly(self) -> None:
        result = subprocess.run(
            [sys.executable, str(ROOT / "scripts/deploy/release_signature.py"), "release-set-tag",
             "--subject-digest", DIGEST],
            check=True, capture_output=True, text=True,
        )
        self.assertEqual(result.stdout.strip(), signing.release_set_signature_tag(DIGEST))


if __name__ == "__main__":
    unittest.main()
