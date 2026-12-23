import json,cv2,numpy as np,sys,os,importlib
sys.path.insert(0,os.getcwd());spec=importlib.import_module('spec')
d=json.load(open('truth_main.json'))
g=cv2.imread('base.jpg',0);H,W=g.shape
m=np.zeros((H,W),np.uint8)
for k,pts,n in d['segs']:
    if k in('main','conn'): cv2.polylines(m,[np.round(np.array(pts)).astype(np.int32)],False,255,3)
cs,_=cv2.findContours(m,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
c=max(cs,key=cv2.contourArea)
fill=np.zeros_like(m);cv2.drawContours(fill,[c],-1,255,-1)
v=cv2.cvtColor(g,cv2.COLOR_GRAY2BGR)
ov=v.copy();ov[fill>0]=(180,230,180);v=cv2.addWeighted(ov,0.5,v,0.5,0)
cv2.drawContours(v,[c],-1,(200,0,0),4)
x,y,w,h=cv2.boundingRect(c)
print('area',cv2.contourArea(c),'bbox',x,y,w,h,'verts',len(cv2.approxPolyDP(c,2,True)))
cv2.imwrite('outline.png',cv2.resize(v[spec.ROI[1]-40:spec.ROI[3]+40,spec.ROI[0]-40:spec.ROI[2]+40],None,fx=0.7,fy=0.7))
