"""The protocol of the worker, with stand-ins for the calculation (no OpenCV or OCR needed)."""
import base64
import json
from pathlib import Path
import shutil
import subprocess
import sys

WORKER = Path(__file__).resolve().parents[1] / 'drawing-baseline-placement-worker.py'
HARNESS = '''
def message(state, paths):
    text = {'type': 'text', 'text': state['task']}
    return {'content': [text] + [{'type': 'image_url', 'image_url': {'url': 'data:image/jpeg;base64,' + p}} for p in paths]
            if paths else state['task']}
'''
HARNESS5 = '''
import json
RULES = 'rules'
decode_reply = json.loads
'''
PIPELINE = '''
import os, subprocess, sys
from pathlib import Path
def run(image, dimension_map, ask, folder):
    print('noise from python')
    subprocess.run([sys.executable, '-c', "print('noise from a child')"], check=True)
    os.write(1, b'noise from a library')
    if dimension_map.get('fail'):
        raise ValueError('broken drawing')
    first = ask({'task': 'one'}, ['QUJD', 'REVG'])
    second = ask({'task': 'two'}, [])
    return {'proposals': [first, second], 'evidence': {'bytes': Path(image).read_bytes().decode(), 'folder': str(folder)}}
'''


def start(tmp_path, dimension_map, replies):
    kit = tmp_path / 'baseline_placement'
    (kit / 'outline').mkdir(parents=True)
    (kit / 'outline/harness.py').write_text(HARNESS)
    (kit / 'outline/harness5.py').write_text(HARNESS5)
    (kit / 'pipeline.py').write_text(PIPELINE)
    worker = Path(shutil.copy(WORKER, tmp_path))
    request = {'imageBase64': base64.b64encode(b'image').decode(), 'dimensionMap': dimension_map}
    lines = [json.dumps(request)] + [json.dumps({'content': json.dumps(reply)}) for reply in replies]
    done = subprocess.run([sys.executable, '-B', worker], input='\n'.join(lines) + '\n',
                          capture_output=True, text=True, timeout=60)
    return done, [json.loads(line) for line in done.stdout.splitlines()]


def test_asks_then_returns_the_result_and_removes_the_folder(tmp_path):
    done, rows = start(tmp_path, {}, [{'use': [1]}, {'use': []}])
    assert done.returncode == 0
    assert rows[:2] == [
        {'type': 'ask', 'system': 'rules', 'text': 'one', 'images': ['QUJD', 'REVG']},
        {'type': 'ask', 'system': 'rules', 'text': 'two', 'images': []}]
    assert rows[2]['type'] == 'result' and rows[2]['proposals'] == [{'use': [1]}, {'use': []}]
    assert rows[2]['evidence']['bytes'] == 'image'
    assert not Path(rows[2]['evidence']['folder']).exists()
    assert 'noise from a child' in done.stderr and 'noise from a library' in done.stderr


def test_reports_a_failure_of_the_calculation(tmp_path):
    done, rows = start(tmp_path, {'fail': True}, [])
    assert done.returncode == 1
    assert rows == [{'type': 'error', 'error': 'ValueError: broken drawing'}]


def test_closed_stdin_is_a_failure(tmp_path):
    done, rows = start(tmp_path, {}, [{'use': [1]}])
    assert done.returncode == 1
    assert rows[-1]['type'] == 'error' and 'EOFError' in rows[-1]['error']
