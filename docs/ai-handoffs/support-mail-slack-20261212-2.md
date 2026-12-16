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
`node --test tools/cloudflare/*.test.mjs` 58 件合格。tsc・lint 合格。

## 本番への反映（本人に確認する）
秘密値 `SUPPORT_MAIL_FORWARD_TO` の登録 → マージ・配信 → Email Routing の support@ の宛先を Worker に切替 → 試験メールで Gmail と Slack の両方を確認。

## Claude経由のCodex判定（2026-12-12T11:42:55+09:00・0dc8d90141f3）

- 判定（codex-review の台帳）: 不合格
- 検査の種類・モデル・深さ: 全体・gpt-6.2-sol・high
- 対象SHA: `0dc8d90141f3ab482a33802743589e71b60c4d5c`

Codex の最終出力（全文）:

````text
{
  "verdict": "fail",
  "target_sha": "0dc8d90141f3ab482a33802743589e71b60c4d5c",
  "summary": "過去の指摘8件の再現例はすべて解消していました。追加試験で、壊れたMIME件名の受理、HTTP 429の待機時間の誤り、受付条件を満たすHTTP 2xx応答の誤判定を再現したため、不合格です。",
  "scope": "origin/main（66700930f77d5b58026f936df3513c104d2d0015）からの全差分8ファイル、受け渡し記録2冊、配信設定、生成Workerを確認しました。外部通信なしのworkerd試験で、転送順序、転送失敗時の例外、受信時刻、本文・添付の除外、件名、Slack応答、既存fetch・queueの配線を確認しました。模擬CLIで自動・手動の配信前検査が転送先未登録時に停止することを確認しました。型検査、lint、lint:debt、Workerのローカルビルドは通過しました。Cloudflare既存試験は55件中53件通過し、ローカルソケットの権限制約で失敗した2件はソケットを使わないworkerdの代替試験で通過しました。Jestは19,844件中19,839件通過、分岐カバレッジ100%で、残り5件は同じソケット制約で失敗しました。",
  "findings": [
    {
      "id": "SUPMAIL-03",
      "kind": "件名処理",
      "severity": "low",
      "detail": "tools/cloudflare/support-mail.ts:34–46。RFC 2047のencoded-wordとして不正な空のB・Q符号、75文字を超える語、Q符号内に非ASCII文字を直接含む語を受理します。workerdでは `=?UTF-8?B??=` が「件名なし」、`=?UTF-8?Q??= x` が「x」、`=?ISO-8859-1?Q?café?=` が「café」と表示されました。いずれも記録の規則では件名全体を「件名を読めませんでした」と表示する入力です。"
    },
    {
      "id": "SUPMAIL-02",
      "kind": "再試行",
      "severity": "low",
      "detail": "tools/cloudflare/support-mail.ts:116–118。Retry-AfterをNumberで変換するため、秒数として不正な `0x10`、`1e1`、`0.5`、`+1` を有効とみなし、初回の既定待機2秒がそれぞれ16秒、10秒、0.5秒、1秒に変わりました。さらに309桁の正の整数では変換結果がInfinityとなり、上限の30秒を適用せず2秒で再試行しました。過去に指摘された0秒と通常の整数に対する30秒上限は確認済みです。"
    },
    {
      "id": "SUPMAIL-09",
      "kind": "応答判定",
      "severity": "low",
      "detail": "tools/cloudflare/support-mail.ts:122–127。最新の受け渡し記録では、2xxかつ本文のokがtrueでtsが空でない応答は受付条件を満たします。workerdで同じ有効なJSONを返すとHTTP 200は成功しましたが、201・202・203・206は本文を確認する前に失敗と判定されました。"
    }
  ]
}
````

## 指摘への対応（この記録の1回目の判定・0dc8d901）
| ID | 対応 |
|---|---|
| SUPMAIL-03 | 符号の部分が空の語、75字を超える語、Q 符号に印字可能な ASCII 以外を含む語は読めない語として扱う。 |
| SUPMAIL-02 | Retry-After は 0 以上の整数だけを認める（16進・指数・小数・符号は既定の待ち時間）。大きすぎる値は30秒。 |
| SUPMAIL-09 | 2xx で受付（ok=true・ts あり）を確かめられれば成功（200 に限らない）。 |

## Claude経由のCodex判定（2026-12-12T11:59:04+09:00・f9c64985f009）

- 判定（codex-review の台帳）: 不合格
- 検査の種類・モデル・深さ: 全体・gpt-6.2-sol・high
- 対象SHA: `f9c64985f009ccd5d072fdb37db037c919e179de`

Codex の最終出力（全文）:

````text
{
  "verdict": "fail",
  "target_sha": "f9c64985f009ccd5d072fdb37db037c919e179de",
  "summary": "過去9件の指摘に記録された再現例は解消しました。追加試験で、有効な Retry-After の待機時間を誤るケースと、不正な MIME 件名を受理するケースを再現したため、不合格です。",
  "scope": "比較元 origin/main（66700930f77d5b58026f936df3513c104d2d0015）からの全差分8ファイル、引継ぎ記録2冊、配信設定、生成Workerを確認しました。合成メールと通信を使わない workerd で、転送順序、転送失敗時の例外と通知抑止、受信時刻、本文・添付の除外、件名、Slack応答と再試行を検査しました。模擬CLIでは転送先が未登録の場合に自動・手動の両経路がビルド前に停止しました。対象の既存試験21件、型検査、lint、lint:debt、Workerのローカルビルドは通過しました。Cloudflare全体では56件中54件が通過し、ローカルソケット制約で失敗した2件はソケットを使わない代替試験で通過しました。Jestは19,844件中19,839件が通過し、残る5件は同じ制約で失敗しました。分岐カバレッジは100%でした。外部通信、実メール・Slack投稿、本番操作、DB起動を伴うE2Eは未実施です。検査終了時に対象SHAと追跡ファイルに変更がないことを確認しました。",
  "findings": [
    {
      "id": "SUPMAIL-02",
      "kind": "再試行",
      "severity": "low",
      "detail": "tools/cloudflare/support-mail.ts:117–120。HTTP 429 の Retry-After が6桁以上だと、数値を評価せず30秒待ちます。workerd で `000000`、`000008`、`000029` を返すと、期待値の0秒、8秒、29秒に対し、すべて30秒待って再試行しました。先頭のゼロを含む有効な整数にも、秒数に基づく30秒上限を適用する必要があります。"
    },
    {
      "id": "SUPMAIL-03",
      "kind": "件名処理",
      "severity": "low",
      "detail": "tools/cloudflare/support-mail.ts:34–47、58–69。不正な MIME 件名が「件名を読めませんでした」になりません。workerd では、US-ASCII の範囲外のバイトを含む `=?US-ASCII?Q?=E9?=` が「é」、言語指定に余分な `*` を含む `=?UTF-8*ja*other?Q?ok?=` が「ok」になりました。また、2つの encoded-word を改行しない空白（U+00A0）だけで区切ると、RFC 2047 の区切りとして扱われ、Slack用の件名が「AB」になりました。"
    }
  ]
}
````
