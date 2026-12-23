"""Geometric tolerance symbols: one reading of the symbol for the dedupe and for the name of the item.
The symbols follow GDT_LABELS in apps/api/src/services/part-measurement/part-measurement-drawing-reference-guide.ts."""
import re
import unicodedata

NAMES = {'//': '平行度', '⊥': '直角度', '⏥': '平面度', '⌖': '位置度', '◎': '同心度', '—': '真直度'}
SAME = {'∥': '//', '▱': '⏥', '□': '⏥', '─': '—', '━': '—'}


def symbol(text):
    """The symbol in the text ('' when there is none). A lone '/' or '-' counts only in front of the value: behind it,
    it belongs to '0.05/100' or 'A-B'."""
    text = unicodedata.normalize('NFKC', text).strip()
    found = re.search(r'//|[∥⊥⏥▱□⌖◎—─━∠⌒○◇↗△]', text)
    if found:
        return SAME.get(found.group(0), found.group(0))
    if text.startswith('-') and re.match(r'-\s*0', text):
        return '—'
    return '//' if re.match(r'\D*/', text) else ''


def name(text):
    return NAMES.get(symbol(text), '幾何公差')
