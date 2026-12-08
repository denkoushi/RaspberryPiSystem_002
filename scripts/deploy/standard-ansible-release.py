#!/usr/bin/env python3
"""Thin canonical launcher for the standard Ansible release playbook."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import secrets
import shlex
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
from collections.abc import Mapping, Sequence
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, NamedTuple

from release_artifact_contract import (
    GHCR_NAMESPACE,
    SOURCE_REPOSITORY,
    PI4_AGENT_SERVICES,
    SAFE_COMPOSE_PROJECT_RE,
    ReleaseSet,
    TORQUE_ADOPTION_PREDICATE_TYPE,
    TORQUE_PROTOCOL_VERSION,
    parse_release_set,
    validate_release_set,
)
from release_build_contract import build_config_hash, parse_contract_json
from torque_component_adoption import AdoptionError, validate_adoption_predicate
from rolling_release.attestation_environment import (
    PUBLIC_ATTESTATION_TOKEN,
    isolated_attestation_environment,
)
from controller_gh_verifier import resolve_attestation_verifier
from rolling_release.safe_diagnostics import summarize_release_journal

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts/ci"))
from classify_changes import classify_changes, parse_name_status_z, requires_complete_fleet_artifacts, signage_artifact_for_path

ANSIBLE = ROOT / "infrastructure/ansible"
PLAYBOOK = ANSIBLE / "playbooks/deploy-release-standard.yml"
COVERAGE_PLAYBOOK = ANSIBLE / "playbooks/release-agent-coverage-check.yml"
IMAGES_PLAYBOOK = ANSIBLE / "playbooks/release-agent-images-read.yml"
REMOTE_ROOT = Path("/opt/RaspberryPiSystem_002")
DEFAULT_INVENTORY = "infrastructure/ansible/inventory.yml"
RELEASE_ARTIFACTS_CONFIG = ANSIBLE / "group_vars/server/release-artifacts.yml"
UNIT_PREFIX = "raspi-standard-release-"
FULL_SHA = re.compile(r"^[0-9a-f]{40}$")
ARTIFACT_HISTORY_CAP = 20
SIGNAGE_IMAGE_REPOSITORY = f"{GHCR_NAMESPACE}/raspisys-pi3-signage"
RUN_ID = re.compile(r"^[0-9]{8}-[0-9]{6}-[0-9a-f]{6}$")
SAFE_BRANCH = re.compile(r"^(?![-./])(?!.*(?:\.\.|//|@\{|\.lock(?:/|$)))[A-Za-z0-9_./-]{1,255}$")
SAFE_USER = re.compile(r"^[a-z_][a-z0-9_-]{0,30}$")
SAFE_REMOTE_ROOT = re.compile(
    r"^/opt/RaspberryPiSystem_002(?:-[A-Za-z0-9][A-Za-z0-9._-]*)?$"
)
PROFILES = ("pi5", "pi4", "pi3")
PROFILE_GROUP = {"pi5": "server", "pi4": "kiosk", "pi3": "signage"}
TORQUE_CUTOVER_SERVICE = "torque-agent"
TORQUE_USB_ID = re.compile(r"^[0-9a-f]{4}$")
TORQUE_SERIAL = re.compile(r"^[A-Za-z0-9._-]{1,120}$")
TORQUE_LINK_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,126}-event-kbd$")
TORQUE_DEVICE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,126}$")
TORQUE_BLUETOOTH_UNIQ = re.compile(r"^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$")
TORQUE_URL = re.compile(r"^https?://[^\s{}]+$")
TORQUE_URL_VARIABLE = re.compile(r"^\{\{\s*[A-Za-z_][A-Za-z0-9_.]*\s*\}\}$")
OPTIONAL_HOST_CONNECT_TIMEOUT_SECONDS = 3.0
AGENT_GUARD_PREFIX = "[agent-guard] "
# Copied Ansible output must never look like the launcher's own "[agent-guard] stop {...}" line.
AGENT_GUARD_COPY_PREFIX = AGENT_GUARD_PREFIX + "| "
AGENT_GUARD_TIMEOUT_SECONDS = 300
# Grace between SIGTERM and SIGKILL on time-out: Ansible's own SIGTERM handling stops its setsid() workers.
AGENT_GUARD_TERM_GRACE_SECONDS = 10
AGENT_IMAGES_INVENTORY_SECONDS = 60
AGENT_IMAGES_CLEANUP_SECONDS = 40  # kill-after 10 plus ssh and cleanup margin
SAFE_INVENTORY_HOST = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,252}$")


def split_limit(limit: str) -> list[str]:
    """The names in a --limit pattern (separated by ':' or ',')."""
    return re.split(r"[:,]", limit)


def exact_host_names(limit: str | None) -> list[str] | None:
    """The --limit names when it is a non-empty list of distinct exact host names, else None."""
    names = split_limit(limit) if limit else []
    if not names or any(not SAFE_INVENTORY_HOST.fullmatch(name) for name in names) or len(set(names)) != len(names):
        return None
    return names


def safe_result_host(host: Any) -> bool:
    """An inventory host name that is also safe as a guard result file name."""
    return isinstance(host, str) and bool(SAFE_INVENTORY_HOST.fullmatch(host)) and ".." not in host


OPTIONAL_ADDRESS_ALIASES = {
    "kiosk_ip": "raspberrypi4_ip",
    "signage_ip": "raspberrypi3_ip",
}
OPTIONAL_ADDRESS_ALIAS = re.compile(r"^\{\{\s*(kiosk_ip|signage_ip)\s*\}\}$")
OPTIONAL_NETWORK_ADDRESS = re.compile(
    r"^\{\{\s*current_network\.([A-Za-z0-9_]+)\s*\|\s*"
    r"default\(local_network\.\1\)\s*\}\}$"
)
RETIRED = {
    "--approve", "--cancel", "--preflight-only", "--release-scope",
    "--signage-oci-digest", "--signage-source-sha",
    "--signage-artifact-sha256", "--signage-manifest-sha256",
    "--signage-payload-digest", "--readiness-admission-json",
}


class UsageError(RuntimeError):
    pass


class ReleaseArtifacts(NamedTuple):
    api: str
    web: str
    torque_agent: str | None
    torque_protocol_version: int | None
    agent_services: tuple[str, ...] = PI4_AGENT_SERVICES


class TorqueCutoverPlan(NamedTuple):
    """One verified, run-scoped component plan shared by every selected host."""

    source_sha: str
    run_id: str
    hosts: tuple[str, ...]
    api_image: str
    web_image: str
    torque_image: str
    protocol_version: int

    def ansible_variables(self) -> dict[str, Any]:
        return {
            "release_torque_cutover_hosts": list(self.hosts),
            "release_kiosk_service_allowlist": [TORQUE_CUTOVER_SERVICE],
            "release_kiosk_torque_image": self.torque_image,
            "release_torque_protocol_version": self.protocol_version,
        }

    def journal_event(self) -> dict[str, Any]:
        return {
            "event": "release-set-v2-prepared",
            "releaseSha": self.source_sha,
            "runId": self.run_id,
            "protocol": {"name": "torque-ownership", "version": self.protocol_version},
            "images": {
                "api": self.api_image,
                "web": self.web_image,
                "torqueAgent": self.torque_image,
            },
            "targets": [
                {"host": host, "component": TORQUE_CUTOVER_SERVICE}
                for host in self.hosts
            ],
        }


class Parser(argparse.ArgumentParser):
    def error(self, message: str) -> None:
        raise UsageError(message)


def run(
    command: Sequence[str], *, check: bool = True, env: dict[str, str] | None = None, timeout: float | None = None,
) -> subprocess.CompletedProcess[str]:
    result = subprocess.run(command, cwd=ROOT, env=env, text=True, capture_output=True, check=False, timeout=timeout)
    if check and result.returncode:
        raise RuntimeError((result.stderr or result.stdout or f"command failed: {command[0]}").strip())
    return result


def parser() -> Parser:
    value = Parser(prog="update-all-clients.sh")
    value.add_argument("branch_positional", nargs="?")
    value.add_argument("inventory_positional", nargs="?")
    value.add_argument("--branch")
    value.add_argument("--inventory")
    value.add_argument("--limit", default="")
    value.add_argument("--full-fleet", action="store_true")
    value.add_argument("--first-install", action="store_true", help="install an empty Pi4 kiosk; requires exact kiosk host names")
    value.add_argument("--print-plan", action="store_true")
    value.add_argument("--detach", action="store_true")
    value.add_argument("--torque-cutover", action="store_true")
    value.add_argument("--skip-kiosk-notice", action="store_true", help="emergency: restart Pi4 kiosk browsers without the save-work notice")
    value.add_argument("--hermes-search-trial-maintenance", choices=("on", "off"))
    value.add_argument("--allow-agent-skip", help="HOST:AGENT:SHA:PROJECT,... Pi4 agents this release may leave at the confirmed running version")
    value.add_argument("--allow-agent-skip-sha", help="the release SHA the confirmation was made for")
    value.add_argument("--agent-images", action="store_true", help="read-only: show the agent containers of the --limit Pi4 kiosks")
    value.add_argument("--status")
    value.add_argument("--execute-standard-route", action="store_true", help=argparse.SUPPRESS)
    value.add_argument("--release-artifact-sha", help=argparse.SUPPRESS)
    value.add_argument("--signage-artifact-sha", help=argparse.SUPPRESS)
    value.add_argument("--sha", help=argparse.SUPPRESS)
    value.add_argument("--run-id", help=argparse.SUPPRESS)
    value.add_argument("--profiles", help=argparse.SUPPRESS)
    return value


def parse_arguments(argv: Sequence[str]) -> argparse.Namespace:
    for token in argv:
        option = token.split("=", 1)[0]
        if option in RETIRED:
            raise UsageError(f"{option} is unsupported by the standard Ansible route")
    args = parser().parse_args(argv)
    if args.agent_images:
        others = (
            args.branch_positional, args.inventory_positional, args.branch, args.full_fleet, args.first_install,
            args.print_plan, args.detach, args.torque_cutover, args.skip_kiosk_notice,
            args.hermes_search_trial_maintenance, args.status, args.execute_standard_route,
            args.release_artifact_sha, args.signage_artifact_sha is not None, args.sha, args.run_id, args.profiles,
            args.allow_agent_skip is not None, args.allow_agent_skip_sha is not None,
        )
        if any(others):
            raise UsageError("--agent-images accepts only --limit and --inventory")
        if exact_host_names(args.limit) is None:
            raise UsageError("--agent-images requires --limit with exact Pi4 kiosk host names")
        args.inventory = args.inventory or DEFAULT_INVENTORY
        return args
    for name in ("branch", "inventory"):
        positional = getattr(args, f"{name}_positional")
        explicit = getattr(args, name)
        if positional and explicit and positional != explicit:
            raise UsageError(f"conflicting {name} values")
        setattr(args, name, explicit or positional)
    if args.full_fleet and args.limit:
        raise UsageError("--full-fleet cannot be combined with --limit")
    if args.first_install:
        if args.full_fleet or not args.limit or args.torque_cutover or args.hermes_search_trial_maintenance:
            raise UsageError("--first-install requires exact Pi4 kiosk --limit hosts; full-fleet and other mutation modes are forbidden")
        if exact_host_names(args.limit) is None:
            raise UsageError("--first-install --limit must be an exact host or colon/comma-separated host list; patterns are forbidden")
    if (args.allow_agent_skip is None) != (args.allow_agent_skip_sha is None):
        raise UsageError("--allow-agent-skip and --allow-agent-skip-sha must be given together")
    if args.allow_agent_skip is not None and not args.status:
        if args.full_fleet or args.first_install or args.torque_cutover or args.hermes_search_trial_maintenance:
            raise UsageError("--allow-agent-skip cannot be combined with --full-fleet, --first-install, --torque-cutover or Hermes maintenance")
        if exact_host_names(args.limit) is None:
            raise UsageError("--allow-agent-skip requires --limit to be an exact host name list")
        if not FULL_SHA.fullmatch(args.allow_agent_skip_sha):
            raise UsageError("--allow-agent-skip-sha must be a full 40-hex SHA")
        parse_agent_skip(args.allow_agent_skip)
    if args.hermes_search_trial_maintenance and args.limit != "raspberrypi5":
        raise UsageError("Hermes search trial maintenance requires an exact --limit raspberrypi5")
    if args.hermes_search_trial_maintenance and (args.full_fleet or args.torque_cutover):
        raise UsageError("Hermes search trial maintenance cannot be combined with full-fleet or torque cutover")
    if args.print_plan and args.detach:
        raise UsageError("--print-plan cannot be combined with --detach")
    if args.release_artifact_sha is not None and (not args.execute_standard_route or not FULL_SHA.fullmatch(args.release_artifact_sha)):
        raise UsageError("--release-artifact-sha requires --execute-standard-route and a full 40-hex SHA")
    if args.signage_artifact_sha is not None and (not args.execute_standard_route or not FULL_SHA.fullmatch(args.signage_artifact_sha)):
        raise UsageError("--signage-artifact-sha requires --execute-standard-route and a full 40-hex SHA")
    if args.status:
        if any((args.branch, args.limit, args.full_fleet, args.print_plan, args.detach, args.torque_cutover, args.first_install, args.skip_kiosk_notice, args.hermes_search_trial_maintenance, args.execute_standard_route, args.allow_agent_skip is not None, args.allow_agent_skip_sha is not None)):
            raise UsageError("--status accepts only RUN_ID and optional --inventory")
        if not RUN_ID.fullmatch(args.status):
            raise UsageError("run ID must use YYYYMMDD-HHMMSS-<6 lowercase hex>")
        args.inventory = args.inventory or DEFAULT_INVENTORY
        return args
    if not args.branch or not args.inventory:
        raise UsageError("branch and inventory are required")
    if not SAFE_BRANCH.fullmatch(args.branch) or args.branch.endswith((".", "/")):
        raise UsageError("branch is not a safe Git branch name")
    if args.torque_cutover and (args.full_fleet or not args.limit):
        raise UsageError("--torque-cutover requires an exact --limit and cannot use --full-fleet")
    if not args.execute_standard_route and not args.print_plan and not (args.limit or args.full_fleet):
        raise UsageError("mutation requires explicit --limit PATTERN or --full-fleet")
    if args.execute_standard_route:
        profiles = tuple((args.profiles or "").split(","))
        if not (args.limit or args.full_fleet):
            raise UsageError("internal mutation requires explicit --limit or --full-fleet")
        if not args.sha or not FULL_SHA.fullmatch(args.sha) or not args.run_id or not RUN_ID.fullmatch(args.run_id):
            raise UsageError("internal standard route identity is malformed")
        if not profiles or any(item not in PROFILES for item in profiles) or len(set(profiles)) != len(profiles):
            raise UsageError("internal standard route profiles are malformed")
    elif args.sha or args.run_id or args.profiles:
        raise UsageError("internal standard route options are not public")
    args.release_artifact_sha = args.release_artifact_sha or args.sha
    args.signage_artifact_sha = args.signage_artifact_sha or args.sha
    return args


def inventory_path(value: str) -> tuple[Path, str]:
    candidate = Path(value)
    candidate = candidate if candidate.is_absolute() else ROOT / candidate
    resolved = candidate.resolve(strict=True)
    if (
        candidate.is_symlink()
        or not resolved.is_file()
        or resolved.suffix != ".yml"
        or not resolved.is_relative_to(ANSIBLE)
    ):
        raise UsageError("inventory must be a regular YAML file in infrastructure/ansible")
    return resolved, resolved.relative_to(ROOT).as_posix()


TRISTATE_RELEASE_SWITCHES = frozenset({"PI5_GATEWAY_RECREATE", "PI5_CGROUP_MEMORY_ENABLE"})


def validate_tristate(name: str, value: str) -> str:
    if value not in {"", "true", "false"}:
        raise UsageError(f"{name} must be true, false, or empty")
    return value


def tristate_environment(name: str) -> dict[str, str]:
    return {name: validate_tristate(name, os.environ.get(name, ""))}


def gateway_recreate_environment() -> dict[str, str]:
    return tristate_environment("PI5_GATEWAY_RECREATE")


def cgroup_memory_environment() -> dict[str, str]:
    return tristate_environment("PI5_CGROUP_MEMORY_ENABLE")


def ansible_environment() -> dict[str, str]:
    environment = os.environ.copy()
    environment["ANSIBLE_CONFIG"] = str(ANSIBLE / "ansible.cfg")
    return environment


def inventory_document(path: Path, limit: str = "", timeout: float | None = None) -> dict[str, Any]:
    command = ["ansible-inventory", "-i", str(path), "--list"]
    if limit:
        command.extend(["--limit", limit])
    try:
        value = json.loads(run(command, env=ansible_environment(), timeout=timeout).stdout)
    except subprocess.TimeoutExpired:
        raise RuntimeError(f"reading the inventory exceeded {timeout:g} seconds") from None
    except json.JSONDecodeError as error:
        raise RuntimeError("ansible-inventory returned malformed JSON") from error
    if not isinstance(value, dict):
        raise RuntimeError("ansible-inventory returned no inventory object")
    return value


def selected_profiles(document: dict[str, Any]) -> tuple[tuple[str, tuple[str, ...]], ...]:
    hostvars = document.get("_meta", {}).get("hostvars", {})
    selected = set(hostvars) if isinstance(hostvars, dict) else set()
    result = []
    supported: set[str] = set()
    for profile in PROFILES:
        hosts = document.get(PROFILE_GROUP[profile], {}).get("hosts", [])
        members = set(hosts) if isinstance(hosts, list) else set()
        supported.update(members)
        chosen = tuple(host for host in hosts if host in selected)
        if chosen:
            result.append((profile, chosen))
    if not selected:
        raise UsageError("target selection matched no hosts")
    if selected - supported:
        raise UsageError("target selection includes hosts outside server/kiosk/signage")
    return tuple(result)


def validate_first_install_selection(
    args: argparse.Namespace,
    document: dict[str, Any],
    selection: tuple[tuple[str, tuple[str, ...]], ...],
) -> None:
    if not getattr(args, "first_install", False):
        return
    hosts = split_limit(args.limit)
    selected = {host for _profile, members in selection for host in members}
    if (
        tuple(profile for profile, _hosts in selection) != ("pi4",)
        or set(hosts) != selected
        or any(host in document for host in hosts)
    ):
        raise UsageError("--first-install accepts exact Pi4 kiosk host names only, never Pi5, signage, groups or patterns")


def validate_torque_cutover_selection(
    document: dict[str, Any],
    selection: tuple[tuple[str, tuple[str, ...]], ...],
) -> None:
    profiles = tuple(profile for profile, _hosts in selection)
    if profiles != ("pi5", "pi4"):
        raise UsageError("--torque-cutover requires exactly the Pi5 server and torque-enabled Pi4 kiosks")
    hostvars = document.get("_meta", {}).get("hostvars", {})
    pi4_hosts = selection[1][1]
    if not isinstance(hostvars, dict) or any(
        not torque_cutover_capable(hostvars.get(host)) for host in pi4_hosts
    ):
        raise UsageError(
            "--torque-cutover requires every explicitly selected Pi4 to have complete torque-agent inventory capability"
        )


def torque_cutover_capable(values: object) -> bool:
    if not isinstance(values, dict):
        return False
    adapter = values.get("torque_agent_bluetooth_adapter")
    devices = values.get("torque_agent_hid_devices")
    links = values.get("torque_agent_hid_links")
    browser_origins = values.get("torque_agent_browser_origins", [])
    local_port = values.get("torque_agent_local_port", 7073)
    heartbeat_ttl = values.get("torque_agent_heartbeat_ttl_seconds", 8)
    if not isinstance(adapter, dict) or not isinstance(devices, list) or not devices:
        return False
    if not isinstance(links, list) or not links:
        return False
    device_paths = {
        device.get("path")
        for device in devices
        if isinstance(device, dict)
        and isinstance(device.get("path"), str)
        and device["path"].startswith("/dev/input/by-id/")
        and device.get("parserProfile") == "cem3-btla-hogp-v1"
        and isinstance(device.get("serialNumber"), str)
        and TORQUE_SERIAL.fullmatch(device["serialNumber"])
    }
    if len(device_paths) != len(devices):
        return False
    links_complete = all(
        isinstance(link, dict)
        and isinstance(link.get("link_name"), str)
        and TORQUE_LINK_NAME.fullmatch(link["link_name"])
        and isinstance(link.get("name"), str)
        and TORQUE_DEVICE_NAME.fullmatch(link["name"])
        and isinstance(link.get("uniq"), str)
        and TORQUE_BLUETOOTH_UNIQ.fullmatch(link["uniq"])
        and isinstance(link.get("vendor_id"), str)
        and TORQUE_USB_ID.fullmatch(link["vendor_id"])
        and isinstance(link.get("product_id"), str)
        and TORQUE_USB_ID.fullmatch(link["product_id"])
        and f"/dev/input/by-id/{link['link_name']}" in device_paths
        for link in links
    )
    return bool(
        values.get("torque_agent_enabled") is True
        and values.get("torque_connection_lease_enabled") is True
        and isinstance(values.get("torque_agent_api_base_url"), str)
        and torque_inventory_url(values["torque_agent_api_base_url"])
        and isinstance(values.get("torque_agent_client_key"), str)
        and values["torque_agent_client_key"]
        and values.get("torque_agent_tls_verify_mode", "system") in {"system", "insecure"}
        and isinstance(local_port, int)
        and not isinstance(local_port, bool)
        and 0 < local_port < 65536
        and isinstance(heartbeat_ttl, int)
        and not isinstance(heartbeat_ttl, bool)
        and heartbeat_ttl > 0
        and isinstance(browser_origins, list)
        and all(
            isinstance(origin, str) and torque_inventory_url(origin)
            for origin in browser_origins
        )
        and isinstance(adapter.get("usb_vendor_id"), str)
        and TORQUE_USB_ID.fullmatch(adapter["usb_vendor_id"])
        and isinstance(adapter.get("usb_product_id"), str)
        and TORQUE_USB_ID.fullmatch(adapter["usb_product_id"])
        and links_complete
    )


def torque_inventory_url(value: str) -> bool:
    # ansible-inventory retains safe nested variable references; the shared
    # runtime role validates the fully rendered URL before any kiosk is stopped.
    return bool(TORQUE_URL.fullmatch(value) or TORQUE_URL_VARIABLE.fullmatch(value))


def resolve_optional_host_address(values: dict[str, Any], address: str) -> str:
    alias = OPTIONAL_ADDRESS_ALIAS.fullmatch(address)
    network = OPTIONAL_NETWORK_ADDRESS.fullmatch(address)
    if not alias and not network:
        return address

    key = OPTIONAL_ADDRESS_ALIASES[alias.group(1)] if alias else network.group(1)
    mode = values.get("network_mode")
    local = values.get("local_network")
    tailscale = values.get("tailscale_network")
    if (
        mode not in ("local", "tailscale")
        or not isinstance(local, dict)
        or not isinstance(tailscale, dict)
    ):
        return address
    selected = local if mode == "local" else tailscale
    candidate = selected.get(key, local.get(key))
    return candidate if isinstance(candidate, str) else address


def optional_host_endpoint(document: dict[str, Any], host: str) -> tuple[str, int]:
    values = document.get("_meta", {}).get("hostvars", {}).get(host, {})
    address = values.get("ansible_host", host)
    if isinstance(address, str):
        address = resolve_optional_host_address(values, address)
    port = values.get("ansible_port", 22)
    if (
        not SAFE_INVENTORY_HOST.fullmatch(host)
        or not isinstance(address, str)
        or not address
        or address != address.strip()
        or any(character.isspace() for character in address)
        or "{" in address
        or "}" in address
    ):
        raise UsageError(f"optional host {host!r} has an unresolved SSH address")
    if isinstance(port, str) and port.isdecimal():
        port = int(port)
    if not isinstance(port, int) or not 1 <= port <= 65535:
        raise UsageError(f"optional host {host!r} has a malformed SSH port")
    return address, port


def preflight_optional_hosts(
    document: dict[str, Any],
    selection: tuple[tuple[str, tuple[str, ...]], ...],
    *,
    connector: Any = socket.create_connection,
) -> tuple[tuple[tuple[str, tuple[str, ...]], ...], tuple[dict[str, str], ...]]:
    """Keep Pi5 mandatory and probe each optional terminal exactly once."""
    reachable: list[tuple[str, tuple[str, ...]]] = []
    excluded: list[dict[str, str]] = []
    for profile, hosts in selection:
        if profile == "pi5":
            reachable.append((profile, hosts))
            continue
        profile_hosts: list[str] = []
        for host in hosts:
            address, port = optional_host_endpoint(document, host)
            try:
                connection = connector(
                    (address, port), timeout=OPTIONAL_HOST_CONNECT_TIMEOUT_SECONDS
                )
            except OSError:
                excluded.append(
                    {"host": host, "profile": profile, "reason": "tcp-unreachable"}
                )
            else:
                connection.close()
                profile_hosts.append(host)
        if profile_hosts:
            reachable.append((profile, tuple(profile_hosts)))
    return tuple(reachable), tuple(excluded)


def exact_host_limit(
    selection: tuple[tuple[str, tuple[str, ...]], ...]
) -> str:
    hosts = [host for _profile, members in selection for host in members]
    if not hosts or any(not SAFE_INVENTORY_HOST.fullmatch(host) for host in hosts):
        raise UsageError("reachable target selection is empty or malformed")
    return ":".join(hosts)


def server_connection(document: dict[str, Any]) -> tuple[str, str, int]:
    hosts = document.get("server", {}).get("hosts", [])
    if not isinstance(hosts, list) or len(hosts) != 1:
        raise UsageError("inventory must contain exactly one Pi5 server executor")
    values = document.get("_meta", {}).get("hostvars", {}).get(hosts[0], {})
    host = values.get("deploy_executor_host")
    user, port = values.get("ansible_user"), values.get("ansible_port", 22)
    if (
        not isinstance(host, str)
        or not host
        or host != host.strip()
        or any(character.isspace() for character in host)
        or "{" in host
        or "}" in host
        or not isinstance(user, str)
        or not SAFE_USER.fullmatch(user)
    ):
        raise UsageError("Pi5 SSH identity is unresolved or malformed")
    if not isinstance(port, int) or not 1 <= port <= 65535:
        raise UsageError("Pi5 SSH port is malformed")
    return host, user, port


def server_release_root(document: dict[str, Any]) -> Path:
    hosts = document.get("server", {}).get("hosts", [])
    if not isinstance(hosts, list) or len(hosts) != 1:
        raise UsageError("inventory must contain exactly one Pi5 server executor")
    values = document.get("_meta", {}).get("hostvars", {}).get(hosts[0], {})
    value = values.get("release_remote_root", str(REMOTE_ROOT))
    if not isinstance(value, str) or not SAFE_REMOTE_ROOT.fullmatch(value):
        raise UsageError("Pi5 release remote root is unresolved or malformed")
    return Path(value)


def resolve_sha(branch: str) -> str:
    output = run(["git", "ls-remote", "--exit-code", "origin", f"refs/heads/{branch}"]).stdout.splitlines()
    if len(output) != 1 or not FULL_SHA.fullmatch(output[0].split()[0]):
        raise RuntimeError("branch did not resolve to one remote commit")
    sha = output[0].split()[0]
    if run(["git", "rev-parse", "HEAD"]).stdout.strip() != sha:
        raise UsageError("local checkout must match the selected remote branch SHA")
    return sha


def config_hash(sha: str, inventory: Path) -> str:
    with tempfile.TemporaryDirectory(prefix="standard-release-contract-") as directory:
        contract = Path(directory) / "contract.json"
        run([str(ROOT / "scripts/ci/render-release-build-contract.sh"), "--inventory", str(inventory), "--sha", sha, "--output", str(contract)])
        return build_config_hash(parse_contract_json(contract.read_text(encoding="utf-8"), sha))


def image_free_changes(artifact_sha: str, sha: str) -> list[str]:
    diff = run(["git", "diff", "--name-status", "-z", artifact_sha, sha]).stdout
    changes = parse_name_status_z(diff.encode("utf-8", "surrogateescape"))
    result = classify_changes(changes)
    paths = sorted({change.path for change in changes})
    if any(result[key] for key in (
        "releasePair", "dockerApi", "dockerWeb", "torqueComposition",
        "pi4AgentServices", "failClosedReasons",
    )) or any(requires_complete_fleet_artifacts(path) for path in paths):
        raise RuntimeError(f"artifact candidate {artifact_sha} is not image-free: {', '.join(paths)}")
    return paths


def require_pi5_fallback(profiles: tuple[str, ...], *, torque_cutover: bool = False, first_install: bool = False) -> None:
    if profiles != ("pi5",) or torque_cutover or first_install:
        raise RuntimeError("release artifact fallback is Pi5-only; unavailable for Pi4/Pi3, torque cutover or first-install")


def resolve_release_artifact_sha(
    sha: str, inventory: Path, profiles: tuple[str, ...], *,
    torque_cutover: bool = False, first_install: bool = False, cap: int = ARTIFACT_HISTORY_CAP,
) -> tuple[str, dict[str, Any] | None]:
    def exists(candidate: str) -> bool:
        suffix = "-torque-v2" if torque_cutover else ""
        reference = f"{GHCR_NAMESPACE}/raspisys-release-set:{candidate}-{config_hash(candidate, inventory)}{suffix}"
        result = run(["docker", "manifest", "inspect", reference], check=False)
        if result.returncode == 0:
            return True
        if not re.search(r"manifest unknown|not found", result.stderr, re.IGNORECASE):
            raise RuntimeError(f"cannot inspect release set for {candidate}: {result.stderr.strip()}")
        return False

    if exists(sha):
        return sha, None
    require_pi5_fallback(profiles, torque_cutover=torque_cutover, first_install=first_install)
    candidates = run(["git", "rev-list", "--first-parent", f"--max-count={cap}", sha]).stdout.splitlines()
    checked = 0
    for candidate in candidates:
        if candidate == sha:
            continue
        checked += 1
        paths = image_free_changes(candidate, sha)
        if exists(candidate):
            return candidate, {
                "reason": f"head {sha} has no signed release set; changes since {candidate} are image-free (docs only)",
                "candidatesChecked": checked,
                "changedPaths": paths,
            }
    raise RuntimeError(f"no ancestor release set found within first-parent cap {cap} for {sha} ({checked} candidates checked)")


def verify_release_artifact_sha(args: argparse.Namespace, profiles: tuple[str, ...]) -> str:
    artifact_sha = getattr(args, "release_artifact_sha", None) or args.sha
    if not FULL_SHA.fullmatch(artifact_sha):
        raise RuntimeError("release artifact SHA must be a full 40-hex SHA")
    if artifact_sha != args.sha:
        require_pi5_fallback(profiles, torque_cutover=bool(getattr(args, "torque_cutover", False)), first_install=bool(getattr(args, "first_install", False)))
        require_artifact_ancestor(artifact_sha, args.sha, "release artifact")
        image_free_changes(artifact_sha, args.sha)
    return artifact_sha


def require_artifact_ancestor(artifact_sha: str, sha: str, label: str) -> None:
    if run(["git", "cat-file", "-e", f"{artifact_sha}^{{commit}}"], check=False).returncode:
        run(["git", "fetch", "--no-tags", "origin", artifact_sha])
    if run(["git", "merge-base", "--is-ancestor", artifact_sha, sha], check=False).returncode:
        raise RuntimeError(f"{label} {artifact_sha} is not an ancestor of {sha}")


def signage_free_changes(artifact_sha: str, sha: str) -> list[str]:
    # Count renames as a deletion and an addition so both paths are classified.
    diff = run(["git", "diff", "--name-status", "-z", "--no-renames", artifact_sha, sha]).stdout
    paths = sorted({change.path for change in parse_name_status_z(diff.encode("utf-8", "surrogateescape"))})
    affected = [path for path in paths if signage_artifact_for_path(path)]
    if affected:
        raise RuntimeError(f"signage artifact candidate {artifact_sha} changes signage inputs: {', '.join(affected)}")
    return paths


def require_signage_fallback(*, torque_cutover: bool, first_install: bool) -> None:
    if torque_cutover or first_install:
        raise RuntimeError("signage artifact fallback is unavailable for torque cutover or first-install")


def resolve_signage_artifact_sha(
    sha: str, *, torque_cutover: bool = False, first_install: bool = False,
) -> tuple[str, dict[str, Any] | None]:
    def exists(candidate: str) -> bool:
        reference = f"{SIGNAGE_IMAGE_REPOSITORY}:{candidate}"
        result = run(["docker", "manifest", "inspect", reference], check=False)
        if result.returncode == 0:
            return True
        error = result.stderr.strip()
        if re.fullmatch(r"(?:manifest unknown|not found)(?:: [^\n]*)?", error, re.IGNORECASE):
            return False
        if error.lower() == f"no such manifest: {reference}":
            # Docker can collapse auth and HTTP errors into "no such manifest".
            diagnosis = run(["docker", "--debug", "manifest", "inspect", reference], check=False)
            if diagnosis.returncode == 0:
                return True
            causes = re.findall(r"continuing on error \([^)]+\) ([^\n]+)", diagnosis.stderr)
            if diagnosis.stderr.strip().lower().endswith(error.lower()) and causes and all(
                re.match(r'(?:manifest unknown|not found)(?=[:\s"]|$)', cause, re.IGNORECASE)
                for cause in causes
            ):
                return False
            raise RuntimeError(f"cannot confirm missing signage image for {candidate}; registry error: {error}")
        raise RuntimeError(f"cannot inspect signage image for {candidate}: {error}")

    if exists(sha):
        return sha, None
    require_signage_fallback(torque_cutover=torque_cutover, first_install=first_install)
    candidates = run(["git", "rev-list", "--first-parent", f"--max-count={ARTIFACT_HISTORY_CAP}", sha]).stdout.splitlines()
    checked = 0
    for candidate in candidates[1:]:
        checked += 1
        if exists(candidate):
            paths = signage_free_changes(candidate, sha)
            return candidate, {
                "reason": f"head {sha} has no signage image; changes since {candidate} leave signage inputs unchanged",
                "candidatesChecked": checked,
                "changedPaths": paths,
            }
    raise RuntimeError(f"no ancestor signage image found within first-parent cap {ARTIFACT_HISTORY_CAP} for {sha} ({checked} candidates checked)")


def verify_signage_artifact_sha(args: argparse.Namespace) -> str:
    artifact_sha = getattr(args, "signage_artifact_sha", None) or args.sha
    if not FULL_SHA.fullmatch(artifact_sha):
        raise RuntimeError("signage artifact SHA must be a full 40-hex SHA")
    if artifact_sha != args.sha:
        require_signage_fallback(torque_cutover=bool(getattr(args, "torque_cutover", False)), first_install=bool(getattr(args, "first_install", False)))
        require_artifact_ancestor(artifact_sha, args.sha, "signage artifact")
        signage_free_changes(artifact_sha, args.sha)
    return artifact_sha


def image_plan(
    sha: str,
    profiles: tuple[str, ...],
    build_hash: str = "",
    *,
    torque_cutover: bool = False,
    agent_services: Sequence[str] | None = None,
    release_artifact_sha: str | None = None,
    signage_artifact_sha: str | None = None,
) -> dict[str, Any]:
    artifact_sha = release_artifact_sha or sha
    result: dict[str, Any] = {}
    if "pi5" in profiles:
        suffix = build_hash[:16]
        result["pi5"] = [f"{GHCR_NAMESPACE}/raspisys-api:{artifact_sha}-{suffix}", f"{GHCR_NAMESPACE}/raspisys-web:{artifact_sha}-{suffix}"]
    if "pi4" in profiles:
        selected_agents = tuple(
            ((TORQUE_CUTOVER_SERVICE,) if torque_cutover else PI4_AGENT_SERVICES)
            if agent_services is None
            else agent_services
        )
        if any(service not in PI4_AGENT_SERVICES for service in selected_agents) or len(set(selected_agents)) != len(selected_agents):
            raise UsageError("Pi4 agent service selection is malformed")
        if torque_cutover:
            if selected_agents != (TORQUE_CUTOVER_SERVICE,):
                raise UsageError("torque cutover requires exactly ['torque-agent']")
            result["pi4"] = [f"release-set-v2:{sha}:torque-agent"]
        else:
            result["pi4"] = [
                f"{GHCR_NAMESPACE}/raspisys-{service.removesuffix('-agent')}-agent:{sha}"
                for service in selected_agents
            ]
    if "pi3" in profiles:
        result["pi3"] = [f"{SIGNAGE_IMAGE_REPOSITORY}:{signage_artifact_sha or sha}"]
    return result


def ansible_argv(
    inventory: str,
    limit: str,
    profiles: tuple[str, ...],
    variables: dict[str, Any],
    listing: str = "",
    *,
    torque_cutover: bool = False,
) -> list[str]:
    tags = (("torque-cutover",) + profiles) if torque_cutover else profiles
    command = ["ansible-playbook", "-i", inventory, str(PLAYBOOK), "--tags", ",".join(tags), "--extra-vars", json.dumps(variables, sort_keys=True, separators=(",", ":"))]
    if limit:
        command.extend(["--limit", limit])
    if listing:
        command.append(listing)
    return command


def pi4_failure_cleanup_argv(
    inventory: str, limit: str, profiles: tuple[str, ...], run_id: str,
    *, torque_cutover: bool = False,
) -> list[str] | None:
    if torque_cutover or "pi4" not in profiles:
        return None
    command = [
        "ansible-playbook", "-i", inventory,
        str(ANSIBLE / "playbooks/release-pi4-failure-cleanup.yml"),
        "--extra-vars", json.dumps({"release_run_id": run_id}),
    ]
    if limit:
        command.extend(["--limit", limit])
    return command


PLAN_IMAGE_REGISTRY = "ghcr.io"


def unpublished_plan_images(document: Mapping[str, Any]) -> list[str]:
    """Return planned registry images that do not exist yet.

    On 2026-10-01 a plan listed ``raspisys-pi3-signage:<sha>`` for a commit whose CI had published
    no Signage artifact, and the release failed at resolution time. Checking
    here keeps that failure in the read-only step.
    """

    missing: list[str] = []
    for entry in document.get("executionOrder", []):
        for reference in entry.get("images", []):
            # Compare the registry host exactly; a torque cutover plan carries
            # a "release-set-v2:..." placeholder that is not a registry image.
            registry, separator, _repository = str(reference).partition("/")
            if not separator or registry != PLAN_IMAGE_REGISTRY:
                continue
            if run(["docker", "manifest", "inspect", str(reference)], check=False).returncode:
                missing.append(str(reference))
    return missing


def release_variables(
    args: argparse.Namespace,
    *,
    sha: str,
    artifact_sha: str,
    run_id: str,
    api: str,
    web: str,
    pi4_hosts: Sequence[str],
    torque_cutover: bool,
    agent_services: Sequence[str],
    signage: str | None = None,
    signage_sha: str = "0" * 64,
    maintenance: str = "",
) -> dict[str, Any]:
    """Extra vars shared by the plan, the agent guard and the release body (one source)."""
    variables: dict[str, Any] = {
        "release_pi5_image_sha": artifact_sha, "release_sha": sha, "release_run_id": run_id,
        "release_pi5_api_image": api, "release_pi5_web_image": web,
        "release_signage_artifact_sha256": signage_sha, "release_torque_cutover": torque_cutover,
        "release_torque_cutover_hosts": list(pi4_hosts),
        "release_kiosk_service_allowlist": [TORQUE_CUTOVER_SERVICE] if torque_cutover else [],
        "release_kiosk_agent_services": list(agent_services),
    }
    if signage is not None:
        variables["release_signage_artifact_image"] = signage
    if getattr(args, "first_install", False):
        variables["release_kiosk_first_install"] = True
    if maintenance:
        variables["release_pi5_trial_maintenance"] = maintenance
    if getattr(args, "skip_kiosk_notice", False):
        variables["release_kiosk_notice_enabled"] = False
    return variables


def plan(
    args: argparse.Namespace,
    sha: str,
    inventory: Path,
    relative: str,
    selection: tuple[tuple[str, tuple[str, ...]], ...],
    remote_root: Path = REMOTE_ROOT,
    agent_services: Sequence[str] | None = None,
    variables_out: dict[str, Any] | None = None,
) -> dict[str, Any]:
    profiles = tuple(item[0] for item in selection)
    torque_cutover = bool(getattr(args, "torque_cutover", False))
    artifact_sha = getattr(args, "release_artifact_sha", None) or sha
    signage_artifact_sha = getattr(args, "signage_artifact_sha", None) or sha
    build_hash = config_hash(artifact_sha, inventory) if "pi5" in profiles else ""
    images = image_plan(
        sha,
        profiles,
        build_hash,
        torque_cutover=torque_cutover,
        agent_services=agent_services,
        release_artifact_sha=artifact_sha,
        signage_artifact_sha=signage_artifact_sha,
    )
    selected_agents = tuple(
        ((TORQUE_CUTOVER_SERVICE,) if torque_cutover else PI4_AGENT_SERVICES)
        if agent_services is None
        else agent_services
    )
    pi4_hosts = list(dict(selection).get("pi4", ()))
    pi5_images = images.get("pi5", [f"unused:{sha}", f"unused-web:{sha}"])
    variables = release_variables(
        args, sha=sha, artifact_sha=artifact_sha, run_id="plan-preview", api=pi5_images[0], web=pi5_images[1],
        pi4_hosts=pi4_hosts, torque_cutover=torque_cutover, agent_services=selected_agents,
        maintenance=getattr(args, "hermes_search_trial_maintenance", None) or "",
    )
    if torque_cutover:
        variables.update(
            {
                "release_kiosk_torque_image": (
                    f"{GHCR_NAMESPACE}/raspisys-torque-agent@sha256:{'0' * 64}"
                ),
                "release_torque_protocol_contract_version": 1,
            }
        )
    if variables_out is not None:
        variables_out.update(variables)
    for listing in ("--list-hosts", "--list-tasks"):
        run(ansible_argv(str(inventory), args.limit, profiles, variables, listing, torque_cutover=torque_cutover), env=ansible_environment())
    result = {"schemaVersion": 1, "branch": args.branch, "releaseSha": sha, "releaseArtifactSha": artifact_sha, "inventory": relative, "limit": args.limit or None, "fullFleet": args.full_fleet, "remoteRoot": str(remote_root), "agentServices": list(selected_agents), "executionOrder": [{"profile": profile, "hosts": list(hosts), "images": images[profile]} for profile, hosts in selection]}
    if getattr(args, "release_artifact_fallback", None):
        result["releaseArtifactFallback"] = args.release_artifact_fallback
    if "pi3" in profiles:
        result["signageArtifactSha"] = signage_artifact_sha
        if getattr(args, "signage_artifact_fallback", None):
            result["signageArtifactFallback"] = args.signage_artifact_fallback
    if getattr(args, "first_install", False):
        result["firstInstall"] = {"hosts": pi4_hosts, "rollbackTarget": "empty"}
    if torque_cutover:
        result["artifactResolution"] = (
            "signed-release-set-v2-before-service-quiesce"
        )
        result["cutoverPhases"] = [
            {
                "phase": "PREPARED",
                "hosts": list(selection[0][1]) + pi4_hosts,
                "serviceImpact": "none",
            },
            {"phase": "QUIESCED", "hosts": pi4_hosts},
            {"phase": "CONTROL_PLANE", "hosts": list(selection[0][1])},
            {"phase": "AGENTS_STAGED", "hosts": pi4_hosts},
            {"phase": "AGENTS_HEALTHY_OFF", "hosts": pi4_hosts},
            {"phase": "BROWSERS_RESUMED", "hosts": pi4_hosts},
        ]
    return result


def new_run_id() -> str:
    return datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-") + secrets.token_hex(3)


def unit_name(run_id: str) -> str:
    return f"{UNIT_PREFIX}{run_id}.service"


def ssh_argv(host: str, user: str, port: int, remote: Sequence[str]) -> list[str]:
    return ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-p", str(port), f"{user}@{host}", shlex.join(remote)]


def remote_script(
    args: argparse.Namespace,
    sha: str,
    run_id: str,
    relative: str,
    profiles: tuple[str, ...],
    remote_root: Path = REMOTE_ROOT,
) -> str:
    internal = ["python3", "scripts/deploy/standard-ansible-release.py", "--execute-standard-route", "--branch", args.branch, "--inventory", relative, "--sha", sha, "--release-artifact-sha", getattr(args, "release_artifact_sha", None) or sha, "--run-id", run_id, "--profiles", ",".join(profiles)]
    if "pi3" in profiles:
        internal.extend(["--signage-artifact-sha", getattr(args, "signage_artifact_sha", None) or sha])
    if getattr(args, "torque_cutover", False):
        internal.append("--torque-cutover")
    if getattr(args, "first_install", False):
        internal.append("--first-install")
    if getattr(args, "skip_kiosk_notice", False):
        internal.append("--skip-kiosk-notice")
    if getattr(args, "allow_agent_skip", None) is not None:
        internal.extend(["--allow-agent-skip", args.allow_agent_skip, "--allow-agent-skip-sha", getattr(args, "allow_agent_skip_sha", None) or ""])
    internal.extend(["--limit", args.limit] if args.limit else ["--full-fleet"])
    return "\n".join(("set -euo pipefail", f"cd {shlex.quote(str(remote_root))}", "mkdir -p logs/deploy", "exec 9>>logs/deploy/fleet-release-state.lock", "/usr/bin/flock -n 9 || { echo 'another fleet release is running' >&2; exit 75; }", "test -z \"$(git status --porcelain)\"", f"git fetch --no-tags origin {shlex.quote(args.branch)}", f"test \"$(git rev-parse FETCH_HEAD)\" = {shlex.quote(sha)}", f"git checkout --detach {shlex.quote(sha)}", f"test \"$(git rev-parse HEAD)\" = {shlex.quote(sha)}", "test -z \"$(git status --porcelain)\"", f"exec {shlex.join(internal)}"))


def optional_bool_setting(name: str) -> str:
    value = os.environ.get(name, "")
    if value and value not in {"true", "false"}:
        raise UsageError(f"{name} must be true or false")
    return value


def optional_cap_setting(name: str) -> str:
    value = os.environ.get(name, "")
    if value and not re.fullmatch(r"[1-9][0-9]{0,5}", value):
        raise UsageError(f"{name} must be a positive integer")
    return value


def optional_concurrency_setting(name: str) -> str:
    value = os.environ.get(name, "")
    if value and value not in {"1", "2"}:
        raise UsageError(f"{name} must be 1 or 2")
    return value


def optional_window_setting(name: str) -> str:
    value = os.environ.get(name, "")
    if value and not re.fullmatch(r"(?:[01]?[0-9]|2[0-3])-(?:[01]?[0-9]|2[0-3])", value):
        raise UsageError(f"{name} must be HH-HH")
    return value


ENRICHMENT_IDS_CONTAINER = "/app/storage/hermes-search/runtime/retrieval-enrichment-ids.txt"
ENRICHMENT_ID_LINE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    re.IGNORECASE,
)


def enrichment_id_source() -> Path | None:
    value = os.environ.get("HERMES_RETRIEVAL_ENRICHMENT_IDS", "")
    if not value:
        return None
    source = Path(value)
    if not source.is_absolute() or source.is_symlink() or not source.is_file():
        raise UsageError("HERMES_RETRIEVAL_ENRICHMENT_IDS must be an absolute regular file")
    lines = source.read_text(encoding="utf-8").splitlines()
    ids = [line.strip() for line in lines if line.strip()]
    if not ids or any(ENRICHMENT_ID_LINE.fullmatch(item) is None for item in ids):
        raise UsageError("HERMES_RETRIEVAL_ENRICHMENT_IDS must contain only record ids")
    if len(ids) != len(set(ids)):
        raise UsageError("HERMES_RETRIEVAL_ENRICHMENT_IDS contains a duplicate id")
    return source.resolve()


RETRIEVAL_SOURCE_DEFINITIONS = ROOT / "scripts" / "hermes-search" / "hermes-sources"


def retrieval_source_ids(directory: Path = RETRIEVAL_SOURCE_DEFINITIONS) -> frozenset[str]:
    """Ids the retrieval worker of this checkout can load; other JSON contracts in the directory are skipped."""
    ids: set[str] = set()
    for path in sorted(directory.glob("*.json")):
        try:
            definition = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            raise UsageError(f"retrieval source definition is unreadable: {path.name}") from error
        if not isinstance(definition, dict) or definition.get("schema") != "hermes-source-definition/v1":
            continue
        source_id = definition.get("id")
        if not isinstance(source_id, str) or re.fullmatch(r"[a-z_]+", source_id) is None:
            raise UsageError(f"retrieval source definition has an invalid id: {path.name}")
        ids.add(source_id)
    return frozenset(ids)


def optional_retrieval_sources_setting(name: str = "HERMES_RETRIEVAL_SOURCES") -> str:
    sources = list(dict.fromkeys(
        source.strip() for source in os.environ.get(name, "").split(",") if source.strip()
    ))
    known = retrieval_source_ids() if sources else frozenset()
    for source in sources:
        if source not in known:
            raise UsageError(f"{name} contains an unknown source: {source}")
    return ",".join(sources)


def retrieval_sources_environment() -> dict[str, str]:
    environment: dict[str, str] = {}
    sources = optional_retrieval_sources_setting()
    if sources:
        environment["HERMES_RETRIEVAL_SOURCES"] = sources
    return environment


def optional_dense_provider_setting(name: str = "HERMES_RETRIEVAL_DENSE_PROVIDER") -> str:
    value = os.environ.get(name, "")
    if value and value not in {"off", "dgx"}:
        raise UsageError(f"{name} must be off or dgx")
    return value


def dense_environment() -> dict[str, str]:
    environment: dict[str, str] = {}
    provider = optional_dense_provider_setting()
    index_enabled = optional_bool_setting("HERMES_RETRIEVAL_DENSE_INDEX_ENABLED")
    if provider:
        environment["HERMES_RETRIEVAL_DENSE_PROVIDER"] = provider
    if index_enabled:
        environment["HERMES_RETRIEVAL_DENSE_INDEX_ENABLED"] = index_enabled
    return environment


def enrichment_environment() -> dict[str, str]:
    environment: dict[str, str] = {}
    enabled = optional_bool_setting("HERMES_RETRIEVAL_ENRICHMENT_ENABLED")
    max_records = optional_cap_setting("HERMES_RETRIEVAL_ENRICHMENT_MAX_RECORDS")
    concurrency = optional_concurrency_setting("HERMES_RETRIEVAL_ENRICHMENT_CONCURRENCY")
    window = optional_window_setting("HERMES_RETRIEVAL_ENRICHMENT_WINDOW")
    if enabled:
        environment["HERMES_RETRIEVAL_ENRICHMENT_ENABLED"] = enabled
    if max_records:
        environment["HERMES_RETRIEVAL_ENRICHMENT_MAX_RECORDS"] = max_records
    if concurrency:
        environment["HERMES_RETRIEVAL_ENRICHMENT_CONCURRENCY"] = concurrency
    if window:
        environment["HERMES_RETRIEVAL_ENRICHMENT_WINDOW"] = window
    if enrichment_id_source() is not None:
        environment["HERMES_RETRIEVAL_ENRICHMENT_IDS"] = ENRICHMENT_IDS_CONTAINER
    return environment


def cause_environment() -> dict[str, str]:
    environment: dict[str, str] = {}
    enabled = optional_bool_setting("HERMES_RETRIEVAL_CAUSE_ENABLED")
    max_texts = optional_cap_setting("HERMES_RETRIEVAL_CAUSE_MAX_TEXTS")
    if enabled:
        environment["HERMES_RETRIEVAL_CAUSE_ENABLED"] = enabled
    if max_texts:
        environment["HERMES_RETRIEVAL_CAUSE_MAX_TEXTS"] = max_texts
    return environment


def flywheel_environment() -> dict[str, str]:
    # Nightly synthetic question flywheel (docs/plans/hermes-synthetic-question-flywheel-execplan.md).
    # Omitted values keep the current line on the Pi 5; the runner defaults to off.
    environment: dict[str, str] = {}
    enabled = optional_bool_setting("HERMES_FLYWHEEL_ENABLED")
    max_questions = optional_cap_setting("HERMES_FLYWHEEL_MAX_QUESTIONS")
    if enabled:
        environment["HERMES_FLYWHEEL_ENABLED"] = enabled
    if max_questions:
        environment["HERMES_FLYWHEEL_MAX_QUESTIONS"] = max_questions
    return environment


def hermes_trial_configuration(
    args: argparse.Namespace,
    selection: tuple[tuple[str, tuple[str, ...]], ...],
    remote_root: Path,
    run_id: str,
) -> tuple[Path | None, dict[str, str]]:
    if os.environ.get("HERMES_SEARCH_TRIAL_RECORD_PILOT_ARTIFACT"):
        raise UsageError(
            "HERMES_SEARCH_TRIAL_RECORD_PILOT_ARTIFACT is retired; use the sealed real-record "
            "HERMES_SEARCH_TRIAL_ARTIFACT instead"
        )
    enabled = os.environ.get("HERMES_SEARCH_TRIAL_ENABLED", "")
    if not enabled:
        return None, {}
    if enabled not in {"true", "false"}:
        raise UsageError("HERMES_SEARCH_TRIAL_ENABLED must be true or false")
    classification_enabled = os.environ.get("HERMES_SEARCH_RECORD_CLASSIFICATION_ENABLED", "")
    if classification_enabled and classification_enabled not in {"true", "false"}:
        raise UsageError("HERMES_SEARCH_RECORD_CLASSIFICATION_ENABLED must be true or false")
    retrieval_v2_enabled = os.environ.get("HERMES_RETRIEVAL_V2_ENABLED", "")
    if retrieval_v2_enabled and retrieval_v2_enabled not in {"true", "false"}:
        raise UsageError("HERMES_RETRIEVAL_V2_ENABLED must be true or false")
    enrichment = enrichment_environment()
    if args.full_fleet or selection != (("pi5", ("raspberrypi5",)),):
        raise UsageError("the Hermes search trial requires an exact raspberrypi5-only release")
    environment = {"HERMES_SEARCH_TRIAL_ENABLED": enabled}
    if classification_enabled:
        environment["HERMES_SEARCH_RECORD_CLASSIFICATION_ENABLED"] = classification_enabled
    if retrieval_v2_enabled:
        environment["HERMES_RETRIEVAL_V2_ENABLED"] = retrieval_v2_enabled
    environment.update(enrichment)
    environment.update(cause_environment())
    environment.update(flywheel_environment())
    environment.update(dense_environment())
    environment.update(retrieval_sources_environment())
    if enabled == "false":
        return None, environment
    value = os.environ.get("HERMES_SEARCH_TRIAL_ARTIFACT", "")
    source = Path(value)
    if not value or source.is_symlink() or not source.is_dir():
        raise UsageError("HERMES_SEARCH_TRIAL_ARTIFACT must be a sealed local directory")
    source = source.resolve()
    names = ("artifact.json", "qmd-index.sqlite", "snapshot.json", "reviewed.json")
    for name in names:
        path = source / name
        if path.is_symlink() or not path.is_file():
            raise UsageError(f"sealed Hermes artifact is missing a regular {name}")
    proof = json.loads((source / "artifact.json").read_text(encoding="utf-8"))
    if proof.get("schema") != "hermes-device-index/v1" or set(proof.get("files", {})) != set(names[1:]):
        raise UsageError("sealed Hermes artifact has an unsupported manifest")
    for name in names[1:]:
        with (source / name).open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        if digest != proof["files"][name]:
            raise UsageError(f"sealed Hermes artifact checksum mismatch: {name}")
    environment["HERMES_SEARCH_TRIAL_ARTIFACT"] = str(
        remote_root / "storage/hermes-search-staging" / run_id
    )
    return source, environment


def hermes_trial_maintenance_configuration(
    args: argparse.Namespace,
    selection: tuple[tuple[str, tuple[str, ...]], ...],
) -> dict[str, str]:
    mode = getattr(args, "hermes_search_trial_maintenance", None)
    if not mode:
        return {}
    if selection != (("pi5", ("raspberrypi5",)),):
        raise UsageError("Hermes search trial maintenance requires an exact raspberrypi5-only release")
    if (os.environ.get("HERMES_SEARCH_TRIAL_ENABLED")
            or os.environ.get("HERMES_SEARCH_TRIAL_ARTIFACT")):
        raise UsageError("Hermes search trial maintenance cannot be combined with trial staging environment")
    if os.environ.get("HERMES_SEARCH_TRIAL_JEV_ENABLED", "false") != "false":
        raise UsageError("Hermes search trial maintenance requires HERMES_SEARCH_TRIAL_JEV_ENABLED=false")
    environment = {"HERMES_SEARCH_TRIAL_MAINTENANCE": mode}
    classification_enabled = os.environ.get("HERMES_SEARCH_RECORD_CLASSIFICATION_ENABLED", "")
    if classification_enabled:
        if classification_enabled not in {"true", "false"}:
            raise UsageError("HERMES_SEARCH_RECORD_CLASSIFICATION_ENABLED must be true or false")
        environment["HERMES_SEARCH_RECORD_CLASSIFICATION_ENABLED"] = classification_enabled
    retrieval_v2_enabled = os.environ.get("HERMES_RETRIEVAL_V2_ENABLED", "")
    if retrieval_v2_enabled:
        if retrieval_v2_enabled not in {"true", "false"}:
            raise UsageError("HERMES_RETRIEVAL_V2_ENABLED must be true or false")
        environment["HERMES_RETRIEVAL_V2_ENABLED"] = retrieval_v2_enabled
    environment.update(enrichment_environment())
    environment.update(cause_environment())
    environment.update(flywheel_environment())
    environment.update(dense_environment())
    environment.update(retrieval_sources_environment())
    return environment


HERMES_FLAG_SETTINGS = (
    "HERMES_SEARCH_RECORD_CLASSIFICATION_ENABLED",
    "HERMES_RETRIEVAL_V2_ENABLED",
    "HERMES_RETRIEVAL_SOURCES",
    "HERMES_RETRIEVAL_ENRICHMENT_ENABLED",
    "HERMES_RETRIEVAL_ENRICHMENT_MAX_RECORDS",
    "HERMES_RETRIEVAL_ENRICHMENT_CONCURRENCY",
    "HERMES_RETRIEVAL_ENRICHMENT_WINDOW",
    "HERMES_RETRIEVAL_ENRICHMENT_IDS",
    "HERMES_RETRIEVAL_CAUSE_ENABLED",
    "HERMES_RETRIEVAL_CAUSE_MAX_TEXTS",
    "HERMES_FLYWHEEL_ENABLED",
    "HERMES_FLYWHEEL_MAX_QUESTIONS",
    "HERMES_RETRIEVAL_DENSE_PROVIDER",
    "HERMES_RETRIEVAL_DENSE_INDEX_ENABLED",
)


def reject_unforwarded_hermes_flags(args: argparse.Namespace) -> None:
    # These flags reach the Pi5 only through the trial staging or trial
    # maintenance path. Without either, a release would succeed and silently
    # leave the API environment unchanged.
    if getattr(args, "hermes_search_trial_maintenance", None) or os.environ.get("HERMES_SEARCH_TRIAL_ENABLED"):
        return
    ignored = [name for name in HERMES_FLAG_SETTINGS if os.environ.get(name)]
    if ignored:
        raise UsageError(
            ", ".join(ignored)
            + " would not be forwarded by this release; add --hermes-search-trial-maintenance on"
            " to change flags on a running trial, or unset them"
        )


def stage_hermes_trial_artifact(inventory: Path, source: Path, destination: str, user: str) -> None:
    # The canonical launcher runs on Mac; the Ansible release controller runs
    # on Pi5. Stage only the four sealed files, then pass the Pi5-local path.
    play = [{"hosts": "raspberrypi5", "gather_facts": False, "become": True, "tasks": [
        {"name": "Prepare private run-scoped Hermes staging", "ansible.builtin.file": {
            "path": destination, "state": "directory", "owner": user, "mode": "0700"}},
        {"name": "Stage only sealed Hermes search files", "no_log": True,
         "ansible.builtin.copy": {"src": str(source) + "/{{ item }}", "dest": destination + "/{{ item }}",
                                  "owner": user, "mode": "0600"},
         "loop": ["artifact.json", "qmd-index.sqlite", "snapshot.json", "reviewed.json"]},
    ]}]
    with tempfile.TemporaryDirectory(prefix="hermes-release-staging-") as directory:
        path = Path(directory) / "stage.json"
        path.write_text(json.dumps(play), encoding="utf-8")
        run(["ansible-playbook", "-i", str(inventory), str(path), "--limit", "raspberrypi5"],
            env=ansible_environment())


ANSWER_CACHE_FILES = ('reviewed.json', 'sources.json', 'checks.json', 'sources.faiss', 'sources.sqlite', 'experiences.sqlite')


def answer_cache_configuration(args, selection, remote_root, run_id):
    value = os.environ.get('HERMES_ANSWER_CACHE_ARTIFACT', '')
    if not value:
        return None, {}
    if args.full_fleet or selection != (("pi5", ("raspberrypi5",)),):
        raise UsageError('answer cache initialization requires an exact raspberrypi5-only release')
    source = Path(value)
    if source.is_symlink() or not source.is_dir():
        raise UsageError('Answer cache artifact must be a sealed local directory')
    source = source.resolve()
    for name in ('artifact.json', *ANSWER_CACHE_FILES):
        if (source / name).is_symlink() or not (source / name).is_file():
            raise UsageError('Missing regular answer cache artifact: ' + name)
    manifest = json.loads((source / 'artifact.json').read_text())
    if manifest.get('schema') != 'hermes-answer-cache/v1' or set(manifest.get('files', {})) != set(ANSWER_CACHE_FILES):
        raise UsageError('Unsupported answer cache manifest')
    if not re.fullmatch(r'sources-[0-9a-f]{64}', manifest.get('sourceIndexDirectory', '')):
        raise UsageError('Invalid source index identity')
    for name in ANSWER_CACHE_FILES:
        with (source / name).open('rb') as stream:
            if hashlib.file_digest(stream, 'sha256').hexdigest() != manifest['files'][name]:
                raise UsageError('Answer cache checksum mismatch: ' + name)
    return source, {'HERMES_ANSWER_CACHE_ARTIFACT': str(remote_root / 'storage/hermes-answer-cache-staging' / run_id)}


def stage_answer_cache_artifact(inventory, source, destination, user):
    play = [{'hosts': 'raspberrypi5', 'gather_facts': False, 'become': True, 'tasks': [
        {'name': 'Prepare private answer cache staging', 'ansible.builtin.file': {
            'path': destination, 'state': 'directory', 'owner': user, 'mode': '0700'}},
        {'name': 'Stage only checksum-verified business cache files', 'no_log': True,
         'ansible.builtin.copy': {'src': str(source) + '/{{ item }}', 'dest': destination + '/{{ item }}',
                                 'owner': user, 'mode': '0600'}, 'loop': ['artifact.json', *ANSWER_CACHE_FILES]}]}]
    with tempfile.TemporaryDirectory(prefix='answer-cache-release-staging-') as directory:
        path = Path(directory) / 'stage.json'
        path.write_text(json.dumps(play))
        run(['ansible-playbook', '-i', str(inventory), str(path), '--limit', 'raspberrypi5'], env=ansible_environment())


def stage_enrichment_ids(inventory: Path, source: Path, destination: Path, user: str) -> None:
    play = [{"hosts": "raspberrypi5", "gather_facts": False, "become": True, "tasks": [
        {"name": "Prepare the enrichment id directory", "ansible.builtin.file": {
            "path": str(destination.parent), "state": "directory", "owner": user, "mode": "0700"}},
        {"name": "Stage the id-only enrichment allowlist", "no_log": True, "ansible.builtin.copy": {
            "src": str(source), "dest": str(destination), "owner": user, "mode": "0600"}},
    ]}]
    with tempfile.TemporaryDirectory(prefix="hermes-enrichment-ids-") as directory:
        path = Path(directory) / "stage.json"
        path.write_text(json.dumps(play), encoding="utf-8")
        run(["ansible-playbook", "-i", str(inventory), str(path), "--limit", "raspberrypi5"],
            env=ansible_environment())


def systemd_argv(args: argparse.Namespace, sha: str, run_id: str, relative: str, profiles: tuple[str, ...], user: str, remote_root: Path = REMOTE_ROOT, *, hermes_environment: dict[str, str] | None = None) -> list[str]:
    command = ["/usr/bin/sudo", "-n", "/usr/bin/systemd-run", "--quiet", f"--unit={unit_name(run_id)}", f"--uid={user}", f"--setenv=HOME=/home/{user}", f"--setenv=USER={user}", f"--setenv=LOGNAME={user}", "--setenv=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "--property=Type=exec", f"--property=WorkingDirectory={remote_root}", "--property=KillMode=control-group", "--property=Restart=no", "--property=UMask=0077", "--property=StandardOutput=journal", "--property=StandardError=journal"]
    # Stop/failure cleanup also runs after SIGTERM/SIGKILL. Ignore its exit status
    # so the Ansible result remains authoritative; User= is inherited by this hook.
    cleanup = ["/usr/bin/python3", str(remote_root / "scripts/deploy/deploy-status-state.py"),
               "--file", str(remote_root / "config/deploy-status.json"),
               "remove-run", "--run-id", run_id]
    command.append("--property=ExecStopPost=-" + " ".join(cleanup))
    if args.detach:
        command.append("--property=RemainAfterExit=yes")
    else:
        command.append("--wait")
    for key, value in (hermes_environment or {}).items():
        if key not in {"PI5_GATEWAY_RECREATE", "PI5_CGROUP_MEMORY_ENABLE", "HERMES_SEARCH_TRIAL_ENABLED", "HERMES_SEARCH_TRIAL_JEV_ENABLED",
                       "HERMES_SEARCH_RECORD_CLASSIFICATION_ENABLED",
                       "HERMES_RETRIEVAL_V2_ENABLED",
                       "HERMES_RETRIEVAL_SOURCES",
                       "HERMES_RETRIEVAL_ENRICHMENT_ENABLED",
                       "HERMES_RETRIEVAL_ENRICHMENT_MAX_RECORDS",
                       "HERMES_RETRIEVAL_ENRICHMENT_CONCURRENCY",
                       "HERMES_RETRIEVAL_ENRICHMENT_WINDOW",
                       "HERMES_RETRIEVAL_ENRICHMENT_IDS",
                       "HERMES_RETRIEVAL_CAUSE_ENABLED",
                       "HERMES_RETRIEVAL_CAUSE_MAX_TEXTS",
                       "HERMES_FLYWHEEL_ENABLED",
                       "HERMES_FLYWHEEL_MAX_QUESTIONS",
                       "HERMES_RETRIEVAL_DENSE_PROVIDER",
                       "HERMES_RETRIEVAL_DENSE_INDEX_ENABLED",
                       "HERMES_JEV_PROVIDER",
                       "HERMES_SEARCH_TRIAL_ARTIFACT", "HERMES_SEARCH_TRIAL_MAINTENANCE",
                       "HERMES_ANSWER_CACHE_ARTIFACT"}:
            raise UsageError("unsupported Hermes release environment")
        if key in TRISTATE_RELEASE_SWITCHES:
            validate_tristate(key, value)
        command.append(f"--setenv={key}={value}")
    command.extend(["--", "/bin/bash", "-lc", remote_script(args, sha, run_id, relative, profiles, remote_root)])
    return command


def _exact_repo_digest(reference: str) -> str:
    inspected = run(
        ["docker", "image", "inspect", "--format", "{{json .RepoDigests}}", reference]
    )
    try:
        values = json.loads(inspected.stdout)
    except json.JSONDecodeError as error:
        raise RuntimeError("pulled release-set image has malformed RepoDigests") from error
    repository = reference.split(":", 1)[0]
    matches = [
        value
        for value in values
        if isinstance(value, str) and value.startswith(f"{repository}@sha256:")
    ] if isinstance(values, list) else []
    if len(matches) != 1:
        raise RuntimeError("pulled release-set image has no unique immutable digest")
    return matches[0]


def verify_component_attestation(
    exact_reference: str,
    source_sha: str,
    *,
    predicate_type: str | None = None,
    adoption_workflow: tuple[str, int, int] | None = None,
) -> None:
    with isolated_attestation_environment() as isolated:
        environment = isolated.values
        with resolve_attestation_verifier(
            environment,
            RELEASE_ARTIFACTS_CONFIG,
            runner=run,
            which=shutil.which,
        ) as gh:
            _verify_component_attestation_command(
                gh,
                exact_reference,
                source_sha,
                predicate_type,
                adoption_workflow,
                environment,
            )


def _verify_component_attestation_command(
    gh: str,
    exact_reference: str,
    source_sha: str,
    predicate_type: str | None,
    adoption_workflow: tuple[str, int, int] | None,
    environment: dict[str, str],
) -> None:
    command = [
        gh,
        "attestation",
        "verify",
        f"oci://{exact_reference}",
        "--bundle-from-oci",
        "--repo",
        SOURCE_REPOSITORY,
        "--source-digest",
        source_sha,
        "--source-ref",
        "refs/heads/main",
        "--deny-self-hosted-runners",
    ]
    if predicate_type is not None:
        command.extend(["--predicate-type", predicate_type])
    if adoption_workflow is None:
        run(command, env=environment)
        return
    command.extend(["--format", "json"])
    verified = run(command, env=environment)
    try:
        values = json.loads(verified.stdout)
        predicates = [
            item["verificationResult"]["statement"]["predicate"]
            for item in values
            if isinstance(item, dict)
            and isinstance(item.get("verificationResult"), dict)
            and isinstance(item["verificationResult"].get("statement"), dict)
            and "predicate" in item["verificationResult"]["statement"]
        ] if isinstance(values, list) else []
    except (json.JSONDecodeError, KeyError, TypeError) as error:
        raise RuntimeError("component adoption attestation result is malformed") from error
    workflow, run_id, run_attempt = adoption_workflow
    matching = 0
    for predicate in predicates:
        try:
            validate_adoption_predicate(
                predicate,
                adoption_sha=source_sha,
                workflow=workflow,
                run_id=run_id,
                run_attempt=run_attempt,
            )
        except AdoptionError:
            continue
        matching += 1
    if matching != 1:
        raise RuntimeError(
            "component adoption attestation has no unique manifest-bound predicate"
        )


def _read_release_set_from_image(reference: str) -> ReleaseSet:
    """Read one signed release-set document from an exact OCI reference."""
    container = run(["docker", "create", reference, "/release-set.json"]).stdout.strip()
    if not container:
        raise RuntimeError("release-set image did not produce a container")
    try:
        with tempfile.TemporaryDirectory(prefix="standard-release-set-") as directory:
            path = Path(directory) / "release-set.json"
            run(["docker", "cp", f"{container}:/release-set.json", str(path)])
            return parse_release_set(path.read_text(encoding="utf-8"))
    finally:
        run(["docker", "rm", "-f", container], check=False)


def release_set_artifacts(
    sha: str,
    inventory: Path,
    *,
    require_torque: bool = False,
) -> ReleaseArtifacts:
    # main CI publishes a release set only when the commit changes image inputs
    # (release_pair in scripts/ci/classify_changes.py); docs-only heads use the
    # resolved ancestor artifact SHA here while checkout identity stays at head.
    # render-release-build-contract.sh --sha reads working-tree inventory.yml:
    # it is a Pi4 kiosk release file (release_pair), so image-free diffs keep it equal.
    build_hash = config_hash(sha, inventory)
    tag_suffix = "-torque-v2" if require_torque else ""
    reference = (
        f"{GHCR_NAMESPACE}/raspisys-release-set:"
        f"{sha}-{build_hash}{tag_suffix}"
    )
    run(["docker", "image", "pull", reference])
    exact_release_set = _exact_repo_digest(reference)
    verify_component_attestation(exact_release_set, sha)
    release = _read_release_set_from_image(exact_release_set)
    validate_release_set(
        release,
        SOURCE_REPOSITORY,
        sha,
        build_hash,
        ".github/workflows/ci.yml",
    )
    torque_agent = release.torque_agent
    torque_compatibility = release.torque_compatibility
    if require_torque and (torque_agent is None or torque_compatibility is None):
        raise RuntimeError("torque cutover requires signed release-set schema v2")
    if require_torque:
        base_release_set = release.base_release_set
        if base_release_set is None:
            raise RuntimeError("torque cutover requires an exact base v1 release set")
        base_reference = base_release_set.digest
        run(["docker", "image", "pull", base_reference])
        verify_component_attestation(base_reference, sha)
        base_release = _read_release_set_from_image(base_reference)
        validate_release_set(
            base_release,
            SOURCE_REPOSITORY,
            sha,
            build_hash,
            ".github/workflows/ci.yml",
        )
        if (
            base_release.schema_version != 1
            or base_release.source_repository != release.source_repository
            or base_release.source_sha != release.source_sha
            or base_release.source_ref != release.source_ref
            or base_release.config_hash != release.config_hash
            or base_release.api != release.api
            or base_release.web != release.web
            or base_release.workflow != release.workflow
        ):
            raise RuntimeError(
                "schema-v2 base release set does not match its v1 API/Web identity"
            )
    torque_reference = None
    protocol_version = None
    if torque_agent is not None and torque_compatibility is not None:
        torque_reference = f"{torque_agent.repository}@{torque_agent.index_digest}"
        protocol_version = torque_compatibility.protocol_version
        if require_torque:
            composition_workflow = release.composition_workflow
            if composition_workflow is None:
                raise RuntimeError(
                    "torque cutover requires schema-v2 composition workflow identity"
                )
            verify_component_attestation(
                torque_reference,
                sha,
                predicate_type=TORQUE_ADOPTION_PREDICATE_TYPE,
                adoption_workflow=(
                    composition_workflow.path,
                    composition_workflow.run_id,
                    composition_workflow.run_attempt,
                ),
            )
    suffix = build_hash[:16]
    return ReleaseArtifacts(
        api=f"{release.api.repository}:{sha}-{suffix}@{release.api.digest}",
        web=f"{release.web.repository}:{sha}-{suffix}@{release.web.digest}",
        torque_agent=torque_reference,
        torque_protocol_version=protocol_version,
        agent_services=getattr(release, "agent_services", PI4_AGENT_SERVICES),
    )


def release_set_images(sha: str, inventory: Path) -> tuple[str, str]:
    artifacts = release_set_artifacts(sha, inventory)
    return artifacts.api, artifacts.web


def normalize_torque_cutover_plan(
    sha: str,
    run_id: str,
    hosts: Sequence[str],
    artifacts: ReleaseArtifacts,
) -> TorqueCutoverPlan:
    """Normalize already-verified v2 artifacts once before Ansible can mutate hosts."""
    if (
        not FULL_SHA.fullmatch(sha)
        or not RUN_ID.fullmatch(run_id)
        or not hosts
        or len(set(hosts)) != len(hosts)
        or any(not SAFE_INVENTORY_HOST.fullmatch(host) for host in hosts)
        or artifacts.torque_agent is None
        or artifacts.torque_protocol_version != TORQUE_PROTOCOL_VERSION
    ):
        raise RuntimeError("release-set torque component plan is incomplete or protocol-incompatible")
    return TorqueCutoverPlan(
        source_sha=sha,
        run_id=run_id,
        hosts=tuple(hosts),
        api_image=artifacts.api,
        web_image=artifacts.web,
        torque_image=artifacts.torque_agent,
        protocol_version=artifacts.torque_protocol_version,
    )


def signage_identity(sha: str) -> tuple[str, str]:
    reference = f"{SIGNAGE_IMAGE_REPOSITORY}:{sha}"
    run(["docker", "image", "pull", "--platform", "linux/arm/v7", reference])
    digest = run(["docker", "image", "inspect", "--format", '{{index .Config.Labels "io.raspisystem.signage.artifact-sha256"}}', reference]).stdout.strip()
    if not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise RuntimeError("published Signage artifact has no valid final tar SHA-256")
    return reference, digest


class AgentSkip(NamedTuple):
    """One human-confirmed (Pi4, agent) pair that the release may leave as is."""

    host: str
    agent: str
    sha: str
    project: str


class AgentGuardStop(RuntimeError):
    """The agent guard stopped the release; ``kind`` is the closed journal vocabulary."""

    def __init__(self, kind: str, message: str, exit_code: int = 1) -> None:
        super().__init__(message)
        self.kind = kind
        self.exit_code = exit_code


class AgentGuardTimeout(RuntimeError):
    def __init__(self, stdout: str = "", stderr: str = "") -> None:
        super().__init__("agent guard timed out")
        self.stdout = stdout
        self.stderr = stderr


def parse_agent_skip(value: str) -> tuple[AgentSkip, ...]:
    pairs: list[AgentSkip] = []
    seen: set[tuple[str, str]] = set()
    for item in value.split(","):
        fields = item.split(":")
        if len(fields) != 4:
            raise UsageError("--allow-agent-skip entries must be HOST:AGENT:SHA:PROJECT")
        host, agent, sha, project = fields
        if not SAFE_INVENTORY_HOST.fullmatch(host):
            raise UsageError("--allow-agent-skip host name is malformed")
        if agent not in PI4_AGENT_SERVICES:
            raise UsageError("--allow-agent-skip agent must be one of " + ", ".join(PI4_AGENT_SERVICES))
        if not FULL_SHA.fullmatch(sha):
            raise UsageError("--allow-agent-skip version must be a full 40-hex SHA")
        if not SAFE_COMPOSE_PROJECT_RE.fullmatch(project):
            raise UsageError("--allow-agent-skip project must match [a-z0-9][a-z0-9_-]*")
        if (host, agent) in seen:
            raise UsageError("--allow-agent-skip names the same host and agent twice")
        seen.add((host, agent))
        pairs.append(AgentSkip(host, agent, sha, project))
    return tuple(pairs)


def agent_skip_pairs(args: argparse.Namespace) -> tuple[AgentSkip, ...]:
    value = getattr(args, "allow_agent_skip", None)
    return parse_agent_skip(value) if value is not None else ()


def validate_agent_skip_selection(
    args: argparse.Namespace,
    document: dict[str, Any],
    selection: tuple[tuple[str, tuple[str, ...]], ...],
    sha: str,
) -> None:
    """Check the allowance against the resolved selection (Mac and Pi5 both call this)."""
    pairs = agent_skip_pairs(args)
    if not pairs:
        return
    if getattr(args, "allow_agent_skip_sha", None) != sha:
        raise UsageError("--allow-agent-skip-sha differs from the release SHA; confirm the versions again")
    names = split_limit(args.limit)
    selected = {host for _profile, members in selection for host in members}
    if set(names) != selected or any(name in document for name in names):
        raise UsageError("--allow-agent-skip requires --limit to list inventory host names only, never groups or patterns")
    pi4_hosts = set(dict(selection).get("pi4", ()))
    if not pi4_hosts:
        raise UsageError("--allow-agent-skip requires at least one selected Pi4 kiosk")
    if any(pair.host not in pi4_hosts for pair in pairs):
        raise UsageError("--allow-agent-skip names a host that is not a selected Pi4 kiosk")


def allowed_missing_agents(pairs: Sequence[AgentSkip], hosts: Sequence[str]) -> dict[str, list[str]]:
    """Host to allowed agents, only for hosts that remain in the selection."""
    result: dict[str, list[str]] = {}
    for pair in pairs:
        if pair.host in hosts:
            result.setdefault(pair.host, []).append(pair.agent)
    return {host: sorted(agents) for host, agents in result.items()}


def agent_guard_environment() -> dict[str, str]:
    environment = ansible_environment()
    for name in ("ANSIBLE_RUN_TAGS", "ANSIBLE_SKIP_TAGS"):
        environment.pop(name, None)
    # An inventory dict of the same name must never be merged into the human's allowance.
    environment["ANSIBLE_HASH_BEHAVIOUR"] = "replace"
    return environment


def emit_agent_guard_lines(*streams: str) -> None:
    for stream in streams:
        for line in stream.splitlines():
            print(AGENT_GUARD_COPY_PREFIX + line, file=sys.stderr, flush=True)


def emit_agent_guard_stop(stop: AgentGuardStop) -> None:
    emit_agent_guard_lines(str(stop))
    print(AGENT_GUARD_PREFIX + "stop " + json.dumps({"kind": stop.kind}), file=sys.stderr, flush=True)


def _text(value: Any) -> str:
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    return value or ""


def run_agent_guard_command(command: Sequence[str], env: dict[str, str]) -> subprocess.CompletedProcess[str]:
    """Run a guard Ansible with an upper time limit; the whole process group is stopped on overrun or any exception."""
    # Undecodable output (a multibyte character cut by a kill) must not turn a time-out into another stop kind.
    process = subprocess.Popen(
        list(command), env=env, text=True, encoding="utf-8", errors="replace",
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True, cwd=ROOT, stdin=subprocess.DEVNULL,
    )

    def kill_group() -> None:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except OSError:
            pass

    def stop_group() -> None:
        """SIGTERM, a bounded grace, then SIGKILL. Ansible workers call setsid(), so only Ansible's own SIGTERM
        handling reaches them."""
        try:
            os.killpg(process.pid, signal.SIGTERM)
        except OSError:
            pass
        else:
            try:
                process.wait(timeout=AGENT_GUARD_TERM_GRACE_SECONDS)
            except (OSError, subprocess.SubprocessError):
                pass
        kill_group()

    def reap() -> None:
        for stream in (process.stdout, process.stderr):
            try:
                if stream is not None:
                    stream.close()
            except OSError:
                pass
        try:
            process.wait(timeout=15)
        except (OSError, subprocess.SubprocessError):
            pass

    try:
        stdout, stderr = process.communicate(timeout=AGENT_GUARD_TIMEOUT_SECONDS)
    except subprocess.TimeoutExpired as error:
        stopped = _stop_after_timeout(error, stop_group, reap, process)
        raise AgentGuardTimeout(*stopped) from error
    except BaseException:
        kill_group()
        reap()
        raise
    code = process.returncode if process.returncode >= 0 else 128 - process.returncode
    return subprocess.CompletedProcess(list(command), code, stdout, stderr)


def _stop_after_timeout(error: subprocess.TimeoutExpired, stop_group: Any, reap: Any, process: Any) -> tuple[str, str]:
    """Stop and reap the group after the time limit; returns the output captured so far."""
    stop_group()
    # Partial output captured before the first time-out; the second wait may add to it or fail too.
    out, err = _text(error.stdout), _text(error.stderr)
    try:
        try:
            out, err = process.communicate(timeout=15)
        except subprocess.TimeoutExpired as second:
            out, err = _text(second.stdout) or out, _text(second.stderr) or err
        except (OSError, subprocess.SubprocessError):
            pass
    finally:
        # Also on KeyboardInterrupt in the second wait: the group is already killed, so always reap.
        reap()
    return out or "", err or ""


def run_guarded(
    command: Sequence[str],
    executor: Any,
    launch_kind: str,
) -> subprocess.CompletedProcess[str]:
    try:
        result = executor(command, agent_guard_environment())
    except AgentGuardTimeout as error:
        emit_agent_guard_lines(error.stdout, error.stderr)
        raise AgentGuardStop("timeout", f"agent guard Ansible exceeded {AGENT_GUARD_TIMEOUT_SECONDS} seconds") from error
    except (OSError, subprocess.SubprocessError) as error:
        raise AgentGuardStop(launch_kind, f"agent guard Ansible could not be started: {error}") from error
    emit_agent_guard_lines(result.stdout or "", result.stderr or "")
    return result


def read_guard_results(directory: Path) -> dict[str, Any]:
    """Host name to parsed JSON; a file that is unreadable, not an object, or names another host maps to None."""
    results: dict[str, Any] = {}
    for path in sorted(directory.glob("*.json")):
        try:
            value = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            value = None
        results[path.stem] = value if isinstance(value, dict) and value.get("host") == path.stem else None
    return results


def coverage_variables(base: dict[str, Any], allowed: dict[str, list[str]], directory: str) -> dict[str, Any]:
    """The body's extra vars plus the guard-only ones."""
    return {
        **base,
        "release_allowed_missing_agents_json": json.dumps(allowed, sort_keys=True, separators=(",", ":")),
        "release_agent_guard_out_dir": directory,
    }


def agent_coverage_argv(inventory: str, limit: str, variables: dict[str, Any]) -> list[str]:
    command = [
        "ansible-playbook", "-i", inventory, str(COVERAGE_PLAYBOOK),
        "--extra-vars", json.dumps(variables, sort_keys=True, separators=(",", ":")),
    ]
    if limit:
        command.extend(["--limit", limit])
    return command


def agent_images_argv(inventory: str, hosts: Sequence[str], directory: str) -> list[str]:
    names = list(dict.fromkeys(hosts))
    expected = json.dumps(names, separators=(",", ":"))
    return [
        "ansible-playbook", "-i", inventory, str(IMAGES_PLAYBOOK), "--limit", ":".join(names),
        "--extra-vars", json.dumps(
            {"release_agent_guard_out_dir": directory, "release_agent_images_expected_hosts_json": expected},
            separators=(",", ":"),
        ),
    ]


def require_safe_result_hosts(hosts: Sequence[str], kind: str) -> None:
    """Refuse before any path is built from a host name (the same constraint the playbook tasks assert)."""
    for host in hosts:
        if not safe_result_host(host):
            raise AgentGuardStop(kind, f"host name {host!r} is not usable for the agent guard result files")


def run_coverage_playbook(
    inventory: str,
    limit: str,
    hosts: Sequence[str],
    variables: dict[str, Any],
    allowed: dict[str, list[str]],
    executor: Any,
) -> None:
    require_safe_result_hosts(hosts, "check-launch-failed")
    directory = tempfile.mkdtemp(prefix="agent-coverage-")
    try:
        command = agent_coverage_argv(inventory, limit, coverage_variables(variables, allowed, directory))
        result = run_guarded(command, executor, "check-launch-failed")
        if result.returncode != 0:
            raise AgentGuardStop(
                "check-failed",
                f"agent coverage check failed (exit {result.returncode}); see the Ansible output above for the "
                "cause (an enabled Pi4 agent missing from the release set is one). "
                "Run --print-plan with the same --limit to see the host and agents.",
                result.returncode,
            )
        reports = read_guard_results(Path(directory))
        if {host for host, value in reports.items() if value is not None} != set(hosts) or None in reports.values():
            raise AgentGuardStop(
                "check-result-missing",
                "agent coverage check did not report exactly the selected Pi4 hosts",
            )
    finally:
        shutil.rmtree(directory, ignore_errors=True)


def reread_agent_images(inventory: str, pairs: Sequence[AgentSkip], executor: Any) -> None:
    """Confirm, inside the Pi5 lock, that each allowed agent still runs exactly version T."""
    require_safe_result_hosts([pair.host for pair in pairs], "reread-unreadable")
    directory = tempfile.mkdtemp(prefix="agent-images-")
    try:
        result = run_guarded(
            agent_images_argv(inventory, [pair.host for pair in pairs], directory), executor, "reread-unreadable",
        )
        if result.returncode != 0:
            raise AgentGuardStop(
                "reread-unreadable",
                f"could not read the running agents (exit {result.returncode}); confirm the versions again",
            )
        reports = read_guard_results(Path(directory))
        for pair in pairs:
            report = reports.get(pair.host)
            try:
                project = str(report["project"])
                expected = str(report["expectedImages"][pair.agent])
                containers = report["containers"][pair.agent]
                found = [(str(item["image"]), str(item["status"])) for item in containers]
            except (KeyError, TypeError, IndexError):
                raise AgentGuardStop(
                    "reread-unreadable",
                    f"could not read the running {pair.agent} of {pair.host}",
                ) from None
            if (
                project != pair.project
                or len(found) != 1
                or found[0][1] != "running"
                or found[0][0] != f"{expected}:{pair.sha}"
            ):
                raise AgentGuardStop(
                    "reread-mismatch",
                    f"{pair.agent} on {pair.host} is not the single running container of project "
                    f"{pair.project} at {pair.sha}; confirm the versions again",
                )
    finally:
        shutil.rmtree(directory, ignore_errors=True)


def run_agent_coverage_check(
    args: argparse.Namespace,
    relative: str,
    effective_limit: str,
    reachable_selection: tuple[tuple[str, tuple[str, ...]], ...],
    variables: dict[str, Any],
    executor: Any = None,
) -> None:
    """Pi5 side: stop before any mutation when an enabled Pi4 agent is not updated."""
    executor = executor or run_agent_guard_command
    if getattr(args, "torque_cutover", False):
        return
    hosts = tuple(dict(reachable_selection).get("pi4", ()))
    if not hosts:
        return
    pairs = tuple(pair for pair in agent_skip_pairs(args) if pair.host in hosts)
    if pairs:
        reread_agent_images(relative, pairs, executor)
    run_coverage_playbook(relative, effective_limit, hosts, variables, allowed_missing_agents(pairs, hosts), executor)


def plan_agent_coverage_check(
    args: argparse.Namespace,
    inventory: Path,
    selection: tuple[tuple[str, tuple[str, ...]], ...],
    variables: dict[str, Any],
    executor: Any = None,
) -> None:
    """Mac side (--print-plan): the same check, without the version re-read."""
    executor = executor or run_agent_guard_command
    if getattr(args, "torque_cutover", False):
        return
    hosts = tuple(dict(selection).get("pi4", ()))
    if not hosts:
        return

    # args.limit is passed as is, and an all-hosts run adds no --limit: this assumes the kiosk group has no child
    # groups (the same reading as selected_profiles). Adding child groups makes this stop (the safe side).
    run_coverage_playbook(
        str(inventory), args.limit, hosts, variables, allowed_missing_agents(agent_skip_pairs(args), hosts), executor,
    )


def agent_images_script(remote_root: Path, relative: str, limit: str, expected_hosts: Sequence[str]) -> str:
    root = shlex.quote(str(remote_root))
    config = shlex.quote(str(remote_root / "infrastructure/ansible/ansible.cfg"))
    playbook = shlex.quote(str(IMAGES_PLAYBOOK.relative_to(ROOT)))
    return "\n".join((
        "set -uo pipefail",
        f"cd {root} || exit 1",
        'd="$(mktemp -d)" || exit 1',
        "trap 'rm -rf \"$d\"' EXIT",
        "unset ANSIBLE_RUN_TAGS ANSIBLE_SKIP_TAGS",
        f"ANSIBLE_CONFIG={config} ANSIBLE_HASH_BEHAVIOUR=replace "
        f"timeout --kill-after=10 {AGENT_GUARD_TIMEOUT_SECONDS} "
        f"ansible-playbook -i {shlex.quote(relative)} {playbook} --limit {shlex.quote(limit)} "
        f"-e {shlex.quote(json.dumps({'release_agent_images_expected_hosts_json': json.dumps(list(expected_hosts), separators=(',', ':'))}, separators=(',', ':')))} "
        '-e release_agent_guard_out_dir="$d" >&2',
        "code=$?",
        "python3 - \"$d\" <<'PY'",
        "import json, pathlib, sys",
        "for path in sorted(pathlib.Path(sys.argv[1]).glob('*.json')):",
        "    try:",
        "        value = json.loads(path.read_text(encoding='utf-8'))",
        "    except (OSError, ValueError):",
        "        continue",
        "    if isinstance(value, dict) and value.get('host') == path.stem:",
        "        print(json.dumps(value, separators=(',', ':')))",
        "PY",
        'echo "{\\"ansibleExitCode\\": $code}"',
    ))


def agent_images(args: argparse.Namespace) -> int:
    """Read-only: print the agent containers of the named Pi4 kiosks (through Pi5)."""
    inventory, relative = inventory_path(args.inventory)
    document = inventory_document(inventory, timeout=AGENT_IMAGES_INVENTORY_SECONDS)
    names = split_limit(args.limit)
    if not all(safe_result_host(name) for name in names):
        raise UsageError("--agent-images --limit must list Pi4 kiosk host names of the inventory")
    # Direct members of the kiosk group only: the same reading as selected_profiles.
    kiosks = document.get("kiosk", {}).get("hosts", [])
    if not isinstance(kiosks, list) or any(name not in kiosks or name in document for name in names):
        raise UsageError("--agent-images --limit must list Pi4 kiosk host names of the inventory")
    host, user, port = server_connection(document)
    script = agent_images_script(server_release_root(document), relative, ":".join(names), names)
    command = ssh_argv(host, user, port, ["/bin/bash", "-lc", script])
    command[1:1] = ["-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4"]
    try:
        result = subprocess.run(
            command, cwd=ROOT, text=True, capture_output=True, check=False,
            timeout=AGENT_GUARD_TIMEOUT_SECONDS + AGENT_IMAGES_CLEANUP_SECONDS,
        )
    except subprocess.TimeoutExpired:
        raise RuntimeError("reading the agent images through the Pi5 exceeded the time limit") from None
    if result.stderr:
        print(result.stderr, end="", file=sys.stderr)
    reports: dict[str, dict[str, Any]] = {}
    duplicated: set[str] = set()
    exit_code: int | None = None
    for line in result.stdout.splitlines():
        try:
            value = json.loads(line)
        except ValueError:
            continue
        if isinstance(value, dict) and set(value) == {"ansibleExitCode"} and isinstance(value["ansibleExitCode"], int):
            exit_code = value["ansibleExitCode"]
        elif isinstance(value, dict) and isinstance(value.get("host"), str) and value["host"] in names:
            if value["host"] in reports or value["host"] in duplicated:
                duplicated.add(value["host"])
                reports.pop(value["host"], None)
            else:
                reports[value["host"]] = value
    if exit_code is None:
        raise RuntimeError("could not read the agent images through the Pi5 release checkout")
    hosts = [reports.get(name, {"host": name, "readable": False}) for name in names]
    print(json.dumps({"schemaVersion": 1, "inventory": relative, "ansibleExitCode": exit_code, "hosts": hosts}, ensure_ascii=False, indent=2))
    return 0 if exit_code == 0 and result.returncode == 0 and all(name in reports for name in names) else 1


def remove_deploy_status_run(run_id: str) -> None:
    try:
        subprocess.run(["/usr/bin/python3", str(ROOT / "scripts/deploy/deploy-status-state.py"),
                        "--file", str(ROOT / "config/deploy-status.json"),
                        "remove-run", "--run-id", run_id], check=True, timeout=15)
    except (OSError, subprocess.SubprocessError) as error:
        print(f"WARNING: deploy-status remove-run failed: {error}", file=sys.stderr, flush=True)


def execute_standard_route(args: argparse.Namespace) -> int:
    gateway_recreate_environment()
    cgroup_memory_environment()
    torque_cutover = bool(getattr(args, "torque_cutover", False))
    inventory, relative = inventory_path(args.inventory)
    if run(["git", "rev-parse", "HEAD"]).stdout.strip() != args.sha:
        raise RuntimeError("remote checkout does not match the release SHA")
    declared_profiles = tuple(args.profiles.split(","))
    selected = inventory_document(inventory, args.limit) if args.limit else inventory_document(inventory)
    requested_selection = selected_profiles(selected)
    validate_first_install_selection(args, selected, requested_selection)
    validate_agent_skip_selection(args, selected, requested_selection, args.sha)
    if torque_cutover:
        validate_torque_cutover_selection(selected, requested_selection)
    if tuple(profile for profile, _hosts in requested_selection) != declared_profiles:
        raise RuntimeError("remote target profiles differ from the sealed launch request")
    artifact_sha = verify_release_artifact_sha(args, declared_profiles)
    signage_artifact_sha = verify_signage_artifact_sha(args) if "pi3" in declared_profiles else args.sha
    reachable_selection, excluded = preflight_optional_hosts(
        selected, requested_selection
    )
    if getattr(args, "first_install", False) and excluded:
        raise RuntimeError("first-install requires every explicitly selected kiosk to be reachable")
    if torque_cutover and excluded:
        raise RuntimeError("torque cutover requires every selected torque kiosk to be reachable before quiesce")
    preflight_event = json.dumps(
        {
            "event": "optional-host-preflight",
            "reachable": [
                {"profile": profile, "hosts": list(hosts)}
                for profile, hosts in reachable_selection
            ],
            "excluded": list(excluded),
        },
        ensure_ascii=False,
        sort_keys=True,
    )
    print(preflight_event, flush=True)
    if not reachable_selection:
        raise RuntimeError("all selected optional hosts are offline; no mutation was run")
    profiles = tuple(profile for profile, _hosts in reachable_selection)
    effective_limit = exact_host_limit(reachable_selection)
    requested_profiles = tuple(profile for profile, _hosts in requested_selection)
    needs_signed_release = bool(set(requested_profiles) & {"pi5", "pi4"})
    artifacts = (
        release_set_artifacts(artifact_sha, inventory, require_torque=torque_cutover)
        if needs_signed_release
        else ReleaseArtifacts(
            f"unused:{args.sha}", f"unused-web:{args.sha}", None, None, ()
        )
    )
    api, web = artifacts.api, artifacts.web
    try:
        pi4_hosts = list(dict(reachable_selection).get("pi4", ()))
        maintenance = os.environ.get("HERMES_SEARCH_TRIAL_MAINTENANCE", "")
        if maintenance:
            if maintenance not in {"on", "off"} or args.limit != "raspberrypi5" or requested_selection != (("pi5", ("raspberrypi5",)),):
                raise RuntimeError("Hermes search trial maintenance launch is not Pi5-only")
        # One source of extra vars for the guard and the body; the signage identity is
        # resolved after the guard, so the guard sees the same placeholders as a Pi4-only body.
        variables = release_variables(
            args, sha=args.sha, artifact_sha=artifact_sha, run_id=args.run_id, api=api, web=web,
            pi4_hosts=pi4_hosts, torque_cutover=torque_cutover, agent_services=artifacts.agent_services,
            signage=f"unused-signage:{args.sha}", maintenance=maintenance,
        )
        try:
            run_agent_coverage_check(args, relative, effective_limit, reachable_selection, dict(variables))
        except AgentGuardStop as stop:
            emit_agent_guard_stop(stop)
            remove_deploy_status_run(args.run_id)
            return stop.exit_code
        except Exception as error:
            stop = AgentGuardStop("check-launch-failed", f"agent coverage check could not run: {error}")
            emit_agent_guard_stop(stop)
            remove_deploy_status_run(args.run_id)
            return stop.exit_code
        if "pi3" in profiles:
            signage, signage_sha = signage_identity(signage_artifact_sha)
            variables["release_signage_artifact_image"] = signage
            variables["release_signage_artifact_sha"] = signage_artifact_sha
            variables["release_signage_artifact_sha256"] = signage_sha
        if getattr(args, "skip_kiosk_notice", False):
            print("WARNING: --skip-kiosk-notice: Pi4 kiosk browsers restart without the save-work notice", flush=True)
        cache_enabled = selected.get('_meta', {}).get('hostvars', {}).get('raspberrypi5', {}).get('business_hermes_answer_cache_enabled', False)
        if 'pi5' in profiles and cache_enabled in (True, 'true'):
            reference = f'{GHCR_NAMESPACE}/raspisys-hermes-answer-cache:{artifact_sha}'
            run(['docker', 'image', 'pull', '--platform', 'linux/arm64', reference])
            exact = _exact_repo_digest(reference)
            verify_component_attestation(exact, artifact_sha)
            variables['release_pi5_answer_cache_image'] = reference + '@' + exact.split('@')[1]
        if torque_cutover:
            cutover_plan = normalize_torque_cutover_plan(
                args.sha, args.run_id, pi4_hosts, artifacts
            )
            variables.update(cutover_plan.ansible_variables())
            print(
                json.dumps(cutover_plan.journal_event(), ensure_ascii=False, sort_keys=True),
                flush=True,
            )
        command = ansible_argv(relative, effective_limit, profiles, variables, torque_cutover=torque_cutover)
        return execute_ansible_with_cleanup(
            command, args.run_id,
            failure_cleanup_command=pi4_failure_cleanup_argv(
                relative, effective_limit, profiles, args.run_id, torque_cutover=torque_cutover,
            ),
        )
    finally:
        if excluded:
            # --status reads only the journal tail; repeat the skipped hosts after Ansible.
            try:
                print(preflight_event, flush=True)
            except (OSError, ValueError):
                # Drop the unwritable stream so interpreter shutdown keeps the exit code.
                sys.stdout = None


def execute_ansible_with_cleanup(
    command: list[str], run_id: str, *, failure_cleanup_command: list[str] | None = None,
) -> int:
    # Detached units remain active/exited on success, so ExecStopPost alone
    # would leave unreachable kiosks in maintenance until the unit is stopped.
    try:
        result = subprocess.run(command, env=ansible_environment())
        if result.returncode != 0 and failure_cleanup_command is not None:
            try:
                subprocess.run(
                    failure_cleanup_command, env=ansible_environment(), check=True, timeout=2400,
                )
            except (OSError, subprocess.SubprocessError) as error:
                print(f"WARNING: Pi4 failure cleanup failed: {error}", file=sys.stderr, flush=True)
        return result.returncode if result.returncode >= 0 else 128 - result.returncode
    finally:
        remove_deploy_status_run(run_id)


def status_optional_hosts(document: dict[str, Any]) -> frozenset[tuple[str, str]]:
    """Pi4/Pi3 inventory names --status may print; other groups never block --status."""
    pairs: set[tuple[str, str]] = set()
    for profile in ("pi4", "pi3"):
        group = document.get(PROFILE_GROUP[profile])
        hosts = group.get("hosts") if isinstance(group, dict) else None
        for host in hosts if isinstance(hosts, list) else ():
            if isinstance(host, str) and SAFE_INVENTORY_HOST.fullmatch(host):
                pairs.add((host, profile))
    return frozenset(pairs)


def status(args: argparse.Namespace) -> int:
    inventory, _ = inventory_path(args.inventory)
    document = inventory_document(inventory)
    host, user, port = server_connection(document)
    optional_hosts = status_optional_hosts(document)
    unit = unit_name(args.status)
    properties = ["LoadState", "ActiveState", "SubState", "Result", "ExecMainStatus"]
    show = run(ssh_argv(host, user, port, ["/usr/bin/sudo", "-n", "/usr/bin/systemctl", "show", "--no-pager", *[f"--property={item}" for item in properties], "--", unit]), check=False)
    journal = run(ssh_argv(host, user, port, ["/usr/bin/sudo", "-n", "/usr/bin/journalctl", "--unit", unit, "--lines=200", "--no-pager", "--output=short-iso"]), check=False)
    values = dict(line.split("=", 1) for line in show.stdout.splitlines() if "=" in line)
    print(json.dumps({"runId": args.status, "unit": unit, "status": values, "journal": summarize_release_journal(journal.stdout, optional_hosts)}, ensure_ascii=False))
    known = values.get("LoadState") == "loaded"
    healthy = values.get("ActiveState") != "failed" and values.get("Result") in {"", "success"}
    return 0 if show.returncode == 0 and known and healthy else 1


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_arguments(argv if argv is not None else sys.argv[1:])
    if args.execute_standard_route:
        return execute_standard_route(args)
    if args.status:
        return status(args)
    if getattr(args, "agent_images", False):
        return agent_images(args)
    gateway_environment = gateway_recreate_environment()
    reject_unforwarded_hermes_flags(args)
    inventory, relative = inventory_path(args.inventory)
    sha = resolve_sha(args.branch)
    complete = inventory_document(inventory)
    selected = complete if not args.limit else inventory_document(inventory, args.limit)
    selection = selected_profiles(selected)
    validate_first_install_selection(args, complete, selection)
    validate_agent_skip_selection(args, complete, selection, sha)
    remote_root = server_release_root(complete)
    run_id = "plan-preview" if args.print_plan else new_run_id()
    hermes_environment = hermes_trial_maintenance_configuration(args, selection)
    hermes_source = None
    if not hermes_environment:
        hermes_source, hermes_environment = hermes_trial_configuration(args, selection, remote_root, run_id)
    cache_source, cache_environment = answer_cache_configuration(args, selection, remote_root, run_id)
    hermes_environment.update(cache_environment)
    hermes_environment.update(gateway_environment)
    hermes_environment.update(cgroup_memory_environment())
    if getattr(args, "torque_cutover", False):
        validate_torque_cutover_selection(selected, selection)
    # Only Pi5/Pi4 releases consume a signed release set; a Pi3-only release
    # never did, so it must not start requiring one here.
    artifact_sha, args.release_artifact_fallback = (
        resolve_release_artifact_sha(
            sha, inventory, tuple(profile for profile, _hosts in selection),
            torque_cutover=bool(getattr(args, "torque_cutover", False)),
            first_install=bool(getattr(args, "first_install", False)),
        )
        if {profile for profile, _hosts in selection} & {"pi5", "pi4"}
        else (sha, None)
    )
    args.release_artifact_sha = artifact_sha
    if "pi3" in dict(selection):
        args.signage_artifact_sha, args.signage_artifact_fallback = resolve_signage_artifact_sha(
            sha,
            torque_cutover=bool(getattr(args, "torque_cutover", False)),
            first_install=bool(getattr(args, "first_install", False)),
        )
    if args.print_plan:
        plan_agent_services: Sequence[str] = PI4_AGENT_SERVICES
        if {profile for profile, _hosts in selection} & {"pi5", "pi4"}:
            plan_agent_services = release_set_artifacts(
                artifact_sha,
                inventory,
                require_torque=getattr(args, "torque_cutover", False),
            ).agent_services
        args.agent_services = plan_agent_services
        plan_variables: dict[str, Any] = {}
        document = plan(args, sha, inventory, relative, selection, remote_root, plan_agent_services, variables_out=plan_variables)
        try:
            plan_agent_coverage_check(args, inventory, selection, plan_variables)
        except AgentGuardStop as stop:
            emit_agent_guard_stop(stop)
            return stop.exit_code
        missing_images = unpublished_plan_images(document)
        if missing_images:
            raise RuntimeError(
                "release artifacts are not published for this SHA: "
                + ", ".join(missing_images)
                + ". Use a commit whose main CI published them, or narrow --limit."
            )
        if "pi4" in {profile for profile, _hosts in selection} and not getattr(args, "torque_cutover", False):
            # release_kiosk stages the launcher, browser unit and status-agent
            # files only together with an agent, so say so before the operator
            # assumes a kiosk-file change will be delivered.
            document["pi4ReleaseFiles"] = (
                "staged with the listed agents"
                if plan_agent_services
                else "skipped: this release set names no Pi4 agent, so the launcher, browser unit and status-agent files are not updated"
            )
        document["pi5GatewayRecreate"] = {"requested": gateway_environment["PI5_GATEWAY_RECREATE"] == "true"}
        if 'HERMES_SEARCH_TRIAL_ENABLED' in hermes_environment:
            document["hermesSearchTrial"] = {"enabled": hermes_environment["HERMES_SEARCH_TRIAL_ENABLED"] == "true",
                "staging": ("four checksum-verified private files on Pi5 SSD; real current records are classified incrementally"
                            if hermes_source else "none")}
        if 'HERMES_SEARCH_TRIAL_MAINTENANCE' in hermes_environment:
            document["hermesSearchTrialMaintenance"] = {
                "mode": hermes_environment["HERMES_SEARCH_TRIAL_MAINTENANCE"],
                "target": "raspberrypi5",
                "artifactTransfer": "none; reuse the existing sealed Pi5 artifact",
                "jev": "forced-off",
            }
        if "HERMES_RETRIEVAL_ENRICHMENT_IDS" in hermes_environment:
            document["hermesRetrievalEnrichmentIds"] = {
                "containerPath": ENRICHMENT_IDS_CONTAINER,
                "transfer": "one id-only file staged to the Pi5 runtime path; omission leaves the existing line unchanged",
            }
        if cache_source:
            document['hermesAnswerCache'] = {'initializeOnly': True, 'staging': 'six checksum-verified private business files on Pi5 SSD'}
        print(json.dumps(document, ensure_ascii=False, indent=2))
        return 0
    host, user, port = server_connection(complete)
    profiles = tuple(item[0] for item in selection)
    if cache_source is not None:
        release_set_artifacts(artifact_sha, inventory)
        stage_answer_cache_artifact(inventory, cache_source, cache_environment['HERMES_ANSWER_CACHE_ARTIFACT'], user)
    if hermes_source is not None:
        # Verify the signed exact release before copying any private artifact.
        release_set_artifacts(artifact_sha, inventory)
        stage_hermes_trial_artifact(inventory, hermes_source,
            hermes_environment["HERMES_SEARCH_TRIAL_ARTIFACT"], user)
    if "HERMES_RETRIEVAL_ENRICHMENT_IDS" in hermes_environment:
        release_set_artifacts(artifact_sha, inventory)
        stage_enrichment_ids(
            inventory,
            enrichment_id_source(),
            remote_root / "storage/hermes-search/runtime/retrieval-enrichment-ids.txt",
            user,
        )
    result = run(ssh_argv(host, user, port, systemd_argv(args, sha, run_id, relative, profiles, user, remote_root,
        hermes_environment=hermes_environment)), check=False)
    status_command = shlex.join(["scripts/update-all-clients.sh", "--status", run_id, "--inventory", relative])
    print(json.dumps({"runId": run_id, "unit": unit_name(run_id), "detached": args.detach, "statusCommand": status_command,
                      "pi5GatewayRecreate": {"requested": gateway_environment["PI5_GATEWAY_RECREATE"] == "true"}}))
    if result.stdout:
        print(result.stdout, end="")
    if result.stderr:
        print(result.stderr, end="", file=sys.stderr)
    return result.returncode


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except UsageError as error:
        print(f"[ERROR] {error}", file=sys.stderr)
        raise SystemExit(2)
    except Exception as error:
        print(f"[ERROR] {error}", file=sys.stderr)
        raise SystemExit(1)
