import re
import numpy as np
from PIL import Image
_I={}
def gray(img):
    if img not in _I: _I[img]=np.array(Image.open(img).convert('L'))<128
    return _I[img]
def _runs(row,minrun,gap):
    out=[];s=None;g=0;e=0
    for i,v in enumerate(np.append(row,False)):
        if v:
            if s is None: s=i
            g=0;e=i
        elif s is not None:
            g+=1
            if g>gap:
                if e-s>=minrun: out.append((s,e))
                s=None;g=0
    return out
def strikes(img,xr,yr,half=600,dy=70,minrun=70,gap=3,band=(3,8)):
    """文字を貫く横線(取り消し線)。戻り値: [(線の左,線の右,y,文字列の左,文字列の右)]"""
    B=gray(img); H,W=B.shape; cx,cy=int(xr*W),int(yr*H)
    x0,x1=max(cx-half,0),min(cx+half,W); out=[]
    for y in range(max(cy-dy,band[1]),min(cy+dy,H-band[1])):
        for s,e in _runs(B[y,x0:x1],minrun,gap):
            a,b=x0+s,x0+e
            up=B[y-band[1]:y-band[0],a:b+1].mean(); dn=B[y+band[0]:y+band[1],a:b+1].mean()
            if up<0.03 or dn<0.03: continue
            col=B[y-14:y+15,:].any(0); L,R=a,b
            while L>0 and col[max(L-40,0):L].any(): L-=1
            while R<W-1 and col[R+1:R+41].any(): R+=1
            out.append((a,b,y,L,R))
    # 近い行をまとめる
    M=[]
    for o in sorted(out,key=lambda o:o[2]):
        if M and o[2]-M[-1][2]<=4 and abs(o[0]-M[-1][0])<30: continue
        M.append(o)
    return M
if __name__=='__main__':
    import sys
    from common import DM
    for k in sys.argv[1:]:
        for x in DM[k][2]['dimensions']:
            t=x.get('text','')
            if any(s in t for s in('ザグリ','キリ','深','通')):
                print(k,t.replace('\n','/'),strikes(f'img/{k}.jpg',x['xRatio'],x['yRatio']))

def group(S):
    """近い行の線を1本にまとめ、(左,右,y中心,文字列の左,文字列の右)"""
    G=[]
    for a,b,y,L,R in sorted(S,key=lambda o:o[2]):
        for g in G:
            if y-g['y1']<=6 and min(b,g['b'])-max(a,g['a'])>0.5*min(b-a,g['b']-g['a']):
                g['ys'].append(y); g['y1']=y; g['a']=min(g['a'],a); g['b']=max(g['b'],b); g['L']=min(g['L'],L); g['R']=max(g['R'],R); break
        else: G.append(dict(a=a,b=b,ys=[y],y1=y,L=L,R=R))
    return [(g['a'],g['b'],float(np.mean(g['ys'])),g['L'],g['R']) for g in G]
def fixes(k,img,D,texts,W,H):
    """取り消し線のある指示の扱い。戻り値 {id(x): 新しい文字列 or None(使わない)}"""
    B=gray(img); h,w=B.shape
    cand=[x for x in D if x.get('kind') in('hole','thread') and x.get('text')]
    hs=[ (np.array(t['quad'])[:,1].max()-np.array(t['quad'])[:,1].min())*h/H for t in texts if 0<len(t.get('text','').replace(' ',''))<=4]
    th=float(np.median(hs)) if hs else 30.0
    own={}
    def tbox(x):
        t0=x['text'].replace(' ','').replace('\n',''); best=None
        for t in texts:
            if t.get('text','').replace(' ','').replace('\n','')!=t0: continue
            q=np.array(t['quad'])*[w/W,h/H]; d=abs(q[:,0].mean()-x['xRatio']*w)+abs(q[:,1].mean()-x['yRatio']*h)
            if best is None or d<best[0]: best=(d,q[:,0].min(),q[:,0].max())
        return best[1:] if best and best[0]<200 else None
    for x in cand:
        tb=tbox(x)
        for s in group(strikes(img,x['xRatio'],x['yRatio'])):
            if not(s[3]-30<=x['xRatio']*w<=s[4]+30): continue
            if tb and max(0,min(s[1],tb[1])-max(s[0],tb[0]))<0.6*(s[1]-s[0]): continue   # 文字の外の線(寸法線など)は除く
            if abs(x['yRatio']*h-s[2])>0.6*th: continue   # 文字の中を通る線だけ(引出線の横棒を除く)
            key=(round(s[0]/20),round(s[2]/20))
            d=abs(x['yRatio']*h-s[2])+0.2*abs(x['xRatio']*w-(s[0]+s[1])/2)
            if key not in own or d<own[key][0]: own[key]=(d,id(x),s)
    out={}
    for d,i,(a,b,ys,L,R) in own.values():
        x=next(x for x in cand if id(x)==i); t=x['text'].replace(' ','').replace('\n','')
        if out.get(i,'')is None: continue
        if (b-a)>=0.7*(R-L) or R-b>=20: out[i]=None; continue
        m=re.search(r'(\d+(?:\.\d+)?)$',t)
        if not m: out[i]=None; continue
        rep=None; best=1e9
        for tt in texts:
            if tt.get('excluded') not in(None,False,'note_text'): continue
            q=np.array(tt['quad'])*[w/W,h/H]; tx,ty=q.mean(0)
            mm=re.match(r'^(\d+(?:\.\d+)?)',tt['text'].replace(' ',''))
            if not mm or not(a-60<=tx<=b+60 and 0<abs(ty-ys)<=160): continue
            if abs(ty-ys)<best: best=abs(ty-ys); rep=mm.group(1)
        out[i]=t[:m.start()]+rep if rep else t[:m.start()]
    return out
