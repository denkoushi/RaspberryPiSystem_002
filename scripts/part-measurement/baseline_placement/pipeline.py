"""Circled-number proposals for one drawing image.

run(image_path, payload, ask, folder) reads the texts (RapidOCR), the lines, the outline and the holes (the business
LLM picks numbered candidates through `ask`), and returns the proposals in the shape the API import accepts, plus
the evidence of the outline checks.

One process handles one drawing: the hole code reads its inputs from the folder named by DRAWING_HOLES_FIXTURES when
it is imported.
"""
import json
import os
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
KEY = 'drawing1'
MAX_CALLS = 48

LABEL_RENAME = {'横幅': '全幅', '縦幅': '全長', '奥行き': '厚み'}
GEOMETRIC_SYMBOLS = [('//', '平行度'), ('∥', '平行度'), ('⊥', '直角度'), ('⏥', '平面度'), ('□', '平面度'),
                     ('⌖', '位置度'), ('◎', '同心度'), ('—', '真直度')]
CHECKS = ('view', 'roi', 'closed', 'note', 'dangling', 'bridges', 'ink_bad', 'components', 'n_main', 'n_circles')


def _number(value):
    return None if value is None else float(value)


def _ratio(value):
    return round(float(value), 6)


def final_label(proposal):
    label = proposal['measurementLabel']
    if label in LABEL_RENAME:
        return LABEL_RENAME[label]
    if proposal['kind'] == '幾何公差':
        text = proposal['reason'][5:]
        return next((name for symbol, name in GEOMETRIC_SYMBOLS if symbol in text), '幾何公差')
    if label.startswith('キリ穴ピッチ'):
        return 'キリ穴ピッチ'
    return label


def to_proposals(marks):
    proposals = [{
        'sortOrder': n, 'kind': m['kind'], 'measurementLabel': m['lab'], 'reason': m['why'],
        'nominalValue': _number(m.get('nom')), 'lowerLimit': _number(m.get('lo')), 'upperLimit': _number(m.get('hi')),
        'markerXRatio': _ratio(m['mx']), 'markerYRatio': _ratio(m['my']),
        'anchorXRatio': _ratio(m['x']), 'anchorYRatio': _ratio(m['y']),
        'leader': [_ratio(v) for v in m['lead']] if m.get('lead') else None,
    } for n, m in enumerate(marks, 1)]
    for proposal in proposals:
        proposal['measurementLabel'] = final_label(proposal)
    return proposals


def view_box(truth):
    """Extent of the main lines; a round part whose outline is its largest circle is measured by that circle."""
    points = [p for segment in truth['segs'] for p in segment[1]]
    xs, ys = [p[0] for p in points], [p[1] for p in points]
    if truth['circles']:
        x, y, r = max(truth['circles'], key=lambda c: c[2])[:3]
        if not xs or 2 * r > 0.97 * max(max(xs) - min(xs), max(ys) - min(ys)):
            xs += [x - r, x + r]
            ys += [y - r, y + r]
    return [min(xs), min(ys), max(xs), max(ys)] if xs else None


def hole_groups(truth):
    """Concentric circles as [x, y, [radius, ...]]."""
    groups = []
    for x, y, r in (c[:3] for c in truth['circles']):
        for group in groups:
            if ((group[0] - x) ** 2 + (group[1] - y) ** 2) ** .5 < 4:
                group[2].append(r)
                break
        else:
            groups.append([x, y, [r]])
    return groups


def read_outline(image_path, ask, folder):
    """Trace the main lines of every view. Returns (rows, outline boxes of the closed views, hole groups,
    where the LLM gave an invalid reply)."""
    sys.path.insert(0, str(HERE / 'outline'))
    import harness5
    from harness import Drawing
    folder.mkdir()
    (folder / 'base.jpg').symlink_to(Path(image_path).resolve(strict=True))
    calls = 0
    invalid = []

    def limited(state, paths):
        nonlocal calls
        if calls >= MAX_CALLS:
            raise TimeoutError('calls')
        calls += 1
        try:
            answer = ask(state, paths)
            if 'options' in state or 'groups' in state:
                use, known = answer.get('use', []), set(state.get('options') or state.get('groups') or ())
                if not isinstance(use, list) or any(type(i) is not int or i not in known for i in use):
                    raise ValueError('use')
        except ValueError:
            # harness5 asks again or goes on without the reply. Keep a trace, so that it does not pass for "none".
            invalid.append(state.get('view', 'groups' if 'groups' in state else 'views'))
            raise
        return answer

    drawing = Drawing(folder)
    with drawing.base:
        harness5.process(drawing, limited)
        return drawing.rows, *convert(folder, drawing.rows), invalid


def convert(folder, rows):
    boxes, holes = [], []
    closed = {row['view']: row['closed'] for row in rows}
    for path in sorted(folder.glob('v*/truth_main.json')):
        truth = json.loads(path.read_text())
        box = view_box(truth)
        if closed.get(path.parent.name) and box:
            boxes.append([round(v, 1) for v in box])
        groups = hole_groups(truth)
        if groups:
            holes.append(groups)
    return boxes, holes


def place_marks(image_path, payload, stage1, boxes, holes, folder):
    for name in ('holes', 'lines/out-pickH-agree', 'lines/outline', 'lines/read-holes'):
        (folder / name).mkdir(parents=True)

    def write(name, value):
        (folder / name).write_text(json.dumps(value, ensure_ascii=False), encoding='utf-8')

    image = payload['image']
    write('holes/data.json', {'dm': [[KEY, None, None, image['width'], image['height'], payload]], 'it': []})
    (folder / 'lines/split.txt').write_text(f'dev:\ntest: {KEY}\n', encoding='utf-8')
    write(f'lines/out-pickH-agree/{KEY}.json', stage1)
    write(f'lines/outline/{KEY}.json', boxes)
    write(f'lines/read-holes/{KEY}.json', holes)
    os.environ['DRAWING_HOLES_FIXTURES'] = str(folder)
    sys.path.insert(0, str(HERE / 'holes'))
    from base5 import baseline
    from place import place
    path = str(image_path)
    marks = baseline(KEY, path)[2]
    place(KEY, path, marks, stage1['text'], *stage1['size'])
    return to_proposals(marks)


def stored_pixels(image_path, folder):
    """The dimension map is in the coordinates of the stored pixels. OpenCV turns a photo by its EXIF orientation when
    it reads the file, the OCR and PIL do not: drop the orientation, so that every step sees the same pixels."""
    from PIL import Image
    with Image.open(image_path) as image:
        if image.getexif().get(0x0112, 1) == 1:
            return image_path
        path = folder / 'pixels.png'
        plain = Image.new('RGB', image.size)
        plain.paste(image.convert('RGB'))
        plain.save(path)
    return path


def run(image_path, payload, ask, folder, ocr=None, stage1=None):
    """`payload` is the completed dimension map ('dimensions' and 'image'). `ask(state, paths)` returns the decoded
    reply of the LLM. `ocr` and `stage1` replace the text and line reading (comparisons with stored inputs)."""
    folder = Path(folder)
    image_path = stored_pixels(image_path, folder)
    sys.path.insert(0, str(HERE / 'lines'))
    if stage1 is None:
        from parse import parse_sheet
        if ocr is None:
            from ocr import local_engine, recognize
            ocr = recognize(local_engine(), image_path)
        # The stored inputs went through JSON; keep the same number and key types.
        stage1 = json.loads(json.dumps(parse_sheet(KEY, image_path, ocr), default=float))
    rows, boxes, holes, invalid = read_outline(image_path, ask, folder / 'outline')
    proposals = place_marks(image_path, payload, stage1, boxes, holes, folder / 'marks')
    return {'proposals': proposals, 'evidence': {
        'views': [{name: row[name] for name in CHECKS} for row in rows], 'outlineBoxes': boxes, 'holes': holes,
        'invalidReplies': invalid}}
