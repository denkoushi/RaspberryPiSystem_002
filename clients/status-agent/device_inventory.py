"""機器台帳用に自端末と接続中のアクセスポイントの情報だけを読む。"""
from __future__ import annotations

import os
import re
import time
from pathlib import Path

import storage_health

STATE_PATH = Path("/run/raspi-status-agent/inventory-last-delivered")
INTERVAL = 24 * 60 * 60
CPU_PARTS = {"0xd03": "Cortex-A53", "0xd08": "Cortex-A72", "0xd0b": "Cortex-A76"}
BSSID = r"(?:[0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}"


def cpu_description(cpuinfo: str, max_khz: str) -> str:
    part = re.search(r"^CPU part\s*:\s*(\w+)", cpuinfo, re.M)
    name = CPU_PARTS.get(part[1].lower()) if part else None
    cores = len(re.findall(r"^processor\s*:\s*\d+", cpuinfo, re.M))
    frequency = f"{int(max_khz) / 1_000_000:g}GHz" if max_khz.isdigit() else None
    return " ".join(filter(None, (name, f"{cores}コア" if cores else None, frequency)))


def memory_size(meminfo: str) -> str | None:
    match = re.search(r"^MemTotal:\s*(\d+)\s+kB", meminfo, re.M)
    if not match or not int(match[1]):
        return None
    # MemTotal には GPU 等の予約領域が含まれない。搭載容量に近い値を表示する。
    mib = int(match[1]) / 1024
    if mib < 768:
        return "512MB"
    return f"{round(mib / 1024)}GB"


def capacity(sectors: str, sd: bool) -> str | None:
    if not sectors.isdigit() or not int(sectors):
        return None
    gb = int(sectors) * 512 / 1_000_000_000
    if sd:
        # SD カードのユーザー領域は公称容量より数 % 小さい。
        for nominal in (2, 4, 8, 16, 32, 64, 128, 256, 512, 1024):
            if nominal * 0.9 <= gb <= nominal * 1.01:
                gb = nominal
                break
    if gb >= 1000:
        return f"{round(gb / 1000, 1):g}TB"
    return f"{round(gb)}GB"


def storage_type(disk: str, path: str, model: str, rotational: str) -> str | None:
    if disk.startswith("mmcblk"):
        return "microSD"
    if disk.startswith("nvme"):
        return "NVMe"
    if re.search(r"/usb\d+/", path):
        if "SSD" in model.upper() or rotational == "0":
            return "USB SSD"
        return "USB HDD" if rotational == "1" else "USB"
    return {"0": "SSD", "1": "HDD"}.get(rotational)


def parse_link(link: str) -> dict | None:
    connected = re.search(rf"^Connected to ({BSSID})\b", link, re.M)
    if not connected:
        return None
    ssid = re.search(r"^[ \t]*SSID:[ \t]*(.*)$", link, re.M)
    freq = re.search(r"^[ \t]*freq:\s*(\d+)", link, re.M)
    return {"bssid": connected[1].lower(), "ssid": ssid[1] if ssid else None,
            "frequency": int(freq[1]) if freq else None}


def parse_bss(dump: str, bssid: str) -> dict:
    entries = re.split(rf"^BSS ({BSSID})\b", dump, flags=re.M)
    for address, entry in zip(entries[1::2], entries[2::2]):
        if address.lower() != bssid.lower():
            continue
        fields = {}
        wps = False
        for line in entry.splitlines():
            stripped = line.strip()
            # 実機の iw は WPS の最初の項目を見出しと同じ行に出す(例 "WPS:\t * Version: 1.0")。
            if stripped.startswith("WPS:"):
                wps = True
                stripped = stripped[4:].strip()
            elif not stripped.startswith("*"):
                wps = False
            if stripped.startswith("*") and wps:
                label, _, value = stripped[1:].partition(":")
                if value.strip():
                    fields[label.strip()] = value.strip()[:255]
        spec = None
        for capability, generation in (("HE", 6), ("VHT", 5), ("HT", 4)):
            if re.search(rf"^\s*{capability} (?:MAC |PHY )?capabilities\b", entry, re.I | re.M):
                spec = f"Wi-Fi {generation}"
                break
        speed = re.search(r"\b(?:AXE?|AC|N)\d{3,5}\b", fields.get("Device name", ""))
        if speed and spec:
            spec += f" {speed[0]}"
        return {"maker": fields.get("Manufacturer"), "model": fields.get("Model"),
                "modelNumber": fields.get("Model Number"), "deviceName": fields.get("Device name"),
                "spec": spec}
    return {}


def read_wifi(interfaces, run=storage_health.run_command) -> dict | None:
    for interface in interfaces:
        if not (interface / "wireless").is_dir() and not (interface / "phy80211").exists():
            continue
        iw = ["iw", "dev", interface.name]
        result = run([*iw, "link"], 2)
        if result.returncode != 0:
            # 読めなかったときは未接続と区別し、wifi を送らない(API は前回の接続先を残す)。
            raise OSError(f"iw link failed: {result.returncode}")
        link = parse_link(result.stdout)
        if link:
            # scan dump は既存のキャッシュのみ。スキャン開始コマンドは使わない。
            dump = run([*iw, "scan", "dump"], 2).stdout
            return {**link, **parse_bss(dump, link["bssid"])}
    return None


def root_disk() -> str | None:
    # /dev/root 表記でも、ルートの major:minor から実デバイスを辿れる。
    dev = os.stat("/").st_dev
    block = Path(f"/sys/dev/block/{os.major(dev)}:{os.minor(dev)}")
    if not block.exists():
        return None
    resolved = block.resolve()
    return resolved.parent.name if (resolved / "partition").exists() else resolved.name


def read(path: Path) -> str:
    return (storage_health.read_text_or_none(path) or "").strip("\x00").strip()[:255]


def collect() -> dict | None:
    board = read(Path("/proc/device-tree/model"))
    if not board.startswith("Raspberry Pi "):
        return None
    result = {
        "body": re.sub(r" Rev [\d.]+$", "", board),
        "cpu": cpu_description(storage_health.read_text_or_none(Path("/proc/cpuinfo")) or "",
                               read(Path("/sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq"))),
        "memory": memory_size(storage_health.read_text_or_none(Path("/proc/meminfo")) or ""),
    }
    disk = root_disk()
    if disk:
        base = Path("/sys/block") / disk
        model = read(base / "device/model") or read(base / "device/name")
        kind = storage_type(disk, str(base.resolve()), model, read(base / "queue/rotational"))
        result.update(storage=model or None, storageType=kind, manfid=read(base / "device/manfid") or None,
                      capacity=capacity(read(base / "size"), kind == "microSD"))
    try:
        result["wifi"] = read_wifi(Path("/sys/class/net").iterdir())
    except (OSError, UnicodeError):
        pass
    return result


def append_if_due(payload: dict, path: Path = STATE_PATH) -> None:
    # oneshot 間では保持し、再起動で消える /run に送信成功時刻を記録する。
    try:
        last = float(read(path))
        if 0 <= time.monotonic() - last < INTERVAL:
            return
    except ValueError:
        pass
    try:
        inventory = collect()
        if inventory:
            payload["inventory"] = inventory
    except Exception:
        # 任意の観測の失敗で通常の状態報告を止めない。
        pass


def mark_delivered(path: Path = STATE_PATH) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(str(time.monotonic()), encoding="utf-8")
    except OSError:
        pass
