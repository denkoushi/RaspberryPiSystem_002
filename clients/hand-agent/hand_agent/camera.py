import fcntl
import logging
import struct
from pathlib import Path

import cv2


def camera_device(device):
    if device != "auto":
        return device
    entries = Path("/sys/class/video4linux").glob("video[0-9]*")
    for entry in sorted(entries, key=lambda p: int(p.name[5:])):
        try:
            if "C270" in (entry / "name").read_text().upper():
                return "/dev/" + entry.name
        except OSError:
            continue
    return "/dev/video0"


# VIDIOC_G_CTRL / VIDIOC_S_CTRL, V4L2_CID_EXPOSURE_AUTO_PRIORITY on aarch64.
GET_CTRL = 0xC008561B
SET_CTRL = 0xC008561C
FIXED_RATE = struct.pack("Ii", 0x009A0903, 0)


def control(path, request, value):
    with open(path, "r+b", buffering=0) as handle:
        return fcntl.ioctl(handle, request, value)


def close_camera(cap, saved):
    try:
        if saved is not None:
            control(saved[0], SET_CTRL, saved[1])
    except OSError:
        logging.exception("Cannot restore exposure_dynamic_framerate")
    finally:
        cap.release()


def open_camera(device):
    path = camera_device(device)
    saved = None
    try:
        original = control(path, GET_CTRL, FIXED_RATE)
    except OSError as error:
        original = None
        result = str(error)
    cap = cv2.VideoCapture(path, cv2.CAP_V4L2)
    try:
        if not cap.isOpened():
            raise OSError(f"Cannot open {path}")
        cap.set(cv2.CAP_PROP_FRAME_WIDTH, 320)
        cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 240)
        cap.set(cv2.CAP_PROP_FPS, 30)
        # BUFFERSIZE=1 は sendai01 で 30fps が 19fps に落ちた。読み手は常に最新だけを使うので既定のまま。
        if original is not None:
            try:
                control(path, SET_CTRL, FIXED_RATE)
                saved = (path, original)
                result = "disabled"
            except OSError as error:
                result = str(error)
        return cap, result, saved
    except Exception:
        close_camera(cap, saved)
        raise
