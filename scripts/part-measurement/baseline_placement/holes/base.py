import sys,re,json,collections
sys.path.insert(0,'.')
from common import *
from views import find_views
def inside(x,y,b,m=0.0): return b[0]-m<=x<=b[2]+m and b[1]-m<=y<=b[3]+m
def jis_m(v):
    for lim,t in [(6,.1),(30,.2),(120,.3),(400,.5),(1000,.8),(2000,1.2),(4000,2)]:
        if v<=lim: return t
    return 2
def gd_val(t):
    if re.search(r'Ra|▽|√',t): return None
    m=re.findall(r'0\.\d+',t); return float(m[0]) if m else None
def baseline(k,img):
    w,h,p=DM[k]; D=p['dimensions']
    V=find_views(img)
    # 図として使うのは、寸法が3つ以上入っている範囲だけ
    def vid(x): 
        c=[i for i,b in enumerate(V) if inside(x['xRatio'],x['yRatio'],b)]
        return min(c,key=lambda i:(V[i][2]-V[i][0])*(V[i][3]-V[i][1])) if c else None
    cnt=collections.Counter(vid(x) for x in D if x['kind'] in('len','ref'))
    views=[i for i in range(len(V)) if cnt[i]>=3]
    M=[]
    # 1) 外寸: 各図の上下にある寸法の最大=横、左右にある寸法の最大=縦。値をまとめて大きい順に3つ
    ext=[]
    for i in views:
        b=V[i]; cx=(b[0]+b[2])/2; cy=(b[1]+b[3])/2
        L=[x for x in D if x['kind'] in('len',) and x['nominal'] and vid(x)==i and not re.search(r'[×xX]',x['text'])]
        hor=[x for x in L if abs(x['yRatio']-cy)/(b[3]-b[1]) > abs(x['xRatio']-cx)/(b[2]-b[0])]
        ver=[x for x in L if x not in hor]
        for grp in (hor,ver):
            if grp: ext.append(max(grp,key=lambda x:x['nominal']))
    ph=[x for x in D if x['kind']=='hole' and re.match(r'^φ\d',x['text']) and 'キリ' not in x['text']]
    seen=[]
    for x in sorted(ext,key=lambda x:-x['nominal']):
        if any(abs(x['nominal']-s['nominal'])<1e-6 for s in seen): continue
        seen.append(x)
    names=['全長','全幅','高さ']
    for n,x in zip(names,seen[:3]):
        v=x['nominal']; M.append(dict(kind='外寸',lab=n,why=f'{n}: 図の外側で一番大きい寸法 {v:g}',x=x['xRatio'],y=x['yRatio'],nom=v,lo=v-jis_m(v),hi=v+jis_m(v)))
    # 2) ねじ: 図ごと・呼びごとに 深さ1 + ピッチ2(横・縦)
    grp={}
    for x in D:
        if x['kind']!='thread': continue
        t=x['text'].replace(' ','')
        s=msize(t)
        if not s: continue
        dm=re.search(r'深[サさ]?(\d+(?:\.\d+)?)',t)
        through='通' in t
        key=(vid(x),s)
        if key in grp: continue
        grp[key]=(x,dm and float(dm.group(1)),through)
    for (vi,s),(x,dep,th) in grp.items():
        if not th and dep:
            M.append(dict(kind='深さ',lab=f'ネジ穴深さ M{s}',why=f'図{vi} の M{s} の深さ {dep:g}',x=x['xRatio'],y=x['yRatio'],nom=dep,lo=dep,hi=dep+3))
        for o in ('横','縦'):
            M.append(dict(kind='ピッチ',lab=f'ネジ穴ピッチ M{s}',why=f'図{vi} の M{s} の{o}ピッチ',x=x['xRatio'],y=x['yRatio'],o=o,vi=vi))
    # 3) 幾何公差: 枠ごとに1つ(同じ文字が近くにあれば1つ)
    gs=[]
    for x in D:
        if x['kind']!='gdt': continue
        v=gd_val(x['text'])
        if v is None: continue
        if any(abs(x['xRatio']-g['xRatio'])<0.03 and abs(x['yRatio']-g['yRatio'])<0.03 for g in gs): continue
        gs.append(x); M.append(dict(kind='幾何公差',lab='幾何公差',why=f'幾何公差 {x["text"]}',x=x['xRatio'],y=x['yRatio'],nom=0,lo=0,hi=v))
    return V,views,M
