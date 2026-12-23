import cv2,numpy as np,sys
def find_views(path,show=None):
    g=cv2.imread(path,0); H,W=g.shape; s=1600/max(H,W)
    sm=cv2.resize(g,(int(W*s),int(H*s)),interpolation=cv2.INTER_AREA)
    b=(sm<180).astype(np.uint8)
    # 枠線と表を消す: 長い直線を除去
    h=cv2.morphologyEx(b,cv2.MORPH_OPEN,cv2.getStructuringElement(cv2.MORPH_RECT,(int(sm.shape[1]*0.45),1)))
    v=cv2.morphologyEx(b,cv2.MORPH_OPEN,cv2.getStructuringElement(cv2.MORPH_RECT,(1,int(sm.shape[0]*0.45))))
    b2=b&~(h|v)
    d=cv2.dilate(b2,np.ones((9,9),np.uint8))
    n,lab,st,_=cv2.connectedComponentsWithStats(d)
    R=[]
    for i in range(1,n):
        x,y,w,hh,a=st[i]
        if w*hh<0.01*sm.size or w>0.9*sm.shape[1] or hh>0.9*sm.shape[0]: continue
        R.append((x/s/W,y/s/H,(x+w)/s/W,(y+hh)/s/H))
    if show:
        c=cv2.cvtColor(sm,cv2.COLOR_GRAY2BGR)
        for x0,y0,x1,y1 in R: cv2.rectangle(c,(int(x0*W*s),int(y0*H*s)),(int(x1*W*s),int(y1*H*s)),(0,0,255),3)
        cv2.imwrite(show,c)
    return R
if __name__=='__main__':
    import os
    for f in sorted(os.listdir('img')):
        if f.endswith('.jpg'): print(f,len(find_views('img/'+f,'img/v-'+f.replace('.jpg','.png'))))
