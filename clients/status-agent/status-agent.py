#!/usr/bin/env python3
"""
Lightweight status agent for Raspberry Pi clients.

Collects basic system metrics and posts them to /api/clients/status with x-client-key authentication.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import socket
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Dict, Optional
import shutil

import storage_health
import terminal_agent_health
import os_update_health

try:
    import network_health
except Exception:  # optional observations must never stop status reporting
    network_health = None

try:
    import device_inventory
except Exception:
    device_inventory = None

SCRIPT_DIR = Path(__file__).resolve().parent
DEFAULT_STORAGE_HEALTH_STATE_FILE = Path("/run/raspi-status-agent/storage-health-last-run")
DEFAULT_CONFIG_PATHS = [
    os.environ.get("STATUS_AGENT_CONFIG"),
    SCRIPT_DIR / "status-agent.conf",
    SCRIPT_DIR / "status-agent.conf.example",
    Path("/etc/raspi-status-agent.conf"),
]


def load_config() -> Dict[str, str]:
    for candidate in DEFAULT_CONFIG_PATHS:
        if not candidate:
            continue
        path = Path(candidate).expanduser()
        if path.is_file():
            return parse_config_file(path)
    raise FileNotFoundError(
        "status-agent configuration file not found. "
        "Set STATUS_AGENT_CONFIG or create /etc/raspi-status-agent.conf"
    )


def parse_config_file(path: Path) -> Dict[str, str]:
    config: Dict[str, str] = {}
    with path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            if "=" not in line:
                continue
            key, value = line.split("=", 1)
            config[key.strip()] = value.strip().strip('\'"')

    required = ["API_BASE_URL", "CLIENT_ID", "CLIENT_KEY"]
    missing = [key for key in required if not config.get(key)]
    if missing:
        raise ValueError(f"Missing required config keys: {', '.join(missing)}")
    config.setdefault("REQUEST_TIMEOUT", "10")
    config.setdefault("TLS_SKIP_VERIFY", "0")
    config.setdefault("STORAGE_HEALTH_ENABLED", "0")
    config.setdefault("STORAGE_HEALTH_DISK_WARN_PCT", "80")
    config.setdefault("STORAGE_HEALTH_DISK_ERROR_PCT", "90")
    config.setdefault("STORAGE_HEALTH_INTERVAL_SECONDS", str(storage_health.DEFAULT_INTERVAL_SECONDS))
    config.setdefault("STORAGE_HEALTH_STATE_FILE", str(DEFAULT_STORAGE_HEALTH_STATE_FILE))
    config.setdefault("STORAGE_HEALTH_WEAR_STATE_FILE", str(storage_health.DEFAULT_WEAR_STATE_FILE))
    config.setdefault(
        "STORAGE_HEALTH_WRITE_WARN_GB_PER_DAY", f"{storage_health.DEFAULT_WRITE_WARN_GB_PER_DAY:g}"
    )
    config.setdefault("TERMINAL_AGENTS_JSON", "[]")
    config.setdefault("TERMINAL_AGENT_MAINTENANCE_LEASES_JSON", "{}")
    config.setdefault(
        "TERMINAL_AGENT_HEALTH_STATE_FILE",
        str(terminal_agent_health.DEFAULT_STATE_FILE),
    )
    config.setdefault("OS_SECURITY_UPDATE_STATE_FILE", str(os_update_health.DEFAULT_STATE_FILE))
    config.setdefault("OS_SECURITY_UPDATE_STALE_DAYS", str(os_update_health.DEFAULT_STALE_DAYS))
    config.setdefault("OS_SECURITY_UPDATE_HEALTH_STATE_FILE", str(os_update_health.DEFAULT_HEALTH_STATE_FILE))
    config.setdefault("NETWORK_HEALTH_ENABLED", "1")
    config.setdefault("STATUS_AGENT_LOG_SUCCESS", "0")
    return config


def storage_health_state_path(config: Dict[str, str]) -> Path:
    """Return where the last storage health check time is kept."""
    raw = config.get("STORAGE_HEALTH_STATE_FILE") or str(DEFAULT_STORAGE_HEALTH_STATE_FILE)
    return Path(raw).expanduser()


def read_storage_health_last_run(path: Path) -> Optional[float]:
    try:
        raw = path.read_text(encoding="utf-8").strip()
        return float(raw)
    except (OSError, ValueError):
        return None


def should_collect_storage_health(
    config: Dict[str, str],
    *,
    now: Optional[dt.datetime] = None,
) -> bool:
    interval_seconds = storage_health.read_interval_seconds(config)
    if interval_seconds <= 0:
        return True

    current = now or dt.datetime.now(dt.timezone.utc)
    if current.tzinfo is None:
        current = current.replace(tzinfo=dt.timezone.utc)

    last_run = read_storage_health_last_run(storage_health_state_path(config))
    if last_run is None:
        return True
    return current.timestamp() - last_run >= interval_seconds


def mark_storage_health_checked(config: Dict[str, str], *, checked_at: Optional[dt.datetime] = None) -> None:
    interval_seconds = storage_health.read_interval_seconds(config)
    if interval_seconds <= 0:
        return

    current = checked_at or dt.datetime.now(dt.timezone.utc)
    if current.tzinfo is None:
        current = current.replace(tzinfo=dt.timezone.utc)

    path = storage_health_state_path(config)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(str(current.timestamp()), encoding="utf-8")
    except OSError:
        # /run is tmpfs on Raspberry Pi OS. If it is unavailable, keep monitoring.
        pass


def log(message: str, level: str = "INFO", log_file: Optional[Path] = None) -> None:
    timestamp = dt.datetime.now().isoformat(timespec="seconds")
    formatted = f"[{timestamp}] [{level}] {message}"
    if log_file:
        try:
            log_file.parent.mkdir(parents=True, exist_ok=True)
            with log_file.open("a", encoding="utf-8") as f:
                f.write(formatted + "\n")
            return
        except OSError as exc:
            print(f"[status-agent] log file write failed ({exc}); fallback to stdout", file=sys.stderr)
    print(formatted)


def read_cpu_usage() -> float:
    def read_cpu_times():
        with open("/proc/stat", "r", encoding="utf-8") as f:
            parts = f.readline().strip().split()
        values = list(map(int, parts[1:]))
        idle = values[3]
        total = sum(values)
        return idle, total

    idle1, total1 = read_cpu_times()
    time.sleep(0.5)
    idle2, total2 = read_cpu_times()

    delta_idle = idle2 - idle1
    delta_total = total2 - total1
    if delta_total <= 0:
        return 0.0
    usage = (1.0 - (delta_idle / delta_total)) * 100
    return max(0.0, min(usage, 100.0))


def read_memory_usage() -> float:
    mem_total = 0
    mem_available = 0
    with open("/proc/meminfo", "r", encoding="utf-8") as f:
        for line in f:
            if line.startswith("MemTotal"):
                mem_total = int(line.split()[1])
            elif line.startswith("MemAvailable"):
                mem_available = int(line.split()[1])
            if mem_total and mem_available:
                break
    if mem_total == 0:
        return 0.0
    usage = (1 - (mem_available / mem_total)) * 100
    return max(0.0, min(usage, 100.0))


def read_disk_usage() -> float:
    usage = shutil.disk_usage("/")
    percent = (usage.used / usage.total) * 100
    return round(percent, 1)


def read_temperature(config: Dict[str, str]) -> Optional[float]:
    candidate_paths = [
        config.get("TEMPERATURE_FILE"),
        "/sys/class/thermal/thermal_zone0/temp",
        "/sys/class/thermal/thermal_zone1/temp",
    ]
    for candidate in candidate_paths:
        if not candidate:
            continue
        path = Path(candidate)
        if path.is_file():
            try:
                raw = path.read_text(encoding="utf-8").strip()
                value = float(raw) / 1000.0 if len(raw) > 3 else float(raw)
                return round(value, 2)
            except Exception:
                continue
    return None


def read_uptime() -> float:
    with open("/proc/uptime", "r", encoding="utf-8") as f:
        return float(f.readline().split()[0])


def get_ip_address() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            return s.getsockname()[0]
    except OSError:
        # fallback to hostname -I
        try:
            output = subprocess.check_output(["hostname", "-I"], timeout=5).decode().strip()
            return output.split()[0]
        except Exception:
            return "127.0.0.1"


def build_payload(config: Dict[str, str], *, force_storage_health: bool = False) -> Dict[str, object]:
    required_paths = [Path("/proc/stat"), Path("/proc/meminfo")]
    for required in required_paths:
        if not required.exists():
            raise RuntimeError(f"{required} not found. status-agentはLinux上で実行してください。")

    hostname = socket.gethostname()
    ip_address = get_ip_address()
    cpu_usage = round(read_cpu_usage(), 1)
    memory_usage = round(read_memory_usage(), 1)
    disk_usage = round(read_disk_usage(), 1)
    uptime_seconds = int(read_uptime())
    last_boot = dt.datetime.now(dt.timezone.utc) - dt.timedelta(seconds=uptime_seconds)

    payload: Dict[str, object] = {
        "clientId": config["CLIENT_ID"],
        "hostname": hostname,
        "ipAddress": ip_address,
        "cpuUsage": cpu_usage,
        "memoryUsage": memory_usage,
        "diskUsage": disk_usage,
        "uptimeSeconds": uptime_seconds,
        "lastBoot": last_boot.isoformat(),
    }

    temperature = read_temperature(config)
    if temperature is not None:
        payload["temperature"] = temperature
    logs = []
    should_collect = storage_health.is_truthy(config.get("STORAGE_HEALTH_ENABLED")) and (
        force_storage_health or should_collect_storage_health(config)
    )
    if should_collect:
        try:
            logs = storage_health.collect_storage_health_logs(config)
        except Exception as exc:  # pragma: no cover - defensive guard for telemetry
            logs = [
                storage_health.build_log_entry(
                    "WARN",
                    "storage_health_check_failed",
                    f"Storage health check failed: {exc}",
                    "status-agent",
                    str(exc),
                )
            ]
        finally:
            mark_storage_health_checked(config)
    terminal_logs, peripherals = terminal_agent_health.collect(config)
    logs.extend(terminal_logs)
    payload["peripherals"] = peripherals
    logs.extend(os_update_health.collect_logs(config))
    if network_health is not None:
        network_health.append_log(config, logs)
    if device_inventory is not None and storage_health.is_truthy(config.get("DEVICE_INVENTORY_ENABLED")):
        device_inventory.append_if_due(payload)
    payload["logs"] = logs

    return payload


def post_payload(config: Dict[str, str], payload: Dict[str, object]) -> None:
    started = time.monotonic()
    ok = False
    try:
        _post_payload(config, payload)
        ok = True
    finally:
        if network_health is not None:
            network_health.record_post(config, (time.monotonic() - started) * 1000, ok)


def build_tls_context(config: Dict[str, str]) -> ssl.SSLContext:
    ca_file = config.get("TLS_CA_FILE", "")
    if ca_file:
        ctx = ssl.create_default_context(cafile=ca_file)
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_REQUIRED
        # The pinned self-signed leaf has no X.509 extensions. Trust is the pin
        # itself; Python 3.13's strict CA-extension requirements do not apply.
        ctx.verify_flags &= ~getattr(ssl, "VERIFY_X509_STRICT", 0)
        return ctx
    skip_verify = config.get("TLS_SKIP_VERIFY", "0").lower() in ("1", "true", "yes")
    return ssl._create_unverified_context() if skip_verify else ssl.create_default_context()


class NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Report a 3xx answer as an error instead of following it."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _post_payload(config: Dict[str, str], payload: Dict[str, object]) -> None:
    api_base = config["API_BASE_URL"].rstrip("/")
    url = f"{api_base}/clients/status"
    early_state_dir = os_update_health.early_update_state_dir(config)
    if early_state_dir is not None:
        payload = payload.copy()
        os_update_health.add_early_update_report(early_state_dir, payload)
    data = json.dumps(payload).encode("utf-8")
    headers = {
        "Content-Type": "application/json",
        "x-client-key": config["CLIENT_KEY"],
    }
    request = urllib.request.Request(url, data=data, headers=headers, method="POST")

    timeout = float(config.get("REQUEST_TIMEOUT", "10"))
    context = build_tls_context(config)

    opener = urllib.request.build_opener(
        urllib.request.HTTPSHandler(context=context), NoRedirectHandler()
    )
    with opener.open(request, timeout=timeout) as response:
        if early_state_dir is not None and response.getcode() < 300:
            os_update_health.receive_early_update_requests(early_state_dir, response)
            return
        body = response.read().decode("utf-8")
        return_code = response.getcode()
        if return_code >= 300:
            raise RuntimeError(f"HTTP {return_code}: {body}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Raspberry Pi status agent")
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Collect metrics and print payload without calling the API",
    )
    args = parser.parse_args()

    try:
        config = load_config()
    except Exception as exc:
        print(f"[status-agent] failed to load config: {exc}", file=sys.stderr)
        return 1

    log_file = Path(config["LOG_FILE"]).expanduser() if config.get("LOG_FILE") else None

    try:
        payload = build_payload(config, force_storage_health=args.dry_run)
        if args.dry_run:
            print(json.dumps(payload, ensure_ascii=False, indent=2))
            if storage_health.is_truthy(config.get("STATUS_AGENT_LOG_SUCCESS")):
                log("status heartbeat dry-run (no HTTP request)", "INFO", log_file)
            return 0

        post_payload(config, payload)
        if device_inventory is not None and "inventory" in payload:
            device_inventory.mark_delivered()
        terminal_agent_health.mark_logs_delivered(config, list(payload.get("logs", [])))
        os_update_health.mark_logs_delivered(config, list(payload.get("logs", [])))
        storage_health.mark_wear_logs_delivered(config, list(payload.get("logs", [])))
        if storage_health.is_truthy(config.get("STATUS_AGENT_LOG_SUCCESS")):
            location = config.get("LOCATION")
            suffix = f" ({location})" if location else ""
            log(f"status heartbeat sent{suffix}", "INFO", log_file)
        return 0
    except (urllib.error.URLError, RuntimeError, TimeoutError) as exc:
        log(f"failed to send status: {exc}", "ERROR", log_file)
        return 2
    except Exception as exc:  # pragma: no cover
        log(f"unexpected error: {exc}", "ERROR", log_file)
        return 3


if __name__ == "__main__":
    sys.exit(main())
