#!/usr/bin/env python3
"""Extract mechanical drawing geometry and dimension attachments from local JPGs."""
from collections import Counter, defaultdict
from dataclasses import dataclass
import json
import math
import re
from time import perf_counter
import unicodedata

import cv2
import numpy as np

from classes import CLASSES
from compat import KDTree2 as cKDTree, thinning
from ocr import load_gray, local_engine


def length(vector):
    return math.hypot(*vector)


def cross(a, b):
    return a[0] * b[1] - a[1] * b[0]


def unit(vector):
    return vector / max(length(vector), 1e-8)


def point(value):
    return np.asarray(value).round(3).tolist()


@dataclass
class Line:
    a: np.ndarray
    b: np.ndarray
    role: str = "outline"

    @property
    def size(self):
        return length(self.b - self.a)


def axis_strokes(ink, size):
    """Independent horizontal and vertical runs, including through junctions."""
    output = []
    for axis in (0, 1):
        source = ink if axis == 0 else ink.T.copy()
        opened = cv2.morphologyEx(source, cv2.MORPH_OPEN, np.ones((1, size), np.uint8))
        _, _, stats, centers = cv2.connectedComponentsWithStats(opened, connectivity=8)
        runs = []
        for (x, y, w, h, _), (_, center_y) in zip(stats[1:], centers[1:]):
            if w >= size and h <= max(5, .12*w):
                runs.append((float(x), float(x + w - 1), float(center_y)))
        output.append(np.array(runs, dtype=float).reshape(-1, 3))
    return output


def regions(ink, texts):
    height, width = ink.shape
    short = min(width, height)
    rails = axis_strokes(ink, max(21, int(short * .027)))
    edges = [0, 0, width - 1, height - 1]
    for axis, runs in enumerate(rails):
        span, depth = (width, height) if axis == 0 else (height, width)
        long = runs[(runs[:,1]-runs[:,0] > .78*span)]
        for end in (0, 1):
            near = long[long[:,2] < .12*depth] if not end else long[long[:,2] > .88*depth]
            if len(near):
                edges[1-axis+2*end] = int(near[:,2].min() if not end else near[:,2].max())
    x0, y0, x1, y1 = edges
    pad = max(2, round(short*.0016))
    masked = ink.copy()
    boxes = []
    if x0 or y0 or x1 < width-1 or y1 < height-1:
        for box in [(0,0,x0+pad,height-1), (0,0,width-1,y0+pad),
                    (x1-pad,0,width-1,height-1), (0,y1-pad,width-1,height-1)]:
            if box[2]-box[0] > pad or box[3]-box[1] > pad:
                boxes.append(("frame_or_zone", box))
        masked[:y0+pad] = masked[y1-pad:] = 0
        masked[:,:x0+pad] = masked[:,x1-pad:] = 0
    rail_size = max(9, int(short * .024))
    horizontal = cv2.morphologyEx(masked, cv2.MORPH_OPEN, np.ones((1,rail_size), np.uint8))
    vertical = cv2.morphologyEx(masked, cv2.MORPH_OPEN, np.ones((max(8,rail_size//4),1), np.uint8))
    grid = cv2.dilate(horizontal | vertical, np.ones((3,3),np.uint8))
    _, comps, stats, _ = cv2.connectedComponentsWithStats(grid, connectivity=8)
    for idx, (x, y, w, h, _) in enumerate(stats[1:], 1):
        if w < .07*short or h < .02*short:
            continue
        # A mechanical view can also contain a connected grid. A sheet table
        # has many text cells, dense through-rules, and sits at a sheet margin.
        if y > .74*height:
            reason = "title_or_tolerance_table"
        elif y < .19*height and x > .37*width and h < .19*height and y+h < .32*height:
            reason = "revision_table"
        else:
            continue
        count = sum(x-pad <= t["center"][0] <= x+w+pad and
                    y-pad <= t["center"][1] <= y+h+pad for t in texts)
        if count < 4:
            continue
        comp = comps[y:y+h,x:x+w] == idx
        horizontal_count = np.count_nonzero(np.diff(np.r_[False,
            np.count_nonzero(horizontal[y:y+h,x:x+w] & comp, axis=1) > .30*w, False]))
        if horizontal_count >= 6:
            boxes.append((reason,(int(x-pad),int(y-pad),int(x+w+pad),int(y+h+pad))))
    return masked, boxes


def normalize(value):
    value = unicodedata.normalize("NFKC", value).upper()
    value = value.translate(str.maketrans("−‐‑‒–—ー一〇", "--------0"))
    return re.sub(r"\s+", "", value)


NUMBER = r"(?:\d+(?:\.\d+)?|\.\d+)"
VALUE = re.compile(NUMBER)


def dimension_label(raw):
    text = normalize(raw)
    if re.fullmatch(r"R\d+['’]\d+",text):
        text = re.sub(r"['’]","",text)
    if not text or not re.search(r"\d", text):
        return None, None, None, None
    if re.search(r"R[AZY](?=[.\d])|仕上|面粗|表面", text):
        return None, None, None, "surface_finish"
    if any(c in text for c in "*＊※"):
        match = VALUE.search(text)
        return "ref", float(match[0]) if match else None, None, None
    wrapped = re.match(r"[(\[【](.*?)[)\]】]", text)
    partial = re.fullmatch(r"[(\[]("+NUMBER+r")|("+NUMBER+r")[)\]]", text)
    if wrapped:
        kind, value, count, reason = dimension_label(wrapped[1])
        return (kind, value, count, reason) if kind else ("other", float(VALUE.search(text)[0]), None, None)
    if partial:
        text = partial[1] or partial[2]
    bevel = re.fullmatch(r"("+NUMBER+r")[X×]45[°º度]",text)
    if bevel:
        return "chamfer",float(bevel[1]),None,None
    if re.search(r"^(?:SCALE|[A-Z]{2,}\d{5,}|[A-Z]\d+-\d{5,}|\d+:\d+$)",text) and not text.startswith("PCD"):
        return None, None, None, "note_text"
    count = None
    array = re.match(r"^(\d{1,3})[X×](\d{1,3})-(?=[MRCΦØ∅⌀Фφ])",text)
    qualifier = array or re.match(r"^(\d{1,3})[-X×](?=[MRCΦØ∅⌀Фφ\d])",text)
    rest = text[qualifier.end():] if qualifier else text
    if qualifier:
        count = int(qualifier[1]) * (int(array[2]) if array else 1)
    prefix = re.match(r"^(PCD[.ΦØ]?|[MRCΦØ∅⌀ФQ]|[Ρ])(?="+NUMBER+r")", rest)
    value_text = rest[prefix.end():] if prefix else rest
    match = VALUE.match(value_text)
    if not match:
        if re.match(r"^[+±-]"+NUMBER+r"$", text):
            return None, None, None, "tolerance_text"
        return None, None, None, "note_text"
    value = float(match[0])
    tail = value_text[match.end():]
    kind = "linear"
    if prefix:
        kind = {"M":"thread","R":"radius","Ρ":"radius","C":"chamfer"}.get(prefix[1],"diameter")
    if kind != "thread" and (
            count is not None and (re.search(r"[キリ通ザ穴深貫钻孔座]",tail) or kind=="diameter")
            or re.search(r"[キリ通穴深貫钻孔]", tail) or count is not None and not tail and not prefix):
        kind = "hole_note"
    if kind == "linear":
        if re.match(r"^[°º度]", tail):
            kind = "angle"
        elif count is not None:
            kind = "other"
        elif tail and not re.fullmatch(r"(?:(?:[+±-]"+NUMBER+r")|[HFGJS]\d{1,2}|MM|[,.])+",
                                       tail):
            return None, None, None, "note_text"
    return kind, value, count, None


def read_text(cache, scale):
    output = []
    for entry in cache["text"]:
        quad = np.array(entry["quad"]) * scale
        lo, hi = quad.min(axis=0), quad.max(axis=0)
        side_a = (quad[1]-quad[0]+quad[2]-quad[3]) / 2
        side_b = (quad[3]-quad[0]+quad[2]-quad[1]) / 2
        reading = side_a if length(side_a) >= .82*length(side_b) else -side_b
        if re.fullmatch(r"\d",normalize(entry["text"])) and max(hi-lo)>1.20*min(hi-lo):
            # A solitary upright digit is normally taller than it is wide.
            reading = np.array([1.,0.]) if hi[1]-lo[1]>hi[0]-lo[0] else np.array([0.,-1.])
        if abs(reading[0]) > abs(reading[1]) and reading[0] < 0:
            reading = -reading
        if abs(reading[1]) > abs(reading[0]) and reading[1] > 0:
            reading = -reading
        output.append(dict(text=entry["text"], score=entry["score"], quad=quad,
                           center=(lo+hi)/2, direction=unit(reading), lo=lo, hi=hi))
    return output


def text_ink(text, components, stats, t):
    x,y = np.maximum(text["lo"].astype(int)-1,0)
    a,b = np.minimum(np.ceil(text["hi"]+2).astype(int),components.shape[::-1])
    labels,counts = np.unique(components[y:b,x:a],return_counts=True)
    live = labels!=0
    labels,counts = labels[live],counts[live]
    if not len(labels):
        return False,[]
    bounds = stats[labels]
    size = bounds[:,4]
    local = (counts >= .62*size) & (np.maximum(bounds[:,2],bounds[:,3]) <= max(8,2.7*t))
    sizable = local & (np.maximum(bounds[:,2],bounds[:,3])>=max(3,.31*t))
    return bool(sizable.any()),labels[local]


def prepare_text(texts, boxes, ink):
    short = min(ink.shape)
    regular = []
    for text in texts:
        x, y = text["center"]
        reason = next((reason for reason, (a,b,c,d) in boxes if a<=x<=c and b<=y<=d), None)
        kind, value, count, label_reason = dimension_label(text["text"])
        text.update(kind=kind, value=value, count=count, excluded=reason or label_reason)
        thickness = min(text["hi"] - text["lo"])
        if not reason and kind and .002*short < thickness < .023*short:
            regular.append(thickness)
    t = float(np.median(regular)) if regular else .008*short
    # The rotated pass can read each character of a previously recognized
    # label as a new one. Keep its OCR entry for the exclusion audit.
    def priority(text):
        characters = len(normalize(text["text"]))
        return (text["score"] + .13*min(5,characters) + .04*bool(text["kind"])
                - .30*(text["kind"]=="linear" and text["value"]==0))

    accepted = []
    _,components,stats,_ = cv2.connectedComponentsWithStats(ink,connectivity=8)
    remove = np.zeros(len(stats),np.uint8)
    for text in sorted(texts,key=priority,reverse=True):
        if text["excluded"] in {"frame_or_zone","title_or_tolerance_table","revision_table"}:
            continue
        has_glyphs, labels = text_ink(text,components,stats,t)
        if not has_glyphs:
            if not text["excluded"] or text["excluded"]=="note_text":
                text["excluded"] = "ocr_line_art"
            continue
        if text["kind"] and not text["excluded"]:
            for larger in accepted:
                if priority(larger)<priority(text)+.085:
                    continue
                overlap = np.maximum(0,np.minimum(text["hi"],larger["hi"])-
                                       np.maximum(text["lo"],larger["lo"]))
                if np.prod(overlap) >= .63*np.prod(text["hi"]-text["lo"]):
                    text["excluded"] = "ocr_duplicate"
                    break
        accepted.append(text)
        remove[labels] = 1
    ink[remove[components]!=0] = 0
    check_frames = axis_strokes(ink,max(5,round(.45*t)))
    # Multiline prose often contains leading item numbers. Group nearby wide
    # lines before removing their numeric prefixes from the dimension count.
    prose = [text for text in texts if text["excluded"] == "note_text"
             and len(normalize(text["text"])) >= 9
             and text["hi"][0]-text["lo"][0] > 5*t
             and abs(text["direction"][0]) > .8]
    if prose:
        coords = np.array([text["lo"] / (4*t, 2.4*t) for text in prose])
        neighbors = cKDTree(coords).query_pairs(1.0)
        groups = []
        for a,b in neighbors:
            matches = [group for group in groups if a in group or b in group]
            merged = {a,b}
            for group in matches:
                merged.update(group)
                groups.remove(group)
            groups.append(merged)
        for group in groups:
            lo = np.min([prose[i]["lo"] for i in group],axis=0)-t*.7
            hi = np.max([prose[i]["hi"] for i in group],axis=0)+t*.25
            boxes.append(("note_block", (*lo.astype(int),*hi.astype(int))))
            for text in texts:
                if not text["excluded"] and np.all(text["center"]>=lo) and np.all(text["center"]<=hi):
                    text["excluded"] = "note_block"
    for text in texts:
        x,y = text["center"]
        if not text["kind"] and not text["excluded"]:
            text["excluded"] = "non_dimension_text"
        if not text["excluded"] and (min(text["hi"]-text["lo"]) < max(3,.33*t)
                                     or max(text["hi"]-text["lo"]) > .16*short):
            text["excluded"] = "ocr_nontext_size"
        if text["kind"] and not text["excluded"] or "ROHS" in normalize(text["text"]):
            lo,hi = text["lo"],text["hi"]
            h,v = check_frames
            top = h[(h[:,2]<lo[1])&(h[:,2]>lo[1]-.75*t)&(h[:,0]<lo[0]+2)&(h[:,1]>hi[0]-2)]
            bottom = h[(h[:,2]>hi[1])&(h[:,2]<hi[1]+.75*t)&(h[:,0]<lo[0]+2)&(h[:,1]>hi[0]-2)]
            for a,b,y0 in top:
                for c,d,y1 in bottom:
                    if max(abs(a-c),abs(b-d))>.27*t or b-a>12*t:
                        continue
                    if all(np.any((abs(v[:,2]-u)<max(2,.12*t))&(v[:,0]<=y0+2)&
                                  (v[:,1]>=y1-2)) for u in (a,b)):
                        reason = "note_block" if "ROHS" in normalize(text["text"]) else "tolerance_frame"
                        text["excluded"] = reason
                        boxes.append((reason,(round(a-1),round(y0-1),round(b+1),round(y1+1))))
                        break
    dimensions = [min(x["hi"]-x["lo"]) for x in texts if x["kind"] and not x["excluded"]
                  and len(normalize(x["text"]))>=2 and abs(x["direction"]).max()>.89]
    return float(np.clip(np.median(dimensions),.80*t,1.75*t)) if dimensions else t


def skeleton_paths(ink):
    skeleton = thinning(ink)
    ys, xs = np.nonzero(skeleton)
    h, w = skeleton.shape
    stride = w+2
    indices = ((ys+1)*stride + xs+1).tolist()
    active = set(indices)
    offsets = ((-1,0),(1,0),(0,-1),(0,1),(-1,-1),(-1,1),(1,-1),(1,1))
    graph = {}
    for p in indices:
        adjacent = []
        for dy,dx in offsets:
            q = p + dy*stride+dx
            if q in active and not (dx and dy and (p+dx in active or p+dy*stride in active)):
                adjacent.append(q)
        graph[p] = adjacent
    used = set()
    paths = []
    # Seed open chains before cycles, then walk each undirected edge once.
    seeds = [p for p in indices if len(graph[p]) != 2]
    for seed in seeds + indices:
        for second in graph[seed]:
            key = (min(seed,second),max(seed,second))
            if key in used:
                continue
            used.add(key)
            path = [seed,second]
            a,b = seed,second
            while len(graph[b]) == 2:
                left,right = graph[b]
                c = right if left == a else left
                key = (min(b,c),max(b,c))
                if key in used:
                    break
                used.add(key)
                path.append(c)
                a,b = b,c
            if len(path) >= 3:
                row,col = np.divmod(path,stride)
                paths.append(np.column_stack((col-1,row-1)).astype(np.float32))
    junctions = np.array([(p%stride-1,p//stride-1) for p in seeds if len(graph[p])>=3],
                         dtype=float).reshape(-1,2)
    return paths, junctions


def fit_arc(path, t):
    if len(path) < 8:
        return None
    origin = path.mean(axis=0)
    pts = path-origin
    length_path = np.linalg.norm(np.diff(path,axis=0),axis=1).sum()
    # A meaningful sagitta distinguishes a short arc from a pixel staircase.
    chord = path[-1]-path[0]
    if length(chord) > 2 and np.max(np.abs(cross(chord, (path-path[0]).T))) / length(chord) < 1.7:
        return None
    rhs = np.sum(pts**2, axis=1)
    fit, *_ = np.linalg.lstsq(np.column_stack((2*pts,np.ones(len(pts)))),rhs,rcond=None)
    center = origin+fit[:2]
    distances = np.linalg.norm(path-center,axis=1)
    radius = float(np.median(distances))
    if radius < 3.3 or radius > max(26*t,200):
        return None
    angles = np.unwrap(np.arctan2(*(path-center)[:,::-1].T))
    sweep = angles[-1]-angles[0]
    if length(chord) <= 2 and abs(sweep) < 4:
        return None
    if abs(sweep) < .40 or np.quantile(np.abs(distances-radius),.90) > max(1.1,.008*radius):
        return None
    if length_path > abs(sweep)*radius*1.40+2:
        return None
    if sweep < 0:
        angles = angles[::-1]
    return center,radius,float(angles[0]),float(abs(sweep)),len(path)


def fillets(path, approx, t):
    """Fit the curved run between straight portions of a skeleton chain."""
    if len(approx)<3 or len(path)<10:
        return
    indices = [0]
    for p in approx[1:]:
        match = np.flatnonzero(np.all(path[indices[-1]+1:]==p,axis=1))
        if not len(match):
            return
        indices.append(indices[-1]+1+int(match[0]))
    sizes = np.linalg.norm(np.diff(approx,axis=0),axis=1)
    for i in range(len(sizes)):
        if sizes[i] < max(5,.36*t):
            continue
        for j in range(i+2,min(len(sizes)+1,i+6)):
            if np.any(sizes[i+1:j] > max(9,.75*t)):
                break
            before = unit(approx[i+1]-approx[i])
            after = unit(approx[j+1]-approx[j]) if j<len(sizes) else None
            vectors = np.diff(approx[i:j+1],axis=0)
            if after is not None:
                vectors = np.vstack((vectors,after))
            turns = cross(vectors[:-1].T,vectors[1:].T)
            if not (np.all(turns>0) or np.all(turns<0)):
                continue
            start,stop = indices[i+1],indices[j]
            if stop-start < 7:
                continue
            # The simplifier places the first vertex slightly into the arc.
            # Include a few neighbouring points to cover the tangent.
            start = max(indices[i],start-2)
            stop = min(len(path)-1,stop+2)
            arc = fit_arc(path[start:stop+1],t)
            if not arc or arc[3]>.70*math.pi or arc[1] > 2.3*t:
                continue
            center,radius,_,_,_ = arc
            if abs(abs(cross(before,center-approx[i]))-radius)>max(1.2,.19*radius):
                continue
            if after is not None and abs(abs(cross(after,center-approx[j]))-radius)>max(1.4,.20*radius):
                continue
            yield arc
            break


def refine_circle(center, radius, distance, search=.075):
    angles = np.linspace(0,2*np.pi,144,endpoint=False)
    directions = np.column_stack((np.cos(angles),np.sin(angles)))
    span = max(2.0,min(10.,search*radius))
    offsets = np.arange(-span,span+.25,.5)
    for _ in range(2):
        points = center+(radius+offsets[:,None,None])*directions
        x,y = np.rint(points).astype(int).transpose(2,0,1)
        if x.min()<0 or y.min()<0 or x.max()>=distance.shape[1] or y.max()>=distance.shape[0]:
            break
        ink = distance[y,x]<=.15
        # Ignore intersections and distant rings. For each ray use the
        # middle of the contiguous ink run nearest the current radius.
        support = np.argmin(np.where(ink,abs(offsets[:,None]),np.inf),axis=0)
        measured = np.full(len(angles),np.nan)
        for j,i in enumerate(support):
            if not ink[i,j]:
                continue
            lo=hi=i
            while lo>0 and ink[lo-1,j]:
                lo-=1
            while hi+1<len(offsets) and ink[hi+1,j]:
                hi+=1
            if lo>0 and hi+1<len(offsets) and offsets[hi]-offsets[lo]<=3:
                measured[j] = (offsets[lo]+offsets[hi])/2
        selected = np.isfinite(measured)
        if any(np.count_nonzero(q)<15 for q in np.split(selected,4)):
            break
        design = np.column_stack((directions,np.ones(len(angles))))
        fit, *_ = np.linalg.lstsq(design[selected],measured[selected],rcond=None)
        inliers = selected & (abs(design@fit-measured)<max(1.15,.025*radius))
        if np.count_nonzero(inliers)<.45*len(angles):
            break
        fit, *_ = np.linalg.lstsq(design[inliers],measured[inliers],rcond=None)
        if length(fit[:2])>max(1.8,.8*span) or abs(fit[2])>max(1.35,.8*span):
            break
        center = center+fit[:2]
        radius += fit[2]
    return center,float(radius)


def ring_support(center,radius,directions,distance):
    x,y = np.rint(center+radius*directions).astype(int).T
    if x.min()<0 or y.min()<0 or x.max()>=distance.shape[1] or y.max()>=distance.shape[0]:
        return np.full(len(directions),np.inf)
    return distance[y,x]


def vectorize(ink, paths, t):
    lines, arcs, short_arcs = [], [], []
    for path in paths:
        arc = fit_arc(path,t)
        if arc:
            arcs.append(arc)
            continue
        close = np.array_equal(path[0],path[-1])
        approx = cv2.approxPolyDP(path,max(.85,min(1.35,t*.047)),close).reshape(-1,2)
        if close:
            approx = np.vstack((approx,approx[0]))
        if not close:
            short_arcs.extend(fillets(path,approx,t))
            short_arcs.extend(fillets(path[::-1],approx[::-1],t))
        for a,b in zip(approx,approx[1:]):
            if length(b-a) >= 2.2:
                lines.append(Line(a.astype(float),b.astype(float)))
    circles = []
    distance = cv2.distanceTransform(1-ink,cv2.DIST_L2,3)
    angles = np.linspace(0,2*np.pi,144,endpoint=False)
    directions = np.column_stack((np.cos(angles),np.sin(angles)))
    for center,radius,start,sweep,n in sorted(arcs,key=lambda arc:arc[4],reverse=True):
        if any(length(center-g["center"])<=max(1.6,.065*radius)
               and abs(radius-g["radius"])<=max(1.45,.055*radius) for g in circles):
            continue
        if max(sweep*radius,n) < 8:
            continue
        samples = ring_support(center,radius,directions,distance)
        if not np.isfinite(samples[0]):
            continue
        threshold = max(1.1,min(2,.006*radius))
        support = samples<=threshold
        gap_starts = np.flatnonzero(~support & np.roll(support,1))
        gaps = sum(bool(np.all(~support[(i+np.arange(4))%144])) for i in gap_starts)
        if .57 <= np.mean(support) < .92 and gaps>=3:
            circles.append(dict(center=center,radius=radius,start=0.,sweep=2*np.pi,role="center"))
        elif np.mean(support) >= .79 and not any(np.all(~np.roll(support,i)[:17]) for i in range(0,144,3)):
            center,radius = refine_circle(center,radius,distance)
            circles.append(dict(center=center,radius=radius,start=0.,sweep=2*np.pi,role="outline"))
        else:
            if radius>=5 and sweep>=.57 and np.mean(samples<=max(2.3,.114*radius))>=.84:
                c,r = refine_circle(center,radius,distance,search=.135)
                closed = ring_support(c,r,directions,distance)<=threshold
                if np.mean(closed)>=.84 and not any(np.all(~np.roll(closed,i)[:15]) for i in range(0,144,3)):
                    if not any(length(c-g["center"])<=max(1.6,.065*r)
                               and abs(r-g["radius"])<=max(1.45,.055*r) for g in circles):
                        circles.append(dict(center=c,radius=r,start=0.,sweep=2*np.pi,role="outline"))
                    continue
            if sweep >= .40 and sweep*radius >= max(8,.37*t):
                circles.append(dict(center=center,radius=radius,start=start,sweep=sweep,role="outline"))
    for center,radius,start,sweep,_ in sorted(short_arcs,key=lambda arc:arc[4],reverse=True):
        if sweep*radius<8 or any(length(center-c["center"])<=1.7
                                 and abs(radius-c["radius"])<=1.5 for c in circles):
            continue
        circles.append(dict(center=center,radius=radius,start=start,sweep=sweep,role="outline"))
    return lines,circles


def stroke_classes(lines, t):
    groups = defaultdict(list)
    for idx, line in enumerate(lines):
        delta = line.b-line.a
        axis = int(abs(delta[1]) > abs(delta[0]))
        if abs(delta[1-axis]) <= 1.0 and 2 <= line.size <= 4.5*t:
            a,b = sorted((line.a[axis],line.b[axis]))
            v = (line.a[1-axis]+line.b[1-axis])/2
            groups[axis,round(v)].append((a,b,idx))
        elif min(abs(delta)) >= .09*max(abs(delta)) and 3 <= line.size <= 4.5*t:
            angle = math.atan2(delta[1],delta[0]) % math.pi
            quantized = round(angle/math.radians(3))
            d = np.array([math.cos(quantized*math.radians(3)),math.sin(quantized*math.radians(3))])
            n = np.array([-d[1],d[0]])
            a,b = sorted((line.a@d,line.b@d))
            v = ((line.a+line.b)/2)@n
            groups[quantized+2,round(v/max(1.6,.09*t))].append((a,b,idx))
    for (direction,_),members in groups.items():
        runs = []
        for a,b,idx in sorted(members):
            if runs and a-runs[-1][1] <= 1.5:
                runs[-1][1] = max(b,runs[-1][1])
                runs[-1][2].append(idx)
            else:
                runs.append([a,b,[idx]])
        start = 0
        for end in range(1,len(runs)+1):
            if end < len(runs) and runs[end][0]-runs[end-1][1] <= max(5,1.5*t):
                continue
            group = runs[start:end]
            start = end
            if len(group)<(4 if direction>=2 else 3):
                continue
            sizes = np.array([b-a for a,b,_ in group])
            gaps = np.array([group[j+1][0]-group[j][1] for j in range(len(group)-1)])
            if np.max(sizes) < .20*t or np.median(gaps) < max(2,.05*t):
                continue
            if np.quantile(gaps,.8) > max(5,np.quantile(gaps,.2)*2.9):
                continue
            even,odd = np.median(sizes[::2]),np.median(sizes[1::2])
            if max(even,odd) > max(2.5*min(even,odd), .65*t) and len(group)>=4:
                role = "center"
            elif np.quantile(sizes,.80) <= max(3.7,np.quantile(sizes,.20)*2.3):
                role = "hidden"
            else:
                continue
            for _,_,indices in group:
                for idx in indices:
                    lines[idx].role = role

    # Section hatch strokes form a regular family of parallel diagonals.
    families = defaultdict(list)
    for idx,line in enumerate(lines):
        delta = line.b-line.a
        if min(abs(delta)) < .3*max(abs(delta)) or not .6*t <= line.size <= 8*t:
            continue
        angle = math.atan2(*delta[::-1]) % math.pi
        families[round(angle/math.radians(3))].append(idx)
    for family in families.values():
        if len(family) < 5:
            continue
        origin = np.array([(lines[i].a+lines[i].b)/2 for i in family])
        for k, neighbors in enumerate(cKDTree(origin).query_ball_point(origin, 7*t)):
            line = lines[family[k]]
            along = unit(line.b-line.a)
            normal = np.array([-along[1], along[0]])
            offset = origin[neighbors]-origin[k]
            side = (offset @ normal)
            active = (abs(offset @ along) < 2*t) & (abs(side) < 4.5*t) & (abs(side) > 2.5)
            distinct = np.unique(np.round(side[active]/max(2,t*.13)))
            if len(distinct) >= 4:
                line.role = "hatch"


class Geometry:
    def __init__(self, lines, circles, rails, ink, junctions, t):
        self.lines, self.circles, self.rails = lines, circles, rails
        self.ink, self.t = ink, t
        self.index_lines()
        self.near_ink = cv2.distanceTransform(1-ink,cv2.DIST_L2,3)
        _,_,stats,centers = cv2.connectedComponentsWithStats(ink,connectivity=8)
        self.dots = [p for (_,_,w,h,area),p in zip(stats[1:],centers[1:])
                     if max(3,.12*t)<=min(w,h)<=max(4,.49*t)
                     and max(w,h)<=min(1.34*min(w,h),.55*t) and area>=.66*w*h]
        self.arrows = self.find_arrows(junctions)
        self.arrow_tips = np.array([p for _,p,_ in self.arrows]).reshape(-1,2)
        self.arrow_directions = np.array([d for _,_,d in self.arrows]).reshape(-1,2)
        self.leader_traces = {}
        self.attachment_penalties = None
        self.stroke_evidence = None
        self.segment_roles = None
        self.claims = defaultdict(list)
        self.supported_spans = list(self.unlabelled_spans())

    def index_lines(self):
        self.a = np.array([line.a for line in self.lines]).reshape(-1,2)
        self.b = np.array([line.b for line in self.lines]).reshape(-1,2)
        self.delta = self.b-self.a
        self.sizes = np.linalg.norm(self.delta,axis=1)
        self.directions = self.delta / np.maximum(self.sizes[:,None],1e-9)

    def distance_at(self, points):
        xy = np.rint(points).astype(int)
        x,y = xy[...,0],xy[...,1]
        return np.where((x>=0)&(x<self.ink.shape[1])&(y>=0)&(y<self.ink.shape[0]),
                        self.near_ink[np.clip(y,0,self.ink.shape[0]-1),
                                      np.clip(x,0,self.ink.shape[1]-1)], 1e6)

    def find_arrows(self, junctions):
        t = self.t
        options = []
        for axis, runs in enumerate(self.rails):
            other = self.rails[1-axis]
            for a,b,v in runs:
                if b-a < .58*t:
                    continue
                crossing = other[(other[:,0] <= v+1.8)&(other[:,1]>=v-1.8)
                                 &(other[:,2]>=a-2)&(other[:,2]<=b+2),2]
                if axis==1:
                    for pos in crossing:
                        p = np.array([v,pos])
                        diag = max(2,.065*t)*np.array([[1,1],[1,-1],[-1,1],[-1,-1]])
                        if np.max(self.distance_at(p+diag))<=.20 and np.min(
                                self.distance_at(p+diag*1.85))>.20 and all(
                                length(p-q)>2 for q in self.dots):
                            self.dots.append(p)
                candidate = junctions[(abs(junctions[:,1-axis]-v)<=1.5)
                                      &(junctions[:,axis]>=a-1)&(junctions[:,axis]<=b+1),axis]
                around = np.rint(candidate[:,None]+np.arange(-max(1,round(t*.28)),
                                                              max(1,round(t*.28))+1))
                u = np.unique(np.r_[round(a),round(b),np.rint(crossing),around.ravel()])
                for sign in (-1,1):
                    tips = np.column_stack((u,np.full(len(u),v)))
                    if axis:
                        tips = tips[:,::-1]
                    inward = np.eye(2)[axis]*sign
                    score = self.wing_scores(tips,inward)
                    if len(crossing):
                        at_crossing = np.min(abs(u[:,None]-crossing),axis=1) <= 1.25
                        score[at_crossing] = np.maximum(
                            score[at_crossing], self.filled_scores(tips[at_crossing],inward))
                    for idx in np.flatnonzero(score >= .72):
                        p = tips[idx]
                        anchored = bool(len(crossing) and
                                        abs(crossing-u[idx]).min() <= max(1.5,.24*t))
                        if anchored:
                            closest = crossing[np.argmin(abs(crossing-u[idx]))]
                            p = p.copy()
                            p[axis] = closest
                            score[idx] += .23
                        options.append((float(score[idx]),p,-inward,anchored))
        # A short open V may also terminate a non-orthogonal leader. At a
        # skeleton junction the arms can join the shaft a few pixels early.
        for i in np.flatnonzero((self.sizes >= .65*t)&(np.min(abs(self.directions),axis=1)>.075)):
            direction = self.directions[i]
            for p,inward in ((self.a[i],direction),(self.b[i],-direction)):
                tips = p + np.arange(-max(2,round(.37*t)),2)[:,None]*inward
                score = self.wing_scores(tips,inward)
                best = int(np.argmax(score))
                if score[best] >= .79:
                    options.append((float(score[best]),tips[best],-inward,False))
        kept = []
        grid = defaultdict(list)
        cell = max(2,.42*t)
        for score,p,d,anchored in sorted(options,key=lambda item:item[0],reverse=True):
            x,y = np.floor(p/cell).astype(int)
            neighbors = (entry for dx in (-1,0,1) for dy in (-1,0,1)
                         for entry in grid.get((x+dx,y+dy),()))
            if not any(length(p-q)<(max(1.9,.07*t) if anchored and other else cell)
                       and d @ e > .92 for q,e,other in neighbors):
                kept.append((score,p,d))
                grid[x,y].append((p,d,anchored))
        return kept

    def wing_scores(self,tips,inward):
        if len(tips)==0:
            return np.empty(0)
        normal = np.array([-inward[1],inward[0]])
        # Open-V CAD arrows have narrow symmetric arms. Search shaft-relative
        # proportions for sheets where text and arrows scale differently.
        t = self.t
        reach = np.maximum(5,t*np.array([.48,.64,.82,1.05,1.30]))
        steps = reach[:,None]*np.array([.55,.74,.92])
        slopes = np.array([.15,.18,.21,.26])
        center = tips[:,None,None,:]+steps[None,:,:,None]*inward
        tip_support = self.distance_at(tips) <= 1.15
        shaft = np.mean(self.distance_at(center)<=1.15,axis=-1)[:,:,None]
        rise = np.maximum(1.65,steps[:,None,:]*slopes[None,:,None])
        offset = rise[...,None]*normal
        center = center[:,:,None,:,:]
        left = self.distance_at(center+offset)
        right = self.distance_at(center-offset)
        wings = np.minimum(np.mean(left<=.97,axis=-1),np.mean(right<=.97,axis=-1))
        tail = tips[:,None,None,:]+1.30*reach[None,:,None,None]*inward
        side = np.maximum(1.5,1.19*reach[:,None]*slopes)[...,None]*normal
        tail_cost = .16*((self.distance_at(tail+side)<=.97).astype(float)+
                         (self.distance_at(tail-side)<=.97).astype(float))
        outer = self.distance_at(center+offset+2.5*normal)
        outer2 = self.distance_at(center-offset-2.5*normal)
        outer_cost = .27*(np.mean(outer<=.97,axis=-1)+np.mean(outer2<=.97,axis=-1))
        exact = .12*np.mean((left<=.20)&(right<=.20),axis=-1)
        evidence = .72*wings+.18*shaft+exact-tail_cost-outer_cost
        valid = tip_support[:,None,None] & (shaft>=.66) & (exact>=.039)
        return np.max(np.where(valid,evidence,0),axis=(1,2))

    def filled_scores(self,tips,inward):
        normal = np.array([-inward[1],inward[0]])
        reach = np.maximum(5,self.t*np.array([.40,.55,.75,1.0]))
        steps = reach[:,None]*np.array([.48,.66,.84])
        center = tips[:,None,None,:]+steps[None,:,:,None]*inward
        side = np.maximum(2.,.20*steps)[...,None]*normal
        inside = (self.distance_at(center+side)<=.15)&(self.distance_at(center-side)<=.15)
        outside = (self.distance_at(center+side+2*normal)>.85)&(
                   self.distance_at(center-side-2*normal)>.85)
        tail = tips[:,None,:]+1.20*reach[None,:,None]*inward
        side = np.maximum(2.,reach*.19)[...,None]*normal
        clear_tail = (self.distance_at(tail+side)>.85)&(self.distance_at(tail-side)>.85)
        fit = np.all(inside,axis=-1)&(np.mean(outside,axis=-1)>=.66)&clear_tail
        return np.where(np.any(fit,axis=1),.90,0.)

    def line_ids(self,p,q,offset=1.9):
        direction = unit(q-p)
        normal = np.array([-direction[1],direction[0]])
        span = length(q-p)
        lo = (self.a-p) @ direction
        hi = (self.b-p) @ direction
        overlap = np.minimum(span,np.maximum(lo,hi))-np.maximum(0,np.minimum(lo,hi))
        filt = (abs(self.directions @ direction) >= .966) & (
            abs((self.a-p)@normal) <= offset)&(abs((self.b-p)@normal)<=offset)
        return list(map(int,np.flatnonzero(filt & (overlap>=np.minimum(.54*self.sizes,2.5)))))

    def mark(self, ids, role):
        for idx in ids:
            if self.lines[idx].role == "outline":
                self.lines[idx].role = role

    def claim_stroke(self, p, q, role, margin):
        for i in self.line_ids(p,q,margin):
            if self.lines[i].role not in ("outline","center","hidden"):
                continue
            start,stop = sorted((np.array([p,q])-self.a[i]) @ self.directions[i])
            start = max(0.,start)
            stop = min(self.sizes[i],stop)
            if stop > start:
                self.claims[i].append((start,stop,role))

    def apply_claims(self):
        """Split at class boundaries before selecting outline targets."""
        lines = []
        for i,line in enumerate(self.lines):
            claims = self.claims.get(i)
            if not claims:
                lines.append(line)
                continue
            ends = sorted({0.,self.sizes[i],*(u for a,b,_ in claims for u in (a,b))})
            parts = []
            for start,stop in zip(ends,ends[1:]):
                center = (start+stop)/2
                role = next((role for a,b,role in claims if a<=center<=b),line.role)
                if parts and parts[-1][2] == role:
                    parts[-1] = (parts[-1][0],stop,role)
                else:
                    parts.append((start,stop,role))
            for start,stop,role in parts:
                if stop-start >= 2.0:
                    lines.append(Line(line.a+start*self.directions[i],
                                      line.a+stop*self.directions[i],role))
        self.lines[:] = lines
        self.claims.clear()
        self.index_lines()

    def unlabelled_spans(self):
        t = self.t
        for axis,runs in enumerate(self.rails):
            crossbars = self.rails[1-axis]
            terminals = self.arrows+[(1.03,p,np.eye(2)[axis]*sign)
                                      for p in self.dots for sign in (-1,1)]
            axial = [(s,p,d) for s,p,d in terminals if abs(d[axis])>.97 and s>=.90]
            for a,b,v in runs:
                if b-a<.50*t:
                    continue
                aligned = [(p[axis],d[axis]) for _,p,d in axial
                           if a-2<=p[axis]<=b+2 and abs(p[1-axis]-v)<=1.5]
                if len(aligned)<2:
                    continue
                crossings = crossbars[(crossbars[:,0]<=v+1.5)&(crossbars[:,1]>=v-1.5),2]
                tips = defaultdict(set)
                for u,sign in aligned:
                    if len(crossings):
                        w = crossings[np.argmin(abs(crossings-u))]
                        if abs(w-u)<=max(1.5,.10*t):
                            tips[w].add(int(sign))
                ordered = sorted(tips)
                for u,w in zip(ordered,ordered[1:]):
                    opposed = any(-s in tips[w] for s in tips[u])
                    if not opposed or w-u<max(4,.19*t):
                        continue
                    p = np.array([u,v]) if axis==0 else np.array([v,u])
                    q = p.copy()
                    q[axis] = w
                    yield p,q

    def span_at_leader(self,tip,direction):
        axis = int(abs(direction[1])>abs(direction[0]))
        if abs(direction[axis])<.94:
            return None
        u,v = tip[axis],tip[1-axis]
        t = self.t
        for a,b,row in self.rails[axis]:
            if not a<u<b or abs(v-row)>max(2,.10*t):
                continue
            cross = self.rails[1-axis]
            crossings = cross[(cross[:,0]<row+1)&(cross[:,1]>row-1),2]
            ends = [p[axis] for p in self.dots if a-2<=p[axis]<=b+2 and
                    abs(p[1-axis]-row)<=max(2,.07*t)]
            ends.extend(p[axis] for s,p,d in self.arrows if s>=.93 and abs(d[axis])>=.97
                        and a-2<=p[axis]<=b+2 and abs(p[1-axis]-row)<=1.7
                        and np.any(abs(crossings-p[axis])<=2.2))
            left = max((p for p in ends if p<u-.15*t),default=-math.inf)
            right = min((p for p in ends if p>u+.15*t),default=math.inf)
            if not .30*t<right-left<16*t or not .20<(u-left)/(right-left)<.80:
                continue
            p,q = tip.copy(),tip.copy()
            p[axis],q[axis] = left,right
            p[1-axis] = q[1-axis] = row
            return p,q,np.eye(2)[axis]
        return None

    def claim_extensions(self, p, q):
        d = unit(q-p)
        for tip in (p,q):
            options = self.extension_rails(tip,np.array([-d[1],d[0]]))
            for start,end in options:
                span = length(end-start)
                if span<.84*self.t:
                    continue
                outward = unit(start-end)
                opposite = [length(b-a) for a,b in options
                            if (b-a)@outward>0 and length(a-start)<=1.5]
                overhang = max(opposite,default=0.)
                if not max(2,.075*self.t)<=overhang<=min(.90*self.t,.53*span):
                    continue
                self.claim_stroke(start+outward*overhang,end,"extension",max(1.45,.062*self.t))

    def claim_crossed_text(self):
        """Separate double strike-through marks and the glyphs crossing them."""
        t = self.t
        for axis,runs in enumerate(self.rails):
            ink = self.ink if axis==0 else self.ink.T
            short = runs[(runs[:,1]-runs[:,0]>=.85*t)&(runs[:,1]-runs[:,0]<=4.3*t)]
            for a,b,row in short:
                mate = short[(short[:,2]-row>=max(3,.105*t))&(short[:,2]-row<=.34*t)
                             &(abs(short[:,0]-a)<=.14*t)&(abs(short[:,1]-b)<=.14*t)]
                for c,d,other in mate:
                    u0,u1 = max(0,round(max(a,c)+.05*t)),min(ink.shape[1],round(min(b,d)-.05*t))
                    v0,v1 = max(0,round(row-.48*t)),min(ink.shape[0],round(other+.48*t))
                    crop = ink[v0:v1,u0:u1].copy()
                    y,z = round(row)-v0,round(other)-v0
                    for v in (y,z):
                        crop[max(0,v-1):v+2] = 0
                    crop = cv2.morphologyEx(crop,cv2.MORPH_CLOSE,np.ones((5,1),np.uint8))
                    _,labels,stats,_ = cv2.connectedComponentsWithStats(crop,connectivity=8)
                    kept = [i for i,(x,k,w,h,area) in enumerate(stats[1:],1)
                            if x>1 and x+w<crop.shape[1]-1 and k>0 and k+h<crop.shape[0]
                            and k<y-.09*t and k+h>z+.09*t and .33*t<=h<=1.26*t
                            and max(2,.12*t)<=w<=.70*t and area>=.11*w*h]
                    if len(kept)<2:
                        continue
                    for start,end,v in ((a,b,row),(c,d,other)):
                        p,q = np.array([start,v]),np.array([end,v])
                        self.claim_stroke(p if axis==0 else p[::-1],
                                          q if axis==0 else q[::-1],"text",1.45)
                    mid = (self.a+self.b)/2
                    inside = (mid[:,axis]>=u0)&(mid[:,axis]<u1)&(
                        mid[:,1-axis]>=v0)&(mid[:,1-axis]<v1)&(self.sizes<1.32*t)
                    for i in np.flatnonzero(inside):
                        uv = (self.a[i]+np.linspace(0,1,7)[:,None]*self.delta[i]).round().astype(int)
                        u,v = uv[:,axis]-u0,uv[:,1-axis]-v0
                        if min(u)>=0 and min(v)>=0 and max(u)<crop.shape[1] and max(v)<crop.shape[0]:
                            if np.count_nonzero(np.isin(labels[v,u],kept))>=5:
                                self.mark([i],"text")

    def linear_line(self,text):
        t = self.t
        center = text["center"]
        axis = int(abs(text["direction"][1]) > abs(text["direction"][0]))
        if abs(text["direction"][axis]) < .92:
            return self.oblique_line(text)
        u,v = center[axis],center[1-axis]
        direction = np.eye(2)[axis]
        lo,hi = text["lo"][axis],text["hi"][axis]
        preferred = text["hi"][1-axis]
        options = []
        terminals = self.arrows + [(1.03,p,direction*sign) for p in self.dots for sign in (-1,1)]
        axis_arrows = [(s,p,d) for s,p,d in terminals if abs(d[axis])>=.97
                       and preferred - .32*t <= p[1-axis] <= preferred + 1.6*t]
        crossbars = self.rails[1-axis]
        def on_crossbar(p):
            return np.any((abs(crossbars[:,2]-p[axis])<=max(2,.085*t))&
                          (crossbars[:,0]<=p[1-axis]+1.8)&(crossbars[:,1]>=p[1-axis]-1.8))
        anchored = [on_crossbar(p) for _,p,_ in axis_arrows]
        for i,(s,a,da) in enumerate(axis_arrows):
            for j in range(i+1,len(axis_arrows)):
                r,b,db = axis_arrows[j]
                if da@db > -.88 or abs(a[1-axis]-b[1-axis])>max(1.8,.12*t):
                    continue
                left,right = sorted((a[axis],b[axis]))
                span = right-left
                if span < max(3,.12*t) or u < left-4.0*t or u > right+4.0*t:
                    continue
                row = (a[1-axis]+b[1-axis])/2
                lhs = np.array([left,row]) if not axis else np.array([row,left])
                rhs = lhs+span*direction
                midpoint = (left+right)/2
                outside = max(0,left-u,u-right)
                bias = abs(row-preferred-.22*t)/t
                mismatch = abs(midpoint-u)/max(t,span*.50)
                step = max(.20*t,2.5)
                sample = lhs+(rhs-lhs)*np.linspace(.04,.96,max(9,min(140,round(span/step))))[:,None]
                support = self.distance_at(sample)<=max(1.6,.035*t)
                if row <= preferred:
                    support |= (sample[:,axis]>=lo)&(sample[:,axis]<=hi)
                coverage = np.mean(support)
                blank = np.flatnonzero(np.diff(np.r_[True,support,True]))
                longest_blank = max(np.diff(blank)[::2],default=0)*span/len(sample)
                left_arrow,right_arrow = (da,db) if a[axis]<=b[axis] else (db,da)
                external = (left_arrow[axis]>.97 and right_arrow[axis]<-.97
                            and anchored[i] and anchored[j] and min(s,r)>=.92 and span<=2.6*t)
                if span<max(4,.33*t) and not external:
                    continue
                if external and outside:
                    mismatch = 0.
                if not external and span>1.1*t and (
                        coverage < .70 or longest_blank > max(.85*t,.055*span)):
                    continue
                gain = .54*(s+r) + .48*coverage + .49*(int(anchored[i])+int(anchored[j]))
                if left <= u <= right:
                    gain += .38
                internal = {round(c[axis]/max(3,.28*t)) for k,(strength,c,_) in enumerate(axis_arrows)
                            if anchored[k] and strength>=.93 and abs(c[1-axis]-row)<=max(1.7,.10*t)
                            and left+max(3,.22*t)<c[axis]<right-max(3,.22*t)}
                cost = 1.14*bias+.53*mismatch+.55*outside/t+.68*len(internal)
                if self.stroke_evidence is not None:
                    gain += .65*self.stroke_evidence(lhs,rhs,"dimension")
                options.append((gain-cost,lhs,rhs,left_arrow,right_arrow,axis))
        if not options:
            return None
        best = max(options,key=lambda item:item[0])
        return best[1:] if best[0]>.18 else None

    def underlined(self,text,pair):
        p,q,_,_,axis = pair
        if axis is None:
            return False
        lo,hi = text["lo"][axis],text["hi"][axis]
        near = text["hi"][1-axis]
        rails = self.rails[axis]
        valid = (rails[:,2]>=near-.12*self.t)&(rails[:,2]<p[1-axis]-max(2,.13*self.t))
        valid &= (rails[:,0]>p[axis]+1)&(rails[:,1]<q[axis]-1)
        valid &= (abs(rails[:,0]-lo)<.40*self.t)&(abs(rails[:,1]-hi)<.40*self.t)
        return bool(np.any(valid))

    def oblique_line(self,text):
        t = self.t
        d = text["direction"]
        n = np.array([-d[1],d[0]])
        p = text["center"]
        nearby = [(s,a,v) for s,a,v in self.arrows if abs(v@d)>.94
                  and -.25*t < (a-p)@n < 2.65*t]
        best = None
        for i,(s,a,da) in enumerate(nearby):
            for r,b,db in nearby[i+1:]:
                span = abs((a-b)@d)
                if da@db > -.85 or abs((a-b)@n)>max(2,.15*t) or span<.5*t:
                    continue
                if ((p-a)@d)*((p-b)@d)>0:
                    continue
                supported = np.mean(self.distance_at(a+np.linspace(.05,.95,17)[:,None]*(b-a))<=1.6)
                if supported < .54:
                    continue
                cost = abs(((a+b)/2-p)@n/t-.95) + .35*length((a+b)/2-p)/span
                score = s+r+supported-cost
                if self.segment_roles is not None:
                    score += .65*self.stroke_evidence(a,b,"dimension")
                if best is None or score>best[0]:
                    best = (score,a,b,da,db,None)
        return best[1:] if best and best[0]>.4 else None

    def extension_rails(self,tip,normal):
        t = self.t
        options = []
        axis = int(abs(normal[1]) > abs(normal[0]))
        if abs(normal[axis]) > .985:
            v,u = tip[1-axis], tip[axis]
            runs = self.rails[axis]
            near = runs[(abs(runs[:,2]-v)<=max(2,.12*t))&
                        (runs[:,0]<=u+max(2,.18*t))&(runs[:,1]>=u-max(2,.18*t))]
            for a,b,w in near:
                for end,sign in ((a,-1),(b,1)):
                    if (end-u)*sign >= max(2.5,.22*t):
                        p = tip.copy()
                        q = tip.copy()
                        p[1-axis] = q[1-axis] = w
                        q[axis] = end
                        options.append((p,q))
        else:
            n = np.array([-normal[1],normal[0]])
            filt = (abs(self.directions@normal)>.965)&(abs((self.a-tip)@n)<2.5)&(abs((self.b-tip)@n)<2.5)
            for i in np.flatnonzero(filt):
                a,b = self.a[i],self.b[i]
                low,high = sorted(((a-tip)@normal,(b-tip)@normal))
                if low<2 and high>-2:
                    for end in (low,high):
                        if abs(end)>2:
                            options.append((tip,tip+normal*end))
        return options

    def linear_setup(self,text,pair):
        p,q,dp,dq,axis = pair
        d = unit(q-p)
        n = np.array([-d[1],d[0]])
        self.claim_stroke(p,q,"dimension",max(1.65,.085*self.t))
        for tip,arrow in ((p,dp),(q,dq)):
            if (arrow @ d > 0 and tip is q) or (arrow @ d < 0 and tip is p):
                continue
            reach = 1.05*self.t
            if axis is not None:
                u,v = tip[axis],tip[1-axis]
                runs = self.rails[axis]
                sign = -np.sign(arrow[axis])
                valid = (abs(runs[:,2]-v)<=1.55)&(runs[:,0]<=u+1.5)&(runs[:,1]>=u-1.5)
                for a,b,row in runs[valid]:
                    span = (b-u) if sign>0 else (u-a)
                    if not reach<span<4.8*self.t:
                        continue
                    other = [abs(r[axis]-u) for s,r,w in self.arrows if s>.95 and abs(w[axis])>.97
                             and abs(r[1-axis]-row)<=1.6 and reach<(r[axis]-u)*sign<span]
                    reach = min(other,default=span)
            self.claim_stroke(tip,tip-arrow*reach,"dimension",max(1.65,.085*self.t))
        return [self.extension_rails(tip,n) for tip in (p,q)]

    def line_target(self,idx,p,kind="edge"):
        return dict(shape=kind, id=int(idx), point=p)

    def terminal(self,tip,direction):
        radius = max(2.,.13*self.t)
        options = [(length(tip-p),i) for i,(_,p,d) in enumerate(self.arrows)
                   if d@direction>.92 and length(tip-p)<=radius]
        if options:
            return dict(kind="arrow",id=min(options)[1])
        dots = [(length(tip-p),i) for i,p in enumerate(self.dots) if length(tip-p)<=radius]
        return dict(kind="dot",id=min(dots)[1]) if dots else None

    def circle_target(self,idx,p,kind=None):
        circle = self.circles[idx]
        return dict(shape=kind or ("circle" if circle["sweep"]>=6.28 else "arc"),
                    id=int(idx),point=p)

    def circle_visible(self,circle,p):
        d = p-circle["center"]
        angle = math.atan2(d[1],d[0])
        return (angle-circle["start"]+.06)%(2*math.pi) <= circle["sweep"]+.12

    def attachment(self,tip,other,options):
        t = self.t
        best = None
        axis = unit(other-tip)
        # Check short crossings at the arrow itself, as well as the ends of
        # actual strokes perpendicular to the dimension line.
        plausible = options if any(length(q-p)>.60*t for p,q in options) else options+[(tip,tip)]
        for start,end in plausible:
            span = length(end-start)
            d = unit(end-start) if span else np.array([-axis[1],axis[0]])
            n = np.array([-d[1],d[0]])
            margin = max(2,.12*t)
            priority = min(2.0,span/t)*.18
            if span and self.segment_roles is not None:
                priority += .28*self.stroke_evidence(start,end,"extension")
            for i,circle in enumerate(self.circles):
                if circle["role"] != "outline":
                    continue
                center = circle["center"]
                v = center-start
                across,along = abs(v@n),v@d
                radius = circle["radius"]
                if span and across<radius:
                    depth = math.sqrt(radius**2-across**2)
                    for contact in (along-depth,along+depth):
                        gap = contact-span
                        p = start+contact*d
                        if not -.21*t<=gap<=.43*t or not self.circle_visible(circle,p):
                            continue
                        cost = .42+1.15*abs(gap)/t-priority
                        if best is None or cost<best[0]:
                            best = (cost,self.circle_target(i,p),start,end)
                if circle["sweep"] < 6.28:
                    continue
                reach = circle["radius"] + 1.65*t
                if not span or across > margin or not -1 <= along <= span + reach:
                    continue
                gap = max(0,along-span)
                if along < max(1.,span-circle["radius"]-.35*t):
                    continue
                if gap > .65*t:
                    line_sample = end + d*np.linspace(0,gap,21)[:,None]
                    if np.mean(self.distance_at(line_sample)<=max(1.35,.06*t)) < .28:
                        continue
                cost = across/t*1.7 + gap/t*.53 - .67 - priority
                if best is None or cost<best[0]:
                    best = (cost,self.circle_target(i,center,"hole_center"),start,end)
            rel_a,rel_b = self.a-end,self.b-end
            along_a,along_b = rel_a@d,rel_b@d
            side_a,side_b = rel_a@n,rel_b@n
            crossing = (side_a*side_b<=0)&(abs(side_b-side_a)>1e-6)
            factor = np.clip(np.divide(-side_a,side_b-side_a,
                                       out=np.zeros_like(side_a),where=crossing),0,1)
            nearest = np.where(crossing,factor,(abs(side_a)>abs(side_b)).astype(float))
            along = along_a + (along_b-along_a)*nearest
            across = abs(side_a + (side_b-side_a)*nearest)
            # A separated, collinear outline is valid when the extension
            # projects a straight edge. The stroke that forms the extension
            # itself cannot be used as the measured outline.
            collinear = abs(self.directions@d)>.96
            lower = min(.20*t,span*.3) if span else 0
            usable = (across<=margin) & (along>=-max(3,min(.46*t,span+2))) & (along<=1.30*t)
            if span:
                usable &= (~collinear | (np.minimum(along_a,along_b)>=max(1,.04*t)))
            else:
                usable &= collinear & (abs(along)<max(2,.23*t))
            usable &= (self.sizes>=max(4,.22*t))
            for i in np.flatnonzero(usable):
                if self.lines[i].role != "outline":
                    continue
                p = self.a[i]+nearest[i]*self.delta[i]
                cost = 1.9*across[i]/t + abs(along[i]-lower)/t*.72 - priority
                if not span:
                    cost += .64
                if collinear[i]:
                    cost += .21
                if self.sizes[i] < .54*t:
                    cost += .28
                if self.attachment_penalties is not None:
                    cost += self.attachment_penalties[i]
                corner = abs(nearest[i] - .5) >= .40
                if best is None or cost<best[0]:
                    best = (cost,self.line_target(i,p,"corner" if corner else "edge"),start,end)
        if best is None or best[0]>.96:
            return self.direct_attachment(tip,axis),None
        _,target,start,end = best
        rail = None
        if length(end-start)>0:
            d = unit(end-start)
            clip = min(length(end-start), max(0,(target["point"]-start)@d))
            end = start+clip*d
            if clip>1:
                rail = (start,end,self.line_ids(start,end,max(1.6,.075*t)))
        return target,rail

    def direct_attachment(self, tip, axis):
        p = self.a+np.clip(np.sum((tip-self.a)*self.directions,axis=1),
                           0,self.sizes)[:,None]*self.directions
        distance = np.linalg.norm(p-tip,axis=1)
        near = (distance<=max(1.7,.078*self.t)) & (abs(self.directions@axis)<.94)
        near &= self.sizes>=max(4,.24*self.t)
        candidates = [(distance[i],self.line_target(i,p[i],
                       "corner" if min(length(p[i]-self.a[i]),length(p[i]-self.b[i]))<=2 else "edge"))
                      for i in np.flatnonzero(near) if self.lines[i].role=="outline"]
        for i,c in enumerate(self.circles):
            radial = tip-c["center"]
            gap = abs(length(radial)-c["radius"])
            if c["role"]=="outline" and gap<=max(1.5,.061*self.t) and self.circle_visible(c,tip):
                candidates.append((gap,self.circle_target(i,c["center"]+unit(radial)*c["radius"])))
        return min(candidates,key=lambda item:item[0])[1] if candidates else None

    def leader_paths(self,text):
        t = self.t
        lo,hi = text["lo"],text["hi"]
        shelves = []
        shelf_depth = (3.1 if text["kind"] in ("thread","hole_note") else
                       1.15 if text["kind"]=="linear" else 1.45)
        for a,b,y in self.rails[0]:
            if not lo[1]+.76*(hi[1]-lo[1]) <= y <= hi[1]+shelf_depth*t or b-a < .7*t:
                continue
            overlap = min(hi[0]+1.2*t,b)-max(lo[0]-1.2*t,a)
            if overlap < min(.50*(hi[0]-lo[0]),t):
                continue
            if b-a > max(hi[0]-lo[0]+8*t,2.4*(hi[0]-lo[0])):
                continue
            for elbow in (np.array([a,y]), np.array([b,y])):
                shelves.append((np.array([a,y]),np.array([b,y]),elbow,
                                abs(y-hi[1]-.20*t)/t+.35*max(0,y-hi[1]-.67*t)/t))
        options = []
        for a,b,elbow,base_cost in shelves:
            deltas = self.arrow_tips-elbow
            spans = np.linalg.norm(deltas,axis=1)
            valid = (spans>=.36*t)&(spans<=64*t)&(
                np.sum(deltas*self.arrow_directions,axis=1)>=spans*.984)&(
                np.min(abs(deltas),axis=1)>=np.maximum(.22*t,spans*.08))
            for j in np.flatnonzero(valid):
                score,p,d = self.arrows[j]
                delta,span = deltas[j],spans[j]
                err = abs(cross(delta,d))
                samples = elbow+np.linspace(.05,.97,max(23,round(span/3)))[:,None]*delta
                coverage = np.mean(self.distance_at(samples)<=1.80)
                if coverage>.65:
                    options.append((1.3*score+coverage-.31*base_cost-2*err/span,
                                    [b if length(a-elbow)<1 else a,elbow,p],d))
            # Some leaders have no clearly resolved V. Walk an oblique line
            # incident on the landing, and let its tip match real geometry.
            for endpoint,opposite in ((self.a,self.b),(self.b,self.a)):
                distance = np.linalg.norm(endpoint-elbow,axis=1)
                incline = abs(self.directions[:,1])
                for i in np.flatnonzero((distance<=max(2.5,.13*t)) &
                                        (incline>.18)&(self.sizes>=.28*t)&(self.sizes<=24*t)):
                    vec = opposite[i]-elbow
                    if abs(vec[0]) < max(.22*t,.08*self.sizes[i]):
                        continue
                    tip = self.trace_leader(elbow,opposite[i])
                    if length(tip-elbow)<.63*t:
                        continue
                    anchor = b if length(a-elbow)<1 else a
                    traced = length(tip-elbow)
                    first = length(opposite[i]-elbow)
                    score = 1.22-.38*base_cost-.32*distance[i]/t
                    if traced>=max(3.4*t,1.9*first):
                        score += .52
                    direction = unit(tip-elbow)
                    options.append((score,[anchor,elbow,tip],direction))
                    if text["kind"] in ("diameter","radius","thread","hole_note"):
                        for target in self.circle_along_leader(elbow,tip):
                            options.append((score+.15,[anchor,elbow,target],unit(target-elbow)))
        # A direct leader can be drawn without a horizontal landing.
        for score,p,d in self.arrows:
            rel = p-text["center"]
            along,across = rel@d,abs(cross(rel,d))
            limit = 2.2 if abs(d @ text["direction"])>.92 else 1.4
            if not .55*t<=along<=12*t or across>limit*t:
                continue
            sample = p-np.linspace(.15,.76,15)[:,None]*along*d
            coverage = np.mean(self.distance_at(sample)<=1.55)
            if coverage>=.75:
                options.append((score+coverage-.38*across/t,[p-d*along*.81,p],d))
        if text["kind"] in ("chamfer","diameter","radius"):
            offset = text["center"]-self.a
            along = (offset*self.directions).sum(axis=1)
            foot = self.a+np.clip(along,0,self.sizes)[:,None]*self.directions
            distance = np.linalg.norm(foot-text["center"],axis=1)
            support = (distance<=1.35*t)&(self.sizes>=.64*t)&(self.sizes<=22*t)
            support &= (abs(self.directions@text["direction"])>.88)
            for i in np.flatnonzero(support & (np.min(abs(self.directions),axis=1)>.16)):
                for start,end in ((foot[i],self.a[i]),(foot[i],self.b[i])):
                    if length(end-start)<.65*t:
                        continue
                    tip = self.follow_line(start,end)
                    if length(tip-start) < 15*t:
                        options.append((1.19-.45*distance[i]/t,[start,tip],unit(tip-start)))
        return options

    def linear_leader(self,text):
        if abs(text["direction"][0])<.88:
            return None,None
        text = {**text,"kind":"linear"}
        options = []
        for score,path,d in self.leader_paths(text):
            if len(path)!=3:
                continue
            pair = self.span_at_leader(path[-1],text["direction"])
            if pair:
                a,b,direction = pair
                difference = abs(((a+b)*.5-path[-1])@direction)
                if self.segment_roles is not None:
                    score += .50*self.stroke_evidence(path[-2],path[-1],"leader")
                    score += .65*self.stroke_evidence(a,b,"dimension")
                options.append((score-difference/self.t,path,pair))
        return max(options,key=lambda item:item[0])[1:] if options else (None,None)

    def trace_leader(self, elbow, end):
        """Trace a straight callout across intersections in the ink image."""
        key = (*elbow,*end)
        if key in self.leader_traces:
            return self.leader_traces[key]
        t = self.t
        d = unit(end-elbow)
        normal = np.array([-d[1],d[0]])
        span = length(end-elbow)
        spread = min(.10,max(.024,2.0/span))
        angles = np.linspace(-spread,spread,41)
        directions = np.cos(angles[:,None])*d + np.sin(angles[:,None])*normal
        steps = np.arange(2,min(64*t,.68*max(self.ink.shape))+1,1.5)
        sample = elbow+directions[:,None,:]*steps[None,:,None]
        support = self.distance_at(sample)<=max(1.35,min(2.2,.055*t))
        gap = max(3,min(6,round(.15*t)))
        if len(steps)<gap:
            return end
        gaps = np.lib.stride_tricks.sliding_window_view(support,gap,axis=1).any(axis=-1)
        first = np.argmax(~gaps,axis=1)
        first = np.where(gaps.all(axis=1),len(steps)-1,first)
        best = int(np.argmax(steps[first]-abs(angles)*span))
        tip = sample[best,first[best]].copy() if steps[first[best]]>=span-2 else end
        self.leader_traces[key] = tip
        return tip

    def circle_along_leader(self,elbow,end):
        t = self.t
        d = unit(end-elbow)
        reach = length(end-elbow)
        for circle in self.circles:
            if circle["role"] != "outline":
                continue
            c,r = circle["center"],circle["radius"]
            local = c-elbow
            along,off = local@d,abs(cross(local,d))
            limit = min(64*t,reach*1.9+5*t)
            if off>=r or along-r>limit or along+r<reach-.65*t:
                continue
            depth = math.sqrt(r*r-off*off)
            for span in (along-depth,along+depth):
                if not max(.75*t,reach-.52*t)<=span<=limit:
                    continue
                tip = elbow+span*d
                if not self.circle_visible(circle,tip):
                    continue
                samples = elbow+np.linspace(.04,.99,33)[:,None]*(tip-elbow)
                support = self.distance_at(samples)<=max(1.6,.065*t)
                if np.mean(support)>=.88 and not np.any(~support[:-2]&~support[1:-1]&~support[2:]):
                    beyond = tip+d*np.linspace(.18*t,.65*t,6)[:,None]
                    if np.mean(self.distance_at(beyond)<=max(1.5,.05*t))<=.50:
                        yield tip

    def follow_line(self, start, end):
        direction = unit(end-start)
        normal = np.array([-direction[1],direction[0]])
        near = np.vstack((self.a,self.b))-start
        along = near@direction
        fit_points = near[(along>=0)&(along<3.2*self.t)&
                          (abs(near@normal)<max(2.8,.085*self.t)+.055*along)]
        if len(fit_points)>=4 and np.ptp(fit_points@direction)>.42*self.t:
            vx,vy,x,y = cv2.fitLine(fit_points.astype(np.float32),cv2.DIST_HUBER,0,.01,.01).ravel()
            fitted = np.array([vx,vy])
            if abs(fitted@direction)>.97:
                direction = fitted * (1 if fitted@direction>0 else -1)
                normal = np.array([-direction[1],direction[0]])
                start = start + np.clip(np.array([x,y])@normal,-2.5,2.5)*normal
        along_a = (self.a-start)@direction
        along_b = (self.b-start)@direction
        lo,hi = np.minimum(along_a,along_b),np.maximum(along_a,along_b)
        margin = max(2.1,self.t*.078)
        aligned = (abs((self.a-start)@normal)<=margin) & (abs((self.b-start)@normal)<=margin)
        aligned &= (hi>0)&(lo<64*self.t)&(abs(self.directions@direction)>.94)
        reach = length(end-start)
        for a,b in sorted(zip(lo[aligned],hi[aligned])):
            if a>reach+max(2.5,.13*self.t):
                if a>reach+.34*self.t:
                    break
                bridge = start+direction*np.linspace(reach,a,9)[:,None]
                if np.mean(self.distance_at(bridge)<=max(1.8,.061*self.t)) < .67:
                    break
            reach = max(reach,b)
        return start+direction*reach

    def leader_target(self,path,d,kind):
        t = self.t
        tip = path[-1]
        candidates = []
        if kind != "chamfer":
            for i,c in enumerate(self.circles):
                if c["role"] != "outline":
                    continue
                if kind in ("thread","hole_note","diameter") and c["sweep"] < 6.28:
                    continue
                if kind=="radius" and c["sweep"]>=6.28:
                    continue
                delta = tip-c["center"]
                if not self.circle_visible(c,tip) or length(delta)<1e-6:
                    continue
                dist = abs(length(delta)-c["radius"])
                if dist<=max(2,.29*t if kind=="radius" else .24*t):
                    p = c["center"]+unit(delta)*c["radius"]
                    candidates.append((dist/t,self.circle_target(i,p)))
        else:
            spans = np.clip(np.einsum("ij,ij->i",tip-self.a,self.delta) /
                            np.maximum(self.sizes**2,1e-9),0,1)
            p = self.a+spans[:,None]*self.delta
            distances = np.linalg.norm(p-tip,axis=1)
            angle = np.degrees(np.arctan2(abs(self.delta[:,1]),abs(self.delta[:,0])))
            valid = (distances<=max(2.2,.21*t))&(abs(angle-45)<=13)&(self.sizes<=4.5*t)
            for i in np.flatnonzero(valid):
                if self.lines[i].role == "outline" and abs(self.directions[i]@d)<.96:
                    candidates.append((distances[i]/t,self.line_target(i,p[i])))
        return min(candidates,key=lambda x:x[0]) if candidates else (2.5,None)

    def tangent_fillet(self, tip):
        """Recover a small fillet from two straight tangents and the ink."""
        t = self.t
        p = self.a+np.clip(np.sum((tip-self.a)*self.directions,axis=1),0,self.sizes)[:,None]*self.directions
        near = np.flatnonzero((np.linalg.norm(p-tip,axis=1)<1.6*t)&(self.sizes>=.56*t))
        near = [i for i in near if self.lines[i].role=="outline"]
        radii = np.arange(3.3,2.15*t,.36)
        best = None
        for k,i in enumerate(near):
            for j in near[k+1:]:
                u,v = self.directions[[i,j]]
                den = cross(u,v)
                if abs(den)<.44:
                    continue
                corner = self.a[i]+cross(self.a[j]-self.a[i],v)/den*u
                if length(corner-tip)>1.4*t:
                    continue
                offsets = np.array([self.a[[i,j]]-corner,self.b[[i,j]]-corner])
                projections = np.einsum("mij,ij->mi",offsets,np.array([u,v]))
                signs = np.where(abs(projections[0])>abs(projections[1]),projections[0],projections[1])
                u = u*np.sign(signs[0])
                v = v*np.sign(signs[1])
                projections *= np.sign(signs)
                starts = projections.min(axis=0)
                ends = projections.max(axis=0)
                half = .5*math.acos(float(np.clip(u@v,-1,1)))
                sweep = math.pi-2*half
                if min(starts)<-.30*t or not .46<sweep<2.3:
                    continue
                distances = radii/math.tan(half)
                selected = (distances[:,None]>=starts-.36*t)&(distances[:,None]<=starts+.30*t)
                valid = selected.all(axis=1)&(distances<=min(ends)-.22*t)
                valid &= radii*(1-math.cos(sweep/2))>=1.3
                r,along = radii[valid],distances[valid]
                if not len(r):
                    continue
                centers = corner+r[:,None]*unit(u+v)/math.sin(half)
                radial = corner+along[0]*u-centers[0]
                start = math.atan2(radial[1],radial[0])
                end_radial = corner+along[0]*v-centers[0]
                if cross(radial,end_radial)<0:
                    start = math.atan2(end_radial[1],end_radial[0])
                angle = start+sweep*np.linspace(.07,.93,25)
                points = centers[:,None,:]+r[:,None,None]*np.column_stack((np.cos(angle),np.sin(angle)))
                support = self.distance_at(points)
                error = np.linalg.norm(points-tip,axis=2).min(axis=1)
                sample = (np.mean(support<=1.15,axis=1)>=.86)&(error<=max(2.3,.35*t))
                if not np.any(sample):
                    continue
                cost = (np.mean(np.minimum(3,support)**2,axis=1) +
                        .48*error/t + .24*np.mean(abs(along[:,None]-starts),axis=1)/t)
                candidate = int(np.argmin(np.where(sample,cost,np.inf)))
                if best is None or cost[candidate]<best[0]:
                    arc = dict(center=centers[candidate],radius=float(r[candidate]),start=start,
                               sweep=sweep,role="outline")
                    at = points[candidate,np.argmin(np.linalg.norm(points[candidate]-tip,axis=1))]
                    best = (float(cost[candidate]),arc,at)
        return best

    def leader(self,text):
        options = []
        for score,path,d in self.leader_paths(text):
            cost,target = self.leader_target(path,d,text["kind"])
            if self.stroke_evidence is not None:
                score += .50*self.stroke_evidence(path[-2],path[-1],"leader")
            options.append((score-.60*cost,path,target,None))
            if text["kind"]=="radius":
                fit = self.tangent_fillet(path[-1])
                if fit:
                    cost,arc,at = fit
                    if target is not None:
                        seed = self.circles[target["id"]]
                        if abs(seed["radius"]-arc["radius"])<=1.15 and length(
                                seed["center"]-arc["center"])<=1.7:
                            arc["center"] = (seed["center"]+arc["center"])*.5
                            arc["radius"] = (seed["radius"]+arc["radius"])*.5
                            at = arc["center"]+unit(at-arc["center"])*arc["radius"]
                    options.append((score+.08-.68*cost,path,at,arc))
        if not options:
            return None,None
        quality,path,target,arc = max(options,key=lambda item:item[0])
        if quality<.15:
            return None,None
        if arc is not None:
            i = len(self.circles)
            self.circles.append(arc)
            target = self.circle_target(i,target)
        for a,b in zip(path,path[1:]):
            ids = self.line_ids(a,b,max(1.6,.09*self.t))
            if target and target["shape"] in ("edge","corner"):
                ids = [i for i in ids if i!=target["id"]]
            self.mark(ids,"leader")
        return path,target

    def angular(self,text):
        t = self.t
        best = None
        for i,arc in enumerate(self.circles):
            if not .24<arc["sweep"]<3.25:
                continue
            center,r = arc["center"],arc["radius"]
            delta = text["center"]-center
            if abs(length(delta)-r)>2.0*t or not self.circle_visible(arc,text["center"]):
                continue
            targets = []
            tips = []
            for end in (0,1):
                theta = arc["start"]+end*arc["sweep"]
                ray = np.array([math.cos(theta),math.sin(theta)])
                tip = center+r*ray
                nearby = [(s,p) for s,p,d in self.arrows if length(p-tip)<.68*t and abs(d@ray)<.40]
                if not nearby:
                    direction = np.array([-ray[1],ray[0]])*(1 if not end else -1)
                    candidates = (tip+np.linspace(-.76*t,.25*t,13)[:,None]*direction)
                    nearby = [(float(s),p) for s,p in zip(self.wing_scores(candidates,direction),candidates)
                              if s >= .73]
                if not nearby:
                    break
                tip = max(nearby,key=lambda pair:pair[0])[1]
                tips.append(tip)
                matches = []
                for j in self.line_ids(center,tip,max(2.3,.15*t)):
                    line = self.lines[j]
                    if line.role != "outline" or line.size<.55*t:
                        continue
                    p = min((line.a,line.b),key=lambda p:length(p-center))
                    matches.append((length(p-center),self.line_target(j,p)))
                targets.append(min(matches,key=lambda item:item[0])[1] if matches else None)
            if len(tips)<2:
                continue
            cost = abs(length(delta)-r)/t + (2-sum(x is not None for x in targets))
            if best is None or cost<best[0]:
                best = (cost,i,tips,targets)
        if best is None:
            return None,[],None
        _,i,tips,targets = best
        self.circles[i]["role"] = "dimension"
        return tips,targets,i


def recover_angle_labels(texts, geometry):
    """Group separated digit boxes along the tangent of a dimension arc."""
    t = geometry.t
    digits = [(i,x) for i,x in enumerate(texts) if not x["excluded"]
              and re.fullmatch(r"\d",normalize(x["text"]))
              and max(x["hi"]-x["lo"])>=.48*t]
    for arc in geometry.circles:
        if not .39<=arc["sweep"]<=2.9 or arc["radius"]<2.2*t or arc["role"]!="outline":
            continue
        center = arc["center"]
        nearby = [(i,x) for i,x in digits if not x["excluded"]
                  and .16*t<abs(length(x["center"]-center)-arc["radius"])<1.58*t
                  and geometry.circle_visible(arc,x["center"])]
        best = None
        for k,(i,a) in enumerate(nearby):
            for j,b in nearby[k+1:]:
                midpoint = (a["center"]+b["center"])/2
                radial = unit(midpoint-center)
                tangent = np.array([-radial[1],radial[0]])
                if tangent[0]<0:
                    tangent = -tangent
                along = (b["center"]-a["center"])@tangent
                across = abs((b["center"]-a["center"])@radial)
                if not .40*t<abs(along)<1.43*t or across>.43*t:
                    continue
                order = (i,j) if along>0 else (j,i)
                raw = "".join(normalize(texts[index]["text"]) for index in order)
                value = int(raw)
                if not 10<=value<=99:
                    continue
                cost = across/t + .32*abs(abs(along)/t-.73)
                if best is None or cost<best[0]:
                    best = (cost,a,b,order,value,tangent)
        if best is None:
            continue
        _,a,b,indices,value,direction = best
        lo,hi = np.minimum(a["lo"],b["lo"]),np.maximum(a["hi"],b["hi"])
        candidate = dict(text=f"{value}°",score=min(a["score"],b["score"]),
                         center=(lo+hi)/2,direction=direction,lo=lo,hi=hi,
                         quad=np.array([lo,[hi[0],lo[1]],hi,[lo[0],hi[1]]]),
                         kind="angle",value=float(value),count=None,excluded=None,
                         source_text_ids=list(indices))
        # Preserve digits separately if the apparent arc has no arrow pair.
        tips,_,curve_id = geometry.angular(candidate)
        if tips is not None:
            geometry.circles[curve_id]["role"] = "outline"
            texts.append(candidate)
            a["excluded"] = b["excluded"] = "merged_angle_fragment"


def recover_linear_labels(texts, geometry, gray):
    """Rejoin separated, same-baseline digits inside a single arrow interval."""
    t = geometry.t
    digits = [(i,x) for i,x in enumerate(texts) if not x["excluded"] and x["score"]>=.55
              and not x.get("source_text_ids")
              and re.fullmatch(r"\d",normalize(x["text"]))]
    options = []
    for axis, direction in enumerate((np.array([1.,0.]),np.array([0.,-1.]))):
        v = 1-axis
        candidates = [(i,x) for i,x in digits if
                      .43*t <= x["hi"][v]-x["lo"][v] <= 1.5*t and
                      abs(x["direction"]@direction)>.80]
        if len(candidates)<2:
            continue
        centers = np.array([x["center"] for _,x in candidates])
        tree = cKDTree(centers)
        for a,b in tree.query_pairs(1.83*t):
            i,text_a = candidates[a]
            j,text_b = candidates[b]
            u1,u2 = sorted((centers[a,axis],centers[b,axis]))
            dv = abs(centers[a,v]-centers[b,v])
            if dv>.19*t or not .33*t<u2-u1<1.77*t:
                continue
            low,high = np.minimum(text_a["lo"],text_b["lo"]),np.maximum(text_a["hi"],text_b["hi"])
            if high[axis]-low[axis] > 2.9*t:
                continue
            data = dict(center=(low+high)/2,lo=low,hi=high,direction=direction)
            pair = geometry.linear_line(data)
            if pair is None:
                continue
            p,q = pair[:2]
            # Both boxes must lie inside the same span. Keep neighbouring
            # short dimension labels separate when an arrow lies between.
            if u1 < p[axis]+.16*t or u2 > q[axis]-.16*t:
                continue
            if any(abs(s[axis]-data["center"][axis])<.48*(u2-u1) and
                   abs(s[v]-p[v])<max(1.8,.085*t) and abs(d[axis])>.97 and score>=1.05
                   for score,s,d in geometry.arrows):
                continue
            key = (axis,round(p[axis]/2),round(q[axis]/2),round(p[v]/2))
            options.append((key,dv/t,axis,direction,i,j))
    groups = defaultdict(list)
    for key,cost,axis,direction,i,j in options:
        groups[key].append((cost,axis,direction,i,j))
    for group in sorted(groups.values(),key=lambda g:max(len(g),1)/(1+min(x[0] for x in g)),
                        reverse=True):
        _,axis,direction,i,j = min(group,key=lambda x:x[0])
        if texts[i]["excluded"] or texts[j]["excluded"]:
            continue
        indices = {i,j}
        for _,_,_,a,b in group:
            if indices.intersection((a,b)) and not texts[a]["excluded"] and not texts[b]["excluded"]:
                indices.update((a,b))
        if len(indices)>4:
            continue
        order = sorted(indices,key=lambda k:texts[k]["center"]@direction)
        glyphs = [texts[k] for k in order]
        raw = normalize(glyphs[0]["text"])
        for left,right in zip(glyphs,glyphs[1:]):
            u = sorted((left["center"][axis],right["center"][axis]))
            v = 1-axis
            lower_bound = min(left["hi"][v],right["hi"][v])-.32*t
            upper_bound = max(left["hi"][v],right["hi"][v])+.08*t
            start,stop = round(u[0]+.21*t),round(u[1]-.21*t)
            lo,hi = max(0,round(lower_bound)),min(gray.shape[axis],round(upper_bound)+1)
            patch = gray[lo:hi,start:stop] if axis==0 else gray[start:stop,lo:hi]
            if patch.size and patch.shape[0]>=2 and patch.shape[1]>=2 and "." not in raw:
                _,_,stats,_ = cv2.connectedComponentsWithStats((patch<180).astype(np.uint8),connectivity=8)
                if any(0<x and 0<y and x+w<patch.shape[1] and y+h<patch.shape[0] and
                       .045*t<=max(w,h)<=.25*t and .5<=w/h<=2 and n>=.55*w*h
                       for x,y,w,h,n in stats[1:]):
                    raw += "."
            raw += normalize(right["text"])
        if raw.startswith("0") and not raw.startswith("0."):
            continue
        lo,hi = np.min([x["lo"] for x in glyphs],axis=0),np.max([x["hi"] for x in glyphs],axis=0)
        texts.append(dict(text=raw,score=min(x["score"] for x in glyphs),center=(lo+hi)/2,
                          direction=direction,lo=lo,hi=hi,kind="linear",value=float(raw),count=None,
                          quad=np.array([lo,[hi[0],lo[1]],hi,[lo[0],hi[1]]]),
                          excluded=None,source_text_ids=order))
        for x in glyphs:
            x["excluded"] = "merged_linear_fragment"


def reread_linear_labels(texts, geometry, gray):
    """Read a clean crop of adjacent strokes on one dimension baseline."""
    t = geometry.t
    _,labels,stats,centers = cv2.connectedComponentsWithStats((gray<207).astype(np.uint8))
    stats,centers = stats[1:],centers[1:]
    fragments = {i for i,x in enumerate(texts) if not x["excluded"] and x["kind"]=="linear"
                 and re.fullmatch(r"[0-9.']+",normalize(x["text"]))}
    groups = {}
    small_dots = (stats[:,2:4].min(axis=1)>=max(2,.07*t))&(
        stats[:,2:4].max(axis=1)<=.28*t)&(stats[:,4]>=.48*stats[:,2]*stats[:,3])
    for axis,direction in enumerate((np.array([1.,0.]),np.array([0.,-1.]))):
        cross_axis = 1-axis
        heights,widths = stats[:,2+cross_axis],stats[:,2+axis]
        ids = np.flatnonzero((heights>=.46*t)&(heights<=1.54*t)&(widths>=2)&(widths<=.91*t))
        if not len(ids):
            continue
        tree = cKDTree(centers[ids])
        for i in sorted(fragments):
            x = texts[i]
            raw = normalize(x["text"])
            if abs(x["direction"][axis])<.88 and len(raw)>2:
                continue
            near = ids[tree.query_ball_point(x["center"],4.1*t)]
            near = near[abs(centers[near,cross_axis]-x["center"][cross_axis])<=.29*t]
            for seed in near[np.all((centers[near]>=x["lo"]-.12*t)&
                                    (centers[near]<=x["hi"]+.12*t),axis=1)]:
                collinear = near[abs(centers[near,cross_axis]-centers[seed,cross_axis])<=.17*t]
                ordered = sorted(collinear,key=lambda j:stats[j,axis])
                run = [int(seed)]
                k = ordered.index(seed)
                for start,end in ((ordered[:k][::-1],-1),(ordered[k+1:],1)):
                    prev = seed
                    for j in start:
                        gap = (stats[j,axis]-stats[prev,axis]-widths[prev] if end==1 else
                               stats[prev,axis]-stats[j,axis]-widths[j])
                        allows_decimal = False
                        if .49*t<gap<=1.85*t:
                            start_pos,stop_pos = sorted((centers[prev,axis],centers[j,axis]))
                            baseline = max(stats[prev,cross_axis]+heights[prev],
                                           stats[j,cross_axis]+heights[j])
                            allows_decimal = np.any(small_dots & (centers[:,axis]>start_pos)
                                                    & (centers[:,axis]<stop_pos)
                                                    & (abs(centers[:,cross_axis]-baseline)<=.23*t))
                        if not -.18*t<=gap<=.49*t and not allows_decimal:
                            break
                        run.append(int(j))
                        prev = j
                if not 1<=len(run)<=6:
                    continue
                key = axis,tuple(sorted(run))
                if key not in groups:
                    groups[key] = set()
                groups[key].add(i)
        for a,b in geometry.supported_spans:
            if abs(b[axis]-a[axis])<.85*t or abs(a[cross_axis]-b[cross_axis])>1.5:
                continue
            offset = a[cross_axis]-centers[ids,cross_axis]
            inside = (offset>=.38*t)&(offset<=1.47*t)
            inside &= (centers[ids,axis]>=a[axis]-.12*t)&(centers[ids,axis]<=b[axis]+.12*t)
            near = ids[inside]
            if not 2<=len(near)<=6 or np.ptp(centers[near,cross_axis])>.18*t:
                continue
            order = near[np.argsort(stats[near,axis])]
            gaps = stats[order[1:],axis]-stats[order[:-1],axis]-widths[order[:-1]]
            if np.any(gaps<-.16*t) or np.any(gaps>.70*t):
                continue
            key = axis,tuple(sorted(map(int,near)))
            groups.setdefault(key,set())
    proposals = []
    patches = []
    for (axis,run),indices in groups.items():
        bounds = stats[list(run)]
        low = bounds[:,:2].min(axis=0)
        high = (bounds[:,:2]+bounds[:,2:4]).max(axis=0)
        center = (low+high)/2
        direction = np.array([1.,0.]) if axis==0 else np.array([0.,-1.])
        if any(np.any(texts[i]["center"]<low-.23*t) or
               np.any(texts[i]["center"]>high+.23*t) for i in indices):
            continue
        widest = max((normalize(texts[i]["text"]) for i in indices),key=len,default="")
        if sum(c.isdigit() for c in widest)>len(run):
            continue
        if len(indices)==1 and len(run)==1 and widest in "1234578":
            continue
        candidate = dict(center=center,direction=direction,lo=low,hi=high)
        pair = geometry.linear_line(candidate)
        if pair is None:
            if len(indices)<2 or geometry.linear_leader(candidate)[1] is None:
                continue
        else:
            a,b,_,_,pair_axis = pair
            margin = 2.20*t if "." in widest else 1.35*t
            if pair_axis!=axis or (high[axis]-low[axis] > length(b-a)+margin and
                                   a[axis]<center[axis]<b[axis]):
                continue
        x,y = low
        u,v = high
        crop = cv2.bitwise_not(np.isin(labels[y:v,x:u],np.array(run)+1).astype(np.uint8)*255)
        # Keep small decimal dots near the digit baseline.
        for j in np.unique(labels[y:v,x:u]):
            if j==0 or j-1 in run:
                continue
            px,py,w,h,area = stats[j-1]
            bottom = (py+h) if axis==0 else (px+w)
            if (.07*t<=min(w,h)<=max(w,h)<=.28*t and .47*w*h<=area
                    and abs(bottom-high[1-axis])<=.23*t and
                    low[axis]<centers[j-1,axis]<high[axis]):
                crop[labels[y:v,x:u]==j] = 0
        if axis:
            crop = cv2.rotate(crop,cv2.ROTATE_90_CLOCKWISE)
        crop = cv2.resize(crop,None,fx=1.55,fy=1,interpolation=cv2.INTER_LINEAR)
        pad = max(2,round(.11*t))
        crop = cv2.copyMakeBorder(crop,pad,pad,pad,pad,cv2.BORDER_CONSTANT,value=255)
        patches.append(cv2.cvtColor(crop,cv2.COLOR_GRAY2BGR))
        proposals.append((indices,candidate,run,widest))
    if not patches:
        return
    readings,_ = local_engine().text_rec(patches)
    for (indices,candidate,run,widest),(raw,score) in sorted(zip(proposals,readings),
            key=lambda x:(len(x[0][0]),len(x[0][2]),x[1][1]),reverse=True):
        raw = normalize(raw)
        if (score<(.89 if indices else .955) or not re.fullmatch(NUMBER,raw) or
                not float(raw)>0 or sum(c.isdigit() for c in raw)!=len(run) or
                any(texts[i]["excluded"] for i in indices)):
            continue
        if len(indices)==1 and raw==widest:
            continue
        lo,hi = candidate["lo"],candidate["hi"]
        # A complete nearby label takes precedence over a different reading
        # of just part of its ink, including reference and tolerance marks.
        if any(i not in indices and not x["excluded"] and
               abs(x["direction"]@candidate["direction"])>.88 and
               np.all(x["center"]>=lo-.10*t) and np.all(x["center"]<=hi+.10*t)
               for i,x in enumerate(texts)):
            continue
        texts.append(dict(**candidate,text=raw,score=float(score),kind="linear",value=float(raw),
                          count=None,quad=np.array([lo,[hi[0],lo[1]],hi,[lo[0],hi[1]]]),
                          excluded=None,source_text_ids=sorted(indices)))
        for i in indices:
            texts[i]["excluded"] = "reread_linear_fragment"
        inside = np.all((geometry.a>=lo-1)&(geometry.a<=hi+1)&
                        (geometry.b>=lo-1)&(geometry.b<=hi+1),axis=1)
        for i in np.flatnonzero(inside):
            sampled = np.rint(geometry.a[i]+np.linspace(0,1,5)[:,None]*geometry.delta[i]).astype(int)
            x,y = sampled.T
            if np.count_nonzero(np.isin(labels[y,x],np.array(run)+1))>=4:
                geometry.mark([i],"text")


def identify_views(geometry):
    t = geometry.t
    height,width = geometry.ink.shape
    shrink = min(1,1.8/t)
    mask = np.zeros((round(height*shrink),round(width*shrink)),np.uint8)
    for line in geometry.lines:
        if line.role=="outline" and line.size>=max(4,.32*t):
            cv2.line(mask,tuple(np.rint(line.a*shrink).astype(int)),
                     tuple(np.rint(line.b*shrink).astype(int)),1,1)
    _,labels,stats,_ = cv2.connectedComponentsWithStats(
        cv2.dilate(mask, np.ones((3,3),np.uint8)),connectivity=8)
    big = [i for i,(x,y,w,h,n) in enumerate(stats) if i and n>11 and
           max(w,h)>2.6*t*shrink and min(w,h)>.45*t*shrink]
    boxes = {}
    for i in sorted(big,key=lambda i: int(stats[i,2])*int(stats[i,3]),reverse=True):
        x,y,w,h,_ = stats[i]
        r = np.array([x,y,x+w,y+h],dtype=float)/shrink
        enclosing = next((j for j,s in boxes.items() if np.all(r[:2]>=s[:2]-1.0*t)
                          and np.all(r[2:]<=s[2:]+1.0*t)),None)
        if enclosing is None:
            boxes[i] = r
    views = [dict(id=i,bounds=box,line_ids=[],curve_ids=[]) for i,box in enumerate(boxes.values())]

    def nearest(p, limit=8*t):
        distances = [length(np.maximum(0,np.maximum(v["bounds"][:2]-p,p-v["bounds"][2:])))
                     if v["bounds"] is not None else math.inf for v in views]
        if distances and min(distances)<=limit:
            return int(np.argmin(distances))
        return None

    memberships = {}
    for i,line in enumerate(geometry.lines):
        if line.role!="outline":
            continue
        view = nearest((line.a+line.b)/2)
        if view is not None:
            views[view]["line_ids"].append(i)
            memberships["line",i]=view
    for i,c in enumerate(geometry.circles):
        if c["role"]!="outline":
            continue
        view = nearest(c["center"])
        if view is not None:
            views[view]["curve_ids"].append(i)
            memberships["curve",i]=view
    unattached_lines = [i for i,line in enumerate(geometry.lines)
                        if line.role=="outline" and ("line",i) not in memberships]
    unattached_curves = [i for i,c in enumerate(geometry.circles)
                         if c["role"]=="outline" and ("curve",i) not in memberships]
    if unattached_lines or unattached_curves or not views:
        views.append(dict(id=len(views),bounds=None,line_ids=unattached_lines,
                          curve_ids=unattached_curves))
    return views,memberships,nearest


def matching_holes(dimension, curves, view):
    targets = dimension["targets"]
    if len(targets)!=1 or not targets[0] or targets[0]["shape"]!="circle":
        return []
    anchor = targets[0]["id"]
    ids = [anchor]
    if view is None or view["bounds"] is None:
        return ids
    radius = curves[anchor]["radius"]
    for i in view["curve_ids"]:
        circle = curves[i]
        if (i==anchor or circle["role"]!="outline" or circle["sweep"]<6.28
                or abs(circle["radius"]-radius)>max(1.3,.06*radius)):
            continue
        if all(length(circle["center"]-curves[j]["center"])>max(2.,.24*radius) for j in ids):
            ids.append(i)
    return ids


def mark_finish_symbols(geometry, texts):
    t = geometry.t
    for text in texts:
        if not re.match(r"^[\\/]*R[AZ][.\dIL]",normalize(text["text"])):
            continue
        if text["excluded"] in ("frame_or_zone","title_or_tolerance_table","revision_table"):
            continue
        lo,hi = text["lo"]-.72*t,text["hi"]+.72*t
        mid = (geometry.a+geometry.b)/2
        local = (np.all((mid>=lo)&(mid<=hi),axis=1)&
                 np.all((geometry.a>=lo-.2*t)&(geometry.a<=hi+.2*t),axis=1)&
                 np.all((geometry.b>=lo-.2*t)&(geometry.b<=hi+.2*t),axis=1)&
                 (geometry.sizes<=2.0*t))
        diagonal = local & (np.min(abs(geometry.directions),axis=1)>.25)&(geometry.sizes>=.24*t)
        if np.count_nonzero(diagonal)<2:
            continue
        geometry.mark(np.flatnonzero(local),"text")


def dimension_objects(texts, geometry, use_chain=False, labels=None, segmentation="off"):
    result = []
    pending = []
    pairs = []
    order = sorted((i for i,t in enumerate(texts) if not t["excluded"]),
                   key=lambda i:texts[i]["kind"]=="ref")
    for i in order:
        text = texts[i]
        kind = text["kind"]
        data = dict(text_id=i, kind=kind, value=text["value"], count=text["count"],
                    dimension_line=None, extensions=[], leader=None, targets=[])
        if kind == "ref":
            data["reference_mark"] = "ocr"
        result.append(data)
        if kind not in ("linear","diameter","ref"):
            continue
        pair = geometry.linear_line(text)
        if pair is None:
            continue
        p,q,*_ = pair
        if any(max(length(p-a),length(q-b))<max(2,.17*geometry.t) or
               max(length(p-b),length(q-a))<max(2,.17*geometry.t) for a,b in pairs):
            continue
        pairs.append((p,q))
        data["dimension_line"] = [p,q]
        data["terminals"] = [geometry.terminal(tip,d) for tip,d in zip((p,q),pair[2:4])]
        if kind != "ref" and geometry.underlined(text,pair):
            data["kind"] = "ref"
            data["reference_mark"] = "underline"
        pending.append((data,geometry.linear_setup(text,pair)))
    for data in result:
        if data["kind"] not in ("linear","ref") or data["dimension_line"] is not None:
            continue
        text = texts[data["text_id"]]
        path,pair = geometry.linear_leader(text)
        if pair is None:
            continue
        p,q,direction = pair
        if any(max(length(p-a),length(q-b))<max(2,.17*geometry.t) for a,b in pairs):
            continue
        data["dimension_line"] = [p,q]
        data["leader"] = path
        data["terminals"] = [geometry.terminal(p,-direction),
                             geometry.terminal(q,direction)]
        for a,b in zip(path,path[1:]):
            geometry.claim_stroke(a,b,"leader",max(1.6,.088*geometry.t))
        pairs.append((p,q))
        pending.append((data,geometry.linear_setup(text,(p,q,-direction,direction,None))))
    spans = [*pairs,*geometry.supported_spans]
    for p,q in spans[len(pairs):]:
        geometry.claim_stroke(p,q,"dimension",max(1.65,.085*geometry.t))
    for p,q in spans:
        geometry.claim_extensions(p,q)
    geometry.claim_crossed_text()
    geometry.apply_claims()
    if labels is not None and segmentation == "assist":
        from v3_roles import mark_annotations
        mark_annotations(geometry,labels)
    for data in result:
        kind = data["kind"]
        text = texts[data["text_id"]]
        if kind in ("diameter","radius","thread","hole_note","chamfer") and not data["dimension_line"]:
            path,target = geometry.leader(text)
            data["leader"] = path
            if path:
                data["terminals"] = [geometry.terminal(path[-1],unit(path[-1]-path[-2]))]
            if target:
                data["targets"] = [target]
        elif kind=="angle":
            data["dimension_line"],data["targets"],curve_id = geometry.angular(text)
            if curve_id is not None:
                data["dimension_curve_id"] = curve_id
    mark_finish_symbols(geometry,texts)
    if labels is not None and segmentation == "rank":
        from v3_roles import attachment_penalty
        geometry.attachment_penalties = attachment_penalty(geometry,labels)
    to_mark = []
    for data,rails in pending:
        a,b = data["dimension_line"]
        for p,q,options in zip((a,b),(b,a),rails):
            target,rail = geometry.attachment(p,q,options)
            data["targets"].append(target)
            if rail:
                start,end,ids = rail
                data["extensions"].append([start,end])
                to_mark.extend(ids)
            else:
                data["extensions"].append(None)
    if use_chain:
        from v3_chain import share_attachments
        geometry.shared_attachments = share_attachments(geometry,pending)
    # Claim measurement extensions after all targets have been chosen. If
    # a line provides a measured edge, retain it as part of the outline.
    claimed = {t["id"] for d in result for t in d["targets"]
               if t and t["shape"] in ("corner","edge")}
    geometry.mark([i for i in to_mark if i not in claimed],"extension")
    for d in result:
        for i,target in enumerate(d["targets"]):
            if not target:
                continue
            if target["shape"] in ("corner","edge"):
                role = geometry.lines[target["id"]].role
            else:
                role = geometry.circles[target["id"]]["role"]
            if role!="outline":
                d["targets"][i] = None
    return result


def outline_cleanup(g):
    t = g.t
    tips = [(p,d) for _,p,d in g.arrows]
    tree = cKDTree([p for p,_ in tips]) if tips else None
    for i,line in enumerate(g.lines):
        if line.role != "outline" or line.size>1.20*t:
            continue
        near = set(tree.query_ball_point(line.a,max(2.2,.39*t))) if tree else set()
        if tree:
            near.update(tree.query_ball_point(line.b,max(2.2,.39*t)))
        for k in near:
            p,d = tips[k]
            if min(length(line.a-p),length(line.b-p))>max(2.2,.39*t):
                continue
            rel = (line.a+line.b)/2-p
            if abs(g.directions[i]@d)>.91 and -t<rel@d<-.04*t and abs(cross(rel,d))<.32*t:
                if abs(g.directions[i]@d)<.995:
                    line.role = "arrow_arm"
                    break
    for c in g.circles:
        if c["role"]!="outline" or c["sweep"]<6.28:
            continue
        for axis in (0,1):
            center,r = c["center"],c["radius"]
            reach = 1.47*r
            a,b = center-np.eye(2)[axis]*reach,center+np.eye(2)[axis]*reach
            for i in g.line_ids(a,b,max(1.6,.06*t)):
                line = g.lines[i]
                mid = (line.a+line.b)/2
                if (line.role=="outline" and length(mid-center)<1.34*r and
                        max(length(line.a-center),length(line.b-center))<=reach+1.5):
                    if abs((mid-center)[1-axis]) <= max(1.1,.035*r):
                        line.role="center"


def parse_sheet(key,path,ocr,chain=True,segmentation="rank"):
    """Stage 1: vectorise the drawing and attach the OCR texts to dimension lines. `ocr` is ocr.recognize's result."""
    start = perf_counter()
    gray,size = load_gray(path,3500)
    scale = np.array([gray.shape[1]/size[0],gray.shape[0]/size[1]])
    cache = ocr
    if cache["size"] != list(size):
        raise ValueError(f"OCR cache image size mismatch: {key}")
    texts = read_text(cache,scale)
    ink = (gray<207).astype(np.uint8)
    ink,boxes = regions(ink,texts)
    t = prepare_text(texts,boxes,ink)
    for _,(x,y,a,b) in boxes:
        ink[max(0,y):min(ink.shape[0],b+1),max(0,x):min(ink.shape[1],a+1)] = 0
    rails = axis_strokes(ink,max(5,round(.32*t)))
    paths,junctions = skeleton_paths(ink)
    lines,circles = vectorize(ink,paths,t)
    stroke_classes(lines,t)
    geom = Geometry(lines,circles,rails,ink,junctions,t)
    outline_cleanup(geom)
    labels = None
    if segmentation != "off":
        from v3_roles import classify, path_support
        labels = classify(gray)
        if segmentation == "rank":
            geom.stroke_evidence = lambda a,b,role: path_support(labels,a,b,CLASSES.index(role))
    recover_angle_labels(texts,geom)
    reread_linear_labels(texts,geom,gray)
    recover_linear_labels(texts,geom,gray)
    dimensions = dimension_objects(texts,geom,chain,labels,segmentation)
    views,memberships,nearest = identify_views(geom)

    def original(p):
        return point(np.asarray(p)/scale)

    for d in dimensions:
        targets = [x for x in d["targets"] if x]
        locations = [memberships.get(("line" if target["shape"] in ("edge","corner") else
                                      "curve",target["id"])) for target in targets]
        assigned = Counter(i for i in locations if i is not None)
        d["view"] = assigned.most_common(1)[0][0] if assigned else nearest(
            np.mean(d["dimension_line"],axis=0) if d["dimension_line"] is not None
            else texts[d["text_id"]]["center"])
        if d["kind"] in ("thread","hole_note") and d["count"] is not None:
            view = views[d["view"]] if d["view"] is not None else None
            d["matched_hole_ids"] = matching_holes(d,circles,view)
    for d in dimensions:
        for target in d["targets"]:
            if target:
                target["point"] = original(target["point"])
        for field in ("dimension_line","leader"):
            if d[field] is not None:
                d[field] = [original(p) for p in d[field]]
        d["extensions"] = [[original(p) for p in rail] if rail else None for rail in d["extensions"]]
    for view in views:
        if view["bounds"] is not None:
            view["bounds"] = [*original(view["bounds"][:2]),*original(view["bounds"][2:])]
    for i,c in enumerate(circles):
        circles[i] = {**c,"center":original(c["center"]),"radius":round(c["radius"]/scale.mean(),4)}
    data = dict(id=key,size=list(size),seconds=round(perf_counter()-start,3),ocr_seconds=cache["seconds"],
                exclusion_regions=[dict(reason=r,bounds=[*original(b[:2]),*original(b[2:])])
                                   for r,b in boxes],
                exclusion_counts=Counter(t["excluded"] for t in texts if t["excluded"]),
                text=[dict(text=t["text"],quad=[original(p) for p in t["quad"]],score=t["score"],
                           excluded=t["excluded"],source_text_ids=t.get("source_text_ids"))
                      for t in texts],
                lines=[dict(a=original(l.a),b=original(l.b),role=l.role) for l in lines],
                curves=circles,arrows=[dict(tip=original(p),direction=point(unit(d/scale)),
                                          score=round(s,3)) for s,p,d in geom.arrows],
                terminal_dots=[original(p) for p in geom.dots],
                dimensions=dimensions,views=views,
                shared_attachments=getattr(geom,"shared_attachments",0))
    # Stage 2 reads the result exactly as the prototype read its JSON file (plain lists, floats, dicts).
    return json.loads(json.dumps(data,ensure_ascii=False,separators=(",",":"),allow_nan=False))
