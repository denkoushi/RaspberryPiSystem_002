from __future__ import annotations

import asyncio

from nfc_agent import reader as reader_module
from nfc_agent.reader import ReaderService


class FakeMonitor:
    instances = 0

    def __init__(self):
        FakeMonitor.instances += 1
        self.observers = []

    def addObserver(self, observer):
        self.observers.append(observer)

    def deleteObserver(self, observer):
        self.observers.remove(observer)


def _service(monkeypatch, present: list[str]) -> ReaderService:
    FakeMonitor.instances = 0
    monkeypatch.setattr(reader_module, "CardMonitor", FakeMonitor)
    monkeypatch.setattr(reader_module, "readers", lambda: list(present))
    loop = asyncio.new_event_loop()
    service = ReaderService(asyncio.Queue(), loop)
    service.start("pcsc")
    return service


def test_unplugging_the_reader_is_reported_without_restart(monkeypatch):
    present = ["RC-S300"]
    service = _service(monkeypatch, present)
    assert service.get_status().connected is True

    present.clear()
    status = service.get_status()
    assert status.connected is False
    assert status.last_error == "no-readers"

    present.append("RC-S300")
    status = service.get_status()
    assert status.connected is True
    assert status.last_error is None
    assert FakeMonitor.instances == 1


def test_reader_plugged_in_after_start_starts_monitoring(monkeypatch):
    present: list[str] = []
    service = _service(monkeypatch, present)
    assert service.get_status().connected is False
    assert FakeMonitor.instances == 0

    present.append("RC-S300")
    status = service.get_status()
    assert status.connected is True
    assert status.reader_name == "RC-S300"
    assert FakeMonitor.instances == 1
    assert service.observer is not None and service.observer.status is service.status
