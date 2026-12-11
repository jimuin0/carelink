# 指摘への対応（slack-resolve-thread-reply）

| 指摘 | 対応 | コミット |
|---|---|---|
| SLACK-01〜06 | この記録より前の検査（codex exec 直接起動の1〜5回目）で対応済み。5回目で SLACK-06 の解消を確認 | dc7961c0・3e9ddfdc・cf9280a6・9d16cfd1 |
| SLACK-07 | 解決の返信に受付番号（ID 全文）と `/admin/inquiries?id=<ID>` のリンクを必ず添える（スレッド返信・本人向けの両方）。一覧 API に `id`（UUID のみ）を足し、管理画面が `?id=` でその1件だけを表示し、各問い合わせに受付番号を出す | 69d4e1d5 |
| SLACK-08 | `chat.postMessage` が失敗・例外のとき、`response_url` に `response_type: in_channel`・`thread_ts` で送る `replyInThreadViaResponseUrl` を試し、それも届かなければ本人にだけ知らせる | 69d4e1d5 |

手元の全体検査（tsc・lint・lint:debt・test:coverage:ci）：69d4e1d5 で 921スイート・19,891件合格、分岐網羅率100%（2026-12-12）。
