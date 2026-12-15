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
    def __init__(self, hidden=768):
        self.hidden = hidden
        self.embed_calls = 0

    def embed(self, crop):
        self.embed_calls += 1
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
    def enabled(self):
        module = load_module(PALLET_VISION_ENABLED="true")
        backend = FakePalletBackend()
        module.TEST_BACKEND = backend

        def handler(message):
            try:
                return ("ok", module.run_pallet_analysis(backend, *message))
            except module.PalletRequestError as exc:
                return ("bad_request", str(exc))

        module.PALLET_WORKER = module.PalletWorker(spawn=fake_spawner(handler), clock=lambda: 0.0)
        return module

    def test_person_pose_without_pallets(self):
        import numpy as np

        module = self.enabled()
        module.PALLET_PERSON_POSE_ENABLED = True
        det = Mock(return_value=np.array([[-1, 10, 150, 110]]))
        pose = Mock(return_value=(np.array([[[50, 75]] * 17]), np.full((1, 17), 0.75)))
        module.pallet_pose_models = lambda: (det, pose)
        status, body = request(module, "POST", "/pallet/analyze", {"jpegBase64": jpeg_b64(), "boxes": []})
        self.assertEqual(status, 200)
        result = json.loads(body)
        self.assertEqual(result["peopleModelId"], "rtmpose-m+yolox-m")
        self.assertEqual(result["people"], [{
            "box": [0, 0.1, 0.75, 1], "score": 0.75, "keypoints": [[0.25, 0.75, 0.75]] * 17,
        }])

    def test_pose_extends_box_only_for_confident_joints(self):
        import numpy as np

        module = self.enabled()
        module.PALLET_PERSON_POSE_ENABLED = True
        det = Mock(return_value=np.array([[40, 20, 160, 80]]))
        points = np.array([[[10, 90], [190, 5]] + [[0, 0]] * 15])
        pose = Mock(return_value=(points, np.array([[0.3, 0.8] + [0.29] * 15])))
        with patch.dict(sys.modules, rtmlib=SimpleNamespace(YOLOX=Mock(return_value=det), RTMPose=Mock(return_value=pose))), \
                patch.dict(os.environ, PALLET_POSE_DET_ONNX=__file__, PALLET_POSE_ONNX=__file__):
            result = module.analyze_pallet(base64.b64decode(jpeg_b64()), [])
            self.assertEqual(sys.modules["rtmlib"].YOLOX.call_args.kwargs["score_thr"], 0.3)
        self.assertEqual(result["people"][0]["box"], [0.05, 0.05, 0.95, 0.9])

    def test_pose_load_failure_logged_once_keeps_pallets(self):
        module = self.enabled()
        module.PALLET_PERSON_POSE_ENABLED = True
        with patch.dict(sys.modules, rtmlib=SimpleNamespace(YOLOX=Mock(), RTMPose=Mock())), \
                patch.dict(os.environ, PALLET_POSE_ONNX="/missing/model.onnx"), patch("builtins.print") as log:
            for _ in range(2):
                result = module.analyze_pallet(base64.b64decode(jpeg_b64()), [[0, 0, 1, 1]])
                self.assertNotIn("people", result)
                self.assertEqual(len(result["detections"]), 1)
            log.assert_called_once()

    def test_too_many_people_does_not_return_partial_masks(self):
        module = self.enabled()
        module.PALLET_PERSON_POSE_ENABLED = True
        module.pallet_pose_models = lambda: (lambda image: [[0, 0, 10, 10]] * 31, Mock())
        self.assertNotIn("people", module.analyze_pallet(base64.b64decode(jpeg_b64()), []))

    def test_person_pose_disabled(self):
        module = self.enabled()
        module.pallet_pose_models = Mock()
        result = module.analyze_pallet(base64.b64decode(jpeg_b64()), [[0, 0, 1, 1]])
        module.pallet_pose_models.assert_not_called()
        self.assertNotIn("people", result)
        self.assertNotIn("peopleModelId", result)

    def test_person_pose_failure_keeps_pallets(self):
        module = self.enabled()
        module.PALLET_PERSON_POSE_ENABLED = True
        module.pallet_pose_models = Mock(side_effect=RuntimeError())
        result = module.analyze_pallet(base64.b64decode(jpeg_b64()), [[0, 0, 1, 1]])
        self.assertEqual(len(result["detections"]), 1)
        self.assertNotIn("people", result)
        self.assertNotIn("peopleModelId", result)

    def test_no_person_does_not_pose_whole_image(self):
        module = self.enabled()
        module.PALLET_PERSON_POSE_ENABLED = True
        pose = Mock()
        module.pallet_pose_models = lambda: (lambda image: [], pose)
        self.assertEqual(module.analyze_pallet(base64.b64decode(jpeg_b64()), [])["people"], [])
        pose.assert_not_called()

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
            {"jpegBase64": good},
            {"jpegBase64": good, "boxes": "x"},
            {"jpegBase64": good, "boxes": [[0.1, 0.1, 0.5]]},
            {"jpegBase64": good, "boxes": [[0.1, 0.1, 0.5, "a"]]},
            {"jpegBase64": good, "boxes": [[0.1, 0.1, 1.5, 0.5]]},
            {"jpegBase64": good, "boxes": [[0.5, 0.1, 0.1, 0.5]]},
            {"jpegBase64": good, "boxes": [[0.1, 0.5, 0.5, 0.5]]},
            {"jpegBase64": good, "boxes": [[0.1, 0.1, 0.5, 0.5]] * 33},
            {"jpegBase64": good, "boxes": [[0.1, 0.1, 0.5, 10**400]]},
            {"jpegBase64": base64.b64encode(b"not an image").decode(), "boxes": []},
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

    def test_response_has_one_feature_per_box(self):
        module = self.enabled()
        boxes = [[0.05, 0.1, 0.55, 0.9], [0.75, 0.2, 1.0, 0.6]]
        status, body = request(
            module, "POST", "/pallet/analyze", {"jpegBase64": jpeg_b64(200, 100, pattern=True), "boxes": boxes}
        )
        self.assertEqual(status, 200)
        result = json.loads(body)
        self.assertEqual(result["modelId"], "llm-boxes+dinov3-vitb16")
        self.assertEqual((result["width"], result["height"]), (200, 100))
        detections = result["detections"]
        self.assertEqual(len(detections), 2)
        self.assertEqual([round(v, 6) for v in detections[0]["box"]], [10.0, 10.0, 110.0, 90.0])
        self.assertEqual([round(v, 6) for v in detections[1]["box"]], [150.0, 20.0, 200.0, 60.0])
        for d in detections:
            self.assertEqual(d["score"], 1.0)
            vector = struct.unpack("<1536f", base64.b64decode(d["embeddingBase64"]))
            self.assertAlmostEqual(math.sqrt(sum(v * v for v in vector)), 1.0, places=5)
            self.assertTrue(0.0 <= d["load"] <= 1.0)

    def test_empty_boxes_skip_dinov3_and_the_child(self):
        module = self.enabled()
        spawn = module.PALLET_WORKER._spawn
        status, body = request(module, "POST", "/pallet/analyze", {"jpegBase64": jpeg_b64(), "boxes": []})
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["detections"], [])
        self.assertEqual(spawn.children, [])
        self.assertEqual(module.TEST_BACKEND.embed_calls, 0)

    def test_oversized_pixels_rejected_before_the_child(self):
        module = self.enabled()
        module.PALLET_MAX_PIXELS = 100
        spawn = module.PALLET_WORKER._spawn
        status, _ = request(module, "POST", "/pallet/analyze", {"jpegBase64": jpeg_b64(200, 100), "boxes": []})
        self.assertEqual(status, 400)
        self.assertEqual(spawn.children, [])

    def test_child_is_started_lazily_and_embed_is_untouched(self):
        module = self.enabled()
        spawn = module.PALLET_WORKER._spawn
        module.IMAGE_EMBEDDER = Mock(return_value=[0.6, 0.8])
        status, _ = request(module, "POST", "/embed", {"jpegBase64": base64.b64encode(b"x").decode()})
        self.assertEqual(status, 200)
        self.assertEqual(spawn.children, [])
        payload = {"jpegBase64": jpeg_b64(), "boxes": [[0.1, 0.1, 0.5, 0.5]]}
        request(module, "POST", "/pallet/analyze", payload)
        request(module, "POST", "/pallet/analyze", payload)
        self.assertEqual(len(spawn.children), 1)

    def test_main_process_never_sets_torch_threads(self):
        source = MODULE_PATH.read_text()
        self.assertEqual(source.count("set_num_threads"), 1)
        init = source[source.index("class PalletBackend"):source.index("    def embed(self, crop)")]
        self.assertIn("set_num_threads", init)

    def test_busy_returns_503_immediately(self):
        module = self.enabled()
        worker = module.PALLET_WORKER
        self.assertTrue(worker._busy.acquire(blocking=False))
        status, body = request(module, "POST", "/pallet/analyze", {"jpegBase64": jpeg_b64(), "boxes": [[0.1, 0.1, 0.5, 0.5]]})
        worker._busy.release()
        self.assertEqual(status, 503)
        self.assertIn("busy", json.loads(body)["error"])
        self.assertEqual(worker._spawn.children, [])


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
    ARGS = (b"jpeg", [[0.1, 0.1, 0.5, 0.5]])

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
