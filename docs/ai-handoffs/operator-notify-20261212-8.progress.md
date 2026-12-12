# 8冊目の指摘への対応（判定対象 6fce954）

| ID | 対応 |
|---|---|
| ON-29 | 2行目以降の取り出しが例外・時間切れでも、それまでの結果を捨てず failed に数えて deferred で返す（operator-notice-outbox.ts）。試験を追加 |
| ON-27 | claim_operator_notices が、Slack 届き済み・メール未着で作成から23時間を過ぎた行を、取り出しの前に sent_at を付けて閉じる（SQL を使い捨て DB で試験） |
| ON-26 | 想定外の例外の経路は cronError（記録の保存の前に通知を登録）だけで知らせ、route 側では重ねて通知しない |
| ON-30 | logCronRun は error の通知を保存の前に登録する。route と cronError は保存を待ち切れなければ runAfterResponse で保存を応答後も続ける |

検査：tsc・lint・lint:debt・test:coverage:ci（19,943 件合格・分岐100%）。
