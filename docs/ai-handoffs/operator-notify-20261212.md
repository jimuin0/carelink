# 運営への通知を足す（受け渡し記録）

- リポジトリ：/Users/kam/Projects/carelink/work/operator-notify（ブランチ feat/operator-notify）
- 比較元：origin/main 66700930f77d5b58026f936df3513c104d2d0015
- 依頼：2026-12-11 の運営への通知の整理表（26件を「Slack＋メール」「Slack だけ」「再通知で拾う」に分けたもの）のとおりに実装する（2026-12-12 本人「両方進めて」）。発端は、店舗確認の書類が出されても運営に何も届かず、SOY-KUFU の2店の承認が5日止まったこと。
- 棚卸し：docs/ai-handoffs/operator-notification-inventory-20261211.md（fix/slack-resolve-thread-reply 側の作業フォルダにあり、このブランチには含めない）

## このブランチで入れたもの（整理表の番号）

| 番号 | 出来事 | 知らせ方 |
|---|---|---|
| 2 | 店舗確認の書類の提出 | 提出の実物が保存できた時点で Slack＋メール（書類1件につき1回） |
| 16（19 を含む） | 書類が24時間以上確認されていない／承認後に店名・所在地が変わった | 毎朝 9:07 の死活監視の回で Slack＋メール（1日1回・店舗名と件数） |
| 13 | 月額の支払い失敗・契約終了・解約（有料オプション・広告枠） | PAY.JP の webhook を受けた時点で Slack＋メール（イベント1件につき1回） |
| 21 | チャージバック（dispute.created） | 同上 |
| 7・14・23 | 通報・怪しい口コミの自動検知・医療広告で使えない表現 | 毎朝、審査待ち（moderation_queue の pending・escalated）の件数を種類別に Slack＋メール |

共通の入口は src/lib/operator-notify.ts（notifyOperator：Slack と OPERATOR_NOTIFY_EMAIL へのメールを同時に送る。claimOperatorNotice：既存の check_rate_limit で同じ出来事を1回にする）。新しい表・列・環境変数・cron は無い。

## 合格基準

1. 対象の出来事で、Slack とメールの両方に送ろうとする。片方が失敗しても例外を投げず、もう片方は送る。
2. 同じ出来事（書類ID・PAY.JP のイベントID・日本時間の日付）では2回送らない。確保の仕組みが壊れているときは送る側に倒す。
3. 個人情報（氏名・メール・電話・書類の中身）を載せない。載せるのは店舗名・件数・ID・管理画面の場所だけ。利用者が入れた値は Slack の書式として解釈させない。
4. 応答後の処理は runAfterResponse を通す。数えられないときは「0件」と取り違えず、死活監視の run を error にする。
5. 既存の処理（書類の受付、PAY.JP の反映、死活監視）の結果を変えない。
6. 分岐の網羅率100%を緩めない。テストの削除・skip をしない。

## 残り（このブランチでは入れていない）

- 1・5・6：今 Slack だけ（又はメールだけ）のものを Slack＋メールにする
- 22：最後のオーナーがいなくなり店舗が自動休止（DB のトリガで起きるので、別の拾い方が要る）
- 24：運営が送ったメールの不達・迷惑メール報告
- 「Slack だけ」の9件（9・10・11・12・15・18・20・25・26）
- 通報のうち口コミ以外（施設・写真）は reports 表に入るが、運営が読む画面が無い

## 検査

必須：`npx jest src/lib/__tests__/operator-notify.test.ts src/lib/__tests__/listing-evidence-backlog.test.ts src/lib/__tests__/moderation-backlog.test.ts src/lib/__tests__/payjp-operator-notice.test.ts src/app/api/cron/cron-heartbeat src/app/api/payjp src/app/api/admin/listing-verification/documents`

実際の Slack・メール・PAY.JP・本番には送らないこと。秘密値を出力に書かないこと。
