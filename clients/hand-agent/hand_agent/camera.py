import fcntl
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


def open_camera(device):
    path = camera_device(device)
    cap = cv2.VideoCapture(path, cv2.CAP_V4L2)
    try:
        if not cap.isOpened():
            raise OSError(f"Cannot open {path}")
        cap.set(cv2.CAP_PROP_FRAME_WIDTH, 320)
        cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 240)
        cap.set(cv2.CAP_PROP_FPS, 30)
        # BUFFERSIZE=1 は sendai01 で 30fps が 19fps に落ちた。読み手は常に最新だけを使うので既定のまま。
        try:
            with open(path, "r+b", buffering=0) as handle:
                # VIDIOC_S_CTRL = _IOWR('V', 28, struct v4l2_control) on aarch64.
                fcntl.ioctl(handle, 0xC008561C, struct.pack("Ii", 0x009A0903, 0))
            result = "disabled"
        except OSError as error:
            result = str(error)
        return cap, result
    except Exception:
        cap.release()
        raise
