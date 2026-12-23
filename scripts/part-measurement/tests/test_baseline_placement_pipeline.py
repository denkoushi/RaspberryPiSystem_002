"""The parts of the pipeline that run without the OCR and the LLM, on a made-up two-view part (120 x 80 x 30)."""
import json
import os
from pathlib import Path
import subprocess
import sys

import pytest

from baseline_placement.pipeline import final_label, hole_groups, to_proposals, view_box

PACKAGE = Path(__file__).resolve().parents[1]
WIDTH, HEIGHT = 1600, 1000
FRONT, SIDE = [200, 300, 800, 700], [1000, 300, 1150, 700]    # 5 px per mm

PLACE = """
import json, sys
from pathlib import Path
from baseline_placement.pipeline import place_marks
data = json.loads(sys.stdin.read())
folder = Path(data.pop('folder'))
print(json.dumps(place_marks(folder / 'sheet.png', folder=folder / 'marks', **data)))
"""


def dimension(texts, dimensions, value, line, centre, vertical=False):
    x, y = centre
    w, h = (10, 20) if vertical else (20, 10)
    texts.append({'text': str(value), 'quad': [[x - w, y - h], [x + w, y - h], [x + w, y + h], [x - w, y + h]],
                  'score': 0.99, 'excluded': None, 'source_text_ids': None})
    dimensions.append({'text_id': len(texts) - 1, 'kind': 'linear', 'value': float(value), 'count': None,
                       'dimension_line': line, 'extensions': [], 'leader': None, 'targets': [], 'terminals': [],
                       'view': 1, 'candidates': []})


def test_places_the_overall_sizes_written_on_a_made_up_drawing(tmp_path):
    cv2 = pytest.importorskip('cv2')
    np = pytest.importorskip('numpy')
    image = np.full((HEIGHT, WIDTH, 3), 255, np.uint8)
    for x0, y0, x1, y1 in (FRONT, SIDE):
        cv2.rectangle(image, (x0, y0), (x1, y1), (0, 0, 0), 3)
    texts, dimensions = [], []
    dimension(texts, dimensions, 120, [[200, 220], [800, 220]], (500, 205))
    dimension(texts, dimensions, 80, [[120, 300], [120, 700]], (105, 500), vertical=True)
    dimension(texts, dimensions, 30, [[1000, 220], [1150, 220]], (1075, 205))
    for line in (d['dimension_line'] for d in dimensions):
        cv2.line(image, tuple(line[0]), tuple(line[1]), (0, 0, 0), 1)
    cv2.imwrite(str(tmp_path / 'sheet.png'), image)
    stage1 = {'id': 'drawing1', 'size': [WIDTH, HEIGHT], 'text': texts, 'dimensions': dimensions, 'lines': [],
              'curves': [], 'arrows': [], 'terminal_dots': [], 'exclusion_regions': []}
    data = {'folder': str(tmp_path), 'payload': {'image': {'width': WIDTH, 'height': HEIGHT}, 'dimensions': []},
            'stage1': stage1, 'boxes': [FRONT, SIDE], 'holes': []}
    done = subprocess.run([sys.executable, '-c', PLACE], input=json.dumps(data), capture_output=True, text=True,
                          env={**os.environ, 'PYTHONPATH': str(PACKAGE)}, check=False)
    assert done.returncode == 0, done.stderr
    proposals = json.loads(done.stdout.splitlines()[-1])
    assert {(p['measurementLabel'], p['nominalValue']) for p in proposals} == {('全幅', 120), ('全長', 80), ('厚み', 30)}
    for p in proposals:
        assert p['lowerLimit'] < p['nominalValue'] < p['upperLimit']
        assert 0 < p['markerXRatio'] < 1 and 0 < p['markerYRatio'] < 1


def test_labels_follow_the_names_of_the_registration_screen():
    def label(kind, name, reason=''):
        return final_label({'kind': kind, 'measurementLabel': name, 'reason': reason})
    assert label('外寸', '奥行き') == '厚み'
    assert label('外寸', '外径') == '外径'
    assert label('ピッチ', 'キリ穴ピッチ(2)') == 'キリ穴ピッチ'
    assert label('幾何公差', '幾何公差', '幾何公差 ⊥0.05') == '直角度'
    assert label('幾何公差', '幾何公差', '幾何公差 0.05') == '幾何公差'


def test_proposals_are_numbered_and_keep_missing_limits_empty():
    marks = [dict(kind='深さ', lab='ネジ穴深さ', why='', nom=12, x=.1, y=.2, mx=.3, my=.4),
             dict(kind='外寸', lab='横幅', why='', nom=120, lo=119, hi=121, x=.1, y=.2, mx=.3, my=.4, lead=[.1, .2, .3, .4])]
    first, second = to_proposals(marks)
    assert (first['sortOrder'], first['lowerLimit'], first['leader']) == (1, None, None)
    assert (second['sortOrder'], second['measurementLabel'], second['leader']) == (2, '全幅', [.1, .2, .3, .4])


def test_a_round_part_is_measured_by_its_largest_circle():
    line = ['L', [[50, 40], [60, 40]]]
    assert view_box({'segs': [line], 'circles': [[55, 55, 45], [55, 55, 10]]}) == [10, 10, 100, 100]
    assert view_box({'segs': [['L', [[0, 0], [200, 0]]], ['L', [[200, 0], [200, 100]]]], 'circles': [[50, 50, 5]]}) == [0, 0, 200, 100]
    assert view_box({'segs': [], 'circles': []}) is None


def test_concentric_circles_are_one_hole():
    assert hole_groups({'circles': [[10, 10, 5], [11, 10, 9], [50, 10, 5]]}) == [[10, 10, [5, 9]], [50, 10, [5]]]
