import sys
import cv2,numpy as np,json
g=cv2.imread('base.jpg',0)
X0,Y0,X1,Y1=map(int,sys.argv[1:])
c=g[Y0:Y1,X0:X1]
ink=(c<200).astype(np.uint8)
out=[]
for axis in ('h','v'):
    a=ink if axis=='h' else ink.T
    cc=c if axis=='h' else c.T
    for r in range(a.shape[0]):
        row=a[r]; i=0;n=len(row)
        while i<n:
            if row[i]:
                j=i
                gap=0
                while j<n and (row[j] or (gap<3 and j+1<n)):
                    if row[j]: gap=0
                    else: gap+=1
                    j+=1
                j-=gap
                if j-i>=40:
                    seg=cc[r,i:j]; dark=int(np.median(seg))
                    out.append(dict(ax=axis,p=r+(Y0 if axis=='h' else X0),a=i+(X0 if axis=='h' else Y0),b=j-1+(X0 if axis=='h' else Y0),med=dark,fill=round(float(row[i:j].mean()),2)))
                i=j+1
            else: i+=1
# merge adjacent rows (same line 2px thick): keep the darker
out.sort(key=lambda d:(d['ax'],d['a'],d['p']))
json.dump(out,open('runs.json','w'))
print(len(out))
