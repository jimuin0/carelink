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
`node --test tools/cloudflare/*.test.mjs` 54 件合格。tsc・lint・lint:debt 合格。`npm run test:coverage:ci` 921 スイート・19,844 件合格。

## Claude経由のCodex判定（2026-12-12T11:20:36+09:00・30feb289057f）

- 判定（codex-review の台帳）: 不合格
- 検査の種類・モデル・深さ: 全体・gpt-6.2-sol・high
- 対象SHA: `30feb289057f1b78ff0e6a3181bc8f08ad3989f8`

Codex の最終出力（全文）:

````text
{
  "verdict": "fail",
  "target_sha": "30feb289057f1b78ff0e6a3181bc8f08ad3989f8",
  "summary": "転送完了後にのみ Slack へ通知し、転送失敗時は通知せず例外になることを確認しました。本文・添付の除外、Slack 記号の無害化、既存の fetch・queue の動作も確認しました。Slack の応答処理で重複投稿と通知漏れを再現し、件名・受信時刻・転送例外・手動配信の事前検査にも不備を確認したため、不合格です。",
  "scope": "origin/main（66700930f77d5b58026f936df3513c104d2d0015）からの差分6ファイル、受け渡し記録、配信設定と生成された Worker を確認しました。記録に過去の個別指摘はなく、背景にある通知漏れは合成メールで再検査しました。Node 22 で対象の既存試験16件、型検査、lint、lint:debt、Worker のローカルビルドが通過しました。独立追加試験は Node で23件中12件、通信を使わない workerd で5件中3件が通過しました。Cloudflare 全体は51件中49件、Jest は19,844件中19,839件が通過し、残りはローカルソケットを開けない環境制約で失敗しました。Jest の分岐カバレッジは100%でした。本番操作、実メール・Slack 投稿、DB、外部通信を伴う試験は未実施です。",
  "findings": [
    {
      "id": "SUPMAIL-01",
      "kind": "再試行",
      "severity": "medium",
      "detail": "tools/cloudflare/support-mail.ts:71–85。HTTP 200 の空本文・壊れた JSON・JSON null と、本文のない HTTP 204 を模擬すると、どれも受付不明で終了すべきところを3回試行しました。応答の解析エラーまで通信失敗と同じ catch で再試行しています。初回の投稿を受け付けた後に壊れた応答が返る試験では、2件目を投稿して成功扱いになりました。"
    },
    {
      "id": "SUPMAIL-02",
      "kind": "再試行",
      "severity": "medium",
      "detail": "tools/cloudflare/support-mail.ts:79–101。HTTP 429 の Retry-After を無視します。8秒後から受付可能になる応答を模擬すると、0秒・2秒・6秒で試行を使い切り、通知できませんでした。"
    },
    {
      "id": "SUPMAIL-03",
      "kind": "件名処理",
      "severity": "low",
      "detail": "tools/cloudflare/support-mail.ts:33–47。正規の言語指定付き MIME 件名 `=?UTF-8*ja?B?5pel5pys6Kqe?=` が、workerd で「件名を読めませんでした」になります。不正な Q エスケープ、未対応の転送符号、途中で切れた encoded-word は逆に検出されず、未復号の文字列が件名欄に出ました。"
    },
    {
      "id": "SUPMAIL-04",
      "kind": "件名処理",
      "severity": "low",
      "detail": "tools/cloudflare/support-mail.ts:55–65。120字を超える件名は先頭120字に省略記号を足すため、通知上の件名が121字になります。121字の合成件名で再現し、記録の120字上限を超えました。"
    },
    {
      "id": "SUPMAIL-05",
      "kind": "時刻表示",
      "severity": "low",
      "detail": "tools/cloudflare/support-mail.ts:88–90、107–114。「受信」時刻は転送完了後に取得しています。23:06:59 に受けて転送に2秒かかる合成メールでは、23:07 が受信時刻として表示されました。"
    },
    {
      "id": "SUPMAIL-06",
      "kind": "配信前検査",
      "severity": "medium",
      "detail": "GitHub Actions の配信前検査では転送先の未登録を検出します。リポジトリ指定の手動経路 `npm run deploy:cloudflare` は tools/cloudflare/deploy-production.mjs:55–69 でその検査を呼ばず、生成された dist/server/wrangler.json の必須設定にも転送先が含まれていません。手動経路では、転送先がなくても配信前に停止する条件がありません。"
    },
    {
      "id": "SUPMAIL-07",
      "kind": "ログ保護",
      "severity": "medium",
      "detail": "tools/cloudflare/support-mail.ts:111–114。転送処理の例外をそのまま Worker の外へ伝播させます。転送先を診断文に含む合成例外で、宛先が未処理例外のメッセージに残ることを workerd で確認しました。受信を失敗させる際にも、例外のメッセージから個人情報を除く必要があります。"
    }
  ]
}
````

## 指摘への対応（1回目の判定・30feb289）
| ID | 対応 |
|---|---|
| SUPMAIL-01 | 通信が切れたときだけやり直す。200 以外・空本文・壊れた JSON・null・204 は受付不明として失敗にし、送り直さない。 |
| SUPMAIL-02 | 429 は Retry-After の秒数だけ待つ（上限30秒）。 |
| SUPMAIL-03 | 言語指定付き（`=?UTF-8*ja?B?…?=`）を読む。壊れた B・Q、未対応の符号、途中で切れた encoded-word は「件名を読めませんでした」にする。 |
| SUPMAIL-04 | 省略記号を含めて120字に収める。 |
| SUPMAIL-05 | 受信時刻は転送の前に決める。 |
| SUPMAIL-06 | 手動配信（`deploy-production.mjs`）もビルドの前に `check-worker-secrets.mjs` を実行する。 |
| SUPMAIL-07 | 転送の例外は決まった文（`support_mail_forward_failed`）に置き換えて外へ出す。 |

## Claude経由のCodex判定（2026-12-12T11:30:25+09:00・acdbb71dcd0d）

- 判定（codex-review の台帳）: 不合格
- 検査の種類・モデル・深さ: 全体・gpt-6.2-sol・high
- 対象SHA: `acdbb71dcd0ddbd782c823428189a6b4bd9d2374`

Codex の最終出力（全文）:

````text
{
  "verdict": "fail",
  "target_sha": "acdbb71dcd0ddbd782c823428189a6b4bd9d2374",
  "summary": "Slack のリダイレクト先が返した応答を受付成功と判定し、HTTP 307・308 では差出人と件名を別ホストへ転送する挙動を再現したため、不合格です。MIME 件名と Retry-After にも残件があります。過去の指摘7件を再検査し、SUPMAIL-01・04・05・06・07の解消を確認しました。SUPMAIL-02・03は過去の再現例が解消しましたが、同じ基準に反する入力が残っています。",
  "scope": "比較元 origin/main（66700930f77d5b58026f936df3513c104d2d0015）からの全差分7ファイル、受け渡し記録、配信設定、生成 Worker を確認しました。合成メールで転送順序、転送失敗時の例外と Slack 送信抑止、本文・添付の除外、件名の無害化、受信時刻を検査し、既存 fetch・queue の回帰試験も確認しました。型検査、lint、lint:debt、Worker のローカルビルド、配信前検査の模擬 CLI 試験5件が通過しました。Cloudflare 試験は54件中52件、Jest は19,844件中19,839件が通過し、残りはローカルソケットの権限制約で失敗しました。Jest の分岐カバレッジは100%でした。ソケットを使わない workerd の独立試験は11項目中6項目が通過し、失敗5項目を以下の3件にまとめています。本番操作、実メール、外部通信、実DB、DB起動を伴う試験は未実施です。",
  "findings": [
    {
      "id": "SUPMAIL-08",
      "kind": "送信先制御",
      "severity": "medium",
      "detail": "tools/cloudflare/support-mail.ts:84–103。fetch がリダイレクトを自動追従します。workerd で Slack の模擬応答を HTTP 301・302・303・307・308 にすると、全ケースで別ホストへアクセスし、そこで返った HTTP 200 と ok・ts を Slack の受付成功として扱いました。307・308 では、その別ホストに差出人・件名・受信時刻を含む POST 本文も届きました。リダイレクト応答の時点で失敗として終了する必要があります。"
    },
    {
      "id": "SUPMAIL-02",
      "kind": "再試行",
      "severity": "low",
      "detail": "tools/cloudflare/support-mail.ts:93–95、119。HTTP 429 の Retry-After が8秒の場合と30秒の上限は確認できました。有効な Retry-After: 0 を返すと、0秒が未指定と同じ扱いになり、再試行前に2秒待ちました。"
    },
    {
      "id": "SUPMAIL-03",
      "kind": "件名処理",
      "severity": "low",
      "detail": "tools/cloudflare/support-mail.ts:40–54。言語指定付きの MIME 件名と過去の不正入力例は解消しました。workerd では、正しい Q 符号化件名 `=?UTF-8?Q?Example:_=3D=3FUTF-8=3F?=` が復号後の文字列を再判定して「件名を読めませんでした」になりました。通常の文字列に続く `Query?= =?UTF-8?Q?Updated?=` は空白が消えて `Query?=Updated` になり、文字コード名で途切れた `Re: =?UTF-8` は生のまま件名に出ました。"
    }
  ]
}
````
