import argparse
import json
from collections import defaultdict
from math import hypot, sin, tau
from time import perf_counter

import cv2
import numpy as np

from .config import AgentConfig
from .main import preview
from .tracker import Tracker


def main():
    config = AgentConfig.load()
    parser = argparse.ArgumentParser()
    parser.add_argument("--image", required=True)
    parser.add_argument("--frames", type=int, default=120)
    parser.add_argument("--threads", type=int, default=config.threads)
    parser.add_argument("--model", choices=("lite", "full"), default=config.model)
    args = parser.parse_args()
    image = cv2.imread(args.image)
    if image is None or min(args.frames, args.threads) <= 0:
        parser.error("Supply a readable image and positive frames and threads")
    tracker = Tracker(config.model_dir, args.model, args.threads)
    h, w = image.shape[:2]
    timings = defaultdict(list)
    errors = []
    ref = None
    found = 0
    for i in range(args.frames):
        # Same scale, motion and 320-wide normalized error as stage4-rate/bench.html.
        dx, dy = 48 * sin(tau * i / 60), 18 * sin(tau * i / 45)
        matrix = np.array([[0.5, 0, 160 - w / 4 + dx], [0, 0.5, 120 - h / 4 + dy]])
        frame = cv2.warpAffine(image, matrix, (320, 240), borderValue=(102, 114, 122))
        start = perf_counter()
        points = tracker.process(frame, timings)
        end = perf_counter()
        timings["inference"].append((end - start) * 1000)
        if i % 6 == 0:
            preview(frame)
            timings["jpeg"].append((perf_counter() - end) * 1000)
        before_json = perf_counter()
        json.dumps(dict(type="hand", seq=i + 1, capturedAt=i * 1000 // 30, width=320,
                        height=240, latencyMs=(before_json - start) * 1000, landmarks=points))
        finish = perf_counter()
        timings["json"].append((finish - before_json) * 1000)
        timings["total"].append((finish - start) * 1000)
        if points:
            found += 1
            x, y = points[5][0] - dx / 320, points[5][1] - dy / 240
            if ref is None:
                ref = x, y
            else:
                errors.append(320 * hypot(x - ref[0], y - ref[1]))

    print(f"model={args.model} threads={args.threads} found={found}/{args.frames} palm_calls={tracker.palm_calls}")
    for name, values in timings.items():
        med, p90 = np.percentile(values, [50, 90])
        print(f"{name} n={len(values)} median={med:.2f}ms p90={p90:.2f}ms")
    if errors:
        med, p90 = np.percentile(errors, [50, 90])
        print(f"point5 error (px @320) median={med:.2f} p90={p90:.2f}")


if __name__ == "__main__":
    main()
