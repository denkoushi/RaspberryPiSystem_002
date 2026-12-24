import json,cv2,numpy as np,sys,os,importlib
sys.path.insert(0,os.getcwd());spec=importlib.import_module('spec')
d=json.load(open('truth_main.json'))
g=cv2.imread('base.jpg',0);H,W=g.shape
m=np.zeros((H,W),np.uint8)
for k,pts,n in d['segs']:
    if k in('main','conn'): cv2.polylines(m,[np.round(np.array(pts)).astype(np.int32)],False,255,3)
cs,_=cv2.findContours(m,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
c=max(cs,key=cv2.contourArea)
x,y,w,h=cv2.boundingRect(c);X0,Y0,X1,Y1=spec.ROI
# 書き出す範囲と輪郭の全部が入る所だけをカラーにする(輪郭を切り抜きの端で切ると画素が変わるため)
pad=40;ox,oy=max(0,min(X0-pad,x)-8),max(0,min(Y0-pad,y)-8);ex,ey=max(X1+pad,x+w)+8,max(Y1+pad,y+h)+8
v=cv2.cvtColor(g[oy:ey,ox:ex],cv2.COLOR_GRAY2BGR)
fill=np.zeros_like(m[oy:ey,ox:ex]);cv2.drawContours(fill,[c],-1,255,-1,offset=(-ox,-oy))
ov=v.copy();ov[fill>0]=(180,230,180);v=cv2.addWeighted(ov,0.5,v,0.5,0)
cv2.drawContours(v,[c],-1,(200,0,0),4,offset=(-ox,-oy))
print('area',cv2.contourArea(c),'bbox',x,y,w,h,'verts',len(cv2.approxPolyDP(c,2,True)))
cv2.imwrite('outline.png',cv2.resize(v[Y0-pad-oy:Y1+pad-oy,X0-pad-ox:X1+pad-ox],None,fx=0.7,fy=0.7))
