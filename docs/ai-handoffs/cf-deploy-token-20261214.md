# 配信用 Cloudflare トークン差し替えの記録（2026-12-14）
- 依頼：Cloudflare 管理者を kanbara のみにする作業で差し替えた CLOUDFLARE_API_TOKEN が、本番の自動配信で通るかを確かめる（本人承認 2026-12-14「良い」）。
- 変更：docs/handoff/CLOUDFLARE_PRODUCTION_MIGRATION_20261104.md に1行追記（文書だけ）。
- 合格基準：PR の CI が全て緑。マージ後の deploy-cloudflare.yml が成功し、本番 /api/health の version がマージコミットになる。
- 必須の試験：`git diff --stat origin/main...HEAD`
