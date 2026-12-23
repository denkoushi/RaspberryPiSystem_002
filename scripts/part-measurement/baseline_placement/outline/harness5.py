import argparse
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import time
import urllib.request

import cv2
import numpy as np

from harness import Drawing, dump, message, validate


RULES = """機械図面から外形と内部形状の実線を全て抽出。指示のJSONオブジェクト1個だけを返す。
座標は原寸インクだけが根拠。寸法値・縮尺による推算禁止。段・切欠き・窓・長穴・丸み・面取り・細い稜線も残す。
寸法線・補助線・引出線・中心線・破線・ハッチ・文字を除く。8px超の空白は結ばない。閉じるために形を省略しない。"""
VIEWS = """原図と青枠を照合し、部品の投影図を全て選択。各枠の赤い番号を使う。小さい側面図、薄い図、断面図、上下に並ぶ別の投影図も漏らさない。
表題欄・改訂表・表・注記・寸法だけの枠・拡大詳細図は除外。既に外形ごとに自動統合済み。離れた別の投影図を結合しない。
{"views":[{"ids":[1],"name":"front"}]} 1図につき1項目、名前は位置や向きを英字で。同じ外形の一部分ずつに割れた場合だけidsに複数の番号を書く。番号の重複、座標指定は禁止。"""
SPEC = """首図の赤は実測主線、青い番号付きの線は未採用候補。原図と照合し、部品の辺・段差・リブと明確に確認できる青だけを番号で選ぶ。
青は寸法補助線・引出線・中心線・破線の一部の可能性が高い。穴中心を通る線、図外へ続く線、文字や矢印につながる線は選ばない。迷う線も選ばない。
optionsは切り出し内の相対座標。座標回答と赤の削除は禁止。追加がなければ空配列。{"use":[1],"note":"理由"}"""
RECHECK = """各段の左は原図の拡大、右は同じ場所に採用済みの線を赤、未採用の候補を青と番号で重ねたもの。どの青も穴の中心は通らず、少なくとも片端が部品の線につながると実測済み。
1本ずつ左の原図と照合し、部品の外形・段差・くぼみ・溝の実線である番号を選ぶ。寸法補助線・寸法線・引出線・中心線・破線は選ばない。座標は禁止。なければ空配列。{"use":[1],"note":"理由"}"""
FIX = """2枚目は検査画像。青丸が未接続端。残った番号から実際に不足する部品の線だけを追加する。"""
KEYS = dict(H='MAIN_H', V='MAIN_V', A='ARCS', L='LINES', C='HOLE_ADD')


def shape_mask(g):
    ink = (g<200).astype(np.uint8)
    erased = np.zeros_like(ink)
    keep = np.zeros_like(ink)
    for a,cut,ret in [(ink,erased,keep),(ink.T,erased.T,keep.T)]:
        lines = cv2.morphologyEx(a,cv2.MORPH_OPEN,np.ones((1,33),np.uint8))
        for x,y,w,h,_ in cv2.connectedComponentsWithStats(lines)[2][1:].tolist():
            if h>6:
                continue

            def joined(t,d):
                # Continuation around a fillet, or a perpendicular edge at the end.
                if 0<=t+d<a.shape[1] and a[max(0,y-1):y+h+1,t+d].any():
                    return True
                return a[max(0,y-6):y+h+6,max(0,t-3):t+4].any(1).sum()>=h+3

            # Arrow wings flank both sides of a dimension line for several pixels.
            wings = a[max(0,y-4):y,x:x+w].any(0) & a[y+h:y+h+4,x:x+w].any(0)
            arrow = np.convolve(wings,np.ones(14),'valid').max()>=11
            supported = not arrow and w<.9*a.shape[1] and joined(x,-1) and joined(x+w-1,1)
            dst = ret if supported else cut
            dst[y:y+h,x:x+w] = 1

    # Restore crossings, then fill enclosed spaces. Use only supported runs and
    # interiors for grouping so that leaders cannot join separate projections.
    outline = cv2.dilate((ink & (1-erased)) | keep,np.ones((5,5),np.uint8))
    _,labels,stats,_ = cv2.connectedComponentsWithStats(1-outline,connectivity=4)
    area = stats[:,4]
    inside = (area>1000) & (area<g.size*.45) & (stats[:,2:4].min(1)>6)
    inside[0] = False
    return keep | inside[labels].astype(np.uint8)


def bounds(group):
    x,y,r,b = zip(*group)
    return [min(x),min(y),max(r),max(b)]


def overlap(a,b):
    return all(max(a[i],b[i])<=min(a[i+2],b[i+2]) for i in (0,1))


def locate(g):
    def trim(m):
        # Trim long overhangs without losing small steps or thin end faces.
        support = cv2.morphologyEx(m,cv2.MORPH_OPEN,np.ones((49,1),np.uint8))
        u = np.flatnonzero(support.any(0))
        last = m.shape[1]-1
        if not len(u) or np.ptp(u)<.4*last:
            return 0,last
        return (int(u[0]) if u[0]>20 else 0, int(u[-1]) if last-u[-1]>20 else last)

    mask = shape_mask(g)
    joined = cv2.dilate(mask,np.ones((13,13),np.uint8))
    boxes = []
    for x,y,w,h,area in cv2.connectedComponentsWithStats(joined)[2][1:].tolist():
        if max(w,h)<180 or area<8000:
            continue
        x,y,w,h = x+6,y+6,w-12,h-12
        m = mask[y:y+h,x:x+w]
        i,j = trim(m)
        k,l = trim(m.T)
        box = [x+i,y+k,x+j,y+l]
        crop = (g[y+k:y+l+1,x+i:x+j+1]<200).astype(np.uint8)
        # Compare glyph footprints to the connected shape, not the whitespace
        # inside its box. A sparse sheet frame can otherwise swallow whole views.
        glyphs = sum(cw*ch for _,_,cw,ch,n in cv2.connectedComponentsWithStats(crop)[2][1:]
                     if 3<=cw<ch and 9<ch<80 and n>12)
        if glyphs>.1*min(area,crop.size):
            continue
        # A union can reach another fragment. Recheck until disjoint.
        while True:
            other = next((b for b in boxes if overlap(box,b)),None)
            if other is None:
                break
            boxes.remove(other)
            box = bounds([box,other])
        boxes.append(box)
    return sorted(boxes,key=lambda b:(b[1],b[0]))


def overview(g, boxes, path):
    scale = 1200/max(g.shape)
    small = cv2.resize(cv2.erode(g,np.ones((2,2),'uint8')),None,fx=scale,fy=scale,interpolation=cv2.INTER_AREA)
    pic = cv2.cvtColor(small,cv2.COLOR_GRAY2BGR)
    for i in range(500,max(g.shape),500):
        a = int(scale*i)
        for pt in [(a,18),(0,a)]:
            cv2.putText(pic,str(i),pt,0,.48,(150,100,0),1,cv2.LINE_AA)
        pic[a:a+1,::6] = pic[::6,a:a+1] = (200,140,40)
    for i,box in enumerate(boxes,1):
        x,y,r,b = [round(t*scale) for t in box]
        cv2.rectangle(pic,(x,y),(r,b),(240,100,0),2)
        cv2.putText(pic,str(i),(max(0,x-15),max(20,y-3)),0,.76,(0,0,230),2,cv2.LINE_AA)
    cv2.imwrite(str(path),pic)


def candidates(p,g,roi):
    x,y,r,b = roi
    data = json.loads((p/'runs.json').read_text())
    result = {}
    for axis,m,u,v in [('H',g[y:b,x:r],x,y), ('V',g[y:b,x:r].T,y,x)]:
        rows = [(d['p'],d['a'],d['b']) for d in data if d['ax']==axis.lower() and d['fill']>=.94]
        # runs.py starts at length 40. Also retain short continuous step edges.
        ink = (m<200).astype('uint8')
        opened = cv2.morphologyEx(ink,cv2.MORPH_OPEN,np.ones((1,9),'uint8'))
        for a,t,w,h,_ in cv2.connectedComponentsWithStats(opened)[2][1:].tolist():
            if 9<=w<40 and h<=5 and a>1 and a+w<m.shape[1]-1:
                if any(d['ax']!=axis.lower() and min(abs(d['p']-u-a),abs(d['p']-u-a-w+1))<=4 and
                       min(abs(d['a']-t-v),abs(d['b']-t-v))<=6 for d in data):
                    rows.append((v+t+h//2,u+a,u+a+w-1))
        keep = []
        for t,a,z in sorted(rows,key=lambda row:row[1]-row[2]):
            if not any(abs(t-i)<=3 and a>=j-4 and z<=k+4 for i,j,k in keep):
                keep.append([t,a,z])
        for i,row in enumerate(sorted(keep),1):
            result[axis+str(i)] = row
    return result


def proposal(roi,pool):
    # A run reaching the crop boundary often includes an extension line.
    # Look for two matching ends of a slot before discarding the overhang.
    x,y,r,b = roi
    chosen = {}
    for key,(t,a,z) in pool.items():
        horiz = key[0]=='H'
        low,high = (x,r) if horiz else (y,b)
        if a<=low+1 or z>=high-2:
            cross = [(u,min(abs(i-t),abs(j-t))) for k,(u,i,j) in pool.items()
                     if k[0]!=key[0] and i>=(y if horiz else x)+2 and
                     j<(b if horiz else r)-2 and j-i>26 and a-16<=u<=z+16]
            ends = sorted((u,d) for u,d in cross if d<=15)
            pairs = [(i+d,j-e) for i,d in ends for j,e in ends
                     if j-i>40 and abs(d-e)<=4 and min(abs(i-a),abs(j-z))<=16 and max(d,e)<14
                     and not any(k[0]==key[0] and abs(q-t)<=2 and min(abs(l-z),abs(n-a))<=10
                                 for k,(q,l,n) in pool.items() if k!=key)]
            if not pairs:
                continue
            a,z = max(pairs,key=lambda ij:ij[1]-ij[0])
            pool[key] = [t,max(a,pool[key][1]),min(z,pool[key][2])]
        chosen[key] = pool[key]
    result = {}
    for key,(t,a,z) in chosen.items():
        same = [(i,j) for k,(u,i,j) in chosen.items() if k[0]==key[0] and abs(t-u)<=2
                and abs(j-i-z+a)<=4]
        # Repeated dashes on one axis.
        if z-a<39 and sum(k[0]==key[0] and abs(i-a)<=2 and abs(j-z)<=2
                          for k,(u,i,j) in chosen.items())>=4 and not any(
                abs(u-t)<=2 and abs(i-a)<=2 and j-i>100 for k,(u,i,j) in chosen.items() if k[0]!=key[0]):
            continue
        if len(same)>=3 and z-a<.45*(max(j for i,j in same)-min(i for i,j in same)):
            continue
        if sum(k[0]==key[0] and abs(t-u)<=2 for k,(u,i,j) in pool.items())>=4 and z-a<200 and not any(
                k[0]==key[0] and abs(t-u)<=2 and j-i>200 for k,(u,i,j) in pool.items()):
            continue
        cross = [(u,i,j) for k,(u,i,j) in chosen.items() if k[0]!=key[0]]
        def touches(end,d):
            return any(abs(u-end)<=d and i-d<=t<=j+d for u,i,j in cross)
        if (any(k[0]==key[0] and abs(u-t)<=2 and 5<a-j<14 for k,(u,i,j) in chosen.items())
            and any(k[0]==key[0] and abs(u-t)<=2 and 5<i-z<14 for k,(u,i,j) in chosen.items())
            and not touches(a,4) and not touches(z,4)):
            continue
        if z-a<39 and not touches(z,3) and any(k[0]==key[0] and abs(u-t)<=2 and abs(j-a)<=10 and j-i>60
                          for k,(u,i,j) in pool.items()):
            continue
        if 39<=z-a<60 and not touches(a,4) and not touches(z,4) and any(
                a<u<z and i<t<j for u,i,j in cross):
            continue
        if z-a<11 and any(u!=t and abs(u-t)<=10 and j-i>=40 and i-10<=a<=j+10
                          for k,(u,i,j) in chosen.items() if k[0]==key[0]):
            continue
        if z-a<39:
            if not (touches(a,12) and touches(z,12)) and not (touches(z,3) and z-a>=12) and not (touches(a,3) and (z-a>=12 or
                    any(abs(u-t)<=10 and min(abs(i-z),abs(j-z))<10 for k,(u,i,j) in chosen.items()
                        if k[0]==key[0] and u!=t))):
                continue
        elif not (touches(a,32) or touches(z,32) or any(
                k[0]==key[0] and abs(t-u)<=12 and min(abs(i-z),abs(j-a))<=12
                for k,(u,i,j) in chosen.items()) or any(
                k[0]==key[0] and 8<=abs(t-u)<=120 and abs(i-a)<7 and abs(j-z)<7
                for k,(u,i,j) in chosen.items())):
            continue
        result[key] = [t,a,z]
    return result


def preview(p,g,roi,lines):
    x,y,r,b = roi
    pic = cv2.cvtColor(g[y:b,x:r],cv2.COLOR_GRAY2BGR)
    for k,row in lines.items():
        if k[0]=='H':
            t,a,z = row
            cv2.line(pic,(a-x,t-y),(z-x,t-y),(0,0,250),2)
        elif k[0]=='V':
            t,a,z = row
            cv2.line(pic,(t-x,a-y),(t-x,z-y),(0,0,250),2)
        else:
            i,j,w = row[:3]
            a,z = row[3:] if len(row)==5 else (0,360)
            cv2.ellipse(pic,(i-x,j-y),(w,w),0,a,z,(0,0,250),2)
    cv2.imwrite(str(p/'proposal.png'),pic)


def curves(g,roi,lines):
    x,y,r,b = roi
    crop = cv2.GaussianBlur(g[y:b,x:r],(3,3),.8)
    ink = (g<200).astype('uint8')
    near = cv2.dilate(ink,np.ones((3,3),'uint8'))
    arcs, circles = [], []
    angle = np.radians(np.arange(360))
    cos,sin = np.cos(angle),np.sin(angle)

    # A diameter glyph has a single short stroke through the centre,
    # projecting on both sides and stopping just outside the ring.
    def diameter(i,j,t):
        if min(i-x,r-i-1,j-y,b-j-1)<2.5*t:
            return False
        d = np.arange(-int(2.3*t),int(2.3*t)+1)
        xx = np.rint(i+cos[:180,None]*d).astype(int)
        yy = np.rint(j+sin[:180,None]*d).astype(int)
        through = abs(d)<=1.55*t
        ends = abs(d)>=2.1*t
        solid = near[yy,xx][:,through].all(1) & (ink[yy,xx][:,through].mean(1)>.8)
        cross = near[yy,xx][:,abs(d)<.8*t].mean(1)>.75
        return np.any(solid & ~np.roll(cross,90) & ~near[yy,xx][:,ends].any(1))

    # Hough gives approximate centers. Search actual ink for concentric rings
    # and separate the visible portions of interrupted large arcs.
    half = min(crop.shape)//2
    for lo,hi in [(17,45),(46,min(350,half)),(351,half)]:
        if hi<=lo or min(crop.shape)<lo*2:
            continue
        found = cv2.HoughCircles(crop,cv2.HOUGH_GRADIENT,1,15,param1=100,param2=40 if lo>350 else 24,
                                 minRadius=lo,maxRadius=hi)
        if found is None:
            continue
        for u,v,w in np.rint(found[0,:120]).astype(int).tolist():
            u,v = u+x,v+y
            limit = min(u-x,r-u-1,v-y,b-v-1,2*w)
            if limit<w-2:
                continue
            def profile(i,j,rad):
                return ink[np.rint(j+sin*rad).astype(int),np.rint(i+cos*rad).astype(int)]
            if not np.max([profile(u,v,t).mean() for t in range(w-3,min(w+4,limit+1))])>.34:
                continue
            _,i,j = max((profile(a,c,t).sum(),a,c) for a in range(u-2,u+3)
                        for c in range(v-2,v+3) for t in range(w-3,min(w+4,limit+1)))
            radii = np.arange(max(15,w//2),limit-1)
            scores = profile(i,j,radii[:,None]).mean(1)
            kept = []
            for idx in np.argsort(-scores):
                t = int(radii[idx])
                if scores[idx]<.35 or any(abs(q-t)<4 for q in kept):
                    continue
                kept.append(t)
                hit = near[np.rint(j+sin*t).astype(int),np.rint(i+cos*t).astype(int)]
                if hit.all():
                    if t<=45 and diameter(i,j,t):
                        continue
                    if not any(max(abs(i-a),abs(j-c),abs(t-w))<=2 for a,c,w in circles):
                        circles.append([i,j,t])
                elif t>=40 and scores[idx]>.47:
                    for start in np.where((hit==1)&(np.roll(hit,1)==0))[0]:
                        length = int(np.argmin(np.roll(hit,-start)))
                        if length>=55:
                            arcs.append([i,j,t,int(start),int(start)+length-1])

    # Tangent arcs between perpendicular runs and between parallel slot sides.
    hs = [row for k,row in lines.items() if k.startswith('H') and row[2]-row[1]>=32]
    vs = [row for k,row in lines.items() if k.startswith('V') and row[2]-row[1]>=32]
    def supported(i,j,t,start,end):
        a = np.arange(start,end+1)%360
        xx,yy = np.rint(i+t*cos[a]).astype(int),np.rint(j+t*sin[a]).astype(int)
        return (xx.min()>=x and xx.max()<r and yy.min()>=y and yy.max()<b and
                near[yy,xx].all() and ink[yy,xx].mean()>.42)

    for h,l,z in hs:
        for v,m,n in vs:
            dx,dy = (l-v if v<l else v-z), (m-h if h<m else h-n)
            if not (3<=dx<=60 and 3<=dy<=60 and abs(dx-dy)<=10):
                continue
            start = {(True,True):180,(True,False):90,(False,True):270,(False,False):0}[v<l,h<m]
            for t in range((dx+dy)//2+10,max(5,min(dx,dy)-3),-1):
                i,j = v+(t if v<l else -t),h+(t if h<m else -t)
                if supported(i,j,t,start,start+90):
                    arcs.append([i,j,t,start,start+90])
                    break
    for rows,ends in [(vs,(180,0)),(hs,(90,270))]:
        for a,*aa in rows:
            for c,*cc in rows:
                if not 20<=c-a<=200:
                    continue
                for f,k,start in zip(aa,cc,ends):
                    if abs(f-k)>6:
                        continue
                    i,j,t = (a+c)//2,(f+k)//2,(c-a)//2
                    if rows is hs:
                        i,j = j,i
                    best = next(([i+di,j+dj,t+dt,start,start+180]
                                 for offset in range(10)
                                 for di,dj in ([(d,offset if start==180 else -offset) for d in (0,1,-1)]
                                               if rows is vs else [(offset if start==90 else -offset,d) for d in (0,1,-1)])
                                 for dt in (0,1,-1)
                                 if supported(i+di,j+dj,t+dt,start,start+180)),None)
                    if best:
                        arcs.append(best)
    for label,items in [('A',arcs),('C',circles)]:
        for idx,row in enumerate(items,1):
            lines[label+str(idx)] = row


def tiles(p, base, roi):
    x,y,r,b = roi
    paths,origins = [],[]
    for j in range(y,b,1150):
        for i in range(x,r,1150):
            path = p/f'tile_{i}_{j}.png'
            base.crop((i,j,min(i+1200,r),min(j+1200,b))).save(path)
            paths.append(path)
            origins.append([i,j])
    return paths,origins


def strokes(g,thick=False):
    # Retain repeated straight edges. At a crop boundary, look for the
    # junction where a dimension extension starts, ignoring plain crossings.
    ink = (g<200).astype('uint8')
    lines = []
    # A close crop can leave less than the usual border around the part.
    # Measure clearance from long, solid bands that stop inside the crop.
    clearance = 24
    bands_by_axis = []
    for a,m,step in [(g,ink,1),(g.T,ink.T,-1)]:
        opened = cv2.morphologyEx(m,cv2.MORPH_OPEN,np.ones((1,35 if thick else 19),'uint8'))
        bands = cv2.connectedComponentsWithStats(opened)[2][1:].tolist()
        bands_by_axis.append((a,m,step,bands))
        for l,t,n,k,_ in bands:
            if (k<=5 and n>=a.shape[1]//4 and l>1 and l+n<a.shape[1]-1 and
                    (a[t:t+k,l:l+n].min(0)<48).mean()>.9):
                clearance = min(clearance,max(6,min(t,len(a)-t-k)))
    for a,m,step,bands in bands_by_axis:
        for l,t,n,k,_ in bands:
            margin = 8 if n>=a.shape[1]//2 else 24
            # Short heavy bands near the border include dashes and centre marks.
            if not thick or n>=a.shape[1]//4:
                margin = min(margin,clearance)
            if k>5 or not margin<=t<len(a)-margin:
                continue
            # Two superposed dark rows can be a solid edge and dashes
            # on the next scan line. Separate them before tracing the ends.
            if k==2 and np.count_nonzero((a[t:t+k,l:l+n]<48).all(0))>n//3:
                spans = []
                for z in (t,t+1):
                    edges = np.flatnonzero(np.diff(np.r_[False,a[z,l:l+n]<48,False]))
                    spans.extend((int(b-s),z,l+int(s)) for s,b in edges.reshape(-1,2))
                n,t,l = max(spans)
                if n<19:
                    continue
                k = 1
            r = l+n-1
            if thick:
                # Follow the middle of a solid band, not the outer scan
                # line of a circle or a fillet. Handle overhangs below.
                y = t+k//2
                edge = min(13,margin)
                if l>=edge and r<m.shape[1]-edge and k>=2 and m[y,l:r+1].mean()>.9:
                    lines.append(((l,y)[::step],(r,y)[::step]))
                elif k>=2 and (l==0 or r==m.shape[1]-1) and n>=80:
                    # One tangent continues as a witness line. Use the opposite
                    # side for its span, then require actual turns in network().
                    for u,v,w,h,_ in bands:
                        if (h>=2 and w>=80 and u>12 and u+w<m.shape[1]-12 and
                                abs(t-v)>40 and min(abs(l-u),abs(r-u-w+1))<=5 and
                                m[y,u:u+w].all()):
                            lines.append(((u,y)[::step],(u+w-1,y)[::step]))
                            break
                continue
            row = a[t:t+k,l:r+1].min(0)
            dark = cv2.morphologyEx((row<48).astype('uint8')[None,:],cv2.MORPH_OPEN,np.ones((1,13),'uint8'))
            idx = np.flatnonzero(dark)
            i,j = 0,n-1
            if len(idx) and not (l<5 and r>=m.shape[1]-5):
                if idx[0]>9 and (l<5 or row[:idx[0]].mean()>65 and idx[0]>14):
                    i = int(idx[0])
                if idx[-1]<n-10 and (r>=m.shape[1]-5 or row[idx[-1]+1:].mean()>65 and idx[-1]<n-15):
                    j = int(idx[-1])
            if l<5 or r>=m.shape[1]-5:
                def branches(block):
                    return cv2.dilate(block,np.ones((1,5),'uint8')).all(0)
                up = branches(m[t-4:t-1,l:r+1])
                down = branches(m[t+k+1:t+k+4,l:r+1])
                side = [int(u) for u in np.flatnonzero(up ^ down) if clearance<=l+u<m.shape[1]-clearance]
                if l<5 and i==0:
                    i = side[0]+2 if side else n
                if r>=m.shape[1]-5 and j==n-1:
                    j = side[-1]-2 if side else -1
            if (l<5 or r>=m.shape[1]-5) and j-i<65 and max((m[t-6:t+k+6,z-4:z+5].sum()
                    for z in (l+i,l+j) if 5<=z<m.shape[1]-5),default=0)>50:
                continue
            if j-i<9 or min(l+i,m.shape[1]-1-l-j)<min(20,margin):
                continue
            y = int(np.argmin(a[t:t+k,l+i:l+j+1].mean(1)))+t
            # A short cropped remnant with different stroke weight from
            # a solid one-pixel edge is often a centre mark or dimension.
            if ((l<5 and i>0 and (m[y,:l+i]).all()) or (r>=m.shape[1]-5 and (m[y,l+j:]).all())) and j-i<90:
                strength = np.median((255-a[y-1:y+2,l+i:l+j+1]).sum(0))
                if (strength<215 or strength>275) and l+i>36 and l+j<m.shape[1]-36:
                    continue
            lines.append(((l+i,y)[::step],(l+j,y)[::step]))
    if thick:
        widths = [k for a,_,_,bands in bands_by_axis for _,_,n,k,_ in bands
                  if 2<=k<=5 and n>=a.shape[1]//4]
        return sloping_edges(g,ink,lines,5*np.median(widths or [2]))
    # Repeated slots interrupt a common side at successive corners.
    # Only span tiny breaks flanked by perpendicular stroke ends.
    for step in (1,-1):
        runs = sorted((y,x,u) for a,b in lines for (x,y),(u,v) in [(a[::step],b[::step])] if y==v)
        tips = [p[::step] for a,b in lines if a[::step][0]==b[::step][0] for p in (a,b)]
        groups = []
        for t,i,j in runs:
            if (not groups or groups[-1][-1][0]!=t or not 1<i-groups[-1][-1][2]<=4 or
                    not any(abs(u-i)<=6 and abs(v-t)<=6 for u,v in tips)):
                groups.append([])
            groups[-1].append((t,i,j))
        for group in groups:
            if len(group)>=4 and sum(j-i>=50 for t,i,j in group)>=2:
                t,start,_ = group[0]
                for _,i,j in group:
                    lines.remove(((i,t)[::step],(j,t)[::step]))
                lines.append(((start,t)[::step],(group[-1][2],t)[::step]))
    return sloping_edges(g,ink,lines)


def full_length(ink,s):
    # The transform stops partway along a long stroke and is a fraction of a
    # degree off. Refit to the ink around it, then follow the ink to the ends.
    p,q = np.array(s[:2],float),np.array(s[2:],float)
    for _ in range(6):
        d = (q-p)/np.linalg.norm(q-p)
        side = np.array([-d[1],d[0]])
        along = np.arange(0,np.linalg.norm(q-p))[:,None,None]
        pts = p+along*d+np.arange(-2,3)[None,:,None]*side
        x,y = np.rint(pts).astype(int).reshape(-1,2).T
        ok = (x>=0)&(y>=0)&(x<ink.shape[1])&(y<ink.shape[0])
        x,y = x[ok],y[ok]
        hit = np.unique(np.stack([x,y],1)[ink[y,x]>0],axis=0).astype(float)
        if len(hit)<20:
            return s
        vx,vy,cx,cy = cv2.fitLine(hit.astype('float32'),cv2.DIST_HUBER,0,.01,.01).ravel().astype(float)
        c,e = np.array([cx,cy]),np.array([vx,vy])
        if e@d<0:
            e = -e
        ends = []
        for sign,t in ((-1,(p-c)@e),(1,(q-c)@e)):
            reach = t+sign*np.arange(0,max(ink.shape))
            i,j = np.rint(c+reach[:,None]*e).astype(int).T
            ok = (i>=0)&(j>=0)&(i<ink.shape[1])&(j<ink.shape[0])
            on = np.zeros(len(reach),bool)
            on[ok] = ink[j[ok],i[ok]]>0
            stop = len(on) if on.all() else int(np.argmin(on))
            ends.append(c+reach[max(0,stop-1)]*e)
        done = np.abs(ends[0]-p).max()<1 and np.abs(ends[1]-q).max()<1
        p,q = ends
        if done or np.linalg.norm(q-p)<20:
            break
    return [int(round(z)) for z in (*p,*q)]


def sloping_edges(g,ink,lines,turn=None):
    # Long sloping edges (ribs, chamfers). Do not take leaders running off the page.
    # In heavy linework, require a measured straight side at both turns.
    if turn is not None:
        tips = [p for s in lines for p in s]
    loose = []
    slants = cv2.HoughLinesP(ink,1,np.pi/720,42,minLineLength=55,maxLineGap=2)
    if slants is not None:
        used = np.zeros_like(ink)
        near = cv2.dilate(ink,np.ones((3,3),'uint8'))
        slants = slants.reshape(-1,4).tolist()
        if turn is not None:
            slants = [full_length(ink,s) for s in slants]
            plain = clean_hatching(g,turn/5)
        for x,y,u,v in sorted(slants,key=lambda s:-max(abs(s[0]-s[2]),abs(s[1]-s[3]))):
            if min(abs(x-u),abs(y-v))<12 or min(x,y,u,v)<16 or max(x,u)>=g.shape[1]-16 or max(y,v)>=g.shape[0]-16:
                continue
            held = turn is None or all(any(max(abs(i-a),abs(j-b))<=turn for a,b in tips)
                                       for i,j in ((x,y),(u,v)))
            xx,yy = np.rint(np.linspace([x,y],[u,v],max(abs(x-u),abs(y-v))+1)).astype(int).T
            if used[yy,xx].mean()>.2 or ink[yy,xx].mean()<.6:
                continue
            if not near[yy,xx].all() or (turn is not None and (plain[yy,xx]!=g[yy,xx]).mean()>.5):
                continue
            def continues(p,q):
                points = np.linspace(p,q, len(xx))[:12]
                ex,ey = np.rint(2*np.array(p)-points).astype(int).T
                return near[ey,ex].all() and ink[ey,ex].mean()>.55
            def corner(p):
                return any(min(max(abs(p[0]-a),abs(p[1]-b)) for a,b in s)<10 for s in lines)
            if turn is None and not (corner((x,y)) and corner((u,v))) and abs(abs(x-u)-abs(y-v))>3 and (continues((x,y),(u,v)) or continues((u,v),(x,y))):
                continue
            # Repeated parallel strokes at regular offsets are hatching.
            dx,dy = (v-y)/np.hypot(v-y,u-x), (x-u)/np.hypot(v-y,u-x)
            if max(abs(x-u),abs(y-v))<120 and sum(near[np.clip(yy+round(d*dy),0,len(g)-1),
                        np.clip(xx+round(d*dx),0,g.shape[1]-1)].mean()>.55
                   for d in range(-50,51,2) if abs(d)>6)>=3:
                continue
            cv2.line(used,(x,y),(u,v),1,4)
            (lines if held else loose).append(((x,y),(u,v)))
    # A side between rounded corners stops short of the straight runs.
    # Accept it when a measured arc carries an end into another side and the
    # other end is joined too; leaders have no such arc.
    while loose:
        arcs = fillets(g,lines+loose)[len(lines):]
        links = connections(g,lines+loose)[len(lines):]
        kept = []
        for s,arc,link in zip(loose,arcs,links):
            firm = [bool(path) or any(max(abs(i-a),abs(j-b))<=turn for a,b in tips) for (i,j),path in zip(s,arc)]
            # Past a small step the ink itself has to lead on to a side.
            if any(map(bool,arc)) and all(f or path for f,path in zip(firm,link)):
                kept.append(s)
        if len(kept)==len(loose):
            break
        loose = kept
    return lines+loose


def bow(g,s):
    # How far the middle of the stroke stands off its own chord, in pixels.
    # A piece of a circle read as a straight run bends; a side does not.
    (x,y),(u,v) = s
    n = int(np.hypot(u-x,v-y))
    if n<16:
        return 0.
    dx,dy = (u-x)/n,(v-y)/n
    t,k = np.arange(3,n-2),np.arange(-5,6)
    xx = (x+t[:,None]*dx-k*dy).astype('float32')
    yy = (y+t[:,None]*dy+k*dx).astype('float32')
    dark = 255.-cv2.remap(g,xx,yy,cv2.INTER_LINEAR,borderValue=255)
    # Leave out the places where another stroke crosses or touches.
    ok = (dark[:,[0,1,-2,-1]]<60).all(1)&(dark.sum(1)>100)
    if ok.sum()<12:
        return 0.
    mid = (dark[ok]*k).sum(1)/dark[ok].sum(1)
    return float(abs(np.polyfit(t[ok]/n-.5,mid,2)[0])/4)


def fillets(g,lines):
    # Two straight sides fix a rounded corner: its centre and radius follow
    # from the tangent length. Accept only unbroken ink along that arc, of
    # whatever size, so a dashed corner or a passing curve does not qualify.
    ink = (g<200).astype('uint8')
    near = cv2.dilate(ink,np.ones((3,3),'uint8'))
    seg = np.array(lines,float).reshape(-1,2,2)
    ends = np.concatenate([seg[:,0],seg[:,1]])
    out = np.concatenate([seg[:,0]-seg[:,1],seg[:,1]-seg[:,0]])
    size = np.linalg.norm(out,axis=1)
    out /= np.maximum(size,1)[:,None]
    n = len(seg)
    # The bend has to amount to a circle that fits on the sheet; a long side
    # half a pixel off, or running into its fillet, is still a side.
    straight = np.array([b<=.65 or (x-u)**2+(y-v)**2>8*b*1000 for (x,y),(u,v) in lines
                         for b in [bow(g,((x,y),(u,v)))]],bool)
    straight = np.r_[straight,straight]
    found = {}
    for i,(p,d) in enumerate(zip(ends,out)):
        gap = ends-p
        cross = d[0]*out[:,1]-d[1]*out[:,0]
        safe = np.where(abs(cross)<.3,1,cross)
        # Signed distances from both ends to the intersection of the sides.
        a = (gap[:,0]*out[:,1]-gap[:,1]*out[:,0])/safe
        b = (gap[:,0]*d[1]-gap[:,1]*d[0])/safe
        turn = np.arccos(np.clip(-(out@d),-1,1))
        ok = (abs(cross)>=.3)&(turn<2.4)&(np.minimum(a,b)>8)&(np.maximum(a,b)<.5*max(g.shape))&(abs(a-b)<50)&straight&straight[i]
        for j in np.flatnonzero(ok):
            if j<=i or j%n==i%n:
                continue
            corner,e = p+a[j]*d,out[j]
            half = np.tan(turn[j]/2)
            for t in np.arange(max(a[j],b[j])-3,max(a[j],b[j])+50):
                r = t/half
                slack = 2*np.sqrt(r)+5
                if t-min(a[j],b[j])>slack or t>=min(size[i]+a[j],size[j]+b[j]):
                    break
                if r<12:
                    continue
                # Bezier weights of a circular arc between the tangent points.
                u = np.linspace(0,1,int(r*turn[j])+2)[:,None]
                w = np.cos(turn[j]/2)
                k = (1-u)**2+2*w*u*(1-u)+u**2
                pts = ((1-u)**2*(corner-t*d)+2*w*u*(1-u)*corner+u**2*(corner-t*e))/k
                x,y = np.rint(pts).astype(int).T
                if min(x.min(),y.min())<0 or x.max()>=g.shape[1] or y.max()>=g.shape[0]:
                    continue
                if near[y,x].mean()>.97 and ink[y,x].mean()>.6:
                    path = list(dict.fromkeys(zip(x.tolist(),y.tolist())))
                    score = ink[y,x].mean()
                    for key,row in ((i,path[::-1]),(j,path)):
                        if key not in found or score>found[key][0]:
                            found[key] = score,row
    return [(found.get(i,(0,[]))[1],found.get(i+n,(0,[]))[1]) for i in range(n)]


def connections(g,lines,backtrack=6,excluded=None):
    # Walk on original ink only. Start in the outward half-plane so an
    # unrelated crossing partway down a witness line cannot serve as its end.
    ink = g<200
    owner = np.zeros(g.shape,'int32')
    for i,(a,b) in enumerate(lines,1):
        cv2.line(owner,a,b,i,1)
    def trace(i,start,back):
        x,y = start
        dx,dy = x-back[0],y-back[1]
        limit = -backtrack*max(abs(dx),abs(dy))
        # If the run was trimmed at a fork, do not extend it straight
        # back onto a dimension line crossing the next feature.
        extension = False
        if dx==0 or dy==0:
            m,t,z,sign = (ink,y,x,dx) if dy==0 else (ink.T,x,y,dy)
            extension = m[t,:z].all() if sign<0 else m[t,z+1:].all()
        queue = [start]
        prev = {start:None}
        for u,v in queue:
            if max(abs(x-u),abs(y-v))>85 or not (1<=u<g.shape[1]-1 and 1<=v<g.shape[0]-1):
                continue
            for j in range(v-1,v+2):
                for k in range(u-1,u+2):
                    pt = k,j
                    other = owner[j,k]
                    if other and other!=i:
                        path = [pt]
                        p = (u,v)
                        while p is not None:
                            path.append(p)
                            p = prev[p]
                        if extension and len(path)>10 and (abs(k-x) if not dx else abs(j-y))<3:
                            continue
                        if len(path)>26:
                            poly = cv2.approxPolyDP(np.array(path,dtype=np.int32),1.6,False)[:,0]
                            lengths = np.linalg.norm(np.diff(poly,axis=0),axis=1)
                            # A straight chamfer has a longer Euclidean length
                            # than its pixel walk. Keep the tight limit on bends.
                            diagonal = len(poly)==2 and min(abs(k-x),abs(j-y))>=.55*max(abs(k-x),abs(j-y))
                            if max(lengths)>(78 if diagonal else 46 if len(path)>75 else 36) or sum(lengths)>130 or sum(lengths)>1.85*np.hypot(k-x,j-y):
                                continue
                        if excluded is not None and len(path)>8 and sum(excluded[j,k] for k,j in path)>.5*len(path):
                            return []
                        return path
                    if pt not in prev and ink[j,k] and (k-x)*dx+(j-y)*dy>=limit:
                        queue.append(pt)
                        prev[pt] = u,v
        return []
    paths = [(trace(i,a,b),trace(i,b,a)) for i,(a,b) in enumerate(lines,1)]
    return [(p or c,q or d) for (p,q),(c,d) in zip(paths,fillets(g,lines))] if lines else paths


def network(g,lines):
    # Seed with mutually supported edges. Retain the other runs for
    # open-feature recovery and numbered review in select().
    while lines:
        paths = connections(g,lines)
        keep = [s for s,(p,q) in zip(lines,paths) if p and q]
        if len(keep)==len(lines):
            break
        lines = keep
    return lines


def rounded_sides(g,lines):
    # A dimension extension can run straight on from a tangent point.
    # Recover the side between two measured quarter turns of the same radius.
    for step,m in [(1,g),(-1,g.T)]:
        ink = (m<200).astype('uint8')
        near = cv2.dilate(ink,np.ones((3,3),'uint8'))
        sides = cv2.morphologyEx(ink,cv2.MORPH_OPEN,np.ones((49,1),'uint8'))
        turns = []
        angles = np.linspace(0,np.pi/2,140)
        for a,b in lines:
            (x,y),(u,v) = a[::step],b[::step]
            if y!=v or u-x<80:
                continue
            for end,sign in [(x,-1),(u,1)]:
                for dy in (-1,1):
                    if not 0<=y+dy*50<len(m):
                        continue
                    for offset in range(8,85):
                        t = end+sign*offset
                        if not 4<t<m.shape[1]-4:
                            break
                        mid = y+dy*(offset+25)
                        if not 0<=mid<len(m) or not sides[mid,t]:
                            continue
                        for radius in range(offset+22,offset+5,-1):
                            if not 0<=y+dy*radius<len(m):
                                continue
                            ys = np.rint(y+dy*radius*(1-np.cos(angles))).astype(int)
                            xs = np.rint(t+sign*radius*(np.sin(angles)-1)).astype(int)
                            if near[ys,xs].all() and ink[ys,xs].mean()>.7:
                                turns.append((t,y+dy*radius,dy,radius))
                                break
        for t,i,d,w in turns:
            for z,j,e,q in turns:
                if d!=1 or e!=-1 or j-i<40 or abs(t-z)>5 or abs(w-q)>6:
                    continue
                col = max(range(t-3,t+4),key=lambda c:(ink[i:j,c].sum(),ink[i:j,c-1:c+2].sum()))
                if not ink[i:j+1,col].all() or any(abs(x-col)<=4 and x==u and y<=i+15 and v>=j-15
                        for a,b in lines for (x,y),(u,v) in [(a[::step],b[::step])]):
                    continue
                lines.append(((col,i)[::step],(col,j)[::step]))


def extension(g,s):
    (x,y),(u,v) = s
    if x!=u and y!=v:
        return False
    m,t,l,r = (g,y,x,u) if y==v else (g.T,x,y,v)
    if min(t,len(m)-t)<40:
        return False
    strip = m[t-1:t+2].min(0)
    for i,j,extra in [(l,r,strip[r+1:]),(r,l,strip[:l])]:
        if not (extra<200).all():
            continue
        # The contour itself can coincide with a finer extension.
        # Keep the solid part up to the measured weight change.
        weight = (255-m[t-1:t+2]).sum(0)
        outside = weight[r+1:] if j==r else weight[:l]
        if len(outside) and np.median(weight[l:r])>np.median(outside)+120:
            continue
        # A witness line crosses the outline and ends at a T, often
        # opposite a hole centre. A fillet turns away on just one side.
        def crosses(z):
            q = m[t-6:t+7,z-5:z+6]<200
            return (q[:4].all(0)&q[-4:].all(0)).any()
        # A small hole or mark just beyond the inner end.
        for c in range(7,23):
            z = i-c if i<j else i+c
            if z<10 or z+10>=m.shape[1]:
                continue
            if ((m[t-6:t+7,z-1:z+2]<200).any(1).sum()>=10 and
                    (strip[z-6:z+7]<200).sum()>=10 and (strip[min(i,z):max(i,z)]>=200).any()):
                return True
        if crosses(i) and (crosses(j) or np.median(strip[l:r])>60):
            return True
    return False


def arrow(g,s):
    (x,y),(u,v) = s
    if x!=u and y!=v:
        return False
    m,t,l,r = (g,y,x,u) if y==v else (g.T,x,y,v)
    q = m[t-5:t+6,l:r+1]<200
    wings = q[:4].any(0)&q[7:].any(0)
    return np.convolve(wings,np.ones(12),'valid').max()>=9


def dimension(g,s):
    # An arrowhead at both ends, its two wings closing on the tip: the line
    # measures the part, however well it meets the sides.
    (x,y),(u,v) = s
    if x!=u and y!=v:
        return False
    m,t,l,r = (g<200,y,x,u) if y==v else ((g<200).T,x,y,v)
    if r-l<40 or not 14<=t<len(m)-14:
        return False
    d = np.arange(10,29)
    def head(tip,step):
        for shift in range(-3,8):
            z = tip+step*(shift+d)
            if z.min()<0 or z.max()>=m.shape[1]:
                continue
            for slope in np.arange(.14,.46,.04):
                k = np.rint(slope*d).astype(int)
                if all((m[t+e*k,z]|m[t+e*k-1,z]|m[t+e*k+1,z]).all() for e in (1,-1)):
                    # Open towards the shaft, not a solid band or lettering.
                    far = z[-1]+step*4
                    return 0<=far<m.shape[1] and not m[[t-13,t+13]][:,z].any()
        return False
    return head(l,1) and head(r,-1)


def witness(g,s):
    # A witness line stops just short of the part and runs clear of it at the
    # other end. A part edge is joined to its neighbour at one end at least.
    (x,y),(u,v) = s
    if x!=u and y!=v:
        return False
    m,t,l,r = (g<200,y,x,u) if y==v else ((g<200).T,x,y,v)
    n = m.shape[1]
    if not 6<t<len(m)-7:
        return False
    def turns(q,z):
        # A stroke leaving sideways, not a parallel line a few rows away.
        z = slice(max(0,z-3),z+4)
        return q[t-6:t-1,z].any(1).all() or q[t+2:t+7,z].any(1).all()
    def goes_on(q,z,step):
        # A fillet leaves the row gradually, so follow the ink from the tip.
        part = q[t-6:t+7,max(0,z-2):z+9] if step>0 else q[t-6:t+7,max(0,z-8):z+3][:,::-1]
        labels = cv2.connectedComponents(part.astype('uint8'),connectivity=8)[1]
        own = set(labels[5:8,:3].ravel().tolist())-{0}
        return part.shape[1]<7 or np.isin(labels[:,6:],list(own)).any()
    def fillet(q,z):
        # An edge ends in a curve on one side; other strokes cross over.
        part = q[:,max(0,z[0]):z[1]]
        return part[t-6:t-1].any(1).all()!=part[t+2:t+7].any(1).all()
    for q,a,b in ((m,l,r),(m[:,::-1],n-1-r,n-1-l)):
        row = q[t-1:t+2].any(0)
        # The gap has to follow this very end; the same row often carries a
        # part edge further on.
        blank = np.flatnonzero(~row[max(0,a-4):a+1])
        i = max(0,a-4)+blank[-1]+1 if len(blank) else -1
        before = np.flatnonzero(row[:max(i,0)])
        if not len(before) or not 5<=i-1-before[-1]<=32 or turns(q,i) or goes_on(q,i,-1) or fillet(q,(i,i+16)):
            continue
        k = before[-1]
        if not (row[max(0,k-24):k+1].all() or turns(q,k)):
            continue
        blank = np.flatnonzero(~row[b:])
        if not len(blank):
            return True
        j = b+blank[0]-1
        if row[j+1:j+21].any() or turns(q,j) or goes_on(q,j,1):
            continue
        # Outside the part: no further edge between here and the border.
        # Digits and arrows out there are never solid over this width.
        beside = q[:,max(0,j-18):j+1].all(1)
        if not beside[:t-1].any() or not beside[t+2:].any():
            return True
    return False


def select(g,rings,thick=False):
    def center_mark(s):
        (x,y),(u,v) = s
        if x!=u and y!=v:
            return False
        for i,j,w in rings:
            if x==u:
                i,j = j,i
            t,a,b = (y,x,u) if y==v else (x,y,v)
            if abs(t-j)<=3 and a-2*w<=i<=b+2*w and b-a<3*w:
                return True
        return False
    raw = [s for s in strokes(g,thick) if not center_mark(s) and not extension(g,s) and not dimension(g,s)]
    if thick:
        rounded_sides(g,raw)
    lines = network(g,raw)
    complete = bool(lines) and np.all(np.ptp(np.array(lines).reshape(-1,2),axis=0)>=.88*(np.array(g.shape[::-1])-60))
    rest = [s for s in raw if s not in lines]
    paths = connections(g,lines+rest)[len(lines):]
    # Keep interrupted features with real turns even if they cannot close.
    # Show ambiguous single-ended strokes separately for visual classification.
    options = []
    for (a,b),(p,q) in zip(rest,paths):
        x,y = a
        u,v = b
        if x!=u and y!=v:
            continue
        if arrow(g,(a,b)):
            continue
        n = max(u-x,v-y)
        if thick:
            count = sum(1 for (i,j),(k,l) in raw
                     if (y==v and j==l and abs(j-y)<=3) or (x==u and i==k and abs(i-x)<=3))
            if count<3 and n>=50 and (p or q):
                options.append((a,b))
            continue
        if n<34 or np.median(g[y:v+1,x:u+1])>48:
            continue
        horizontal = y==v
        def aligned(s):
            (i,j),(k,l) = s
            return ((horizontal and j==l and abs(y-j)<=2) or
                    (not horizontal and i==k and abs(x-i)<=2))
        if sum(map(aligned,raw))>=4 and n<100 and not (p and q):
            continue
        if not complete or any(len(path)>5 and any(path[0] in seg for seg in rest if seg!=(a,b)) for path in (p,q)):
            lines.append((a,b))
        elif (p or q) and n>=42:
            # Dimension strokes often continue out of the crop or end
            # in an arrow. Only offer independent segments to the model.
            m,t,i,j = (g,y,x,u) if horizontal else (g.T,x,y,v)
            if (m[t,:i]<200).all() or (m[t,j+1:]<200).all():
                continue
            if max(len(p),len(q))>25:
                continue
            orient = 1 if horizontal else -1
            peers = [(s,h,r) for c,d in rest for (s,h),(r,k) in [(c[::orient],d[::orient])] if h==k]
            # Paired rib edges can terminate at a deliberately interrupted
            # tangent. Preserve them even when the drawing has a real gap.
            paired = any(abs(i-s)<6 and abs(j-r)<6 and 15<abs(t-h)<n
                         for s,h,r in peers)
            # Matching interrupted runs at the silhouette are not
            # optional even if their free tips are separated by white.
            same_edge = min(t,len(m)-t)<=38 and any(
                abs(t-h)<=2 and abs(r-s-n)<=5 and abs(s-i)>n
                for s,h,r in peers)
            if same_edge or (n>=60 and max(len(p),len(q))>=8 and paired):
                lines.append((a,b))
            elif not any(abs(t-h)<=2 and abs(r-s-n)<=max(3,n*.1) and 0<abs(s-i)-n<n
                         for s,h,r in peers):
                options.append((a,b))
    # Short isolated diagonals at two rounded corners have no connected
    # ink path to either side. Offer only measured runs near both turns.
    if not thick and lines:
        tips = np.array([p for s in lines for p in s])
        for step in (1,-1):
            opened = cv2.morphologyEx((g<200).astype('uint8'),cv2.MORPH_OPEN,np.eye(23,dtype='uint8')[::step])
            for x,y,w,k,_ in cv2.connectedComponentsWithStats(opened)[2][1:].tolist():
                if not 23<=w<55 or abs(w-k)>2:
                    continue
                a,b = ((x,y),(x+w-1,y+k-1)) if step==1 else ((x,y+k-1),(x+w-1,y))
                if all(np.abs(tips-p).max(1).min()<=12 for p in (a,b)) and not any(
                        np.abs(np.subtract(s,(a,b))).max()<=4 for s in lines):
                    options.append((a,b))
    return lines,options


def keep_cutouts(pool,arcs):
    # A major arc can form the entire wall of an open circular cutout.
    tips = [(i,t) if k[0]=='H' else (t,i) for k,row in pool.items()
            if k[0] in 'HV' for t,a,b in [row] for i in (a,b)]
    for key,(x,y,r,start,end) in arcs.items():
        if end-start<=180 or not all(any(np.hypot(i-x-r*np.cos(a),j-y-r*np.sin(a))<=8
                                        for i,j in tips) for a in np.radians([start,end])):
            continue
        pool[key] = arcs[key]
        # A short isolated run inside the opening can come from a label
        # touching a centre mark that has already been removed.
        for k,row in list(pool.items()):
            if k[0] in 'HV' and row[2]-row[1]<25:
                pts = [(i,row[0]) if k[0]=='H' else (row[0],i) for i in row[1:]]
                joined = any(q[0] in 'HV' and q[0]!=k[0] and row[1]-3<=v[0]<=row[2]+3
                             and v[1]-3<=row[0]<=v[2]+3 for q,v in pool.items())
                if not joined and all(np.hypot(i-x,j-y)<r/2 for i,j in pts):
                    del pool[k]


def make_pool(g,roi,lines,circles,excluded=None):
    x,y,r,b = roi
    pool = {}
    def add(a,c):
        u,v = a
        i,j = c
        if u==i or v==j:
            axis,t,l,h = ('H',v,u,i) if v==j else ('V',u,v,j)
            l,h = sorted([l,h])
            m = g if axis=='H' else g.T
            # Keep the measured coordinates if check.py would snap to
            # another parallel edge at a shallow step.
            best = int(np.argmax((m[t-4:t+5,l:h+1]<200).sum(1)))-4
            if abs(best)<=1:
                off,pos = (x,y) if axis=='H' else (y,x)
                pool[axis+str(len(pool)+1)] = [t+pos,l+off,h+off]
                return
        pool['L'+str(len(pool)+1)] = [x+u,y+v,x+i,y+j]

    paths = connections(g,lines,excluded=excluded)
    # If a leader or witness line runs past a bend, follow the
    # incoming corner back to the straight side instead of the overshoot.
    incoming = [path for pair in paths for path in pair if 6<=len(path)<=30]
    ends = {}
    for (a,b),pair in zip(lines,paths):
        if a[0]!=b[0] and a[1]!=b[1]:
            continue
        for p,q,path in zip((a,b),(b,a),pair):
            # Small white break before a T junction on a long solid edge.
            if not path and max(abs(p[0]-q[0]),abs(p[1]-q[1]))>=80:
                step = 1 if p[1]==q[1] else -1
                i,t = p[::step]
                for c,d in lines:
                    (u,v),(z,w) = c[::step],d[::step]
                    if u==z and v<=t<=w and 0<(u-i)*(1 if p>q else -1)<=8:
                        ends[p] = (u,t)[::step]
                        break
            if not 2<=len(path)<=30:
                continue
            px,py = p
            step = 1 if p>q else -1
            out = g[py,px::step] if py==q[1] else g[py::step,px]
            for rev in incoming:
                u,v = rev[0]
                if not (min(px,q[0])<=u<=max(px,q[0]) and min(py,q[1])<=v<=max(py,q[1])):
                    continue
                length = abs(px-u)+abs(py-v)
                if length<5 or abs(u-q[0])+abs(v-q[1])<15:
                    continue
                dx,dy = u-rev[-1][0],v-rev[-1][1]
                detour = (length<=30 and rev[-1]==path[0] and
                          len(cv2.approxPolyDP(np.int32(path),2,False))>2 and
                          len(cv2.approxPolyDP(np.int32(rev),2,False))==2)
                # Follow the incoming tangent only toward the interior.
                axis = g[py] if py==q[1] else g[:,px]
                overhang = ((length<=30 or len(path)<=4) and (out<200).all() and (axis>=200).any() and
                            min(abs(dx),abs(dy))>=5 and (u-px)*dx+(v-py)*dy>0)
                if detour or overhang:
                    ends[p] = u,v
    if ends:
        lines = [(ends.get(a,a),ends.get(b,b)) for a,b in lines]
        paths = connections(g,lines,excluded=excluded)
    for a,c in lines:
        add(a,c)
    # Vectorize measured curves and short steps once, including those
    # beyond the 25 pixel search radius of the checker.
    drawn = np.zeros_like(g)
    for a,c in lines:
        cv2.line(drawn,a,c,1,2)
    # A T-junction on the inside of a corner may be closer than the
    # fillet ahead. Recover that second, outward connection on ink too.
    forward = connections(g,lines,backtrack=0,excluded=excluded)
    for (a,c),pair,out in zip(lines,paths,forward):
        for start,back,path,extra in zip((a,c),(c,a),pair,out):
            if path and 3<len(extra)<=24 and extra!=path:
                if len(cv2.approxPolyDP(np.array(extra,dtype=np.int32),.85,False))>4:
                    continue
                direction = np.subtract(start,back)
                if (np.dot(direction,np.subtract(path[0],start))<=0 and
                        np.dot(direction,np.subtract(extra[0],start))>0):
                    paths.append((extra,))
    for pair in paths:
        for path in pair:
            if len(path)<3 or all(drawn[j,i] for i,j in path):
                continue
            poly = cv2.approxPolyDP(np.array(path,dtype=np.int32),.85,False)[:,0].tolist()
            for a,c in zip(poly,poly[1:]):
                if a!=c:
                    add(a,c)
            cv2.polylines(drawn,[np.array(path)],False,1,2)
    pool.update({k:v for k,v in circles.items() if k[0]=='C'})
    keep_cutouts(pool,{k:v for k,v in circles.items() if k[0]=='A'})
    return pool


def review(p,crop,lines,options):
    pic = cv2.cvtColor(crop,cv2.COLOR_GRAY2BGR)
    for a,b in lines:
        cv2.line(pic,a,b,(0,0,240),2)
    for i,segment in enumerate(options,1):
        if segment is None:
            continue
        a,b = segment
        cv2.line(pic,a,b,(225,80,0),2)
        at = ((a[0]+b[0])//2+3,(a[1]+b[1])//2-4)
        for color,width in [((255,255,255),4),((200,50,0),1)]:
            cv2.putText(pic,str(i),at,0,.6,color,width,cv2.LINE_AA)
    cv2.imwrite(str(p/'proposal.png'),pic)


def annotation(g,clean,s,width):
    (x,y),(u,v) = s
    length = max(abs(u-x),abs(v-y))
    if x!=u and y!=v:
        i,j = np.rint(np.linspace(*s,length+1)).astype(int).T
        return (clean[j,i]!=g[j,i]).mean()>.5
    if length>24*width:
        return False
    # Short centre marks end at the rim of a small circle and resume
    # beyond its centre. Test the actual circumference, not just a T.
    m,t,a,b = (g,y,x,u) if y==v else (g.T,x,y,v)
    if np.median(m[t,a:b+1])<48:
        return False
    theta = np.linspace(0,2*np.pi,32,endpoint=False)
    for end,step in ((a,-1),(b,1)):
        for r in range(max(3,length//4),length):
            z = end+step*r
            if min(z,t,m.shape[1]-z,len(m)-t)<=r+2:
                continue
            if m[t-1:t+2,z-1:z+2].min()>=200:
                continue
            i,j = np.rint(z+r*np.cos(theta)).astype(int),np.rint(t+r*np.sin(theta)).astype(int)
            if (m[j,i]<200).mean()>.75:
                return True
    return False


def clean_hatching(g,width):
    # Require a family of equally spaced diagonals with overlapping spans.
    # Keep straight edges crossing the hatch intact.
    ink = (g<200).astype('uint8')
    n = int(14*width)
    hatch = np.zeros_like(ink)
    for step in (1,-1):
        opened = cv2.morphologyEx(ink,cv2.MORPH_OPEN,np.eye(n|1,dtype='uint8')[::step])
        bands = cv2.connectedComponentsWithStats(opened)[2][1:]
        spans = [(x if step==1 else -x-w+1,y,w) for x,y,w,h,_ in bands.tolist()
                 if abs(w-h)<=width and w>=n]
        for x,y,w in spans:
            offsets = {u-v-x+y for u,v,l in spans if
                       min(x+y+2*w,u+v+2*l)-max(x+y,u+v)>=n and 6*width<abs(u-v-x+y)<7*n}
            if any(any(min(abs(d+e),abs(2*d-e))<=2*width for e in offsets) for d in offsets):
                cv2.line(hatch,(step*x,y),(step*(x+w-1),y+w-1),1,round(2*width))
    if not hatch.any():
        return g
    axis = np.ones((1,n|1),'uint8')
    for kernel in (axis,axis.T):
        hatch[cv2.morphologyEx(ink,cv2.MORPH_OPEN,kernel)>0] = 0
    return np.where(hatch,255,g)


def missing_groups(crop,roi,spec,width,circles,options):
    x,y,_,_ = roi
    main = np.zeros_like(crop)
    for t,i,j in spec['MAIN_H']:
        cv2.line(main,(i-x,t-y),(j-x,t-y),1)
    for t,i,j in spec['MAIN_V']:
        cv2.line(main,(t-x,i-y),(t-x,j-y),1)
    for i,j,u,v in spec['LINES']:
        cv2.line(main,(i-x,j-y),(u-x,v-y),1)
    for i,j,r,a,b in spec['ARCS']:
        cv2.ellipse(main,(i-x,j-y),(r,r),0,a,b,1)
    used = main.copy()
    for i,j,r in spec['HOLE_ADD']:
        cv2.circle(used,(i-x,j-y),r,1)
    # Integrated darkness across the stroke survives antialiasing on bends.
    n = 2*round(width)+1
    weight = cv2.boxFilter(255-crop,cv2.CV_32F,(n,n),normalize=False)/(255*n)
    ref = max(1.,float(np.median(weight[main!=0]))) if main.any() else width
    mask = ((crop<200)&(weight>=.7*ref)).astype('uint8')
    for m in (mask,mask.T):
        for q in (m,m[:,::-1]):
            idx = np.flatnonzero(q[:,0])
            q[idx] &= ~np.minimum.accumulate(q[idx],axis=1)
    mask = cv2.morphologyEx(mask,cv2.MORPH_CLOSE,np.ones((3,3),'uint8'))
    mask[cv2.dilate(used,np.ones((n+2,n+2),'uint8'))>0] = 0
    joined = cv2.dilate(main,np.ones((n+6,n+6),'uint8'))
    ranked = []
    # A long visible arc can belong to a slot, or continue into two
    # measured straight edges. Require ink on both returns of a slot.
    near = cv2.dilate((crop<200).astype('uint8'),np.ones((3,3),'uint8'))
    for k,row in circles.items():
        if not k.startswith('A') or row[4]-row[3]<165 or row in spec['ARCS']:
            continue
        u,v,r,a,b = row
        u,v = u-x,v-y
        def arc(i,j,start,end):
            t = np.radians(np.linspace(start,end,int(r*np.radians(end-start))+1))
            return np.rint(np.column_stack([i+r*np.cos(t),j+r*np.sin(t)])).astype('int32')
        def solid(pts):
            i,j = pts.T
            return (min(i)>=0 and max(i)<crop.shape[1] and min(j)>=0 and max(j)<len(crop)
                    and near[j,i].all() and (crop[j,i]<200).mean()>.48)
        if b-a>230:
            curve = arc(u,v,a,b)
            def side(tip):
                return next([q,p] for s in options for q,p in (s,s[::-1])
                            if np.linalg.norm(tip-q)<7*width and joined[p[1],p[0]])
            try:
                pts = np.vstack([side(curve[0])[::-1],curve,side(curve[-1])])
            except StopIteration:
                continue
        else:
            start = round(a/90)*90
            step = 1 if start%180==0 else -1
            center,t = (u,v)[::step]
            sign = step if start%360 in (0,90) else -step
            m = crop if step==1 else crop.T
            i,j = center-r,center+r
            if min(i,t)<1 or j>=m.shape[1]-1:
                continue
            def span(z):
                hit = m[t::-sign,z-1:z+2].min(1)<200
                return int(np.argmin(hit)) if not hit.all() else len(hit)
            length = min(span(i),span(j))
            if length<10*width:
                continue
            first = arc(u,v,start,start+180)
            last = next((q for d in range(length,max(0,length-int(.35*r)),-1)
                         for q in [arc(*(center,t-sign*d)[::step],start+180,start+360)] if solid(q)),None)
            if last is None or not solid(first):
                continue
            pts = np.vstack([first,last,first[0]])
        pts = cv2.approxPolyDP(np.int32(pts),1.1,False)[:,0]
        if np.mean(mask[pts[:,1],pts[:,0]])<.4:
            continue
        ranked.append((3*cv2.arcLength(pts,False),pts))
        cv2.polylines(mask,[pts],False,0,2*n)
    for contour in cv2.findContours(mask,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_NONE)[0]:
        if len(contour)<48*width:
            continue
        poly = contour[:,0]
        # An open stroke is walked twice, once down each bank. Follow
        # just one bank between the two turns at the tips.
        loop = cv2.contourArea(contour)>len(poly)*3*width
        if not loop:
            # The two banks fold back at the ends, even on a deep U.
            d = round(5*width)
            sep = np.linalg.norm(np.roll(poly,d,0)-np.roll(poly,-d,0),axis=1)
            start = sep.argmin()
            poly = np.roll(poly,-start,axis=0)
            sep = np.roll(sep,-start)
            sep[:len(poly)//3] = sep[2*len(poly)//3:] = 3*d
            end = sep.argmin()
            if sep[end]>d:
                continue
            poly = poly[:end+1]
        xx,yy = poly.T
        if min(xx.min(),yy.min(),crop.shape[1]-1-xx.max(),len(crop)-1-yy.max())<2*width:
            continue
        pts = cv2.approxPolyDP(poly,max(1.2,width*.8),loop)[:,0]
        if loop:
            pts = np.vstack([pts,pts[0]])
        touches = joined[yy[[0,-1]],xx[[0,-1]]].sum()
        if len(pts)<3 or min(cv2.minAreaRect(pts)[1])<8*width or len(pts)>len(poly)/(5*width):
            continue
        # Loose strokes are center, dimension or leader lines, and small
        # rings are holes or lettering. Neither is a missing part edge.
        if len(poly)<100*width if loop else touches<2:
            continue
        # Arrow wings, hatching and lettering double back sharply.
        delta = np.diff(pts,axis=0)
        unit = delta/np.linalg.norm(delta,axis=1)[:,None]
        turn = (unit[1:]*unit[:-1]).sum(1)
        if (turn<-.4).any():
            continue
        # At a crossing of witness lines the ink runs straight past the
        # corner. Part edges already in use may do so at a junction.
        def beyond(q,d):
            t = np.arange(3*width,9*width)
            u,v = np.rint(q[:,None]+d[:,None]*t).astype(int)
            inside = (u>=0)&(v>=0)&(u<crop.shape[1])&(v<len(crop))
            return inside.all() and (near[v,u]&(joined[v,u]==0)).all()
        # Smooth away pixel jogs so only genuine corners are tested.
        bend = cv2.approxPolyDP(poly,3*width,loop)[:,0]
        delta = np.diff(bend,axis=0)
        unit = delta/np.linalg.norm(delta,axis=1)[:,None]
        if any(beyond(bend[k+1],unit[k]) or beyond(bend[k+1],-unit[k+1])
               for k in np.flatnonzero((unit[1:]*unit[:-1]).sum(1)<.5)):
            continue
        strength = np.median(weight[yy,xx])/ref
        score = 3*len(poly)/(1+abs(strength-1))
        ranked.append((score,pts))
    return used,[pts for _,pts in sorted(ranked,key=lambda q:-q[0])[:12]]


def review_missing(drawing,ask,p,crop,roi,paths,spec,width,circles,options):
    closed = drawing.rows[drawing.index]['closed']
    if drawing.count+(2 if closed else 1)>7:
        return
    main,groups = missing_groups(crop,roi,spec,width,circles,options)
    if not groups:
        return
    pic = cv2.cvtColor(crop,cv2.COLOR_GRAY2BGR)
    pic[cv2.dilate(main,np.ones((3,3),'uint8'))>0] = (0,0,240)
    ids = list(range(1,len(groups)+1))
    for i,pts in zip(ids,groups):
        cv2.polylines(pic,[pts],False,(225,80,0),2)
        j = np.argmax(np.linalg.norm(np.diff(pts,axis=0),axis=1))
        u,v = (pts[j]+pts[j+1])//2
        at = (min(u+3,pic.shape[1]-30),max(16,v-4))
        for color,w in [((255,255,255),4),((200,50,0),1)]:
            cv2.putText(pic,str(i),at,0,.6,color,w,cv2.LINE_AA)
    cv2.imwrite(str(p/'groups.png'),pic)
    state = dict(task='赤は採用済みの主線。青は未採用の実線のまとまりで、各番号の線は一括で追加する。原図と照合し、部品の形として抜けている番号だけを選ぶ。座標は禁止。なければ空配列。{"use":[1]}',groups=ids)
    try:
        chosen = ask(state,[p/'groups.png',*paths]).get('use',[])
        if not isinstance(chosen,list) or not all(type(i) is int and i in ids for i in chosen):
            return
    except (ValueError,TypeError,KeyError):
        return
    def apply(rows):
        drawing.step(dict(action='spec',data=dict(spec,LINES=spec['LINES']+rows)))
        return drawing.step(dict(action='check'))[0]['check']
    additions = {}
    for i in sorted(set(chosen)):
        pts = (groups[i-1]+roi[:2]).tolist()
        additions[i] = [a+b for a,b in zip(pts,pts[1:])]
    while additions:
        check = apply([s for group in additions.values() for s in group])
        if not closed or drawing.rows[drawing.index]['closed']:
            return
        bad = {name for name,_ in check['dangling']} | set(check['bridges'])
        bad.update(name for name,*_ in check['ink_bad'])
        keep = {i:group for i,group in additions.items()
                if not any(f'L{x},{y}-{u},{v}' in bad for x,y,u,v in group)}
        if not keep or keep==additions or drawing.count>=6:
            apply([])
            return
        additions = keep


def measured(g,lines,options):
    # What the ink itself settles. The model misreads both: it calls a part
    # edge a centre line although no hole lies on it.
    near = cv2.dilate((g<200).astype('uint8'),np.ones((3,3),'uint8'))
    theta = np.linspace(0,2*np.pi,48,endpoint=False)
    radii = np.arange(6,61)
    dx = np.rint(radii[:,None]*np.cos(theta)).astype(int)
    dy = np.rint(radii[:,None]*np.sin(theta)).astype(int)
    def hole(s):
        (x,y),(u,v) = s
        n = max(abs(u-x),abs(v-y))
        ux,uy = (u-x)/n,(v-y)/n
        # A centre line may stop short of the hole it belongs to.
        t = np.arange(-40,n+41)
        for off in (0,-2,2):
            i = np.rint(x+ux*t-uy*off).astype(int)
            j = np.rint(y+uy*t+ux*off).astype(int)
            ok = (i>=0)&(i<g.shape[1])&(j>=0)&(j<len(g))
            i,j = i[ok],j[ok]
            for a,b,r in zip(dx,dy,radii):
                k = (i>r)&(i<g.shape[1]-r-1)&(j>r)&(j<len(g)-r-1)
                for part in (slice(None,None,6),slice(None)):
                    # A few angles rule out nearly every position cheaply.
                    k[k] = near[j[k,None]+b[part],i[k,None]+a[part]].mean(1)>(.7 if part.step else .9)
                if k.any():
                    return True
        return False
    def chain(s):
        # A centre line goes on past its long dash: gap, short dash, gap.
        # An extension line may pause once, but does not leave a short dash.
        (x,y),(u,v) = s
        n = max(abs(u-x),abs(v-y))
        ux,uy = (u-x)/n,(v-y)/n
        for x,y,ux,uy in ((x,y,-ux,-uy),(u,v,ux,uy)):
            t = np.arange(-12,160)
            i,j = np.rint(x+ux*t).astype(int),np.rint(y+uy*t).astype(int)
            ok = (i>6)&(i<g.shape[1]-7)&(j>6)&(j<len(g)-7)
            i,j = i[ok],j[ok]
            ink = near[j,i]
            # Letters, arrows and hatching also cross the line past its end;
            # only a dash lying along the line has clear paper on both sides.
            ox,oy = round(6*uy),round(6*ux)
            side = near[j+oy,i-ox]+near[j-oy,i+ox]
            cut = [0,*(np.flatnonzero(np.diff(ink))+1),len(ink)]
            runs = list(zip(cut,cut[1:]))
            for k in range(len(runs)-3):
                (a,b),(c,d),(e,f) = runs[k:k+3]
                if ink[a]:
                    continue
                if (a<=32 and 5<=b-a<=45 and 12<=d-c<=70 and 5<=f-e<=45
                        and side[c:d].mean()<.35):
                    return True
        return False
    ends = connections(g,lines+options)[len(lines):]
    return [(hole(s),chain(s),sum(map(bool,pair))) for s,pair in zip(options,ends)]


def closeups(p,crop,lines,options,ids):
    main = cv2.cvtColor(crop,cv2.COLOR_GRAY2BGR)
    plain = main.copy()
    for a,b in lines:
        cv2.line(main,a,b,(0,0,240),2)
    paths = []
    for start in range(0,len(ids),3):
        rows = []
        for k in ids[start:start+3]:
            a,b = options[k-1]
            size = max(abs(b[0]-a[0]),abs(b[1]-a[1]),160)+120
            left = max(0,min((a[0]+b[0]-size)//2,crop.shape[1]-size))
            top = max(0,min((a[1]+b[1]-size)//2,len(crop)-size))
            marked = main.copy()
            cv2.line(marked,a,b,(225,80,0),2)
            row = np.full((640,1290,3),255,'uint8')
            for pic,at in ((plain,0),(marked,650)):
                part = pic[top:top+size,left:left+size]
                f = 640/size
                part = cv2.resize(part,None,fx=f,fy=f,interpolation=cv2.INTER_AREA if f<1 else cv2.INTER_CUBIC)[:640,:640]
                row[:len(part),at:at+part.shape[1]] = part
            f = 640/size
            at = (650+min(590,int(((a[0]+b[0])/2-left)*f)+8),max(30,int(((a[1]+b[1])/2-top)*f)-8))
            for color,w in [((255,255,255),7),((200,50,0),2)]:
                cv2.putText(row,str(k),at,0,1.1,color,w,cv2.LINE_AA)
            rows += [row,np.zeros((6,1290,3),'uint8')]
        path = p/f'recheck_{len(paths)+1}.png'
        cv2.imwrite(str(path),np.vstack(rows[:-1]))
        paths.append(path)
    return paths


def bridge(g,lines,loose,tips):
    # network() drops a real edge when its neighbour was not yet accepted.
    # Once a tip is left open, take back the runs that lead from it to an
    # accepted line, provided that every one of them joins at both ends.
    drawn = np.zeros_like(g)
    for a,b in lines:
        cv2.line(drawn,a,b,1,9)
    def covered(s):
        n = max(abs(s[1][0]-s[0][0]),abs(s[1][1]-s[0][1]))+1
        x,y = np.rint(np.linspace(*s,n)).astype(int).T
        return drawn[y,x].mean()>.7
    def cut(s):
        # A solid edge can run on into a hidden one: keep the part between tips.
        k = int(s[0][0]==s[1][0])
        on = sorted(int(t[k]) for t in tips if abs(t[1-k]-s[0][1-k])<=6 and
                    min(s[0][k],s[1][k])<=t[k]<=max(s[0][k],s[1][k]))
        if not on or on[-1]-on[0]<20:
            return s
        return tuple((s[0][0],v) if k else (v,s[0][1]) for v in (on[0],on[-1]))
    loose = [s for s in map(cut,loose) if not covered(s)]
    while loose:
        paths = connections(g,lines+loose)[len(lines):]
        keep = [s for s,(p,q) in zip(loose,paths) if p and q]
        if len(keep)==len(loose):
            break
        loose = keep
    if not loose:
        return []
    def near(pts,s):
        (x,y),(u,v) = s
        return any(min(x,u)-6<=i<=max(x,u)+6 and min(y,v)-6<=j<=max(y,v)+6 for i,j in pts)
    ends = [[a,b,p[0],q[0]] for (a,b),(p,q) in zip(loose,paths)]
    reached = [t for t in range(len(loose)) if any(near(ends[t],(tip,tip)) for tip in tips)]
    for t in reached:
        reached += [k for k in range(len(loose)) if k not in reached and
                    (near(ends[k],loose[t]) or near(ends[t],loose[k]))]
    return [loose[t] for t in reached]


def stray(g,lines,tips):
    # A centre line or a dimension witness line taken for an edge ends in the
    # open: its axis goes on into a drawn hole, or as short and long dashes.
    near = cv2.dilate((g<200).astype('uint8'),np.ones((3,3),'uint8'))
    angle = np.linspace(0,2*np.pi,48,endpoint=False)
    def chained(p,d):
        t = np.arange(150)
        i,j = p[0]+d[0]*t,p[1]+d[1]*t
        ok = (i>=0)&(i<g.shape[1])&(j>=0)&(j<g.shape[0])
        v = near[j[ok],i[ok]]
        cut = [0,*(np.flatnonzero(np.diff(v))+1),len(v)]
        runs = [b-a for a,b in zip(cut,cut[1:])]
        if len(runs)<5 or not v[0] or runs[0]>8:
            return False
        gap,dash,gap2,long = runs[1:5]
        return max(gap,gap2)<dash<=45 and long>=2*dash
    def holed(p,d):
        for r in range(5,61):
            for t in range(-r,r+13):
                for o in range(-2,3):
                    i,j = p[0]+d[0]*t-d[1]*o,p[1]+d[1]*t+d[0]*o
                    if (r<i<g.shape[1]-r-1 and r<j<g.shape[0]-r-1 and
                            near[j+np.rint(r*np.sin(angle)).astype(int),i+np.rint(r*np.cos(angle)).astype(int)].mean()>.95):
                        return True
        return False
    found = []
    for a,b in lines:
        k = int(a[0]==b[0])
        if a[1-k]!=b[1-k] or abs(b[k]-a[k])<12:
            continue
        if not any(abs(t[1-k]-a[1-k])<=2 and min(a[k],b[k])-3<=t[k]<=max(a[k],b[k])+3 for t in tips):
            continue
        d = np.sign(np.subtract(b,a))
        if any(chained(p,e) or holed(p,e) for p,e in ((a,-d),(b,d))):
            found.append((a,b))
    return found


def recheck(ask,p,crop,lines,options,facts,taken):
    ids = [i for i,(hole,chain,ends) in facts.items() if i not in taken and not hole and not chain and ends]
    if not ids:
        return set()
    try:
        chosen = ask(dict(task=RECHECK,view=p.name,options=ids),closeups(p,crop,lines,options,ids)).get('use',[])
    except (ValueError,TypeError,KeyError):
        return set()
    return {i for i in chosen if type(i) is int and i in ids} if isinstance(chosen,list) else set()


def trace_view(drawing,ask,p,g,roi,paths):
    x,y,r,b = roi
    crop = g[y:b,x:r]
    ink = (crop<200).astype('uint8')
    thick = cv2.erode(ink,np.ones((2,2),'uint8')).sum()>.5*ink.sum()
    circles = {}
    curves(g,roi,circles)
    rings = [(v[0]-x,v[1]-y,v[2]) for k,v in circles.items() if k[0]=='C']
    boundary = cv2.morphologyEx(ink,cv2.MORPH_GRADIENT,np.ones((3,3),'uint8'))
    width = max(1.,3*float(ink.sum())/max(1,boundary.sum()))
    lines,options = select(crop,rings,thick)
    clean = clean_hatching(crop,width)
    lines = [s for s in lines if not annotation(crop,clean,s,width)]
    options = [s for s in options if not annotation(crop,clean,s,width)]
    lines = [s for s in lines if not witness(crop,s)]
    options = [s for s in options if not witness(crop,s)]
    excluded = crop!=clean
    if not lines:
        pool = proposal(roi,candidates(p,g,roi))
        curves(g,roi,pool)
        # Suppress straight runs along circle tangents and center marks.
        rings = [v[:3] for k,v in pool.items() if k[0]=='C' or (k[0]=='A' and v[2]>=40)]
        for key,segment in list(pool.items()):
            if key[0] not in 'HV':
                continue
            t,a,z = segment
            for i,j,w in rings:
                if key[0]=='V':
                    i,j = j,i
                if (abs(t-j)<=3 and a-2*w<=i<=z+2*w and z-a<3*w or
                    abs(abs(t-j)-w)<=3 and a<=i<=z and z-a<w):
                    del pool[key]
                    break
        radius = [12,16] if rings and min(q[2] for q in rings)>=25 else [5,15]
        arcs = {k:v for k,v in pool.items() if k[0]=='A'}
        pool = {k:v for k,v in pool.items() if k[0]!='A' or v[4]-v[3] in (90,180)}
        keep_cutouts(pool,arcs)
        # On a circular view the only "runs" may be arrow wings, text
        # and short tangents. Use the enclosing ring itself as main ink.
        outer = max((v for k,v in pool.items() if k[0]=='C'),key=lambda v:v[2],default=None)
        if outer:
            i,j,w = outer
            if (2*w>.7*min(crop.shape) and any(t<w and abs(u-i)+abs(v-j)<=width*2 for u,v,t in rings)
                    and all(v[2]-v[1]<w/4 for k,v in pool.items() if k[0] in 'HV')
                    and not any(k[0]=='A' for k in pool)):
                pool = {k:v for k,v in pool.items() if k[0]=='C' and v!=outer}
                pool.update(A1=[i,j,w,0,180],A2=[i,j,w,180,360])
        preview(p,g,roi,pool)
        options = []
    else:
        radius = [12,16] if thick else [5,15]
        review(p,crop,lines,options)
        pool = make_pool(crop,roi,lines,circles,excluded)
    facts = dict(enumerate(measured(crop,lines,options),1)) if options else {}
    state = dict(task=SPEC,view=p.name,options=dict(enumerate(options,1)))
    images = [p/'proposal.png',*paths]
    note = ''
    remaining = set(range(1,len(options)+1))
    taken = set()
    def again():
        # Once, and only after the usual rounds have settled: asking earlier
        # changes what those rounds see and loses lines they would have found.
        nonlocal remaining,facts
        ids = recheck(ask,p,crop,lines,options,facts,taken)
        facts = {}
        if ids:
            remaining = set(range(1,len(options)+1))-taken
        return ids
    use = set()
    for attempt in range(7):
        if remaining and not use:
            try:
                answer = ask(state,images)
                ids = answer.get('use',[])
                if not isinstance(ids,list) or not all(type(i) is int for i in ids):
                    raise ValueError('use は番号の配列')
                use = set(ids)
                if not use<=remaining:
                    raise ValueError('候補番号範囲外')
                note = str(answer.get('note',''))
            except (ValueError,TypeError,KeyError) as exc:
                use = set()
                if attempt<6:
                    state['error'] = str(exc)
                    continue
        if remaining or use:
            if not use and drawing.checked:
                use = again()
            if use:
                lines.extend(options[i-1] for i in sorted(use))
                pool = make_pool(crop,roi,lines,circles,excluded)
                taken |= use
                remaining -= use
            elif drawing.checked:
                break
        spec = {field:[v for k,v in pool.items() if k[0]==label] for label,field in KEYS.items()}
        spec['HOLE_R'] = radius
        validate(spec,drawing.base.size)
        drawing.step(dict(action='spec',data=spec))
        result,_ = drawing.step(dict(action='check'))
        use = set()
        if drawing.rows[drawing.index]['closed'] or not lines:
            use = again() if attempt<6 else set()
            if use:
                continue
            break
        # Further additions must reach an unresolved endpoint. Do not
        # let a retry accumulate unrelated marks elsewhere in the view.
        tips = [(i-x,j-y) for _,(i,j) in result['check']['dangling']]
        # Short end faces become identifiable only after both sides
        # have been selected. Require two separate tips and ink at the turns.
        if len(tips)>=2:
            for s in strokes(crop,thick):
                (i,j),(k,l) = s
                if (not (i==k or j==l) or not 12<=max(k-i,l-j)<34 or
                        s in lines or s in options or annotation(crop,clean,s,width) or extension(crop,s) or witness(crop,s) or arrow(crop,s)):
                    continue
                if all(any(abs(u-a)<=6 and abs(v-b)<=6 and
                           ink[min(b,v):max(b,v)+1,min(a,u):max(a,u)+1].any(int(i==k)).all()
                           for u,v in tips) for a,b in s):
                    options.append(s)
                    remaining.add(len(options))
        remaining = {i for i in remaining if any(
            min(a,c)-25<=u<=max(a,c)+25 and min(d,e)-25<=v<=max(d,e)+25
            for (a,d),(c,e) in [options[i-1]] for u,v in tips)}
        if not remaining:
            use = again() if attempt<6 else set()
            if use:
                continue
            break
        review(p,crop,lines,[s if i in remaining else None for i,s in enumerate(options,1)])
        state = dict(task=SPEC+FIX,check=result['check'],options={i:options[i-1] for i in sorted(remaining)})
        images = [p/'proposal.png',p/'overlay_full.png',*paths]
    if lines and drawing.checked and not drawing.rows[drawing.index]['closed'] and drawing.count<=5:
        tips = [(i-x,j-y) for _,(i,j) in result['check']['dangling']]
        loose = [s for s in strokes(crop,thick) if (s[0][0]==s[1][0] or s[0][1]==s[1][1]) and not (
            annotation(crop,clean,s,width) or extension(crop,s) or dimension(crop,s) or witness(crop,s) or arrow(crop,s))]
        found = bridge(crop,lines,loose,tips)
        if found:
            before = spec
            pool = make_pool(crop,roi,lines+found,circles,excluded)
            spec = {field:[v for k,v in pool.items() if k[0]==label] for label,field in KEYS.items()}
            spec['HOLE_R'] = radius
            drawing.step(dict(action='spec',data=spec))
            result,_ = drawing.step(dict(action='check'))
            if len(result['check']['dangling'])<len(tips):
                lines.extend(found)
            else:
                spec = before
                drawing.step(dict(action='spec',data=spec))
                result,_ = drawing.step(dict(action='check'))
    if lines and drawing.checked and not drawing.rows[drawing.index]['closed'] and drawing.count<=5:
        tips = [(i-x,j-y) for _,(i,j) in result['check']['dangling']]
        wrong = stray(crop,lines,tips)
        if wrong and len(wrong)<len(lines):
            before = spec
            kept = [s for s in lines if s not in wrong]
            pool = make_pool(crop,roi,kept,circles,excluded)
            spec = {field:[v for k,v in pool.items() if k[0]==label] for label,field in KEYS.items()}
            spec['HOLE_R'] = radius
            drawing.step(dict(action='spec',data=spec))
            result,_ = drawing.step(dict(action='check'))
            # An edge that was holding its neighbours leaves as many tips
            # behind as it takes away.
            if len(result['check']['dangling'])<len(tips):
                lines[:] = kept
            else:
                spec = before
                drawing.step(dict(action='spec',data=spec))
                drawing.step(dict(action='check'))
    if drawing.checked:
        review_missing(drawing,ask,p,clean,roi,paths,spec,width,circles,options)
    drawing.step(dict(action='outline'))
    drawing.step(dict(action='next',note=note))


def process(drawing, ask):
    folder,base = drawing.folder,drawing.base
    g = cv2.imread(str(folder/'base.jpg'),0)
    boxes = locate(g)
    overview(g,boxes,folder/'candidates.png')
    state = dict(task=VIEWS,size=base.size,boxes=dict(enumerate(boxes,1)))
    for attempt in range(3):
        try:
            answer = ask(state,[folder/'base.jpg',folder/'candidates.png'])
            views = {}
            for item in answer['views']:
                ids = item['ids']
                if not ids or any(type(i) is not int or not 1<=i<=len(boxes) for i in ids):
                    raise ValueError('候補番号範囲外')
                box = drawing.box(bounds([boxes[i-1] for i in ids]))
                if any(overlap(box,b) for b in views):
                    raise ValueError('投影図が重複。番号と統合を確認')
                name = re.sub('[^A-Za-z0-9_]','',item['name'])[:55] or 'view'
                views[box] = name
            drawing.step(dict(action='views', names=[f'v{i}_{n}' for i,n in enumerate(views.values(),1)]))
            break
        except (ValueError,TypeError,IndexError,KeyError) as exc:
            if attempt==2:
                raise
            state['error'] = str(exc)
    overview(g,views,folder/'views.png')
    for box in views:
        row = drawing.rows[drawing.index]
        p = folder/row['view']
        x,y,r,b = box
        roi = max(40,x-30),max(40,y-30),min(base.width-10,r+31),min(base.height-10,b+31)
        paths,origins = tiles(p,base,roi)
        drawing.seen = True
        try:
            drawing.step(dict(action='runs',roi=roi))
            trace_view(drawing,ask,p,g,roi,paths)
        except (ValueError,TimeoutError,subprocess.TimeoutExpired) as exc:
            # One unreadable view must not cost the drawing the marks that the other views and texts support.
            row.update(closed=False,note=f'読み取り失敗: {type(exc).__name__}: {exc}'[:300])
            if drawing.rows[drawing.index] is row:
                drawing.index += 1
            drawing.reset()
        print(row,flush=True)


def decode_reply(reply):
    if reply.lstrip().startswith('['):
        # Some replies carry only the chosen numbers.
        chosen = json.JSONDecoder().raw_decode(reply.lstrip())[0]
        if all(type(i) in (int,str) for i in chosen):
            return dict(use=[int(i) for i in chosen])
    answer = json.JSONDecoder().raw_decode(reply[reply.index('{'):])[0]
    if not isinstance(answer.get('add',{}),dict):
        raise ValueError('addはオブジェクト')
    return answer


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--image', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    folder = args.out
    folder.mkdir(parents=True)
    (folder/'time_start.txt').write_text(f'{int(time.time())}\n')
    (folder/'base.jpg').symlink_to(args.image.resolve(strict=True))
    drawing = Drawing(folder)
    limit = int(os.getenv('BIZ_CALLS','48'))
    seconds = int(os.getenv('BIZ_SECONDS','1200'))
    if seconds<=0 or limit<=0:
        raise ValueError('上限は正の整数')
    usage = dict(calls=0,prompt_tokens=0,completion_tokens=0,total_tokens=0,missing_usage=0,stop='limit')
    url = os.environ['BIZ_BASE_URL'].rstrip('/')+'/v1/chat/completions'
    model = os.getenv('BIZ_MODEL','system-prod-primary')
    prompt = dict(role='system',content=RULES)
    with (folder/'transcript.jsonl').open('w') as log:
        def record(obj):
            print(dump(obj),file=log,flush=True)

        def ask(state,paths):
            if usage['calls']>=limit:
                raise TimeoutError('calls')
            record(dict(role='user',content=dict(state,images=[str(p.relative_to(folder)) for p in paths])))
            # The server default samples at 1.0; the same question must get the same answer.
            body = dict(model=model,temperature=0,messages=[prompt,message(state,paths)])
            thinking = os.getenv('BIZ_THINKING')=='1'
            if thinking:
                # Long reasoning outlives the gateway's idle limit; stream it.
                body.update(chat_template_kwargs=dict(thinking=True),stream=True,
                            stream_options=dict(include_usage=True))
            req = urllib.request.Request(url,dump(body).encode(),{'Content-Type':'application/json'})
            usage['calls'] += 1
            with urllib.request.urlopen(req,timeout=min(seconds,240)) as response:
                if thinking:
                    parts,tokens = [],{}
                    for raw in response:
                        line = raw.decode().strip()
                        if not line.startswith('data:') or line=='data: [DONE]':
                            continue
                        chunk = json.loads(line[5:])
                        tokens = chunk.get('usage') or tokens
                        for choice in chunk.get('choices') or []:
                            parts.append((choice.get('delta') or {}).get('content') or '')
                    reply = ''.join(parts)
                else:
                    obj = json.load(response)
                    reply = obj['choices'][0]['message']['content'] or ''
                    tokens = obj.get('usage') or {}
            record(dict(role='assistant',content=reply,usage=tokens))
            usage['missing_usage'] += int(not tokens)
            for k in ('prompt_tokens','completion_tokens','total_tokens'):
                usage[k] += tokens.get(k,0)
            return decode_reply(reply)

        def expired(*_):
            raise TimeoutError('seconds')

        signal.signal(signal.SIGALRM,expired)
        signal.alarm(seconds)
        record(prompt)
        try:
            process(drawing,ask)
            usage['stop'] = 'finish' if all(row['roi'] and row['n_main'] for row in drawing.rows) else 'incomplete'
        except Exception as exc:
            usage['stop'] = str(exc) if isinstance(exc,TimeoutError) else type(exc).__name__
            record(dict(error=str(exc)))
            raise
        finally:
            signal.alarm(0)
            record(usage)
            for file,obj in [('summary',drawing.rows),('usage',usage)]:
                (folder/f'{file}.json').write_text(json.dumps(obj,ensure_ascii=False,indent=2)+'\n')
            (folder/'time_end.txt').write_text(f'{int(time.time())}\n')
            print(folder,usage)


if __name__=='__main__':
    main()
