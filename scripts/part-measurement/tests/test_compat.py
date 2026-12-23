"""The numpy/OpenCV replacements must behave like the scipy and opencv-contrib calls they stand in for."""
import itertools

import numpy as np
import pytest

cv2 = pytest.importorskip("cv2")

from baseline_placement.lines.compat import KDTree2, binary_dilation, binary_opening_line, thinning  # noqa: E402


def random_points(seed, n, dim=2):
    return np.random.default_rng(seed).random((n, dim)) * 100


@pytest.mark.parametrize("seed", range(5))
def test_query_pairs_matches_brute_force(seed):
    pts = random_points(seed, 120)
    r = 9.5
    expected = {(i, j) for i, j in itertools.combinations(range(len(pts)), 2) if np.linalg.norm(pts[i] - pts[j]) <= r}
    assert KDTree2(pts).query_pairs(r) == expected


def test_query_pairs_one_dimensional_points():
    pts = np.array([[0.0], [1.0], [2.5], [2.6], [10.0]])
    assert KDTree2(pts).query_pairs(1.0) == {(0, 1), (2, 3)}


def test_query_ball_point_single_and_many():
    pts = random_points(7, 80)
    tree = KDTree2(pts)
    center = pts[3]
    expected = [i for i in range(len(pts)) if np.linalg.norm(pts[i] - center) <= 12]
    assert tree.query_ball_point(center, 12) == expected
    many = tree.query_ball_point(pts[:5], 12)
    assert many == [[i for i in range(len(pts)) if np.linalg.norm(pts[i] - p) <= 12] for p in pts[:5]]


def test_query_handles_empty_result_and_boundary():
    tree = KDTree2(np.array([[0.0, 0.0], [3.0, 4.0]]))
    assert tree.query_ball_point([100.0, 100.0], 1.0) == []
    assert tree.query_ball_point([0.0, 0.0], 5.0) == [0, 1]    # distance exactly r is inside
    assert tree.query_pairs(5.0) == {(0, 1)}


def naive_dilation(mask):
    out = mask.copy()
    out[1:, :] |= mask[:-1, :]
    out[:-1, :] |= mask[1:, :]
    out[:, 1:] |= mask[:, :-1]
    out[:, :-1] |= mask[:, 1:]
    return out


@pytest.mark.parametrize("iterations", [1, 2, 3])
def test_binary_dilation_is_iterated_cross(iterations):
    mask = np.random.default_rng(1).random((40, 50)) > 0.93
    expected = mask
    for _ in range(iterations):
        expected = naive_dilation(expected)
    assert np.array_equal(binary_dilation(mask, iterations=iterations), expected)


def naive_line_opening(mask, length, axis):
    m = mask if axis == 1 else mask.T
    h, w = m.shape
    out = np.zeros_like(m)
    for y in range(h):
        for x in range(w - length + 1):
            if m[y, x:x + length].all():
                out[y, x:x + length] = True
    return out if axis == 1 else out.T


@pytest.mark.parametrize("length", [1, 2, 5, 6, 9])
@pytest.mark.parametrize("axis", [0, 1])
def test_line_opening_keeps_runs_of_at_least_length(length, axis):
    rng = np.random.default_rng(length * 10 + axis)
    mask = rng.random((30, 37)) > 0.25
    mask[4, :] = True
    mask[:, 6] = True
    assert np.array_equal(binary_opening_line(mask, length, axis), naive_line_opening(mask, length, axis))


def test_line_opening_longer_than_image_is_empty():
    assert not binary_opening_line(np.ones((4, 4), bool), 5, 1).any()


def test_opening_and_dilation_match_scipy_when_available():
    ndimage = pytest.importorskip("scipy.ndimage")
    rng = np.random.default_rng(3)
    mask = rng.random((60, 70)) > 0.3
    mask[10, :] = True
    mask[:, 20] = True
    for length in (4, 5, 8):
        assert np.array_equal(binary_opening_line(mask, length, 1),
                              ndimage.binary_opening(mask, structure=np.ones((1, length), bool)))
        assert np.array_equal(binary_opening_line(mask, length, 0),
                              ndimage.binary_opening(mask, structure=np.ones((length, 1), bool)))
    assert np.array_equal(binary_dilation(mask, iterations=3), ndimage.binary_dilation(mask, iterations=3))


def reference_zhang_suen(binary):
    """Plain-loop Zhang-Suen as implemented by OpenCV's ximgproc.thinning (border pixels are never removed)."""
    img = (np.asarray(binary) != 0).astype(np.uint8)
    h, w = img.shape
    while True:
        before = img.copy()
        for it in (0, 1):
            marker = np.zeros_like(img)
            for i in range(1, h - 1):
                for j in range(1, w - 1):
                    if not img[i, j]:
                        continue
                    p2, p3, p4, p5 = img[i - 1, j], img[i - 1, j + 1], img[i, j + 1], img[i + 1, j + 1]
                    p6, p7, p8, p9 = img[i + 1, j], img[i + 1, j - 1], img[i, j - 1], img[i - 1, j - 1]
                    seq = [p2, p3, p4, p5, p6, p7, p8, p9, p2]
                    a = sum(1 for k in range(8) if seq[k] == 0 and seq[k + 1] == 1)
                    b = sum(seq[:8])
                    m1 = p2 * p4 * p6 if it == 0 else p2 * p4 * p8
                    m2 = p4 * p6 * p8 if it == 0 else p2 * p6 * p8
                    if a == 1 and 2 <= b <= 6 and m1 == 0 and m2 == 0:
                        marker[i, j] = 1
            img &= 1 - marker
        if np.array_equal(img, before):
            return img.astype(bool)


def test_thinning_matches_reference_loop():
    rng = np.random.default_rng(5)
    img = np.zeros((48, 60), np.uint8)
    cv2.rectangle(img, (5, 5), (40, 25), 1, 5)
    cv2.circle(img, (30, 30), 9, 1, 3)
    cv2.line(img, (0, 40), (59, 44), 1, 4)
    img |= (rng.random(img.shape) > 0.97).astype(np.uint8)
    assert np.array_equal(thinning(img), reference_zhang_suen(img))


def test_thinning_matches_opencv_contrib_when_available():
    if not hasattr(cv2, "ximgproc"):
        pytest.skip("opencv-contrib is not installed (it is not in the API image either)")
    rng = np.random.default_rng(6)
    img = np.zeros((200, 260), np.uint8)
    cv2.rectangle(img, (0, 0), (259, 199), 1, 6)       # touches the image border
    cv2.circle(img, (120, 100), 50, 1, 7)
    cv2.line(img, (10, 10), (250, 190), 1, 5)
    img |= (rng.random(img.shape) > 0.98).astype(np.uint8)
    assert np.array_equal(thinning(img), cv2.ximgproc.thinning(img * 255) != 0)


def test_thinning_empty_and_tiny_images():
    assert not thinning(np.zeros((10, 10), np.uint8)).any()
    assert thinning(np.ones((2, 2), np.uint8)).all()


def test_line_opening_of_a_tall_image_is_the_same_as_in_one_piece():
    mask = np.random.default_rng(9).random((1100, 40)) > 0.2          # taller than two strips
    for axis in (0, 1):
        assert np.array_equal(binary_opening_line(mask, 6, axis), naive_line_opening(mask, 6, axis))
