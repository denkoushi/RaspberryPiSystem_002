from math import atan2, cos, sin
from pathlib import Path
from time import perf_counter

import cv2
import numpy as np


# MediaPipe v0.10.14, hand_detector_graph.cc. Fixed-size anchors need only centers.
def anchors():
    layers = []
    for stride, repeats in ((8, 2), (16, 6)):
        axis = (np.arange(192 // stride, dtype=np.float32) + 0.5) * stride
        centers = np.stack(np.meshgrid(axis, axis), axis=-1).reshape(-1, 2)
        layers.append(np.repeat(centers, repeats, axis=0))
    return np.concatenate(layers)


ANCHORS = anchors()


def weighted_nms(boxes, scores):
    """Only the top weighted cluster is needed for one hand."""
    best = scores.argmax()
    half = boxes[:, 2:4] * 0.5
    lo, hi = boxes[:, :2] - half, boxes[:, :2] + half
    overlap = np.minimum(hi, hi[best]) - np.maximum(lo, lo[best])
    intersection = np.maximum(overlap, 0).prod(axis=1)
    area = boxes[:, 2] * boxes[:, 3]
    keep = intersection > 0.3 * (area + area[best] - intersection)
    return np.average(boxes[keep], axis=0, weights=scores[keep])


def decode(raw, logits, width, height):
    # sigmoid(logit) >= 0.5 iff logit >= 0. Skip the other anchors before exp.
    mask = (logits >= 0) & (raw[:, 2] > 0) & (raw[:, 3] > 0)
    if not mask.any():
        return None
    scores = 1 / (1 + np.exp(-np.minimum(logits[mask], 100)))
    boxes = raw[mask]
    centers = ANCHORS[mask]
    boxes[:, :2] += centers
    boxes[:, 4:].reshape(-1, 7, 2)[:] += centers[:, None]
    box = weighted_nms(boxes, scores).reshape(-1, 2)
    # Remove centered square letterboxing in pixel space.
    side = max(width, height)
    box *= side / 192
    offset = ((side - width) / 2, (side - height) / 2)
    box[0] -= offset
    box[2:] -= offset
    return box


def rotation(direction):
    angle = atan2(direction[0], -direction[1])
    c, s = cos(angle), sin(angle)
    return np.array([[c, -s], [s, c]], dtype=np.float32)


def crop_matrix(center, size, axes, scale, shift):
    """Map 224x224 model pixels back to camera pixels (shift before squaring)."""
    center = center + axes[:, 1] * (shift * size[1])
    linear = axes * (scale * max(size) / 224)
    return np.column_stack((linear, center - 112 * linear.sum(axis=1)))


def palm_crop(box):
    return crop_matrix(box[0], box[1], rotation(box[4] - box[2]), 2.6, -0.5)


def tracking_crop(points, displacement=None):
    # hand_landmarks_to_rect_calculator.cc uses a subset and weights MCP 9 twice.
    xy = points[:, :2]
    axes = rotation((xy[5] + 2 * xy[9] + xy[13]) * 0.25 - xy[0])
    local = xy[[0, 1, 2, 3, 5, 6, 9, 10, 13, 14, 17, 18]] @ axes
    lo, hi = local.min(axis=0), local.max(axis=0)
    center = axes @ ((lo + hi) * 0.5)
    size = hi - lo
    scale = 2.0
    if displacement is not None:
        speed = np.hypot(*displacement)
        side = max(size)
        if speed > 0 and side > 0:
            center += displacement * min(0.55, 0.35 * side / speed)
            amount = min(1.0, max(0.0, (speed / side - 0.05) / 0.3))
            scale += 0.45 * amount * amount * (3 - 2 * amount)
    return crop_matrix(center, size, axes, scale, -0.1)


def project(points, matrix):
    result = np.empty_like(points)
    result[:, :2] = cv2.transform(points[None, :, :2], matrix)[0]
    result[:, 2] = points[:, 2] * (np.hypot(*matrix[:, 0]) / 0.4)
    return result


class Model:
    def __init__(self, path, threads):
        from ai_edge_litert.interpreter import Interpreter

        self.engine = Interpreter(model_path=str(path), num_threads=threads)
        self.engine.allocate_tensors()
        inp = self.engine.get_input_details()[0]
        self.tensor = self.engine.tensor(inp["index"])
        # Identity: 画像の21点、Identity_1: 手の有無、Identity_3: 立体の21点(m)。
        self.outputs = [d["index"] for d in sorted(self.engine.get_output_details(), key=lambda d: d["name"])]
        self.side = int(inp["shape"][1])
        self.rgb = np.empty((self.side, self.side, 3), dtype=np.uint8)
        self.rgb_cont = np.empty_like(self.rgb)

    def run(self, frame, matrix, border):
        cv2.warpAffine(frame, matrix, (self.side, self.side), dst=self.rgb,
                       flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP, borderMode=border)
        cv2.cvtColor(self.rgb, cv2.COLOR_BGR2RGB, dst=self.rgb_cont)
        np.multiply(self.rgb_cont, np.float32(1 / 255), out=self.tensor()[0])
        self.engine.invoke()
        return [self.engine.get_tensor(i).ravel() for i in self.outputs]


class Tracker:
    def __init__(self, directory: Path, model: str, threads: int):
        cv2.setNumThreads(1)
        if model == "full":
            palm = directory / "full/hand_detector.tflite"
            hand = directory / "full/hand_landmarks_detector.tflite"
            if not hand.exists():
                hand = directory / "hand_landmark_full.tflite"
        else:
            palm = directory / "palm_detection_lite.tflite"
            hand = directory / "hand_landmark_lite.tflite"
        self.palm, self.hand = Model(palm, threads), Model(hand, threads)
        self.crop = self.previous_center = None
        self.world = []
        self.palm_calls = 0

    def process(self, frame, timings=None):
        height, width = frame.shape[:2]
        start = perf_counter()
        if self.crop is None:
            self.previous_center = None
            self.palm_calls += 1
            side = max(width, height)
            matrix = np.array([[side / 192, 0, (width - side) / 2],
                               [0, side / 192, (height - side) / 2]], np.float32)
            raw, scores = self.palm.run(frame, matrix, cv2.BORDER_CONSTANT)[:2]
            box = decode(raw.reshape(-1, 18), scores, width, height)
            if timings is not None:
                timings["palm"].append((perf_counter() - start) * 1000)
            if box is None:
                return []
            self.crop = palm_crop(box)
        start = perf_counter()
        raw, presence, *rest = self.hand.run(frame, self.crop, cv2.BORDER_REPLICATE)
        end = perf_counter()
        self.world = []
        if timings is not None:
            timings["landmark"].append((end - start) * 1000)
        if presence[0] <= 0.5:
            self.crop = self.previous_center = None
            return []
        if len(rest) >= 2:
            # world_landmark_projection_calculator.cc: 切り出しの回転だけを戻す。
            axes = self.crop[:, :2] / np.hypot(*self.crop[:, 0])
            world = rest[1].reshape(21, 3).copy()
            world[:, :2] = world[:, :2] @ axes.T
            self.world = world.tolist()
        points = project(raw.reshape(21, 3), self.crop)
        # 手首と指の付け根で測り、指先の開閉は移動に含めない。
        center = points[[0, 5, 9, 13, 17], :2].mean(axis=0)
        displacement = None if self.previous_center is None else center - self.previous_center
        self.crop = tracking_crop(points, displacement)
        self.previous_center = center
        points /= (width, height, width)
        if timings is not None:
            timings["project_track"].append((perf_counter() - end) * 1000)
        return points.tolist()
