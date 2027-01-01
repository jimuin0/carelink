"""ワークフロー内の通知処理を通信なしで実行する。"""
import contextlib
import io
import json
import os
import textwrap
import unittest
from pathlib import Path
from unittest.mock import patch

PARENT = '1797150589.437229'
CHANNEL = 'C0A8QP9QA9F'


class Actions(unittest.TestCase):
    def test_routes(self):
        for name in ('deploy-watch', 'mutation-l4'):
            source = Path('.github/workflows', name + '.yml').read_text()
            start = source.index('          import json, os, re, urllib.request')
            code = textwrap.dedent(source[start:source.index('\n          PY', start)])
            for channel, ts, expected in [
                (CHANNEL, '', [PARENT]), (' '+CHANNEL+' ', PARENT, [PARENT]),
                (CHANNEL, ' ', []), (CHANNEL, 'bad', []), (CHANNEL, '1.123456', []),
                ('OTHER', '', [None]), ('OTHER', '1.123456', ['1.123456']),
            ]:
                for error in ('', 'thread_not_found', 'invalid_thread_ts', 'timeout', 'json'):
                    with self.subTest(name=name, channel=channel, ts=ts, error=error):
                        env = dict(SLACK_BOT_TOKEN='mock', SLACK_DEFAULT_CHANNEL=channel,
                                   SLACK_THREAD_TS=ts, RUN_URL='mock', DEPLOY_SHA='mock',
                                   EMOJI='', LEVEL='', STATUS_CODE='500', STATUS='error')
                        with patch.dict(os.environ, env, clear=True), patch('urllib.request.urlopen') as send:
                            if error == 'timeout':
                                send.side_effect = TimeoutError()
                            reply = json.dumps(dict(ok=not error, error=error)).encode()
                            send.return_value.__enter__.return_value.read.return_value = (
                                b'?' if error == 'json' else reply)
                            with contextlib.redirect_stdout(io.StringIO()), contextlib.suppress(SystemExit):
                                exec(code, {})
                            calls = [json.loads(c.args[0].data) for c in send.call_args_list]
                            retry = channel == 'OTHER' and ts and error in ('thread_not_found', 'invalid_thread_ts')
                            self.assertEqual([c.get('thread_ts') for c in calls], expected + ([None] if retry else []))
                            self.assertTrue(all(c['channel'] == channel.strip() for c in calls))


if __name__ == '__main__':
    unittest.main()
