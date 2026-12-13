# Slack 通知を「【carelink】」親投稿のスレッドへ入れる（2026-12-13）

## 依頼と合格基準
- 本人決定（2026-12-13）：通知専用チャンネル C0A8QP9QA9F では、プロジェクトの親投稿（業務Bot 作成、ts `1797150589.437229`＝notify-hub `docs/parents.tsv`）のスレッドへ入れる。本人の対応が要る通知・ボタン付き・自前でスレッドを使う通知は直下のまま。
- 合格基準：①宛先が C0A8QP9QA9F のときだけ既定の thread_ts を付ける（環境変数 `SLACK_THREAD_TS` があればその値、空文字なら直下） ②直下に残す通知には付けない ③thread_not_found / invalid_thread_ts のときは 1 回だけ直下へ送り直す ④医療・個人情報の扱い（伏せ字・固定文）と `slack_incident_threads`（自前スレッド集約）を変えない ⑤既存の検査に回帰なし（branch coverage 100% を維持）。
- 宛先 `SLACK_DEFAULT_CHANNEL` は Secret で値が分からないため、①の規則（ID 一致時だけ既定値）で判定する。

## 通知ごとの振り分け
| 通知 | 送信箇所 | 振り分け | 理由 |
|---|---|---|---|
| 承認メール送信済みのお知らせ（approval_sent・直接送信の予備） | src/lib/salon-outbox-delivery.ts | スレッドへ | 対応不要の記録 |
| Render 外形監視の通報【監視・基盤】 | scripts/health-check.mjs | スレッドへ | エラー通知（先例 admin-dashboard の uptime と同じ） |
| 本番配信の結果・CI 赤・ロールバック | tools/cloudflare/notify-slack.mjs（deploy-cloudflare.yml） | スレッドへ | エラー・記録通知 |
| デプロイ直後の起動確認 DEGRADED | .github/workflows/deploy-watch.yml | スレッドへ | エラー通知 |
| L4 ミューテーション失敗 | .github/workflows/mutation-l4.yml | スレッドへ | エラー通知 |
| 500 等のアラート（alert.ts） | postToSlackWithThreadGrouping | 直下のまま | 自前スレッド（slack_incident_threads）で集約。入れ子不可 |
| 掲載申込の受付 | salon-outbox-delivery.ts（internal） | 直下のまま | 本人の確認（承認作業）が要る |
| お問い合わせ・連絡・返信送信（sendNotify） | src/lib/notify.ts | 直下のまま | 顧客からの問い合わせ・管理画面ボタン付き |
| 未完了問い合わせの解決ボタン・テスト送信 | src/lib/inquiry-slack-actions.ts | 直下のまま | ボタン付き |
| LINE 相談の代替通知 | src/lib/line-support-processor.ts | 直下のまま | 顧客からの相談で要対応 |
| 有料オプション申込み | src/app/api/options/inquiry/route.ts | 直下のまま | 要対応（見積り・契約） |
| health-monitor.yml | .github/workflows/health-monitor.yml | 変更なし | 無効化済み |

## 変更
- `src/lib/slack.ts`：`projectThreadTs()`・`postToSlack({ projectThread: true })`、thread エラーで 1 回だけ直下へ送り直し。安全なエラーコードに `thread_not_found`・`invalid_thread_ts` を追加。
- `tools/cloudflare/slack-thread.mjs`：同じ規則の Node 用（Render 監視・配信ワークフロー用）。`render.yaml` の carelink-health-check の buildFilter に追加。
- `docs/handoff/environment-names.json`：任意の `SLACK_THREAD_TS` を追加（秘密値ではない）。

必須の試験：`npx jest src/lib/__tests__/slack.test.ts src/lib/__tests__/salon-outbox-delivery.test.ts src/__tests__/handoff-env-inventory.test.ts --coverage=false && node --test tools/cloudflare/slack-thread.test.mjs`

## 検査結果
ローカル（2026-12-13、このブランチ、worktree の npm ci）：
- `npm run lint`・`npm run lint:debt`（負債 0 件）・`npx tsc --noEmit`：合格
- `npm run test:coverage:ci`：921 suites / 19,854 tests 合格、coverageThreshold（branches 100%）合格
  - 途中で `claude-md-matches-code`・`handoff-env-inventory` が `SLACK_THREAD_TS` の記載漏れで失敗 → CLAUDE.md の環境変数表（同じ行、729 行のまま rules.py で反映）と `environment-names.json` に追記して解消
- `node --test tools/cloudflare/*.test.mjs`（50 件）・ci.yml の scripts 系 node --test（44 件）：合格
- deploy-watch / mutation-l4 の埋め込み Python：抜き出して py_compile と模擬 urlopen で実行（C0A8QP9QA9F→thread_ts 付き、thread_not_found→直下へ 1 回送り直し、別チャンネル→付けない）を確認
- gitleaks（差分と新規ファイル）：no leaks
- 未実行：E2E（Playwright・使い捨て Supabase）・Contract（staging）。Slack への実送信はしていない（模擬のみ）。

## 本番反映と Secret
- マージ後、main の CI 成功で deploy-cloudflare.yml が Workers に自動配信。Render の carelink-health-check は scripts/** の変更で自動再デプロイ。
- 新しい Secret は不要（既存の `SLACK_BOT_TOKEN`・`SLACK_DEFAULT_CHANNEL` を使う）。`SLACK_DEFAULT_CHANNEL` が C0A8QP9QA9F 以外ならスレッドには入らない（入れるなら変数 `SLACK_THREAD_TS` を本人が設定）。
