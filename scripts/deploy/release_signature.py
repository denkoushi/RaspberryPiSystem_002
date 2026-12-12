#!/usr/bin/env python3
"""Sign and verify torque release statements with the project's own key.

The torque release composition used to write its signatures to the public
Sigstore transparency log. An outage of that log left a published release set
without a signature, and the same SHA could never pass again. These statements
are now signed with one Ed25519 key that only main-branch runs of
.github/workflows/torque-release.yml can read (GitHub Environment
``torque-release-signing``). Its public half, and the public halves of keys
it replaced, are pinned in this repository (``keys/torque-release-signing``).
Deploying a SHA checks out that SHA, so a release signed before a rotation is
verified with the keys pinned at its own SHA.

Format: a DSSE envelope (https://github.com/secure-systems-lab/dsse) whose
payload is an in-toto v1 statement. Signing and verifying need no network.
The envelope travels as a tiny OCI image (``/signature.json``) in the public
release-set repository, under a tag derived from what it signs.
"""

from __future__ import annotations

import argparse
import base64
import binascii
import hashlib
import json
import os
import re
import sys
from collections.abc import Sequence
from pathlib import Path
from typing import Any

try:
    from .release_artifact_contract import (
        GHCR_NAMESPACE,
        SOURCE_REPOSITORY,
        TORQUE_ADOPTION_PREDICATE_TYPE,
        TORQUE_AGENT_REPOSITORY,
    )
    from .torque_component_adoption import AdoptionError, validate_adoption_predicate
except ImportError:  # Direct script execution from scripts/deploy.
    from release_artifact_contract import (
        GHCR_NAMESPACE,
        SOURCE_REPOSITORY,
        TORQUE_ADOPTION_PREDICATE_TYPE,
        TORQUE_AGENT_REPOSITORY,
    )
    from torque_component_adoption import AdoptionError, validate_adoption_predicate


PAYLOAD_TYPE = "application/vnd.in-toto+json"
STATEMENT_TYPE = "https://in-toto.io/Statement/v1"
SIGNING_KEY_ENV = "TORQUE_RELEASE_SIGNING_KEY"
PUBLIC_KEY_DIR = Path(__file__).resolve().parent / "keys" / "torque-release-signing"
SIGNATURE_REPOSITORY = f"{GHCR_NAMESPACE}/raspisys-release-set"
SIGNATURE_FILE = "/signature.json"
RELEASE_SET_REPOSITORY = f"{GHCR_NAMESPACE}/raspisys-release-set"
RELEASE_SET_PREDICATE_TYPE = (
    f"https://github.com/{SOURCE_REPOSITORY}/attestations/torque-release-set/v1"
)
TORQUE_RELEASE_WORKFLOW = ".github/workflows/torque-release.yml"
MAX_ENVELOPE_BYTES = 256 * 1024
DIGEST_RE = re.compile(r"sha256:([0-9a-f]{64})")
FULL_SHA_RE = re.compile(r"[0-9a-f]{40}")
CONFIG_HASH_RE = re.compile(r"[0-9a-f]{64}")


class SignatureError(ValueError):
    """A release signature is missing, malformed, or does not verify."""


def canonical_json(value: object) -> bytes:
    return json.dumps(
        value,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=True,
        allow_nan=False,
    ).encode("ascii")


def _pae(payload_type: str, payload: bytes) -> bytes:
    kind = payload_type.encode("utf-8")
    return b"DSSEv1 %d %s %d %s" % (len(kind), kind, len(payload), payload)


def _positive_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def load_public_key(pem: bytes) -> Any:
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
    from cryptography.hazmat.primitives.serialization import load_pem_public_key

    try:
        key = load_pem_public_key(pem)
    except ValueError as error:
        raise SignatureError("release signing public key is malformed") from error
    if not isinstance(key, Ed25519PublicKey):
        raise SignatureError("release signing public key is not Ed25519")
    return key


def load_private_key(pem: bytes) -> Any:
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    from cryptography.hazmat.primitives.serialization import load_pem_private_key

    try:
        key = load_pem_private_key(pem, password=None)
    except (TypeError, ValueError) as error:
        raise SignatureError("release signing key is malformed") from error
    if not isinstance(key, Ed25519PrivateKey):
        raise SignatureError("release signing key is not Ed25519")
    return key


def key_id(public_key: Any) -> str:
    from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

    raw = public_key.public_bytes(Encoding.Raw, PublicFormat.Raw)
    return "sha256:" + hashlib.sha256(raw).hexdigest()


def pinned_public_keys(directory: Path | None = None) -> dict[str, Any]:
    """Every pinned public key by key id: the signing key and the ones it replaced."""
    directory = directory or PUBLIC_KEY_DIR
    try:
        paths = sorted(directory.glob("*.pub"))
        keys = {key_id(key): key for key in (load_public_key(path.read_bytes()) for path in paths)}
    except OSError as error:
        raise SignatureError(f"pinned release signing public keys are unavailable: {directory}") from error
    if not keys:
        raise SignatureError(f"no pinned release signing public key in {directory}")
    return keys


def _subject_hex(subject_digest: str) -> str:
    match = DIGEST_RE.fullmatch(subject_digest)
    if match is None:
        raise SignatureError("signed subject digest is malformed")
    return match.group(1)


def statement(
    subject_name: str, subject_digest: str, predicate_type: str, predicate: object
) -> dict[str, object]:
    if not subject_name or not predicate_type or not isinstance(predicate, dict):
        raise SignatureError("release statement is incomplete")
    return {
        "_type": STATEMENT_TYPE,
        "subject": [
            {"name": subject_name, "digest": {"sha256": _subject_hex(subject_digest)}}
        ],
        "predicateType": predicate_type,
        "predicate": predicate,
    }


def sign(private_key: Any, value: dict[str, object]) -> bytes:
    payload = canonical_json(value)
    signature = private_key.sign(_pae(PAYLOAD_TYPE, payload))
    return canonical_json(
        {
            "payloadType": PAYLOAD_TYPE,
            "payload": base64.b64encode(payload).decode("ascii"),
            "signatures": [
                {
                    "keyid": key_id(private_key.public_key()),
                    "sig": base64.b64encode(signature).decode("ascii"),
                }
            ],
        }
    ) + b"\n"


def _b64(value: object, label: str) -> bytes:
    if not isinstance(value, str):
        raise SignatureError(f"{label} is not base64 text")
    try:
        return base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError) as error:
        raise SignatureError(f"{label} is not base64 text") from error


def verify(
    envelope: bytes,
    public_keys: dict[str, Any],
    *,
    subject_name: str,
    subject_digest: str,
    predicate_type: str,
) -> dict[str, Any]:
    """Return the signed predicate only when every bound field matches."""
    from cryptography.exceptions import InvalidSignature

    if len(envelope) > MAX_ENVELOPE_BYTES:
        raise SignatureError("release signature envelope is too large")
    try:
        document = json.loads(envelope)
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise SignatureError("release signature envelope is not JSON") from error
    if (
        not isinstance(document, dict)
        or set(document) != {"payloadType", "payload", "signatures"}
        or document["payloadType"] != PAYLOAD_TYPE
        or not isinstance(document["signatures"], list)
        or len(document["signatures"]) != 1
        or not isinstance(document["signatures"][0], dict)
        or set(document["signatures"][0]) != {"keyid", "sig"}
    ):
        raise SignatureError("release signature envelope is malformed")
    entry = document["signatures"][0]
    public_key = public_keys.get(entry["keyid"]) if isinstance(entry["keyid"], str) else None
    if public_key is None:
        raise SignatureError("release signature was made with a different key")
    payload = _b64(document["payload"], "release signature payload")
    try:
        public_key.verify(_b64(entry["sig"], "release signature"), _pae(PAYLOAD_TYPE, payload))
    except InvalidSignature as error:
        raise SignatureError("release signature does not verify") from error
    try:
        signed = json.loads(payload)
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise SignatureError("signed release statement is not JSON") from error
    expected_subject = [
        {"name": subject_name, "digest": {"sha256": _subject_hex(subject_digest)}}
    ]
    if (
        not isinstance(signed, dict)
        or set(signed) != {"_type", "subject", "predicateType", "predicate"}
        or signed["_type"] != STATEMENT_TYPE
        or signed["subject"] != expected_subject
        or signed["predicateType"] != predicate_type
        or not isinstance(signed["predicate"], dict)
    ):
        raise SignatureError("signed release statement does not match the expected subject")
    return signed["predicate"]


def release_set_signature_tag(subject_digest: str) -> str:
    return f"{SIGNATURE_REPOSITORY}:sig-torque-release-set-{_subject_hex(subject_digest)}"


def adoption_signature_tag(adoption_sha: str, run_id: int, run_attempt: int) -> str:
    if (
        FULL_SHA_RE.fullmatch(adoption_sha) is None
        or not _positive_int(run_id)
        or not _positive_int(run_attempt)
    ):
        raise SignatureError("adoption signature identity is malformed")
    return f"{SIGNATURE_REPOSITORY}:sig-torque-adoption-{adoption_sha}-{run_id}-{run_attempt}"


def release_set_predicate(
    *, sha: str, config_hash: str, run_id: int, run_attempt: int
) -> dict[str, object]:
    if (
        FULL_SHA_RE.fullmatch(sha) is None
        or CONFIG_HASH_RE.fullmatch(config_hash) is None
        or not _positive_int(run_id)
        or not _positive_int(run_attempt)
    ):
        raise SignatureError("release set signing identity is malformed")
    return {
        "schemaVersion": 1,
        "sourceRepository": SOURCE_REPOSITORY,
        "sourceSha": sha,
        "sourceRef": "refs/heads/main",
        "configHash": config_hash,
        "signer": {
            "workflow": TORQUE_RELEASE_WORKFLOW,
            "runId": run_id,
            "runAttempt": run_attempt,
        },
    }


def validate_release_set_predicate(predicate: object, *, sha: str, config_hash: str) -> None:
    signer = predicate.get("signer") if isinstance(predicate, dict) else None
    if (
        not isinstance(predicate, dict)
        or not isinstance(signer, dict)
        or set(predicate)
        != {"schemaVersion", "sourceRepository", "sourceSha", "sourceRef", "configHash", "signer"}
        or set(signer) != {"workflow", "runId", "runAttempt"}
    ):
        raise SignatureError("signed release set predicate is malformed")
    expected = release_set_predicate(
        sha=sha,
        config_hash=config_hash,
        run_id=signer["runId"],
        run_attempt=signer["runAttempt"],
    )
    if predicate != expected:
        raise SignatureError("signed release set predicate does not match this release")


def verify_release_set(
    envelope: bytes, public_keys: dict[str, Any], *, digest: str, sha: str, config_hash: str
) -> None:
    """The release set at digest is signed for this SHA and build configuration."""
    validate_release_set_predicate(
        verify(
            envelope,
            public_keys,
            subject_name=RELEASE_SET_REPOSITORY,
            subject_digest=digest,
            predicate_type=RELEASE_SET_PREDICATE_TYPE,
        ),
        sha=sha,
        config_hash=config_hash,
    )


def verify_adoption(
    envelope: bytes,
    public_keys: dict[str, Any],
    *,
    digest: str,
    sha: str,
    workflow: str,
    run_id: int,
    run_attempt: int,
) -> None:
    """The torque-agent index at digest was adopted by exactly this run."""
    predicate = verify(
        envelope,
        public_keys,
        subject_name=TORQUE_AGENT_REPOSITORY,
        subject_digest=digest,
        predicate_type=TORQUE_ADOPTION_PREDICATE_TYPE,
    )
    try:
        validate_adoption_predicate(
            predicate,
            adoption_sha=sha,
            workflow=workflow,
            run_id=run_id,
            run_attempt=run_attempt,
        )
    except AdoptionError as error:
        raise SignatureError(str(error)) from error


def _parse_args(argv: Sequence[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    signer = commands.add_parser("sign", help=f"sign with the PEM key in ${SIGNING_KEY_ENV}")
    signer.add_argument("--subject-name", required=True)
    signer.add_argument("--subject-digest", required=True)
    signer.add_argument("--predicate-type", required=True)
    signer.add_argument("--predicate-file", type=Path, required=True)
    verifier = commands.add_parser("verify", help="verify with the pinned public key")
    verifier.add_argument("--envelope", type=Path, required=True)
    verifier.add_argument("--subject-name", required=True)
    verifier.add_argument("--subject-digest", required=True)
    verifier.add_argument("--predicate-type", required=True)
    release_check = commands.add_parser("verify-release-set")
    release_check.add_argument("--envelope", type=Path, required=True)
    release_check.add_argument("--digest", required=True)
    release_check.add_argument("--sha", required=True)
    release_check.add_argument("--config-hash", required=True)
    adoption_check = commands.add_parser("verify-adoption")
    adoption_check.add_argument("--envelope", type=Path, required=True)
    adoption_check.add_argument("--digest", required=True)
    adoption_check.add_argument("--sha", required=True)
    adoption_check.add_argument("--workflow", default=TORQUE_RELEASE_WORKFLOW)
    adoption_check.add_argument("--run-id", type=int, required=True)
    adoption_check.add_argument("--run-attempt", type=int, required=True)
    release = commands.add_parser("release-set-predicate")
    release.add_argument("--sha", required=True)
    release.add_argument("--config-hash", required=True)
    release.add_argument("--run-id", type=int, required=True)
    release.add_argument("--run-attempt", type=int, required=True)
    for name in ("release-set-tag", "adoption-tag"):
        tag = commands.add_parser(name)
        if name == "release-set-tag":
            tag.add_argument("--subject-digest", required=True)
        else:
            tag.add_argument("--adoption-sha", required=True)
            tag.add_argument("--run-id", type=int, required=True)
            tag.add_argument("--run-attempt", type=int, required=True)
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = _parse_args(argv if argv is not None else sys.argv[1:])
    if args.command == "sign":
        secret = os.environ.get(SIGNING_KEY_ENV, "")
        if not secret:
            raise SignatureError(f"{SIGNING_KEY_ENV} is not set")
        private_key = load_private_key(secret.encode("utf-8"))
        if key_id(private_key.public_key()) not in pinned_public_keys():
            raise SignatureError("signing key does not match a pinned public key")
        try:
            predicate = json.loads(args.predicate_file.read_bytes())
        except json.JSONDecodeError as error:
            raise SignatureError("predicate file is not JSON") from error
        sys.stdout.buffer.write(
            sign(
                private_key,
                statement(args.subject_name, args.subject_digest, args.predicate_type, predicate),
            )
        )
    elif args.command == "verify":
        predicate = verify(
            args.envelope.read_bytes(),
            pinned_public_keys(),
            subject_name=args.subject_name,
            subject_digest=args.subject_digest,
            predicate_type=args.predicate_type,
        )
        sys.stdout.buffer.write(canonical_json(predicate) + b"\n")
    elif args.command == "verify-release-set":
        verify_release_set(
            args.envelope.read_bytes(),
            pinned_public_keys(),
            digest=args.digest,
            sha=args.sha,
            config_hash=args.config_hash,
        )
    elif args.command == "verify-adoption":
        verify_adoption(
            args.envelope.read_bytes(),
            pinned_public_keys(),
            digest=args.digest,
            sha=args.sha,
            workflow=args.workflow,
            run_id=args.run_id,
            run_attempt=args.run_attempt,
        )
    elif args.command == "release-set-predicate":
        sys.stdout.buffer.write(
            canonical_json(
                release_set_predicate(
                    sha=args.sha,
                    config_hash=args.config_hash,
                    run_id=args.run_id,
                    run_attempt=args.run_attempt,
                )
            )
            + b"\n"
        )
    elif args.command == "release-set-tag":
        print(release_set_signature_tag(args.subject_digest))
    else:
        print(adoption_signature_tag(args.adoption_sha, args.run_id, args.run_attempt))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (SignatureError, OSError) as error:
        print(f"release signature failed: {error}", file=sys.stderr)
        raise SystemExit(78) from error
