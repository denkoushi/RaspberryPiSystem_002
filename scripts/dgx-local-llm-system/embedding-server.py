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
  PALLET_VISION_ENABLED      既定: 無効。真のとき POST /pallet/analyze を有効にする (OWLv2 検出 + DINOv3 埋め込み)
  PALLET_DETECT_HF_MODEL     既定: google/owlv2-base-patch16-ensemble
  PALLET_EMBED_HF_MODEL      既定: facebook/dinov3-vitb16-pretrain-lvd1689m
  PALLET_TORCH_THREADS       既定: 8
"""

from __future__ import annotations

import base64
import json
import math
import os
import sys
import threading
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
PALLET_DETECT_HF_MODEL = (os.environ.get("PALLET_DETECT_HF_MODEL") or "google/owlv2-base-patch16-ensemble").strip()
PALLET_EMBED_HF_MODEL = (os.environ.get("PALLET_EMBED_HF_MODEL") or "facebook/dinov3-vitb16-pretrain-lvd1689m").strip()
PALLET_TORCH_THREADS = int((os.environ.get("PALLET_TORCH_THREADS") or "8").strip())
PALLET_MODEL_ID = "owlv2-base+dinov3-vitb16"
PALLET_DEFAULT_PROMPTS = ["a tray with parts", "a pallet with parts"]
PALLET_MAX_IMAGE_BYTES = 8 * 1024 * 1024
PALLET_MIN_BOX_PX = 5
PALLET_NMS_IOU = 0.5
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


class PalletBackend:
    """OWLv2 検出と DINOv3 埋め込み。初回の呼び出しで読み込む (CPU / float32)。"""

    def __init__(self) -> None:
        import torch
        from transformers import AutoImageProcessor, AutoModel, Owlv2ForObjectDetection, Owlv2Processor

        torch.set_num_threads(PALLET_TORCH_THREADS)
        print(
            f"[dgx-embedding-server] loading pallet models detect={PALLET_DETECT_HF_MODEL} "
            f"embed={PALLET_EMBED_HF_MODEL} threads={PALLET_TORCH_THREADS}",
            file=sys.stderr,
        )
        self._torch = torch
        self._det_processor = Owlv2Processor.from_pretrained(PALLET_DETECT_HF_MODEL)
        self._det_model = Owlv2ForObjectDetection.from_pretrained(PALLET_DETECT_HF_MODEL).eval().float()
        self._emb_processor = AutoImageProcessor.from_pretrained(PALLET_EMBED_HF_MODEL)
        self._emb_model = AutoModel.from_pretrained(PALLET_EMBED_HF_MODEL).eval().float()

    def detect(self, image, prompts: list[str], threshold: float) -> tuple[list[list[float]], list[float]]:
        """OWLv2 は正方形に余白を足して処理するので、box は一辺 max(w, h) の正方形上の画素で返す。"""
        torch = self._torch
        side = max(image.size)
        inputs = self._det_processor(text=[prompts], images=image, return_tensors="pt")
        with torch.inference_mode():
            outputs = self._det_model(**inputs)
        post_process = getattr(self._det_processor, "post_process_grounded_object_detection", None) or getattr(
            self._det_processor, "post_process_object_detection"
        )
        result = post_process(outputs, threshold=threshold, target_sizes=torch.tensor([[side, side]]))[0]
        return result["boxes"].float().tolist(), result["scores"].float().tolist()

    def embed(self, crop) -> list[float]:
        """CLS トークンと、レジスタトークンを除いたパッチトークン平均をつなげた値。"""
        torch = self._torch
        inputs = self._emb_processor(images=crop, return_tensors="pt")
        with torch.inference_mode():
            hidden = self._emb_model(**inputs).last_hidden_state
        n_reg = int(getattr(self._emb_model.config, "num_register_tokens", 0) or 0)
        vector = torch.cat([hidden[:, 0], hidden[:, 1 + n_reg :].mean(1)], dim=-1)[0]
        return vector.float().tolist()


PALLET_BACKEND: object | None = None
PALLET_LOCK = threading.Lock()
PALLET_CONTAIN_RATIO = float((os.environ.get("PALLET_CONTAIN_RATIO") or "0.8").strip())


def pallet_nms(boxes: list[list[float]], scores: list[float], iou_threshold: float) -> list[int]:
    """クラスを区別しない NMS。score の高い順に残す index を返す。"""
    order = sorted(range(len(boxes)), key=lambda i: scores[i], reverse=True)
    keep: list[int] = []
    for i in order:
        x1, y1, x2, y2 = boxes[i]
        area_i = max(0.0, x2 - x1) * max(0.0, y2 - y1)
        suppressed = False
        for j in keep:
            a1, b1, a2, b2 = boxes[j]
            iw = min(x2, a2) - max(x1, a1)
            ih = min(y2, b2) - max(y1, b1)
            inter = max(0.0, iw) * max(0.0, ih)
            union = area_i + max(0.0, a2 - a1) * max(0.0, b2 - b1) - inter
            # パレットの上の部品やパレットの一部が別の箱で出ることがある。大部分が上位の箱の中なら捨てる。
            if (union > 0 and inter / union > iou_threshold) or (area_i > 0 and inter / area_i > PALLET_CONTAIN_RATIO):
                suppressed = True
                break
        if not suppressed:
            keep.append(i)
    return keep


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


def parse_pallet_request(payload: dict[str, object]) -> tuple[bytes, list[str], float, int]:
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

    prompts = payload.get("prompts", PALLET_DEFAULT_PROMPTS)
    if (
        not isinstance(prompts, list)
        or not 1 <= len(prompts) <= 8
        or not all(isinstance(p, str) and 1 <= len(p.strip()) <= 100 for p in prompts)
    ):
        raise PalletRequestError("prompts must be 1-8 non-empty strings")
    prompts = [p.strip() for p in prompts]

    threshold = payload.get("threshold", 0.1)
    if isinstance(threshold, bool) or not isinstance(threshold, (int, float)) or not 0 < threshold < 1:
        raise PalletRequestError("threshold must be a number between 0 and 1")

    max_detections = payload.get("maxDetections", 12)
    if isinstance(max_detections, bool) or not isinstance(max_detections, int) or not 1 <= max_detections <= 50:
        raise PalletRequestError("maxDetections must be an integer between 1 and 50")
    return jpeg, prompts, float(threshold), max_detections


def analyze_pallet(jpeg: bytes, prompts: list[str], threshold: float, max_detections: int) -> dict[str, object]:
    global PALLET_BACKEND
    import numpy as np
    from PIL import Image

    try:
        image = Image.open(BytesIO(jpeg)).convert("RGB")
    except Exception as exc:
        raise PalletRequestError("image could not be decoded") from exc
    width, height = image.size

    with PALLET_LOCK:
        if PALLET_BACKEND is None:
            PALLET_BACKEND = PalletBackend()
        raw_boxes, raw_scores = PALLET_BACKEND.detect(image, prompts, threshold)

        boxes: list[list[float]] = []
        scores: list[float] = []
        for box, score in zip(raw_boxes, raw_scores):
            x1 = min(max(float(box[0]), 0.0), float(width))
            y1 = min(max(float(box[1]), 0.0), float(height))
            x2 = min(max(float(box[2]), 0.0), float(width))
            y2 = min(max(float(box[3]), 0.0), float(height))
            if x2 - x1 < PALLET_MIN_BOX_PX or y2 - y1 < PALLET_MIN_BOX_PX:
                continue
            boxes.append([x1, y1, x2, y2])
            scores.append(float(score))

        keep = pallet_nms(boxes, scores, PALLET_NMS_IOU)[:max_detections]
        detections = []
        for i in keep:
            x1, y1, x2, y2 = boxes[i]
            crop = image.crop((int(x1), int(y1), max(int(math.ceil(x2)), int(x1) + 1), max(int(math.ceil(y2)), int(y1) + 1)))
            vector = np.asarray(PALLET_BACKEND.embed(crop), dtype=np.float32)
            vector = vector / max(float(np.linalg.norm(vector)), 1e-12)
            detections.append(
                {
                    "box": [x1, y1, x2, y2],
                    "score": scores[i],
                    "load": pallet_load(crop),
                    "embeddingBase64": base64.b64encode(vector.astype("<f4").tobytes()).decode("ascii"),
                }
            )
    return {"modelId": PALLET_MODEL_ID, "width": width, "height": height, "detections": detections}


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
            jpeg, prompts, threshold, max_detections = parse_pallet_request(payload)
            self._send_json(200, analyze_pallet(jpeg, prompts, threshold, max_detections))
        except json.JSONDecodeError:
            self._send_json(400, {"error": "invalid json"})
        except PalletRequestError as exc:
            self._send_json(400, {"error": str(exc)})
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
