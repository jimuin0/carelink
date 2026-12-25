# 指摘への対応（slack-resolve-thread-reply-2.md）

| ID | 対応 |
|---|---|
| SLACK-01〜13 | 前の記録で対応済み（前の記録の .progress.md） |
| SLACK-14 | 入口（interactions/route.ts）で処理を始める前の例外を受け、`notifyResolveFailure` で押した本人に失敗を返す。試験：route.test.ts「解決処理が throw しても…」、inquiry-slack-actions.test.ts「処理を始める前の失敗では…」 |
| SLACK-15 | `normalizeResolvePayload` で入口で形を確かめ、数値などは捨てて container 側の正しい値を使う。試験：「型や形の合わない値は捨て、正しい値（container 側）で元のスレッドに返す」「どんな形でも例外にならない」 |
| SLACK-16 | 「すべての問い合わせを表示」で絞り込みを「すべて」に切り替えて読み直す。試験：page.test.tsx「『すべての問い合わせを表示』で…全件の一覧に戻る」「『すべて』を選んだ後で…」 |
| PR1047-01 | 解決処理の例外を受けた所で `safeCaptureException` と `alertCaughtError` を呼ぶ（入口の catch に届かなくなっていた退行）。試験：inquiry-slack-actions.test.ts「…の例外は、本人への返事とは別に、記録と運営への警報を1回だけ出す」 |
