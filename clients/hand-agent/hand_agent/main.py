import asyncio
import logging
from collections import deque
from contextlib import asynccontextmanager, suppress
from statistics import median
from time import monotonic, time_ns

import cv2
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from .camera import open_camera
from .config import normalize_origin
from .tracker import Tracker


def allowed(origin, origins):
    try:
        return normalize_origin(origin) in origins
    except ValueError:
        return False


class OriginCORSMiddleware(CORSMiddleware):
    def is_allowed_origin(self, origin):
        return allowed(origin, self.allow_origins)


def put_latest(queue, item):
    if queue.full():
        queue.get_nowait()
    queue.put_nowait(item)


def preview(frame):
    ok, data = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 60])
    return data.tobytes() if ok else None


class Stream:
    def __init__(self, config):
        self.config = config
        self.clients = set()
        self.active = asyncio.Event()
        self.stopping = False
        self.close_timer = None
        self.camera_open = False
        self.dynamic_framerate = None
        self.error = None
        self.times = deque(maxlen=60)
        self.durations = deque(maxlen=60)
        self.frames = asyncio.Queue(maxsize=1)

    def subscribe(self):
        if self.close_timer:
            self.close_timer.cancel()
            self.close_timer = None
        queue = asyncio.Queue(maxsize=1)
        self.clients.add(queue)
        self.active.set()
        return queue

    def unsubscribe(self, queue):
        self.clients.remove(queue)
        if not self.clients:
            self.close_timer = asyncio.get_running_loop().call_later(2, self.active.clear)

    def status(self):
        fps = 0
        if self.camera_open and len(self.times) > 1 and monotonic() - self.times[-1] < 1:
            fps = (len(self.times) - 1) / (self.times[-1] - self.times[0])
        return dict(cameraOpen=self.camera_open, fps=round(fps, 2),
                    inferenceMs=round(median(self.durations), 2) if self.durations else None,
                    model=self.config.model, threads=self.config.threads,
                    dynamicFramerate=self.dynamic_framerate, lastError=self.error,
                    restPort=self.config.rest_port)

    async def capture(self):
        while True:
            await self.active.wait()
            if self.stopping:
                return
            cap = None
            try:
                cap, self.dynamic_framerate = await asyncio.to_thread(open_camera, self.config.device)
                self.camera_open = True
                self.times.clear()
                self.durations.clear()
                while self.active.is_set() and not self.stopping:
                    ok, frame = await asyncio.to_thread(cap.read)
                    if not ok or frame.shape[:2] != (240, 320):
                        raise OSError("Expected a 320x240 camera frame")
                    if self.clients:
                        put_latest(self.frames, (frame, time_ns() // 1_000_000, monotonic()))
            except Exception as error:
                self.error = str(error)
            finally:
                self.camera_open = False
                if cap is not None:
                    await asyncio.to_thread(cap.release)
            if self.active.is_set() and not self.stopping:
                await asyncio.sleep(1)

    async def infer(self):
        config = self.config
        tracker = None
        seq = 0
        last_capture = last_preview = last_hand = last_palm = 0
        while True:
            frame, epoch, captured = await self.frames.get()
            try:
                if tracker is None:
                    tracker = await asyncio.to_thread(Tracker, config.model_dir, config.model, config.threads)
                if captured - last_capture > 0.5:
                    tracker.crop = None
                last_capture = captured
                # 手が1秒いないときは、手のひら探し(lite で約58ms)を0.15秒に1回へ落として CPU を空ける。
                # 小窓の映像は止めず、推論だけを飛ばす。
                landmarks = []
                if tracker.crop is not None or captured - last_hand <= 1 or captured - last_palm >= 0.15:
                    if tracker.crop is None:
                        last_palm = captured
                    start = monotonic()
                    landmarks = await asyncio.to_thread(tracker.process, frame)
                    end = monotonic()
                    if landmarks:
                        last_hand = captured
                    self.durations.append(1000 * (end - start))
                    self.times.append(end)
                jpeg = None
                if captured - last_preview >= 0.2:
                    jpeg = await asyncio.to_thread(preview, frame)
                    last_preview = captured
                seq += 1
                info = dict(type="hand", seq=seq, capturedAt=epoch, width=320, height=240,
                            landmarks=landmarks, worldLandmarks=tracker.world if landmarks else [])
                for queue in self.clients:
                    put_latest(queue, (info, captured, jpeg))
            except Exception as error:
                self.error = str(error)
                tracker = None
                await asyncio.sleep(1)


async def send_frames(ws, queue):
    while True:
        info, captured, jpeg = await queue.get()
        await ws.send_json(dict(info, latencyMs=round(1000 * (monotonic() - captured), 2)))
        if jpeg is not None:
            await ws.send_bytes(jpeg)


def create_app(config, stream):
    @asynccontextmanager
    async def lifespan(app):
        capture = asyncio.create_task(stream.capture())
        infer = asyncio.create_task(stream.infer())
        try:
            yield
        finally:
            stream.stopping = True
            if stream.close_timer:
                stream.close_timer.cancel()
            stream.active.set()
            infer.cancel()
            await asyncio.gather(capture, infer, return_exceptions=True)

    app = FastAPI(lifespan=lifespan)
    app.add_middleware(OriginCORSMiddleware, allow_origins=config.allowed_origins, allow_methods=["GET"])

    @app.get("/api/agent/status")
    async def status():
        return stream.status()

    @app.websocket("/stream")
    async def websocket(ws: WebSocket):
        origins = ws.headers.getlist("origin")
        if origins and (len(origins) != 1 or not allowed(origins[0], config.allowed_origins)):
            logging.warning("Rejected WebSocket origin: %s", origins[0])
            await ws.close(code=1008)
            return
        queue = stream.subscribe()
        try:
            await ws.accept()
            sender = asyncio.create_task(send_frames(ws, queue))
            try:
                while (await ws.receive())["type"] != "websocket.disconnect":
                    pass
            finally:
                sender.cancel()
                with suppress(asyncio.CancelledError, WebSocketDisconnect, OSError):
                    await sender
        finally:
            stream.unsubscribe(queue)

    return app
