# CareLink の AI を最新の Opus の自動選択に替える（2026-12-24）

- ブランチ：feat/ai-opus-sol-1224（比較元 origin/main 5857f239）
- 状態：実装と手元の関連検査まで。push・PR・独立検査・マージ・本番反映は未実施。

## 本人の決定
2026-12-24 神原本人：質問への回答などは最新の Claude Opus を使う。最新版を自動で選ぶ（各社の一覧から公開日が最新の正式版。試験版・派生版は選ばない）。この案件に点検の AI は足さない。

## 変更
- 新規 `src/lib/claude-model.ts`：モデル一覧（待ち2秒）から選び、成功は1時間・失敗は60秒保持。読めないときは最後に選んだモデル、無ければ予備 `claude-opus-5-6`。400/403/404 のときだけ予備で1回送り直す。予備でも失敗したら選択は変えない。
- チャット・症状提案・口コミ要約・管理画面案内：Haiku 4.5 から上記へ。推論 low。思考が上限に含まれるため max_tokens を増やした（512→2048、800→3000、300→2048、500→2048）。
- LINE 返信案：モデルの環境変数は任意の固定用にした。未設定なら最新 Opus・推論 low。固定があれば依頼の形は従来どおり。max_tokens 1200→4000。
- 待ち時間：チャット 10→最大18秒（受付から27秒以内。画面は30秒で打ち切る）、症状 10→25秒、LINE 10→20秒。
- 途中で切れた・断られた答えは使わない。答えは最後の text から読む。
- チャットの履歴の末尾が assistant なら除く（Opus は 400 にする）。
- 指示文、回数制限、24時間の共有上限、公開条件は変えていない。

## 合格基準
一覧の失敗で本来の処理が止まらない／試験版・派生版を選ばない／利用者の画面が打ち切る前に答えるか断る／切れた答えを見せない／回数の上限が変わらない。

## 既存の試験を直した理由
- 模擬応答に `stop_reason: 'end_turn'` を追加（本物の応答には必ずあり、読むようになったため）。
- モデル名・max_tokens・待ち時間の固定値を新しい仕様に合わせた。
- LINE の「モデル未設定なら使えない」は、「未設定なら最新 Opus」に仕様が変わったため差し替えた。
- 削除・skip・緩和はしていない。

## 検査（手元、模擬の応答だけ）
- 関連する Jest（claude-model、line-support 系、integration-availability、chat、symptoms、admin/ai-support、admin/review-summary、admin/line-support、api/line、route-guard-coverage）`-w 2`：26ファイル・1292件すべて合格。対象ファイルの branch は 100%。
- 変更ファイルの eslint：0件。`npx tsc --noEmit -p .`：0件。`node scripts/check-env-example.mjs`：合格。
- 未実行：全体の Jest、DB を使う試験、E2E、build、所定のローカルCI、本物の API での応答と応答時間。

## 未確認
- 本番の環境変数の現在値（`LINE_SUPPORT_CLAUDE_MODEL`、`CLAUDE_MODEL`、`AI_CHAT_DAILY_REQUEST_LIMIT`）。
- API の組織が Opus 5.6 の条件（30日のデータ保持）を満たすか。満たさなければ 400 になり、予備も同じモデルなので動かない。
- Opus の実際の応答時間。

## 本番反映に要る操作（いずれも本人の確認が要る）
1. マージと配信。鍵の追加は不要（`ANTHROPIC_API_KEY`、LINE は `CLAUDE_API_KEY` 優先）。
2. 配信後に、Cloudflare の `LINE_SUPPORT_CLAUDE_MODEL` と `CLAUDE_MODEL` を外す。残っていれば LINE 返信案は固定のモデルのまま。配信前に外すと、今のコードは返信案を作れない。

## 戻し方
この変更のコミットを revert して配信する。環境変数を外していた場合は、先に `LINE_SUPPORT_CLAUDE_MODEL` を元の値へ戻す。DB の変更は無い。
