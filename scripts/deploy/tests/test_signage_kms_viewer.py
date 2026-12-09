import errno
import importlib.util
import os
from pathlib import Path
import sys
from tempfile import TemporaryFile
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock

from PIL import Image
import pytest


VIEWER_PATH = Path(__file__).resolve().parents[3].joinpath(
    'infrastructure/ansible/roles/signage/templates/signage-kms-viewer.py'
)
SPEC = importlib.util.spec_from_file_location('signage_kms_viewer', VIEWER_PATH)
assert SPEC is not None and SPEC.loader is not None
viewer_module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(viewer_module)


class FakeFramebuffer:
    def __init__(self, card, width, height, format):
        assert format == 'XRGB8888'
        self.width, self.height = width, height
        self.file = TemporaryFile()
        self.file.truncate(self.stride(0) * height)

    def stride(self, plane):
        return self.width * 4 + 8

    def fd(self, plane):
        return self.file.fileno()

    def bytes(self):
        self.file.seek(0)
        return self.file.read()


class FakeConnector:
    fullname = 'HDMI-A-1'

    def __init__(self, mode):
        self.mode = mode
        self.cable_connected = True
        self.mode_sets = []

    def refresh(self):
        self.detected = self.cable_connected

    def connected(self):
        return self.detected

    def get_default_mode(self):
        return self.mode

    def get_current_crtc(self):
        return None

    def get_possible_crtcs(self):
        return [self]

    def set_mode(self, connector, framebuffer, mode):
        assert connector is self
        self.mode_sets.append((framebuffer, mode))
        return 0


@pytest.fixture
def display(tmp_path):
    hdmi = FakeConnector(SimpleNamespace(hdisplay=8, vdisplay=4))
    non_hdmi = SimpleNamespace(fullname='Composite-1')
    kms = SimpleNamespace(
        Card=lambda: SimpleNamespace(connectors=[non_hdmi, hdmi]),
        DumbFramebuffer=FakeFramebuffer,
        PixelFormat=SimpleNamespace(XRGB8888='XRGB8888'),
    )
    viewer = viewer_module.Viewer(kms, tmp_path / 'current.jpg')
    viewer.probe()
    return viewer, hdmi


def publish(viewer, color, format='JPEG', mtime=None):
    temp = viewer.path.with_suffix('.tmp')
    with Image.new('RGB', (4, 4), color) as image:
        image.save(temp, format=format)
    if mtime is not None:
        os.utime(temp, ns=(mtime, mtime))
    temp.replace(viewer.path)
    return viewer.path.stat()


@pytest.mark.parametrize(('image_size', 'expected'), [((4, 4), (4, 4)), ((8, 2), (8, 2)), ((1, 40), (1, 4))])
def test_fit_preserves_aspect_ratio_within_screen(image_size, expected):
    assert viewer_module.fits(image_size, (8, 4)) == expected


def test_png_maintenance_frame_has_correct_pitch_and_black_bars(display):
    viewer, hdmi = display
    assert not viewer.update(None)
    assert viewer.update(publish(viewer, 'red', 'PNG'))
    fb, mode = hdmi.mode_sets[0]
    assert mode is hdmi.mode
    row = bytes(8) + bytes((0, 0, 255, 0)) * 4 + bytes(16)
    # The unused X byte can be any value. Compare just color and padding.
    assert fb.bytes()[0::4] == row[0::4] * 4
    assert fb.bytes()[1::4] == row[1::4] * 4
    assert fb.bytes()[2::4] == row[2::4] * 4
    assert fb.bytes()[32:40] == bytes(8)


def test_replacement_redraws_with_same_mtime_and_keeps_crtc_mode(display):
    viewer, hdmi = display
    first = publish(viewer, 'red')
    assert viewer.update(first)
    before = viewer.framebuffer.bytes()
    replacement = publish(viewer, 'blue', mtime=first.st_mtime_ns)
    assert replacement.st_ino != first.st_ino
    assert viewer.update(replacement)
    assert viewer.framebuffer.bytes() != before
    assert len(hdmi.mode_sets) == 1


def test_disconnect_and_reconnect_redisplays_previous_frame_if_cache_is_bad(display):
    viewer, hdmi = display
    assert viewer.update(publish(viewer, 'red'))
    fb = viewer.framebuffer
    before = fb.bytes()
    jpeg = viewer.path.read_bytes()
    viewer.path.write_bytes(jpeg[:-24])
    hdmi.cable_connected = False
    viewer.probe()
    assert not viewer.disconnected
    viewer.probe()
    assert viewer.disconnected
    assert not viewer.update(viewer.path.stat())
    hdmi.cable_connected = True
    viewer.probe()
    assert not viewer.update(viewer.path.stat())
    viewer.probe()
    assert viewer.update(viewer.path.stat())
    assert hdmi.mode_sets == [(fb, hdmi.mode), (fb, hdmi.mode)]
    assert fb.bytes() == before


def test_hotplug_event_reapplies_mode_even_if_polling_missed_disconnect(display):
    viewer, hdmi = display
    stat = publish(viewer, 'red')
    viewer.update(stat)
    viewer.probe()
    viewer.update(stat)
    assert len(hdmi.mode_sets) == 1
    viewer.probe(hotplug=True)
    viewer.update(stat)
    assert len(hdmi.mode_sets) == 2


def test_poll_requires_consecutive_matching_resolutions(display):
    viewer, hdmi = display
    first = hdmi.mode
    stat = publish(viewer, 'red')
    viewer.update(stat)
    smaller = SimpleNamespace(hdisplay=4, vdisplay=4)
    for observation in (smaller, first, smaller):
        hdmi.mode = observation
        viewer.probe()
        viewer.update(stat)
        assert viewer.mode is first
        assert len(hdmi.mode_sets) == 1
    viewer.probe()
    viewer.update(stat)
    assert hdmi.mode_sets[-1][1] is smaller
    assert len(hdmi.mode_sets) == 2


def test_hotplug_socket_overflow_requests_probe():
    events = Mock()
    events.recvfrom.side_effect = BlockingIOError
    assert not viewer_module.drm_hotplug(events, b'/drm/card0')
    events.recvfrom.side_effect = OSError(errno.ENOBUFS, 'uevent queue overflow')
    assert viewer_module.drm_hotplug(events, b'/drm/card0')


def test_modeset_failure_before_ready_fails_with_hdmi_connected(display, monkeypatch):
    viewer, hdmi = display
    monkeypatch.setattr(hdmi, 'set_mode', Mock(return_value=-1))
    with pytest.raises(RuntimeError, match='KMS mode-set failed on HDMI-A-1'):
        viewer.update(publish(viewer, 'red'))


def test_start_without_hdmi_waits_for_image_then_displays_on_reconnect(display, monkeypatch, capsys):
    viewer, hdmi = display
    hdmi.cable_connected = False
    monkeypatch.setitem(sys.modules, 'pykms', viewer.kms)
    monkeypatch.setenv('SIGNAGE_CACHE_DIR', str(viewer.path.parent))
    monkeypatch.setenv('NOTIFY_SOCKET', '/notify')
    transport = MagicMock()
    channel = transport.__enter__.return_value
    channel.recvfrom.side_effect = BlockingIOError
    monkeypatch.setattr(viewer_module, 'socket', SimpleNamespace(
        socket=lambda *args: transport, AF_NETLINK=16, AF_UNIX=1, SOCK_DGRAM=2,
    ))
    monkeypatch.setattr(viewer_module, 'subprocess', SimpleNamespace(run=Mock()))
    attempts = Mock(side_effect=[OSError(errno.EIO, 'mode-set failed'), 0])
    set_mode = hdmi.set_mode

    def try_mode(*args):
        attempts()
        return set_mode(*args)

    monkeypatch.setattr(hdmi, 'set_mode', try_mode)
    ticks = iter([3, 6, 9, 12, 13, 14, 15, 16])
    now = 0

    def sleep(_):
        nonlocal now
        now = next(ticks)
        if now == 3:
            channel.sendto.assert_not_called()
            viewer.path.write_bytes(b'invalid image')
        elif now == 6:
            channel.sendto.assert_not_called()
            publish(viewer, 'red', 'PNG')
        elif now == 9:
            channel.sendto.assert_called_once_with(b'READY=1', '/notify')
            assert not hdmi.mode_sets
            hdmi.cable_connected = True
        elif now == 12:
            attempts.assert_not_called()
        elif now < 16:
            attempts.assert_called_once()
        else:
            assert attempts.call_count == 2
            assert len(hdmi.mode_sets) == 1
            assert 255 in hdmi.mode_sets[0][0].bytes()[2::4]

    monkeypatch.setattr(viewer_module, 'time', SimpleNamespace(monotonic=lambda: now, sleep=sleep))
    with TemporaryFile() as card, pytest.raises(StopIteration):
        viewer.card.fd = card.fileno()
        viewer.kms.Card = lambda: viewer.card
        viewer_module.run()
    channel.sendto.assert_called_once_with(b'READY=1', '/notify')
    logs = capsys.readouterr().out.splitlines()
    assert logs.count('Signage KMS waiting for HDMI connection') == 1
    assert sum(line.startswith('KMS mode-set failed on HDMI-A-1') for line in logs) == 1
