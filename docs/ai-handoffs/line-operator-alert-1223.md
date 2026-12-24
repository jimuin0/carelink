# LINE相談の担当者が無効なとき、通知が黙って止まる作りを直す（受け渡し記録）

- リポジトリ：jimuin0/carelink　ブランチ：claude/line-operator-alert-1223（比較元 origin/main 6e1ade5f。当初は 74b6a9a0）
- 論理変更ID：line-operator-alert-1223
- 依頼（2026-12-23・別セッション経由の本人の作業）：担当者（`line_support_settings.operator_id`）の `profiles.is_platform_admin` が false になると、`claim_line_support_delivery` が `operator_draft` を `superseded` にして NULL を返すだけで誰にも知らせない。黙って取り消さず、既存の警告の経路と管理画面で気づけるようにする。下書きは失わない。権限を外す操作のときにも気づけるようにする。担当者が有効なときの動き・お客様への自動返信・二重送信の防止は変えない。
- リスク：高（DB マイグレーション・外部送信・権限の変更に反応するトリガー）。マージ・本番適用・実送信は本人の確認が要る。

## 修正前の再現（使い捨ての PostgreSQL 17。本番は読むだけ）
1. 担当者が有効なうちに準備 → 権限を外す → claim は NULL、delivery は `superseded`・attempts 0、返信案1件、知らせ0件。
2. 担当者なし（live・未連携）→ prepare は `recipient_unbound`、返信案は残るが知らせ0件。

## 方式
新しい表・列・定期処理・環境変数は足さず、既存の `operator_notices`（Slack とメール。届くまで `cron-heartbeat` が30分ごとに送り直す）を使う。知らせは取り消しと同じトランザクションで記録する。
- `prepare_line_support_delivery`：live で受信した相談なのに担当者が無効なら、返信案を保存し、知らせを記録して `operator_unavailable`（権限なし）／`recipient_unbound`（未連携）を返す。配信記録は作らない。
- `claim_line_support_delivery`：準備の後に無効になった場合、`superseded` にする前に知らせを記録する。相談が古い・ブロック済みなど従来の理由の取り消しでは知らせない。
- `line_support_job_status`・`read_line_support`：知らせの有無と担当者が有効かを返す項目を足す。
- `profiles` の AFTER UPDATE トリガー：連携済みの担当者から運営の権限が外れたら知らせを記録する。記録の失敗は警告にとどめ、権限を外す操作は止めない。
- アプリ：受信処理（`/api/line/support-work`）と「未処理の相談を再確認」が、記録された知らせをその場で送る。送れなくても相談の処理結果・queue の再試行は変えない。管理画面に警告・「担当者へ未通知」を出す。
- 確認モード（observe）は送信しない状態なので知らせない。お客様の文面・LINEのID・返信案の本文は知らせに入れない。

## 合格基準
1. 権限なし（準備の前／後）・担当者なしのどちらも、返信案が残り、知らせが相談ごとに1件だけ記録される。
2. 担当者が有効なときは従来どおり1回だけ取り出せて、知らせは0件。お客様への自動返信は担当者の状態に左右されない。
3. 権限を外す操作と送信が競合しても、送らず、返信案と知らせが残る。
4. 新しい内部関数は anon・authenticated・service_role から直接実行できない。置き換えた関数の権限は変わらない。
5. マイグレーションとアプリの配信は、どちらが先でも動く。

必須の試験：`npx jest --coverage=false src/lib/__tests__/line-support src/lib/__tests__/operator-notice-outbox.test.ts`

## 本番への反映（本人の確認が要る）
1. マイグレーション `20261223090000_line_support_operator_alert.sql` を本番へ適用する（既存の行は変えない。適用だけでは何も送らない）。
2. PR をマージする（main の CI 成功後に本番 Worker へ自動で配信される）。
3. `/admin/line-support` を開き、担当者の状態が正しく出るか確かめる。担当者が古いままなら警告が出る。
- 担当者を kanbara に変える本番データの修正は別セッションの作業で、ここでは行わない。適用後にそれより先に相談が届くと、運営の Slack・メールに知らせが届く（意図した動き）。
- 戻し方：トリガー `trg_line_support_operator_revoked` と関数2つを消し、4関数を `20261115143144_line_support_inbox_outbox.sql` の定義で `CREATE OR REPLACE` する。アプリだけ・DB だけを戻しても動く。

## 検査
2026-12-23・手元（macOS・Node 22）と専用Linux（`db-test run --profile runner16`・PostgreSQL 17）で実行。
- DB：権限なし（準備の前／後）・担当者なし・正常・確認モード・自動返信・権限剥奪トリガー・権限の確認（`supabase/shadow/line-support-inbox-outbox-fixtures.sql`）合格。実際のロック競合4件（`scripts/check-line-support-concurrency.mjs`）合格。最小構成の DB で実行したもので、全マイグレーションの再生と `--check`（PostGIS が要る）は手元では未実行。PR の schema-fingerprint で確かめる。
- `npm run test:coverage:ci`：928 スイート・20,041 件合格、branches 100%。
- `npm run lint`・`npm run lint:debt`・`npx tsc --noEmit`・CI の `node --test` 一式・静的マイグレーション契約：合格。
- 画面：合成データだけのプレビューで、警告・「担当者へ未通知」・保存済みの返信案の表示をパソコン幅と375px幅で確認（横はみ出しなし）。
- E2E・Production Build：手元では未実行。PR の CI（9a7e1816）で合格。
- `npm audit --audit-level=moderate`：当初は不合格（axios・es-toolkit・parse5 の新しい公表。この変更とは無関係）。jimuin0/carelink#1039 が main に入った後、main を取り込んで合格（0件）。
- main の取り込み（2026-12-23、6e1ade5f）：取り込んだのは依存の更新と記録だけで、この PR の差分は取り込みの前後で同じ（`git patch-id --verbatim` が 31750696c6f4c3494e7a61fe93eff8983df050d4 で一致、変更ファイルの一覧も一致）。取り込み後に上の手元の検査と DB の試験を全部流し直して合格。
- 重なり：オープン中の jimuin0/carelink#1033 が `scripts/check-line-support-concurrency.mjs` の先頭（import）を変える。後からマージする方が最新の main に載せ直す。
- 独立検査：本人明示により未実施（2026-12-23。1日の上限で始められず保留 → 本人が省略を指示。`line-operator-alert-1223.progress.md`）。
