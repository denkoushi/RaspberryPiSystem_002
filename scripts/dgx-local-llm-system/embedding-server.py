#!/usr/bin/env python3
"""
DGX system-prod 用の軽量 image embedding server。

- /healthz は 200 ok
- /embed は POST { jpegBase64, modelId? } -> { embedding, modelId }
- 既定では Hugging Face の CLIP ViT-B/32 を読み、512 次元ベクトルを返す

想定:
  このスクリプト自体は host Python ではなく、torch / transformers を含む
  Docker container 内で実行する。

環境変数:
  EMBEDDING_LISTEN_HOST      既定: 0.0.0.0
  EMBEDDING_LISTEN_PORT      既定: 38100
  EMBEDDING_MODEL_ID         既定: clip-ViT-B-32
  EMBEDDING_HF_MODEL         既定: openai/clip-vit-base-patch32
  EMBEDDING_DEVICE           既定: auto (cuda -> cpu)
  EMBEDDING_NORMALIZE        既定: true
  EMBEDDING_BACKEND          既定: clip (clip / embeddinggemma2)
  EMBEDDING_TRUNCATE_DIM     既定: 未設定 (切り詰めなし、設定時は正の整数)
  PALLET_VISION_ENABLED      既定: 無効。真のとき POST /pallet/analyze を有効にする
                             (枠は呼び出し側が boxes で渡す。枠ごとに DINOv3 の特徴を返す。検出モデルは持たない)
  PALLET_EMBED_HF_MODEL      既定: facebook/dinov3-vitb16-pretrain-lvd1689m
  PALLET_TORCH_THREADS       既定: 8 (子プロセスの中だけで設定する)
  PALLET_CHILD_TIMEOUT_SEC   既定: 300。子プロセスの 1 回の解析(初回のモデル読み込みを含む)の上限
  PALLET_CHILD_BACKOFF_SEC   既定: 60。子プロセスが落ちた・読み込みに失敗したあと、作り直すまでの待ち
"""

from __future__ import annotations

import base64
import json
import math
from functools import cache
import os
import sys
import threading
import time
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO

HOST = (os.environ.get("EMBEDDING_LISTEN_HOST") or "0.0.0.0").strip()
PORT = int((os.environ.get("EMBEDDING_LISTEN_PORT") or "38100").strip())
MODEL_ID = (os.environ.get("EMBEDDING_MODEL_ID") or "clip-ViT-B-32").strip()
HF_MODEL = (os.environ.get("EMBEDDING_HF_MODEL") or "openai/clip-vit-base-patch32").strip()
DEVICE_RAW = (os.environ.get("EMBEDDING_DEVICE") or "auto").strip().lower()
NORMALIZE = (os.environ.get("EMBEDDING_NORMALIZE") or "true").strip().lower() not in ("0", "false", "no")
BACKEND = (os.environ.get("EMBEDDING_BACKEND") or "clip").strip().lower()
if BACKEND not in ("clip", "embeddinggemma2"):
    raise ValueError(f"Unknown EMBEDDING_BACKEND: {BACKEND!r}; expected clip or embeddinggemma2")
TRUNCATE_DIM_RAW = (os.environ.get("EMBEDDING_TRUNCATE_DIM") or "").strip()
try:
    TRUNCATE_DIM = int(TRUNCATE_DIM_RAW) if TRUNCATE_DIM_RAW else None
except ValueError as exc:
    raise ValueError("EMBEDDING_TRUNCATE_DIM must be an integer") from exc
if TRUNCATE_DIM is not None and TRUNCATE_DIM < 1:
    raise ValueError("EMBEDDING_TRUNCATE_DIM must be at least 1")

PALLET_VISION_ENABLED = (os.environ.get("PALLET_VISION_ENABLED") or "").strip().lower() in ("1", "true", "yes", "on")
PALLET_PERSON_POSE_ENABLED = (os.environ.get("PALLET_PERSON_POSE_ENABLED") or "").strip().lower() in ("1", "true", "yes", "on")
PALLET_EMBED_HF_MODEL = (os.environ.get("PALLET_EMBED_HF_MODEL") or "facebook/dinov3-vitb16-pretrain-lvd1689m").strip()
PALLET_TORCH_THREADS = int((os.environ.get("PALLET_TORCH_THREADS") or "8").strip())
PALLET_MODEL_ID = "llm-boxes+dinov3-vitb16"
PALLET_MAX_BOXES = 32
PALLET_MAX_IMAGE_BYTES = 8 * 1024 * 1024
PALLET_MAX_PIXELS = 25_000_000
PALLET_CHILD_TIMEOUT_SEC = float((os.environ.get("PALLET_CHILD_TIMEOUT_SEC") or "300").strip())
PALLET_CHILD_BACKOFF_SEC = float((os.environ.get("PALLET_CHILD_BACKOFF_SEC") or "60").strip())
PALLET_EDGE_THRESHOLD = 150.0

IMAGE_EMBEDDER: Callable[[bytes], list[float]] | None = None


def resolve_device() -> str:
    import torch

    if DEVICE_RAW == "auto":
        return "cuda" if torch.cuda.is_available() else "cpu"
    return DEVICE_RAW


def load_image_embedder() -> Callable[[bytes], list[float]]:
    import torch
    from PIL import Image

    device = resolve_device()
    print(
        f"[dgx-embedding-server] loading backend={BACKEND} truncateDim={TRUNCATE_DIM} "
        f"hfModel={HF_MODEL} modelId={MODEL_ID} device={device}",
        file=sys.stderr,
    )
    if BACKEND == "embeddinggemma2":
        from sentence_transformers import SentenceTransformer

        model = SentenceTransformer(HF_MODEL, device=device, config_kwargs={"audio_config": None})

        def embed(jpeg_bytes: bytes) -> list[float]:
            image = Image.open(BytesIO(jpeg_bytes)).convert("RGB")
            return [float(v) for v in model.encode([image], normalize_embeddings=NORMALIZE)[0]]

    else:
        from transformers import CLIPModel, CLIPProcessor

        processor = CLIPProcessor.from_pretrained(HF_MODEL)
        model = CLIPModel.from_pretrained(HF_MODEL).eval().to(device)

        def embed(jpeg_bytes: bytes) -> list[float]:
            image = Image.open(BytesIO(jpeg_bytes)).convert("RGB")
            inputs = processor(images=image, return_tensors="pt")
            if "pixel_values" not in inputs:
                raise ValueError("processor did not produce pixel_values")
            pixel_values = inputs["pixel_values"].to(device)
            with torch.inference_mode():
                vision_outputs = model.vision_model(pixel_values=pixel_values)
                pooled_output = vision_outputs[1]
                features = model.visual_projection(pooled_output)
                if NORMALIZE:
                    features = torch.nn.functional.normalize(features, p=2, dim=-1)
                vector = features[0].detach().float().cpu().tolist()
            return [float(v) for v in vector]

    return embed


def image_embedding_from_jpeg(jpeg_bytes: bytes) -> list[float]:
    global IMAGE_EMBEDDER
    if IMAGE_EMBEDDER is None:
        IMAGE_EMBEDDER = load_image_embedder()
    vector = IMAGE_EMBEDDER(jpeg_bytes)
    if TRUNCATE_DIM is not None:
        if TRUNCATE_DIM < 1 or TRUNCATE_DIM > len(vector):
            raise ValueError(f"EMBEDDING_TRUNCATE_DIM must be between 1 and {len(vector)}, got {TRUNCATE_DIM}")
        vector = vector[:TRUNCATE_DIM]
        if NORMALIZE:
            norm = max(math.sqrt(sum(v * v for v in vector)), 1e-12)
            vector = [v / norm for v in vector]
    return [float(v) for v in vector]


class PalletRequestError(ValueError):
    pass


class PalletUnavailable(RuntimeError):
    """解析の子プロセスが使えない(解析中・落ちた・待ち中)。HTTP では 503。"""


class PalletBackend:
    """DINOv3 埋め込み。子プロセスの中で、初回の解析で読み込む (CPU / float32)。"""

    def __init__(self) -> None:
        import torch
        from transformers import AutoImageProcessor, AutoModel

        torch.set_num_threads(PALLET_TORCH_THREADS)
        print(
            f"[dgx-embedding-server] loading pallet model embed={PALLET_EMBED_HF_MODEL} threads={PALLET_TORCH_THREADS}",
            file=sys.stderr,
        )
        self._torch = torch
        self._emb_processor = AutoImageProcessor.from_pretrained(PALLET_EMBED_HF_MODEL)
        self._emb_model = AutoModel.from_pretrained(PALLET_EMBED_HF_MODEL).eval().float()

    def embed(self, crop) -> list[float]:
        """CLS トークンと、レジスタトークンを除いたパッチトークン平均をつなげた値。"""
        torch = self._torch
        inputs = self._emb_processor(images=crop, return_tensors="pt")
        with torch.inference_mode():
            hidden = self._emb_model(**inputs).last_hidden_state
        n_reg = int(getattr(self._emb_model.config, "num_register_tokens", 0) or 0)
        vector = torch.cat([hidden[:, 0], hidden[:, 1 + n_reg :].mean(1)], dim=-1)[0]
        return vector.float().tolist()


def pallet_load(crop) -> float:
    """切り抜きの内側 80% のうち、輪郭 (Sobel 勾配の大きさがしきい値超え) の画素の割合。0〜1。"""
    import numpy as np

    gray = np.asarray(crop.convert("L"), dtype=np.float32)
    h, w = gray.shape
    inner = gray[int(h * 0.1) : max(int(h * 0.9), 1), int(w * 0.1) : max(int(w * 0.9), 1)]
    if inner.shape[0] < 3 or inner.shape[1] < 3:
        return 0.0
    gx = (
        inner[:-2, 2:] + 2 * inner[1:-1, 2:] + inner[2:, 2:]
        - inner[:-2, :-2] - 2 * inner[1:-1, :-2] - inner[2:, :-2]
    )
    gy = (
        inner[2:, :-2] + 2 * inner[2:, 1:-1] + inner[2:, 2:]
        - inner[:-2, :-2] - 2 * inner[:-2, 1:-1] - inner[:-2, 2:]
    )
    edges = np.sqrt(gx * gx + gy * gy) > PALLET_EDGE_THRESHOLD
    return float(min(1.0, max(0.0, edges.mean())))


def parse_pallet_request(payload: dict[str, object]) -> tuple[bytes, list[list[float]]]:
    encoded = payload.get("jpegBase64")
    if not isinstance(encoded, str) or not encoded.strip():
        raise PalletRequestError("jpegBase64 is required")
    if len(encoded) > PALLET_MAX_IMAGE_BYTES * 4 // 3 + 8:
        raise PalletRequestError("image is too large")
    try:
        jpeg = base64.b64decode(encoded.strip(), validate=True)
    except ValueError as exc:
        raise PalletRequestError("jpegBase64 is not valid base64") from exc
    if not jpeg or len(jpeg) > PALLET_MAX_IMAGE_BYTES:
        raise PalletRequestError("image is empty or too large")

    raw_boxes = payload.get("boxes")
    if not isinstance(raw_boxes, list) or len(raw_boxes) > PALLET_MAX_BOXES:
        raise PalletRequestError(f"boxes must be an array of at most {PALLET_MAX_BOXES} boxes")
    boxes: list[list[float]] = []
    for box in raw_boxes:
        try:
            valid = (
                isinstance(box, list)
                and len(box) == 4
                and all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) and 0 <= v <= 1 for v in box)
                and box[0] < box[2]
                and box[1] < box[3]
            )
            # 巨大な整数は float への変換で OverflowError になる(isfinite の時点)。500 でなく 400 にする
            values = [float(v) for v in box] if valid else []
        except OverflowError:
            valid = False
        if not valid:
            raise PalletRequestError("each box must be [x1, y1, x2, y2] in 0-1 with x1 < x2 and y1 < y2")
        boxes.append(values)
    return jpeg, boxes


def check_pallet_image(jpeg: bytes) -> tuple[int, int]:
    """子プロセスへ渡す前に、画像として読めることと大きさを確かめる(ヘッダだけ読む)。"""
    from PIL import Image

    try:
        with Image.open(BytesIO(jpeg)) as image:
            width, height = image.size
    except Exception as exc:
        raise PalletRequestError("image could not be decoded") from exc
    if width < 1 or height < 1 or width * height > PALLET_MAX_PIXELS:
        raise PalletRequestError("image dimensions are too large")
    return width, height


@cache
def pallet_pose_models():
    try:
        from rtmlib import YOLOX, RTMPose

        det_path = os.environ.get("PALLET_POSE_DET_ONNX") or "/opt/rtmlib-models/yolox-m.onnx"
        pose_path = os.environ.get("PALLET_POSE_ONNX") or "/opt/rtmlib-models/rtmpose-m.onnx"
        if not os.path.isfile(det_path) or not os.path.isfile(pose_path):
            raise FileNotFoundError("local pose models missing")
        det = YOLOX(
            onnx_model=det_path, score_thr=0.3,
            model_input_size=(640, 640), backend="onnxruntime", device="cpu",
        )
        pose = RTMPose(
            onnx_model=pose_path,
            model_input_size=(192, 256), backend="onnxruntime", device="cpu",
        )
        return det, pose
    except Exception as exc:
        print(f"[dgx-embedding-server] person pose failed: {type(exc).__name__}", file=sys.stderr)
        return None


def pallet_people(image):
    models = pallet_pose_models()
    if models is None:
        return None
    import numpy as np

    det, pose = models
    bgr = np.asarray(image)[:, :, ::-1].copy()
    boxes = det(bgr)
    if len(boxes) == 0:
        return []
    if len(boxes) > 30:
        raise ValueError("too many people")
    points, scores = pose(bgr, bboxes=boxes)
    if points.shape != (len(boxes), 17, 2) or scores.shape != (len(boxes), 17):
        raise ValueError("unexpected pose shape")
    if not all(np.isfinite(a).all() for a in (boxes, points, scores)):
        raise ValueError("non-finite pose")
    xy = np.clip(points / image.size, 0, 1)
    confidence = np.clip(scores, 0, 1)
    keypoints = np.dstack((xy, confidence)).tolist()
    bounds = np.clip(np.asarray(boxes) / (image.size * 2), 0, 1)
    for i, box in enumerate(bounds):
        joints = xy[i, confidence[i] >= 0.3]
        if len(joints):
            box[:2] = np.minimum(box[:2], joints.min(axis=0))
            box[2:] = np.maximum(box[2:], joints.max(axis=0))
    # YOLOX は枠だけを返すため、人物の score は 17 点の平均信頼度とする。
    return [
        {"box": box, "score": float(confidence[i].mean()), "keypoints": keypoints[i]}
        for i, box in enumerate(bounds.tolist())
    ]


def run_pallet_analysis(backend, jpeg: bytes, boxes: list[list[float]]) -> dict[str, object]:
    """子プロセスの中で動く本体。backend は embed を持つ。boxes は 0〜1 に正規化した枠。"""
    import numpy as np
    from PIL import Image

    try:
        image = Image.open(BytesIO(jpeg)).convert("RGB")
    except Exception as exc:
        raise PalletRequestError("image could not be decoded") from exc
    width, height = image.size

    detections = []
    for nx1, ny1, nx2, ny2 in boxes:
        x1, y1, x2, y2 = nx1 * width, ny1 * height, nx2 * width, ny2 * height
        crop = image.crop((int(x1), int(y1), max(int(math.ceil(x2)), int(x1) + 1), max(int(math.ceil(y2)), int(y1) + 1)))
        vector = np.asarray(backend.embed(crop), dtype=np.float32)
        vector = vector / max(float(np.linalg.norm(vector)), 1e-12)
        detections.append(
            {
                "box": [x1, y1, x2, y2],
                "score": 1.0,
                "load": pallet_load(crop),
                "embeddingBase64": base64.b64encode(vector.astype("<f4").tobytes()).decode("ascii"),
            }
        )
    result = {"modelId": PALLET_MODEL_ID, "width": width, "height": height, "detections": detections}
    if PALLET_PERSON_POSE_ENABLED:
        try:
            people = pallet_people(image)
            if people is not None:
                result.update(people=people, peopleModelId="rtmpose-m+yolox-m")
        except Exception as exc:
            print(f"[dgx-embedding-server] person pose failed: {type(exc).__name__}", file=sys.stderr)
    return result


def pallet_child_main(conn) -> None:
    """解析の子プロセス。要求を 1 件ずつ受け、初回にモデルを読む。torch のスレッド数もここだけで設定する。"""
    backend = None
    while True:
        try:
            request = conn.recv()
        except (EOFError, OSError):
            return
        try:
            if backend is None and request[1]:
                try:
                    backend = PalletBackend()
                except Exception as exc:
                    conn.send(("load_failed", type(exc).__name__))
                    return
            conn.send(("ok", run_pallet_analysis(backend, *request)))
        except PalletRequestError as exc:
            conn.send(("bad_request", str(exc)))
        except Exception as exc:
            conn.send(("error", type(exc).__name__))


def spawn_pallet_child():
    """spawn で子プロセスを作る(fork しない: 親の /embed のモデルとスレッドを引き継がない)。(process, 親側の接続) を返す。"""
    import multiprocessing

    ctx = multiprocessing.get_context("spawn")
    parent_conn, child_conn = ctx.Pipe()
    process = ctx.Process(target=pallet_child_main, args=(child_conn,), daemon=True)
    process.start()
    child_conn.close()
    return process, parent_conn


class PalletWorker:
    """DINOv3 を別プロセスで動かす窓口。/embed と同じプロセスにモデルを載せない。

    - 子プロセスは最初の解析で作る。解析中に別の要求が来たら待たせず PalletUnavailable(503)。
    - 子プロセスが落ちた(コンテナのメモリ上限で OOM kill される場合は、最も大きい子が選ばれる)・
      モデルの読み込みに失敗・時間切れのときは PalletUnavailable にし、backoff の間は作り直さない。
    """

    def __init__(self, spawn=spawn_pallet_child, clock=time.monotonic, backoff_sec: float | None = None, timeout_sec: float | None = None) -> None:
        self._spawn = spawn
        self._clock = clock
        self._backoff_sec = PALLET_CHILD_BACKOFF_SEC if backoff_sec is None else backoff_sec
        self._timeout_sec = PALLET_CHILD_TIMEOUT_SEC if timeout_sec is None else timeout_sec
        self._busy = threading.Lock()
        self._process = None
        self._conn = None
        self._retry_at = 0.0

    def _discard_child(self) -> None:
        process, conn = self._process, self._conn
        self._process = self._conn = None
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass
        if process is not None:
            try:
                if process.is_alive():
                    process.kill()
                process.join(5)
            except Exception:
                pass

    def _fail(self, reason: str) -> PalletUnavailable:
        self._discard_child()
        self._retry_at = self._clock() + self._backoff_sec
        return PalletUnavailable(reason)

    def analyze(self, jpeg: bytes, boxes: list[list[float]]) -> dict[str, object]:
        if not self._busy.acquire(blocking=False):
            raise PalletUnavailable("busy")
        try:
            if self._process is None:
                if self._clock() < self._retry_at:
                    raise PalletUnavailable("restarting")
                try:
                    self._process, self._conn = self._spawn()
                except Exception as exc:
                    raise self._fail(f"spawn failed: {type(exc).__name__}") from exc
            try:
                self._conn.send((jpeg, boxes))
                if not self._conn.poll(self._timeout_sec):
                    raise self._fail("timeout")
                message = self._conn.recv()
            except PalletUnavailable:
                raise
            except (EOFError, OSError):
                raise self._fail("worker exited") from None
            kind = message[0]
            if kind == "ok":
                return message[1]
            if kind == "bad_request":
                raise PalletRequestError(message[1])
            if kind == "load_failed":
                raise self._fail("model load failed")
            raise PalletUnavailable(f"analyze failed: {message[1]}")
        finally:
            self._busy.release()


PALLET_WORKER: PalletWorker | None = None
PALLET_WORKER_LOCK = threading.Lock()


def get_pallet_worker() -> PalletWorker:
    global PALLET_WORKER
    with PALLET_WORKER_LOCK:
        if PALLET_WORKER is None:
            PALLET_WORKER = PalletWorker()
        return PALLET_WORKER


def analyze_pallet(jpeg: bytes, boxes: list[list[float]]) -> dict[str, object]:
    width, height = check_pallet_image(jpeg)
    if not boxes and not PALLET_PERSON_POSE_ENABLED:
        return {"modelId": PALLET_MODEL_ID, "width": width, "height": height, "detections": []}
    return get_pallet_worker().analyze(jpeg, boxes)


def read_json(handler: BaseHTTPRequestHandler) -> dict[str, object]:
    length = int(handler.headers.get("Content-Length", "0"))
    body = handler.rfile.read(length) if length > 0 else b"{}"
    return json.loads(body.decode("utf-8"))


class Handler(BaseHTTPRequestHandler):
    server_version = "dgx-embedding-server/1.0"

    def _send_json(self, status: int, payload: dict[str, object]) -> None:
        encoded = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def _send_text(self, status: int, text: str) -> None:
        encoded = text.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def do_GET(self) -> None:
        if self.path == "/healthz":
            self._send_text(200, "ok\n")
            return
        self._send_text(404, "not found")

    def _handle_pallet_analyze(self) -> None:
        if not PALLET_VISION_ENABLED:
            self._send_text(404, "not found")
            return
        try:
            payload = read_json(self)
            if not isinstance(payload, dict):
                raise PalletRequestError("body must be an object")
            jpeg, boxes = parse_pallet_request(payload)
            self._send_json(200, analyze_pallet(jpeg, boxes))
        except json.JSONDecodeError:
            self._send_json(400, {"error": "invalid json"})
        except PalletRequestError as exc:
            self._send_json(400, {"error": str(exc)})
        except PalletUnavailable as exc:
            self._send_json(503, {"error": f"pallet analysis unavailable: {exc}"})
        except Exception as exc:  # pragma: no cover
            # 画像やモデルの中身は出さず、例外の型だけを返す
            print(f"[dgx-embedding-server] pallet analyze failed: {type(exc).__name__}", file=sys.stderr)
            self._send_json(500, {"error": f"analyze failed: {type(exc).__name__}"})

    def do_POST(self) -> None:
        if self.path == "/pallet/analyze":
            self._handle_pallet_analyze()
            return
        if self.path != "/embed":
            self._send_text(404, "not found")
            return
        try:
            payload = read_json(self)
            jpeg_base64 = str(payload.get("jpegBase64") or "").strip()
            if not jpeg_base64:
                self._send_json(400, {"error": "jpegBase64 is required"})
                return
            jpeg_bytes = base64.b64decode(jpeg_base64, validate=True)
            embedding = image_embedding_from_jpeg(jpeg_bytes)
            self._send_json(
                200,
                {
                    "embedding": embedding,
                    "modelId": str(payload.get("modelId") or MODEL_ID),
                },
            )
        except json.JSONDecodeError:
            self._send_json(400, {"error": "invalid json"})
        except ValueError as exc:
            self._send_json(400, {"error": str(exc)})
        except Exception as exc:  # pragma: no cover
            self._send_json(500, {"error": str(exc)})

    def log_message(self, fmt: str, *args: object) -> None:
        sys.stderr.write("[dgx-embedding-server] " + (fmt % args) + "\n")


if __name__ == "__main__":
    IMAGE_EMBEDDER = load_image_embedder()
    httpd = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"[dgx-embedding-server] listening on http://{HOST}:{PORT}", file=sys.stderr)
    httpd.serve_forever()
