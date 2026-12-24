import cv2,numpy as np,json,math,sys
from collections import deque
import networkx as nx
import importlib,os; sys.path.insert(0,os.getcwd()); spec=importlib.import_module('spec')
g=cv2.imread('base.jpg',0)
ink=(g<200).astype(np.uint8)
inkd=cv2.dilate(ink,np.ones((5,5),np.uint8))  # 2px 以内
def cov(pts):
    pts=[(int(round(x)),int(round(y))) for x,y in pts]
    hit=[inkd[y,x]>0 for x,y in pts]
    return np.mean(hit),hit,pts
def gaps(hit,pts,minlen=4):
    out=[];i=0
    while i<len(hit):
        if not hit[i]:
            j=i
            while j<len(hit) and not hit[j]: j+=1
            if j-i>=minlen: out.append((pts[i],pts[j-1]))
            i=j
        else: i+=1
    return out
segs=[];report=[]
def snapH(y,a,b):
    best=max(range(-4,5),key=lambda d: ink[y+d,a:b+1].mean()); return y+best
def snapV(x,a,b):
    best=max(range(-4,5),key=lambda d: ink[a:b+1,x+d].mean()); return x+best
for y,a,b in spec.MAIN_H:
    y2=snapH(y,a,b); segs.append(('main',[(x,y2) for x in range(a,b+1)],f'H{y}:{a}-{b}'))
for x,a,b in spec.MAIN_V:
    x2=snapV(x,a,b); segs.append(('main',[(x2,y) for y in range(a,b+1)],f'V{x}:{a}-{b}'))
for cx,cy,r,t0,t1 in spec.ARCS:
    best=None
    for dx in range(-3,4):
      for dy in range(-3,4):
        for dr in range(-3,4):
          pts=[(cx+dx+(r+dr)*math.cos(math.radians(t)),cy+dy+(r+dr)*math.sin(math.radians(t))) for t in np.linspace(t0,t1,120)]
          c=np.mean([ink[int(round(y)),int(round(x))] for x,y in pts])
          if best is None or c>best[0]: best=(c,pts)
    segs.append(('main',best[1],f'arc{cx},{cy}'))
for x1,y1,x2,y2 in getattr(spec,'LINES',[]):  # 斜めの主線(面取りなど)
    n=int(max(abs(x2-x1),abs(y2-y1)))+1
    segs.append(('main',[(x1+(x2-x1)*t,y1+(y2-y1)*t) for t in np.linspace(0,1,n)],f'L{x1},{y1}-{x2},{y2}'))
for x,a,b in getattr(spec,'UNSURE_V',[]):
    x2=snapV(x,a,b); segs.append(('unsure',[(x2,y) for y in range(a,b+1)],f'?V{x}'))
# 穴(円): 輪の形で探し、上下左右に中心線の腕がある丸だけ残す。手直しは spec.HOLE_DROP / HOLE_ADD
X0,Y0,X1,Y1=spec.ROI
inkf=ink[Y0:Y1,X0:X1].astype(np.float32)
def ring(r,w=0.7):
    k=int(math.ceil(r+2));yy,xx=np.mgrid[-k:k+1,-k:k+1];d=np.hypot(xx,yy)
    m=(np.abs(d-r)<=w).astype(np.float32);return m/m.sum()
# 小数の配列は図の範囲の広さになるので、使い終えたらすぐ捨てて、同時に持つ枚数を減らす(用紙いっぱいの図でも見積もりに収めるため)
best=np.zeros(inkf.shape,np.float32);bestr=np.zeros(inkf.shape,np.float16)
for r in np.arange(*getattr(spec,'HOLE_R',(2.5,9.1)),0.5):
    side=cv2.filter2D(inkf,-1,ring(r+1.6,0.5))
    if r>3: np.maximum(side,cv2.filter2D(inkf,-1,ring(r-1.6,0.5)),out=side)
    else: np.maximum(side,0,out=side)
    side*=0.5
    on=cv2.filter2D(inkf,-1,ring(r)); low=on<0.85
    on-=side; del side; on[low]=0
    np.greater(on,best,out=low); np.copyto(best,on,where=low); bestr[low]=r; del on,low
mx=cv2.dilate(best,np.ones((9,9),np.uint8))
hit=best==mx; del mx; hit&=best>0.45
ys,xs=np.where(hit); rs=bestr[ys,xs]; del inkf,best,bestr,hit
ib=ink>0;circles=[]
for x,y,r in zip(xs,ys,rs):
    r=float(r);x=int(x+X0);y=int(y+Y0);d=int(round(r))+3
    arms=[ib[y-1:y+2,x+d-1:x+d+2].any(),ib[y-1:y+2,x-d-1:x-d+2].any(),ib[y+d-1:y+d+2,x-1:x+2].any(),ib[y-d-1:y-d+2,x-1:x+2].any()]
    if all(arms) and all(abs(x-a)+abs(y-b)>6 for a,b in getattr(spec,'HOLE_DROP',[])): circles.append((float(x),float(y),r))
circles+= [tuple(map(float,c)) for c in getattr(spec,'HOLE_ADD',[])]
# インク確認
bad=[]
for kind,pts,name in segs:
    c,hit,p=cov(pts)
    gp=gaps(hit,p)
    if c<0.9 or gp: bad.append((name,round(c,2),gp[:3]))
# 端点のつながり: 他の線の上(端を含む)4px 以内ならつながっている
allpts=np.array([p for k,pts,n in segs if k=='main' for p in pts],float)
sys.path.append(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','..','lines'))
from compat import KDTree2
owner=np.array([i for i,(k,pts,n) in enumerate(segs) if k=='main' for p in pts])
tree=KDTree2(allpts)
def dangling():
    out=[]
    for i,(k,pts,n) in enumerate(segs):
        if k not in('main','conn'): continue
        for e in (pts[0],pts[-1]):
            idx=tree.query_ball_point(e,4)
            if not any(owner[j]!=i for j in idx): out.append((i,e,n))
    return out
# つなぎ: 宙に浮いた端から、インクの上だけを通って 25px 以内の別の主線へ行ける道があれば足す
def inkpath(start,i):
    sx,sy=int(round(start[0])),int(round(start[1]))
    R=25; q=deque([(sx,sy)]); prev={(sx,sy):None}
    mainmask=set()
    while q:
        x,y=q.popleft()
        if abs(x-sx)>R or abs(y-sy)>R: continue
        idx=tree.query_ball_point((x,y),1.5)
        if any(owner[j]!=i for j in idx) and (abs(x-sx)+abs(y-sy))>2:
            path=[];c=(x,y)
            while c: path.append(c); c=prev[c]
            return path[::-1]
        for dx in(-1,0,1):
            for dy in(-1,0,1):
                n=(x+dx,y+dy)
                if n not in prev and ink[n[1],n[0]]:
                    prev[n]=(x,y); q.append(n)
    return None
for _ in range(3):
    added=0
    for i,e,n in dangling():
        p=inkpath(e,i)
        if p:
            segs.append(('conn',p,'conn:'+n)); added+=1
            allpts=np.vstack([allpts,np.array(p,float)]); owner=np.concatenate([owner,[len(segs)-1]*len(p)]); tree=KDTree2(allpts)
    if not added: break
dl=dangling()
# 橋(切ると図形が分かれる辺)
G=nx.Graph()
pix={}
for i,(k,pts,n) in enumerate(segs):
    if k not in('main','conn'): continue
    for a,b in zip(pts,pts[1:]):
        A=(int(round(a[0])),int(round(a[1])));B=(int(round(b[0])),int(round(b[1])))
        if A!=B: G.add_edge(A,B,seg=i)
# 近い画素どうしを結ぶ(交わり・接し)
nodes=list(G.nodes); t2=KDTree2(np.array(nodes,float))
for a,b in t2.query_pairs(4.0):
    if not G.has_edge(nodes[a],nodes[b]): G.add_edge(nodes[a],nodes[b],seg=-1)
br=[e for e in nx.bridges(G)]
brsegs={}
for a,b in br:
    s=G.edges[a,b]['seg']
    if s>=0: brsegs.setdefault(segs[s][2],[]).append(a)
comps=list(nx.connected_components(G))
res=dict(n_main=sum(k=='main' for k,_,_ in segs),n_conn=sum(k=='conn' for k,_,_ in segs),n_circles=len(circles),
 ink_bad=bad,dangling=[(n,[int(e[0]),int(e[1])]) for i,e,n in dl],bridges={k:[list(v[0]),len(v)] for k,v in brsegs.items()},components=len(comps))
json.dump(res,open('check.json','w'),ensure_ascii=False,default=int)
json.dump(dict(segs=[(k,[list(map(float,p)) for p in pts],n) for k,pts,n in segs],circles=circles),open('truth_main.json','w'))
print(json.dumps(res,ensure_ascii=False,default=int,indent=0)[:3000])
# 図
# 書き出す範囲と描くもの全部が入る所だけをカラーにする(線を切り抜きの端で切ると画素が変わるため)
pad=40;tw,th=620,520;tx=range(X0,X1,600);ty=range(Y0,Y1,500)
ext=[(X0-pad,Y0-pad),(X1+pad,Y1+pad),(max(tx,default=X0)+tw,max(ty,default=Y0)+th)]+[p for _,pts,_ in segs for p in pts]+[(cx+d*r,cy+d*r) for cx,cy,r in circles for d in(-1,1)]
ox,oy=(max(0,int(n)-16) for n in np.min(ext,0));ex,ey=(int(n)+16 for n in np.max(ext,0))
v=(255-(255-np.arange(256))*0.35).astype(np.uint8)[g[oy:ey,ox:ex]];v=cv2.cvtColor(v,cv2.COLOR_GRAY2BGR)  # 明るさごとの対応表(画像全体を小数に広げない)
col={'main':(0,0,230),'conn':(0,140,255),'unsure':(0,200,230)}
for k,pts,n in segs:
    p=np.array([[int(round(x))-ox,int(round(y))-oy] for x,y in pts],np.int32)
    cv2.polylines(v,[p],False,col[k],2)
for cx,cy,r in circles: cv2.circle(v,(int(cx)-ox,int(cy)-oy),int(round(r)),(0,0,230),2)
for n,e in res['dangling']: cv2.circle(v,(e[0]-ox,e[1]-oy),9,(230,0,0),2)
for k,(p,c) in res['bridges'].items(): cv2.circle(v,(p[0]-ox,p[1]-oy),12,(200,0,200),2)
cv2.imwrite('overlay_full.png',v[max(0,Y0-pad)-oy:Y1+pad-oy,max(0,X0-pad)-ox:X1+pad-ox])
for i,yy in enumerate(ty):
    for j,xx in enumerate(tx):
        cv2.imwrite(f'ov_tile{i}{j}.png',cv2.resize(v[yy-oy:yy-oy+th,xx-ox:xx-ox+tw],None,fx=2,fy=2,interpolation=cv2.INTER_NEAREST))
