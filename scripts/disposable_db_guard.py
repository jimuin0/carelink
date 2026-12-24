"""使い捨て DB へ接続する検査スクリプトの共通の入口確認（disposable-db-guard.mjs と同じ判定）。"""
import os
import sys

HELD = 75


def _read(path):
    with open(path, encoding='utf8') as source:
        return source.read()


def _has_default_route(read):
    for line in read('/proc/net/route').split('\n')[1:]:
        cols = line.split()
        if len(cols) > 1 and cols[1] == '00000000':
            return True
    for line in read('/proc/net/ipv6_route').split('\n'):
        cols = line.split()
        if cols and cols[0] == '0' * 32 and cols[1] == '00' and cols[-1] != 'lo':
            return True
    return False


def disposable_database_problem(env=None, platform=None, exists=os.path.exists, read=_read):
    env = os.environ if env is None else env
    if (platform or sys.platform) != 'linux':
        return 'Linux の隔離環境ではありません'
    if any(env.get(key) for key in ('PGSERVICE', 'PGSERVICEFILE', 'PGHOSTADDR')):
        return '別経路の接続指定があります'
    host = env.get('PGHOST')
    if host and host not in ('localhost', '127.0.0.1') and not host.startswith('/'):
        return '接続先が同じ環境の中ではありません'
    if 'GITHUB_ACTIONS' in env:
        if env['GITHUB_ACTIONS'] != 'true' or env.get('CI') != 'true':
            return 'GitHub Actions の指定が不完全です'
        if env.get('RUNNER_ENVIRONMENT') != 'github-hosted':
            return 'GitHub hosted のランナーと確認できません'
        if any(exists(path) for path in ('/.dockerenv', '/run/.containerenv')):
            return 'コンテナ内の GitHub Actions 指定は使えません'
        if not exists('/opt/hostedtoolcache'):
            return 'GitHub hosted のランナー本体ではありません'
        return None
    try:
        if not exists('/.dockerenv'):
            return '共通 db-test の隔離コンテナではありません'
        if any(exists(path) for path in ('/var/run/docker.sock', '/run/docker.sock')):
            return 'Docker ソケットが見えています'
        if _has_default_route(read):
            return '外部への経路があります'
    except (OSError, ValueError, IndexError):
        return '隔離状態を確認できません'
    return None


def require_disposable_database():
    problem = disposable_database_problem()
    if problem:
        print(f'使い捨てDBの検査を開始しません: {problem}。共通の db-test を通してください。', file=sys.stderr)
        raise SystemExit(HELD)
