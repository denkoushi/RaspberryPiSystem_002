"""Limits of a length: the tolerance written on the drawing, or else the general tolerance (JIS B 0405-m)."""
import re
import unicodedata

NUMBER = r'(?:0|[1-9]\d*|0?\.\d+|0\.\d+|[1-9]\d*\.\d+)(?![\d.])'
VALUE = re.compile(r'(?<![\d.])\d+(?:\.\d+)?(?![\d.])')
BEHIND = re.compile(rf'\s*[)）]?\s*(?:[A-Za-z]{{1,2}}\d{{1,2}})?\s*(?:±\s*({NUMBER})|([+-]\s*{NUMBER}|0)\s*[/\s]?\s*([+-]\s*{NUMBER}|0)(?![\d.]))')


def jis_m(v):
    for lim, t in [(6, .1), (30, .2), (120, .3), (400, .5), (1000, .8), (2000, 1.2), (4000, 2)]:
        if v <= lim:
            return t
    return 2


def written(value, text):
    """(lower, upper) written right behind this value. '30±0.1×9=270±0.2' holds two values, each with its own."""
    text = re.sub('[−–‐]', '-', unicodedata.normalize('NFKC', text))
    for found in VALUE.finditer(text):
        behind = BEHIND.match(text, found.end()) if float(found.group(0)) == value else None
        if behind:
            both, *pair = behind.groups()
            if both:
                return -float(both), float(both)
            return tuple(sorted(float(p.replace(' ', '')) for p in pair))
    return None


def limits(value, text, x, y, dimensions):
    """(lower limit, upper limit). `dimensions` is the dimension map: it holds the tolerance as separate numbers, also
    where the text reading lost or merged them. (0, 0) is a misreading, and so is a ± that the text does not show: the
    revision mark (a number in a triangle) next to a length gets read as one."""
    found = written(value, text)
    if not found or not any(found):
        same = [d for d in dimensions if d.get('nominal') == value and abs(d['xRatio'] - x) < .03 and abs(d['yRatio'] - y) < .03]
        near = min(same, key=lambda d: (d['xRatio'] - x) ** 2 + (d['yRatio'] - y) ** 2, default={})
        found = near.get('lowerTolerance') or 0, near.get('upperTolerance') or 0
        if found[0] == -found[1] and '±' not in text:
            found = 0, 0
    if not any(found) or found[0] > found[1]:
        found = -jis_m(value), jis_m(value)
    return round(value + found[0], 6), round(value + found[1], 6)
