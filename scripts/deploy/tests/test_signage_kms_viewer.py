import contextlib
import errno
import importlib.util
import io
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory, TemporaryFile
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, Mock, patch


HAS_PIL = importlib.util.find_spec('PIL') is not None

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


def publish(viewer, color, format='JPEG', mtime=None):
    from PIL import Image

    temp = viewer.path.with_suffix('.tmp')
    with Image.new('RGB', (4, 4), color) as image:
        image.save(temp, format=format)
    if mtime is not None:
        os.utime(temp, ns=(mtime, mtime))
    temp.replace(viewer.path)
    return viewer.path.stat()


class FitTest(unittest.TestCase):
    def test_fit_preserves_aspect_ratio_within_screen(self):
        for image_size, expected in [((4, 4), (4, 4)), ((8, 2), (8, 2)), ((1, 40), (1, 4))]:
            with self.subTest(image_size=image_size):
                self.assertEqual(viewer_module.fits(image_size, (8, 4)), expected)

    def test_hotplug_socket_overflow_requests_probe(self):
        events = Mock()
        events.recvfrom.side_effect = BlockingIOError
        self.assertFalse(viewer_module.drm_hotplug(events, b'/drm/card0'))
        events.recvfrom.side_effect = OSError(errno.ENOBUFS, 'uevent queue overflow')
        self.assertTrue(viewer_module.drm_hotplug(events, b'/drm/card0'))


@unittest.skipUnless(HAS_PIL, 'Pillow not installed')
class DisplayTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.hdmi = FakeConnector(SimpleNamespace(hdisplay=8, vdisplay=4))
        non_hdmi = SimpleNamespace(fullname='Composite-1')
        kms = SimpleNamespace(
            Card=lambda: SimpleNamespace(connectors=[non_hdmi, self.hdmi]),
            DumbFramebuffer=FakeFramebuffer,
            PixelFormat=SimpleNamespace(XRGB8888='XRGB8888'),
        )
        self.viewer = viewer_module.Viewer(kms, Path(tmp.name) / 'current.jpg')
        self.viewer.probe()

    def test_png_maintenance_frame_has_correct_pitch_and_black_bars(self):
        viewer, hdmi = self.viewer, self.hdmi
        self.assertFalse(viewer.update(None))
        self.assertTrue(viewer.update(publish(viewer, 'red', 'PNG')))
        fb, mode = hdmi.mode_sets[0]
        self.assertIs(mode, hdmi.mode)
        row = bytes(8) + bytes((0, 0, 255, 0)) * 4 + bytes(16)
        # The unused X byte can be any value. Compare just color and padding.
        self.assertEqual(fb.bytes()[0::4], row[0::4] * 4)
        self.assertEqual(fb.bytes()[1::4], row[1::4] * 4)
        self.assertEqual(fb.bytes()[2::4], row[2::4] * 4)
        self.assertEqual(fb.bytes()[32:40], bytes(8))

    def test_replacement_redraws_with_same_mtime_and_keeps_crtc_mode(self):
        viewer, hdmi = self.viewer, self.hdmi
        first = publish(viewer, 'red')
        self.assertTrue(viewer.update(first))
        before = viewer.framebuffer.bytes()
        replacement = publish(viewer, 'blue', mtime=first.st_mtime_ns)
        self.assertNotEqual(replacement.st_ino, first.st_ino)
        self.assertTrue(viewer.update(replacement))
        self.assertNotEqual(viewer.framebuffer.bytes(), before)
        self.assertEqual(len(hdmi.mode_sets), 1)

    def test_disconnect_and_reconnect_redisplays_previous_frame_if_cache_is_bad(self):
        viewer, hdmi = self.viewer, self.hdmi
        self.assertTrue(viewer.update(publish(viewer, 'red')))
        fb = viewer.framebuffer
        before = fb.bytes()
        jpeg = viewer.path.read_bytes()
        viewer.path.write_bytes(jpeg[:-24])
        hdmi.cable_connected = False
        viewer.probe()
        self.assertFalse(viewer.disconnected)
        viewer.probe()
        self.assertTrue(viewer.disconnected)
        self.assertFalse(viewer.update(viewer.path.stat()))
        hdmi.cable_connected = True
        viewer.probe()
        self.assertFalse(viewer.update(viewer.path.stat()))
        viewer.probe()
        self.assertTrue(viewer.update(viewer.path.stat()))
        self.assertEqual(hdmi.mode_sets, [(fb, hdmi.mode), (fb, hdmi.mode)])
        self.assertEqual(fb.bytes(), before)

    def test_hotplug_event_reapplies_mode_even_if_polling_missed_disconnect(self):
        viewer, hdmi = self.viewer, self.hdmi
        stat = publish(viewer, 'red')
        viewer.update(stat)
        viewer.probe()
        viewer.update(stat)
        self.assertEqual(len(hdmi.mode_sets), 1)
        viewer.probe(hotplug=True)
        viewer.update(stat)
        self.assertEqual(len(hdmi.mode_sets), 2)

    def test_poll_requires_consecutive_matching_resolutions(self):
        viewer, hdmi = self.viewer, self.hdmi
        first = hdmi.mode
        stat = publish(viewer, 'red')
        viewer.update(stat)
        smaller = SimpleNamespace(hdisplay=4, vdisplay=4)
        for observation in (smaller, first, smaller):
            hdmi.mode = observation
            viewer.probe()
            viewer.update(stat)
            self.assertIs(viewer.mode, first)
            self.assertEqual(len(hdmi.mode_sets), 1)
        viewer.probe()
        viewer.update(stat)
        self.assertIs(hdmi.mode_sets[-1][1], smaller)
        self.assertEqual(len(hdmi.mode_sets), 2)

    def test_modeset_failure_before_ready_fails_with_hdmi_connected(self):
        viewer, hdmi = self.viewer, self.hdmi
        with patch.object(hdmi, 'set_mode', Mock(return_value=-1)):
            with self.assertRaisesRegex(RuntimeError, 'KMS mode-set failed on HDMI-A-1'):
                viewer.update(publish(viewer, 'red'))

    def test_start_without_hdmi_waits_for_image_then_displays_on_reconnect(self):
        viewer, hdmi = self.viewer, self.hdmi
        hdmi.cable_connected = False
        transport = MagicMock()
        channel = transport.__enter__.return_value
        channel.recvfrom.side_effect = BlockingIOError
        attempts = Mock(side_effect=[OSError(errno.EIO, 'mode-set failed'), 0])
        set_mode = hdmi.set_mode

        def try_mode(*args):
            attempts()
            return set_mode(*args)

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
                self.assertFalse(hdmi.mode_sets)
                hdmi.cable_connected = True
            elif now == 12:
                attempts.assert_not_called()
            elif now < 16:
                attempts.assert_called_once()
            else:
                self.assertEqual(attempts.call_count, 2)
                self.assertEqual(len(hdmi.mode_sets), 1)
                self.assertIn(255, hdmi.mode_sets[0][0].bytes()[2::4])

        stdout = io.StringIO()
        with contextlib.ExitStack() as stack:
            stack.enter_context(patch.dict(sys.modules, {'pykms': viewer.kms}))
            stack.enter_context(patch.dict(os.environ, {
                'SIGNAGE_CACHE_DIR': str(viewer.path.parent),
                'NOTIFY_SOCKET': '/notify',
            }))
            stack.enter_context(patch.object(viewer_module, 'socket', SimpleNamespace(
                socket=lambda *args: transport, AF_NETLINK=16, AF_UNIX=1, SOCK_DGRAM=2,
            )))
            stack.enter_context(patch.object(viewer_module, 'subprocess', SimpleNamespace(run=Mock())))
            stack.enter_context(patch.object(hdmi, 'set_mode', try_mode))
            stack.enter_context(patch.object(
                viewer_module, 'time', SimpleNamespace(monotonic=lambda: now, sleep=sleep)))
            card = stack.enter_context(TemporaryFile())
            stack.enter_context(contextlib.redirect_stdout(stdout))
            with self.assertRaises(StopIteration):
                viewer.card.fd = card.fileno()
                viewer.kms.Card = lambda: viewer.card
                viewer_module.run()
        channel.sendto.assert_called_once_with(b'READY=1', '/notify')
        logs = stdout.getvalue().splitlines()
        self.assertEqual(logs.count('Signage KMS waiting for HDMI connection'), 1)
        self.assertEqual(sum(line.startswith('KMS mode-set failed on HDMI-A-1') for line in logs), 1)


if __name__ == '__main__':
    unittest.main()
