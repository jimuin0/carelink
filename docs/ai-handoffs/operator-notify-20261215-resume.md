# 運営通知の再開と ON-29 の検証

前の記録：`/Users/kam/Projects/carelink/work/operator-notify/docs/ai-handoffs/operator-notify-20261212-8.md`
本人の判断（2026-12-15）：「運営通知の作業と検査を再開し、ON-29修正込みで進める」

- CareLink の codex/operator-notify-on29-1215。比較元は 4fdd812d4a182470b3d191d51aa06c2085f11467。退避済み e803691d9c29ad2e37c49c1568a977d89498a63a の続き。別件扱いにしない。8冊目は delta / fail / blocked。最終合格の引き継ぎなし。
- ChatGPT が修正を担当。PR #1021、本番変更、実送信は範囲外。移行SQLの本番適用と送信変更を含むマージには本人確認が必要。
- 8冊目の合格基準1〜9をすべて維持する。書類提出・朝の確認待ち・審査待ちと PAY.JP の送信待ち登録、期限・重複の制御、実行時間、送信済みの記録、権限、障害通知を含む。最新 main の Slack スレッド対象を変えない。
- ON-29 は取り出し処理の開始と応答の両方を対象とする。DB が正常な空配列を返した場合だけ取り出し完了。同期例外、拒否、応答停止、DB エラー、応答の欠落・非配列は何件目でも巡回を止め、送信済み件数と既存の失敗数を保って失敗に1件加え、deferred を true とする。実行履歴は error、meta.operatorNotices に内訳を残す。失敗した取り出しから送信しない。
- 修正範囲は src/lib/operator-notice-outbox.ts の取り出し処理、同名テストと cron-heartbeat のルート試験。実際の関数に模擬DBを渡し、初回と途中の失敗を検証する。送信・本番の接続は使わない。
- 必須の試験：`npx jest src/lib/__tests__/operator-notice-outbox.test.ts src/app/api/cron/cron-heartbeat src/lib/__tests__/operator-notify.test.ts`
