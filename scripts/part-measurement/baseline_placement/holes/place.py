"""丸数字を、寸法の文字に重ねずすぐ横の空いた所に置く。
m['x'],m['y'] は寸法の文字の中心(比率)。結果を m['mx'],m['my'] に入れる。"""
import json, numpy as np
from strike import gray
import sys
from pathlib import Path
sys.path.append(str(Path(__file__).resolve().parents[1]/'lines'))
from compat import binary_dilation, binary_opening_line

def place(k, img, M, texts, W, H):
    B = gray(img); h, w = B.shape
    sx, sy = w / W, h / H
    R = int(max(w, h) * 17 / 1800) + 4          # 描く丸の半径(元画像の画素)
    # 文字の枠
    boxes = []
    for t in texts:
        q = np.array(t['quad']); boxes.append((q[:, 0].min() * sx, q[:, 1].min() * sy, q[:, 0].max() * sx, q[:, 1].max() * sy))
    # 大きな枠の内側にある小片(1文字ずつの読み直しなど)は、外側の枠にまとめる
    def area(b): return max(b[2] - b[0], 1) * max(b[3] - b[1], 1)
    def inter(a, b): return max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))
    # ただし複数行をまとめた大きな枠(注記の段落など)は、行の枠を残して大きな枠のほうを除く
    def inner(o): return [b for b in boxes if b is not o and area(o) > area(b) and inter(o, b) >= 0.7 * area(b)]
    def block(o):
        I = inner(o)
        return any(abs((a[1] + a[3]) / 2 - (b[1] + b[3]) / 2) > 0.6 * max(a[3] - a[1], b[3] - b[1]) for a in I for b in I)
    blocks = [o for o in boxes if block(o)]
    boxes = [b for b in boxes if not any(b is o for o in blocks)]
    boxes = [b for b in boxes if not any(o is not b and area(o) > area(b) and inter(o, b) >= 0.7 * area(b) for o in boxes)]
    # 同じ行で重なり合う枠(1行が2つに分かれて読まれたもの)は1つにまとめる
    def sameline(a, b):
        ov = min(a[3], b[3]) - max(a[1], b[1]); return ov >= 0.6 * min(a[3] - a[1], b[3] - b[1]) and min(a[2], b[2]) > max(a[0], b[0]) - 0.3 * min(a[3] - a[1], b[3] - b[1])
    changed = True
    while changed:
        changed = False
        for i in range(len(boxes)):
            for j in range(i + 1, len(boxes)):
                if sameline(boxes[i], boxes[j]):
                    a, b = boxes[i], boxes[j]; boxes[i] = (min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3])); del boxes[j]; changed = True; break
            if changed: break
    # 読みの枠が文字の端まで届いていないことがある(末尾の数字が枠の外にはみ出す)。行の向きに、続いている墨の所まで枠を伸ばす
    L = 2 * R
    lines = binary_opening_line(B, L, 1) | binary_opening_line(B, L, 0)
    BT = B & ~binary_dilation(lines, iterations=1)   # 文字の墨(長い線を除く)
    def grow(b, axis=None):
        x0, y0, x1, y1 = [int(v) for v in b]; bw, bh = x1 - x0, y1 - y0
        if axis is None and max(bw, bh) < 2.5 * min(bw, bh):   # 1文字だけ読めた枠: 横と縦の両方に伸ばし、長く伸びたほうを採る
            a, c = grow(b, 'h'), grow(b, 'v')
            return a if (a[2] - a[0]) - bw >= (c[3] - c[1]) - bh else c
        if axis == 'h' or (axis is None and bw >= bh):
            t = max(1, bh // 5); band = lambda c: BT[y0 + t:y1 - t, c].any() if 0 <= c < w else False
            lim = int(1.5 * bh); gap = max(2, int(0.6 * bh))
            for side in (1, -1):
                c = x1 if side > 0 else x0; last = c; k = 0
                while k < lim + gap:
                    c += side; k += 1
                    if band(c): last = c
                    elif abs(c - last) > gap: break
                    if abs(last - (x1 if side > 0 else x0)) >= lim: break
                if side > 0: x1 = max(x1, last)
                else: x0 = min(x0, last)
        else:
            t = max(1, bw // 5); band = lambda r: BT[r, x0 + t:x1 - t].any() if 0 <= r < h else False
            lim = int(1.5 * bw); gap = max(2, int(0.6 * bw))
            for side in (1, -1):
                r = y1 if side > 0 else y0; last = r; k = 0
                while k < lim + gap:
                    r += side; k += 1
                    if band(r): last = r
                    elif abs(r - last) > gap: break
                    if abs(last - (y1 if side > 0 else y0)) >= lim: break
                if side > 0: y1 = max(y1, last)
                else: y0 = min(y0, last)
        return (x0, y0, x1, y1)
    boxes = [grow(b) for b in boxes]
    ink = binary_dilation(B, iterations=3)
    occ = np.zeros_like(B)
    for x0, y0, x1, y1 in boxes:
        occ[max(0, int(y0) - 4):int(y1) + 4, max(0, int(x0) - 4):int(x1) + 4] = True
    # 長い直線(寸法線・外形線)を除いた墨=記号や読めていない文字。これが濃い所には置かない
    rest = binary_dilation(B & ~binary_dilation(lines, iterations=2), iterations=3)
    raw = B & ~lines   # 太らせない記号の墨(矢印の先など小さなもの用)
    def S(a, x0, y0, x1, y1): return int(np.count_nonzero(a[y0 + 1:y1 + 1, x0 + 1:x1 + 1]))   # 見るのは印の近くだけなので、画像全体の累積和は作らない
    def cnt(x, y):
        x0, y0, x1, y1 = int(x - R), int(y - R), int(x + R), int(y + R)
        if x0 < 0 or y0 < 0 or x1 >= w or y1 >= h: return 10**9
        if S(occ, x0, y0, x1, y1): return 10**8          # 文字の上には置かない
        v = S(ink, x0, y0, x1, y1)
        e = R + G // 2
        if S(raw, max(0, int(x - e)), max(0, int(y - e)), min(w - 1, int(x + e)), min(h - 1, int(y + e))) > 0.0008 * (2 * e) ** 2: return v + 10**7   # 丸の内側に矢印の先や記号がかかる
        return v + 10**7 if S(rest, x0, y0, x1, y1) > 0.03 * (2 * R) ** 2 else v   # 記号や読めていない文字に重なる所(公差枠の記号の升など)には置かない
    def bd(b, x, y): return (max(b[0] - x, 0, x - b[2]) ** 2 + max(b[1] - y, 0, y - b[3]) ** 2) ** .5
    medh = float(np.median([b[3] - b[1] for b in boxes])) if boxes else 0
    real = [b for b in boxes if b[3] - b[1] >= 0.5 * medh]   # 迷いの判定に使う文字(小さな読みのごみを除く)
    G = max(6, R // 3)   # 文字と丸のすき間(縮小表示でも離れて見えるように)
    placed = []
    for m in M:
        px, py = m['x'] * w, m['y'] * h
        # 一番近い文字の枠
        inside = [b for b in boxes if b[0] <= px <= b[2] and b[1] <= py <= b[3]]
        bb = min(inside, key=area) if inside else min(boxes, key=lambda b: (max(b[0] - px, 0, px - b[2]) ** 2 + max(b[1] - py, 0, py - b[3]) ** 2)) if boxes else (px - 20, py - 20, px + 20, py + 20)
        if not (bb[0] - 60 <= px <= bb[2] + 60 and bb[1] - 60 <= py <= bb[3] + 60):
            bb = (px - 20, py - 20, px + 20, py + 20)
        cx, cy = (bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2
        best = None
        for strict, dm in ((True, 4), (False, 4), (False, 8), (False, 16)):
          if best and best[0] < 10**7: break
          for d in range(0, int(R * dm), max(4, R // 4)):
              for x, y in ((bb[2] + R + G + d, cy), (bb[0] - R - G - d, cy), (cx, bb[1] - R - G - d), (cx, bb[3] + R + G + d),
                           (bb[2] + R + G + d, bb[1] - R - G - d), (bb[0] - R - G - d, bb[1] - R - G - d),
                           (bb[2] + R + G + d, bb[3] + R + G + d), (bb[0] - R - G - d, bb[3] + R + G + d)):
                  if any((x - a) ** 2 + (y - b) ** 2 < (2.3 * R) ** 2 for a, b in placed): continue
                  # 横書きの文字なら縦のずれ、縦書きなら横のずれを3倍に見る(行の並びの向きにずれた印は別の行の印に見える)
                  hz = bb[2] - bb[0] >= bb[3] - bb[1]
                  def ad(b): return (max(b[0] - x, 0, x - b[2]) ** 2 * (1 if hz else 9) + max(b[1] - y, 0, y - b[3]) ** 2 * (9 if hz else 1)) ** .5
                  if strict and any(b is not bb and (bd(b, x, y) < bd(bb, x, y) or ad(b) < ad(bb)) for b in real): continue   # 一番近い文字が自分の寸法であること(縦横の見え方でも)
                  c = cnt(x, y) + d * 8
                  if m.get('pref') == 'L' and x >= cx: c += 400       # 同じ行に2つ印を付けるとき、左右に分ける
                  if m.get('pref') == 'R' and x <= cx: c += 400
                  if not strict:   # 緩めた探し直しでは、ほかの文字のほうが近いほど(どの寸法の印か迷うほど)減点する
                      own2 = ad(bb); oth = min((ad(b) for b in real if b is not bb), default=own2)
                      c += max(0.0, own2 - oth) * 20
                  if best is None or c < best[0]: best = (c, x, y, strict)
              if best and best[0] - d * 8 == 0 and not m.get('pref'): break
        c0, x, y = best[:3]; m["_strict"] = best[3]; m["over"] = c0 >= 10**8; m["_bb"] = bb; m["_c"] = c0
        placed.append((x, y)); m['mx'], m['my'] = x / w, y / h
        # 寸法の文字から離れて置いた印には、文字まで引出線を引く(どの寸法の印か分かるように)
        gx, gy = min(max(x, bb[0]), bb[2]), min(max(y, bb[1]), bb[3])
        dd = ((x - gx) ** 2 + (y - gy) ** 2) ** .5
        if dd > R + G + R // 2:   # 引出線の先は文字に触れないよう、すき間をあけて止める
            f = G / dd; m['lead'] = ((gx + (x - gx) * f) / w, (gy + (y - gy) * f) / h)
        else: m['lead'] = None
    return M
