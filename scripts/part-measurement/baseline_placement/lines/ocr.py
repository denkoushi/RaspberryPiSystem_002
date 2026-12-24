"""Image loading and tiled RapidOCR for the baseline placement worker. Coordinates refer to the original image."""
from functools import lru_cache
from time import perf_counter

import cv2
import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None
cv2.setNumThreads(2)


def load_gray(path, short_side):
    with Image.open(path) as image:
        width, height = image.size
        scale = min(1, short_side / min(width, height))
        target = (round(width * scale), round(height * scale))
        image.draft("L", target)
        gray = np.asarray(image.convert("L"))
    if gray.shape[::-1] != target:
        gray = cv2.resize(gray, target, interpolation=cv2.INTER_AREA)
    return gray, (width, height)


def tile_starts(length, size=1184, stride=1016):
    return sorted({min(i, max(0, length - size)) for i in range(0, length, stride)})


def deduplicate(candidates):
    kept = []
    for item in sorted(candidates, key=lambda x: x["priority"], reverse=True):
        x0, y0, x1, y1 = item["bounds"]
        for previous in kept:
            a, b, c, d = previous["bounds"]
            area = max(0, min(x1, c) - max(x0, a)) * max(0, min(y1, d) - max(y0, b))
            small = min((x1 - x0) * (y1 - y0), (c - a) * (d - b))
            if small and area / small > .72 and (area / max(1, (x1-x0)*(y1-y0), (c-a)*(d-b)) > .32):
                break
        else:
            kept.append(item)
    result = sorted(kept, key=lambda item: (item["bounds"][1], item["bounds"][0]))
    for item in result:
        del item["priority"], item["bounds"]
    return result


class Engine:
    """RapidOCR 3.x behind the two calls the parser uses (detect+read a tile, read cropped patches)."""

    def __init__(self):
        from rapidocr import RapidOCR
        self._ocr = RapidOCR(params={
            "EngineConfig.onnxruntime.intra_op_num_threads": 2,
            "EngineConfig.onnxruntime.inter_op_num_threads": 1,
            "Det.limit_type": "max",
            "Det.limit_side_len": 1024,
        })

    def __call__(self, img, box_thresh, text_score, unclip_ratio):
        out = self._ocr(img, box_thresh=box_thresh, text_score=text_score, unclip_ratio=unclip_ratio)
        if out.boxes is None or out.txts is None:
            return []
        return list(zip(out.boxes, out.txts, out.scores))

    def text_rec(self, patches):
        out = self._ocr.recognize_txt(list(patches))
        return list(zip(out.txts, out.scores)), out.elapse


@lru_cache(maxsize=1)
def local_engine():
    import onnxruntime
    onnxruntime.disable_telemetry_events()
    return Engine()


def recognize(engine, path):
    start = perf_counter()
    gray, (width, height) = load_gray(path, 3050)
    scale = np.array([width / gray.shape[1], height / gray.shape[0]])
    candidates = []
    for y in tile_starts(gray.shape[0]):
        for x in tile_starts(gray.shape[1]):
            tile = gray[y:y+1184, x:x+1184]
            if np.count_nonzero(tile < 195) < 20:
                continue
            for rotation in (0, 90):
                img = tile if rotation == 0 else cv2.rotate(tile, cv2.ROTATE_90_CLOCKWISE)
                results = engine(img, box_thresh=.38, text_score=.36, unclip_ratio=1.35)
                for box, value, score in results:
                    quad = np.asarray(box, dtype=float)
                    dx, dy = quad.max(axis=0) - quad.min(axis=0)
                    if min(dx, dy) < 3 or max(dx, dy) > 800:
                        continue
                    if rotation:
                        quad = np.column_stack((quad[:, 1], tile.shape[0] - 1 - quad[:, 0]))
                    low, high = quad.min(axis=0), quad.max(axis=0)
                    near_seam = (x > 0 and low[0] < 10 or y > 0 and low[1] < 10
                                 or x + tile.shape[1] < gray.shape[1] and high[0] > tile.shape[1] - 10
                                 or y + tile.shape[0] < gray.shape[0] and high[1] > tile.shape[0] - 10)
                    quad = (quad + (x, y)) * scale
                    candidates.append({
                        "text": value, "score": round(float(score), 4), "quad": quad.round(2).tolist(),
                        "rotation": rotation, "bounds": [*quad.min(axis=0), *quad.max(axis=0)],
                        "priority": float(score) + (.08 if dx >= dy else 0) - (.30 if near_seam else 0),
                    })
    return {"size": [width, height], "seconds": round(perf_counter() - start, 3),
            "text": deduplicate(candidates)}
