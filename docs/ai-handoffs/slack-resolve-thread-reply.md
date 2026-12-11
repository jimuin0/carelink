# Slack の「解決済みにする」の結果をスレッドに返す（受け渡し記録）

- リポジトリ：/Users/kam/Projects/carelink/work/slack-resolve-thread（ブランチ fix/slack-resolve-thread-reply）
- 比較元：origin/main 66700930f77d5b58026f936df3513c104d2d0015
- 依頼：Slack の未完了問い合わせ通知の「解決済みにする」ボタンを押したとき、結果を元のメッセージのスレッドに返信し、どの問い合わせを解決済みにしたかが分かるようにする（2026-12-11 本人指示「あなただけに表示されています、の返事は不要で、誰を解決済みにしたか分かるように」）。権限エラーなど失敗の理由は押した本人にだけ返す。
- この記録より前の検査：codex exec を直接起動して5回検査し、指摘 SLACK-01〜08 を受けた（全文は各回のログ。1〜4回目の指摘は直し、5回目で SLACK-06 は解消・SLACK-07 未解消・SLACK-08 新規）。

## 合格基準

1. 解決に成功したら、元のメッセージのスレッドに、対象の問い合わせが分かる返信を出す。押した人だけの返事は送らない。
2. 名前が取れない・伏せ字・同名・同日の場合でも、返信から問い合わせを1件に特定できる（SLACK-07）。
3. bot の投稿が拒否されても、response_url（in_channel・thread_ts）でスレッドに返す経路を試し、それも届かなければ押した本人にだけ知らせる（SLACK-08）。
4. 失敗の理由（権限が無い等）は押した本人にだけ返す。
5. 利用者の入力（問い合わせの名前など）を Slack の書式として解釈させない（SLACK-01）。
6. Slack が受け付けたかの判定は、HTTP の成功と、Web API では ok が真偽値の true のときだけ（SLACK-05・06）。
7. 管理画面の一覧 API は、新しく受付番号（UUID）だけを受け付け、それ以外の入力を増やさない。運営管理者だけが読める。
8. 分岐の網羅率100%の設定を緩めない。テストの削除・skip をしない。

## 確認範囲

origin/main からの差分すべて（src/lib/slack.ts、src/lib/inquiry-slack-actions.ts、src/lib/inquiry-label.ts、src/lib/inquiry-backlog.ts、src/lib/admin-inquiry-list*.ts、src/app/api/admin/inquiries/route.ts、src/app/admin/inquiries/page.tsx と各テスト）。

必須の試験：`npx jest src/lib/__tests__/slack.test.ts src/lib/__tests__/inquiry-slack-actions.test.ts src/lib/__tests__/admin-inquiry-list.test.ts src/app/api/admin/inquiries`

実際の Slack・本番には送らないこと。秘密値を出力に書かないこと。
