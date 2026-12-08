import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock


WORKER_PATH = Path(__file__).resolve().parents[1] / "drawing-local-rapidocr-worker.py"
SPEC = importlib.util.spec_from_file_location("drawing_local_rapidocr_worker", WORKER_PATH)
worker = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(worker)

BOX = [[18, 25], [4, 25], [4, 9], [18, 9]]
WORD = {
    "text": "13.22",
    "confidence": 87.5,
    "bbox": {"x0": 4.0, "y0": 9.0, "x1": 18.0, "y1": 25.0},
}


class NormalizeResultTest(unittest.TestCase):
    def test_attribute_result_with_array_boxes(self):
        boxes = Mock()
        boxes.tolist.return_value = [BOX]
        result = SimpleNamespace(boxes=boxes, txts=(" 13.22 ",), scores=(0.875,))
        self.assertEqual(worker._normalize_result(result), [WORD])

    def test_legacy_tuple_rows(self):
        self.assertEqual(worker._normalize_result(((BOX, "13.22", 0.875),)), [WORD])

    def test_empty_attribute_result(self):
        result = SimpleNamespace(boxes=None, txts=None, scores=None)
        self.assertEqual(worker._normalize_result(result), [])
