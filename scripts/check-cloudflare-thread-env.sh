#!/usr/bin/env bash
# deploy-cloudflare.yml の「Slack スレッド指定の受け渡し」が、Slack の ts の形の値だけを GITHUB_ENV に書くことを確かめる。
# 使い方: bash scripts/check-cloudflare-thread-env.sh .github/workflows/deploy-cloudflare.yml
set -euo pipefail
line=$(grep -m1 'SLACK_THREAD_TS_VAR" =~' "$1")
fail=0
check() { # $1=入力 $2=期待する GITHUB_ENV の中身
  local env; env=$(mktemp)
  SLACK_THREAD_TS_VAR="$1" GITHUB_ENV="$env" bash -c "$line"
  if [ "$(cat "$env")" != "$2" ]; then echo "NG: $(printf %q "$1") -> $(printf %q "$(cat "$env")")"; fail=1; fi
  rm -f "$env"
}
check '' ''
check '1797150589.437229' 'SLACK_THREAD_TS=1797150589.437229'
check '1700000000.1' ''
check 'abc' ''
check $'1797150589.437229\nNODE_OPTIONS=--require=/tmp/x' ''
check $'1797150589.437229\n' ''
[ "$fail" = 0 ] && echo OK
exit "$fail"
