import base64
import io
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys

from PIL import Image

KIT = Path(__file__).resolve().parent / 'kit'


def dump(x):
    return json.dumps(x, ensure_ascii=False, allow_nan=False, separators=(',', ':'))


def message(result, paths):
    content = [{'type': 'text', 'text': dump(result)}]
    for p in paths:
        with Image.open(p) as im:
            im.thumbnail((1200, 1200))
            buf = io.BytesIO()
            im.convert('RGB').save(buf, 'JPEG', quality=95)
        url = 'data:image/jpeg;base64,' + base64.b64encode(buf.getvalue()).decode()
        content.append({'type': 'image_url', 'image_url': {'url': url}})
    return {'role': 'user', 'content': content if paths else content[0]['text']}


def run(folder, script, *args):
    cmd = [sys.executable, '-B', KIT / script, *args]
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE='1')
    env.pop('DGX_LOCAL_API_KEY', None)
    res = subprocess.run(cmd, cwd=folder, env=env, capture_output=True, text=True, timeout=300)
    if res.returncode:
        raise ValueError(f'{script} 終了コード{res.returncode} {res.stderr[-900:]}')


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def validate(data, size):
    widths = dict(MAIN_H=3, MAIN_V=3, LINES=4, ARCS=5, UNSURE_V=3, HOLE_DROP=2, HOLE_ADD=3, HOLE_R=2)
    for k, rows in data.items():
        require(k in widths and isinstance(rows, list), '未知の項目または配列以外')
        for row in ([rows] if k == 'HOLE_R' else rows):
            require(isinstance(row, list) and len(row) == widths[k], k + ' 列数不正')
            for x in row:
                require(type(x) in (int, float) and math.isfinite(x) and abs(x) <= max(size), k + ' 数値不正')
                if k in ('MAIN_H','MAIN_V','UNSURE_V'):
                    require(type(x) is int, k + ' は整数のみ')
    lo, hi = data.get('HOLE_R', [2.5,9.1])
    require(0 < lo <= hi <= min(size)/2, 'HOLE_R不正')


class Drawing:
    def __init__(self, folder):
        self.folder = folder
        with Image.open(folder/'base.jpg') as im:
            self.size = im.size
        self.rows = []
        self.index = 0
        self.broken = []
        self.reset()

    def reset(self):
        self.spec = {}
        self.count = 0
        self.checked = self.outlined = self.seen = False

    def run(self, p, script, *args):
        try:
            run(p, script, *args)
        except (ValueError, OSError, subprocess.TimeoutExpired):
            # The calculation broke, which says nothing about the lines of the drawing.
            self.broken.append(p.name)
            raise

    def box(self, coords):
        x,y,r,b = coords
        require(all(type(i) is int for i in coords) and 0 <= x < r <= self.size[0] and
                0 <= y < b <= self.size[1], '画像範囲内の整数を指定')
        return x,y,r,b

    def step(self, a):
        op = a['action']
        if op == 'views':
            names = a['names']
            require(not self.rows and isinstance(names,list) and names and
                    all(re.fullmatch(r'v[1-9][0-9]*_[A-Za-z0-9_]{1,64}', n) for n in names)
                    and len(set(names)) == len(names), '登録済みまたは名前不正')
            for name in names:
                p = self.folder/name
                p.mkdir()
                (p/'base.jpg').symlink_to('../base.jpg')
                self.rows.append(dict(view=name, roi=None, closed=False, note='未完了',
                    dangling=None, bridges=None, ink_bad=None, components=None, n_main=None, n_circles=None))
            return '登録完了', []
        require(self.rows and self.index < len(self.rows), 'viewsで登録、全図完了ならfinish')
        row = self.rows[self.index]
        p = self.folder/row['view']
        if op == 'runs':
            roi = self.box(a['roi'])
            require(self.seen, '先にtile')
            self.run(p, 'runs.py', *map(str, roi))
            row['roi'] = roi
            return
        if op == 'next':
            require(not self.checked or self.outlined, '先にoutline')
            row['note'] = str(a['note'])
            self.index += 1
            self.reset()
            return '確定', []
        if op == 'spec':
            require(row['roi'] and self.count < 7, 'runs未実施または修正上限')
            data = {'MAIN_H':[], 'MAIN_V':[], 'ARCS':[], **self.spec, **a['data']}
            validate(data, self.size)
            require(any(data.get(k) for k in ('MAIN_H','MAIN_V','LINES','ARCS')), '主線が空')
            self.spec = data
            self.save(p, row)
            return '保存済み。checkへ', []
        if op == 'check':
            require(self.spec and not self.checked and self.count < 7, '未検査のspecが必要、最大7回')
            self.count += 1
            self.run(p, 'check.py')
            c = json.loads((p/'check.json').read_text())
            errors = {k:len(c[k]) for k in ('dangling','bridges','ink_bad')}
            row.update(**errors, closed=not any(errors.values()),
                       **{k:c[k] for k in ('components','n_main','n_circles')})
            self.checked = True
            return dict(check=c), []
        require(self.checked, '先にcheck')
        if op == 'outline':
            self.run(p, 'outline.py')
            self.outlined = True
            return row, [p/'overlay_full.png', p/'outline.png']
        raise ValueError('操作不明')

    def save(self, p, row):
        roi = row["roi"]
        self.checked = self.outlined = False
        row.update(closed=False, dangling=None, bridges=None, ink_bad=None, components=None, n_main=None, n_circles=None)
        for pattern in ('check.json','truth_main.json','overlay_full.png','outline.png','ov_tile*.png'):
            for old in p.glob(pattern):
                old.unlink()
        (p/'spec.py').write_text(f'ROI={roi}\n' + ''.join(f'{k}={v!r}\n' for k,v in self.spec.items()))
