"""Feed generated 320x240 BGR frames to the production tracker, without opening a camera."""
import json
import os
from pathlib import Path
from time import perf_counter

import cv2
import numpy as np

from hand_agent.tracker import Tracker


def open_hand():
    mask = np.zeros((240, 320), np.uint8)
    cv2.line(mask, (166, 170), (169, 240), 255, 54)
    cv2.ellipse(mask, (163, 147), (43, 52), -8, 0, 360, 255, -1)
    fingers = [
        ((138, 163), (93, 106), 22), ((134, 123), (122, 49), 18),
        ((153, 116), (151, 33), 18), ((173, 116), (180, 42), 17),
        ((193, 130), (206, 70), 15),
    ]
    for start, end, width in fingers:
        cv2.line(mask, start, end, 255, width, cv2.LINE_AA)
    depth = cv2.distanceTransform(mask, cv2.DIST_L2, 5)
    shading = 0.55 + 0.45 * np.minimum(depth / 10, 1) ** 0.4
    image = np.where(mask[:, :, None] > 0, shading[:, :, None] * [126, 165, 206], [90, 83, 82]).astype('uint8')
    for _, (x, y), _ in fingers:
        cv2.ellipse(image, (x, y + 2), (5, 7), 0, 0, 360, (161, 188, 222), -1)
    return cv2.GaussianBlur(image, (3, 3), 0.65)


def sequence(condition):
    # Pin the Lite model and two threads across runs, independent of device settings.
    tracker = Tracker(Path(os.environ['HAND_AGENT_MODEL_DIR']), 'lite', 2)
    source = open_hand()
    rows = []
    covered = []
    clock = 0
    for i in range(36):
        # All cases share the same trajectory and irregular camera clock.
        clock += (33, 67, 68, 102)[i % 4]
        matrix = cv2.getRotationMatrix2D((160, 120), 0, 0.7)
        matrix[0, 2] += round(35 * np.sin(i / 6))
        if 8 <= i < 28 and condition == 'tilt':
            matrix[0, 0] *= 0.56
            matrix[0, 2] += 160 * (0.7 - matrix[0, 0])
        image = cv2.warpAffine(source, matrix, (320, 240), borderMode=cv2.BORDER_REPLICATE)
        if 8 <= i < 28 and condition == 'dark':
            image = cv2.convertScaleAbs(image, alpha=0.22)
        if 14 <= i < 19 and condition == 'covered':
            image[45:145, 75:235] = 85
            covered.append(i)
        start = perf_counter()
        points = tracker.process(image)
        elapsed = (perf_counter() - start) * 1000
        rows.append([clock, clock, elapsed, 0, points, tracker.world if points else []])
    return {'rows': rows, 'covered': covered}


if __name__ == '__main__':
    print(json.dumps({case: sequence(case) for case in ('normal', 'tilt', 'dark', 'covered')}))
