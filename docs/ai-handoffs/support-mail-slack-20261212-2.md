# support@ に届いたメールを Slack に知らせる（受け渡し記録・2冊目）

前の記録：`/Users/kam/Projects/carelink/work/support-mail-slack/docs/ai-handoffs/support-mail-slack-20261212.md`

- リポジトリ：jimuin0/carelink　ブランチ：feat/support-mail-slack（比較元 origin/main）
- 本人の依頼（2026-12-12）：「メールで届いた問い合わせの漏れも直して」「恒久的ベストで進めて」

## 根本原因の見直し（件名処理・再試行の指摘が2回続いたことについて）
- 件名：文字列全体に正規表現をかけ、復号後の文字列まで再判定していたため、正しい件名を誤って弾き、空白を消し、壊れた語を見逃した。RFC 2047 どおり「空白で区切った語」ごとに判定する作りに改めた。`=?` で始まる語が読めなければ件名全体を「読めませんでした」にし、復号した結果は再判定しない。隣り合う encoded-word の間の空白だけを詰める。
- 送信：Slack への1回の送信で起こり得る結果を先に並べ、許す形だけを成功にした。通信が切れた（送れたか不明）→やり直す／429→Retry-After（0秒を含む、上限30秒）待ってやり直す／5xx→やり直す／3xx→リダイレクトを追わず失敗（`redirect: 'manual'`）／その他の 2xx 以外・本文が壊れている・ok が true でない・ts が空→失敗（やり直さない）。

## 変更（前の記録からの累計）
- `tools/cloudflare/support-mail.ts`：support@ のメールを秘密値 `SUPPORT_MAIL_FORWARD_TO` へ転送し、その後 Slack に差出人・件名・受信時刻だけを投稿（本文は載せない）。転送失敗は決まった文の例外で受け付けない。
- `tools/cloudflare/worker-entry.ts`：`email` を追加。`required-worker-secrets.json` に `SUPPORT_MAIL_FORWARD_TO`。`deploy-production.mjs`（手動配信）もビルド前に秘密値を確かめる。

## 合格基準（絞ったもの）
1. 転送が Slack より先。転送に失敗したら Slack に送らず、宛先を含まない例外で受け付けない。
2. Slack の送信は上の「結果ごとの扱い」のとおり（リダイレクト先へ本文を送らない）。
3. 件名は上の規則のとおり。本文・添付は Slack に載せない。Slack の記号（< > &）を無害化し、120字（省略記号込み）に収める。
4. 転送先が未登録なら、自動・手動どちらの配信も始まらない。

## 検査
`node --test tools/cloudflare/*.test.mjs` 55 件合格。tsc・lint 合格。

## 本番への反映（本人に確認する）
秘密値 `SUPPORT_MAIL_FORWARD_TO` の登録 → マージ・配信 → Email Routing の support@ の宛先を Worker に切替 → 試験メールで Gmail と Slack の両方を確認。
