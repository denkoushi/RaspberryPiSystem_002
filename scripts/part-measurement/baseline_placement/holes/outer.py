import sys,json,re
import numpy as np
from views import find_views
import os
J=os.environ['DRAWING_HOLES_FIXTURES']+'/lines/out-pickH-agree/'
def dims(k,img):
    d=json.load(open(J+k+'.json')); W,H=d['size']; T=d['text']
    V=[(b[0]*W,b[1]*H,b[2]*W,b[3]*H) for b in find_views(img)]
    out=[]
    if not V: return out,V,(W,H)   # 図の領域が見つからない
    for m in d['dimensions']:
        l=m.get('dimension_line'); v=m.get('value')
        if not l or not v or m['text_id'] is None: continue
        t=T[m['text_id']]['text']
        if re.search(r'[°:×]|^[（(]|PCD|R',t) or m.get('kind') not in ('linear','diameter',None): pass
        (a,c),(e,f)=l; o='H' if abs(e-a)>abs(f-c) else 'V'
        mx,my=(a+e)/2,(c+f)/2
        def dist(b): return np.hypot(max(b[0]-mx,0,mx-b[2]),max(b[1]-my,0,my-b[3]))
        vi=min(range(len(V)),key=lambda i:(round(dist(V[i]),1),(V[i][2]-V[i][0])*(V[i][3]-V[i][1])))
        if dist(V[vi])>0.05*max(W,H): continue
        q=np.array(T[m['text_id']]['quad']); tx,ty=q.mean(0)
        out.append(dict(view=vi,o=o,value=float(v),text=t,kind=m.get('kind'),dia=bool(re.match(r'^[ΦφØ]',t)),ref=bool(re.match(r'^[（(]',t)),ang='°' in t,x=tx/W,y=ty/H,line=l,tg=[(t['shape'],t['id'],d['curves'][t['id']]['radius'] if t['shape'] in('hole_center','circle') and t['id']<len(d['curves']) else None) for t in (m.get('targets') or []) if t and t.get('id') is not None]))
    return out,V,(W,H)
def loose(k,img,V):
    if not V: return []
    d=json.load(open(J+k+'.json')); W,H=d['size']; T=d['text']
    used={m['text_id'] for m in d['dimensions'] if m['text_id'] is not None and m.get('dimension_line')}
    out=[]
    for i,t in enumerate(T):
        if i in used or t.get('excluded') not in (None,False,'note_text'): continue
        s=t['text'].replace(' ','')
        m=re.match(r'^([↑△▲Δ]?)([※*＊]?)(\d+(?:\.\d+)?)((?:[=＝].*)|(?:[±+\-].*))?$',s)
        if not m: continue
        strong=bool(m.group(2)) or bool(m.group(4) and m.group(4)[0] in '±+-')
        q=np.array(t['quad']); dx,dy=np.ptp(q[:,0]),np.ptp(q[:,1]); tx,ty=q.mean(0)
        def dist(b): return np.hypot(max(b[0]-tx,0,tx-b[2]),max(b[1]-ty,0,ty-b[3]))
        vi=min(range(len(V)),key=lambda i:dist(V[i]))
        if dist(V[vi])>0.05*max(W,H): continue
        out.append(dict(view=vi,o='V' if dy>dx else 'H',value=float(m.group(3)),text=t['text'],x=tx/W,y=ty/H,dia=False,loose=True,strong=strong))
    return out
def unlined(k):
    """寸法線と結び付いていない記載の値。([「t2.3」のような板厚], [寸法マップの長さと、3桁以上の数字だけの文字])"""
    from common import DM
    d=json.load(open(J+k+'.json')); W,H=d['size']; T=[]; N=[]
    def add(L,v,t,x,y): L.append(dict(o='',value=float(v),text=t,x=x,y=y,dia=False,loose=True))
    for t in d['text']:
        s=t['text'].replace(' ',''); q=np.array(t['quad']).mean(0); m=re.match(r'^[tTｔ][=＝]?(\d+(?:\.\d+)?)$',s)
        if m: add(T,m.group(1),t['text'],q[0]/W,q[1]/H)
        elif re.fullmatch(r'\d+(\.\d+)?',s) and len(s.replace('.','').lstrip('0'))>=3: add(N,s,t['text'],q[0]/W,q[1]/H)
    for y in DM[k][2]['dimensions'] if k in DM else []:
        if y.get('kind')=='len' and y.get('nominal'): add(N,y['nominal'],y['text'],y['xRatio'],y['yRatio'])
    return T,N
def boxes(k):
    """線の読み取りで閉じた図の外形の範囲 [[x0,y0,x1,y1],…](元画像のピクセル)。無い図面は []。"""
    p=os.environ['DRAWING_HOLES_FIXTURES']+f'/lines/outline/{k}.json'
    return json.load(open(p)) if os.path.exists(p) else []
def by_outline(pick,P,Lo,B,bm,T,N,W,H):
    """線の外形の大きさと合わない外寸を、合う記載の寸法に置き換える。値は必ず図面の記載から取り、画素からは作らない。
    部品の大きさ(長さ3つ)は、閉じた図の外形の横と縦を全部集めて求める。どの図が正面かは決めなくてよい。"""
    def same(a,b): return abs(a-b)<=max(0.01*max(a,b),3)
    def wh(q): return q[2]-q[0],q[3]-q[1]
    # 投影図どうしは必ず大きさを1つ共有する。どの図とも共有しない図は一部分だけの図なので、部品の大きさには使わない
    B=[q for q in B if len(B)==1 or any(same(e,f) for r in B if r is not q for e in wh(q) for f in wh(r))]
    if not B or not P: return pick
    # 縮尺: 「値÷寸法線の長さ」が2%以内に一番多く集まるところ
    r=np.array([x['sc'] for x in P]); n=[(np.abs(r/v-1)<0.02).sum() for v in r]
    sc=float(np.median(r[np.abs(r/r[int(np.argmax(n))]-1)<0.02]))
    S=[]   # 大きさ(ピクセル)の種類
    for q in B:
        for e in wh(q):
            if not any(same(e,f) for f in S): S.append(e)
    square=any(same(*wh(q)) for q in B)
    full=len(S)>=3 or (square and len(S)==2)   # 部品の大きさが全部分かっている
    def fit(x,e): return same(x['value']/sc,e)
    def ends(x,e):   # 寸法線の両端が、その長さの外形の両端にそろう
        i=0 if x['o']=='H' else 1; a,b=sorted((x['line'][0][i],x['line'][1][i])); t=max(0.01*e,3)
        return any(same(q[i+2]-q[i],e) and abs(a-q[i])<=t and abs(b-q[i+2])<=t for q in B)
    def beside(x,e):   # その長さの外形のすぐ横(両端の間で、図の外側)に書いてある
        c=(x['x']*W,x['y']*H)
        for q in B:
            for i in (0,1):
                j=1-i; d=max(q[j]-c[j],c[j]-q[j+2])
                if same(q[i+2]-q[i],e) and q[i]<c[i]<q[i+2] and 0<d<max(wh(q))/2: return True
        return False
    def written(e):
        """外形の大きさ e の記載。寸法線があるものは両端のそろうものだけ。無いものは値が1つに決まるときだけ。"""
        L=[x for x in P if fit(x,e) and ends(x,e)]
        if L: return min(L,key=lambda x:abs(x['value']/sc-e))
        L=[x for x in T if fit(x,e)] or [x for x in Lo+N if abs(x['value']/sc/e-1)<=0.03 and fit(x,e)]
        L=[x for x in L if beside(x,e)] or L
        return L[0] if len({x['value'] for x in L})==1 else None
    cur={n:(x,why) for x,n,why in pick}; dk='外形' if '外形' in cur else '奥行き'
    ok={n for n,(x,_) in cur.items() if any(fit(x,e) for e in S)}
    left=[e for e in S if not any(fit(cur[n][0],e) for n in ok)]
    def slot(e):   # 正面の図と左右の位置がそろう図の横は横幅、上下の位置がそろう図の縦は縦幅、残りは奥行き
        L=[]
        for q in B:
            if same(q[2]-q[0],e) and bm[0]<(q[0]+q[2])/2<bm[2]: L.append('横幅')
            if same(q[3]-q[1],e) and bm[1]<(q[1]+q[3])/2<bm[3]: L.append('縦幅')
        return next((n for n in L+[dk,'横幅','縦幅'] if n not in ok),None)
    for e in sorted(left,reverse=True):
        x=written(e); n=slot(e) if x else None
        if n: cur[n]=(x,'読み取った外形の両端にそろう記載の寸法' if x.get('line') else '読み取った外形の大きさに合うただ一つの記載'); ok.add(n)
    if full: cur={n:v for n,v in cur.items() if n in ok}   # 部品のどの大きさとも合わない寸法は、一部分の寸法なので置かない
    return [(*cur[n][:1],n,cur[n][1]) for n in ('横幅','縦幅',dk) if n in cur]
def outer(k,img):
    D,V,_=dims(k,img)
    P=[x for x in D if not x['ang'] and not x['ref'] and (x['kind'] in('linear','diameter') or x['kind']=='ref' and re.match(r'^[*※＊]',x['text'])) and not (len(x.get('tg',[]))>=2 and all(sh=='hole_center' for sh,_,_ in x['tg']))]
    for x in P:
        (a,c),(e,f)=x['line']; x['px']=max(abs(e-a),abs(f-c)); x['sc']=x['value']/max(x['px'],1)
    med=np.median([x['sc'] for x in P if x['px']>20]) if P else 1
    P=[x for x in P if x['px']>20 and 0.6<x['sc']/med<1.6]
    # 変更の三角印の番号がくっついた寸法(「40」が「840」、「71」が「7154」など): 数字だけの文字で縮尺と合わないとき、
    # 前か後ろを削った値が縮尺に合えばその値を使う
    for x in D:
        if x in P or x['ang'] or x['ref'] or x['dia'] or not re.fullmatch(r'\d{3,}',x['text'].replace(' ','')): continue
        (a,c),(e,f)=x['line']; px=max(abs(e-a),abs(f-c))
        if px<=20 or 0.6<x['value']/px/med<1.6: continue
        s=x['text'].replace(' ',''); C=[s[i:] for i in range(1,len(s)-0)]+[s[:i] for i in range(1,len(s))]
        C=[c for c in C if c[0]!='0' and 0.9<float(c)/px/med<1.1]
        if not C: continue
        _c=min(C,key=lambda c:abs(float(c)/px/med-1)); x=dict(x,value=float(_c),text=_c,kind='linear',px=px); x['sc']=x['value']/px; P.append(x)
    # 線の解析で桁を落として読んだ寸法(「14」を「4」など): 同じ位置の寸法の読み取り(DM)の値が縮尺に合えば、そちらを使う
    from common import DM
    for x in D:
        if x in P or x['ang'] or x['ref'] or x['dia'] or k not in DM: continue
        (a,c),(e,f)=x['line']; px=max(abs(e-a),abs(f-c))
        if px<=20 or 0.6<x['value']/px/med<1.6: continue
        C=[float(y['nominal']) for y in DM[k][2]['dimensions'] if y.get('kind')=='len' and y.get('nominal') and abs(y['xRatio']-x['x'])<0.015 and abs(y['yRatio']-x['y'])<0.015 and 0.85<float(y['nominal'])/px/med<1.15]
        if not C: continue
        x=dict(x,value=C[0],text=str(C[0]).rstrip('0').rstrip('.'),kind='linear',px=px); x['sc']=x['value']/px; P.append(x)
    if not P: return []
    def ext(i,o): return max([x['value'] for x in P if x['view']==i and x['o']==o and not x['dia']] or [0])
    vs={x['view'] for x in P}
    main=max(vs,key=lambda i:(ext(i,'H')*ext(i,'V'),max(x['value'] for x in P if x['view']==i)))
    bm=V[main]
    def row(i): b=V[i]; return min(b[3],bm[3])-max(b[1],bm[1])>0.3*min(b[3]-b[1],bm[3]-bm[1])
    def col(i): b=V[i]; return min(b[2],bm[2])-max(b[0],bm[0])>0.3*min(b[2]-b[0],bm[2]-bm[0])
    cx,cy=(bm[0]+bm[2])/2,(bm[1]+bm[3])/2
    def near(L,side): 
        L=[i for i in L if side(V[i])]
        return [min(L,key=lambda i:abs((V[i][0]+V[i][2])/2-cx)+abs((V[i][1]+V[i][3])/2-cy))] if L else []
    R0=[i for i in range(len(V)) if i!=main and row(i) and not col(i)]
    C0=[i for i in range(len(V)) if i!=main and col(i) and not row(i)]
    R=near(R0,lambda b:b[0]>cx)+near(R0,lambda b:b[2]<cx)
    C=near(C0,lambda b:b[1]>cy)+near(C0,lambda b:b[3]<cy)
    def best(c): return max(c,key=lambda x:x['value']) if c else None
    def ov(a,b,i0,i1,t=0.3): return min(a[i1],b[i1])-max(a[i0],b[i0])>t*min(a[i1]-a[i0],b[i1]-b[i0])
    def nb(base,same,diff):
        bb=V[base]; bx,by=(bb[0]+bb[2])/2,(bb[1]+bb[3])/2
        L=[i for i in range(len(V)) if i not in(main,base) and ov(V[i],bb,*same,0.6) and not ov(V[i],bb,*diff) and not row(i) and not col(i)]
        if not L: return []
        return [min(L,key=lambda i:abs((V[i][0]+V[i][2])/2-bx)+abs((V[i][1]+V[i][3])/2-by))]
    C2=[j for c in C for j in nb(c,(1,3),(0,2)) if j not in R]
    R2=[j for r in R for j in nb(r,(0,2),(1,3)) if j not in C]
    pick=[]
    w=best([x for x in P if x['o']=='H' and (x['view']==main or x['view'] in C)])
    h=best([x for x in P if x['o']=='V' and (x['view']==main or x['view'] in R)])
    # 選んだ横幅・縦幅が直列の寸法の一部(同じ図で同じ向きの寸法と端どうしがつながる)なら全体の寸法ではない。
    # 正面とも、そのすぐ上下・左右に並ぶ図とも違う図にそれより大きい同じ向きの寸法があれば、そちらを使う
    def chained(x):
        (a0,c0),(e0,f0)=x['line']; ax=0 if x['o']=='H' else 1
        E0=sorted([x['line'][0][ax],x['line'][1][ax]]); q0=x['line'][0][1-ax]
        for y in P:
            if y is x or y['view']!=x['view'] or y['o']!=x['o']: continue
            if abs(y['line'][0][1-ax]-q0)>0.01*max(_[0],_[1]): continue
            E1=sorted([y['line'][0][ax],y['line'][1][ax]]); tol=0.02*(E0[1]-E0[0])
            if abs(E1[0]-E0[1])<=tol or abs(E1[1]-E0[0])<=tol: return True
        return False
    _side=set([main]+R+C)
    if w and not w['dia'] and chained(w):
        _c=[x for x in P if x['o']=='H' and x['view'] not in _side and not x['dia'] and x['value']>w['value']]
        if _c: w=dict(best(_c),_alt=1)
    if h and not h['dia'] and chained(h):
        _c=[x for x in P if x['o']=='V' and x['view'] not in _side and not x['dia'] and x['value']>h['value']]
        if _c: h=dict(best(_c),_alt=1)
    Lo=None
    if (not w or not h) and not ((w and w['dia']) or (h and h['dia'])):
        Lo=loose(k,img,V)
        if not w: w=best([x for x in Lo if x['o']=='H' and (x['view']==main or x['view'] in C)])
        if not h: h=best([x for x in Lo if x['o']=='V' and (x['view']==main or x['view'] in R)])
    _aw='正面の図の横の寸法は直列の一部なので、別の図の横で一番大きい寸法'
    if w: pick.append((w,'横幅',_aw if w.get('_alt') else '正面の図とその上下に並ぶ図の横で一番大きい寸法'))
    if h: pick.append((h,'縦幅',_aw.replace('横','縦') if h.get('_alt') else '正面の図とその左右に並ぶ図の縦で一番大きい寸法'))
    dc=[x for x in P if not x['dia'] and not any(z and x['line'] is z.get('line') for z in (w,h)) and ((x['view'] in R+R2 and x['o']=='H') or (x['view'] in C+C2 and x['o']=='V'))]
    Lo=Lo or loose(k,img,V); Wd,Hd=_[0],_[1]
    def inb(x,i,m=0.03): b=V[i]; return b[0]/Wd-m<=x['x']<=b[2]/Wd+m and b[1]/Hd-m<=x['y']<=b[3]/Hd+m
    Ld=[x for x in Lo if any(inb(x,i) for i in R+R2) and x['o']=='H' or any(inb(x,i) for i in C+C2) and x['o']=='V']
    dc=dc+[x for x in Ld if x.get('strong')] if dc else Ld
    dp=best(dc)
    if not dp and (w or h):
        # 図が1つにまとまって見つかった(上下・左右に並んだ図が分かれなかった)とき: 縦幅の寸法と上下の範囲が重ならない縦の寸法、
        # 横幅の寸法と左右の範囲が重ならない横の寸法は、並んだ別の図の寸法とみなし、その一番大きいものを奥行きにする
        def span(x,o): (a,c),(e,f)=x['line']; return (min(c,f),max(c,f)) if o=='V' else (min(a,e),max(a,e))
        def apart(x,ref,o):
            p,q=span(x,o); r0,r1=span(ref,o); return q<r0+0.05*(r1-r0) or p>r1-0.05*(r1-r0)
        cand=[x for x in P if not x['dia'] and not any(z and x['line'] is z.get('line') for z in (w,h)) and x.get('line') and ((h and h.get('line') and x['o']=='V' and apart(x,h,'V')) or (w and w.get('line') and x['o']=='H' and apart(x,w,'H')))]
        dp=best(cand)
    rnd=(w and w['dia']) or (h and h['dia'])
    if dp and rnd: pick.append((dp,'外形','丸い部品の、もう一方の図で一番大きい寸法(厚みは寸法が無く置かない)'))
    elif dp: pick.append((dp,'奥行き','左右の図の横・上下の図の縦で一番大きい寸法'+('(寸法線なしの文字から)' if dp.get('loose') else '')))
    B=boxes(k)
    if not B: return pick
    return by_outline(pick,P,Lo,B,bm,*unlined(k),Wd,Hd)
if __name__=='__main__':
    for k in sys.argv[1:]:
        print(k,[(p[1],p[0]['text']) for p in outer(k,f'img/{k}.jpg')])
