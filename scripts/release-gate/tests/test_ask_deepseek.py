import contextlib
import dataclasses
import fcntl
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]


def load(side):
    name = f'ask_deepseek_{side}'
    spec = importlib.util.spec_from_file_location(name, ROOT / side / 'ask_deepseek.py')
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


entry, client = load('pi5'), load('pc')
TOKEN = 'test-token-value'
URL = 'http://100.64.0.1:38081'


def event(content=None, finish=None, **delta):
    if content is not None:
        delta['content'] = content
    return b'data: ' + json.dumps({'choices': [{'delta': delta, 'finish_reason': finish}]}).encode() + b'\n'


DONE = b'data: [DONE]\n'


class Response:
    def __init__(self, status, lines):
        self.status, self.lines = status, iter(lines)

    def readline(self, limit=None):
        line = next(self.lines, b'')
        if callable(line):
            return line()
        return line


class AskDeepseekEntryTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        self.config, self.env = root / 'config', root / '.env'
        self.config.mkdir()
        self.profile = 'business_deepseek_v41_flash_tp2'
        self.write_env()
        self.events, self.logs, self.sent = [], [], []
        self.status, self.lines = 200, [event('答え'), event(finish='stop'), DONE]
        self.sources = entry.Sources(config_dir=self.config, env_file=self.env, connect=self.connect,
                                     drop=lambda: self.events.append('drop'), log=self.logs.append)

    def write_env(self, url=URL, token=TOKEN):
        self.env.write_text(f'# x\nOTHER=1\nLOCAL_LLM_BASE_URL=http://100.64.9.9:38081\nLOCAL_LLM_SHARED_TOKEN={token}\n')
        (self.config / 'gateway').write_text(url + '\n')

    def connect(self, host, port, timeout):
        self.events.append('connect')
        self.assertEqual((host, port, timeout), ('100.64.0.1', 38081, 130))
        test = self

        class Connection:
            def request(self, method, path, body=None, headers=None):
                self.method = method
                if method == 'POST':
                    test.sent.append((method, path, json.loads(body), headers))

            def getresponse(self):
                if self.method == 'POST':
                    return Response(test.status, test.lines)
                response = Response(test.status, [])
                response.read = lambda limit: json.dumps({'activeProfileId': test.profile}).encode()
                return response

            def close(self):
                pass

        return Connection()

    def call(self, request=None, data=None, argv=(), sources=None, close=True, timeout=5):
        if data is None:
            data = json.dumps({'schemaVersion': 1, 'prompt': '質問', **(request or {})}).encode()
        # pipe には大きい依頼が入り切らないので、一時ファイルを stdin にする。
        if close:
            stream = tempfile.TemporaryFile()
            stream.write(data)
            stream.seek(0)
            read, write = stream.fileno(), None
        else:
            read, write = os.pipe()
            os.write(write, data)
        output, real_read = io.StringIO(), entry.read_request

        def reading(*args):
            self.events.append('read')
            return real_read(*args)

        try:
            with contextlib.redirect_stdout(output), mock.patch.object(entry, 'read_request', reading):
                code = entry.main(list(argv), sources or self.sources, read, timeout)
        finally:
            if close:
                stream.close()
            else:
                os.close(read)
                os.close(write)
        self.assertEqual(output.getvalue().count('\n'), 1)
        self.assertNotIn(TOKEN, output.getvalue() + ''.join(self.logs))
        reply = json.loads(output.getvalue())
        self.assertEqual(code, 2 if 'error' in reply else 0)
        return reply

    def error(self, **options):
        return self.call(**options)['error']

    def test_answer_and_what_is_sent(self):
        self.lines = [b': ping\n', event(reasoning_content='内緒'), event('答'), event('え', 'stop'), DONE]
        reply = self.call({'system': '役', 'thinking': True, 'maxTokens': 5})
        self.assertIsInstance(reply.pop('seconds'), int)
        self.assertEqual(reply, {'schemaVersion': 1, 'content': '答え', 'finishReason': 'stop'})
        self.assertEqual(self.events, ['drop', 'read', 'connect', 'connect'])
        method, path, body, headers = self.sent[0]
        self.assertEqual((method, path, headers['X-LLM-Token']), ('POST', '/v1/chat/completions', TOKEN))
        self.assertEqual(body, {'model': 'system-prod-primary', 'max_tokens': 5, 'temperature': 0.2,
                                'stream': True, 'chat_template_kwargs': {'enable_thinking': True},
                                'messages': [{'role': 'system', 'content': '役'},
                                             {'role': 'user', 'content': '質問'}]})
        self.assertRegex(self.logs[0], r'^input=3 output=2 seconds=\d+ result=ok$')

    def test_rejected_requests(self):
        cases = [
            ('command_not_allowed', {'argv': ['id']}),
            ('invalid_request', {'data': b''}),
            ('invalid_request', {'data': b'[1]'}),
            ('invalid_request', {'data': b'{"schemaVersion":1,"prompt":"a","prompt":"b"}'}),
            ('unsupported_version', {'request': {'schemaVersion': True}}),
            ('request_too_large', {'data': b' ' * 400_001}),
            ('request_timeout', {'data': b'{', 'close': False, 'timeout': 0.05}),
        ] + [('invalid_request', {'request': request}) for request in (
            {'prompt': ''}, {'prompt': 1}, {'system': None}, {'maxTokens': True}, {'maxTokens': 0},
            {'maxTokens': 16385}, {'thinking': 1}, {'model': 'x'})]
        for expected, options in cases:
            with self.subTest(expected=expected, options=str(options)[:80]):
                self.assertEqual(self.error(**options), expected)
        self.assertNotIn('connect', self.events)

    def test_only_a_tailnet_gateway_and_a_clean_token(self):
        bad = [{'url': url} for url in (
            'https://100.64.0.1:38081', 'http://192.168.0.1:38081', 'http://100.128.0.1:38081',
            'http://100.64.0.1:80', 'http://100.64.0.1:38081/v1', 'http://u@100.64.0.1:38081',
            'http://host:38081', 'http://100.64.0.999:38081')]
        bad += [{'token': token} for token in ('', 'a\tb', 'ü')]
        for options in bad:
            with self.subTest(options=options):
                self.write_env(**options)
                self.assertEqual(self.error(), 'not_configured')
        self.assertEqual(self.events, [])
        self.write_env(url=URL + '/')
        self.assertEqual(self.call()['content'], '答え')
        self.env.rename(self.config / 'real')
        self.env.symlink_to(self.config / 'real')
        self.assertEqual(self.error(), 'not_configured')

    def test_nothing_happens_when_privileges_cannot_be_dropped(self):
        def fail():
            raise PermissionError(TOKEN)

        self.assertEqual(self.error(sources=dataclasses.replace(self.sources, drop=fail)), 'internal_error')
        self.assertEqual(self.events, [])

    def test_drop_privileges(self):
        system = mock.Mock()
        system.geteuid.return_value = 0
        entry.drop_privileges(system)
        self.assertEqual(system.mock_calls[1:], [mock.call.setgroups([]), mock.call.setgid(65534),
                                                 mock.call.setuid(65534)])
        system.reset_mock()
        system.geteuid.return_value = 1000
        entry.drop_privileges(system)
        self.assertEqual(system.mock_calls, [mock.call.geteuid()])

    def test_one_at_a_time(self):
        held = os.open(self.config, os.O_RDONLY)
        try:
            fcntl.flock(held, fcntl.LOCK_EX)
            self.assertEqual(self.error(), 'busy')
        finally:
            os.close(held)
        self.assertEqual(self.events, [])
        self.assertEqual(self.call()['content'], '答え')

    def test_upstream_status(self):
        for status, expected in ((302, 'unavailable'), (409, 'unavailable'), (500, 'unavailable'),
                                 (400, 'rejected'), (413, 'rejected'), (401, 'not_configured'),
                                 (403, 'not_configured'), (404, 'not_configured'), (429, 'busy')):
            with self.subTest(status=status):
                self.status, self.lines = status, [TOKEN.encode()]
                self.assertEqual(self.error(), expected)

        def refuse(*args):
            raise ConnectionRefusedError(URL + TOKEN)

        self.assertEqual(self.error(sources=dataclasses.replace(self.sources, connect=refuse)), 'unavailable')

    def test_only_deepseek_is_asked(self):
        for self.profile in ('business_glm', None):
            self.assertEqual(self.error(), 'wrong_model')
        self.assertEqual(self.sent, [])

    def test_empty_or_token_bearing_answers_are_dropped(self):
        for expected, lines in (('empty', [event(finish='length'), DONE]),
                                ('unsafe_reply', [event(TOKEN, 'stop'), DONE]),
                                ('unsafe_reply', [event(TOKEN[:9])]),
                                ('unsafe_reply', [event('a', TOKEN), DONE])):
            with self.subTest(expected=expected):
                self.lines = lines
                self.assertEqual(set(self.call()), {'schemaVersion', 'error'})

    def test_cut_off_answers(self):
        def reset():
            raise ConnectionResetError

        for tail in ([], [reset], [b'data: {bro'], [b'data: {"error":{"code":"x"}}\n', DONE]):
            with self.subTest(tail=tail):
                self.lines = [event('途中'), *tail]
                self.assertEqual(self.call(), {'schemaVersion': 1, 'error': 'incomplete', 'content': '途中'})
        self.lines = [event('全部', 'length')]
        self.assertEqual(self.call()['finishReason'], 'length')
        with mock.patch.object(entry, 'MAX_CONTENT', 7):
            self.lines = [event('ab'), event('長い答え', 'stop'), DONE]
            self.assertEqual((self.call()['error'], 'result=incomplete' in self.logs[-1]), ('incomplete', True))

    def test_total_time_limit_cuts_a_trickling_stream(self):
        def trickle():
            time.sleep(0.01)
            return event('a')

        self.lines = [trickle] * 1000
        reply = self.call(sources=dataclasses.replace(self.sources, total_timeout=0.1))
        self.assertEqual(reply['error'], 'incomplete')
        self.assertTrue(0 < len(reply['content']) < 1000)


class AskDeepseekClientTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.tmp = Path(directory.name)

    def run_client(self, argv=(), reply=None, stdin='', raw=None, timeout=5):
        self.sent = self.tmp / 'sent'
        raw = json.dumps(reply or {'schemaVersion': 1, 'content': '答え', 'finishReason': 'stop',
                                   'seconds': 1}) if raw is None else raw
        ssh = [sys.executable, '-c', 'import sys, pathlib; '
               f'pathlib.Path({str(self.sent)!r}).write_bytes(sys.stdin.buffer.read()); '
               f'sys.stdout.write({raw!r})']
        output, errors = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors), \
                mock.patch.object(sys, 'stdin', io.StringIO(stdin)):
            code = client.main(list(argv), ssh, timeout)
        return code, output.getvalue(), errors.getvalue()

    def test_request_from_files_question_and_stdin(self):
        first, system = self.tmp / 'a.py', self.tmp / 'system'
        first.write_text('中身')
        system.write_text('役')
        code, output, _ = self.run_client(['--system', str(system), '--max-tokens', '9', '--thinking',
                                           '--question', '何?', str(first), '-'], stdin='標準入力')
        self.assertEqual((code, output), (0, '答え\n'))
        self.assertEqual(json.loads(self.sent.read_bytes()), {
            'schemaVersion': 1, 'prompt': f'===== {first} =====\n中身\n標準入力\n===== 質問 =====\n何?',
            'system': '役', 'maxTokens': 9, 'thinking': True})
        self.run_client(['--question', '何?'], stdin='読まない')
        self.assertEqual(json.loads(self.sent.read_bytes())['prompt'], '何?')
        self.run_client(stdin='だけ')
        self.assertEqual(json.loads(self.sent.read_bytes()),
                         {'schemaVersion': 1, 'prompt': 'だけ', 'thinking': False})

    def test_exit_codes(self):
        cases = [
            ({'reply': {'content': '途中', 'finishReason': 'length', 'seconds': 1}}, 3, '途中\n'),
            ({'reply': {'error': 'incomplete', 'content': '途中'}}, 3, '途中\n'),
            ({'reply': {'error': 'busy'}}, 2, ''),
            ({'raw': ''}, 2, ''),
            ({'raw': '[1]'}, 2, ''),
            ({'raw': '{}'}, 2, ''),
        ]
        for options, code, output in cases:
            with self.subTest(options=options):
                self.assertEqual(self.run_client(stdin='q', **options)[:2], (code, output))

    def test_request_limit_matches_the_entry(self):
        self.assertEqual(client.MAX_REQUEST, entry.MAX_REQUEST)

    def test_not_sent(self):
        for options in ({'stdin': 'a' * 400_000}, {'stdin': ''}, {'argv': [str(self.tmp / 'none')]}):
            with self.subTest(options=str(options)[:60]):
                self.assertEqual(self.run_client(**options)[0], 2)
                self.assertFalse(self.sent.exists())


if __name__ == '__main__':
    unittest.main()
