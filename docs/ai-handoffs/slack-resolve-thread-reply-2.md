# Slack の「解決済みにする」の結果をスレッドに返す（受け渡し記録・2冊目）

前の記録：`/Users/kam/Projects/carelink/work/slack-resolve-thread/docs/ai-handoffs/slack-resolve-thread-reply.md`

- リポジトリ：/Users/kam/Projects/carelink/worktrees/slack-resolve-1225（ブランチ claude/slack-resolve-thread-reply-1225。もとは work/slack-resolve-thread の fix/slack-resolve-thread-reply、先頭 cdcf6d55）
- 比較元：origin/main 21f380335e885917ab3c15fa2a98be5b0200239e（2026-12-25 に取り込んだ。競合は src/lib/slack.ts の1か所で、どちらも「ok は真偽値の true だけを成功にする」という同じ意味の行）
- 依頼：前の記録と同じ（2026-12-11 本人指示。解決の結果を元のスレッドに対象の名前つきで返し、失敗の理由は押した本人にだけ返す）。

## 根本原因の見直し

前の記録で「失敗通知」「画面動作」の種類の指摘が2回続いた（SLACK-09〜16）。

- 失敗通知・返信先（SLACK-09・10・11・14・15）：Slack から届いた操作の内容を、使う場所ごとにばらばらに確かめていた。型の合わない値が先に使われて正しい返信先を試さない、処理の途中や始める前の例外で押した本人に何も返らない、という形が場所を変えて繰り返し出た。
  - 対処：入口で一度だけ、形を確かめた値に作り直す（`normalizeResolvePayload`。ユーザーID・チャンネルID・時刻・返信先URLは Slack の形の文字列だけを残し、それ以外は捨てる）。以後の処理はこの値だけを使う。
  - 失敗は3段で必ず本人に返す：結果を判定する処理の例外（`decide(...).catch`）、処理を始める前の例外（入口の `notifyResolveFailure`）、Slack の HTTP エラー（`res.ok` の確認）。
- 画面動作（SLACK-12・13・16）：受付番号の指定（`?id=`）を足したとき、絞り込みの状態（`statusFilter`）との組合せを確かめていなかった。
  - 対処：受付番号を外すときは絞り込みを「すべて」に切り替えて読み直す。`?id=` で開いたときの読み込み・ログイン後の戻り先・指定の解除を、それぞれ試験で固定した。

## 合格基準（絞ったもの）

1. 解決に成功したら、元のメッセージのスレッドに、受付番号つきで対象が分かる返信を出す。押した人だけの返事は送らない。
2. 処理のどこで失敗しても（始める前・途中・Slack のエラー）、押した本人に失敗を返す。そのために例外で止まらない。
3. Slack から届いた値は入口で形を確かめた値だけを使い、型の合わない値で正しい返信先を飛ばさない。
4. 利用者の入力を Slack の書式として解釈させない。
5. 管理画面の `?id=` は、その1件の表示・返信履歴・ログイン後の戻り先・「すべての問い合わせを表示」で全件の一覧に戻る、の4点が正しく動く。
6. 分岐の網羅率100%の設定を緩めない。テストの削除・skip をしない。

範囲外（この記録では検査しない）：Slack の投稿文の言い回し、管理画面のほかの絞り込みの動作。

## 確認範囲

origin/main からの差分すべて（src/lib/slack.ts、src/lib/inquiry-slack-actions.ts、src/lib/inquiry-label.ts、src/lib/inquiry-backlog.ts、src/lib/admin-inquiry-list*.ts、src/app/api/admin/inquiries/route.ts、src/app/api/slack/interactions/route.ts、src/app/admin/inquiries/page.tsx と各テスト）。

必須の試験：`npx jest src/lib/__tests__/slack.test.ts src/lib/__tests__/inquiry-slack-actions.test.ts src/lib/__tests__/admin-inquiry-list.test.ts src/app/api/admin/inquiries src/app/api/slack src/app/admin/inquiries`

実際の Slack・本番には送らないこと。秘密値を出力に書かないこと。

## 経緯（2026-12-12〜25）

- 12-12：前の記録で最終検査を2回行い、どちらも不合格（a8b783f1 で SLACK-09〜13、c7b6bd9b で SLACK-14〜16）。対応した cdcf6d55 の検査は、道具が「他の記録の台帳を確かめられない」と拒否して始まらなかった。
- 12-14：神原さん「全部やめた作業なので退避して」により、ブランチを refs/archive/20261214-100912/fix-slack-resolve-thread-reply へ退避した。
- 12-25：神原さん「Slackの「解決済みにする」修正も再開して」により再開。最新の main を取り込み、`respondToSlackAction` の説明コメントが別の関数の上にあったのを直した。動作は cdcf6d55 から変えていない。

## 自己検証（2026-12-25、b42fc4a9。この後の変更はこの記録だけ）

- `npm run test:coverage:ci`：930ファイル20,218件合格、分岐100%の条件を満たし終了0。
- 必須の試験と `inquiry-backlog.test.ts`：10ファイル342件合格。
- `npm run lint`・`lint:debt`・`npx tsc --noEmit`・`npm run build`・`npm audit --audit-level=moderate`・静的な契約試験・`node --test`（隔離・配信・公開設定の検査）：すべて終了0。
- E2E は公開CIで行う（未実行）。実際の Slack への送信は行っていない。

## 独立検査の省略（2026-12-25 神原さんの明示）

- 861607426e44f8c024808622c0ede68eb5950569 の独立検査は、全案件合計の1日の上限（20回）で始まらなかった（codex-review の終了8。検査は未実施で、合格も指摘も無い）。
- 進め方として「明日検査する」「検査を省いてPRへ」を示し、神原さんが「検査を省いてPRへ」と答えた。
- 案件と対象：carelink の、Slack の「解決済みにする」の結果をスレッドに返す直し（ブランチ claude/slack-resolve-thread-reply-1225）。対象のコードは 861607426 までの内容で、その後の変更はこの記録だけ。
- **独立検査は本人明示により未実施。** 合格・対象外とは扱わない。過去の検査（a8b783f1・c7b6bd9b）はどちらも不合格で、最後の指摘 SLACK-14〜16 には対応したが、独立検査では再確認していない。
- この省略は、別の変更や後から足す変更には引き継がない。マージと本番反映は別に神原さんへ確認する。

## PR #1047 の公開CIと自動レビューの指摘（2026-12-25）

- 78bcb651 の公開CI：全項目合格（E2E 540件合格・失敗0・既定の除外6、隔離と契約22件合格）。
- PR1047-01（GitHub の自動レビュー、P1）：解決処理の途中の例外を `resolveNormalized` で受けるようにした（SLACK-11）ため、入口の catch に届かず、`safeCaptureException` と `alertCaughtError` が呼ばれなくなっていた。確かめたところ事実で、main から見て退行だった。
  - 対応：例外を受けた所で、入口と同じ名前と経路で記録と警報を1回出す。押した本人への返事は変えていない。
  - 試験：更新 RPC と運営管理者の照会の例外で、記録と警報が1回だけ出ること。成功と権限なしでは警報が出ないこと。直しを外すと、例外の2件が落ちることを確認した。
- 直した版の手元の検査：Jest 全件（分岐100%の条件込み）、build、型、lint、lint:debt が終了0。
- この直しは「検査を省いてPRへ」の後に足した変更なので、独立検査の省略は引き継がない。送る前に神原さんの判断を受ける。

### PR1047-01 の直しの独立検査の省略（2026-12-25 神原さんの明示）

- 「警報の直しを、独立検査を省いてPR #1047に送り、公開CIをもう一度動かしてよいですか？」に、神原さんが「検査を省いて送る」と答えた。
- 対象：12e63857467ab6939cd04c3d924ed086df4c8dc3 までの内容（この後の変更はこの記録だけ）。**独立検査は本人明示により未実施。** 後から足す変更には引き継がない。マージと本番反映は別に確認する。
