"""numpy/OpenCV replacements for the scipy and opencv-contrib calls of the prototype.

The API image carries numpy, opencv (no contrib), onnxruntime and rapidocr, but not scipy.
Each function documents the scipy/OpenCV behaviour it reproduces; tests/test_compat.py checks them.
"""
import cv2
import numpy as np


class KDTree2:
    """The two cKDTree queries the parser uses, for low-dimensional points (brute force on a sorted first axis)."""

    def __init__(self, points):
        pts = np.asarray(points, dtype=float)
        self.points = pts.reshape(len(pts), -1)
        self._order = np.argsort(self.points[:, 0], kind="stable")
        self._sorted_x = self.points[self._order, 0]

    def _near(self, center, r):
        lo = np.searchsorted(self._sorted_x, center[0] - r, side="left")
        hi = np.searchsorted(self._sorted_x, center[0] + r, side="right")
        ids = self._order[lo:hi]
        if not len(ids):
            return ids
        d = self.points[ids] - center
        return ids[(d * d).sum(axis=1) <= r * r]

    def query_ball_point(self, x, r):
        """Indices within distance r (inclusive). A single point gives a sorted list; an array of points a list of lists."""
        x = np.asarray(x, dtype=float)
        if x.ndim == 1:
            return sorted(int(i) for i in self._near(x, r))
        return [sorted(int(i) for i in self._near(p, r)) for p in x]

    def query_pairs(self, r):
        """Set of (i, j), i < j, whose distance is at most r."""
        pairs = set()
        for i in range(len(self.points)):
            for j in self._near(self.points[i], r):
                if j > i:
                    pairs.add((i, int(j)))
        return pairs


_CROSS = cv2.getStructuringElement(cv2.MORPH_CROSS, (3, 3))


def binary_dilation(mask, iterations=1):
    """scipy.ndimage.binary_dilation with its default 3x3 cross structure (outside counts as 0)."""
    out = np.ascontiguousarray(mask, dtype=np.uint8)
    return cv2.dilate(out, _CROSS, iterations=iterations).astype(bool)


def _line_opening_axis1(mask, length):
    """Keep pixels covered by a full horizontal window of `length` ones inside the image (outside counts as 0)."""
    h, w = mask.shape
    if length > w or length < 1:
        return np.zeros_like(mask, dtype=bool)
    c = np.zeros((h, w + 1), np.int32)
    np.cumsum(mask, axis=1, dtype=np.int32, out=c[:, 1:])
    full = (c[:, length:] - c[:, :-length]) == length          # window starting at x, x in [0, w-length]
    f = np.zeros((h, w + 1), np.int32)
    np.cumsum(full, axis=1, dtype=np.int32, out=f[:, 1:w - length + 2])
    f[:, w - length + 2:] = f[:, w - length + 1:w - length + 2]
    hi = np.minimum(np.arange(w) + 1, w - length + 1)           # windows starting at <= x
    lo = np.maximum(np.arange(w) - length + 1, 0)               # windows starting at >= x-length+1
    return (f[:, hi] - f[:, lo]) > 0


def binary_opening_line(mask, length, axis):
    """scipy.ndimage.binary_opening(mask, structure=np.ones((1, L))) for axis=1, or ones((L, 1)) for axis=0.

    Opening by a straight line keeps exactly the runs of at least `length` ones, whatever the anchor."""
    m = np.asarray(mask, dtype=bool)
    if axis == 0:
        return binary_opening_line(np.ascontiguousarray(m.T), length, 1).T
    out = np.zeros_like(m)
    for y in range(0, len(m), 512):          # rows are independent; strips keep the memory small on large sheets
        out[y:y + 512] = _line_opening_axis1(m[y:y + 512], length)
    return out


def _thinning_luts():
    luts = []
    for it in (0, 1):
        lut = np.zeros(256, np.uint8)
        for code in range(256):
            p2, p3, p4, p5, p6, p7, p8, p9 = [(code >> k) & 1 for k in range(8)]
            a = ((p2 == 0 and p3 == 1) + (p3 == 0 and p4 == 1) + (p4 == 0 and p5 == 1) + (p5 == 0 and p6 == 1)
                 + (p6 == 0 and p7 == 1) + (p7 == 0 and p8 == 1) + (p8 == 0 and p9 == 1) + (p9 == 0 and p2 == 1))
            b = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9
            m1 = p2 * p4 * p6 if it == 0 else p2 * p4 * p8
            m2 = p4 * p6 * p8 if it == 0 else p2 * p6 * p8
            lut[code] = 1 if (a == 1 and 2 <= b <= 6 and m1 == 0 and m2 == 0) else 0
        luts.append(lut)
    return luts


_THIN_LUTS = _thinning_luts()


def thinning(binary):
    """cv2.ximgproc.thinning(img*255, THINNING_ZHANGSUEN) != 0, which needs opencv-contrib.

    Same two-pass Zhang-Suen loop as OpenCV: rows and columns on the image border are never removed."""
    img = (np.asarray(binary) != 0).astype(np.uint8)
    if img.shape[0] < 3 or img.shape[1] < 3 or not img.any():
        return img.astype(bool)
    ys, xs = np.nonzero(img)
    y0, y1 = max(ys.min() - 1, 0), min(ys.max() + 2, img.shape[0])
    x0, x1 = max(xs.min() - 1, 0), min(xs.max() + 2, img.shape[1])
    work = img[y0:y1, x0:x1].copy()
    # The crop keeps one empty pixel around the ink, so its own border never differs from the full image,
    # except where the crop touches the real image border.
    h, w = work.shape
    if h < 3 or w < 3:
        return img.astype(bool)
    while True:
        before = work.copy()
        for it in (0, 1):
            c = work[1:-1, 1:-1]
            n = (work[:-2, 1:-1], work[:-2, 2:], work[1:-1, 2:], work[2:, 2:],
                 work[2:, 1:-1], work[2:, :-2], work[1:-1, :-2], work[:-2, :-2])  # p2..p9
            code = np.zeros(c.shape, np.uint8)
            for k, plane in enumerate(n):
                code |= plane << k
            remove = _THIN_LUTS[it][code] & c
            c &= 1 - remove
        if np.array_equal(work, before):
            break
    out = np.zeros_like(img)
    out[y0:y1, x0:x1] = work
    return out.astype(bool)
