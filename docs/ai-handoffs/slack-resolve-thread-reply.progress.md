# 指摘への対応（slack-resolve-thread-reply）

| 指摘 | 対応 | コミット |
|---|---|---|
| SLACK-01〜06 | この記録より前の検査（codex exec 直接起動の1〜5回目）で対応済み。5回目で SLACK-06 の解消を確認 | dc7961c0・3e9ddfdc・cf9280a6・9d16cfd1 |
| SLACK-07 | 解決の返信に受付番号（ID 全文）と `/admin/inquiries?id=<ID>` のリンクを必ず添える（スレッド返信・本人向けの両方）。一覧 API に `id`（UUID のみ）を足し、管理画面が `?id=` でその1件だけを表示し、各問い合わせに受付番号を出す | 69d4e1d5 |
| SLACK-08 | `chat.postMessage` が失敗・例外のとき、`response_url` に `response_type: in_channel`・`thread_ts` で送る `replyInThreadViaResponseUrl` を試し、それも届かなければ本人にだけ知らせる | 69d4e1d5 |

手元の全体検査（tsc・lint・lint:debt・test:coverage:ci）：69d4e1d5 で 921スイート・19,891件合格、分岐網羅率100%（2026-12-12）。

## 最終検査1回目（a8b783f1・不合格）の指摘への対応

| 指摘 | 対応 |
|---|---|
| SLACK-09 | `getSlackUserEmail` は HTTP が失敗なら本文に関係なく null（本人確認を打ち切る）。HTTP 503＋本文 ok:true の試験を追加 |
| SLACK-10 | response_url の判定を `isSlackResponseUrl(value: unknown)` に一本化し、文字列でない値（数値・null・オブジェクト）は送らずに chat.postEphemeral へ進む。数値の試験を追加 |
| SLACK-11 | `decide` の例外を `failed` として扱い、押した本人に失敗を返す（文言も「結果を確認できなかった」場合を含む形へ）。RPC 例外の試験を追加 |
| SLACK-12 | `?id=` で開いた1件は、一覧で手で開いたときと同じく返信履歴を1回だけ読む（別の effect）。画面試験を追加 |
| SLACK-13 | 未認証時のログインの戻り先に `?id=<受付番号>` を残す。画面試験を追加 |

同じ種類の見落とし（受信した値の型・HTTP の状態・例外の経路）が他に無いかを slack.ts の fetch 3か所と inquiry-slack-actions.ts の入口で見直した。
