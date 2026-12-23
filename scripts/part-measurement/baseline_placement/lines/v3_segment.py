"""Classify ink into stroke roles with the compact U-Net (exported to ONNX), tiled with overlapping halos."""
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np

from ocr import tile_starts

MODEL = Path(__file__).resolve().parent / "segment.onnx"
HALO = 32
INFER_TILE = 288
INFER_BATCH = 8


@lru_cache(maxsize=1)
def loaded_session():
    import onnxruntime
    options = onnxruntime.SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    session = onnxruntime.InferenceSession(str(MODEL), options, providers=["CPUExecutionProvider"])
    name = session.get_inputs()[0].name
    return lambda batch: session.run(None, {name: batch})[0]


def predict(gray, infer=None):
    """Same tiling and post-processing as the original Keras version; `infer` maps (N,288,288,1) uint8 to logits."""
    infer = infer or loaded_session()
    stride = INFER_TILE-2*HALO
    height,width = gray.shape
    padded = np.pad(gray,((HALO,HALO+max(0,stride-height)),
                          (HALO,HALO+max(0,stride-width))),constant_values=255)
    active = cv2.dilate((gray<210).astype(np.uint8),np.ones((3,3),np.uint8))
    role = np.zeros_like(gray)
    confidence = np.zeros_like(gray)
    pending,positions = [],[]
    def fill():
        logits = np.asarray(infer(np.ascontiguousarray(np.asarray(pending)[...,None])))[:,HALO:-HALO,HALO:-HALO]
        logits = logits - logits.max(axis=-1,keepdims=True)
        maxima = np.argmax(logits,axis=-1)
        probability = np.rint(255/np.exp(logits).sum(axis=-1)).astype(np.uint8)
        for (y,x),indices,probs in zip(positions,maxima,probability):
            hh,ww = min(height-y,stride),min(width-x,stride)
            best = confidence[y:y+hh,x:x+ww]
            use = (probs[:hh,:ww]>best)&(active[y:y+hh,x:x+ww]>0)
            best[use] = probs[:hh,:ww][use]
            role[y:y+hh,x:x+ww][use] = indices[:hh,:ww][use]
        pending.clear()
        positions.clear()
    for y in tile_starts(height,size=stride,stride=stride):
        for x in tile_starts(width,size=stride,stride=stride):
            if not np.any(active[y:y+stride,x:x+stride]):
                continue
            pending.append(padded[y:y+INFER_TILE,x:x+INFER_TILE])
            positions.append((y,x))
            if len(pending) == INFER_BATCH:
                fill()
    if pending:
        fill()
    return role,confidence
