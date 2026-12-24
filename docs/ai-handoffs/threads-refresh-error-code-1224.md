# Threads トークン更新の失敗理由を番号で残す（2026-12-24）

- 依頼：神原本人「使うけど今は直さない」→「自動で取得するような仕組みにして」（2026-12-24）。
- 作業場所：worktrees/threads-refresh-error-code-1224、ブランチ claude/threads-refresh-error-code-1224、比較元 origin/main 1344c136。
- 事実：threads-token-refresh は 2026-11-25 から5回連続で `refresh failed: HTTP 400`。応答の番号を捨てていたため原因を断定できない。更新用URLは有効（ダミー値で code 190）。@carelink.site は公開・テスター登録も有効。
- 変更：`src/lib/threads.ts` の更新失敗時の reason に、応答の `error.code` と `error.error_subcode` を整数のときだけ足す。文字列は載せない（中 A48 を維持）。成功時の動き・送信先・DB の書込み・定期実行は変えない。
- 影響：reason の利用元は threads-token-refresh の cron_logs と既存の Slack 警報だけ。文言に番号が増える。
- 合格基準：番号以外（message・HTML・文字列のコード・範囲外）は載らない。本文が読めなくても従来の `refresh failed: HTTP <status>`。既存の試験の期待値は変えない。
- 別に残る操作：トークンの作り直しと保存は本人が行う（秘密値のため）。
- 本番反映：取り込み後の反映方法はリポジトリの手順に従い、事前に本人へ確認する。
- 論理変更ID：threads-refresh-error-code-1224
- 載せ直し：2026-12-24、#1043（axios 1.22.0）を含む origin/main 26155411 へ rebase。コードの差分は変わらない。

## 自己検証（2026-12-24、コードは da98a86d と同じ。この追記は文書だけ）

- `npm run test:coverage:ci`（CI と同じ偽の環境変数）：合格。Branches 100%。
- lint・lint:debt・tsc・node 試験3組・schedule export・npm audit（0件）・静的 Contract：合格。
- E2E と本番ビルドは手元で未実行。PR の CI で確かめる。
- トークン：2026-12-24 11:53 JST に本人が作り直して保存（updated_at の更新と形だけを確認。値は見ていない）。次の自動更新は 2026-12-30 14:30 JST。
- 影響の分類：トークン更新の失敗を記録・通知する文言に関わるため、独立検査は必須側（--required）で扱う。

必須の試験：`npx jest --coverage=false src/lib/__tests__/threads.test.ts src/app/api/cron/threads-token-refresh src/app/api/cron/threads-backfill`

- 再検証（2026-12-24、c52966ef・比較元 origin/main 807906ba）：全件試験 929組・20,103件合格、Branches 100%、tsc・lint・lint:debt 合格。
- 独立検査は本人明示により未実施（J-REVIEW）。指示日 2026-12-24、神原本人が会話で、この直しに限る選択肢として示した「検査を省略して今日」を選んだ。合格・対象外ではない。省略前は1日20回の上限により保留（判定・指摘は無し）。照合値は PR 本文に書く。
