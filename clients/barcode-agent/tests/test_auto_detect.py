from __future__ import annotations

import asyncio
import os
from collections import deque

from fastapi.testclient import TestClient

from barcode_agent import serial_reader
from barcode_agent.config import AgentConfig
from barcode_agent.main import WebSocketManager, create_app
from barcode_agent.serial_reader import SerialLineReader


def make_pty():
    master, slave = os.openpty()
    return master, os.ttyname(slave), slave


def make_reader(device: str = "auto") -> SerialLineReader:
    return SerialLineReader(
        device, 9600, asyncio.Queue(), scan_interval=0.05, read_timeout=0.05
    )


async def until(predicate, timeout: float = 3.0) -> None:
    deadline = asyncio.get_running_loop().time() + timeout
    while not predicate():
        assert asyncio.get_running_loop().time() < deadline, "timeout"
        await asyncio.sleep(0.02)


def test_opens_when_one_candidate_appears_and_queues_line(monkeypatch):
    asyncio.run(check_opens_when_one_candidate_appears_and_queues_line(monkeypatch))


async def check_opens_when_one_candidate_appears_and_queues_line(monkeypatch):
    master, path, slave = make_pty()
    found: list[str] = []
    monkeypatch.setattr(serial_reader, "list_candidates", lambda: list(found))
    reader = make_reader()
    reader.start()
    try:
        await until(lambda: reader.status.candidate_count == 0)
        assert not reader.status.connected and reader.status.device == "auto"
        found.append(path)
        await until(lambda: reader.status.connected)
        assert reader.status.device == path
        os.write(master, b"ABC123\n")
        assert await asyncio.wait_for(reader.line_queue.get(), 3) == "ABC123"
    finally:
        await reader.shutdown()
        os.close(master)
        os.close(slave)
    assert not reader.status.connected


def test_two_candidates_at_start_is_not_opened(monkeypatch):
    asyncio.run(check_two_candidates_at_start_is_not_opened(monkeypatch))


async def check_two_candidates_at_start_is_not_opened(monkeypatch):
    monkeypatch.setattr(serial_reader, "list_candidates", lambda: ["/dev/ttyACM0", "/dev/ttyUSB0"])
    reader = make_reader()
    reader.start()
    try:
        await until(lambda: reader.status.candidate_count == 2)
        await asyncio.sleep(0.2)
        assert reader.status.connected is False
        assert reader.status.message == "multiple readers"
        assert reader.status.device == "auto"
    finally:
        await reader.shutdown()


def test_closes_when_second_candidate_appears_and_resumes(monkeypatch):
    asyncio.run(check_closes_when_second_candidate_appears_and_resumes(monkeypatch))


async def check_closes_when_second_candidate_appears_and_resumes(monkeypatch):
    master, path, slave = make_pty()
    found = [path]
    monkeypatch.setattr(serial_reader, "list_candidates", lambda: list(found))
    reader = make_reader()
    reader.start()
    try:
        await until(lambda: reader.status.connected)
        found.append("/dev/ttyUSB9")
        os.write(master, b"IGNORED\n")
        await until(lambda: not reader.status.connected)
        assert reader.line_queue.empty()
        assert reader.status.candidate_count == 2
        found.pop()
        await until(lambda: reader.status.connected)
        os.write(master, b"AGAIN\n")
        assert await asyncio.wait_for(reader.line_queue.get(), 3) == "AGAIN"
    finally:
        await reader.shutdown()
        os.close(master)
        os.close(slave)


def test_status_endpoint_reports_candidate_count(monkeypatch):
    config = AgentConfig(
        rest_host="127.0.0.1", rest_port=7072, log_level="INFO",
        serial_device="auto", serial_baud=9600, allowed_origins=(),
    )
    auto = make_reader()
    auto.status.candidate_count = 2
    path_reader = make_reader("/dev/ttyACM0")
    assert path_reader.status.candidate_count is None
    for reader, expected in ((auto, 2), (path_reader, None)):
        app = create_app(config, reader, WebSocketManager(), deque(), {"event": None})
        with TestClient(app) as client:
            body = client.get("/api/agent/status").json()
        assert body["candidateCount"] == expected
        assert body["readerConnected"] is False
