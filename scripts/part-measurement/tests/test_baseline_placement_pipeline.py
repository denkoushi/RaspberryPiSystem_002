"""The parts of the pipeline that run without the OCR and the LLM, on a made-up two-view part (120 x 80 x 30)."""
import json
import os
from pathlib import Path
import subprocess
import sys

import pytest

from baseline_placement.pipeline import final_label, hole_groups, to_proposals, view_box
from geometric import symbol
from tolerance import limits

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


RUN = """
import json, sys
from pathlib import Path
from baseline_placement import pipeline
sys.path.insert(0, str(pipeline.HERE / 'lines'))
import ocr
class NoText:
    def text_rec(self, patches):
        return [('', 0.0)] * len(patches), 0
ocr.local_engine = NoText
data = json.loads(sys.stdin.read())
pipeline.MAX_CALLS = data['max_calls']
if data['killed']:
    import subprocess
    sys.path.insert(0, str(pipeline.HERE / 'outline'))
    import harness
    def killed(folder, script, *args):
        raise subprocess.TimeoutExpired(script, 300) if data['killed'] == 'timeout' else ValueError(script)
    harness.run = killed
folder = Path(data['folder'])
def ask(state, paths):
    assert all(Path(p).is_file() for p in paths)
    if 'boxes' in state:
        return {'views': [{'name': 'view', 'ids': [i]} for i in state['boxes']]}
    if data['extra'] and state.get('options'):
        return {'use': [next(iter(state['options'])), 999]}
    return data['reply']
print(json.dumps(pipeline.run(folder / 'sheet.png', data['payload'], ask, folder, ocr=data['ocr'])))
"""


def dimension(texts, dimensions, value, line, centre, vertical=False):
    x, y = centre
    w, h = (10, 20) if vertical else (20, 10)
    texts.append({'text': str(value), 'quad': [[x - w, y - h], [x + w, y - h], [x + w, y + h], [x - w, y + h]],
                  'score': 0.99, 'excluded': None, 'source_text_ids': None})
    dimensions.append({'text_id': len(texts) - 1, 'kind': 'linear', 'value': value, 'count': None,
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


def read_made_up_drawing(tmp_path, reply, max_calls=48, turned=False, extra=False, killed=None):
    """The whole calculation from the image; only the OCR and the LLM are stand-ins."""
    cv2 = pytest.importorskip('cv2')
    np = pytest.importorskip('numpy')
    image = np.full((HEIGHT, WIDTH, 3), 255, np.uint8)
    for x0, y0, x1, y1 in (FRONT, SIDE):
        cv2.rectangle(image, (x0, y0), (x1, y1), (0, 0, 0), 4)
        cv2.line(image, (x0, 400), (x0 + 100, 400), (0, 0, 0), 2)    # may be an edge: the LLM is asked
    texts = []
    for value, x0, x1 in ((120, 200, 800), (30, 1000, 1150)):
        cv2.line(image, (x0, 220), (x1, 220), (0, 0, 0), 1)
        for x, d in ((x0, 1), (x1, -1)):
            cv2.line(image, (x, 210), (x, 290), (0, 0, 0), 1)
            cv2.fillPoly(image, [np.array([[x, 220], [x + 16 * d, 216], [x + 16 * d, 224]])], (0, 0, 0))
        centre = (x0 + x1) // 2
        cv2.putText(image, str(value), (centre - 22, 212), 0, .8, (0, 0, 0), 2, cv2.LINE_AA)
        quad = [[centre - 24, 192], [centre + 24, 192], [centre + 24, 214], [centre - 24, 214]]
        texts.append({'text': str(value), 'score': .99, 'quad': quad, 'rotation': 0,
                      'bounds': [*quad[0], *quad[2]], 'priority': 1.07})
    if turned:    # the dimension map and the texts are in the coordinates of the stored pixels
        from PIL import Image
        exif = Image.Exif()
        exif[0x0112] = 6
        Image.fromarray(image).save(tmp_path / 'sheet.png', exif=exif)
    else:
        cv2.imwrite(str(tmp_path / 'sheet.png'), image)
    data = {'folder': str(tmp_path), 'reply': reply, 'extra': extra, 'max_calls': max_calls, 'killed': killed,
            'ocr': {'size': [WIDTH, HEIGHT], 'seconds': 0, 'text': texts},
            'payload': {'image': {'width': WIDTH, 'height': HEIGHT}, 'dimensions': []}}
    done = subprocess.run([sys.executable, '-c', RUN], input=json.dumps(data), capture_output=True, text=True,
                          env={**os.environ, 'PYTHONPATH': str(PACKAGE)}, check=False)
    assert done.returncode == 0, done.stderr
    return json.loads(done.stdout.splitlines()[-1])


@pytest.mark.parametrize('reply,invalid,turned', [
    ({'use': []}, False, False), ({'use': []}, False, True), ({'use': [999]}, True, False)])
def test_reads_the_lines_and_the_outline_from_the_pixels(tmp_path, reply, invalid, turned):
    result = read_made_up_drawing(tmp_path, reply, turned=turned)
    assert ('全幅', 120) in {(p['measurementLabel'], p['nominalValue']) for p in result['proposals']}
    assert [view['closed'] for view in result['evidence']['views']] == [True, True]
    for box, drawn in zip(sorted(result['evidence']['outlineBoxes']), (FRONT, SIDE)):
        assert all(abs(a - b) <= 6 for a, b in zip(box, drawn))
    assert bool(result['evidence']['invalidReplies']) is invalid


def test_a_wrong_number_is_recorded_and_the_drawing_is_still_read(tmp_path):
    result = read_made_up_drawing(tmp_path, {'use': []}, extra=True)
    assert result['evidence']['invalidReplies']
    assert [view['closed'] for view in result['evidence']['views']] == [True, True]


def test_an_unreadable_view_does_not_cost_the_other_marks(tmp_path):
    result = read_made_up_drawing(tmp_path, {'use': []}, max_calls=1)
    assert [view['closed'] for view in result['evidence']['views']] == [False, False]
    assert all('calls' in view['note'] for view in result['evidence']['views'])
    assert result['evidence']['brokenViews'] == []
    assert ('全幅', 120) in {(p['measurementLabel'], p['nominalValue']) for p in result['proposals']}


@pytest.mark.parametrize('killed', ['timeout', 'exit'])
def test_a_broken_calculation_is_not_an_open_outline(tmp_path, killed):
    evidence = read_made_up_drawing(tmp_path, {'use': []}, killed=killed)['evidence']
    assert evidence['brokenViews'] == [view['view'] for view in evidence['views']]
    assert not any(view['closed'] for view in evidence['views'])


def test_a_question_too_many_does_not_undo_a_closed_outline(tmp_path):
    for calls in range(2, 8):
        folder = tmp_path / str(calls)
        folder.mkdir()
        first = read_made_up_drawing(folder, {'use': []}, max_calls=calls)['evidence']['views'][0]
        if 'calls' in first['note'] and first['closed']:
            return
    pytest.fail('the limit never came after a closed check')


def test_labels_follow_the_names_of_the_registration_screen():
    def label(kind, name, reason=''):
        return final_label({'kind': kind, 'measurementLabel': name, 'reason': reason})
    assert label('外寸', '奥行き') == '厚み'
    assert label('外寸', '外径') == '外径'
    assert label('ピッチ', 'キリ穴ピッチ(2)') == 'キリ穴ピッチ'
    assert label('幾何公差', '幾何公差', '幾何公差 ⊥0.05') == '直角度'
    assert label('幾何公差', '幾何公差', '幾何公差 0.05') == '幾何公差'
    assert label('幾何公差', '幾何公差', '幾何公差 /0.05') == '平行度'


@pytest.mark.parametrize('text,expected', [
    ('/0.05', '//'), ('／ 0.05 A', '//'), ('//0.05', '//'), ('∥0.05', '//'), ('▱0.1', '⏥'), ('□0.1', '⏥'), ('⏥0.05/100', '⏥'),
    ('━0.02', '—'), ('─0.02', '—'), ('-0.02', '—'), ('0.05/100', ''), ('0.05 A-B', ''), ('⌖φ0.2', '⌖'), ('0.05', '')])
def test_one_reading_of_the_geometric_symbols(text, expected):
    assert symbol(text) == expected


@pytest.mark.parametrize('value,text,expected', [
    (150, '150±0.05', (149.95, 150.05)), (720, '30±0.1×24=720±0.2', (719.8, 720.2)), (30, '30±0.1×24=720±0.2', (29.9, 30.1)),
    (32, '32 0/-0.05', (31.95, 32)), (50, 'φ50H7 +0.025/0', (50, 50.025)), (95, 'φ95 +0.071+0.036', (95.036, 95.071)),
    (40, '40-0.1-0.3', (39.7, 39.9)), (120, '120', (119.7, 120.3)), (20, '120±0.1', (19.8, 20.2)), (540, '540±0', (539.2, 540.8))])
def test_limits_use_the_tolerance_written_behind_the_value(value, text, expected):
    assert limits(value, text, .5, .5, []) == expected


def test_limits_fall_back_to_the_nearest_same_value_of_the_dimension_map():
    def mapped(x, upper, lower, nominal=80):
        return {'nominal': nominal, 'xRatio': x, 'yRatio': .5, 'upperTolerance': upper, 'lowerTolerance': lower}
    text = 'φ80H7+0.0300'    # the two numbers of the tolerance ran together
    assert limits(80, text, .5, .5, [mapped(.51, .03, None), mapped(.52, 1, -1), mapped(.5, 2, -2, 81)]) == (80, 80.03)
    assert limits(80, text, .5, .5, [mapped(.6, .03, 0)]) == (79.7, 80.3)
    assert limits(80, text, .5, .5, [mapped(.5, 0, 0)]) == (79.7, 80.3)
    assert limits(80, '80', .5, .5, [mapped(.5, 1, -1)]) == (79.7, 80.3)    # a revision mark, not a tolerance
    assert limits(80, '80±', .5, .5, [mapped(.5, .1, -.1)]) == (79.9, 80.1)
    assert limits(80, '80', .5, .5, [mapped(.5, -.5, -1)]) == (79, 79.5)


def test_a_sheet_without_a_drawing_area_has_no_overall_sizes(tmp_path):
    cv2 = pytest.importorskip('cv2')
    np = pytest.importorskip('numpy')
    cv2.imwrite(str(tmp_path / 'sheet.png'), np.full((HEIGHT, WIDTH, 3), 255, np.uint8))
    texts, dimensions = [], []
    dimension(texts, dimensions, 120, [[200, 220], [800, 220]], (500, 205))
    stage1 = {'id': 'drawing1', 'size': [WIDTH, HEIGHT], 'text': texts, 'dimensions': dimensions, 'lines': [],
              'curves': [], 'arrows': [], 'terminal_dots': [], 'exclusion_regions': []}
    data = {'folder': str(tmp_path), 'payload': {'image': {'width': WIDTH, 'height': HEIGHT}, 'dimensions': []},
            'stage1': stage1, 'boxes': [], 'holes': []}
    done = subprocess.run([sys.executable, '-c', PLACE], input=json.dumps(data), capture_output=True, text=True,
                          env={**os.environ, 'PYTHONPATH': str(PACKAGE)}, check=False)
    assert done.returncode == 0, done.stderr
    assert json.loads(done.stdout.splitlines()[-1]) == []


def test_holes_on_a_circle_get_the_circle_and_the_counterbore_depth(tmp_path):
    cv2 = pytest.importorskip('cv2')
    np = pytest.importorskip('numpy')
    image = np.full((HEIGHT, WIDTH, 3), 255, np.uint8)
    cv2.rectangle(image, FRONT[:2], FRONT[2:], (0, 0, 0), 3)
    cv2.imwrite(str(tmp_path / 'sheet.png'), image)
    texts = []
    dimension(texts, [], 'PCD100±0.1', None, (500, 600))
    stage1 = {'id': 'drawing1', 'size': [WIDTH, HEIGHT], 'text': texts, 'dimensions': [], 'lines': [],
              'curves': [], 'arrows': [], 'terminal_dots': [], 'exclusion_regions': []}
    callout = {'text': '4-9キリ通シ, φ14ザグリ深サ5', 'nominal': 14, 'upperTolerance': None, 'lowerTolerance': None,
               'kind': 'hole', 'depth': 5, 'xRatio': .4, 'yRatio': .5}
    data = {'folder': str(tmp_path), 'payload': {'image': {'width': WIDTH, 'height': HEIGHT}, 'dimensions': [callout]},
            'stage1': stage1, 'boxes': [FRONT], 'holes': []}
    done = subprocess.run([sys.executable, '-c', PLACE], input=json.dumps(data), capture_output=True, text=True,
                          env={**os.environ, 'PYTHONPATH': str(PACKAGE)}, check=False)
    assert done.returncode == 0, done.stderr
    found = {(p['kind'], p['nominalValue'], p['lowerLimit'], p['upperLimit'])
             for p in json.loads(done.stdout.splitlines()[-1])}
    assert found == {('ピッチ', 100, 99.9, 100.1), ('深さ', 5, 4.9, 5.1)}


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
