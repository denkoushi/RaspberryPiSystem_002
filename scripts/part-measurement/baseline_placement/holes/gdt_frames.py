"""幾何公差の枠を罫線から読む。枠の1行が丸数字1つになる。"""
import re
import cv2,numpy as np
VAL=re.compile(r'(?<![\d.])0\.\d{1,3}')
def cell_val(t,known):
    """枠の中の文字から値を取る。罫線が 1 と読まれた 10.005 は 0.005。頭の欠けた 005 は、記号の分かる枠(known)の中だけ 0.005 とする(図番の欄の数字と区別するため)"""
    m=re.search(r'0\.\d{1,3}(?!\d)',t) or (known and re.fullmatch(r'\D*\.?(0\d{1,2})\D*',t))
    if not m: return None
    v='0.'+m.group(1) if m.re.groups else m.group(0)
    return v if float(v)>0 else None
def struck(g,c):
    """値のます目を横に貫く線があれば、その行は取り消されている"""
    b=g[c[1]+4:c[3]-4,c[0]+4:c[2]-4]<150; h=len(b)
    return bool(b[h//4:h-h//4].mean(1).max()>0.8)
def frames(g):
    """枠の行 [ます目(x0,y0,x1,y1),…](画素)。線の薄い枠はます目が閉じないので、濃さの境を上げた読みで補う"""
    R=[]
    for th in(150,215):
        for r in _frames(g,th):
            if not crossed(g,r,th) and not any(r[0][0]<q[-1][2] and q[0][0]<r[-1][2] and r[0][1]<(q[0][1]+q[0][3])/2<r[0][3] for q in R): R.append(r)
    return R
def crossed(g,r,th):
    """上下の線が左右どちらの外へも続くか。寸法線に囲まれた四角では続く。公差の枠は、ます目が割れても片側だけ"""
    x0,y0,_,y1=r[0]; x1=r[-1][2]; h=y1-y0; t=max(3,h//10); e=h//2; b=g<th; L=R=False
    for ya,yb in((max(0,y0-t),y0),(y1,y1+t)):
        on=[bool(q.size and q.mean(1).max()>0.95) for q in(b[ya:yb,max(0,x0-t-e):max(0,x0-t)],b[ya:yb,x1+t:x1+t+e])]
        L|=on[0]; R|=on[1]
    return L and R
def left_cell(g,c,th):
    """// の斜線が枠に触れると記号のます目が割れる。値のます目の左に、上下の線と左の縦線がそろっていれば記号のます目とする"""
    x,y0,_,y1=c; h=y1-y0; t=max(3,h//10); b=g<th
    for d in range(int(0.7*h),int(1.7*h)):
        if x-d-t<0: return None
        if b[y0:y1,x-d-1].mean()>0.93 and b[max(0,y0-t):y0,x-d:x-t].mean(1).max()>0.93 and b[y1:y1+t,x-d:x-t].mean(1).max()>0.93: return (x-d,y0,x-1,y1)
    return None
def _frames(g,th):
    """閉じた四角います目が横に2〜4個並ぶ所を1行とする"""
    H,W=g.shape; u=max(W,H); n,lab,st,_=cv2.connectedComponentsWithStats((g>=th).astype(np.uint8),connectivity=4); C=[]
    for i in range(1,n):
        x,y,w,h,a=(int(v) for v in st[i])
        if not(0.004*u<h<0.026*u and 0.6*h<w<9*h) or a<0.35*w*h: continue
        m=lab[y:y+h,x:x+w]==i
        if min(m[1].mean(),m[-2].mean(),m[:,1].mean(),m[:,-2].mean())<0.93: continue   # 四辺がまっすぐ(中の文字は辺に触れない)
        C.append((x,y,x+w,y+h))
    C.sort(); R=[]; used=set()
    for i,c in enumerate(C):
        if i in used: continue
        row=[c]; used.add(i)
        while True:
            q=row[-1]; tol=max(3,0.12*(q[3]-q[1]))
            j=next((j for j,d in enumerate(C) if j not in used and 0<d[0]-q[2]<=tol*2 and abs(d[1]-q[1])<=tol and abs(d[3]-q[3])<=tol),None)
            if j is None: break
            used.add(j); row.append(C[j])
        h=c[3]-c[1]
        if c[2]-c[0]>2.2*h:   # 値のます目から始まる
            l=left_cell(g,c,th)
            if l: row=[l]+row
        w=[(q[2]-q[0])/h for q in row]
        if 2<=len(row)<=4 and w[0]<2.2 and w[1]>1.2 and all(v<2.2 for v in w[2:]): R.append(row)   # 記号・値・データム
    return R
def symbol(g,c): return _symbol(g,c,150) or _symbol(g,c,215)
def _symbol(g,c,th):
    """記号のます目の形から分かるものだけ返す(⊥ と //)。ほかは ''"""
    b=(g[c[1]+2:c[3]-2,c[0]+2:c[2]-2]<th).astype(np.uint8); n,_,st,_=cv2.connectedComponentsWithStats(b); h=b.shape[0]
    s=[st[i] for i in range(1,n) if st[i][3]>0.35*h]
    if len(s)==2 and all(0.1<q[2]/q[3]<1.2 and q[4]<0.5*q[2]*q[3] for q in s) and abs(s[0][3]-s[1][3])<0.15*h and abs(s[0][1]-s[1][1])<0.15*h: return '//'
    if len(s)==1:
        x,y,w,hh,_=s[0]; q=b[y:y+hh,x:x+w]; r=q.mean(1); v=q.mean(0); i=int(v.argmax())
        if r[-max(3,hh//6):].max()>0.9 and r[:hh//2].max()<0.35 and v[i]>0.9 and abs(i/w-0.5)<0.15: return '⊥'
    return ''
def rows(g,dj,D):
    """値の読めた行 [dict(box,x,y,v,sym)]。値は枠の中の文字(手元の読み取りと AI の読み取り)から取る"""
    H,W=g.shape; Wj,Hj=dj['size']; out=[]
    T=[(t['text'],*(np.array(t['quad']).mean(0)/[Wj,Hj])) for t in dj['text']]+[(x['text'],x['xRatio'],x['yRatio']) for x in D]
    for f in frames(g):
        x0,y0,x1,y1=f[0][0],f[0][1],f[-1][2],f[0][3]; p=0.1*(y1-y0); sym=symbol(g,f[0]); box=((x0-p)/W,(y0-p)/H,(x1+p)/W,(y1+p)/H); c=[]
        for t,x,y in T:
            v=cell_val(t,bool(sym)) if inside(x,y,box) else None
            if v: c.append((v,x,y))
        if not c: continue
        if struck(g,f[1]): out.append(dict(box=box,x=(x0+x1)/2/W,y=(y0+y1)/2/H,v=None)); continue
        s,x,y=max(c,key=lambda q:len(q[0]))   # 桁の多い読みを採る(同じなら手元の読み取り)
        out.append(dict(box=box,x=float(x),y=float(y),v=float(s),s=s,sym=sym))
    return out
def inside(x,y,b): return b[0]<=x<=b[2] and b[1]<=y<=b[3]
def by_rows(GM,R,dj,sym):
    """印を枠の1行に1つにする。枠のそばにあって、どの行にも入らず、そこに値の文字も無い読みは、同じ枠の読み直しとして外す"""
    Wj,Hj=dj['size']; T=[np.array(t['quad']).mean(0)/[Wj,Hj] for t in dj['text'] if VAL.search(t['text'])]; out=[]; left=list(GM)
    for r in R:
        ms=[m for m in left if inside(m['x'],m['y'],r['box'])]; left=[m for m in left if not any(m is q for q in ms)]
        if r['v'] is None: continue   # 取り消し線の行には印を付けない
        m=min(ms,key=lambda m:abs(m['y']-r['y'])) if ms else dict(kind='幾何公差',lab='幾何公差',x=r['x'],y=r['y'],nom=0,lo=0)
        s=r['sym'] or next((q for q in (sym(m['why'][5:]) for m in ms) if q and q not in('//','⊥')),'')
        if not ms or m['hi']!=r['v'] or sym(m['why'][5:])!=s: m['why']=f'幾何公差 {s}{r["s"]}'
        m['hi']=r['v']; out.append(m)
    for m in left:
        near=any(abs((r['box'][0]+r['box'][2])/2-m['x'])<0.04 and abs((r['box'][1]+r['box'][3])/2-m['y'])<0.03 for r in R)
        own=any(abs(q[0]-m['x'])<0.03 and abs(q[1]-m['y'])<0.006 and not any(inside(*q,r['box']) for r in R) for q in T)
        if own or not near: out.append(m)
    return out
