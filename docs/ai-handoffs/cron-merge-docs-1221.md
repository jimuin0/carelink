# Render 定期実行の統合：手順書を削除後の状態に合わせる（2026-12-21）

- 依頼：2026-12-21 本人「手順書を直す」。同日、本人「今すぐ削除」で carelink-booking-reminder・carelink-daily-summary を Render から削除済み（12:10頃 JST）。
- 変更：docs/render-cron-consolidation.md のみ。停止の予定を削除の事実に改め、戻し方を「再開」から「render.yaml に2本を戻して Blueprint を同期し作り直す」へ改めた。コード・設定・試験は変えない。
- 合格基準：記述が Render の現状（Blueprint に webhook-retry と health-check の2本）と一致し、戻し方が実行可能な手順であること。CI 合格。
- 残し：render.yaml 冒頭のコメント（「suspend them」）は古いが、render.yaml の変更は本人確認が要るため、この変更には含めない。
- 必須の試験：`npx jest src/__tests__/render-yaml-drift.test.ts src/__tests__/cron-jobs-drift.test.ts`
- 手元の結果：2026-12-21 上の試験が 2 suites・9 件合格
