# LINE相談：担当者が有効でも知らせが届かず止まる経路を塞ぐ（受け渡し記録）

- リポジトリ：jimuin0/carelink　ブランチ：claude/line-delivery-alert-1224（比較元 origin/main 26155411）
- 論理変更ID：line-delivery-alert-1224
- 依頼（2026-12-24 本人）：jimuin0/carelink#1038 の後に残った3つの通知漏れを「3つとも直して」。
  1. 担当者が有効でも LINE への送信が失敗・結果不明になったとき（担当者による公式LINEのブロック・LINE側の障害を含む）
  2. LINE の月の送信枠を使い切り、通知待ちのまま止まったとき
  3. AI が返信案を作れず、代わりの Slack 通知も失敗したとき
- リスク：高（DB マイグレーション・外部送信）。マージ・本番適用・実送信は本人の確認が要る。

## 前提
- 送信枠の残りは `hasLineSupportQuota` が送信前に確かめ、無ければ `pending` のまま。受信処理の再試行は2分おき10回（`wrangler.jsonc`）で、その後は誰も見に行かない。
- LINE は、公式アカウントをブロックした宛先への push にも 200 を返し、届けない（LINE Messaging API の公式文書）。送信の結果では分からないので、受信済みのブロックの記録（`line_support_conversations.blocked`）で判定する。
- 本番（2026-12-24 に読み取りだけ）：滞留・失敗・結果不明・未送信の知らせは0件、担当者のブロックなし。適用だけで古い相談の知らせは出ない。

## 方式
新しい表・列・定期処理・環境変数は足さず、`operator_notices` の送信待ち（どちらかに届くまで `cron-heartbeat` が30分ごとに送り直す）を使う。鍵は #1038 と同じ `line-support-operator:<event_id>` で、1つの相談で2回知らせない。
- `finish_line_support_delivery`：担当者宛てが失敗・結果不明、又は担当者がブロック中なら、結果の記録と同じトランザクションで知らせを記録する。その場の送信は既存の `operator_notice` の経路が行う。
- `enqueue_stalled_line_support_notices`（新設・service_role だけ）：live で受け取った最新の相談が10分以上途中で止まっていれば記録する。`cron-heartbeat` が毎回、送信の前に呼ぶ。送信枠切れのほか、送信中のまま処理が落ちた場合と、受信処理が終わらない場合も同じ1つの条件で拾う（原因を列挙せず「終わっていない」ことで判定する）。送信待ちの返信案は取り消さない。
- `complete_line_support_without_delivery`：返信案を作れなかったことを同じトランザクションで記録する。従来のメンション付き Slack はそのまま送り、届いたら送信済みにし、届かなければ送信待ちへ戻す。その場で送る5分間は死活監視に渡さない。
- 画面：一覧の印を「本人LINEへの通知を要確認」に改める（理由が担当者の無効だけではなくなったため）。

## 合格基準
1. 失敗・結果不明・ブロック中・送信枠切れ・送信中のまま・未処理・返信案の作成失敗の各場合に、知らせが相談ごとに1件だけ記録される。
2. 正常に送れた相談・新しい相談で古くなった返信案・確認モード・対応済み・処理中（10分未満）・7日より前の相談では知らせない。
3. お客様への自動返信と、担当者への送信が1回だけであることは変わらない。枠が戻れば送信待ちの返信案は1回送れる。
4. 知らせにお客様の文面・LINEのID・返信案の本文を入れない。内部関数は外から実行できない。
5. DB を先に適用しても旧アプリは動く（その間に返信案の作成が失敗すると、Slack が2回届くことがある）。逆の順は `cron-heartbeat` が error になるので行わない。

必須の試験：`npx jest --coverage=false src/lib/__tests__/line-support src/lib/__tests__/operator-notice src/app/api/cron/cron-heartbeat`

## 残る限界
- 担当者がブロックした記録は公式LINEからの通知で届く。受信機能を始める前のブロックや、通知自体が届かなかった場合は分からない。
- Slack と運営メールの両方が7日間使えなければ知らせは届かない（`cron-heartbeat` は error になる）。

## 本番への反映（本人の確認が要る）
1. マイグレーション `20261224090000_line_support_delivery_alert.sql` を本番へ適用する。
2. PR をマージする（main の CI 成功後に自動で配信される）。
- 戻し方：先にアプリを戻し、`finish_line_support_delivery` を `20261115143144_…`、`complete_line_support_without_delivery` を `20261120120000_…` の定義で `CREATE OR REPLACE` し、新しい関数2つを消す。

## 検査
2026-12-24・手元（macOS・Node 22）と専用Linux（`db-test run --profile runner16`・PostgreSQL 17）で実行。
- 修正前の再現：担当者が有効な状態で、送信失敗・結果不明・送信枠切れの滞留・返信案の作成失敗・担当者のブロックのどれも知らせは0件。修正後は、滞留以外が直ちに1件ずつ記録され、滞留は10分後の確認で1件記録された。
- DB：`supabase/shadow/line-support-inbox-outbox-fixtures.sql` 合格（合格基準1〜4と権限）。実際のロック競合4件（`scripts/check-line-support-concurrency.mjs`）合格。最小構成の DB で実行したもので、全マイグレーションの再生と `--check`（PostGIS が要る）は PR の schema-fingerprint で確かめる。
- 既存の試験の変更：以前からある「担当者への送信が結果不明」の操作が知らせを作るようになったため、「知らせ0件」を「その1件だけ」に改めた（確認は外していない）。
- `npm run test:coverage:ci`（branches 100%）・`npm run lint`・`npm run lint:debt`・`npx tsc --noEmit`・CI の `node --test` 一式・`npm audit --audit-level=moderate`：合格。
- 手元では未実行：E2E・Production Build（PR の CI で確かめる）。
- 重なり：オープン中の jimuin0/carelink#1033・#872・#873 が `src/types/database.types.ts`・スキーマの期待値など近い場所を変えている可能性がある。マージ直前に `merge-overlap-check` で確かめる。
