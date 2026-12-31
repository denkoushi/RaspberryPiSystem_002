import sqlite3
from pathlib import Path

import pytest
from nfc_agent.queue_store import QueueStore


def test_event_key_is_preserved_across_queue_reload(tmp_path: Path) -> None:
    database = tmp_path / "queue.db"
    store = QueueStore(database)
    event_id = store.enqueue({"uid": "abc", "eventKey": "test-event-key"})

    reloaded = QueueStore(database)
    events = reloaded.list_events()

    assert events == [
        (event_id, {"uid": "abc", "eventKey": "test-event-key"})
    ]


def test_queue_releases_connection_after_read(tmp_path: Path, monkeypatch) -> None:
    queue = QueueStore(tmp_path / "queue.db")
    connection = sqlite3.connect(queue.path)
    monkeypatch.setattr(sqlite3, "connect", lambda path: connection)
    assert queue.count() == 0
    with pytest.raises(sqlite3.ProgrammingError):
        connection.execute("SELECT 1")
