import asyncio
from unittest.mock import AsyncMock

from barcode_agent.main import WebSocketManager


def test_disconnect_during_send_does_not_stop_broadcast():
    manager = WebSocketManager()
    peer = AsyncMock()
    peer.send_json.side_effect = lambda message: manager.connections.discard(peer)
    manager.connections.add(peer)
    assert asyncio.run(manager.broadcast({"eventId": 1}))
    assert not manager.connections


def test_broken_pipe_only_removes_failed_peer():
    manager = WebSocketManager()
    broken = AsyncMock()
    broken.send_json.side_effect = BrokenPipeError()
    healthy = AsyncMock()
    manager.connections.update((broken, healthy))
    assert asyncio.run(manager.broadcast({"eventId": 2}))
    healthy.send_json.assert_awaited_once_with({"eventId": 2})
    assert manager.connections == {healthy}
