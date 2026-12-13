from __future__ import annotations

import asyncio
import contextlib
import glob
import logging
import os
import stat
from dataclasses import dataclass, field
from typing import Optional

import serial

LOGGER = logging.getLogger("barcode_agent.serial")

AUTO_DEVICE = "auto"
SCAN_INTERVAL = 2.0


def list_candidates() -> list[str]:
    """USBシリアルの文字デバイス(ttyACM*/ttyUSB*)を並べて返す。"""
    found: list[str] = []
    for pattern in ("/dev/ttyACM*", "/dev/ttyUSB*"):
        for path in sorted(glob.glob(pattern)):
            try:
                if stat.S_ISCHR(os.stat(path).st_mode):
                    found.append(path)
            except OSError:
                continue
    return found


@dataclass
class SerialReaderStatus:
    connected: bool = False
    device: str = ""
    message: str = "starting"
    last_error: Optional[str] = None
    last_line: Optional[str] = None
    candidate_count: Optional[int] = None


@dataclass
class SerialLineReader:
    """シリアルから1行ずつ読み取り、asyncio.Queue に投入する（再接続付き）。"""

    device: str
    baud: int
    line_queue: "asyncio.Queue[str]"
    status: SerialReaderStatus = field(default_factory=SerialReaderStatus)
    scan_interval: float = SCAN_INTERVAL
    read_timeout: float = 1.0
    _last_logged: Optional[str] = None
    _stop: asyncio.Event = field(default_factory=asyncio.Event)
    _task: Optional[asyncio.Task[None]] = None

    def start(self) -> None:
        self.status.device = self.device
        self._task = asyncio.create_task(self._run())

    async def shutdown(self) -> None:
        self._stop.set()
        if self._task:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task
            self._task = None

    def get_status(self) -> SerialReaderStatus:
        return self.status

    def _set_auto_state(self, message: str, detail: str = "") -> None:
        self.status.message = message
        if message != self._last_logged:
            self._last_logged = message
            LOGGER.info("Serial auto-detect: %s %s", message, detail)

    async def _run_auto(self) -> None:
        while not self._stop.is_set():
            candidates = list_candidates()
            self.status.candidate_count = len(candidates)
            if len(candidates) == 1:
                try:
                    await self._read_auto(candidates[0])
                except asyncio.CancelledError:
                    raise
                except Exception as exc:  # noqa: BLE001 — 2秒後に再試行する
                    self.status.last_error = str(exc)
                    self._set_auto_state("open failed", f"({candidates[0]}: {exc})")
            elif candidates:
                self._set_auto_state("multiple readers", f"({len(candidates)})")
            else:
                self._set_auto_state("waiting for reader")
            if not self._stop.is_set():
                await asyncio.sleep(self.scan_interval)

    async def _read_auto(self, path: str) -> None:
        ser = serial.Serial(path, self.baud, timeout=self.read_timeout)
        try:
            self.status.connected = True
            self.status.device = path
            self.status.last_error = None
            self._set_auto_state("reading", f"({path})")
            while not self._stop.is_set():
                line_bytes = await asyncio.to_thread(ser.readline)
                # 2台目が挿さった後に読んだ行は使わない(抜けただけなら、抜ける前に読んだ行は使う)
                candidates = list_candidates()
                self.status.candidate_count = len(candidates)
                text = line_bytes.decode("utf-8", errors="replace").strip() if line_bytes else ""
                if text and len(candidates) < 2:
                    self.status.last_line = text
                    await self.line_queue.put(text)
                if candidates != [path]:
                    return
        finally:
            with contextlib.suppress(Exception):
                ser.close()
            self.status.connected = False
            self.status.device = self.device

    async def _run(self) -> None:
        if self.device == AUTO_DEVICE:
            await self._run_auto()
            return
        delay = 1.0
        while not self._stop.is_set():
            ser: Optional[serial.Serial] = None
            try:
                LOGGER.info("Opening serial %s @ %s", self.device, self.baud)
                ser = serial.Serial(self.device, self.baud, timeout=1.0)
                self.status.connected = True
                self.status.message = "reading"
                self.status.last_error = None
                delay = 1.0
                while not self._stop.is_set():
                    line_bytes = await asyncio.to_thread(ser.readline)
                    if not line_bytes:
                        continue
                    text = line_bytes.decode("utf-8", errors="replace").strip()
                    if text:
                        self.status.last_line = text
                        await self.line_queue.put(text)
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001 — 再接続のため広く捕捉
                self.status.connected = False
                self.status.message = "disconnected"
                self.status.last_error = str(exc)
                LOGGER.warning("Serial error (%s): %s; retry in %.1fs", self.device, exc, delay)
                await asyncio.sleep(delay)
                delay = min(delay * 2, 60.0)
            finally:
                if ser is not None:
                    with contextlib.suppress(Exception):
                        ser.close()
                self.status.connected = False
                if not self._stop.is_set():
                    self.status.message = "reconnecting"
