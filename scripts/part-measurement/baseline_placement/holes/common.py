import json,collections,re,os
D=json.load(open(os.environ['DRAWING_HOLES_FIXTURES']+'/holes/data.json'))
sp=open(os.environ['DRAWING_HOLES_FIXTURES']+'/lines/split.txt').read()
DEV=sp.split('dev:')[1].split('\n')[0].split(); TEST=sp.split('test:')[1].split('\n')[0].split()
PIT={'ネジ穴ピッチ','ピッチ','キリ穴ピッチ','ザグリ穴ピッチ','穴ピッチ'}
OUT={'全幅','全長','厚み','高さ','幅'}
GD={'平行度','直角度','平面度','位置度','同心度','真直度'}
DEP={'ネジ穴深さ','キリ穴深さ'}
def typ(l): return 'PIT' if l in PIT else 'OUT' if l in OUT else 'GD' if l in GD else 'DEP' if l in DEP else 'HOLE' if l in('穴径','外径','内径') else 'OTH'
DM={vid[:8]:(int(w),int(h),p) for vid,ver,st,w,h,p in D['dm']}
def msize(t):
    m=re.search(r'M\s*(\d+(?:\.\d+)?)',t or ''); return m and m.group(1)
