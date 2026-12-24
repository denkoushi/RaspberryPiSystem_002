"""Use learned ink classes alongside the parser's stroke geometry."""
import numpy as np

from classes import CLASSES, OUT, DIM, EXT, LEAD, TEXT, CENTER, HIDDEN, ARROW, HATCH
from v3_segment import predict


def classify(gray):
    return predict(gray)


def evidence(geometry, labels):
    roles,confidence = labels
    data = np.zeros((len(geometry.lines),len(CLASSES)),np.float32)
    height,width = roles.shape
    for i,line in enumerate(geometry.lines):
        if line.role!="outline" or geometry.sizes[i]<3:
            continue
        steps = np.linspace(.08,.92,int(np.clip(geometry.sizes[i]//2,5,96)))
        direction = geometry.directions[i]
        normal = np.array([-direction[1],direction[0]])
        points = line.a+steps[:,None]*geometry.delta[i]
        coords = np.rint(points[:,None,:]+normal*np.array([0.,-1.,1.])[None,:,None]).astype(int)
        x,y = coords[...,0].clip(0,width-1),coords[...,1].clip(0,height-1)
        sampled = roles[y,x]
        probs = confidence[y,x]
        # The skeleton lies inside the stroke, but rounded vector samples
        # can miss a one-pixel diagonal. Prefer its center when it has ink.
        order = np.argmax((sampled>0)*(probs.astype(float)+np.array([42.,0.,0.])),axis=1)
        ix = np.arange(len(points))
        p = probs[ix,order]
        r = sampled[ix,order]
        strong = p>=125
        data[i] = np.bincount(r[strong],weights=p[strong]/255,minlength=len(CLASSES))/len(points)
    return data


def mark_annotations(geometry, labels):
    supports = evidence(geometry,labels)
    threshold = {DIM:.49, EXT:.51, LEAD:.48, TEXT:.60, CENTER:.55, HIDDEN:.58,
                 ARROW:.54, HATCH:.61}
    for i,line in enumerate(geometry.lines):
        role = int(np.argmax(supports[i,1:]))+1
        if role in threshold and supports[i,role]>=threshold[role] and supports[i,OUT]<.15:
            line.role = CLASSES[role]


def attachment_penalty(geometry, labels):
    votes = evidence(geometry,labels)
    return np.clip(1.05*votes[:,1:].sum(axis=1)-1.65*votes[:,OUT],-.39,.52)

def path_support(labels, start, end, role):
    roles,confidence = labels
    points = start + np.linspace(.06,.94,24)[:,None]*(end-start)
    x,y = np.rint(points).astype(int).T
    x = x.clip(0,roles.shape[1]-1)
    y = y.clip(0,roles.shape[0]-1)
    classes = roles[y,x]
    probs = confidence[y,x]/255
    return np.mean(probs*((classes==role)-.45*(classes==OUT)))
