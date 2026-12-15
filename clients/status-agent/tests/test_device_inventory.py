from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import device_inventory as inventory
from storage_health import CommandResult


LINK = """Connected to 12:34:56:ab:cd:ef (on wlan0)
        SSID: TP-Link_D2EC_5G
        freq: 5180
"""
DUMP = """BSS 12:34:56:AB:CD:EF(on wlan0) -- associated
        HT capabilities:
        VHT capabilities:
        HE capabilities:
        WPS:	 * Version: 1.0
                 * Manufacturer: TP-Link
                 * Model: Archer AX55
                 * Model Number: 1
                 * Device name: AX3000 4-Stream Wi-Fi 6 Router
BSS aa:bb:cc:dd:ee:ff(on wlan0)
        VHT capabilities:
BSS aa:bb:cc:dd:ee:00(on wlan0)
        HT capabilities:
BSS aa:bb:cc:dd:ee:01(on wlan0)
        WPS:
                 * Manufacturer: Other
"""


class DeviceInventoryTest(unittest.TestCase):
    def test_reads_only_link_and_cached_connected_bss(self):
        commands = []

        def run(args, timeout):
            commands.append(args)
            return CommandResult(args, 0, LINK if args[-1] == "link" else DUMP)

        with tempfile.TemporaryDirectory() as tmp:
            interface = Path(tmp) / "wlan0"
            (interface / "wireless").mkdir(parents=True)
            wifi = inventory.read_wifi([Path(tmp) / "eth0", interface], run)
        self.assertEqual(commands, [
            ["iw", "dev", "wlan0", "link"], ["iw", "dev", "wlan0", "scan", "dump"],
        ])
        self.assertEqual(wifi, {
            "bssid": "12:34:56:ab:cd:ef", "ssid": "TP-Link_D2EC_5G", "frequency": 5180,
            "maker": "TP-Link", "model": "Archer AX55", "modelNumber": "1",
            "deviceName": "AX3000 4-Stream Wi-Fi 6 Router", "spec": "Wi-Fi 6 AX3000",
        })

    def test_wifi_generations_do_not_mix_neighbor_capabilities_or_wps(self):
        for suffix, expected in (("ff", "Wi-Fi 5"), ("00", "Wi-Fi 4")):
            data = inventory.parse_bss(DUMP, f"aa:bb:cc:dd:ee:{suffix}")
            self.assertEqual(data["spec"], expected)
            self.assertIsNone(data["maker"])
        self.assertIsNone(inventory.parse_bss(DUMP, "aa:bb:cc:dd:ee:01")["spec"])
        self.assertEqual(inventory.parse_bss(DUMP, "aa:bb:cc:dd:ee:02"), {})

    def test_failed_link_is_not_reported_as_disconnected(self):
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "wireless").mkdir()
            run = lambda args, timeout: CommandResult(args, 127, "", "timeout")
            with self.assertRaises(OSError):
                inventory.read_wifi([Path(tmp)], run)

    def test_disconnected_wifi_skips_dump(self):
        with tempfile.TemporaryDirectory() as tmp, patch("storage_health.run_command") as run:
            (Path(tmp) / "wireless").mkdir()
            run.return_value = CommandResult([], 0, "Not connected.")
            self.assertIsNone(inventory.read_wifi([Path(tmp)], run))
            run.assert_called_once_with(["iw", "dev", Path(tmp).name, "link"], 2)

    def test_pi4_proc_and_sysfs(self):
        values = {
            "/proc/device-tree/model": "Raspberry Pi 4 Model B Rev 1.5\x00",
            "/proc/cpuinfo": "".join(f"processor\t: {n}\nCPU part\t: 0xd08\n" for n in range(4)),
            "/sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq": "1800000",
            "/proc/meminfo": "MemTotal:        3920904 kB",
            "/sys/block/mmcblk0/device/name": "SA64G",
            "/sys/block/mmcblk0/device/manfid": "0x000003",
            "/sys/block/mmcblk0/size": "124735488",
        }
        with patch("storage_health.read_text_or_none", side_effect=lambda path: values.get(str(path))), \
             patch.object(inventory, "root_disk", return_value="mmcblk0"), \
             patch.object(inventory, "read_wifi", return_value=None):
            self.assertEqual(inventory.collect(), {
                "body": "Raspberry Pi 4 Model B", "cpu": "Cortex-A72 4コア 1.8GHz",
                "memory": "4GB", "storage": "SA64G", "storageType": "microSD",
                "capacity": "64GB", "manfid": "0x000003", "wifi": None,
            })

    def test_pi3_and_pi5(self):
        for part, freq, expected in (("0xd03", "1400000", "Cortex-A53 4コア 1.4GHz"),
                                     ("0xd0b", "2400000", "Cortex-A76 4コア 2.4GHz")):
            cpuinfo = "".join(f"processor : {n}\nCPU part : {part}\n" for n in range(4))
            self.assertEqual(inventory.cpu_description(cpuinfo, freq), expected)
        self.assertEqual(inventory.memory_size("MemTotal: 376000 kB"), "512MB")
        self.assertEqual(inventory.memory_size("MemTotal: 8152000 kB"), "8GB")
        self.assertEqual(inventory.storage_type("sda", "/sys/devices/usb2/2-1/", "CT1000X9SSD9", "1"),
                         "USB SSD")
        self.assertEqual(inventory.storage_type("nvme0n1", "", "", "0"), "NVMe")
        self.assertEqual(inventory.capacity("1953525168", False), "1TB")
        self.assertEqual(inventory.capacity("62333952", True), "32GB")

    def test_once_after_boot_and_after_daily_interval_only_mark_success(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(inventory, "collect", return_value={"body": "Pi"}), \
             patch.object(inventory.time, "monotonic", return_value=20) as now:
            state = Path(tmp) / "inventory"
            payload = {}
            inventory.append_if_due(payload, state)
            self.assertIn("inventory", payload)
            self.assertFalse(state.exists())
            inventory.mark_delivered(state)
            payload = {}
            now.return_value += 86399
            inventory.append_if_due(payload, state)
            self.assertEqual(payload, {})
            now.return_value += 1
            inventory.append_if_due(payload, state)
            self.assertIn("inventory", payload)

    def test_collection_failure_preserves_heartbeat(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(inventory, "collect", side_effect=OSError):
            payload = {"clientId": "fixture"}
            inventory.append_if_due(payload, Path(tmp) / "inventory")
            self.assertEqual(payload, {"clientId": "fixture"})
