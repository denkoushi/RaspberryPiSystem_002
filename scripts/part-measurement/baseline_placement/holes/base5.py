import sys,re,collections;import numpy as np
from common import *
from base import jis_m,gd_val
from outer import outer,dims
from gdt_frames import by_rows,rows as gdt_rows
import cv2
import json
import os
J2=os.environ['DRAWING_HOLES_FIXTURES']+'/lines/out-pickH-agree/'
_C={}
def callout_radii(k,s):
    if k not in _C: _C[k]=json.load(open(J2+k+'.json'))
    d=_C[k]; out=[]
    for m in d['dimensions']:
        if m['text_id'] is None: continue
        t=d['text'][m['text_id']]['text'].replace(' ','').replace('\n','')
        hit=(s.startswith('M') and msize(t)==s[1:]) or (s.startswith('φ') and (re.search(r'(^|[^0-9.])'+re.escape(s[1:])+'(キリ|通)',t) or re.match(r'^[2-8]'+re.escape(s[1:])+'(キリ|通)',t) or re.match(r'^\d+[-ー－−‐一][φΦ]'+re.escape(s[1:])+'$',t)))
        if not hit: continue
        for tt in m.get('targets') or []:
            if tt and tt.get('shape')=='circle' and tt.get('id') is not None and tt['id']<len(d['curves']): out.append(d['curves'][tt['id']]['radius'])
    return out
def _num(t):
    import unicodedata; return re.sub(r'(?<=\d)\s+(?=\d)','',unicodedata.normalize('NFKC',t))
def _sym(t):
    m=re.search(r'//|[/⊥□◎⌖⏥—∠⌒○◇↗∥△-]',t); return {'/':'//','∥':'//'}.get(m.group(0),m.group(0)) if m else ''
def _near_ra(x,dj):
    W,H=dj['size']; px,py=x['xRatio']*W,x['yRatio']*H
    return any((t.get('excluded')=='surface_finish' or 'Ra' in t['text']) and np.hypot(*(np.array(t['quad']).mean(0)-[px,py]))<0.02*max(W,H) for t in dj['text'])
def read_holes(k):
    """線の読み取りで見つけた穴 [図ごとに [[中心x,中心y,[半径,…]],…],…](元画像のピクセル)。無い図面は []。"""
    p=os.environ['DRAWING_HOLES_FIXTURES']+f'/lines/read-holes/{k}.json'
    return json.load(open(p)) if os.path.exists(p) else []
def same_r(a,b): return abs(a-b)<=max(1.5,0.06*max(a,b))   # 同じ大きさの円(読み取りの誤差だけ許す)
def by_read_holes(y,V,cv):
    """寸法の両端がどの穴かを、読み取った穴の位置で決める。線の解析で穴に結び付いた端は、その穴のまま変えない。
    両端が同じ図の同じ大きさの穴に1通りに決まるときだけ [(中心x,中心y,[半径,…])]*2 を返す。"""
    (a,c),(e,f)=y['line']; i=0 if abs(e-a)>abs(f-c) else 1; j=1-i; tol=4
    if y['dia'] or re.search(r'[A-H]\d',y['text']): return None
    if any(all(min(abs(p[i]-g[i]-r),abs(p[i]-g[i]+r))<=tol for p in y['line']) for G in V for g in G for r in g[2]): return None   # 両端が1つの円の両側に接する=直径の寸法
    ends=[]
    for p in sorted(y['line'],key=lambda p:p[i]):
        n=[cv[t]['center'] for sh,t,r in y['tg'] if sh=='hole_center' and r and 'center' in cv[t] and abs(cv[t]['center'][i]-p[i])<=max(3,0.15*r)]
        ends.append((p,n[0] if n else None))
    if sum(sh=='hole_center' for sh,_,_ in y['tg'])!=sum(n is not None for _,n in ends): return None   # 結び付いた穴と端の位置が合わない
    P=[]
    for G in V:
        E=[[g for g in G if (np.hypot(g[0]-n[0],g[1]-n[1])<=tol if n else abs(g[i]-p[i])<=tol)] for p,n in ends]
        P+=[(sum(abs(g[j]-p[j]) for g,(p,_) in zip(q,ends)),q) for q in ((u,v) for u in E[0] for v in E[1]) if q[0] is not q[1] and same_r(max(q[0][2]),max(q[1][2]))]
    if not P or any(not same_r(max(q[0][2]),max(r[0][2])) for _,q in P for _,r in P): return None   # 大きさの違う穴の組が残るなら決めない
    return min(P,key=lambda q:q[0])[1]
def read_hole_dia(R,px,grp):
    """読み取った円の半径 R が、縮尺 px(ピクセル/mm)で、注記にあるどの径に合うか。描き方のとおりに見る:
    外の円の0.75〜0.9倍の円が中にある二重丸=ねじ(外がねじ径)、それより開いた二重丸=ザグリ(内がキリ径)、円1つ=キリ・ねじの外・ねじの下穴・ザグリの外のどれか。"""
    R=sorted(R); r0=[b for a in R for b in R if 0.75<=a/b<=0.9]; one=same_r(R[0],R[-1]); O=set()
    for s,L in grp.items():
        d=float(re.match(r'[\d.]+',s[1:]).group(0))/2*px
        if r0: ok=s[0]=='M' and any(same_r(b,d) for b in r0)
        elif not one: ok=s[0]=='φ' and same_r(R[0],d)
        else:
            Z=[float(z)/2*px for _,t,_ in L for z in re.findall(r'[φΦ](\d+(?:\.\d+)?)\s*(?:深)?ザグリ',t)] if s[0]=='φ' else [d*0.85]
            ok=any(same_r(R[0],v) for v in [d]+Z)
        if ok: O.add(s)
    return O
def baseline(k,img):
    w,h,p=DM[k]; D=p['dimensions']; M=[]
    pick=outer(k,img); used=set()
    _rd=any(x['dia'] for x,_,_ in pick)
    for x,n,why in pick:
        v=x['value']; nm='外径' if x['dia'] and n not in('奥行き','外形') else '厚み' if _rd and not x['dia'] and n in('横幅','縦幅') else n   # 丸い部品の直径でない寸法は厚み
        tm=re.search(r'±(\d+(?:\.\d+)?)',x['text'].replace(' ','')); tol=float(tm.group(1)) if tm else jis_m(v)
        M.append(dict(kind='外寸',lab=nm,why=f'{nm} {x["text"].replace(" ","")}: {why}',x=x['x'],y=x['y'],nom=v,lo=v-tol,hi=v+tol)); used.add(id(x))
    LD,_,_=dims(k,img); outv={x['value'] for x,_,_ in pick}
    grp={}; usedp=set()
    from strike import fixes
    _=callout_radii(k,'M0'); dj=_C[k]
    FX=fixes(k,img,D,dj['text'],*dj['size'])
    def tx(x):
        t=x['text'].replace(' ','').replace('\n','')
        return FX.get(id(x),t) if id(x) in FX else t
    for x in D:
        t=tx(x)
        if t is None: continue
        if x['kind']=='thread' and msize(t): s='M'+msize(t); kind='ネジ'
        elif x['kind']=='hole' and re.search(r'(\d+(?:\.\d+)?)(キリ|通)',t): s='φ'+re.search(r'(\d+(?:\.\d+)?)(キリ|通)',t).group(1); kind='キリ'
        else: continue
        grp.setdefault(s,[]).append((x,t,kind))
    zs=set()
    for x in D:
        t=tx(x)
        if t is None: continue
        zm=re.search(r'(?:ザ|座)グリ深[サさ]?(\d+(?:\.\d+)?)',t)
        if x['kind']=='hole' and zm and zm.group(1) not in zs:
            zs.add(zm.group(1)); d=float(zm.group(1))
            M.append(dict(kind='深さ',lab='ザグリ深さ',why=f'ザグリ深さ{d:g}(同じ深さは1つ)',x=x['xRatio'],y=x['yRatio'],nom=d,lo=d-jis_m(d),hi=d+jis_m(d)))
    # はめあい穴(φ8H7 のように穴の公差記号が付いた径)。径と記号の組ごとに1つ。深さが同じ行にあれば深さも1つ
    _=callout_radii(k,'M0'); dj=_C[k]; Wj,Hj=dj['size']
    _z=str.maketrans('０１２３４５６７８９','0123456789')
    def _c(u): return sum(p[0] for p in u['quad'])/4/Wj, sum(p[1] for p in u['quad'])/4/Hj
    FT={}
    for u in dj['text']:
        t=u['text'].replace(' ','').translate(_z)
        fm=re.match(r'^[φΦ]?(\d+(?:\.\d+)?)([A-H]\d{1,2})',t)
        if not fm: continue
        FT.setdefault((fm.group(1),fm.group(2)),[]).append((u,t))
    for key in [q for q in FT if any(q!=r and q[1]==r[1] and r[0].endswith(q[0]) for r in FT)]: del FT[key]   # 「95F7」の一部だけ読んだ「5F7」は除く
    for (dv,fc),L in FT.items():
        u,t=max(L,key=lambda a:len(a[1])); cx,cy=_c(u); d=float(dv)
        lo=hi=None   # 許容差が読めなければ空のままにして、人が入れる
        for v in [t]+[w['text'].replace(' ','') for w in dj['text'] if w is not u and abs(_c(w)[1]-cy)<0.012 and 0<_c(w)[0]-cx<0.08]:
            mm=[float('0.'+q) for q in re.findall(r'\+0?[.:,](\d{2,3})',v)]
            if mm and fc[0]=='H': lo,hi=d,d+mm[0]; break   # 下の許容差が0なのは H だけ
            if len(mm)>1: lo,hi=d+min(mm),d+max(mm); break
        M.append(dict(kind='はめあい',lab='はめあい径',why=f'はめあい径 φ{dv}{fc}' + (f' +{hi-d:.3f}' if hi is not None else ''),x=cx,y=cy,nom=d,lo=lo,hi=hi))
        dep=None
        dm=re.search(r'深[サさ]?(\d+(?:\.\d+)?)',t)
        if dm: dep=(float(dm.group(1)),cx,cy)
        else:
            for w in dj['text']:
                wx,wy=_c(w); dm=re.match(r'^深[サさ]?(\d+(?:\.\d+)?)$',w['text'].replace(' ',''))
                if dm and abs(wy-cy)<0.012 and 0<wx-cx<0.12: dep=(float(dm.group(1)),wx,wy); break
        if dep:
            M[-1]['pref']='L'
            M.append(dict(kind='深さ',pref='R',lab=f'はめあい穴深さ φ{dv}',why=f'φ{dv}{fc} 深さ{dep[0]:g}',x=dep[1],y=dep[2],nom=dep[0],lo=dep[0],hi=dep[0]+jis_m(dep[0])))
    PCD={}
    _=callout_radii(k,'M0'); dj=_C[k]; Wj,Hj=dj['size']
    # 引出線と結び付いていない「4-9キリ通シ…」の注記も穴として読む(線との結び付きは OCR の都合で抜けることがある)
    _tid=[m['text_id'] for m in dj['dimensions'] if m['text_id'] is not None]
    _tid+=[i for i,u in enumerate(dj['text']) if i not in _tid and re.match(r'^\d+[-ー－−‐一]?[φΦ]?\d+(?:\.\d+)?(キリ|通)',u['text'].replace(' ',''))]
    CNT={}
    _fb=set(_tid[len([m for m in dj['dimensions'] if m['text_id'] is not None]):])
    for _i in dict.fromkeys(_tid):
        tq=dj['text'][_i]; t=tq['text'].replace(' ','').replace('\n','')
        hm=re.search(r'^(?:\d+[-ー－−‐一])?[φΦ]?(\d+(?:\.\d+)?)(キリ|通)',t) or re.search(r'^\d+[-ー－−‐一][φΦ](\d+(?:\.\d+)?)$',t)   # 「2-φ9」だけの書き方も穴
        if not hm: continue
        # 「2-9キリ」の - が読み落とされて「29キリ」になったもの: 同じ図の別の引出しに「2-9キリ」があれば 9 と読む
        if not re.match(r'^\d+[-ー－−‐一]|^[φΦ]',t):
            for t2 in (u['text'].replace(' ','').replace('\n','') for u in dj['text']):
                cm=re.match(r'^(\d+)[-ー－−‐一][φΦ]?(\d+(?:\.\d+)?)(キリ|通)',t2)
                if cm and cm.group(1)+cm.group(2)==hm.group(1): hm=re.match(r'^()(.*)',''); hm=type('H',(),{'group':lambda self,i,_v=cm.group(2):_v})(); t=t2; break
            else:
                # 別の引出しが無いとき: φ も - も無い 21 以上の値は、頭の1桁(2〜8)を個数とみなす(通し穴でよく使う径は除く)
                bm=re.match(r'^([2-8])(\d+)(キリ|通)',t)
                if bm and float(hm.group(1))>=21 and float(hm.group(1)) not in (22,26,33,39) and float(bm.group(2))>=3:
                    hm=type('H',(),{'group':lambda self,i,_v=bm.group(2):_v})()
                    CNT.setdefault('φ'+bm.group(2),int(bm.group(1)))
        x=dict(text=t,xRatio=sum(p[0] for p in tq['quad'])/4/Wj,yRatio=sum(p[1] for p in tq['quad'])/4/Hj)
        zm=re.search(r'(?:キリ|通)[^深]*?[φΦ]?\d+(?:\.\d+)?(?:(?:ザ|座)グリ)?深[サさ]?(\d+(?:\.\d+)?)',t)
        _dup=_i in _fb and any(m0['lab']=='ザグリ深さ' and abs(m0['x']-x['xRatio'])<0.04 and abs(m0['y']-x['yRatio'])<0.02 for m0 in M)   # 同じ注記の深さが別の読みで出ている
        if zm and zm.group(1) not in zs and not _dup:
            zs.add(zm.group(1)); d=float(zm.group(1))
            M.append(dict(kind='深さ',lab='ザグリ深さ',why=f'ザグリ深さ{d:g}(同じ深さは1つ)',x=x['xRatio'],y=x['yRatio'],nom=d,lo=d-jis_m(d),hi=d+jis_m(d)))
        _nm=re.match(r'^(\d+)[-ー－−‐一]',t)
        if _nm: CNT.setdefault('φ'+hm.group(1),int(_nm.group(1)))
        if ('φ'+hm.group(1)) in grp: continue
        grp['φ'+hm.group(1)]=[(x,t,'キリ')]
    def _struck(t):
        from strike import gray as _g
        from compat import binary_dilation as _bd
        if '_SB' not in globals() or _SB[0]!=k: globals()['_SB']=(k,_bd(_g(img),iterations=1))
        B=_SB[1]; h,w=B.shape; q=np.array(t['quad'],float)*[w/dj['size'][0],h/dj['size'][1]]; best=0
        for off in np.linspace(-0.35,0.35,15):
            a=(q[0]+q[3])/2+(q[3]-q[0])*off; b=(q[1]+q[2])/2+(q[2]-q[1])*off
            xs=np.linspace(a[0],b[0],200).astype(int); ys=np.linspace(a[1],b[1],200).astype(int); ok=(xs>=0)&(xs<w)&(ys>=0)&(ys<h)
            if ok.any(): best=max(best,B[ys[ok],xs[ok]].mean())
        return best>0.8   # 文字の中を端から端まで墨が通る=取り消し線
    _pt=[(t['text'],sum(p[0] for p in t['quad'])/4/Wj,sum(p[1] for p in t['quad'])/4/Hj) for t in dj['text']]
    _n0=len(_pt); _late=[]
    _pv=lambda t:(lambda m:m and m.group(1))(re.search(r'PCD[^0-9]*(\d+(?:\.\d+)?)',t.replace(' ','').replace('\n','')))
    _pt+=[(d['text'],d['xRatio'],d['yRatio']) for d in DM[k][2]['dimensions'] if 'PCD' in str(d.get('text')) and not any(_pv(t)==_pv(d['text']) or 'PCD' in t and abs(x-d['xRatio'])<0.03 and abs(y-d['yRatio'])<0.03 for t,x,y in _pt)]   # 別の読みにだけ出た PCD(同じ値は1回)
    _dn=lambda s:float(re.match(r'[\d.]+',s[1:]).group(0))
    for _j,(tt,tx,ty) in enumerate(_pt):
        pm=re.search(r'PCD[^0-9]*(\d+(?:\.\d+)?)',tt.replace(' ','').replace('\n',''))
        if not pm: continue
        if _j<_n0 and _struck(dj['text'][_j]): continue   # 取り消し線が通った PCD は使わない(同じ値の別の読みも足さない)
        y=dict(x=tx,y=ty)
        c=[(s,x) for s,L in grp.items() for x,t,_ in L if s not in PCD and float(pm.group(1))>2*_dn(s)]   # 穴の径の2倍より小さい PCD は読み切れていない値
        if _j>=_n0: _late.append((float(pm.group(1)),y)); continue   # 別の読みにだけ出た PCD は、間隔が決まった後で付ける
        if not c: continue
        s,x=min(c,key=lambda c:(c[1]['xRatio']-y['x'])**2+(c[1]['yRatio']-y['y'])**2)
        PCD[s]=(float(pm.group(1)),y)
    RR={s:callout_radii(k,s) for s in grp if s not in PCD}; PA={}
    med=np.median([y['value']/max(abs(y['line'][1][0]-y['line'][0][0]),abs(y['line'][1][1]-y['line'][0][1]),1) for y in LD]) if LD else 1
    # 寸法のどちらの端も穴の中心に結び付いていないとき(補助線が穴の中心線を兼ねる「6-48-6」など): 両端の位置が、それぞれ別の円の中心と補助線の向きにそろえば、その穴の中心の間の寸法とみなす
    _cv=[(i,c) for i,c in enumerate(dj['curves']) if 'center' in c and c.get('radius')]
    for y in LD:
        if y['ref'] or y['ang'] or any(sh=='hole_center' for sh,_,_ in y['tg']): continue   # 片端でも穴に結び付いている寸法は線の解析のまま
        (a,c),(e,f)=y['line']; Hd=abs(e-a)>abs(f-c); L=max(abs(e-a),abs(f-c)); T=[]
        for p in y['line']:
            C=[(abs(cc['center'][1-Hd]-p[1-Hd]),i,cc['radius']) for i,cc in _cv if abs(cc['center'][Hd]-p[Hd])<L]
            C=[q for q in C if q[0]<max(3,0.15*q[2])]
            if C: q=min(C); T.append(('hole_center',q[1],q[2]))
        if len(T)==2 and T[0][1]!=T[1][1] and abs(T[0][2]-T[1][2])<=0.1*max(T[0][2],T[1][2]): y['tg']=T   # 両端が同じ大きさの穴のときだけ
    # それでも両端がそろわない寸法は、線の読み取りで見つけた穴の位置で決める
    rh=read_holes(k); rd={}
    for y in LD if rh else []:
        if y['ref'] or y['ang'] or sum(sh=='hole_center' for sh,_,_ in y['tg'])>=2: continue
        q=by_read_holes(y,rh,dj['curves'])
        if q: rd[id(y)]=q; y['tg']=[('hole_center',n,max(g[2])) for n,g in enumerate(q)]
    for y in LD:
        if y['ref'] or y['ang'] or len(y['tg'])!=2 or not all(sh=='hole_center' and r for sh,_,r in y['tg']): continue
        px=max(abs(y['line'][1][0]-y['line'][0][0]),abs(y['line'][1][1]-y['line'][0][1]),1)
        if not 0.6<y['value']/px/med<1.6: continue
        rq=rd.get(id(y)); cv=[dict(center=g[:2]) for g in rq] if rq else dj['curves']   # 読み取った穴は、線の解析の円と混ぜない
        def conc(i):
            if rq: return rq[i][2]
            c0=cv[i]['center']; return [c['radius'] for c in cv if 'center' in c and abs(c['center'][0]-c0[0])<4 and abs(c['center'][1]-c0[1])<4]
        S1,S2=[conc(i) for _,i,_ in y['tg']]
        com=[(a,b) for a in S1 for b in S2 if (same_r(a,b) if rq else abs(a-b)/max(a,b)<=0.2)]
        if not com: continue
        def pickb(est):
            b=None
            for s,R in RR.items():
                if est==bool(R): continue
                if est:
                    dn=float(s[1:]) if s[0]=='φ' else float(s[1:].split('x')[0].split('×')[0])
                    R=[dn/2*px/y['value']]
                for q in R:
                    e=min(max(abs(a-q),abs(b2-q))/q for a,b2 in com)
                    if (b is None or e<b[0]): b=(e,s)
            return b
        if rq:   # 読み取った穴は、両端に共通する径が1つに決まるときだけ
            o=read_hole_dia(S1,px/y['value'],grp)&read_hole_dia(S2,px/y['value'],grp); best=(0,*o) if len(o)==1 else None; b2=None
        else: best=pickb(False); b2=pickb(True)
        if best is None or best[0]>0.25:
            if b2 and b2[0]<=0.1: best=b2
            elif best and best[0]>0.3 and len(S1)==len(S2)==1: best=None   # 円1つだけの穴が、引出線で測った径とも縮尺とも3割以上ずれるなら、どの径のピッチともしない
        elif b2 and best[0]>0.15 and b2[0]<0.05 and b2[1]!=best[1]: best=b2   # 引出線で測った径に合っていれば(1.5割以内)、縮尺の見積もりより優先
        if best and b2 and b2[1]!=best[1] and b2[0]<0.05 and len(S1)==len(S2)==1:   # 円1つだけの穴で、縮尺から見ると選んだ径より別の径にぴったり合い、選んだ径とは3割以上ずれる
            _e=lambda s:(float(s[1:]) if s[0]=='φ' else float(s[1:].split('x')[0].split('×')[0]))/2*px/y['value']
            if min(abs(r-_e(best[1]))/_e(best[1]) for _,_,r in y['tg'])>0.3: best=b2   # 引出線が穴に届いていない径のほうが、縮尺から見積もった半径にずっとよく合うときはそちら
        if best and b2 and b2[1]!=best[1] and b2[0]<0.05 and not len(S1)==len(S2)==1:   # 円が重なる穴で、縮尺から見ると別の径にぴったり合い、選んだ径とは3割以上ずれるときは、どちらとも決めない
            _e2=(float(best[1][1:]) if best[1][0]=='φ' else float(best[1][1:].split('x')[0].split('×')[0]))/2*px/y['value']
            if min(max(abs(a-_e2),abs(c-_e2))/_e2 for a,c in com)>0.3: best=None
        if best and not any('ザグリ' in t for _,t,_ in grp[best[1]]):   # 両端とも、ザグリ穴の注記と同じ内外の円の比(ザグリ径/キリ径)の二重丸なら、ザグリの無い径のピッチにしない
            _rc=[(g0,float(m.group(2))/float(m.group(1)),float(m.group(1))/2*px/y['value']) for g0,L in grp.items() for _,t,_ in L for m in [re.search(r'(\d+(?:\.\d+)?)キリ.*?[φΦ](\d+(?:\.\d+)?)ザグリ',t)] if m]
            _q=RR.get(best[1]) or [(float(best[1][1:]) if best[1][0]=='φ' else float(best[1][1:].split('x')[0].split('×')[0]))/2*px/y['value']]
            _a,_b=min(com,key=lambda p:min(max(abs(p[0]-q),abs(p[1]-q)) for q in _q))   # 選んだ径に合った円の組
            _cb=lambda S,r0,rc,e:any(abs(c-rc*e)/(rc*e)<0.2 and abs(c/r-rc)/rc<0.15 and min(abs(c-q)/q for q in _q)>0.1 for c in S for r in S if r<c)   # 外の円がザグリ径の大きさ(縮尺から)で、内の円との比がザグリ径/キリ径。内の円が選んだ径にぴったりなら除く
            _hit={g0 for g0,rc,e in _rc if _cb(S1,_a,rc,e) and _cb(S2,_b,rc,e)}
            if _hit: best=(0,_hit.pop()) if len(_hit)==1 else None   # そのザグリ穴の径のピッチに付け替える(候補が2つ以上なら決めない)
            elif any(_cb(S1,_a,rc,e) for g0,rc,e in _rc) and any(_cb(S2,_b,rc,e) for g0,rc,e in _rc): best=None   # 両端がそれぞれ別のザグリ穴なら、ザグリの無い径のピッチにしない
        if best and len(S1)==len(S2)==1:   # 円1つだけの穴で、縮尺から見積もった選んだ径の半径と3割以上ずれる穴の間隔は、その径のピッチとしない
            _e1=(float(best[1][1:]) if best[1][0]=='φ' else float(best[1][1:].split('x')[0].split('×')[0]))/2*px/y['value']
            if b2 and b2[1]!=best[1] and b2[0]<0.1 and min(abs(r-_e1)/_e1 for _,_,r in y['tg'])>0.3: best=None   # 別の径なら縮尺に合うときだけ
        if best:   # 寸法の端から穴の中心まで、補助線(または中心線)の墨がどれだけ途切れるか
            from strike import gray as _g
            B=_g(img); h,w=B.shape; sx,sy=w/dj['size'][0],h/dj['size'][1]; gmax=0
            V=abs(y['line'][1][1]-y['line'][0][1])>abs(y['line'][1][0]-y['line'][0][0])
            for _,i,_ in y['tg']:
                c0=cv[i]['center']; e=min(y['line'],key=lambda p:abs(p[1]-c0[1]) if V else abs(p[0]-c0[0]))
                if V:
                    a0,a1=sorted((int(e[0]*sx),int(c0[0]*sx))); yc=int((e[1]+c0[1])/2*sy); row=B[max(yc-4,0):yc+5,max(a0,0):a1].any(0)
                else:
                    a0,a1=sorted((int(e[1]*sy),int(c0[1]*sy))); xc=int((e[0]+c0[0])/2*sx); row=B[max(a0,0):a1,max(xc-4,0):xc+5].any(1)
                g=0;m=0
                for v in row: g=0 if v else g+1; m=max(m,g)
                gmax=max(gmax,m/max(sx,sy))
            if gmax>150: best=None   # 補助線が穴まで届いていない(面の段差などの寸法で、穴は先の別の物)
        if __import__('os').environ.get('PDBG')==k: print('DBG',y['value'],'H' if abs(y['line'][1][0]-y['line'][0][0])>abs(y['line'][1][1]-y['line'][0][1]) else 'V',best,b2,[round(v,1) for v in S1],[round(v,1) for v in S2],{s:[round(r,1) for r in (RR.get(s) or [])] for s in grp},'est',{s:round((float(s[1:]) if s[0]=='φ' else float(s[1:].split('x')[0].split('×')[0]))/2*px/y['value'],1) for s in grp})
        if best: PA.setdefault(best[1],[]).append(y)
    # 寸法線が読めず、ピッチが数字だけ残っているとき: 個数 n の穴に、同じ値の寸法がちょうど n-1 個一列に並んでいれば、それがピッチ
    _dm=[d for d in DM[k][2]['dimensions'] if d.get('kind')=='len' and d.get('nominal')]
    _open=[CNT.get(s) for s in grp if s not in PA and s not in PCD]
    for s0 in grp:
        n=CNT.get(s0)
        if s0 in PA or s0 in PCD or not n or n<3: continue
        hit=[]
        for v in sorted({d['nominal'] for d in _dm}):
            same=[d for d in _dm if d['nominal']==v]
            for o,a,b in (('H','yRatio','xRatio'),('V','xRatio','yRatio')):
                row=[d for d in same if abs(d[a]-same[0][a])<0.006]
                if len(row)==len(same)==n-1: hit.append((v,o,row))
        if len(hit)==1 and _open.count(n)==1:   # 同じ個数の穴がほかにもあれば、どちらの間隔か決められない
            v,o,row=hit[0]; d=row[0]
            PA[s0]=[dict(why=f'{n}個の穴に対し、同じ寸法が{n-1}個並ぶ',o=o,value=float(v),text=str(d.get('text') or v),x=d['xRatio'],y=d['yRatio'])]
    _pa0={s for s,L in PA.items() if any(id(y) not in rd for y in L)}   # 読み取った穴だけで決まった間隔は数えない(同じ径でも、円周上の組と縦横に並ぶ組が別にあることがある)
    for v,y in _late:   # まだ間隔も PCD も無い穴のうち、PCD の文字に一番近い注記の穴(「等配」と書いたものを先に)
        c=[(s,x) for s,L in grp.items() for x,t,_ in L if s not in PCD and s not in _pa0 and v>2*_dn(s) and (x['xRatio']-y['x'])**2+(x['yRatio']-y['y'])**2<0.25**2]
        c=[q for q in c if '等配' in q[1]['text']] or c
        if c: s,x=min(c,key=lambda c:(c[1]['xRatio']-y['x'])**2+(c[1]['yRatio']-y['y'])**2); PCD[s]=(v,y)
    for s,L in grp.items():
        seen=set()
        for x,t,kind in L:
            dm=re.search(r'深[サさ]?(\d+(?:\.\d+)?)',t)
            if kind=='ネジ' and dm and '通' not in t and dm.group(1) not in seen:
                seen.add(dm.group(1)); d=float(dm.group(1))
                M.append(dict(kind='深さ',lab=f'ネジ穴深さ {s}',why=f'{s} 深さ{d:g}(同じ径・深さは1つ)',x=x['xRatio'],y=x['yRatio'],nom=d,lo=d,hi=d+3))
        x,t,kind=L[0]
        for o,on in (('H','横'),('V','縦')):
            g=[y for y in PA.get(s,[]) if y['o']==o]
            if not g: continue
            y=max(g,key=lambda y:y['value'])
            v=y['value']; M.append(dict(kind='ピッチ',lab=f'{kind}穴ピッチ {s}',why=f'{s} の{on}ピッチ {_num(y["text"])}({y.get("why","両端がこの径の穴の中心")})',x=y['x'],y=y['y'],nom=v,lo=v-jis_m(v),hi=v+jis_m(v)))
        if s in PCD:
            v,y=PCD[s]; M.append(dict(kind='ピッチ',lab=f'{kind}穴ピッチ {s}',why=f'{s} の円周上の位置 PCD{v:g}',x=y['x'],y=y['y'],nom=v,lo=v-jis_m(v),hi=v+jis_m(v)))
    gs=[]; GM=[]
    for x in D:
        if x['kind']!='gdt': continue
        v=gd_val(x['text'])
        if v is None or v>=1: continue
        if re.search(r'[a-z]0\.\d|\d\s*s\s*R',x['text']): continue
        if not any(abs(_c(u)[0]-x['xRatio'])<0.03 and abs(_c(u)[1]-x['yRatio'])<0.03 for u in dj['text']): continue   # 手元の読み取りでその辺りに文字が1つも無い値は読み違い(何も書かれていない所に数字を作った)
        if re.search(r'累積|±',x['text']): continue   # 寸法の許容差(つなぎ寸法の累積誤差など)は幾何公差ではない
        if not re.search(r'[/⊥□◎⌖⏥—∠⌒○◇↗|φ∥△-]',x['text']) and _near_ra(x,dj): continue   # 記号の無い数字が粗さ記号(Ra)のそばにあるときは粗さの読み違い   # t0.2(板厚などの誤読)、0.1sR(粗さ)は幾何公差ではない
        dup=[i for i,g in enumerate(gs) if not (abs(x['xRatio']-g['xRatio'])<0.008 and abs(x['yRatio']-g['yRatio'])>0.007) and abs(x['xRatio']-g['xRatio'])<0.03 and abs(x['yRatio']-g['yRatio'])<0.03 and (_sym(g['text'])==_sym(x['text']) or not _sym(g['text']) or not _sym(x['text'])) and (gd_val(g['text'])==v or abs(x['xRatio']-g['xRatio'])<0.012 and abs(x['yRatio']-g['yRatio'])<0.012)]
        if dup:
            i=dup[0]; nd=lambda t:len(re.sub(r'\D','',re.search(r'\d[\d.]*',t).group(0)))
            if nd(x['text'])>nd(gs[i]['text']):   # 読み直しのほうが桁が多ければ差し替える
                gs[i]=x; m=GM[i]; m.update(why=f'幾何公差 {x["text"]}',x=x['xRatio'],y=x['yRatio'],hi=v)
            continue   # 同じ枠の読み直し(同じ値か、ほぼ同じ位置)だけまとめる
        gs.append(x); GM.append(dict(kind='幾何公差',lab='幾何公差',why=f'幾何公差 {x["text"]}',x=x['xRatio'],y=x['yRatio'],nom=0,lo=0,hi=v))
    # 公差枠の各行(OCR が tolerance_frame と分類した文字)を正とする。枠の行ごとに1つ
    FR=[]
    for t in dj['text']:
        if t.get('excluded')!='tolerance_frame': continue
        v=gd_val(t['text'])
        if v is None or v>=1: continue
        q=np.array(t['quad']).mean(0); FR.append(dict(t=t['text'],x=q[0]/Wj,y=q[1]/Hj,v=v))
    if FR:
        rows={}
        for m in GM:
            c=[i for i,f in enumerate(FR) if abs(f['x']-m['x'])<0.03 and abs(f['y']-m['y'])<0.005]
            if c: rows.setdefault(min(c,key=lambda i:abs(FR[i]['y']-m['y'])),[]).append(m)
            else: rows.setdefault(('free',id(m)),[]).append(m)
        # 位置が少しずれて読まれた枠: 同じ値で、まだ誰も付いていない近くの行に付ける
        for key in [k for k in rows if isinstance(k,tuple)]:
            m=rows[key][0]
            if any(abs(q[0]/Wj-m['x'])<0.03 and abs(q[1]/Hj-m['y'])<0.006 for q in (np.array(t['quad']).mean(0) for t in dj['text'])): continue   # その位置に文字があれば別の行
            c=[i for i,f in enumerate(FR) if i not in rows and abs(f['x']-m['x'])<0.03 and abs(f['y']-m['y'])<0.03 and f['v']==m['hi']]
            if c: rows[min(c,key=lambda i:abs(FR[i]['y']-m['y']))]=rows.pop(key)
        NG=[]
        for key,ms in rows.items():
            m=min(ms,key=lambda m:abs(FR[key]['y']-m['y'])) if not isinstance(key,tuple) else ms[0]
            if not isinstance(key,tuple):
                f=FR[key]; m.update(x=f['x'],y=f['y'],hi=f['v'],why=f'幾何公差 {_sym(m["why"][5:]) or ""}{f["v"]:g}')
            NG.append(m)
        for i,f in enumerate(FR):
            if i in rows: continue
            if any(abs(f['x']-m['x'])<0.03 and abs(f['y']-m['y'])<0.007 for m in NG): continue
            NG.append(dict(kind='幾何公差',lab='幾何公差',why=f'幾何公差 {f["v"]:g}',x=f['x'],y=f['y'],nom=0,lo=0,hi=f['v']))
        GM=NG
    M+=by_rows(GM,gdt_rows(cv2.imread(img,0),dj,D),dj,_sym)   # 枠の罫線から行を数え、1行に1つにする
    return [],[],M
