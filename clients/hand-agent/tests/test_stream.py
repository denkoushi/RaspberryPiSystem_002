import asyncio
from time import sleep
from unittest.mock import MagicMock, patch

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from hand_agent.camera import FIXED_RATE, GET_CTRL, SET_CTRL, close_camera, open_camera
from hand_agent.config import AgentConfig, normalize_origin
from hand_agent.main import Stream, create_app, put_latest


@pytest.fixture
def config(monkeypatch):
    monkeypatch.setattr("hand_agent.config.load_dotenv", lambda: None)
    monkeypatch.setenv("ALLOWED_ORIGINS", " HTTPS://KIOSK.EXAMPLE:443/, ,http://kiosk.example:8080 ")
    return AgentConfig.load()


@pytest.fixture
def client(config):
    stream = Stream(config)
    with patch("hand_agent.main.open_camera", side_effect=OSError("offline")):
        with TestClient(create_app(config, stream)) as test_client:
            yield test_client, stream


@pytest.mark.parametrize("origin", [None, "https://kiosk.example", "HTTPS://KIOSK.EXAMPLE:443/", "http://kiosk.example:8080"])
def test_websocket_allowed(client, origin):
    test_client, stream = client
    headers = {} if origin is None else {"Origin": origin}
    with test_client.websocket_connect("/stream", headers=headers):
        assert len(stream.clients) == 1


@pytest.mark.parametrize("origin", ["https://other.example", "http://kiosk.example", "https://kiosk.example:444",
                                    "null", "", "https://kiosk.example/path", "https://user@kiosk.example"])
def test_rejected_before_accept(client, origin):
    test_client, stream = client
    with pytest.raises(WebSocketDisconnect) as exc:
        with test_client.websocket_connect("/stream", headers={"Origin": origin}):
            pytest.fail("unexpected acceptance")
    assert exc.value.code == 1008 and not stream.active.is_set()


@pytest.mark.parametrize("origin,allowed", [("HTTPS://KIOSK.EXAMPLE:443/", True), ("http://kiosk.example:8080", True),
                                            ("https://other.example", False), ("null", False)])
def test_cors(client, origin, allowed):
    test_client, _ = client
    headers = {"Origin": origin}
    path = "/api/agent/status"
    get = test_client.get(path, headers=headers)
    assert get.status_code == 200 and not get.json()["cameraOpen"]
    preflight = test_client.options(path, headers={**headers, "Access-Control-Request-Method": "GET"})
    assert preflight.status_code == (200 if allowed else 400)
    for response in (get, preflight):
        assert response.headers.get("access-control-allow-origin") == (origin if allowed else None)
        assert "access-control-allow-credentials" not in response.headers
    assert test_client.options(path, headers={**headers, "Access-Control-Request-Method": "POST"}).status_code == 400


def test_defaults(config, monkeypatch):
    monkeypatch.delenv("ALLOWED_ORIGINS")
    assert AgentConfig.load().allowed_origins == ()
    assert normalize_origin("http://[::1]:80/") == "http://[::1]"


def test_last_client_and_reconnect(config):
    async def scenario():
        stream = Stream(config)
        a, b = stream.subscribe(), stream.subscribe()
        stream.unsubscribe(a)
        assert stream.active.is_set()
        stream.unsubscribe(b)
        assert not stream.active.is_set()
        c = stream.subscribe()
        assert stream.active.is_set()
        stream.unsubscribe(c)
        assert not stream.active.is_set()

    asyncio.run(scenario())


def test_only_latest_survives():
    queue = asyncio.Queue(maxsize=1)
    put_latest(queue, 1)
    put_latest(queue, 2)
    assert queue.get_nowait() == 2


def test_control_failure_nonfatal(monkeypatch):
    cap = MagicMock()
    monkeypatch.setattr(cv2, "VideoCapture", lambda path, backend: cap)
    with patch("builtins.open", side_effect=PermissionError("denied")):
        assert open_camera("/dev/video2") == (cap, "denied", None)
    assert all(call.args[0] != cv2.CAP_PROP_BUFFERSIZE for call in cap.set.call_args_list)
    cap.release.assert_not_called()


def test_restores_camera_control(monkeypatch):
    cap = MagicMock()
    monkeypatch.setattr(cv2, "VideoCapture", lambda path, backend: cap)
    with patch("hand_agent.camera.control", return_value=b"original") as control:
        camera, _, saved = open_camera("/dev/video2")
        close_camera(camera, saved)
        assert [call.args[1:] for call in control.call_args_list] == [
            (GET_CTRL, FIXED_RATE), (SET_CTRL, FIXED_RATE), (SET_CTRL, b"original"),
        ]
    cap.release.assert_called_once()


def test_json_and_preview(config):
    cap = MagicMock()
    frame = np.zeros((240, 320, 3), np.uint8)

    def read():
        sleep(0.02)
        return True, frame

    cap.read.side_effect = read
    stream = Stream(config)
    with patch("hand_agent.main.open_camera", return_value=(cap, "disabled", None)) as camera, \
            patch("hand_agent.main.Tracker") as tracker:
        tracker.return_value.process.return_value = [[0.1, 0.2, -0.3]] * 21
        tracker.return_value.world = [[0.01, -0.02, 0.03]] * 21
        with TestClient(create_app(config, stream)) as client:
            camera.assert_not_called()
            with client.websocket_connect("/stream") as ws:
                msg = ws.receive_json()
                assert msg["type"] == "hand" and msg["seq"] == 1
                assert msg["landmarks"] == tracker.return_value.process.return_value
                assert msg["worldLandmarks"] == tracker.return_value.world
                assert msg["latencyMs"] >= 0 and msg["capturedAt"] > 10**12
                assert ws.receive_bytes().startswith(b"\xff\xd8")
                assert client.get("/api/agent/status").json()["dynamicFramerate"] == "disabled"
        cap.release.assert_called_once()
