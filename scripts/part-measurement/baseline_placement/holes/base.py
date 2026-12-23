import re
def gd_val(t):
    if re.search(r'Ra|▽|√',t): return None
    m=re.findall(r'0\.\d+',t); return float(m[0]) if m else None
