from __future__ import annotations

import json
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from profile_capabilities import (
    capabilities_to_api,
    parse_declared_capabilities,
    parse_launcher_hints,
    parse_vision_requires_mmproj,
)


class ModelProfileError(Exception):
    status_code = 500
    code = "MODEL_PROFILE_ERROR"


class UnknownModelProfileError(ModelProfileError):
    status_code = 400
    code = "UNKNOWN_MODEL_PROFILE"


class DisabledModelProfileError(ModelProfileError):
    status_code = 409
    code = "DISABLED_MODEL_PROFILE"


class UnavailableModelProfileError(ModelProfileError):
    status_code = 503
    code = "UNAVAILABLE_MODEL_PROFILE"


class BusinessRestoreUnavailableError(ModelProfileError):
    status_code = 503
    code = "BUSINESS_RESTORE_UNAVAILABLE"


@dataclass(frozen=True)
class ModelProfile:
    id: str
    display_name_ja: str
    backend: str
    served_alias: str
    enabled: bool
    manifest_path: str
    # None: the manifest does not say; never present an unknown as censored.
    censored: bool | None = None
    description_ja: str | None = None
    source_model_ref: str | None = None
    source_kind: str | None = None
    storage_location: str | None = None
    current_storage_location: str | None = None
    storage_status: str | None = None
    model_family: str | None = None
    format: str | None = None
    quantization: str | None = None
    expected_size_gb: float | None = None
    expected_cold_start_sec: int | None = None
    recommended: bool = False
    business_orchestration_eligible: bool = True
    canonical_names: tuple[str, ...] = ()
    legacy_names: tuple[str, ...] = ()
    declared_capabilities: tuple[str, ...] = ("text",)
    vision_requires_mmproj: bool = False
    launcher_hints: dict[str, str] = field(default_factory=dict)
    runtime_profile: dict[str, Any] = field(default_factory=dict)


def _string(value: Any) -> str | None:
    return value if isinstance(value, str) and value.strip() else None


def _string_list(value: Any) -> tuple[str, ...]:
    if not isinstance(value, list):
        return ()
    out: list[str] = []
    for item in value:
        if isinstance(item, str) and item.strip():
            out.append(item)
    return tuple(out)


def _number(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    return None


def _int(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    return None


def _object(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def load_model_profile_manifest(path: Path) -> ModelProfile:
    body = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(body, dict):
        raise ValueError(f"model profile manifest must be an object: {path}")

    profile_id = _string(body.get("modelProfileId")) or _string(body.get("id"))
    display_name = _string(body.get("displayNameJa"))
    backend = (_string(body.get("backend")) or "").lower()
    served_alias = _string(body.get("servedAlias")) or "system-prod-primary"
    if not profile_id:
        raise ValueError(f"model profile id is required: {path}")
    if not display_name:
        raise ValueError(f"displayNameJa is required: {path}")
    if backend not in {"green", "blue"}:
        raise ValueError(f"backend must be green or blue for {profile_id}: {backend}")

    vision_requires_mmproj = parse_vision_requires_mmproj(body, backend)
    declared_capabilities = parse_declared_capabilities(body, backend)
    launcher_hints = parse_launcher_hints(body)
    runtime_profile = _object(body.get("runtimeProfile"))

    return ModelProfile(
        id=profile_id,
        display_name_ja=display_name,
        backend=backend,
        served_alias=served_alias,
        enabled=bool(body.get("enabled", True)),
        censored=body["censored"] if isinstance(body.get("censored"), bool) else None,
        manifest_path=str(path),
        description_ja=_string(body.get("descriptionJa")),
        source_model_ref=_string(body.get("sourceModelRef")),
        source_kind=_string(body.get("sourceKind")),
        storage_location=_string(body.get("storageLocation")),
        current_storage_location=_string(body.get("currentStorageLocation")),
        storage_status=_string(body.get("storageStatus")),
        model_family=_string(body.get("modelFamily")),
        format=_string(body.get("format")),
        quantization=_string(body.get("quantization")),
        expected_size_gb=_number(body.get("expectedSizeGb")),
        expected_cold_start_sec=_int(body.get("expectedColdStartSec")),
        recommended=bool(body.get("recommended", False)),
        business_orchestration_eligible=bool(body.get("businessOrchestrationEligible", True)),
        canonical_names=_string_list(body.get("canonicalNames")),
        legacy_names=_string_list(body.get("legacyNames")),
        declared_capabilities=declared_capabilities,
        vision_requires_mmproj=vision_requires_mmproj,
        launcher_hints=launcher_hints,
        runtime_profile=runtime_profile,
    )


def _load_model_profiles(registry_root: str) -> tuple[list[ModelProfile], dict[str, str]]:
    root = Path(registry_root)
    if not root.exists():
        return [], {}
    from active_model_state import (business_switch_enabled, DEEPSEEK_PROFILE,
                                    business_ds41f_1214_switch_enabled, DS41F_1214_PROFILE,
                                    business_qwen38_switch_enabled, BUSINESS_QWEN38_PROFILE_ID)
    profiles: list[ModelProfile] = []
    errors: dict[str, str] = {}
    seen: set[str] = set()
    for manifest in sorted(root.glob("*/manifest.json")):
        if manifest.parent.name == DS41F_1214_PROFILE and not business_ds41f_1214_switch_enabled():
            continue
        if manifest.parent.name == BUSINESS_QWEN38_PROFILE_ID and not business_qwen38_switch_enabled():
            continue
        if manifest.parent.name == DEEPSEEK_PROFILE and not business_switch_enabled():
            continue
        profile_id = manifest.parent.name
        try:
            body = json.loads(manifest.read_text(encoding="utf-8"))
            if isinstance(body, dict):
                profile_id = _string(body.get("modelProfileId")) or _string(body.get("id")) or profile_id
            profile = load_model_profile_manifest(manifest)
        except (OSError, ValueError, TypeError, AttributeError):
            # Never emit manifest contents or exception messages: they may hold secrets.
            print("model profile manifest invalid: " + manifest.parent.name + "/manifest.json", file=sys.stderr)
            errors[profile_id] = "invalid model profile manifest"
            seen.add(profile_id)
            continue
        if profile.id in seen:
            errors[profile.id] = "ambiguous model profile id"
            print("model profile manifest ambiguous: " + manifest.parent.name + "/manifest.json", file=sys.stderr)
        seen.add(profile.id)
        if profile.id == DS41F_1214_PROFILE and not business_ds41f_1214_switch_enabled():
            continue
        if profile.id == BUSINESS_QWEN38_PROFILE_ID and not business_qwen38_switch_enabled():
            continue
        if profile.id == DEEPSEEK_PROFILE and not business_switch_enabled():
            continue
        profiles.append(profile)
    return [profile for profile in profiles if profile.id not in errors], errors


def load_model_profiles(registry_root: str) -> list[ModelProfile]:
    return _load_model_profiles(registry_root)[0]


def find_model_profile(registry_root: str, profile_id: str) -> ModelProfile:
    profiles, errors = _load_model_profiles(registry_root)
    if profile_id in errors:
        raise UnavailableModelProfileError(errors[profile_id] + ": " + profile_id)
    for profile in profiles:
        if profile.id == profile_id:
            return profile
    raise UnknownModelProfileError(f"unknown modelProfileId: {profile_id}")


def profile_storage_available(profile: ModelProfile) -> bool:
    candidates = [profile.current_storage_location, profile.storage_location]
    existing_candidates = [Path(p) for p in candidates if p]
    if not existing_candidates:
        return True
    return any(p.exists() for p in existing_candidates)


def validate_startable_profile(registry_root: str, profile_id: str) -> ModelProfile:
    profile = find_model_profile(registry_root, profile_id)
    if not profile.enabled:
        raise DisabledModelProfileError(f"modelProfileId is disabled: {profile_id}")
    if not profile_storage_available(profile):
        raise UnavailableModelProfileError(f"modelProfileId storage is unavailable: {profile_id}")
    return profile


def model_profile_to_api(profile: ModelProfile) -> dict[str, Any]:
    storage_available = profile_storage_available(profile)
    status = "available" if profile.enabled and storage_available else "unavailable"
    payload: dict[str, Any] = {
        "id": profile.id,
        "displayNameJa": profile.display_name_ja,
        "backend": profile.backend,
        "servedAlias": profile.served_alias,
        "recommended": profile.recommended,
        "businessOrchestrationEligible": profile.business_orchestration_eligible,
        "enabled": profile.enabled,
        "canonicalNames": list(profile.canonical_names),
        "legacyNames": list(profile.legacy_names),
        "status": status,
    }
    payload["declaredCapabilities"] = capabilities_to_api(profile.declared_capabilities)
    payload["visionRequiresMmproj"] = profile.vision_requires_mmproj
    if profile.launcher_hints:
        payload["launcherHints"] = dict(profile.launcher_hints)
    if profile.runtime_profile:
        payload["runtimeProfile"] = dict(profile.runtime_profile)

    optional = {
        "descriptionJa": profile.description_ja,
        "sourceModelRef": profile.source_model_ref,
        "sourceKind": profile.source_kind,
        "storageLocation": profile.storage_location,
        "currentStorageLocation": profile.current_storage_location,
        # Report the observed absence instead of the planned status the manifest declares.
        "storageStatus": profile.storage_status if storage_available else "missing",
        "censored": profile.censored,
        "modelFamily": profile.model_family,
        "format": profile.format,
        "quantization": profile.quantization,
        "expectedSizeGb": profile.expected_size_gb,
        "expectedColdStartSec": profile.expected_cold_start_sec,
    }
    for key, value in optional.items():
        if value is not None:
            payload[key] = value
    if status == "unavailable":
        payload["unavailableReasonJa"] = "モデルの保存先が見つからないか、無効化されています"
    return payload
