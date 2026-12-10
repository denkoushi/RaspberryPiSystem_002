#!/usr/bin/python3
"""Display the local signage cache on the HDMI KMS connector."""

import fcntl
import mmap
import os
from pathlib import Path
import socket
import subprocess
import sys
import time


def fits(image_size, screen):
    width, height = image_size
    screen_width, screen_height = screen
    if width * screen_height >= height * screen_width:
        return screen_width, max(1, height * screen_width // width)
    return max(1, width * screen_height // height), screen_height


def image_version(stat):
    return stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns


def read_frame(path, version, screen):
    from PIL import Image

    try:
        with path.open('rb') as source, Image.open(source, formats=('JPEG', 'PNG')) as image:
            # PNG is used by the maintenance screen. Bound decoded memory on the Pi3.
            if image.width * image.height > 3840 * 2160:
                return None
            size = fits(image.size, screen)
            image.draft('RGB', size)
            image.load()
            if image_version(os.fstat(source.fileno())) != version:
                return None
            rgb = image if image.mode == 'RGB' else image.convert('RGB')
            return rgb.resize(size, Image.Resampling.BILINEAR) if rgb.size != size else rgb
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        return None


def draw(framebuffer, image):
    pitch = framebuffer.stride(0)
    width, height = framebuffer.width, framebuffer.height
    left = (width - image.width) // 2
    top = (height - image.height) // 2
    black = bytes(pitch)
    left_bar = bytes(left * 4)
    right_bar = bytes(pitch - len(left_bar) - image.width * 4)

    # Map the same dumb buffer the CRTC scans out. Honor DRM pitch, including padding.
    with mmap.mmap(framebuffer.fd(0), pitch * height, access=mmap.ACCESS_WRITE) as pixels:
        for _ in range(top):
            pixels.write(black)
        # Pack only a strip at a time to avoid another full-sized copy in Python.
        for row in range(0, image.height, 32):
            with image.crop((0, row, image.width, min(row + 32, image.height))) as strip:
                packed = memoryview(strip.tobytes('raw', 'BGRX'))
            row_bytes = image.width * 4
            for offset in range(0, len(packed), row_bytes):
                pixels.write(left_bar)
                pixels.write(packed[offset:offset + row_bytes])
                pixels.write(right_bar)
        for _ in range(top + image.height, height):
            pixels.write(black)


class Viewer:
    def __init__(self, kms, path):
        self.kms = kms
        self.card = kms.Card()
        self.hdmi = [conn for conn in self.card.connectors if conn.fullname.startswith(('HDMI-A-', 'HDMI-B-'))]
        if not self.hdmi:
            raise RuntimeError('KMS card has no HDMI connector')
        self.path = path
        self.disconnected = False
        self.connector = None
        self.mode = None
        self.probed = self.pending_probe = None
        self.framebuffer = None
        self.version = None
        self.rejected = None
        self.modeset_needed = True
        self.retry_modeset_at = 0
        self.presented = False

    def probe(self, hotplug=False):
        connector, mode = None, None
        disconnected = True
        for port in self.hdmi:
            port.refresh()
            if port.connected():
                disconnected = False
                preferred = port.get_default_mode()
                if preferred.hdisplay and preferred.vdisplay:
                    connector, mode = port, preferred
                    break
        size = (mode.hdisplay, mode.vdisplay) if mode is not None else None
        observed = connector, size, disconnected
        if hotplug or self.probed is None or observed in (self.probed, self.pending_probe):
            self.modeset_needed |= hotplug or observed != self.probed
            self.connector, self.mode, self.disconnected = connector, mode, disconnected
            self.probed, self.pending_probe = observed, None
        else:
            self.pending_probe = observed
        return disconnected

    def update(self, stat, ready=False):
        if self.connector is None or time.monotonic() < self.retry_modeset_at:
            return False
        size = self.mode.hdisplay, self.mode.vdisplay
        fb = self.framebuffer
        same_size = fb is not None and (fb.width, fb.height) == size
        version = image_version(stat) if stat is not None else None
        redrawn = False
        if version is not None and (version != self.version or not same_size) and (version, size) != self.rejected:
            image = read_frame(self.path, version, size)
            if image is None:
                self.rejected = version, size
            else:
                with image:
                    if not same_size:
                        fb = self.kms.DumbFramebuffer(self.card, *size, self.kms.PixelFormat.XRGB8888)
                    draw(fb, image)
                redrawn = True

        if not (same_size or redrawn):
            return False

        if self.modeset_needed or not same_size:
            crtc = self.connector.get_current_crtc() or self.connector.get_possible_crtcs()[0]
            try:
                result = crtc.set_mode(self.connector, fb, self.mode)
                if result != 0:
                    raise RuntimeError(result)
            except (OSError, RuntimeError) as error:
                message = f'KMS mode-set failed on {self.connector.fullname}: {str(error)!r}'
                if ready:
                    print(message, flush=True)
                    self.retry_modeset_at = time.monotonic() + 3
                elif not self.probe():
                    raise RuntimeError(message) from error
                return False
            if self.presented:
                print(f'Signage KMS reconnected on {self.connector.fullname} ({size[0]}x{size[1]})', flush=True)
            self.framebuffer = fb
            self.modeset_needed = False
            self.presented = True
        if redrawn:
            self.version = version
            self.rejected = None
            print('Signage KMS redrew current.jpg', flush=True)
        return self.presented


def drm_hotplug(events, card_path):
    hotplug = False
    for _ in range(32):
        try:
            event, sender = events.recvfrom(4096)
        except BlockingIOError:
            break
        except OSError:
            return True
        fields = event.split(b'\0')
        hotplug |= sender[0] == 0 and b'HOTPLUG=1' in fields and any(
            field.startswith(b'DEVPATH=') and (field.endswith(card_path) or card_path + b'/' in field)
            for field in fields
        )
    return hotplug


def run():
    import pykms

    cache = Path(os.environ.get('SIGNAGE_CACHE_DIR', '/run/signage')) / 'current.jpg'
    viewer = Viewer(pykms, cache)
    minor = os.minor(os.fstat(viewer.card.fd).st_rdev)
    card_path = f'/drm/card{minor}'.encode()
    notify = os.environ.get('NOTIFY_SOCKET')
    print('Signage KMS viewer started', flush=True)
    with socket.socket(socket.AF_NETLINK, socket.SOCK_DGRAM, 15) as events:  # NETLINK_KOBJECT_UEVENT
        events.bind((0, 1))
        events.setblocking(False)
        next_probe = next_fetch = 0
        ready = False
        while True:
            now = time.monotonic()
            hotplug = drm_hotplug(events, card_path)
            if hotplug or now >= next_probe:
                viewer.probe(hotplug)
                next_probe = now + 3
            try:
                stat = cache.stat()
            except FileNotFoundError:
                stat = None
            ready |= viewer.update(stat, ready)
            if not ready and viewer.disconnected and stat is not None and stat.st_size:
                image = read_frame(cache, image_version(stat), (1, 1))
                if image is not None:
                    image.close()
                    print('Signage KMS waiting for HDMI connection', flush=True)
                    ready = True
            if ready and notify:
                address = '\0' + notify[1:] if notify.startswith('@') else notify
                with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as service:
                    service.sendto(b'READY=1', address)
                notify = None
            if (stat is None or not stat.st_size) and now >= next_fetch:
                subprocess.run(['/usr/local/bin/signage-update.sh'], check=False)
                next_fetch = time.monotonic() + 5
            time.sleep(1)


def console(graphics):
    # VT_ACTIVATE, VT_WAITACTIVE, KDSETMODE from the Linux VT/KD interfaces.
    with open('/dev/tty1', 'rb', buffering=0) as tty:
        if graphics:
            fcntl.ioctl(tty, 0x5606, 1)
            fcntl.ioctl(tty, 0x5607, 1)
        fcntl.ioctl(tty, 0x4B3A, int(graphics))  # KD_GRAPHICS / KD_TEXT


if __name__ == '__main__':
    if sys.argv[1:] in (['--graphics'], ['--text']):
        console(sys.argv[1] == '--graphics')
    else:
        run()
