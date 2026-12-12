# support@ に届いたメールを Slack に知らせる（受け渡し記録）

- リポジトリ：jimuin0/carelink　ブランチ：feat/support-mail-slack（比較元 origin/main）
- 本人の依頼（2026-12-12）：「メールで届いた問い合わせの漏れも直して」

## 背景
support@carelink-jp.com は Cloudflare Email Routing で運営の Gmail へ直接転送されている。メールの返信（店舗とのやり取りのほとんど）は CareLink を通らないため、Slack に一度も知らされない。2026-12-08 の SOY-KUFU 様の返信が3日間気づかれなかった。

## 変更
- `tools/cloudflare/support-mail.ts`：Worker の email ハンドラ。①転送先（秘密値 `SUPPORT_MAIL_FORWARD_TO`）へ転送、②その後 Slack（`SLACK_BOT_TOKEN`・`SLACK_DEFAULT_CHANNEL`）へ差出人・件名（MIME を戻し120字まで）・受信時刻だけを投稿。本文は載せない。
- 転送先が無い・転送に失敗したら例外（受け付けない＝黙って消えない）。Slack は一時的な失敗（429・5xx・通信失敗）を3回まで、受付を確かめられない応答（ok が true でない、ts が空）は失敗。届かなくてもメールは Gmail にある。
- `tools/cloudflare/worker-entry.ts` に `email` を追加。`required-worker-secrets.json` に `SUPPORT_MAIL_FORWARD_TO` を追加（未登録なら配信を止める）。

## 合格基準
1. 転送が Slack より先で、転送に失敗したら Slack に送らず例外になる。
2. Slack は受付を確かめた応答だけを成功にし、一時的な失敗だけをやり直す。
3. 本文・添付を Slack に載せない。件名の Slack 記号（< > &）を無害化する。
4. 既存の fetch・queue の動きを変えない。

## 本番への反映（本人に確認する）
マージ前に本人が Worker の秘密値 `SUPPORT_MAIL_FORWARD_TO`（今の転送先の Gmail）を登録する。マージ・配信の後、Email Routing の support@ の規則の宛先を「Worker carelink」に切り替える（ダッシュボード操作）。切替後に別アドレスから試験メールを送り、Gmail と Slack の両方に届くことを確かめる。

## 検査
`node --test tools/cloudflare/*.test.mjs` 51 件合格。tsc・lint・lint:debt 合格。`npm run test:coverage:ci` 921 スイート・19,844 件合格。
