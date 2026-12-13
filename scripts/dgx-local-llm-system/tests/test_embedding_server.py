import base64
import importlib.util
import json
import math
import os
import struct
import sys
import unittest
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch


MODULE_PATH = Path(__file__).resolve().parents[1] / "embedding-server.py"


def load_module(**env):
    defaults = {
        "EMBEDDING_BACKEND": "clip",
        "EMBEDDING_TRUNCATE_DIM": "",
        "EMBEDDING_NORMALIZE": "true",
        "EMBEDDING_MODEL_ID": "",
        "EMBEDDING_HF_MODEL": "",
        "EMBEDDING_DEVICE": "cpu",
    }
    with patch.dict(os.environ, {**defaults, **env}):
        spec = importlib.util.spec_from_file_location("dgx_embedding_server", MODULE_PATH)
        module = importlib.util.module_from_spec(spec)
        assert spec.loader is not None
        sys.modules[spec.name] = module
        spec.loader.exec_module(module)
        return module


class MemoryConnection:
    def __init__(self, request):
        self.request = BytesIO(request)
        self.response = BytesIO()

    def makefile(self, mode, *args):
        return self.request

    def sendall(self, data):
        self.response.write(data)


def request(module, method, path, payload=None):
    body = json.dumps(payload).encode() if payload is not None else b""
    connection = MemoryConnection(
        f"{method} {path} HTTP/1.0\r\nContent-Length: {len(body)}\r\n\r\n".encode() + body
    )
    module.Handler(connection, ("127.0.0.1", 12345), SimpleNamespace())
    headers, response = connection.response.getvalue().split(b"\r\n\r\n", 1)
    return int(headers.split()[1]), response


class EmbeddingServerTests(unittest.TestCase):
    def test_import_without_model_dependencies_preserves_defaults(self):
        with patch.dict(sys.modules, {name: None for name in ("torch", "transformers", "sentence_transformers", "PIL")}):
            module = load_module()
        self.assertEqual(module.BACKEND, "clip")
        self.assertEqual(module.MODEL_ID, "clip-ViT-B-32")
        self.assertEqual(module.HF_MODEL, "openai/clip-vit-base-patch32")
        self.assertIsNone(module.IMAGE_EMBEDDER)
        self.assertIsNone(module.TRUNCATE_DIM)

    def test_truncate_and_renormalize_fake_backend(self):
        for backend in ("clip", "embeddinggemma2"):
            with self.subTest(backend=backend):
                module = load_module(EMBEDDING_BACKEND=backend, EMBEDDING_TRUNCATE_DIM="2")
                module.IMAGE_EMBEDDER = Mock(return_value=[3.0, 4.0, 12.0])
                vector = module.image_embedding_from_jpeg(b"fake-jpeg")
                self.assertEqual(len(vector), 2)
                self.assertEqual(vector, [0.6, 0.8])
                self.assertAlmostEqual(math.sqrt(sum(v * v for v in vector)), 1.0)
                module.IMAGE_EMBEDDER.assert_called_once_with(b"fake-jpeg")

    def test_truncate_without_normalization(self):
        module = load_module(EMBEDDING_TRUNCATE_DIM="2", EMBEDDING_NORMALIZE="false")
        module.IMAGE_EMBEDDER = lambda jpeg: [3.0, 4.0, 12.0]
        self.assertEqual(module.image_embedding_from_jpeg(b"fake-jpeg"), [3.0, 4.0])

    def test_no_truncation_preserves_vector(self):
        module = load_module()
        module.IMAGE_EMBEDDER = lambda jpeg: [3.0, 4.0, 12.0]
        self.assertEqual(module.image_embedding_from_jpeg(b"fake-jpeg"), [3.0, 4.0, 12.0])

    def test_invalid_truncate_dimension_at_import(self):
        for value in ("0", "-1", "1.5", "invalid"):
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "EMBEDDING_TRUNCATE_DIM"):
                load_module(EMBEDDING_TRUNCATE_DIM=value)

    def test_truncate_dimension_exceeding_vector_length(self):
        module = load_module(EMBEDDING_TRUNCATE_DIM="4")
        module.IMAGE_EMBEDDER = lambda jpeg: [3.0, 4.0, 12.0]
        with self.assertRaisesRegex(ValueError, "EMBEDDING_TRUNCATE_DIM.*between 1 and 3"):
            module.image_embedding_from_jpeg(b"fake-jpeg")

    def test_unknown_backend_at_import(self):
        with self.assertRaisesRegex(ValueError, "Unknown EMBEDDING_BACKEND.*unknown"):
            load_module(EMBEDDING_BACKEND="unknown")

    def test_embeddinggemma2_load_and_encode_contract(self):
        module = load_module(EMBEDDING_BACKEND="embeddinggemma2", EMBEDDING_HF_MODEL="google/embeddinggemma-2")
        image = Mock()
        image.convert.return_value = rgb_image = object()
        image_api = SimpleNamespace(open=Mock(return_value=image))
        model = Mock()
        model.encode.return_value = [[0.6, 0.8]]
        constructor = Mock(return_value=model)
        with patch.dict(sys.modules, {
            "torch": SimpleNamespace(),
            "PIL": SimpleNamespace(Image=image_api),
            "sentence_transformers": SimpleNamespace(SentenceTransformer=constructor),
            "transformers": None,
        }):
            module.IMAGE_EMBEDDER = module.load_image_embedder()
            vector = module.image_embedding_from_jpeg(b"fake-jpeg")
        constructor.assert_called_once_with("google/embeddinggemma-2", device="cpu", config_kwargs={"audio_config": None})
        image.convert.assert_called_once_with("RGB")
        model.encode.assert_called_once_with([rgb_image], normalize_embeddings=True)
        self.assertEqual(vector, [0.6, 0.8])

    def test_embed_default_and_overridden_model_id(self):
        module = load_module()
        module.IMAGE_EMBEDDER = Mock(return_value=[0.6, 0.8])
        encoded = base64.b64encode(b"fake-jpeg").decode()
        for override, expected in ((None, "clip-ViT-B-32"), ("new-model", "new-model")):
            with self.subTest(model_id=override):
                payload = {"jpegBase64": encoded}
                if override is not None:
                    payload["modelId"] = override
                status, body = request(module, "POST", "/embed", payload)
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(body), {"embedding": [0.6, 0.8], "modelId": expected})
        self.assertEqual(module.IMAGE_EMBEDDER.call_count, 2)
        module.IMAGE_EMBEDDER.assert_called_with(b"fake-jpeg")

    def test_embed_missing_jpeg_base64(self):
        module = load_module()
        module.IMAGE_EMBEDDER = Mock()
        status, body = request(module, "POST", "/embed", {})
        self.assertEqual(status, 400)
        self.assertEqual(json.loads(body), {"error": "jpegBase64 is required"})
        module.IMAGE_EMBEDDER.assert_not_called()

    def test_healthz_without_loading_model(self):
        module = load_module()
        status, body = request(module, "GET", "/healthz")
        self.assertEqual(status, 200)
        self.assertEqual(body, b"ok\n")
        self.assertIsNone(module.IMAGE_EMBEDDER)


def jpeg_b64(width=200, height=100, pattern=False):
    from PIL import Image

    image = Image.new("RGB", (width, height), (128, 128, 128))
    if pattern:
        pixels = image.load()
        for x in range(width):
            for y in range(height):
                pixels[x, y] = (255, 255, 255) if (x // 2 + y // 2) % 2 else (0, 0, 0)
    buffer = BytesIO()
    image.save(buffer, "PNG")
    return base64.b64encode(buffer.getvalue()).decode()


class FakePalletBackend:
    def __init__(self, boxes, scores, hidden=768):
        self.boxes = boxes
        self.scores = scores
        self.hidden = hidden

    def detect(self, image, prompts, threshold):
        return self.boxes, self.scores

    def embed(self, crop):
        return [1.0] * (self.hidden * 2)


class FakeChild:
    """spawn を使わない偽の子プロセス。handler(msg) が返した値を応答にし、DIE なら落ちたことにする。"""

    DIE = object()
    HANG = object()

    def __init__(self, handler):
        self.handler = handler
        self.replies = []
        self.dead = False
        self.hang = False
        self.killed = False

    # 親側の接続
    def send(self, message):
        if self.dead:
            raise OSError("closed")
        reply = self.handler(message)
        if reply is FakeChild.DIE:
            self.dead = True
        elif reply is FakeChild.HANG:
            self.hang = True
        else:
            self.replies.append(reply)

    def poll(self, timeout):
        return False if self.hang else True

    def recv(self):
        if self.replies:
            return self.replies.pop(0)
        raise EOFError

    def close(self):
        pass

    # プロセス側
    def is_alive(self):
        return not self.dead and not self.killed

    def kill(self):
        self.killed = True

    def join(self, timeout=None):
        pass


def fake_spawner(handler):
    children = []

    def spawn():
        child = FakeChild(handler)
        children.append(child)
        return child, child

    spawn.children = children
    return spawn


class PalletAnalyzeTests(unittest.TestCase):
    def enabled(self, boxes=(), scores=()):
        module = load_module(PALLET_VISION_ENABLED="true")
        backend = FakePalletBackend(list(boxes), list(scores))

        def handler(message):
            try:
                return ("ok", module.run_pallet_analysis(backend, *message))
            except module.PalletRequestError as exc:
                return ("bad_request", str(exc))

        module.PALLET_WORKER = module.PalletWorker(spawn=fake_spawner(handler), clock=lambda: 0.0)
        return module

    def test_disabled_returns_404(self):
        module = load_module()
        status, _ = request(module, "POST", "/pallet/analyze", {"jpegBase64": jpeg_b64()})
        self.assertEqual(status, 404)

    def test_request_validation(self):
        module = self.enabled()
        good = jpeg_b64()
        bad_payloads = [
            {},
            {"jpegBase64": "!!!"},
            {"jpegBase64": good, "prompts": []},
            {"jpegBase64": good, "prompts": [1]},
            {"jpegBase64": good, "threshold": 0},
            {"jpegBase64": good, "threshold": "0.1"},
            {"jpegBase64": good, "maxDetections": 0},
            {"jpegBase64": good, "maxDetections": 1.5},
            {"jpegBase64": base64.b64encode(b"not an image").decode()},
        ]
        for payload in bad_payloads:
            with self.subTest(payload=str(payload)[:40]):
                status, body = request(module, "POST", "/pallet/analyze", payload)
                self.assertEqual(status, 400)
                self.assertIn("error", json.loads(body))

    def test_oversized_image_rejected(self):
        module = self.enabled()
        module.PALLET_MAX_IMAGE_BYTES = 10
        status, _ = request(module, "POST", "/pallet/analyze", {"jpegBase64": jpeg_b64()})
        self.assertEqual(status, 400)

    def test_response_shape_embedding_clip_and_nms(self):
        module = self.enabled(
            boxes=[[10, 10, 110, 90], [12, 12, 112, 92], [150, 20, 400, 60], [30, 30, 33, 33]],
            scores=[0.5, 0.4, 0.3, 0.9],
        )
        status, body = request(
            module, "POST", "/pallet/analyze", {"jpegBase64": jpeg_b64(200, 100, pattern=True)}
        )
        self.assertEqual(status, 200)
        result = json.loads(body)
        self.assertEqual(result["modelId"], "owlv2-base+dinov3-vitb16")
        self.assertEqual((result["width"], result["height"]), (200, 100))
        detections = result["detections"]
        # 小さい箱は落ち、重なる箱は NMS で 1 つになる
        self.assertEqual([d["score"] for d in detections], [0.5, 0.3])
        self.assertEqual(detections[0]["box"], [10.0, 10.0, 110.0, 90.0])
        # 画像の外へはみ出した箱は画像内に切る
        self.assertEqual(detections[1]["box"], [150.0, 20.0, 200.0, 60.0])
        for d in detections:
            vector = struct.unpack("<1536f", base64.b64decode(d["embeddingBase64"]))
            self.assertAlmostEqual(math.sqrt(sum(v * v for v in vector)), 1.0, places=5)
            self.assertTrue(0.0 <= d["load"] <= 1.0)

    def test_max_detections_and_default_sort(self):
        module = self.enabled(
            boxes=[[0, 0, 20, 20], [50, 0, 70, 20], [100, 0, 120, 20]], scores=[0.2, 0.8, 0.5]
        )
        status, body = request(
            module, "POST", "/pallet/analyze", {"jpegBase64": jpeg_b64(), "maxDetections": 2}
        )
        self.assertEqual(status, 200)
        self.assertEqual([d["score"] for d in json.loads(body)["detections"]], [0.8, 0.5])

    def test_oversized_pixels_rejected_before_the_child(self):
        module = self.enabled()
        module.PALLET_MAX_PIXELS = 100
        spawn = module.PALLET_WORKER._spawn
        status, _ = request(module, "POST", "/pallet/analyze", {"jpegBase64": jpeg_b64(200, 100)})
        self.assertEqual(status, 400)
        self.assertEqual(spawn.children, [])

    def test_child_is_started_lazily_and_embed_is_untouched(self):
        module = self.enabled()
        spawn = module.PALLET_WORKER._spawn
        module.IMAGE_EMBEDDER = Mock(return_value=[0.6, 0.8])
        status, _ = request(module, "POST", "/embed", {"jpegBase64": base64.b64encode(b"x").decode()})
        self.assertEqual(status, 200)
        self.assertEqual(spawn.children, [])
        request(module, "POST", "/pallet/analyze", {"jpegBase64": jpeg_b64()})
        request(module, "POST", "/pallet/analyze", {"jpegBase64": jpeg_b64()})
        self.assertEqual(len(spawn.children), 1)

    def test_main_process_never_sets_torch_threads(self):
        source = MODULE_PATH.read_text()
        self.assertEqual(source.count("set_num_threads"), 1)
        init = source[source.index("class PalletBackend"):source.index("def detect")]
        self.assertIn("set_num_threads", init)

    def test_busy_returns_503_immediately(self):
        module = self.enabled()
        worker = module.PALLET_WORKER
        self.assertTrue(worker._busy.acquire(blocking=False))
        status, body = request(module, "POST", "/pallet/analyze", {"jpegBase64": jpeg_b64()})
        worker._busy.release()
        self.assertEqual(status, 503)
        self.assertIn("busy", json.loads(body)["error"])
        self.assertEqual(worker._spawn.children, [])


    def test_nms_is_class_agnostic_and_keeps_distant_boxes(self):
        module = load_module()
        boxes = [[0, 0, 10, 10], [1, 1, 11, 11], [50, 50, 60, 60]]
        self.assertEqual(module.pallet_nms(boxes, [0.3, 0.9, 0.5], 0.5), [1, 2])

    def test_nms_drops_box_mostly_inside_a_higher_scoring_box(self):
        module = load_module()
        # パレット全体の箱と、その中の部品の箱(IoU は小さいが大部分が内側)
        boxes = [[800.0, 240.0, 1200.0, 660.0], [985.0, 380.0, 1105.0, 525.0], [1300.0, 240.0, 1700.0, 660.0]]
        self.assertEqual(module.pallet_nms(boxes, [0.32, 0.15, 0.2], 0.5), [0, 2])

    def test_load_larger_for_high_edge_image(self):
        from PIL import Image

        module = load_module()
        flat = Image.new("RGB", (100, 100), (128, 128, 128))
        busy = Image.open(BytesIO(base64.b64decode(jpeg_b64(100, 100, pattern=True))))
        flat_load = module.pallet_load(flat)
        busy_load = module.pallet_load(busy)
        self.assertEqual(flat_load, 0.0)
        self.assertGreater(busy_load, flat_load)
        self.assertLessEqual(busy_load, 1.0)


class PalletWorkerTests(unittest.TestCase):
    ARGS = (b"jpeg", ["a tray"], 0.1, 12)

    def make(self, handler, clock=None):
        module = load_module(PALLET_VISION_ENABLED="true")
        now = {"t": 0.0}
        spawn = fake_spawner(handler)
        worker = module.PalletWorker(spawn=spawn, clock=clock or (lambda: now["t"]), backoff_sec=60, timeout_sec=1)
        return module, worker, spawn, now

    def test_dead_child_gives_503_then_restarts_after_backoff(self):
        replies = iter([FakeChild.DIE, ("ok", {"detections": []})])
        module, worker, spawn, now = self.make(lambda message: next(replies))
        with self.assertRaises(module.PalletUnavailable):
            worker.analyze(*self.ARGS)
        self.assertEqual(len(spawn.children), 1)
        now["t"] = 30.0
        with self.assertRaisesRegex(module.PalletUnavailable, "restarting"):
            worker.analyze(*self.ARGS)
        self.assertEqual(len(spawn.children), 1)
        now["t"] = 61.0
        self.assertEqual(worker.analyze(*self.ARGS), {"detections": []})
        self.assertEqual(len(spawn.children), 2)

    def test_model_load_failure_backs_off_instead_of_reloading(self):
        module, worker, spawn, now = self.make(lambda message: ("load_failed", "OSError"))
        with self.assertRaises(module.PalletUnavailable):
            worker.analyze(*self.ARGS)
        for t in (1.0, 30.0, 59.0):
            now["t"] = t
            with self.assertRaises(module.PalletUnavailable):
                worker.analyze(*self.ARGS)
        self.assertEqual(len(spawn.children), 1)

    def test_timeout_kills_the_child_and_backs_off(self):
        module, worker, spawn, now = self.make(lambda message: FakeChild.HANG)
        with self.assertRaisesRegex(module.PalletUnavailable, "timeout"):
            worker.analyze(*self.ARGS)
        self.assertTrue(spawn.children[0].killed)
        with self.assertRaisesRegex(module.PalletUnavailable, "restarting"):
            worker.analyze(*self.ARGS)

    def test_child_error_keeps_the_child(self):
        module, worker, spawn, now = self.make(lambda message: ("error", "RuntimeError"))
        with self.assertRaises(module.PalletUnavailable):
            worker.analyze(*self.ARGS)
        with self.assertRaises(module.PalletUnavailable):
            worker.analyze(*self.ARGS)
        self.assertEqual(len(spawn.children), 1)

    def test_bad_request_from_child_is_400(self):
        module, worker, spawn, now = self.make(lambda message: ("bad_request", "image could not be decoded"))
        with self.assertRaises(module.PalletRequestError):
            worker.analyze(*self.ARGS)


if __name__ == "__main__":
    unittest.main()
